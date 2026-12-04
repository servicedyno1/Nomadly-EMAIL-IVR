'use strict'
// "Email them" keys send from a domain the account bought from us: the domain is added to Brevo (no domain limit there),
// its DKIM / Brevo code / DMARC records are written into the domain's Cloudflare DNS, then Brevo verifies it.
const axios = require('axios')
const BREVO = 'https://api.brevo.com/v3'
const brevo = (method, path, data) => axios({ method, url: `${BREVO}${path}`, data, timeout: 20000, headers: { 'api-key': String(process.env.CLOUDIVR_BREVO_API_KEY || ''), accept: 'application/json' } }).then(r => r.data)
const ids = (chatId) => [String(chatId), ...(/^\d+$/.test(String(chatId)) ? [Number(chatId)] : [])]
const col = (db) => db.collection('obEmailDomains')

// Domains this account bought from us (domainsOf keeps them as "example@com": true).
async function owned(db, chatId) {
  const d = await db.collection('domainsOf').findOne({ _id: { $in: ids(chatId) } })
  return Object.keys(d || {}).filter(k => k !== '_id' && d[k]).map(k => k.replace(/@/g, '.'))
}

async function status(db, chatId) {
  const cur = await col(db).findOne({ _id: String(chatId) })
  return { domains: await owned(db, chatId), sending: cur ? { domain: cur.domain, from: `${cur.local}@${cur.domain}`, status: cur.status } : null }
}

async function writeDns(domain, records) {
  const cf = require('../cf-service')
  const zone = await cf.getZoneByName(domain).catch(() => null)
  const zoneId = zone?.id || zone?.zoneId || (typeof zone === 'string' ? zone : null)
  if (!zoneId) return false
  for (const r of records) {
    const host = String(r.host_name || '@').replace(/\.$/, '')
    const name = host === '@' || host === domain ? domain : host.endsWith(`.${domain}`) ? host : `${host}.${domain}`
    await cf.createDNSRecord(zoneId, String(r.type || 'TXT'), name, String(r.value)).catch(() => {})
  }
  return true
}

async function connect(db, chatId, domain, local) {
  domain = String(domain || '').toLowerCase().trim()
  local = String(local || 'hello').toLowerCase().replace(/[^a-z0-9._-]/g, '').slice(0, 40) || 'hello'
  if (!(await owned(db, chatId)).includes(domain)) throw new Error('Pick a domain you bought from us.')
  if (!process.env.CLOUDIVR_BREVO_API_KEY) throw new Error('Email sending is not set up yet. Please contact support.')
  let created = null
  try { created = await brevo('post', '/senders/domains', { name: domain }) } catch (e) { if (e.response?.status !== 400) throw new Error('Our email service did not answer. Try again in a minute.') }
  const recs = Object.values(created?.dns_records || {}).filter(r => r && r.value)
  const dnsOk = recs.length ? await writeDns(domain, recs) : true
  await brevo('put', `/senders/domains/${encodeURIComponent(domain)}/authenticate`).catch(() => {})
  const st = await check(domain)
  await col(db).updateOne({ _id: String(chatId) }, { $set: { domain, local, status: st, dnsWritten: dnsOk, updatedAt: new Date() }, $setOnInsert: { createdAt: new Date() } }, { upsert: true })
  return status(db, chatId)
}

async function check(domain) {
  const d = await brevo('get', `/senders/domains/${encodeURIComponent(domain)}`).catch(() => null)
  return d?.authenticated || d?.verified ? 'verified' : 'pending'
}

// The address recipient emails go from; re-checks a pending domain at most every 10 minutes.
async function senderOf(db, chatId) {
  const cur = await col(db).findOne({ _id: String(chatId) })
  if (!cur) return null
  if (cur.status !== 'verified' && Date.now() - new Date(cur.updatedAt || 0).getTime() > 600000) {
    cur.status = await check(cur.domain)
    await col(db).updateOne({ _id: cur._id }, { $set: { status: cur.status, updatedAt: new Date() } })
  }
  return cur.status === 'verified' ? { email: `${cur.local}@${cur.domain}`, domain: cur.domain } : null
}

const TLDS = ['com', 'net', 'org', 'co', 'io', 'biz']
const okName = (d) => /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z]{2,24}){1,2}$/.test(d)

// Base name → a few TLDs; a full name → just that one. Prices are what the bot charges.
async function search(db, q) {
  q = String(q || '').toLowerCase().trim().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '')
  const list = q.includes('.') ? [q] : TLDS.map(t => `${q.replace(/[^a-z0-9-]/g, '')}.${t}`)
  if (!list.every(okName)) throw new Error('Type a name like mybusiness or mybusiness.com')
  const ds = require('../domain-service')
  const out = await Promise.all(list.map(d => ds.checkDomainPrice(d, db).then(r => ({ domain: d, available: !!r.available, price: r.available ? Number(r.price) : null })).catch(() => ({ domain: d, available: false, price: null }))))
  return out
}

