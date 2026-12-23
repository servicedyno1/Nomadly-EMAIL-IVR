'use strict'
// Phone gateway: our own Android phones (Nomadly SMS app in gateway mode) send BulkSMS from their eSIM lines — the Spenza backup.
// The engine sees one pseudo account "phones"; every number on a paired phone is a pool line (iccid gw-<device>-<subId>).
// A phone long-polls for texts, sends each on the requested SIM and posts the result; delivery reports and replies come back too.
const crypto = require('crypto')
const ID = 'phones'
const OFFLINE_MS = 3 * 60000
const dry = () => process.env.WEB_CLOUDIVR_DRY_RUN === 'true'
const POLL_MS = () => (dry() ? 200 : 700)
const QUEUE_MS = () => Number(process.env.BULK_GW_QUEUE_MS) || 45000 // phone didn't pick the text up → back to the engine queue
const SEND_MS = () => Number(process.env.BULK_GW_SEND_MS) || 180000 // picked up, no result → counted as sent (result may still arrive)
let getDb = null
const bind = (get) => { getDb = get }
const C = (n) => getDb().collection(n)
const sleep = (ms) => new Promise(r => setTimeout(r, ms))
const hash = (t) => crypto.createHash('sha256').update(String(t)).digest('hex')
const norm = (n) => { const x = String(n || '').replace(/[^\d+]/g, ''); return x.startsWith('+') ? x : x.length === 10 ? '+1' + x : x ? '+' + x : '' }
const lineId = (dev, sub) => `gw-${dev}-${sub}`
const deviceOf = (iccid) => { const x = String(iccid || ''); return x.startsWith('gw-') ? x.slice(3, x.lastIndexOf('-')) : null }
const isGw = (id) => String(id || '') === ID
// SIM added / removed vs the last non-empty report (an empty report is a reboot or permission issue, not a removal).
function simChange(d, lines, bird = null) {
  const was = d.lastLines || d.lines || [], key = (l) => `${l.subId}|${l.number}`
  if (!lines.length || !was.length) return false
  const now = new Set(lines.map(key)), old = new Set(was.map(key))
  const added = lines.filter(l => !old.has(key(l))), gone = was.filter(l => !now.has(key(l)))
  if (!added.length && !gone.length) return false
  const row = (l) => `SIM ${l.slot >= 0 ? l.slot + 1 : '?'} ${l.number || '(no number yet)'} — ${esc(l.carrier || 'unknown carrier')}`
  require('./core').adminAlert(`📶 Phone ${tag({ ...d, lines })}: SIM change\n${added.map(l => `➕ Added: ${row(l)}`).concat(gone.map(l => `➖ Removed: ${row(l)}`)).join('\n')}${added.length ? `\nNew lines join the pool only after a delivery check — ${bird ? `each new SIM texts Bird ${bird} as soon as it's on the network (result in under a minute)` : `starting it now${lines.filter(l => l.number).length >= 2 ? ', plus a two-way SIM test between the numbers (result in ~2–4 min)' : ''}`}.` : ''}${gone.length ? '\nRemoved lines are retired in about 10 min if the SIM stays out.' : ''}`)
  return added.some(l => l.number)
}
// Phone's own report of why lines may be missing (permissions, SIM slots, eSIM profiles) — small, typed fields only.
function cleanDiag(x) {
  if (!x || typeof x !== 'object') return null
  const bool = (v) => (typeof v === 'boolean' ? v : null), num = (v) => (Number.isFinite(v) ? v : null), str = (v) => (v == null ? null : String(v).slice(0, 120))
  return { permSms: bool(x.permSms), permPhone: bool(x.permPhone), permNumbers: bool(x.permNumbers), modems: num(x.modems), simStates: Array.isArray(x.simStates) ? x.simStates.slice(0, 4).map(v => String(v).slice(0, 12)) : null, activeSubs: num(x.activeSubs), maxSubs: num(x.maxSubs), esimProfiles: num(x.esimProfiles), airplane: bool(x.airplane), linesError: str(x.linesError), subsError: str(x.subsError), error: str(x.error) }
}
// SIM self-test from the phone: each SIM texts the other (Android result, radio error, arrived on which SIM, seconds).
function cleanSelfTest(x) {
  if (!x || typeof x !== 'object') return null
  const s = (v, n = 80) => (v == null ? null : String(v).slice(0, n)), n = (v) => (Number.isFinite(v) ? v : null)
  return { at: n(x.at) ? new Date(x.at) : new Date(), error: s(x.error, 160), results: (Array.isArray(x.results) ? x.results : []).slice(0, 4).map(r => ({ from: s(r.from, 20), to: s(r.to, 20), fromSub: n(r.fromSub), fromSlot: n(r.fromSlot), toSub: n(r.toSub), send: s(r.send, 20), sendSecs: n(r.sendSecs), radioError: n(r.radioError), received: r.received === true, receivedOnSub: n(r.receivedOnSub), receivedFrom: s(r.receivedFrom, 20), secs: n(r.secs), error: s(r.error, 160) })) }
}
const ANDROID_SEND = { ok: 'sent', unconfirmed: 'Android never confirmed', 'error 1': 'generic failure (carrier refused)', 'error 2': 'radio off', 'error 3': 'bad message', 'error 4': 'no service', 'error 5': 'Android sending limit', 'error 6': 'fixed-dialling block', 'error 7': 'short codes blocked' }
function selfTestText(d, t, idBySub = {}) {
  if (!t) return `🧪 Phone ${tag(d)}: SIM test result unreadable.`
  if (t.error) return `🧪 Phone ${tag(d)} SIM test: ${esc(t.error)}`
  const who = (sub, num) => { const e = idBySub[sub]; return `${e?.id ? `<b>${e.id}</b> ` : ''}${num || e?.msisdn || '?'}` }
  const lines = t.results.map(r => `${r.received ? '✅' : '❌'} SIM ${r.fromSlot != null ? r.fromSlot + 1 : '?'} ${who(r.fromSub, r.from)} → ${r.to || who(r.toSub)}: ${r.error ? esc(r.error) : r.received ? `arrived in ${r.secs}s${r.receivedFrom ? ` from ${esc(r.receivedFrom)}${String(r.receivedFrom).replace(/\D/g, '').slice(-10) === String(r.from || '').replace(/\D/g, '').slice(-10) ? '' : ' (⚠️ not the sending SIM’s number)'}` : ''}${r.receivedOnSub != null && r.receivedOnSub !== r.toSub ? ` (⚠️ but on SIM sub ${r.receivedOnSub})` : ''}` : `NOT received — Android: ${ANDROID_SEND[r.send] || r.send}${r.radioError ? `, radio error ${r.radioError}` : ''}`}`)
  const ok = t.results.length === 2 && t.results.every(r => r.received)
  if (ok) return `🧪 Phone ${tag(d)} SIM test passed — both SIMs send and receive.\n${lines.join('\n')}`
  // Name exactly which SIM is down: a SIM's own text must reach the other SIM (its outbound leg arrived = it can send).
  const subs = [...new Set(t.results.map(r => r.fromSub).filter(s => s != null))]
  const okSub = (s) => !!t.results.find(r => r.fromSub === s)?.received
  const down = subs.filter(s => !okSub(s)), up = subs.filter(okSub)
  const name = (s) => { const r = t.results.find(x => x.fromSub === s) || t.results.find(x => x.toSub === s); return `SIM ${r && r.fromSub === s && r.fromSlot != null ? r.fromSlot + 1 : '?'} ${who(s, r && r.fromSub === s ? r.from : null)}` }
  const head = down.length ? `🔴 <b>Down: ${down.map(name).join(', ')}</b> — its text isn't getting through${up.length ? `. ✅ Working: ${up.map(name).join(', ')}` : ''}.` : '⚠️ SIM test found a problem.'
  return `🧪 Phone ${tag(d)} SIM test found a problem:\n${head}\n${lines.join('\n')}\nSent but not received usually means the carrier or roaming partner drops the text (weak signal, SMS roaming off, plan without SMS).`
}
const esc = (x) => String(x).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
// Plain-words reason a phone reports no SIM lines.
function whyNoLines(d) {
  const g = d?.diag; if (!g) return 'update the app (Nomadly Setup → Update) to see why'
  if (g.permPhone === false) return 'Phone permission is off in the app'
  if (g.airplane) return 'airplane mode is on'
  if (g.linesError || g.error || g.subsError) return `Android error: ${g.linesError || g.error || g.subsError}`
  const st = (g.simStates || []).join(', ')
  // (Android only lists downloaded-but-off eSIMs to carrier apps, so "switched off" and "none" look the same from here.)
  if (g.activeSubs === 0) return `no active SIM — Settings → Network & internet → SIMs: add the eSIMs and turn each on (slots: ${st || '?'})`
  return `Android reports ${g.activeSubs} active SIM(s) but none reached the app (slots: ${st || '?'})`
}
// Latest Gateway app build (static/nomadly-gateway.json, written with each APK build).
const APP_JSON = require('path').join(__dirname, '..', '..', 'static', 'nomadly-gateway.json')
let appCache = { at: 0, v: null }
const appInfo = () => { if (Date.now() - appCache.at > 60000) { try { appCache = { at: Date.now(), v: JSON.parse(require('fs').readFileSync(APP_JSON, 'utf8')) } } catch (_) { appCache = { at: Date.now(), v: null } } } return appCache.v }
const apkUrl = () => `${String(process.env.SELF_URL || '').replace(/\/+$/, '')}/sms-app/gateway.apk`
// "Pixel-1 (GW-…) · 📞 +1901…, +1615…" — every phone alert names the phone, its ID and its line numbers.
const nums = (d) => (d?.lines || []).map(l => l.number).filter(Boolean)
const tag = (d) => `<b>${d.name || d._id}</b>${d.name && d.name !== d._id ? ` (${d._id})` : ''}${nums(d).length ? ` · 📞 ${nums(d).join(', ')}` : ''}`
// One-tap [Approve] / [Remove] buttons under a new-phone alert (handled in bot.js onPhoneAction).
const approveKb = (ids) => ({ inline_keyboard: ids.map(id => [{ text: `✅ Approve ${id}`, callback_data: `gwd:a:${id}` }, { text: '🗑 Remove', callback_data: `gwd:r:${id}` }]) })
const online = (d) => !!d && !!d.approved && !d.paused && !d.removed && !!d.lastSeen && Date.now() - new Date(d.lastSeen).getTime() < OFFLINE_MS
const devices = () => C('bsGwDevices').find({ removed: { $ne: true } }).toArray()
const err = (message, kind, status) => Object.assign(new Error(message), { kind, status: status || null })
async function lineOf(match) {
  for (const d of await devices()) { const l = (d.lines || []).find(match(d)); if (l) return { d, l } }
  return null
}
const byIccid = (iccid) => lineOf((d) => (l) => lineId(d._id, l.subId) === iccid)
const byNumber = (num) => lineOf(() => (l) => l.number === norm(num))
const onlineLineCount = async () => (await devices()).filter(online).reduce((s, d) => s + (d.lines || []).filter(l => l.number).length, 0)
const approvedCount = () => C('bsGwDevices').countDocuments({ approved: true, removed: { $ne: true } })

