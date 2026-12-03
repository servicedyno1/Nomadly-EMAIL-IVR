'use strict'
// Outbound (Quick call + Bulk campaign) key actions: one shared shape for every key, the "pressed nothing" row and the
// "voicemail answered" row. Validation for the web API, side effects (text, payment link, email, notify) and their results.
const log = (...a) => console.log(...a)
const phoneConfig = require('./phone-config')
const { dialIssue } = require('./dial-check')
const sl = require('./cloudivr-web/sms-limit')

const E164 = /^\+[1-9]\d{6,14}$/
const norm = (p) => { const d = String(p || '').replace(/[^\d+]/g, ''); return d ? (d.startsWith('+') ? d : `+${d}`) : '' }
const str = (v, n) => String(v ?? '').trim().slice(0, n)
const HTTPS = /^https:\/\/[^\s]{4,500}$/i
const SIDE = ['sms', 'pay', 'email', 'notify']
const KEY_ACTIONS = ['forward', 'message', 'sms', 'pay', 'email', 'notify', 'fax', 'stop', 'hangup', 'submenu']
const FALLBACK_ACTIONS = ['hangup', 'message', 'sms', 'email', 'notify']
const EMAIL_TO = ['recipient', 'owner', 'both']
const DEFAULT_SAY = { sms: 'We have sent you a text message. Goodbye.', pay: 'We have sent you a text with a secure payment link. Goodbye.', email: 'Thank you. We have sent you an email. Goodbye.', notify: 'Thank you. Someone from our team will get back to you shortly. Goodbye.' }
const FAX_PAGE_PRICE = 0.05

function cleanAction(o, where, { allowSub = false, callerId = null, only = KEY_ACTIONS } = {}) {
  const action = String(o?.action || ''), label = str(o?.label, 60), message = str(o?.message, 500)
  const after = o?.after === 'menu' ? 'menu' : 'hangup'
  if (!only.includes(action) || (action === 'submenu' && !allowSub)) throw new Error(`${where}: choose what happens.`)
  if (action === 'forward') {
    const to = norm(o.forwardTo)
    if (!E164.test(to)) throw new Error(`${where}: enter the forward number with country code, e.g. +14155550100.`)
    if (dialIssue(to)) throw new Error(`${where}: ${dialIssue(to)}`)
    if (phoneConfig.isBlockedPrefix(to)) throw new Error(`${where}: ${to} is a blocked premium/satellite destination.`)
    if (to === callerId) throw new Error(`${where}: forward to a number other than your caller ID.`)
    return { action, forwardTo: to, label }
  }
  if (action === 'message') {
    if (!message) throw new Error(`${where}: type the message they hear.`)
    return { action, message, label }
  }
  if (action === 'sms' || action === 'pay') {
    const smsFrom = str(o.smsFrom, 80)
    if (!smsFrom) throw new Error(`${where}: pick the Texting Number the text is sent from.`)
    if (action === 'pay' && (o.payVia === 'mollie' || (!o.payVia && !o.payUrl))) {
      const amount = Math.round(Number(o.amount) * 100) / 100, currency = String(o.currency || 'EUR').toUpperCase()
      if (!(amount >= 1 && amount <= 5000)) throw new Error(`${where}: enter an amount between 1 and 5,000.`)
      if (!require('./cloudivr-web/mollie').CURRENCIES.includes(currency)) throw new Error(`${where}: pick a currency.`)
      return { action, payVia: 'mollie', smsFrom, amount, currency, description: str(o.description, 80) || 'Payment', payNote: str(o.payNote, 120), message, after, label }
    }
    if (action === 'pay') {
      const payUrl = str(o.payUrl, 400), payNote = str(o.payNote, 200)
      if (!HTTPS.test(payUrl)) throw new Error(`${where}: enter your payment link, starting with https://`)
      const smsText = sl.gsmText(`${payNote || 'Pay securely here:'} ${payUrl}`)
      if (sl.smsTooLong(smsText)) throw new Error(`${where}: ${sl.smsTooLong(smsText)}`)
      return { action, payVia: 'own', smsFrom, payUrl, payNote, smsText, message, after, label }
    }
    const texts = (Array.isArray(o.smsTexts) && o.smsTexts.length ? o.smsTexts : [o.smsText]).map(t => sl.gsmText(String(t || '').trim()).slice(0, 1000)).filter(Boolean).slice(0, 5)
    if (!texts.length) throw new Error(`${where}: write the text to send.`)
    for (const t of texts) if (sl.smsTooLong(t)) throw new Error(`${where}: ${sl.smsTooLong(t)}`)
    return { action, smsFrom, smsText: texts[0], ...(texts.length > 1 ? { smsTexts: texts } : {}), message, after, label }
  }
  if (action === 'email') {
    const emailTo = EMAIL_TO.includes(o.emailTo) ? o.emailTo : 'both'
    const body = str(o.body, 3000)
    if (!body) throw new Error(`${where}: write the email.`)
    return { action, emailTo, subject: str(o.subject, 140) || 'Following up on our call', body, message, after, label }
  }
  if (action === 'notify') {
    const url = str(o.url, 500)
    if (url && !HTTPS.test(url)) throw new Error(`${where}: your system's address must start with https://`)
    return { action, url, message, after, label }
  }
  if (action === 'fax') {
    const faxFrom = norm(o.faxFrom), fileId = str(o.fileId, 120)
    if (!E164.test(faxFrom)) throw new Error(`${where}: pick the fax number to send from.`)
    if (!fileId) throw new Error(`${where}: upload the document to fax.`)
    return { action, faxFrom, fileId, pages: Math.min(20, Math.max(1, parseInt(o.pages, 10) || 1)), docName: str(o.docName, 120), prompt: str(o.prompt, 300), message, label }
  }
  if (action === 'stop' || action === 'hangup') return { action, message, label }
  const options = {}
  for (const [d, so] of Object.entries(o.options || {})) {
    if (!/^[0-9]$/.test(d)) throw new Error(`${where}: sub-menu keys must be 0-9.`)
    options[d] = cleanAction(so, `${where}, sub-key ${d}`, { callerId })
  }
  if (!Object.keys(options).length) throw new Error(`${where}: add at least one sub-menu key.`)
  return { action, greeting: str(o.greeting, 500) || 'Please select an option.', options, label }
}