async function buy(db, chatId, domain, local) {
  domain = String(domain || '').toLowerCase().trim()
  if (!okName(domain)) throw Object.assign(new Error('That is not a valid domain name.'), { code: 400 })
  const orders = db.collection('obDomainOrders')
  try { await orders.insertOne({ _id: domain, chatId: String(chatId), status: 'buying', createdAt: new Date() }) } catch { const o = await orders.findOne({ _id: domain }); throw Object.assign(new Error(o?.status === 'bought' ? 'That domain is already taken. Pick another one.' : 'This domain is being bought right now. Pick another one.'), { code: 409 }) }
  const fail = async (msg, code = 400) => { await orders.deleteOne({ _id: domain, status: 'buying' }).catch(() => {}); throw Object.assign(new Error(msg), { code }) }
  const ds = require('../domain-service')
  const q = await ds.checkDomainPrice(domain, db).catch(() => null)
  if (!q?.available) return fail('That domain is no longer available. Try another one.')
  const price = Number(q.price), w = require('./wallet').walletOps(db)
  if (!(price > 0)) return fail('We could not price this domain. Try another one.')
  if (!(await w.debit(chatId, price))) return fail(`This domain costs $${price.toFixed(2)} for 1 year. Top up your wallet and try again.`, 402)
  let r = await ds.registerDomain(domain, q.registrar, 'cloudflare', db, chatId).catch(e => ({ error: e.message }))
  if (!r?.success && q.expensiveRegistrar) r = await ds.registerDomain(domain, q.expensiveRegistrar, 'cloudflare', db, chatId).catch(e => ({ error: e.message }))
  if (!r?.success) { await w.credit(chatId, price); return fail(`We could not register ${domain}, and you were not charged. ${r?.error ? String(r.error).slice(0, 160) : ''}`.trim()) }
  // After the registrar took it, the domain is theirs: a failed bookkeeping write must not leave the order locked.
  try {
    await db.collection('domainsOf').updateOne({ _id: chatId }, { $set: { [domain.replace(/\./g, '@')]: true } }, { upsert: true })
    await db.collection('registeredDomains').updateOne({ _id: domain }, { $set: { val: { domain, provider: r.registrar, registrar: r.registrar, nameserverType: 'cloudflare', nameservers: r.nameservers || [], autoRenew: false, ownerChatId: chatId, status: 'registered', registeredAt: new Date(), linkedAt: new Date(), cfZoneId: r.cfZoneId || null, opDomainId: r.opDomainId || null, via: 'cloudivr-web', priceUsd: price, dryRun: !!r.dryRun } } }, { upsert: true })
    await require('../transaction-id.js').logTransaction(db, { chatId, type: 'domain-purchase', amount: price, currency: 'USD', status: 'completed', metadata: { domain, registrar: r.registrar, via: 'web' } }).catch(() => {})
    await orders.updateOne({ _id: domain }, { $set: { status: 'bought', priceUsd: price, boughtAt: new Date() } })
  } catch (e) { await orders.updateOne({ _id: domain }, { $set: { status: 'bought', priceUsd: price, error: e.message } }).catch(() => {}); console.log(`[EmailDomain] ${domain} bought but saving failed: ${e.message}`) }
  // Keep a verified sending domain; the new one is just added to their domains.
  const cur = await col(db).findOne({ _id: String(chatId) })
  if (cur?.status === 'verified') return { ...(await status(db, chatId)), bought: domain, price }
  if (r.dryRun) {
    await col(db).updateOne({ _id: String(chatId) }, { $set: { domain, local: String(local || 'hello').toLowerCase().replace(/[^a-z0-9._-]/g, '') || 'hello', status: 'pending', dryRun: true, updatedAt: new Date() } }, { upsert: true })
    return { ...(await status(db, chatId)), bought: domain, price, dryRun: true }
  }
  try { return { ...(await connect(db, chatId, domain, local)), bought: domain, price } } catch (e) { return { ...(await status(db, chatId)), bought: domain, price, warning: `${domain} is yours. Email setup will finish shortly: ${e.message}` } }
}

function routes(router, { db, h }) {
  router.get('/email-domain/search', h(async (req, res) => {
    try { res.json({ results: await search(db, req.query.q) }) } catch (e) { res.status(400).json({ error: 'bad_name', message: e.message }) }
  }))
  router.post('/email-domain/buy', h(async (req, res) => {
    try { res.json(await buy(db, req.webChatId, req.body?.domain, req.body?.local)) } catch (e) { res.status(e.code || 500).json({ error: 'domain_buy', message: e.message }) }
  }))
  router.get('/email-domain', h(async (req, res) => res.json(await status(db, req.webChatId))))
  router.post('/email-domain', h(async (req, res) => {
    try { res.json(await connect(db, req.webChatId, req.body?.domain, req.body?.local)) } catch (e) { res.status(400).json({ error: 'email_domain', message: e.message }) }
  }))
}

module.exports = { routes, search, buy, senderOf, status, connect, owned }