// ---------- provider interface (same shape as provider-spenza) ----------
const accounts = () => [{ id: ID, n: 0, key: ID, secret: null, imei: '', email: '' }]
const smsRate = () => ({ limit: null, remaining: null, resetAt: null, at: 0 })
async function sendSms({ from, to, text, key }) {
  const hit = await byNumber(from)
  if (!hit) throw err(`No paired phone has the number ${from}`, 'permanent', 404)
  if (!online(hit.d)) throw err(`Phone ${hit.d.name || hit.d._id} is offline or paused`, 'temporary', 503)
  const job = { _id: String(key), deviceId: hit.d._id, subId: hit.l.subId, from: hit.l.number, to, text, status: 'queued', at: new Date() }
  try { await C('bsGwJobs').insertOne(job) } catch (e) {
    if (e.code !== 11000) throw e
    // Same message again (retry or restart): never text twice — follow the existing job; requeue it only if it never left the phone.
    await C('bsGwJobs').updateOne({ _id: job._id, $or: [{ status: 'cancelled' }, { status: 'failed', kind: { $in: ['rate', 'temporary'] } }] }, { $set: { status: 'queued', deviceId: job.deviceId, subId: job.subId, from: job.from, at: new Date() }, $unset: { error: 1, kind: 1, code: 1 }, $inc: { tries: 1 } })
  }
  const start = Date.now()
  for (;;) {
    const j = await C('bsGwJobs').findOne({ _id: job._id })
    if (j.status === 'sent') return { ok: true, providerId: j._id, resp: JSON.stringify({ via: 'phone', device: j.deviceId, subId: j.subId }) }
    if (j.status === 'failed') throw err(j.error || 'Phone could not send', j.kind || 'permanent', j.code || null)
    if (j.status === 'queued' && Date.now() - start > QUEUE_MS()) {
      const r = await C('bsGwJobs').updateOne({ _id: j._id, status: 'queued' }, { $set: { status: 'cancelled', cancelledAt: new Date() } })
      if (r.modifiedCount) throw err(`Phone ${hit.d.name || hit.d._id} did not pick the text up`, 'temporary', 504)
      continue
    }
    if (j.status === 'claimed' && Date.now() - start > SEND_MS()) { await C('bsGwJobs').updateOne({ _id: j._id, status: 'claimed' }, { $set: { unconfirmed: true } }); return { ok: true, providerId: j._id, resp: '{"via":"phone","unconfirmed":true}' } }
    await sleep(POLL_MS())
  }
}
async function listSims() {
  const out = []
  for (const d of await devices()) for (const l of d.lines || []) if (l.number) out.push({ iccid: lineId(d._id, l.subId), phoneNumber: l.number, status: online(d) ? 'ACTIVE' : 'INACTIVE', device: { imei: d._id } })
  return out
}
async function getSim(iccid) {
  const hit = await byIccid(iccid)
  if (!hit) throw err('This line is no longer in a paired phone', 'permanent', 404)
  return { iccid, status: online(hit.d) ? 'ACTIVE' : 'INACTIVE', device: { imei: hit.d._id }, mdn: hit.l.number }
}
const serviceState = async () => ({ sms: true })
const subscription = async () => ({ status: 'ACTIVE', endDate: new Date(Date.now() + 30 * 86400000).toISOString() })
const credit = async () => 1e6
const plan = async () => ({ planId: 'phone', simId: null, cost: 0 })
const provision = async () => { throw err('Phone lines are not bought — put an eSIM in a gateway phone', 'permanent') }
const replaceNumber = async () => { throw err('A phone line cannot change its number by API', 'permanent') }
const ok = async () => ({ ok: true })
const registerWebhook = async (url) => ({ url, statusUrl: 'phones', signingSecret: null, simulated: true })

