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
    if (action === 'pay') {
      const payUrl = str(o.payUrl, 400), payNote = str(o.payNote, 200)
      if (!HTTPS.test(payUrl)) throw new Error(`${where}: enter your payment link, starting with https://`)
      const smsText = sl.gsmText(`${payNote || 'Pay securely here:'} ${payUrl}`)
      if (sl.smsTooLong(smsText)) throw new Error(`${where}: ${sl.smsTooLong(smsText)}`)
      return { action, smsFrom, payUrl, payNote, smsText, message, after, label }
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
  if (n.texts) lines.push('Texts and payment links go from your Texting Number (USA numbers only).')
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
  const list = Array.isArray(o.smsTexts) && o.smsTexts.length > 1 ? o.smsTexts : [o.smsText]
  const text = fill(list[Math.floor(Math.random() * list.length)], s)
  const r = await require('./spenza').sendSms(s.chatId, o.smsFrom, s.targetNumber, text).catch(e => ({ error: e.message }))
  return r?.error ? { ok: false, detail: r.error } : { ok: true, detail: `to ${s.targetNumber}` }
}

async function sendEmails(s, o, digit, db) {
  const { sendMail } = require('./cloudivr-web/auth')
  const owner = await ownerOf(db, s.chatId), out = []
  if (o.emailTo !== 'owner') {
    if (!s.leadEmail) out.push({ ok: false, detail: 'no email on file for this person' })
    else {
      const html = esc(fill(o.body, s, digit)).replace(/\n/g, '<br>')
      const ok = await sendMail(s.leadEmail, fill(o.subject, s, digit), `<p>${html}</p>`, undefined, { brand: { name: owner.name || 'Our team', why: 'You get this email because you asked for it during a call with us.' }, ...(owner.email ? { replyTo: owner.email } : {}) }).catch(e => { log(`[ObActions] recipient email failed: ${e.message}`); return false })
      out.push({ ok: !!ok, detail: ok ? `to ${s.leadEmail}` : `could not send to ${s.leadEmail}` })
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

module.exports = { cleanAction, cleanFallback, needs, costNote, runSide, record, SIDE, KEY_ACTIONS, FALLBACK_ACTIONS, DEFAULT_SAY, TYPE }