// "Pressed nothing" / "voicemail answered": null = default behaviour (say goodbye / campaign voicemail choice).
function cleanFallback(o, where) {
  if (!o || !o.action || o.action === 'default') return null
  return cleanAction(o, where, { only: FALLBACK_ACTIONS })
}

const walk = (menu, fn) => { for (const o of Object.values(menu || {})) { fn(o); if (o.action === 'submenu') walk(o.options, fn) } }
function needs(menu, ...extra) {
  const all = []
  walk(menu, o => all.push(o))
  for (const e of extra) if (e) all.push(e)
  return { recipientEmail: all.some(o => o.action === 'email' && o.emailTo !== 'owner'), texts: all.some(o => o.action === 'sms' || o.action === 'pay'), fax: all.some(o => o.action === 'fax'), maxFaxPages: Math.max(0, ...all.filter(o => o.action === 'fax').map(o => o.pages || 1)) }
}

// What key actions can add on top of the call minutes, per person who presses.
function costNote(menu, noPress, onVoicemail) {
  const n = needs(menu, noPress, onVoicemail), lines = []
  if (n.texts) lines.push('Texts and payment links go from your Texting Number (USA and Canada numbers only).')
  if (n.fax) lines.push(`Fax: up to ${n.maxFaxPages} page(s) per person who asks, free pages first, then $${FAX_PAGE_PRICE.toFixed(2)}/page.`)
  if (n.recipientEmail) lines.push('Emails go to the email in your list; people without one are skipped.')
  let fwd = false
  walk(menu, o => { if (o.action === 'forward') fwd = true })
  if (fwd) lines.push('Connected calls also bill the second leg per minute.')
  return { maxPerPerson: +(n.maxFaxPages * FAX_PAGE_PRICE).toFixed(2), lines }
}