// ---------- identity + admin ----------
// Fixed ID from the phone itself (Android ID + model): same phone → same ID after reinstalls; the admin gives it a name.
const deviceIdOf = (hwId, model) => {
  const m = String(model || 'PHONE').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10) || 'PHONE'
  const h = BigInt('0x' + hash(`gw|${hwId}`).slice(0, 12)).toString(32).toUpperCase().slice(0, 6).padStart(6, '0')
  return `GW-${m}-${h}`
}
async function setDevice(id, set) {
  id = String(id || '').toUpperCase(); const r = await C('bsGwDevices').updateOne({ _id: id, removed: { $ne: true } }, { $set: { ...set, updatedAt: new Date() } }); return r.matchedCount ? { ok: true } : { error: `No phone ${id}` } }
async function status() {
  const since = new Date(new Date().toISOString().slice(0, 10))
  const sent = Object.fromEntries((await C('bsGwJobs').aggregate([{ $match: { status: 'sent', at: { $gte: since } } }, { $group: { _id: { d: '$deviceId', s: '$subId' }, n: { $sum: 1 } } }]).toArray()).map(r => [`${r._id.d}:${r._id.s}`, r.n]))
  return (await devices()).map(d => ({ id: d._id, name: d.name, model: d.model || null, approved: !!d.approved, online: online(d), paused: !!d.paused, lastSeen: d.lastSeen || null, battery: d.battery ?? null, charging: !!d.charging, appVersion: d.appVersion || null, managed: !!d.managed, limitControl: !!d.limitControl, selfTest: d.selfTest || null, signal: d.signal ?? null, noLines: (d.lines || []).length ? null : whyNoLines(d), smsLimit: d.smsLimit ?? null, lines: (d.lines || []).map(l => ({ ...l, today: sent[`${d._id}:${l.subId}`] || 0 })) }))
}

