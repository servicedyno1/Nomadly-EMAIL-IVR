'use strict'
// Mollie checkout (cards, PayPal, iDEAL, Bancontact … whatever the Mollie account has on) for CloudIVR web.
// Every Mollie payment is a wallet top-up in USD: the customer may pay in USD, EUR or another currency the account
// accepts (converted at the day's rate); the wallet is credited the USD amount once Mollie says "paid".
// Checkouts (numbers, renewals, plans …) use it the same way as crypto: top up what's missing, then pay from the wallet.
const axios = require('axios')
const { walletOps, round2, MIN_TOPUP_USD } = require('./wallet')

const API = 'https://api.mollie.com/v2'
const CURRENCIES = ['USD', 'EUR', 'GBP', 'CAD', 'AUD', 'CHF', 'SEK', 'NOK', 'DKK', 'PLN', 'CZK']
const key = () => String(process.env.MOLLIE_API_KEY || '').trim()
// test_… = test mode; live_… or an organization access token (access_…) = real payments.
const mode = () => (key().startsWith('test_') ? 'test' : /^(live_|access_)/.test(key()) ? 'live' : null)
// Organization access token: one key for every website profile; each call names the profile it is for.
const orgKey = () => String(process.env.MOLLIE_CLOUDIVR_API_KEY || '').trim()
const hostOf = (u) => { try { return new URL(u).hostname.replace(/^www\./, '').toLowerCase() } catch (_) { return '' } }
const profiles = { at: 0, byHost: new Map() }
// Which Mollie account a site pays through: the profile whose website is that site (org token), else the single-profile key.
async function via(origin) {
  if (orgKey()) {
    if (Date.now() - profiles.at > 3600000) {
      try {
        const r = await axios.get(`${API}/profiles?limit=250`, { timeout: 20000, headers: { Authorization: `Bearer ${orgKey()}` } })
        profiles.byHost = new Map((r.data?._embedded?.profiles || []).filter(p => p.status === 'verified').map(p => [hostOf(p.website), p.id]))
        profiles.at = Date.now()
      } catch (_) { /* keep the last list */ }
    }
    const profileId = profiles.byHost.get(hostOf(origin))
    if (profileId) return { profileId }
  }
  return {}
}
const mollie = (method, path, data, idem, v) => {
  const pid = v?.profileId
  const url = `${API}${path}${pid && method === 'get' && /^\/(methods|payments)\?/.test(path) ? `&profileId=${pid}` : ''}`
  return axios({ method, url, data: pid && data ? { profileId: pid, ...data } : data, timeout: 20000, headers: { Authorization: `Bearer ${pid ? orgKey() : key()}`, ...(idem ? { 'Idempotency-Key': idem } : {}) } }).then(r => r.data)
}
const modeOf = (v) => (v?.profileId ? 'live' : mode())
const fix2 = (n) => (Math.ceil(Number(n) * 100 - 1e-6) / 100).toFixed(2)

const fx = { at: 0, rates: null }
async function rates() {
  if (fx.rates && Date.now() - fx.at < 3600000) return fx.rates
  try {
    const r = await axios.get('https://api.frankfurter.app/latest', { params: { from: 'USD', to: CURRENCIES.filter(c => c !== 'USD').join(',') }, timeout: 10000 })
    if (r.data?.rates) Object.assign(fx, { at: Date.now(), rates: { USD: 1, ...r.data.rates } })
  } catch (_) { /* keep the last good rates; USD always works */ }
  return fx.rates || { USD: 1 }
}

const methodCache = new Map()
async function methodsFor(currency, value, v) {
  const k = `${v?.profileId || mode()}:${currency}:${Math.round(Number(value))}`, hit = methodCache.get(k)
  if (hit && Date.now() - hit.at < 600000) return hit.list
  let list = []
  try {
    const r = await mollie('get', `/methods?amount[value]=${value}&amount[currency]=${currency}&sequenceType=oneoff&resource=payments`, null, null, v)
    list = (r?._embedded?.methods || []).map(m => ({ id: m.id, description: m.description, image: m.image?.svg || m.image?.size2x || null }))
  } catch (_) { list = null }
  if (list) methodCache.set(k, { at: Date.now(), list })
  return list || []
}