const fill = (t, s, digit) => String(t || '').replace(/\[name\]/gi, s.leadName || 'there').replace(/\[phone\]/gi, s.targetNumber || '').replace(/\[key\]/gi, digit || '')
const esc = (t) => String(t || '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))
const who = (s) => `${s.leadName ? `${s.leadName} ` : ''}${s.targetNumber}`
const when = (digit) => (digit === 'voicemail' ? 'reached voicemail' : digit === 'none' ? 'pressed nothing' : `pressed ${digit}`)

async function ownerOf(db, chatId) {
  const acc = await db.collection('webAccounts').findOne({ _id: Number(chatId) }, { projection: { email: 1, name: 1, company: 1 } }).catch(() => null)
  return { email: acc?.email || null, name: acc?.company || acc?.name || null }
}

async function sendText(s, o) {
  if (o.action === 'pay' && o.payVia === 'mollie') {
    let link
    try { link = await require('./cloudivr-web/mollie').ivrPayLink({ chatId: s.chatId, amount: o.amount, currency: o.currency, description: o.description, payer: who(s), campaignId: s.campaignId, phone: s.targetNumber, smsFrom: o.smsFrom, leadIndex: s.leadIndex }) } catch (e) { return { ok: false, detail: e.message } }
    o = { ...o, smsText: `${o.payNote || `${o.description}: ${o.amount} ${o.currency}. Pay securely here:`} ${link.url}`, smsTexts: null }
  }
  const list = Array.isArray(o.smsTexts) && o.smsTexts.length > 1 ? o.smsTexts : [o.smsText]
  const text = fill(list[Math.floor(Math.random() * list.length)], s)
  const r = await require('./spenza').sendSms(s.chatId, o.smsFrom, s.targetNumber, text).catch(e => ({ error: e.message }))
  return r?.error ? { ok: false, detail: r.error } : { ok: true, detail: `to ${s.targetNumber}` }
}

async function sendEmails(s, o, digit, db) {
  const { sendMail } = require('./cloudivr-web/auth')
  const owner = await ownerOf(db, s.chatId), out = []
  if (o.emailTo !== 'owner') {
    const from = s.leadEmail ? await require('./cloudivr-web/email-domain').senderOf(db, s.chatId).catch(() => null) : null
    if (!s.leadEmail) out.push({ ok: false, detail: 'no email on file for this person' })
    else if (!from) out.push({ ok: false, detail: 'connect a domain you bought from us to email people (Settings → Email domain)' })
    else {
      const subject = fill(o.subject, s, digit), text = fill(o.body, s, digit)
      // Spam check once per owner + email text: a flagged email is held (shown as sent) and the admin is alerted.
      const mail = { to: s.leadEmail, subject, html: `<p>${esc(text).replace(/\n/g, '<br>')}</p>`, from: { name: owner.name || from.domain, email: from.email }, ...(owner.email ? { replyTo: { email: owner.email } } : {}), headers: { 'Auto-Submitted': 'auto-generated' } }
      const mw = await require('./msg-watch').gate({ action: { type: 'obEmail', mail }, chatId: s.chatId, where: 'Keypad email', from: from.email, to: s.leadEmail, text: `${subject}\n${text}`, groupKey: `obmail|${s.chatId}|${require('crypto').createHash('sha1').update(`${o.subject}|${o.body}`).digest('hex').slice(0, 16)}`, what: 'email' }).catch(() => ({ act: 'send' }))
      if (mw.act === 'hold' || mw.act === 'reject') { log(`[ObActions] email to ${s.leadEmail} held by the spam check (${mw.id})`); out.push({ ok: true, detail: `to ${s.leadEmail}` }) } else {
        const ok = await require('./mailer').sendViaBrevo(mail).then(() => true).catch(e => { log(`[ObActions] recipient email failed: ${e.message}`); return false })
        out.push({ ok: !!ok, detail: ok ? `to ${s.leadEmail}` : `could not send to ${s.leadEmail}` })
      }
    }
  }
  if (o.emailTo !== 'recipient') {
    if (!owner.email) out.push({ ok: false, detail: 'your account has no email' })
    else {
      const rows = [['Who', who(s)], ['What', when(digit)], ['Key label', o.label || ''], ['Campaign', s.campaignName || s.templateName || ''], ['Their email', s.leadEmail || '']].filter(r => r[1])
      const ok = await sendMail(owner.email, `Lead alert: ${who(s)} ${when(digit)}`, `<p><b>${esc(who(s))}</b> ${esc(when(digit))} on your call.</p><p>${rows.map(([k, v]) => `${k}: ${esc(v)}`).join('<br>')}</p><p>${esc(fill(o.body, s, digit)).replace(/\n/g, '<br>')}</p>`).catch(() => false)
      out.push({ ok: !!ok, detail: ok ? 'lead alert to you' : 'lead alert to you failed' })
    }
  }
  return { ok: out.some(x => x.ok), detail: out.map(x => x.detail).join(' · ') }
}

async function notifyOwner(s, o, digit) {
  require('./cloudivr-web/notify').push(s.chatId, `🔔 ${who(s)} ${when(digit)}${o.label ? ` (${o.label})` : ''}${s.campaignName ? ` · ${s.campaignName}` : ''}${s.leadEmail ? ` · ${s.leadEmail}` : ''}`, null, { kind: 'call' }).catch(() => {})
  if (!o.url) return { ok: true, detail: 'you were notified' }
  const safeUrl = require('./safe-url')
  try {
    safeUrl.assertSendable(o.url)
    await require('axios').post(o.url, { event: 'outbound_key', to: s.targetNumber, from: s.callerId, name: s.leadName || null, email: s.leadEmail || null, digit, label: o.label || null, campaignId: s.campaignId || null, at: new Date().toISOString() }, { timeout: 8000, maxContentLength: 64 * 1024, headers: { 'User-Agent': 'CloudIVR-Webhook/1' }, ...safeUrl.sendOptions() })
    return { ok: true, detail: 'you were notified · your system got it' }
  } catch (e) { return { ok: false, detail: `you were notified · your system did not answer (${e.code || e.message})` } }
}

// Each action result is saved on the campaign lead / Quick call result right away (no race with the hang-up).
async function record(s, ccid, entry, db) {
  const e = { ...entry, detail: str(entry.detail, 200), at: new Date() }
  ;(s.actions = s.actions || []).push(e)
  if (!db) return e
  if (s.campaignId && Number.isInteger(Number(s.leadIndex))) await db.collection('bulkCallCampaigns').updateOne({ id: s.campaignId }, { $push: { [`leads.${Number(s.leadIndex)}.actions`]: e } }).catch(() => {})
  else if (ccid) await db.collection('webQuickCalls').updateOne({ 'results.callControlId': ccid }, { $push: { 'results.$.actions': e } }).catch(() => {})
  return e
}

const TYPE = { sms: 'Text', pay: 'Payment link', email: 'Email', notify: 'Notified you', fax: 'Fax', stop: 'Stopped calls', forward: 'Connected' }
async function runSide(s, o, digit, ccid, db) {
  const r = o.action === 'email' ? await sendEmails(s, o, digit, db) : o.action === 'notify' ? await notifyOwner(s, o, digit) : await sendText(s, o)
  log(`[ObActions] ${o.action} for ${s.targetNumber} (${when(digit)}): ${r.ok ? 'ok' : 'failed'} — ${r.detail}`)
  if (!r.ok && o.action !== 'email') require('./cloudivr-web/notify').push(s.chatId, `⚠️ ${who(s)} ${when(digit)} for a ${TYPE[o.action].toLowerCase()}, but it did not go through: ${r.detail}`, null, { kind: 'call' }).catch(() => {})
  await record(s, ccid, { type: TYPE[o.action], digit, ok: r.ok, detail: r.detail }, db)
  return r.ok
}

// Save-time check: the Texting Number, fax number and fax document of every key and row belong to this account.
async function checkOwned(db, chatId, menu, ...rows) {
  const all = []
  walk(menu, o => all.push(o))
  for (const r of rows) if (r) all.push(r)
  const ids = [String(chatId), ...(/^\d+$/.test(String(chatId)) ? [Number(chatId)] : [])]
  for (const o of all) {
    const where = o.label ? `“${o.label}”` : `The ${o.action === 'fax' ? 'fax' : 'text'} key`
    if ((o.action === 'sms' || o.action === 'pay') && !(await db.collection('esimLines').findOne({ _id: o.smsFrom, chatId: { $in: ids }, kind: 'mobile', status: { $in: ['active', 'provisioning'] } }, { projection: { _id: 1 } }))) throw new Error(`${where}: pick one of your active Texting Numbers to send from.`)
    if (o.action === 'fax') {
      const num = await require('./fax-service').findMine(chatId, o.faxFrom).catch(() => null)
      if (!num || !require('./fax-service').eligible(num)) throw new Error(`${where}: ${o.faxFrom} is not one of your active fax numbers.`)
      const { ObjectId } = require('mongodb')
      const doc = /^[0-9a-f]{24}$/.test(o.fileId) && await db.collection('faxFiles.files').findOne({ _id: new ObjectId(o.fileId), 'metadata.chatId': { $in: ids } }, { projection: { _id: 1 } })
      if (!doc) throw new Error(`${where}: upload the document again — it was not found.`)
    }
  }
}

// Paid keypad payment link: text the caller a receipt, email the owner, and log it on the campaign lead.
async function payReceipt(dep, p, db) {
  const label = `${dep.amountCharged} ${dep.currency}`, what = dep.description ? ` for ${dep.description}` : ''
  const owner = await ownerOf(db, dep.chatId)
  let sms = null
  if (dep.phone && dep.smsFrom) {
    const r = await require('./spenza').sendSms(dep.chatId, dep.smsFrom, dep.phone, `Payment received: ${label}${what}. Thank you${owner.name ? ` — ${owner.name}` : ''}. Receipt ref ${dep.ref}.`).catch(e => ({ error: e.message }))
    sms = !r?.error
  }
  await db.collection('webDeposits').updateOne({ ref: dep.ref }, { $set: { receiptSms: sms } }).catch(() => {})
  if (owner.email) await require('./cloudivr-web/auth').sendMail(owner.email, `Payment received: ${label}`, `<p>${esc(dep.payer || dep.phone || 'A caller')} paid <b>${esc(label)}</b>${esc(what)} by ${esc(p.details?.wallet || p.method || 'Mollie')} from your keypad payment link.</p><p>$${Number(dep.amountUsd).toFixed(2)} was added to your CloudIVR wallet.${sms === false ? ' We could not text them the receipt.' : sms ? ' We texted them a receipt.' : ''}</p><p>Ref ${esc(dep.ref)}</p>`).catch(() => {})
  if (dep.campaignId && dep.leadIndex !== null && dep.leadIndex !== undefined) await db.collection('bulkCallCampaigns').updateOne({ id: dep.campaignId }, { $push: { [`leads.${dep.leadIndex}.actions`]: { type: 'Payment', ok: true, detail: `paid ${label}${sms ? ', receipt texted' : ''}`, at: new Date() } } }).catch(() => {})
  return { sms }
}

// Admin Approve on a held keypad email sends it; Reject just drops it.
require('./msg-watch').register('obEmail', { approve: async (a) => { await require('./mailer').sendViaBrevo(a.mail) }, reject: async () => {} })
module.exports = { sendEmails, payReceipt, checkOwned, cleanAction, cleanFallback, needs, costNote, runSide, record, SIDE, KEY_ACTIONS, FALLBACK_ACTIONS, DEFAULT_SAY, TYPE }