// ---------- phone API (Authorization: Bearer <device token>) ----------
async function auth(req) {
  const t = String(req.headers?.authorization || '').replace(/^Bearer\s+/i, '')
  return t ? C('bsGwDevices').findOne({ tokenHash: hash(t), removed: { $ne: true } }) : null
}
const deny = { status: 401, body: { error: 'unknown device' } }
// A SIM is ready for texting once the phone reports its number on a real network (not "No service"/emergency/searching).
const registered = (l) => !!(l && l.number && !/no service|emergency|searching|sim not|absent/i.test(l.carrier || '')) // no carrier reported (older app) = assume registered
const KIND = { 1: 'temporary', 2: 'temporary', 4: 'temporary', 5: 'rate', 100: 'temporary' } // Android SmsManager result codes; 100 = SIM gone or number changed (app refused to send)
// A number the phone reports with no active line behind it (SIM change missed: restart, deploy, blank report) is picked up on
// the next heartbeat instead of the 5-min sync — at most once a minute per phone (a spent SIM stays out and isn't retried hot).
const untrackedAt = new Map()
async function untracked(d, lines) {
  const ids = lines.filter(l => l.number).map(l => lineId(d._id, l.subId)); if (!ids.length || Date.now() - (untrackedAt.get(d._id) || 0) < 60e3) return false
  const live = await C('bsEsims').find({ account: ID, iccid: { $in: ids }, status: { $nin: ['replaced', 'failed', 'expired', 'retired', 'released'] } }).project({ iccid: 1, msisdn: 1 }).toArray()
  const miss = lines.some(l => l.number && !live.some(e => e.iccid === lineId(d._id, l.subId) && e.msisdn === l.number))
  if (miss) untrackedAt.set(d._id, Date.now())
  return miss
}
const http = {
  // No login: the phone announces itself, then waits until an admin approves it (/bulkphones approve GW-…).
  async register(req) {
    const b = req.body || {}, hwId = String(b.hwId || '').slice(0, 64), model = String(b.model || '').slice(0, 40)
    if (!/^[\w-]{6,64}$/.test(hwId)) return { status: 400, body: { error: 'missing device id' } }
    const id = deviceIdOf(hwId, model), token = crypto.randomBytes(24).toString('hex'), old = await C('bsGwDevices').findOne({ _id: id })
    if (old?.hwHash && old.hwHash !== hash(hwId)) return { status: 409, body: { error: 'Device ID clash — contact support' } }
    if (!old && await C('bsGwDevices').countDocuments({ approved: { $ne: true }, removed: { $ne: true } }) >= 20) return { status: 429, body: { error: 'Too many phones waiting for approval' } }
    // Re-install / update on an approved phone (same hardware ID, which only our signed app can read) keeps its approval;
    // a new phone, or a removed one coming back, must be approved again. The old token stops working either way.
    const keep = !!(old?.approved && !old.removed && old.hwHash === hash(hwId))
    await C('bsGwDevices').updateOne({ _id: id }, { $set: { tokenHash: hash(token), hwHash: hash(hwId), model, approved: keep, removed: false, registeredAt: new Date() }, $setOnInsert: { name: id, lines: [], createdAt: new Date() } }, { upsert: true })
    if (keep) { require('./core').adminAlert(`📱 Phone ${tag(old)} re-installed the gateway app — same phone, still approved.`); return { status: 200, body: { deviceId: id, token, name: old.name || id, approved: true } } }
    require('./core').adminAlert(`📱 Phone <b>${old?.name && old.name !== id ? old.name + ' — ' : ''}${id}</b> (${model || 'Android'}) ${old ? 're-installed the gateway app' : 'wants to join as a BulkSMS gateway'}${nums(old).length ? ` · 📞 was ${nums(old).join(', ')}` : ''}.\nTap Approve to let it send, or Remove if you don't know this phone. Name it later: /bulkphones name ${id} Pixel-1`, approveKb([id]))
    return { status: 200, body: { deviceId: id, token, name: old?.name || id, approved: false } }
  },
  async heartbeat(req) {
    const d = await auth(req); if (!d) return deny
    const b = req.body || {}
    const lines = (Array.isArray(b.lines) ? b.lines : []).slice(0, 4).map(l => ({ subId: Number(l.subId), slot: Number(l.slot ?? -1), number: norm(l.number), carrier: String(l.carrier || '').slice(0, 40), signal: Number.isInteger(l.signal) && l.signal >= 0 && l.signal <= 4 ? l.signal : null })).filter(l => Number.isInteger(l.subId))
    const gotSim = simChange(d, lines, await require('./core').birdCheckNumber().catch(() => null))
    await C('bsGwDevices').updateOne({ _id: d._id }, { $set: { lines, ...(lines.length ? { lastLines: lines } : {}), lastSeen: new Date(), battery: Number(b.battery ?? -1), charging: !!b.charging, signal: lines.reduce((m, l) => (l.signal != null && (m == null || l.signal > m) ? l.signal : m), null), diag: cleanDiag(b.diag), ...(b.selfTest ? { selfTest: cleanSelfTest(b.selfTest) } : {}), appVersion: String(b.appVersion || '').slice(0, 20), versionCode: Number(b.versionCode) || null, managed: !!b.managed, limitControl: !!b.limitControl, smsLimit: b.smsLimit ?? null }, ...(d.rebootReq || d.selfTestReq ? { $unset: { ...(d.rebootReq ? { rebootReq: 1 } : {}), ...(d.selfTestReq ? { selfTestReq: 1 } : {}) } } : {}) })
    if (b.selfTest) { const t = cleanSelfTest(b.selfTest); const ids = await require('./core').simEsimMap(d._id).catch(() => ({})); require('./core').adminAlert(selfTestText({ ...d, lines }, t, ids)); if (d.approved) await require('./core').applySelfTest({ ...d, lines }, t).catch(() => {}) }
    // New SIM: check it as soon as it has registered on the network (each heartbeat while a line on this phone is under test).
    const testing = d.approved && await C('bsEsims').countDocuments({ account: ID, iccid: { $regex: `^gw-${d._id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-` }, status: 'testing' }, { limit: 1 })
    if (d.approved && (gotSim || testing || await untracked(d, lines))) require('./core').checkNewLines()
    // New / returned SIM with another SIM in the phone: the phone texts each way between them — once BOTH have registered
    // (a test fired the second a fresh eSIM appears always fails: it isn't on the network yet).
    const want = gotSim || !!d.pairTestPending, ready2 = lines.filter(registered).length >= 2
    const birdOn = !!(await require('./core').cfg()).birdCheckNumber && require('../bird').enabled() // Bird receives the checks — no SIM-to-SIM test
    const pairTest = want && ready2 && !birdOn
    if (want !== !!d.pairTestPending || pairTest) await C('bsGwDevices').updateOne({ _id: d._id }, { $set: { pairTestPending: want && !ready2 } })
    // Managed (QR-provisioned) phones update themselves silently and can be rebooted from the bot.
    const app = appInfo(), update = d.approved && app && Number(b.versionCode) < app.versionCode ? { versionCode: app.versionCode, url: apkUrl() } : null
    const smsLimit = Number((await require('./core').cfg()).phoneSmsLimit) || 0
    return { status: 200, body: { ok: true, id: d._id, name: d.name, approved: !!d.approved, paused: !!d.paused, ...(smsLimit > 0 ? { smsLimit } : {}), ...(update ? { update } : {}), ...(d.rebootReq && d.approved ? { reboot: true } : {}), ...((d.selfTestReq || pairTest) && d.approved ? { selfTest: true } : {}) } }
  },
  async jobs(req) {
    const d = await auth(req); if (!d) return deny
    const wait = Math.min(25, Math.max(0, Number(req.query?.wait) || 0)) * 1000, start = Date.now(), out = []
    for (;;) {
      await C('bsGwDevices').updateOne({ _id: d._id }, { $set: { lastSeen: new Date() } })
      const cur = await C('bsGwDevices').findOne({ _id: d._id })
      if (!cur?.approved) return { status: 200, body: { jobs: [], pending: true } }
      if (cur.paused || cur.removed) return { status: 200, body: { jobs: [], paused: true } }
      while (out.length < 5) {
        const r = await C('bsGwJobs').findOneAndUpdate({ deviceId: d._id, status: 'queued' }, { $set: { status: 'claimed', claimedAt: new Date() } }, { sort: { at: 1 }, returnDocument: 'after' }), j = r?.value !== undefined ? r.value : r
        if (!j) break
        out.push({ id: j._id, subId: j.subId, from: j.from, to: j.to, text: j.text })
      }
      if (out.length || Date.now() - start >= wait) return { status: 200, body: { jobs: out } }
      await sleep(POLL_MS())
    }
  },
  async result(req) {
    const d = await auth(req); if (!d) return deny
    const b = req.body || {}, sent = b.status === 'sent'
    const set = sent ? { status: 'sent', sentAt: new Date() } : { status: 'failed', error: String(b.error || `Android error ${b.code ?? '?'}`).slice(0, 200), code: b.code ?? null, kind: KIND[b.code] || 'permanent' }
    const r = await C('bsGwJobs').updateOne({ _id: String(b.id), deviceId: d._id, status: { $in: ['claimed', 'queued'] } }, { $set: { ...set, resultAt: new Date(), ...(b.unconfirmed ? { unconfirmed: true } : {}), ...(Number.isFinite(b.radioError) ? { radioError: b.radioError } : {}) } })
    // A result after the engine stopped waiting (unconfirmed): pass a failure on as a delivery report.
    if (!r.modifiedCount && !sent) await require('./core').recordStatus(JSON.stringify(b), { messageId: String(b.id), status: 'failed', error: set.error })
    return { status: 200, body: { ok: true } }
  },
  async delivery(req) {
    const d = await auth(req); if (!d) return deny
    const b = req.body || {}, j = await C('bsGwJobs').findOne({ _id: String(b.id), deviceId: d._id })
    if (!j) return { status: 200, body: { ok: false } }
    const state = b.status === 'delivered' ? 'delivered' : 'failed'
    await C('bsGwJobs').updateOne({ _id: j._id }, { $set: { delivery: state, deliveryAt: new Date() } })
    // The report can beat the engine marking the text sent: retry a few times until the text carries its provider id.
    const apply = async (n) => {
      const m = await C('bsMessages').findOne({ _id: j._id }, { projection: { providerId: 1 } })
      if (m && !m.providerId && n < 5) return setTimeout(() => apply(n + 1).catch(() => {}), 2000)
      await require('./core').recordStatus(JSON.stringify({ id: j._id, s: state, n }), { messageId: j._id, status: state, to: j.to, from: j.from, error: b.error || null })
    }
    await apply(0)
    return { status: 200, body: { ok: true } }
  },
  async inbound(req) {
    const d = await auth(req); if (!d) return deny
    const b = req.body || {}, l = (d.lines || []).find(x => x.subId === Number(b.subId)) || (d.lines || [])[0]
    if (!l?.number || !b.from || !b.text) return { status: 200, body: { ok: false } }
    const body = { from: norm(b.from), to: l.number, text: String(b.text).slice(0, 2000), id: `gw-${d._id}-${String(b.id || hash(`${b.from}|${b.text}|${b.at}`)).slice(0, 40)}` }
    await require('./core').onWebhook(JSON.stringify(body), {}, body, { verified: true })
    return { status: 200, body: { ok: true } }
  },
}