function createMollie(db, { log = console.log, push, notifyAdmin, getOffers, getCardCheck, replay } = {}) {
  const deposits = db.collection('webDeposits'), txns = db.collection('transactions'), w = walletOps(db)
  // Wallet + card checkout: the order is sent with the payment and runs on the server once Mollie says paid
  // (works even when the customer is redirected away or closes the tab).
  const orderOf = (b) => {
    const o = b?.order
    if (!o || !['POST', 'PUT', 'PATCH'].includes(o.method) || !/^\/[\w\-./%:+@]+$/.test(String(o.path || '')) || /^\/(wallet|compliance|card-check|admin|auth)/.test(o.path)) return null
    const body = o.body && typeof o.body === 'object' ? o.body : {}
    if (JSON.stringify(body).length > 20000) return null
    return { method: o.method, path: String(o.path), body, walletUsd: Math.max(0, round2(o.walletUsd) || 0) }
  }
  const small = (d) => { try { return JSON.stringify(d ?? null).length <= 50000 ? d : null } catch (_) { return null } }
  async function runOrder(dep) {
    const r = await replay(dep.chatId, dep.order).catch(e => ({ status: 0, message: e.message }))
    const okd = r?.status >= 200 && r.status < 300
    await deposits.updateOne({ _id: dep._id }, { $set: { orderResult: { state: okd ? 'done' : 'failed', status: r?.status || 0, message: r?.message || null, data: small(r?.data), at: new Date() } } })
    log(`[Mollie] ${dep.chatId} order ${dep.order.method} ${dep.order.path} after ${dep.ref} → ${r?.status}`)
    if (!okd) {
      push?.(String(dep.chatId), `Your payment arrived, but the order could not be completed${r?.message ? `: ${r.message}` : ''}. The money is in your wallet — please place the order again.`).catch?.(() => {})
      notifyAdmin?.(`⚠️ <b>Card order failed after payment</b> — web account ${dep.chatId} ${dep.order.method} ${String(dep.order.path).replace(/</g, '&lt;')} → ${r?.status} ${String(r?.message || '').replace(/</g, '&lt;')}`)
    }
  }
  const keyed = () => !!mode() || !!orgKey()
  let lastFailAlert = 0
  // Card stays "coming soon" on a site until Mollie accepts its domain (website profile). Probed per site with a throwaway Checkout Session, re-checked every 30 min.
  const sites = new Map()
  const notApproved = (why) => /redirect url|profile url|registered domain|website profile/i.test(String(why || ''))
  const siteOf = (req) => `https://${String(req.get('x-forwarded-host') || req.get('host') || '').split(',')[0].trim()}`
  const markSite = (origin, ok, why = '') => {
    const was = sites.get(origin)?.ok
    sites.set(origin, { ok, why, at: Date.now() })
    if (was !== undefined && was !== ok) log(`[Mollie] ${origin} card payments ${ok ? 'ON — domain approved' : `OFF — ${why}`}`)
    if (ok && was === false) notifyAdmin?.(`✅ <b>Mollie approved ${origin.replace(/^https:\/\//, '')}</b> — card payments are now live there.`)
  }
  async function checkDomain(origin) {
    if (!keyed() || !/^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(origin)) return false
    const hit = sites.get(origin)
    if (hit && Date.now() - hit.at < 30 * 60000) return hit.ok
    if (sites.size > 50) sites.clear()
    const money = { currency: 'EUR', value: '10.00' }
    try {
      const v = await via(origin)
      if (!v.profileId && !mode()) return false
      await mollie('post', '/sessions', { amount: money, description: 'Domain check', lines: [{ type: 'digital', description: 'Domain check', quantity: 1, unitPrice: money, totalAmount: money }], redirectUrl: `${origin}/cloudivr/app/wallet` }, null, v)
      markSite(origin, true)
    } catch (e) {
      const why = String(e.response?.data?.detail || e.message)
      if (notApproved(why) || e.response?.status === 401) markSite(origin, false, why)
      else { log(`[Mollie] domain check inconclusive for ${origin}: ${why}`); return hit?.ok || false }
    }
    return sites.get(origin).ok
  }
  const enabled = () => keyed()
  // Cached answer for public pages; refreshes in the background so the page never waits on Mollie.
  // First question after a restart: wait briefly for Mollie's answer instead of saying "not live".
  const warm = async (req) => { const o = siteOf(req); if (!sites.has(o)) await Promise.race([checkDomain(o).catch(() => {}), new Promise(ok => setTimeout(ok, 2500))]) }
  const cardsLive = (req) => { const o = siteOf(req); checkDomain(o).catch(() => {}); return sites.get(o)?.ok === true }
  // The payment methods the site's Mollie profile actually has switched on (iDEAL, cards, PayPal, Apple Pay …), for the
  // public landing page. Non-blocking: returns [] until the domain is approved + methods are fetched, then cached 30 min.
  const pubMethods = new Map()
  async function publicMethods(req) {
    const origin = siteOf(req)
    if (sites.get(origin)?.ok !== true) { checkDomain(origin).catch(() => {}); return [] }
    const v = await via(origin)
    const ck = String(v.profileId || mode()), hit = pubMethods.get(ck)
    if (hit && Date.now() - hit.at < 30 * 60000) return hit.list
    try {
      const r = await mollie('get', '/methods?resource=payments', null, null, v)
      const list = (r?._embedded?.methods || []).map(m => ({ id: m.id, name: m.description, image: m.image?.svg || m.image?.size2x || null }))
      pubMethods.set(ck, { at: Date.now(), list })
      return list
    } catch (_) { return hit?.list || [] }
  }

  async function options(amountUsd, v) {
    const usd = round2(Math.max(MIN_TOPUP_USD, Number(amountUsd) || MIN_TOPUP_USD)), fxr = await rates()
    const got = await Promise.all(CURRENCIES.filter(c => fxr[c]).map(async c => {
      const amount = fix2(usd * fxr[c]), methods = await methodsFor(c, amount, v)
      return methods.length ? { currency: c, amount, rate: fxr[c], methods } : null
    }))
    return { enabled: true, mode: modeOf(v), amountUsd: usd, currencies: got.filter(Boolean), ratesAt: fx.at ? new Date(fx.at).toISOString() : null }
  }

  // Credit once: the deposit flips to paid atomically, so webhook + status poll + retries can't double-credit.
  async function settle(dep, p) {
    const status = p.status
    if (status !== 'paid') {
      await deposits.updateOne({ _id: dep._id, molliePaid: { $ne: true } }, { $set: { mollieStatus: status, updatedAt: new Date() } })
      return { status }
    }
    if (p.amount?.currency !== dep.currency || p.amount?.value !== dep.amountCharged) {
      log(`[Mollie] amount mismatch for ${dep.ref}: ${JSON.stringify(p.amount)} vs ${dep.amountCharged} ${dep.currency}`)
      notifyAdmin?.(`⚠️ <b>Mollie amount mismatch</b>\nDeposit <code>${dep.ref}</code> expected ${dep.amountCharged} ${dep.currency}, Mollie says ${p.amount?.value} ${p.amount?.currency}. Not credited — check it by hand.`)
      return { status: 'review' }
    }
    // First card / Apple Pay / Google Pay payment of an account: credited but held until the ID check (card-check.js).
    // Gift card → wallet: only prepaid cards are credited; any other card waits for the admin to refund it by hand.
    if (dep.kind === 'giftcard') return settleGiftCard(dep, p)
    // Keypad payment links are paid by the owner's customer, not the owner: no ID-check hold.
    const cc = getCardCheck?.(), hold = cc && dep.kind !== 'ivrpay' ? await cc.needsHold(dep.chatId, p) : false
    const r = await deposits.updateOne({ _id: dep._id, molliePaid: { $ne: true } }, { $set: { molliePaid: true, mollieStatus: 'paid', mollieMethod: p.details?.wallet || p.method || null, cardHolder: p.details?.cardHolder || null, idHold: hold, paidAt: new Date(p.paidAt || Date.now()), updatedAt: new Date() } })
    if (r.modifiedCount !== 1) return { status: 'paid', already: true }
    if (hold) await cc.creditHeld(dep.chatId, dep.amountUsd)
    else await w.credit(dep.chatId, dep.amountUsd)
    const label = `${dep.amountCharged} ${dep.currency}`
    await txns.insertOne({ chatId: String(dep.chatId), type: 'wallet-topup', amount: dep.amountUsd, currency: 'USD', status: 'completed', metadata: { ref: dep.ref, psp: 'mollie', mode: dep.mode, method: p.method || null, value: dep.amountCharged, coin: dep.currency, paymentId: p.id }, createdAt: new Date(), updatedAt: new Date() })
    log(`[Mollie] credited $${dep.amountUsd} to ${dep.chatId} (${label}, ${p.method}, ${dep.mode})`)
    if (!hold) push?.(String(dep.chatId), dep.kind === 'ivrpay' ? `💳 ${dep.payer || 'A caller'} paid ${label} by ${p.method || 'Mollie'} from your keypad payment link — $${dep.amountUsd.toFixed(2)} was added to your wallet.` : `Payment received: $${dep.amountUsd.toFixed(2)} was added to your wallet (${label} by ${p.method || 'Mollie'}).`).catch?.(() => {})
    if (dep.kind === 'ivrpay') require('../ob-actions').payReceipt(dep, p, db).catch(e => log(`[Mollie] receipt ${dep.ref}: ${e.message}`))
    notifyAdmin?.(`💳 <b>Wallet top-up (Mollie${dep.mode === 'test' ? ' · TEST' : ''})</b>\n👤 Web account ${dep.chatId}\n💵 Credited <b>$${dep.amountUsd.toFixed(2)}</b>${hold ? ' · <b>on hold until ID check</b>' : ''}\n💶 Paid ${label} · ${p.details?.wallet || p.method || '?'}\n🔖 <code>${dep.ref}</code> · <code>${p.id}</code>`)
    if (dep.order && hold) {
      const reserved = await cc.reserve(dep.chatId, dep.order.walletUsd)
      await deposits.updateOne({ _id: dep._id }, { $push: { pendingActions: { method: dep.order.method, path: dep.order.path, body: dep.order.body, at: new Date() } }, $inc: { reservedUsd: reserved }, $set: { orderResult: { state: 'queued', at: new Date() } } })
      log(`[Mollie] ${dep.chatId} order saved until ID check (${dep.ref})${reserved ? `, $${reserved} wallet part set aside` : ''}`)
    }
    if (hold) await cc.onHeld({ ...dep, cardHolder: p.details?.cardHolder || null }, p).catch(e => log(`[CardCheck] onHeld ${dep.ref}: ${e.message}`))
    else if (dep.order && replay) {
      await deposits.updateOne({ _id: dep._id }, { $set: { orderResult: { state: 'running', at: new Date() } } })
      runOrder(dep).catch(e => log(`[Mollie] order ${dep.ref}: ${e.message}`))
    }
    return { status: 'paid', held: hold }
  }

  // Full refund of a paid deposit back to the card (ID check failed). Idempotent per deposit.
  async function refund(dep, description) {
    const pid = dep.mollieProfile
    const r = await axios.post(`${API}/payments/${dep.molliePaymentId}/refunds`, { amount: { currency: dep.currency, value: dep.amountCharged }, description: String(description).slice(0, 140), metadata: { ref: dep.ref } },
      { timeout: 20000, headers: { Authorization: `Bearer ${pid ? orgKey() : key()}`, 'Idempotency-Key': `cloudivr-refund-${dep.ref}` } })
    return r.data
  }

  // In-app checkouts (Checkout Sessions) learn their payment id from the webhook, or from recent payments by metadata.ref.
  async function findSessionPayment(dep) {
    const v = dep.mollieProfile ? { profileId: dep.mollieProfile } : null
    const s = await mollie('get', `/sessions/${dep.mollieSessionId}`, null, null, v)
    if (s.status === 'expired') { await deposits.updateOne({ _id: dep._id, molliePaid: { $ne: true } }, { $set: { mollieStatus: 'expired' } }); return null }
    if (s.status !== 'completed') return null
    const list = (await mollie('get', '/payments?limit=50', null, null, v))?._embedded?.payments || []
    const p = list.find(x => x.metadata?.ref === dep.ref)
    if (p) await deposits.updateOne({ _id: dep._id }, { $set: { molliePaymentId: p.id } })
    return p || null
  }
  async function sync(dep) {
    if (dep?.molliePaid) return { status: 'paid' }
    if (!dep?.molliePaymentId && dep?.mollieSessionId) {
      const p = await findSessionPayment(dep)
      return p ? settle(dep, p) : { status: (await deposits.findOne({ _id: dep._id }))?.mollieStatus || 'open' }
    }
    if (!dep?.molliePaymentId) return { status: dep?.mollieStatus || 'open' }
    return settle(dep, await mollie('get', `/payments/${dep.molliePaymentId}`, null, null, dep.mollieProfile ? { profileId: dep.mollieProfile } : null))
  }

  function publicRoutes(router, { h }) {
    // Where a keypad payment link returns after paying.
    router.get('/pay/done', (req, res) => res.type('html').send('<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Thank you</title><body style="font-family:system-ui;display:grid;place-items:center;min-height:90vh;margin:0"><div style="text-align:center"><h1>Thank you</h1><p>Your payment is being confirmed. You can close this page.</p></div></body>'))
    // Mollie only sends the payment id; we fetch the payment ourselves, so a forged call can't credit anything.
    router.post('/mollie/webhook', h(async (req, res) => {
      const id = String(req.body?.id || '')
      if (!/^tr_[A-Za-z0-9]+$/.test(id) || !keyed()) return res.status(200).send('ok')
      let dep = await deposits.findOne({ molliePaymentId: id })
      if (!dep) {
        const p = (mode() && await mollie('get', `/payments/${id}`).catch(() => null)) || (orgKey() && await mollie('get', `/payments/${id}`, null, null, { profileId: 'org' }).catch(() => null)) || null
        const d = p?.metadata?.ref && await deposits.findOne({ ref: String(p.metadata.ref), provider: 'mollie', mollieSessionId: { $exists: true } })
        if (d) { await deposits.updateOne({ _id: d._id }, { $set: { molliePaymentId: id } }); dep = { ...d, molliePaymentId: id } }
      }
      if (dep) await sync(dep).catch(e => { log(`[Mollie] webhook ${id}: ${e.message}`); throw e })
      res.status(200).send('ok')
    }))
  }

  function routes(router, { h }) {
    // Keypad payment links: each payment, whether the caller got a receipt, and what reached the wallet.
    router.get('/keypad-payments', h(async (req, res) => {
      const list = await deposits.find({ chatId: String(req.webChatId), kind: 'ivrpay' }).sort({ createdAt: -1 }).limit(300).toArray()
      const camps = await db.collection('bulkCallCampaigns').find({ id: { $in: [...new Set(list.map(d => d.campaignId).filter(Boolean))] } }, { projection: { id: 1, name: 1 } }).toArray()
      const cname = Object.fromEntries(camps.map(c => [c.id, c.name]))
      const items = list.map(d => ({
        ref: d.ref, createdAt: d.createdAt, paidAt: d.paidAt || null, payer: d.payer || null, phone: d.phone || null,
        description: d.description || null, amount: d.amountCharged, currency: d.currency, method: d.mollieMethod || null,
        status: d.molliePaid ? 'paid' : ['expired', 'canceled', 'failed'].includes(d.mollieStatus) ? d.mollieStatus : 'open',
        creditUsd: d.molliePaid ? d.amountUsd : 0, receipt: d.molliePaid ? (d.receiptSms === true ? 'sent' : d.receiptSms === false ? 'failed' : d.phone && d.smsFrom ? 'sending' : 'none') : null,
        campaignId: d.campaignId || null, campaignName: d.campaignId ? cname[d.campaignId] || null : null, inboundNumber: d.inboundNumber || null,
      }))
      const paid = items.filter(i => i.status === 'paid')
      res.json({ items, totals: { links: items.length, paid: paid.length, creditUsd: round2(paid.reduce((a, i) => a + (Number(i.creditUsd) || 0), 0)), receiptsSent: paid.filter(i => i.receipt === 'sent').length } })
    }))
    router.get('/wallet/mollie/options', h(async (req, res) => {
      if (!enabled() || !(await checkDomain(siteOf(req)))) return res.json({ enabled: false, currencies: [], comingSoon: true })
      res.json(await options(req.query.amountUsd, await via(siteOf(req))))
    }))
    router.post('/wallet/mollie/pay', h(async (req, res) => {
      if (!enabled() || !(await checkDomain(siteOf(req)))) return res.status(424).json({ error: 'mollie_off', message: 'Card payments are coming soon.' })
      const amountUsd = round2(req.body.amountUsd), currency = String(req.body.currency || 'USD').toUpperCase(), method = req.body.method ? String(req.body.method) : null
      if (!(amountUsd >= MIN_TOPUP_USD) || amountUsd > 10000) return res.status(400).json({ error: 'invalid_amount', message: `Top up between $${MIN_TOPUP_USD} and $10,000.` })
      const v = await via(siteOf(req))
      const opt = (await options(amountUsd, v)).currencies.find(c => c.currency === currency)
      if (!opt) return res.status(400).json({ error: 'invalid_currency', message: 'That currency is not available. Pick another one.' })
      if (method && !opt.methods.some(m => m.id === method)) return res.status(400).json({ error: 'invalid_method', message: 'That payment method is not available for this currency.' })
      const back = String(req.body.returnUrl || ''), origin = String(req.get('origin') || '')
      if (!origin || !back.startsWith(`${origin}/`)) return res.status(400).json({ error: 'invalid_return', message: 'Open the payment from the CloudIVR app.' })
      const ref = `mol_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
      const offers = getOffers?.(), bonus = offers ? await offers.topupBonusFor(req.webChatId).catch(() => null) : null
      const dep = { chatId: req.webChatId, ref, amountUsd, coin: 'Card / PayPal', provider: 'mollie', mode: modeOf(v), mollieProfile: v.profileId || null, currency, amountCharged: opt.amount, method, bonus, bonusPaidAt: null, order: orderOf(req.body), createdAt: new Date() }
      const { insertedId } = await deposits.insertOne(dep)
      let p
      try {
        p = await mollie('post', '/payments', {
          amount: { currency, value: opt.amount }, description: `CloudIVR wallet top-up $${amountUsd.toFixed(2)}`,
          redirectUrl: `${back}${back.includes('?') ? '&' : '?'}mollie=${ref}`, cancelUrl: `${back}${back.includes('?') ? '&' : '?'}mollie=${ref}`,
          webhookUrl: `${process.env.SELF_URL}/cloudivr-web/mollie/webhook`, metadata: { ref, chatId: String(req.webChatId) }, ...(method ? { method } : {}),
        }, `cloudivr-${ref}`, v)
      } catch (e) {
        await deposits.updateOne({ _id: insertedId }, { $set: { mollieStatus: 'error', mollieError: String(e.response?.data?.detail || e.message).slice(0, 300) } })
        log(`[Mollie] create failed ${ref}: ${e.response?.data?.detail || e.message}`)
        if (notApproved(e.response?.data?.detail)) markSite(siteOf(req), false, String(e.response.data.detail))
        if (Date.now() - lastFailAlert > 3600000) { lastFailAlert = Date.now(); notifyAdmin?.(`⚠️ <b>Mollie checkout could not start</b> for web account ${req.webChatId}: ${String(e.response?.data?.detail || e.message).replace(/</g, '&lt;')}${/redirect URL/i.test(e.response?.data?.detail || '') ? '\nAdd this site’s domain to your Mollie website profile (Dashboard → Settings → Website profiles).' : ''}`) }
        return res.status(424).json({ error: 'mollie_error', message: 'The card payment service did not answer. Try again or pick another method.' })
      }
      await deposits.updateOne({ _id: insertedId }, { $set: { molliePaymentId: p.id, mollieStatus: p.status } })
      res.status(201).json({ ref, checkoutUrl: p._links?.checkout?.href, amountUsd, currency, amount: opt.amount, mode: modeOf(v) })
    }))
    // In-app checkout: a Checkout Session whose client token mounts Mollie's card / express / methods components on our page.
    router.post('/wallet/mollie/session', h(async (req, res) => {
      if (!enabled() || !(await checkDomain(siteOf(req)))) return res.status(424).json({ error: 'mollie_off', message: 'Card payments are coming soon.' })
      const amountUsd = round2(req.body.amountUsd), currency = String(req.body.currency || 'USD').toUpperCase()
      if (!(amountUsd >= MIN_TOPUP_USD) || amountUsd > 10000) return res.status(400).json({ error: 'invalid_amount', message: `Top up between $${MIN_TOPUP_USD} and $10,000.` })
      const v = await via(siteOf(req))
      const opt = (await options(amountUsd, v)).currencies.find(c => c.currency === currency)
      if (!opt) return res.status(400).json({ error: 'invalid_currency', message: 'That currency is not available. Pick another one.' })
      const back = String(req.body.returnUrl || ''), origin = String(req.get('origin') || '')
      if (!origin || !back.startsWith(`${origin}/`)) return res.status(400).json({ error: 'invalid_return', message: 'Open the payment from the CloudIVR app.' })
      const ref = `mol_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
      const offers = getOffers?.(), bonus = offers ? await offers.topupBonusFor(req.webChatId).catch(() => null) : null
      const money = { currency, value: opt.amount }, description = `CloudIVR wallet top-up $${amountUsd.toFixed(2)}`
      const dep = { chatId: req.webChatId, ref, amountUsd, coin: 'Card / PayPal', provider: 'mollie', mode: modeOf(v), mollieProfile: v.profileId || null, currency, amountCharged: opt.amount, method: null, inApp: true, bonus, bonusPaidAt: null, order: orderOf(req.body), createdAt: new Date() }
      const { insertedId } = await deposits.insertOne(dep)
      let s
      try {
        s = await mollie('post', '/sessions', {
          amount: money, description, lines: [{ type: 'digital', description: 'CloudIVR wallet credit', quantity: 1, unitPrice: money, totalAmount: money }],
          redirectUrl: `${back}${back.includes('?') ? '&' : '?'}mollie=${ref}`, payment: { webhookUrl: `${process.env.SELF_URL}/cloudivr-web/mollie/webhook` }, metadata: { ref, chatId: String(req.webChatId) },
        }, `cloudivr-sess-${ref}`, v)
      } catch (e) {
        const why = String(e.response?.data?.detail || e.message)
        await deposits.deleteOne({ _id: insertedId })
        log(`[Mollie] session failed ${ref}: ${why}`)
        if (notApproved(why)) markSite(siteOf(req), false, why)
        if (Date.now() - lastFailAlert > 3600000) { lastFailAlert = Date.now(); notifyAdmin?.(`⚠️ <b>Mollie in-app checkout could not start</b> for web account ${req.webChatId}: ${why.replace(/</g, '&lt;')}${/redirect URL/i.test(why) ? '\nAdd this site’s domain to your Mollie website profile (Dashboard → Settings → Website profiles).' : ''}`) }
        return res.status(424).json({ error: 'mollie_error', message: 'Paying inside the app isn’t available right now. Use Mollie’s secure payment page below.', fallback: true })
      }
      await deposits.updateOne({ _id: insertedId }, { $set: { mollieSessionId: s.id, mollieStatus: 'open' } })
      res.status(201).json({ ref, clientAccessToken: s.clientAccessToken, amountUsd, currency, amount: opt.amount, mode: modeOf(v) })
    }))
    router.get('/wallet/mollie/:ref', h(async (req, res) => {
      const dep = await deposits.findOne({ ref: String(req.params.ref), chatId: req.webChatId, provider: 'mollie' })
      if (!dep) return res.status(404).json({ error: 'not_found', message: 'Payment not found.' })
      const s = await sync(dep).catch(() => ({ status: dep.mollieStatus || 'open' }))
      const now = await deposits.findOne({ _id: dep._id }, { projection: { idHold: 1, order: 1, orderResult: 1 } })
      const o = now?.order ? { path: now.order.path, state: now.orderResult?.state || 'pending', status: now.orderResult?.status || null, message: now.orderResult?.message || null, data: now.orderResult?.data ?? null } : null
      res.json({ ref: dep.ref, status: s.status, held: s.held ?? !!now?.idHold, order: o, amountUsd: dep.amountUsd, currency: dep.currency, amount: dep.amountCharged })
    }))
  }

  // Keypad "payment link": a Mollie payment on our account, wallets and bank methods only (never a card form);
  // once paid the USD value is credited to the owner's wallet (settle).
  async function ivrPayLink({ chatId, amount, currency, description, payer, campaignId, phone, smsFrom, leadIndex, inboundNumber }) {
    const v = await via(process.env.CLOUDIVR_WEB_DOMAIN ? `https://${String(process.env.CLOUDIVR_WEB_DOMAIN).replace(/^https?:\/\//, '')}` : '')
    if (!enabled()) throw new Error('Payment links are not available right now.')
    currency = CURRENCIES.includes(String(currency).toUpperCase()) ? String(currency).toUpperCase() : 'EUR'
    const value = Number(amount).toFixed(2), fxr = await rates()
    if (!fxr[currency]) throw new Error(`${currency} payments are not available right now.`)
    const r = await mollie('get', `/methods?amount[value]=${value}&amount[currency]=${currency}&sequenceType=oneoff&resource=payments&includeWallets=applepay`, null, null, v).catch(() => null)
    const methods = (r?._embedded?.methods || []).map(m => m.id).filter(m => IVR_PAY_METHODS.includes(m))
    if (!methods.length) throw new Error(`No wallet or bank payment method is available for ${currency}.`)
    const ref = `ivp_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
    const amountUsd = round2(Number(value) / fxr[currency])
    const dep = { chatId: String(chatId), ref, kind: 'ivrpay', payer: payer || null, campaignId: campaignId || null, inboundNumber: inboundNumber || null, phone: phone || null, smsFrom: smsFrom || null, leadIndex: Number.isInteger(Number(leadIndex)) ? Number(leadIndex) : null, description: description || null, amountUsd, coin: 'Payment link', provider: 'mollie', mode: modeOf(v), mollieProfile: v.profileId || null, currency, amountCharged: value, method: null, createdAt: new Date() }
    const { insertedId } = await deposits.insertOne(dep)
    const back = `${process.env.SELF_URL_PROD || process.env.SELF_URL}/cloudivr-web/pay/done`
    const p = await mollie('post', '/payments', {
      amount: { currency, value }, description: String(description || 'Payment').slice(0, 140), method: methods,
      redirectUrl: back, webhookUrl: `${process.env.SELF_URL}/cloudivr-web/mollie/webhook`, metadata: { ref, chatId: String(chatId), kind: 'ivrpay' },
    }, `cloudivr-${ref}`, v).catch(async (e) => {
      await deposits.updateOne({ _id: insertedId }, { $set: { mollieStatus: 'failed', error: String(e.response?.data?.detail || e.message).slice(0, 200) } }).catch(() => {})
      log(`[Mollie] keypad link ${ref} could not be created: ${e.response?.data?.detail || e.message}`)
      throw new Error('The payment link could not be created right now.')
    })
    await deposits.updateOne({ _id: insertedId }, { $set: { molliePaymentId: p.id, mollieStatus: p.status } })
    return { url: p._links?.checkout?.href, ref, methods }
  }

  const GIFT_FEE_PCT = 20
  async function settleGiftCard(dep, p) {
    const funding = p.details?.cardFunding || null, label = p.details?.cardLabel || null
    const prepaid = funding === 'prepaid'
    const r = await deposits.updateOne({ _id: dep._id, molliePaid: { $ne: true } }, { $set: { molliePaid: true, mollieStatus: 'paid', mollieMethod: p.method || null, cardFunding: funding, cardLabel: label, cardHolder: p.details?.cardHolder || null, giftStatus: prepaid ? 'credited' : 'review', paidAt: new Date(p.paidAt || Date.now()), updatedAt: new Date() } })
    if (r.modifiedCount !== 1) return { status: 'paid', already: true }
    const card = `${label || 'Card'} · ${funding || 'type unknown'}`
    if (!prepaid) {
      log(`[Mollie] gift card ${dep.ref} is not prepaid (${card}) — waiting for admin refund`)
      push?.(String(dep.chatId), `Your card payment of ${dep.amountCharged} ${dep.currency} was not a gift card (${card}), so it was not added to your wallet. It will be refunded to the card.`).catch?.(() => {})
      notifyAdmin?.(`🎁⚠️ <b>Not a gift card — refund it</b>
👤 Web account ${dep.chatId}
💳 ${card}
💶 ${dep.amountCharged} ${dep.currency}
🔖 <code>${dep.ref}</code> · <code>${p.id}</code>
Refund it in the admin dashboard → Gift cards.`)
      return { status: 'review' }
    }
    await creditGift(dep, card, p.id)
    return { status: 'paid' }
  }
  async function creditGift(dep, card, paymentId) {
    await w.credit(dep.chatId, dep.amountUsd)
    await txns.insertOne({ chatId: String(dep.chatId), type: 'giftcard-credit', amount: dep.amountUsd, currency: 'USD', status: 'completed', metadata: { ref: dep.ref, psp: 'mollie', value: dep.amountCharged, coin: dep.currency, grossUsd: dep.grossUsd, feePct: GIFT_FEE_PCT, paymentId }, createdAt: new Date(), updatedAt: new Date() })
    log(`[Mollie] gift card ${dep.ref}: credited $${dep.amountUsd} to ${dep.chatId} (${card})`)
    push?.(String(dep.chatId), `🎁 Gift card accepted: $${dep.amountUsd.toFixed(2)} was added to your wallet (${dep.amountCharged} ${dep.currency}, ${GIFT_FEE_PCT}% fee).`).catch?.(() => {})
    notifyAdmin?.(`🎁 <b>Gift card credited</b>
👤 Web account ${dep.chatId}
💳 ${card}
💵 $${dep.amountUsd.toFixed(2)} credited (${dep.amountCharged} ${dep.currency})
🔖 <code>${dep.ref}</code>`)
  }
  // Card-only Mollie checkout for a Visa / Mastercard / Amex gift card.
  async function giftCardLink({ chatId, amount, currency, back, origin }) {
    const v = await via(origin)
    if (!enabled()) throw new Error('Gift card top-ups are not available right now.')
    currency = CURRENCIES.includes(String(currency).toUpperCase()) ? String(currency).toUpperCase() : 'USD'
    const value = Number(amount)
    if (!(value >= 1 && value <= 10000)) throw new Error('Enter the amount on the gift card (1 to 10,000).')
    const fxr = await rates()
    if (!fxr[currency]) throw new Error(`${currency} is not available right now.`)
    const ref = `gft_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
    const grossUsd = round2(value / fxr[currency]), amountUsd = round2(grossUsd * (1 - GIFT_FEE_PCT / 100))
    const dep = { chatId: String(chatId), ref, kind: 'giftcard', amountUsd, grossUsd, feePct: GIFT_FEE_PCT, coin: 'Gift card', provider: 'mollie', mode: modeOf(v), mollieProfile: v.profileId || null, currency, amountCharged: value.toFixed(2), method: 'creditcard', createdAt: new Date() }
    const { insertedId } = await deposits.insertOne(dep)
    const fail = async (e) => {
      await deposits.updateOne({ _id: insertedId }, { $set: { mollieStatus: 'failed', error: String(e.response?.data?.detail || e.message).slice(0, 200) } }).catch(() => {})
      log(`[Mollie] gift card ${ref} could not be created: ${e.response?.data?.detail || e.message}`)
      throw new Error('The card payment page could not be opened right now. Please try again in a few minutes.')
    }
    const p = await mollie('post', '/payments', {
      amount: { currency, value: dep.amountCharged }, description: `Gift card to CloudIVR wallet credit ${ref}`, method: 'creditcard',
      redirectUrl: `${back}${back.includes('?') ? '&' : '?'}ref=${ref}`, webhookUrl: `${process.env.SELF_URL}/cloudivr-web/mollie/webhook`, metadata: { ref, chatId: String(chatId), kind: 'giftcard' },
    }, `cloudivr-${ref}`, v).catch(fail)
    await deposits.updateOne({ _id: insertedId }, { $set: { molliePaymentId: p.id, mollieStatus: p.status } })
    return { url: p._links?.checkout?.href, ref }
  }
  const giftPub = (d) => ({ ref: d.ref, createdAt: d.createdAt, amount: d.amountCharged, currency: d.currency, grossUsd: d.grossUsd, creditUsd: d.amountUsd, feePct: d.feePct, card: d.cardLabel || null, funding: d.cardFunding || null, status: d.giftStatus || (['expired', 'canceled', 'failed'].includes(d.mollieStatus) ? d.mollieStatus : 'open') })
  // Called twice: with adminRequire (before the customer sign-in gate) for admin routes, without it for customer routes.
  function giftRoutes(router, { h, adminRequire }) {
    if (adminRequire) return giftAdminRoutes(router, { h, adminRequire })
    router.post('/gift-card', h(async (req, res) => {
      const back = String(req.body?.returnUrl || ''), origin = String(req.get('origin') || '')
      if (!origin || !back.startsWith(`${origin}/`)) return res.status(400).json({ error: 'invalid_return', message: 'Open the gift card page from the CloudIVR app.' })
      try { res.json(await giftCardLink({ chatId: req.webChatId, amount: req.body?.amount, currency: req.body?.currency, back, origin })) } catch (e) { res.status(400).json({ error: 'gift_card', message: e.message }) }
    }))
    router.get('/gift-card', h(async (req, res) => {
      const list = await deposits.find({ chatId: String(req.webChatId), kind: 'giftcard' }).sort({ createdAt: -1 }).limit(50).toArray()
      for (const d of list.filter(x => !x.molliePaid && x.molliePaymentId && Date.now() - new Date(x.createdAt) < 86400000).slice(0, 3)) await sync(d).catch(() => {})
      const fresh = await deposits.find({ chatId: String(req.webChatId), kind: 'giftcard' }).sort({ createdAt: -1 }).limit(50).toArray()
      res.json({ feePct: GIFT_FEE_PCT, currencies: ['USD', 'EUR', 'GBP', 'CAD'], items: fresh.map(giftPub) })
    }))
  }
  function giftAdminRoutes(router, { h, adminRequire }) {
    router.get('/admin/gift-cards', adminRequire, h(async (req, res) => {
      const status = ['review', 'credited', 'refunded'].includes(req.query.status) ? req.query.status : 'review'
      const list = await deposits.find({ kind: 'giftcard', giftStatus: status }).sort({ paidAt: -1 }).limit(200).toArray()
      res.json({ status, items: list.map(d => ({ ...giftPub(d), chatId: d.chatId, cardHolder: d.cardHolder || null, paymentId: d.molliePaymentId, decidedBy: d.giftDecidedBy || null, note: d.giftNote || null })) })
    }))
    router.post('/admin/gift-cards/:ref/:act', adminRequire, h(async (req, res) => {
      const act = req.params.act, note = String(req.body?.reason || '').trim().slice(0, 200)
      if (!['refund', 'approve'].includes(act)) return res.status(404).json({ error: 'not_found' })
      const next = act === 'refund' ? 'refunded' : 'credited'
      const flip = await deposits.findOneAndUpdate({ ref: req.params.ref, kind: 'giftcard', giftStatus: 'review' }, { $set: { giftStatus: next, giftDecidedBy: req.admin.email, giftNote: note || null, giftDecidedAt: new Date() } }, { returnDocument: 'after' })
      const dep = flip?.value !== undefined ? flip.value : flip
      if (!dep) return res.status(409).json({ error: 'handled', message: 'Already handled.' })
      if (act === 'refund') {
        try { await refund(dep, `Refund: not a gift card ${dep.ref}`) } catch (e) {
          await deposits.updateOne({ _id: dep._id }, { $set: { giftStatus: 'review' } })
          return res.status(502).json({ error: 'refund_failed', message: e.response?.data?.detail || e.message })
        }
        push?.(String(dep.chatId), `Your card payment of ${dep.amountCharged} ${dep.currency} was refunded to the card (it was not a gift card).`).catch?.(() => {})
      } else await creditGift(dep, `${dep.cardLabel || 'Card'} · approved by admin`, dep.molliePaymentId)
      db.collection('adminAudit').insertOne({ at: new Date(), admin: req.admin.email, ip: req.admin.ip, action: `giftcard_${act}`, target: String(dep.chatId), reason: note || null, details: { ref: dep.ref, amount: dep.amountCharged, currency: dep.currency } }).catch(() => {})
      res.json({ ok: true })
    }))
  }

  const api = { enabled, options, sync, settle, refund, giftRoutes, routes, publicRoutes, checkDomain, sites, cardsLive, publicMethods, warm, ivrPayLink }
  current = api
  return api
}
// Apple Pay, Google Pay, Pay by Bank (SEPA Instant) and local bank methods — no card form, PayPal or slow bank transfer.
const IVR_PAY_METHODS = ['applepay', 'googlepay', 'paybybank', 'ideal', 'bancontact', 'eps', 'kbc', 'belfius', 'blik', 'przelewy24', 'twint', 'trustly', 'mbway', 'multibanco', 'satispay', 'swish', 'vipps', 'mobilepay']
let current = null

module.exports = { createMollie, CURRENCIES, mode, IVR_PAY_METHODS, ivrPayLink: (o) => { if (!current) throw new Error('Payment links are not available right now.'); return current.ivrPayLink(o) } }
