'use strict'
// Plivo incoming calls. Plivo asks /plivo/answer what to do with a call to one of our Plivo numbers:
//  • forward-always (and the wallet can pay) → Plivo forwards it itself, showing the real caller when allowed;
//  • anything else → the call is sent to our SIP server, where the call engine runs menus, voicemail, AI, softphone.
// When the engine wants to forward/transfer such a call it hands it back: it notes the target and drops its leg, and
// Plivo's /plivo/action asks us what next → we answer "forward to X". Forwarded minutes are billed from Plivo's records.
const express = require('express')
const pl = require('./index')
const log = (...a) => console.log('[PlivoVoice]', ...a)
const S = { db: null, voice: null, bot: null }
const calls = () => S.db.collection('plivoCalls')
const xml = (res, body) => res.type('application/xml').send(`<?xml version="1.0" encoding="UTF-8"?><Response>${body}</Response>`)
const esc = (t) => String(t ?? '').replace(/[<>&"']/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c]))
const base = () => String(process.env.SELF_URL_PROD || process.env.SELF_URL || '').replace(/\/$/, '')
const sipUri = (did) => String(process.env.PLIVO_SIP_URI || 'sip:{did}@188.166.34.29:5080').replace('{did}', String(did).replace(/[^\d]/g, ''))
const FWD_MIN = () => parseFloat(process.env.CALL_FORWARDING_RATE_MIN || '0.5') + parseFloat(process.env.TELEPHONY_SURCHARGE_PER_MIN || '0.05')

async function ownerOf(did) {
  const d = await S.db.collection('phoneNumbersOf').findOne({ 'val.numbers.phoneNumber': did }, { projection: { 'val.numbers': 1 } })
  const num = d?.val?.numbers?.find(n => n.phoneNumber === did)
  return num ? { chatId: d._id, num } : null
}
const active = (num) => num && !/released|expired|cancel|suspend|provisioning|failed/i.test(String(num.status || ''))
const canPay = async (chatId) => { try { return (await S.voice.walletBalanceUsd(chatId)) >= FWD_MIN() } catch (_) { return false } }

// Plivo forwards: caller's own number when the owner chose it and the number qualifies, else our Plivo number.
function dialXml(c, targets, i, ringTimeout = 25) {
  const callerId = c.showCaller ? '' : ` callerId="${esc(c.did.replace(/^\+/, ''))}"`
  return `<Dial${callerId} timeout="${Math.min(60, Math.max(10, Number(ringTimeout) || 25))}" action="${esc(`${base()}/plivo/action?stage=fwd&i=${i}`)}" method="POST" redirect="true"><Number>${esc(String(targets[i]).replace(/^\+/, ''))}</Number></Dial>`
}
const engineXml = (c) => `<Dial action="${esc(`${base()}/plivo/action?stage=engine`)}" method="POST" redirect="true"><User>${esc(sipUri(c.did))}</User></Dial>`
const voicemailXml = () => `<Speak>Sorry, no one is available to take your call. Please leave a message after the tone.</Speak><Record action="${esc(`${base()}/plivo/voicemail`)}" method="POST" maxLength="120" playBeep="true" finishOnKey="#"/><Speak>Goodbye.</Speak>`

async function answer(req, res) {
  const did = pl.e164(req.body.To), from = pl.e164(req.body.From), uuid = String(req.body.CallUUID || '')
  const o = await ownerOf(did).catch(() => null)
  const fwd = o?.num?.features?.callForwarding || {}
  const showCaller = !!fwd.showCallerId && require('../capabilities').showCallerFor(o?.num) === 'ok'
  const c = { _id: uuid, did, from, chatId: o?.chatId || null, showCaller, at: new Date(), transfer: null }
  await calls().insertOne(c).catch(() => {})
  log(`incoming ${from} → ${did} (${uuid})${o ? '' : ' — number not found'}`)
  // Bird's caller-ID verification call (also before the number is saved to its owner) → our server records the code.
  const armed = await S.db.collection('birdCallerIdVerify').findOne({ _id: did, status: { $ne: 'verified' }, expiresAt: { $gt: new Date() } }).catch(() => null)
  if (armed) return xml(res, engineXml(c))
  if (!o) return xml(res, '<Hangup reason="rejected"/>')
  const targets = [fwd.forwardTo, ...(fwd.backups || [])].filter(t => /^\+\d{8,15}$/.test(String(t || '')) && t !== did && t !== from)
  if (!armed && active(o.num) && fwd.enabled && fwd.mode === 'always' && targets.length && await canPay(o.chatId)) {
    await calls().updateOne({ _id: uuid }, { $set: { transfer: { targets, ringTimeout: fwd.ringTimeout || 25, at: new Date(), direct: true } } })
    return xml(res, dialXml(c, targets, 0, fwd.ringTimeout))
  }
  return xml(res, engineXml(c))
}

// After a Dial ends: the engine leg (maybe a hand-back) or a forward attempt (next backup, then voicemail).
async function action(req, res) {
  const uuid = String(req.body.CallUUID || req.body.DialALegUUID || ''), stage = String(req.query.stage || '')
  const c = await calls().findOne({ _id: uuid })
  if (!c) return xml(res, '<Hangup/>')
  if (req.body.DialBLegUUID && stage === 'fwd') await calls().updateOne({ _id: uuid }, { $push: { legs: { uuid: req.body.DialBLegUUID, to: c.transfer?.targets?.[Number(req.query.i) || 0], status: req.body.DialStatus } } })
  const t = c.transfer
  if (stage === 'engine') {
    if (!t || t.started) return xml(res, '<Hangup/>')
    if (!(await canPay(c.chatId))) return xml(res, voicemailXml())
    await calls().updateOne({ _id: uuid }, { $set: { 'transfer.started': new Date() } })
    log(`hand-back ${uuid}: forwarding to ${t.targets[0]}`)
    return xml(res, dialXml(c, t.targets, 0, t.ringTimeout))
  }
  if (stage === 'fwd') {
    if (req.body.DialStatus === 'completed') { setTimeout(() => bill(uuid).catch(e => log(`bill ${uuid}: ${e.message}`)), 20000); return xml(res, '<Hangup/>') }
    const next = (Number(req.query.i) || 0) + 1
    if (t?.targets?.[next] && await canPay(c.chatId)) return xml(res, dialXml(c, t.targets, next, t.ringTimeout))
    return xml(res, voicemailXml())
  }
  return xml(res, '<Hangup/>')
}

// Bill each answered forwarded leg once, from Plivo's call record.
async function bill(uuid) {
  const c = await calls().findOne({ _id: uuid })
  for (const leg of (c?.legs || []).filter(l => l.status === 'completed' && !l.billed)) {
    const r = await pl.callRecord(leg.uuid).catch(() => null)
    const sec = Number(r?.bill_duration || r?.call_duration || 0)
    await calls().updateOne({ _id: uuid, 'legs.uuid': leg.uuid }, { $set: { 'legs.$.billed': true, 'legs.$.seconds': sec } })
    if (sec > 0 && c.chatId) await S.voice.billCallMinutesUnified(c.chatId, c.did, Math.ceil(sec / 60), leg.to, 'Plivo_Forwarding', leg.uuid)
    log(`forward ${c.did} → ${leg.to}: ${sec}s billed`)
  }
}

async function voicemail(req, res) {
  xml(res, '<Speak>Thank you. Goodbye.</Speak><Hangup/>')
  const c = await calls().findOne({ _id: String(req.body.CallUUID || '') })
  const url = req.body.RecordUrl
  if (!c?.chatId || !url) return
  await calls().updateOne({ _id: c._id }, { $set: { voicemail: { url, seconds: Number(req.body.RecordingDuration || 0) } } })
  const text = `📞 Voicemail for ${c.did} from ${c.from} (${Number(req.body.RecordingDuration || 0)}s) — the forwarded call wasn't answered.`
  const nt = require('../cloudivr-web/notify.js')
  if (nt.isWebChatId(c.chatId)) await nt.push(c.chatId, text, url).catch(() => {})
  else S.bot?.sendAudio(c.chatId, url, { caption: text }).catch(() => S.bot?.sendMessage(c.chatId, `${text}\n${url}`).catch(() => {}))
}

async function hangup(req, res) {
  res.sendStatus(200)
  await calls().updateOne({ _id: String(req.body.CallUUID || '') }, { $set: { endedAt: new Date(), duration: Number(req.body.Duration || 0) } }).catch(() => {})
}

// The engine's hand-back: a Plivo call on `did` from `from` that is still in our SIP server → note the target(s).
async function handBack(did, from, targets, ringTimeout) {
  if (!S.db) return false
  const c = await calls().findOne({ did: pl.e164(did), from: pl.e164(from), endedAt: null, at: { $gt: new Date(Date.now() - 4 * 3600e3) } }, { sort: { at: -1 } })
  if (!c || c.transfer?.started) return false
  await calls().updateOne({ _id: c._id }, { $set: { transfer: { targets, ringTimeout, at: new Date() } } })
  return true
}

function router() {
  const r = express.Router()
  r.use(express.urlencoded({ extended: false }))
  const signed = (fn) => async (req, res) => {
    const url = `${base()}/plivo${req.originalUrl.replace(/^.*?\/plivo/, '')}`
    if (!S.db) return res.sendStatus(503)
    if (!pl.validSignature(req, url)) { log(`bad signature on ${req.path} from ${req.get('cf-connecting-ip') || req.ip}`); return res.sendStatus(403) }
    try { await fn(req, res) } catch (e) { log(`${req.path}: ${e.message}`); if (!res.headersSent) xml(res, '<Speak>Sorry, we could not connect your call. Please try again later.</Speak><Hangup/>') }
  }
  r.post('/answer', signed(answer))
  r.post('/action', signed(action))
  r.post('/voicemail', signed(voicemail))
  r.post('/hangup', signed(hangup))
  r.post('/fallback', signed((req, res) => xml(res, '<Speak>Sorry, this number cannot take calls right now. Please try again later.</Speak><Hangup/>')))
  return r
}

function init({ db, app, voice, bot }) {
  Object.assign(S, { db, voice, bot })
  calls().createIndex({ did: 1, from: 1, at: -1 }).catch(() => {})
  calls().createIndex({ at: 1 }, { expireAfterSeconds: 90 * 86400 }).catch(() => {})
  if (app) app.use('/plivo', router())
}

module.exports = { init, handBack, router, answer, action, dialXml }