// Connection alerts while BulkSMS sends from the phones: phone offline/back, no phone connected, SIM without number,
// low battery, phones waiting for approval. once(key) = true the first time a key is seen (keys carry the hour/day).
async function watch(alert, once, onBack) {
  const hour = new Date().toISOString().slice(0, 13), day = hour.slice(0, 10), all = await devices()
  const approved = all.filter(d => d.approved), up = approved.filter(online)
  for (const d of approved) {
    const now = online(d) ? 'online' : d.paused ? 'paused' : 'offline'
    if (d.link && d.link !== now && now !== 'paused') alert(now === 'online' ? `🟢 Phone ${tag(d)} is connected again — its ${(d.lines || []).length} line(s) get a delivery check first and send again once it passes.` : `🔴 Phone ${tag(d)} lost connection (last contact ${d.lastSeen ? Math.round((Date.now() - new Date(d.lastSeen).getTime()) / 60000) + ' min ago' : 'never'}). Its lines sit out; queued texts move to other phones. Check power, Wi-Fi and that the Gateway app is ON.`)
    if (d.link !== now) await C('bsGwDevices').updateOne({ _id: d._id }, { $set: { link: now } })
    if (d.link && d.link !== now && now === 'online' && onBack) await onBack(d).catch(() => {})
    if (!online(d)) continue
    for (const l of d.lines || []) if (!l.number && await once(`gw-nonum:${d._id}:${l.subId}:${day}`)) alert(`⚠️ Phone ${tag(d)}: SIM ${l.slot + 1} (${l.carrier || '?'}) has no number — type it in the Gateway app, or that SIM can't send.`)
    if (!(d.lines || []).length && await once(`gw-nosim:${d._id}:${day}`)) alert(`⚠️ Phone ${tag(d)} is connected but reports no active SIM — ${whyNoLines(d)}.`)
    if (d.battery >= 0 && d.battery < 20 && !d.charging && await once(`gw-batt:${d._id}:${hour}`)) alert(`🔋 Phone ${tag(d)} battery ${d.battery}% and not charging — plug it in.`)
  }
  const block = `${day}-${Math.floor(new Date().getUTCHours() / 6)}` // reminder every 6 h while nothing is connected
  if (!up.length && await once(`gw-none:${block}`)) alert(approved.length ? `🚨 <b>Phone gateway: no phone connected</b> (${approved.length} approved, 0 online). BulkSMS can't send — texts wait in the queue. Check the phones' power, internet and the Gateway app.` : '🚨 <b>Phone gateway: no phone approved yet.</b> BulkSMS can\'t send. Install the app (/bulkphones app) and approve the phone.')
  const pending = all.filter(d => !d.approved)
  if (pending.length && await once(`gw-pending:${day}`)) alert(`⏳ ${pending.length} phone(s) waiting for approval: ${pending.map(d => d._id).join(' · ')}`, approveKb(pending.slice(0, 8).map(d => d._id)))
  return { approved: approved.length, online: up.length }
}

module.exports = { selfTestText, cleanSelfTest, tag, appInfo, apkUrl, whyNoLines, watch, ID, isGw, bind, online, onlineLineCount, approvedCount, lineId, deviceOf, deviceIdOf, setDevice, status, http, name: 'phones', MAX_ACCOUNTS: 1, dry, configured: () => true, sharedMain: () => false, accounts, smsRate, sendSms, listSims, getSim, serviceState, subscription, cancelSubscription: ok, credit, plan, provision, replaceNumber, setSms: ok, assign: ok, registerWebhook, norm, registered }
