'use strict'
// eSIM BulkSMS engine (USA/Canada). One shared database for every bot (env BULK_ESIM_MONGO_URL / BULK_ESIM_DB, else the bot's own DB):
// eSIM pool, quotas, bookings, campaigns, the send queue, sessions, inbound routing, health, credit watch and reports.
// Customer id (cid) = `${brand}:${chatId}`. Only one process sends (leader lock); each bot delivers its own customers' notices (bsNotify).
const crypto = require('crypto')
const axios = require('axios')
const { MongoClient } = require('mongodb')
const P = require('./provider')
const GW = P.gateway
const U = require('./url-check')
const MW = require('../msg-watch')
const { validUsCa, quietWait, hourOpen } = require('./tz')

const DEFAULTS = {
  defaultDailyLimit: 20000, maxCustomerLimit: 20000, resetHourUtc: 0, countSegments: true, refundFailed: true, quietStart: 6, quietEnd: 21, freeOneSends: 0, oneGuardNumbers: 10, oneGuardSimilar: 5, oneGuardSlowMin: 10, oneGuardDailyFree: 300, oneGuardNewDays: 3, swapUndelivered: 5, swapUndeliveredTo: 3,
  platformPerMin: 30, rateMargin: 2, esimPerMin: 10, sendLanes: 6, platformDailyLimit: 40000, slotUtilization: 0.8,
  minVolume: 500, validatedMinVolume: 100, maxVolume: 20000, pricePlain: 0.10, priceLink: 0.10, freeBookings: false, freeVolume: 500, holdMinutes: 15, testSends: 0, scheduleDiscountPct: 10, scheduleMinHours: 24, replyFee: 20, testsPerDay: 4, testsPerWeek: 10, freeTestsPerDay: 0, numberCheck: true, lookupCost: 0.0025, lookupDays: 30,
  minEsims: 2, monitorEsims: 0, testerEsims: 1, testerRenumberDaily: true, maxEsims: 0, autoProvision: true, manualApproval: false, provisionThreshold: 0.8, provisionBudget: 0,
  minCredit: 0, healthEveryMin: 10, testEveryHours: 3, checkDigestHours: 24, checkAlerts: true, sessionHours: 48, emergencyStop: false,
  perOrderSims: false, textsPerSim: 500, simOverflowPct: 20, restDays: 2, reuseResting: false, reuseMinPlanDays: 3, reuseMaxFailPct: 30, reuseMaxStopPct: 3, emailRefundHours: 24, sharedPerMin: 25, allocAheadHours: 6, allocMaxFails: 3,
  esimDailyLimit: 400, warmupDays: 0, warmupStart: 50, leadDays: 1, reserveBooking: false, demandDays: 14, providerSmsCost: 0.01, creditWarnDays: 3, renewalWindowDays: 30, autoReplace: true, reorderProviderFails: false, maxReplacesPerDay: 3, cancelDeadAfterDays: 3, checkEveryTexts: 50, checkEveryTextsNoDlr: 10, warmStaleMin: 60, warmLeadMin: 15, apiFailsToReplace: 3, planHoldHours: 48, orderRebuyMax: 2, platformPerMinAuto: true,
  phoneDailyLimit: 500, phonePerMin: 6, // phone gateway (/bulkphones on): texts per phone line per day, per line per minute
  phoneDeviceDailyLimit: 1000, // texts per phone per day, all its lines together
  reconnectSettleSec: 90, reconnectCheckMin: 4, phoneCheckTimeoutMin: 4, newSimGraceSec: 75, birdCheckNumber: '+18882116196', twoStepChecks: true, // line checks: each SIM texts this Bird number; received = SIM works ('' = SIM-to-SIM checks) // phone back online: let the radio settle before its check; quicker retry if a text is lost
  liveProofMin: 8, // a line that sent a real text / got a reply in the last N min is NOT paused on a missed loopback check
  phoneLineBudget: 250, phoneLineWarnAt: 200, phoneLineCloseAt: 140, spentRemind: true, spentRemindMin: 10, // phone eSIM: lifetime campaign texts, then it's swapped (admin reminded every N min); dies after phoneLineCloseAt → budget counts as complete
  lineFailPause: 5, lineNoServicePause: 3, lineRecheckMin: 30, // phone line pauses after N failed texts in a row (or M 'no service'), re-checked every K min
  phoneSmsLimit: 10000, // Android texting limit pushed to phones that unlocked it once (Shizuku) — /bulkset phoneSmsLimit N
}
const today = () => new Date().toISOString().slice(0, 10)
const daysAhead = (date) => Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(today())) / 86400000)
// Age of a line (in days, first day = 1) on `date`, and how many texts a line of that age may send that day (warm-up ramp).
const lineAge = (at, date) => Math.max(1, Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(new Date(at).toISOString().slice(0, 10))) / 86400000) + 1)
const lineCap = (c, age) => (age >= c.warmupDays ? c.esimDailyLimit : Math.max(c.warmupStart, Math.round((c.esimDailyLimit * age) / c.warmupDays)))
const LIVE_BOOKING = ['pending', 'awaiting_payment', 'confirmed', 'provisioning', 'scheduled', 'processing']
const USABLE = ['active', 'available', 'allocated']
const GOOD_HEALTH = ['healthy', 'degraded']
const PLAN_GONE = /SUBSCRIPTION_NOT_FOUND|No active or cancel-scheduled subscription/i
const GONE = ['replaced', 'failed', 'expired', 'retired', 'released']
// A conclusively-failed gateway line (SIM sat in the phone and never delivered) gets at most this many automatic second
// chances before it stops being auto-revived every sync. Prevents the test→fail→retire→revive loop on a dead line.
const REVIVE_MAX = 1
const AUX = ['monitor', 'tester']
const SERVICE = { role: { $nin: AUX } }
// A conclusively SEND-dead line: it can no longer send, but if its SIM is still in a phone and on a network it can still
// RECEIVE. Such a line is reused only as the RECEIVE end of a two-way check (a lone healthy line is still provable: its text
// reaching the dead line proves it can send). The dead line is never scored by that check and never rejoins the sending pool.
const SEND_DEAD_STATUS = ['failed', 'suspended', 'retired', 'released']
const SEND_DEAD_HEALTH = ['suspended', 'technically_failed', 'provider_restricted', 'sending_failure', 'plan_missing']
const sendDead = (x) => !!x && (SEND_DEAD_STATUS.includes(x.status) || SEND_DEAD_HEALTH.includes(x.health))
// Lines that carry campaign texts: on a phone gateway the tester sends campaigns too (both SIMs), so only the monitor is
// excluded; on Spenza the tester/monitor are dedicated and never send. Used for customer-facing capacity and send-readiness.
const SENDERS = (c) => (c.route === 'phones' ? { role: { $ne: 'monitor' } } : SERVICE)
const TESTER_BUSY = ['purchasing', 'provisioning', 'testing', 'suspended', 'degraded', ...USABLE]
const STOP = /^(stop|stop all|stopall|unsubscribe|cancel|end|quit|optout|opt out)$/
const HELP = /^(help|info)$/
const kw = (t) => String(t || '').toLowerCase().replace(/[^a-z ]/g, ' ').trim().replace(/\s+/g, ' ')
// Appended to every first-contact text (campaigns, tests, one-off texts).
const OPT = '\nReply STOP to opt out'
const BLOCKS = { reason: { $ne: 'STOP' } } // a recipient's STOP is recorded (stats, opt-out watch) but never blocks texting them
const LINK = /(https?:\/\/|www\.|\b[a-z0-9][a-z0-9-]*(?:\.[a-z0-9-]+)*\.[a-z]{2,24}\b)/i
const LINK_G = /(https?:\/\/\S+|www\.\S+|\b[a-z0-9][a-z0-9-]*(?:\.[a-z0-9-]+)*\.[a-z]{2,24}\b\S*)/gi
const PHONE_G = /\+?\d[\d\s().-]{5,}\d/g
const hasPhone = (t) => (String(t).match(PHONE_G) || []).some(x => { const d = x.replace(/\D/g, '').length; return d >= 10 || (d === 7 && /^\d{3}[\s.-]\d{4}$/.test(x)) })
const hasLinkOrPhone = (t) => LINK.test(t) || hasPhone(t)
const E = (error, ...args) => ({ error, args })
const MIN = 60000, HOUR = 3600000, DAY = 86400000

let S = null
const C = (n) => S.db.collection(n)
const id = (p) => `${p}_${crypto.randomBytes(6).toString('hex')}`
const cidOf = (brand, chatId) => `${brand}:${chatId}`
// GSM 03.38: basic set = 1 septet, extension set (^{}\[~]|€) = 2 septets (escape + char); anything else (incl. ` and emoji) → UCS-2.
const GSM_CHAR = /[\x20-\x5F\x61-\x7E\n\r£¥èéùìòÇØøÅåΔΦΓΛΩΠΨΣΘΞÆæßÉ¡ÄÖÑÜ§¿äöñüà€]/
const GSM_EXT = /[\^{}\\\[~\]|€]/
const isGsm = (t) => [...String(t || '')].every(c => GSM_CHAR.test(c))
// Segments exactly as the phone splits them: 160/153 septets (an escape pair never splits) or 70/67 UTF-16 units (an emoji never splits).
const segs = (t) => {
  const s = String(t || ''), gsm = isGsm(s), cost = (ch) => (gsm ? (GSM_EXT.test(ch) ? 2 : 1) : ch.length), chars = [...s]
  const total = chars.reduce((n, ch) => n + cost(ch), 0)
  if (total <= (gsm ? 160 : 70)) return 1
  const cap = gsm ? 153 : 67; let parts = 1, used = 0
  for (const ch of chars) { const k = cost(ch); if (used + k > cap) { parts++; used = 0 } used += k }
  return parts
}
// Non-GSM characters force UCS-2 (70-char SMS instead of 160). Homoglyphs like a Cyrillic "А" hide in pasted text, so
// list the offenders (deduped, with their names) to tell the user exactly what to replace.
const NAMES = { '\u0410': 'Cyrillic А', '\u0430': 'Cyrillic а', '\u0415': 'Cyrillic Е', '\u0435': 'Cyrillic е', '\u041E': 'Cyrillic О', '\u043E': 'Cyrillic о', '\u0421': 'Cyrillic С', '\u0441': 'Cyrillic с', '\u0420': 'Cyrillic Р', '\u0440': 'Cyrillic р', '\u2019': 'curly quote', '\u2018': 'curly quote', '\u201C': 'curly quote', '\u201D': 'curly quote', '\u2013': 'en-dash', '\u2014': 'em-dash', '\u2026': 'ellipsis', '\u00A0': 'non-breaking space' }
const badChars = (t) => [...new Set([...String(t || '')].filter(c => !GSM_CHAR.test(c)))]
const showBad = (chars) => chars.map(c => NAMES[c] ? `“${c}” (${NAMES[c]})` : c === ' ' ? 'space' : `“${c}”`).join(', ')
// Country code required: +1XXXXXXXXXX / 1XXXXXXXXXX / 001XXXXXXXXXX. A bare 10-digit number is rejected (customer is told to add +1).
const normPhone = (p) => { const d = String(p || '').trim().replace(/^00/, '').replace(/[^\d]/g, ''); return d.length === 11 && d[0] === '1' ? `+${d}` : '' }
const noCountryCode = (t) => !/^\s*(\+|00)/.test(String(t)) && String(t).replace(/\D/g, '').length === 10

// Settings + the Spenza accounts in use: each account has its own SMS rate (platformPerMin, or the limit Spenza reported in its
// headers), credit and forecast; `low` = balance under the floor → its lines sit out until it is topped up.
async function cfg() {
  const stored = (await C('bsConfig').findOne({ _id: 'settings' }))?.values || {}
  P.setRoute((await C('bsConfig').findOne({ _id: 'route' }))?.value)
  const c = { ...DEFAULTS, perOrderSims: P.sharedMain(), ...stored, route: P.route() }, docs = await C('bsAccounts').find({}).toArray() // per-order eSIMs come with the shared main account unless set
  c.accounts = P.accounts().map(a => { const d = docs.find(x => x._id === a.id) || {}; return { id: a.id, n: a.n, perMin: Math.max(1, ((c.platformPerMinAuto && d.perMin) || c.platformPerMin) - (c.rateMargin || 0)), limitPerMin: (c.platformPerMinAuto && d.perMin) || c.platformPerMin, low: !!d.low, orderBlockedBal: d.orderBlockedBal ?? null, credit: d.credit ?? null, forecast: d.forecast || null, suspended: !!d.suspended, status: d.status || 'active' } }).filter(a => a.status !== 'disabled')
  // Shared with the eSIM sales account: BulkSMS keeps under its share of Spenza's per-account SMS limit.
  if (P.sharedMain() && c.route !== 'phones') for (const a of c.accounts) { a.perMin = Math.min(a.perMin, c.sharedPerMin); a.limitPerMin = Math.min(a.limitPerMin, c.sharedPerMin) }
  // Phones: a shared pool of the lines in the paired phones — nothing is bought, each line sends up to phoneDailyLimit a day.
  if (c.route === 'phones') { Object.assign(c, { perOrderSims: false, autoProvision: false, esimDailyLimit: c.phoneDailyLimit, esimPerMin: c.phonePerMin, warmupDays: 0 }); const n = await GW.onlineLineCount(); for (const a of c.accounts) a.perMin = a.limitPerMin = Math.max(1, n * c.phonePerMin) }
  if (c.perOrderSims) c.testerEsims = Math.max(c.testerEsims, 2) // two test lines take turns (dutyTester)
  c.priceLink = c.pricePlain // one price for any content
  S.rateMargin = c.rateMargin || 0 // header pacing stops this many sends before Spenza's own limit
  return c
}
const firstAccount = (c) => c.accounts[0]?.id || P.accounts()[0]?.id || 'spenza1'
const acctIds = (c) => c.accounts.map(a => a.id)
// Lines of the provider BulkSMS sends through now (phones or Spenza): the others sit out — no checks, alerts or cancels for them.
const routeQ = (c) => ({ account: { $in: [...acctIds(c), ...(c.route === 'phones' ? [] : [null])] } })
// Combined outbound rate of every account (each one is capped by Spenza on its own).
const ratePerMin = (c) => c.accounts.reduce((a, x) => a + x.perMin, 0) || c.platformPerMin
const setAccount = (id, set) => { const ins = { addedAt: new Date(), n: Number(String(id).replace(/\D/g, '')) || 1, status: 'active' }; for (const k of Object.keys(set)) delete ins[k]; return C('bsAccounts').updateOne({ _id: id }, { $set: { ...set, updatedAt: new Date() }, $setOnInsert: ins }, { upsert: true }) }
const roleTag = (e) => (e.role === 'tester' ? ' ⚠️ This is the test line — campaign testing is OFF for all customers until the replacement passes its delivery check.' : e.role === 'monitor' ? ' (monitor line)' : '')
const acctLabel = (id) => (P.isGw(id) ? 'phone gateway' : `BulkSMS account #${String(id).replace(/\D/g, '') || 1}`)
const dayKey = (t, c) => new Date(new Date(t).getTime() - (c.resetHourUtc || 0) * HOUR).toISOString().slice(0, 10)
const nextReset = (c) => { const d = new Date(Date.now() - c.resetHourUtc * HOUR); d.setUTCHours(0, 0, 0, 0); return new Date(d.getTime() + DAY + c.resetHourUtc * HOUR) }
const audit = (action, d = {}) => C('bsAudit').insertOne({ action, ...d, at: new Date() }).catch(() => {})
const incident = (type, d = {}) => C('bsIncidents').insertOne({ type, ...d, at: new Date() }).catch(() => {})
// Admin alerts: live, all 4 bots queue them in the shared DB and only the @Nomadlybot process delivers them (bot.js startNotices).
const ADMIN_BRAND = 'Nomadly'
const esc = (t) => String(t || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') // HTML-safe for Telegram parse_mode:'HTML'
const alert = (text, reply_markup) => {
  const msg = `🛰 <b>eSIM BulkSMS</b>\n${text}`
  if (P.dry() || !S?.db) { try { S?.notifyAdmin?.(msg) } catch (_) { /* best effort */ } return }
  C('bsNotify').insertOne({ brand: ADMIN_BRAND, type: 'admin', text: msg, ...(reply_markup ? { reply_markup } : {}), sent: false, at: new Date() }).catch(() => { try { S.notifyAdmin?.(msg) } catch (_) { /* best effort */ } })
}
// Customer notices go through the owning bot (it may live in another process).
// Public channel only shows clean, successful campaigns (none stopped for a flagged link, ≥90% sent).
const CHANNEL_MIN_RATE = 0.9
const notify = (cid, type, key, args = [], extra = {}) => { const [brand, chatId] = cid.split(':'); return C('bsNotify').insertOne({ brand, chatId, type, key, args, ...extra, sent: false, at: new Date() }) }

// ---------- customers + quota ----------
async function customer(brand, chatId, userInfo) {
  const cid = cidOf(brand, chatId)
  const op = { $setOnInsert: { brand, chatId: String(chatId), status: 'active', dailyLimit: null, createdAt: new Date() } }
  if (userInfo && (userInfo.username || userInfo.firstName)) {
    op.$set = { lastSeen: new Date() }
    if (userInfo.username) op.$set.username = userInfo.username
    if (userInfo.firstName) op.$set.firstName = userInfo.firstName
    if (userInfo.lastName) op.$set.lastName = userInfo.lastName
  }
  await C('bsCustomers').updateOne({ _id: cid }, op, { upsert: true })
  return C('bsCustomers').findOne({ _id: cid })
}
async function userTag(cid) {
  const cu = await C('bsCustomers').findOne({ _id: cid })
  if (!cu) return cid
  const name = [cu.firstName, cu.lastName].filter(Boolean).join(' ')
  return [cu.brand, cu.username ? `@${cu.username}` : '', name].filter(Boolean).join(' · ') || cid
}
async function usage(cid) {
  const c = await cfg(), cu = await C('bsCustomers').findOne({ _id: cid }), limit = cu?.dailyLimit ?? c.defaultDailyLimit
  const d = await C('bsDaily').findOne({ _id: `${cid}:${dayKey(Date.now(), c)}` })
  const used = d?.used || 0
  return { limit, used, remaining: Math.max(0, limit - used), pct: limit ? Math.round((used / limit) * 1000) / 10 : 0, resetAt: nextReset(c), delivered: d?.sent || 0, failed: d?.failed || 0, unit: c.countSegments ? 'SMS segments' : 'messages' }
}
// Atomic: never lets `used` pass the limit (a full day makes the upsert collide → rejected).
async function reserve(cid, n, c, day = dayKey(Date.now(), c)) {
  const cu = await C('bsCustomers').findOne({ _id: cid }), limit = cu?.dailyLimit ?? c.defaultDailyLimit
  try { await C('bsDaily').findOneAndUpdate({ _id: `${cid}:${day}`, used: { $lte: limit - n } }, { $inc: { used: n }, $setOnInsert: { cid, day, limit } }, { upsert: true }); return day } catch (e) { if (e.code === 11000) return null; throw e }
}
const unreserve = (cid, day, n, field) => C('bsDaily').updateOne({ _id: `${cid}:${day}` }, { $inc: { used: -n, ...(field ? { [field]: n } : {}) } })
const countDay = (cid, day, field) => C('bsDaily').updateOne({ _id: `${cid}:${day}` }, { $inc: { [field]: 1 } })

// ---------- pause / resume (credit watch, admin, provider auth) ----------
const state = async () => ({ reasons: [], ...((await C('bsConfig').findOne({ _id: 'state' })) || {}) })
async function pause(reason, note) {
  const r = await C('bsConfig').updateOne({ _id: 'state', reasons: { $ne: reason } }, { $addToSet: { reasons: reason }, $set: { [`notes.${reason}`]: note || null, pausedAt: new Date() } }, { upsert: true }).catch(e => (e.code === 11000 ? { modifiedCount: 0 } : Promise.reject(e)))
  if (r.modifiedCount || r.upsertedCount) { alert(reason === 'provider_credit' ? `⏸ New line buying PAUSED — ${note || reason}` : `⏸ Sending PAUSED — ${reason}${note ? `: ${note}` : ''}. Queued texts wait and continue automatically when it clears.`); incident('paused', { reason, note }) }
}
async function resume(reason) {
  const r = await C('bsConfig').updateOne({ _id: 'state', reasons: reason }, { $pull: { reasons: reason } })
  if (r.modifiedCount) { const left = (await state()).reasons; if (!left.length) await C('bsConfig').updateOne({ _id: 'state' }, { $unset: { pausedAt: 1 } }).catch(() => {}); alert(`▶️ ${reason} cleared. ${left.length ? `Still paused: ${left.join(', ')}` : 'Sending resumed.'}`); incident('resumed', { reason }) }
}
// Admin switch (/bulkoff · /bulkon): the whole service is unavailable on every bot + CloudIVR web — sending paused, no new orders.
let closedCache = false
const closed = async () => (closedCache = !!S.db && !!(await state()).reasons?.includes('closed'))
const closedCached = () => closedCache
// Single texts only (/bulkon singles): single texts, replies and test sends run; new campaigns and bookings are refused.
const campaignsClosed = async () => !!S.db && !!(await state()).campaignsClosed
async function setCampaignsClosed(on, by) {
  await C('bsConfig').updateOne({ _id: 'state' }, { $set: { campaignsClosed: !!on } }, { upsert: true }); audit('campaigns_closed', { on: !!on, by: by || 'admin' })
  return on || await closed() ? 0 : notifyWaitlist()
}
// Waitlist: customers who tapped "Notify me" while campaigns were closed get one message when they reopen.
async function joinWaitlist(cid) { const r = await C('bsWaitlist').updateOne({ _id: cid, notified: { $ne: false } }, { $set: { notified: false, at: new Date() } }, { upsert: true }).catch(e => (e.code === 11000 ? { already: true } : Promise.reject(e))); return { ok: true, already: !!r.already } }
const onWaitlist = async (cid) => !!(await C('bsWaitlist').findOne({ _id: cid, notified: false }))
const waitlistCount = () => C('bsWaitlist').countDocuments({ notified: false })
async function notifyWaitlist() {
  let n = 0
  for (const w of await C('bsWaitlist').find({ notified: false }).toArray()) {
    if ((await C('bsWaitlist').updateOne({ _id: w._id, notified: false }, { $set: { notified: true, notifiedAt: new Date() } })).modifiedCount) { await notify(w._id, 'waitlist', 'campaigns_open').catch(() => {}); n++ }
  }
  return n
}
let planCache = {}
async function planCost(account) { const k = account || 'spenza1', pc = planCache[k] || { at: 0, cost: 10 }; if (Date.now() - pc.at > 10 * MIN) { const p = await P.plan(account).catch(() => null); planCache[k] = { at: Date.now(), cost: p?.cost || pc.cost } } return planCache[k].cost }
// Credit forecast for one account: balance minus what is already promised (its share of queued prepaid texts — by its share of the
// service lines — plus its plan renewals due soon) minus the floor, and the runway at the last week's pace.
async function forecast(c, bal, account) {
  const wk = new Date(Date.now() - 7 * DAY), acc = account ? { account } : {}
  const [q] = await C('bsMessages').aggregate([{ $match: { direction: 'out', status: { $in: ['queued', 'processing', 'submitted'] }, test: { $ne: true } } }, { $group: { _id: null, parts: { $sum: '$segments' } } }]).toArray()
  const [vb] = await C('bsBookings').aggregate([{ $match: { campaignId: null, paymentStatus: 'paid', status: { $in: ['confirmed', 'scheduled', 'provisioning', 'processing'] } } }, { $group: { _id: null, parts: { $sum: '$volume' } } }]).toArray()
  const all = await liveCount(), mine = account ? await liveCount(account) : all, share = account ? (all ? mine / all : 1 / Math.max(1, c.accounts.length)) : 1
  const parts = Math.round(((q?.parts || 0) + (vb?.parts || 0)) * share)
  const cost = await planCost(account), renewals = await C('bsEsims').countDocuments({ ...acc, status: { $in: [...USABLE, 'testing'] }, expirationDate: { $ne: null, $lt: new Date(Date.now() + c.renewalWindowDays * DAY) } })
  const sent7 = await C('bsMessages').countDocuments({ direction: 'out', status: { $in: ['sent', 'delivered'] }, sentAt: { $gt: wk }, ...(account ? { account } : {}) })
  const [p7] = await C('bsAudit').aggregate([{ $match: { action: 'provision', at: { $gt: wk }, ...acc } }, { $group: { _id: null, usd: { $sum: '$cost' } } }]).toArray()
  const committed = Math.round((parts * c.providerSmsCost + renewals * cost) * 100) / 100, available = Math.round((bal - committed - c.minCredit) * 100) / 100
  const daily = (sent7 * c.providerSmsCost + (p7?.usd || 0)) / 7
  return { credit: bal, committed, available, daily: Math.round(daily * 100) / 100, runway: daily > 0 ? Math.round((available / daily) * 10) / 10 : null, renewals, lineCost: cost, at: new Date() }
}
const once = async (key) => (await C('bsConfig').updateOne({ _id: key }, { $setOnInsert: { at: new Date() } }, { upsert: true })).upsertedCount > 0
const isSuspended = (err) => /SUSPEND/i.test(`${err.code || ''} ${err.message || ''}`)
// One clear alert when Spenza suspends a BulkSMS account: which account, what stops, and that eSIM sales (a separate Spenza account) are not affected.
async function accountSuspended(a, c, err) {
  if (!a.suspended) await setAccount(a.id, { suspended: true, suspendedAt: new Date() })
  if (!(await once(`suspended:${a.id}:${today()}`))) return // first alert, then at most one reminder a day
  const lines = (await C('bsEsims').find({ account: a.id, status: { $nin: GONE } }, { projection: { _id: 1 } }).toArray()).length
  const others = c.accounts.filter(x => x.id !== a.id && !x.suspended).length
  const sales = process.env.SPENZA_API_KEY && process.env.SPENZA_API_KEY !== P.accounts().find(x => x.id === a.id)?.key
  alert(`🚫 <b>Spenza ${acctLabel(a.id)} is SUSPENDED</b> by Spenza ("${esc(err.message)}").\n• Affected: BulkSMS only — ${lines} line(s) on this account can't send, renew or be replaced.\n• ${others ? `Still sending: ${others} other BulkSMS account(s).` : 'No other BulkSMS account is active — BulkSMS sending is stopped.'}\n• ${sales ? 'Not affected: Texting Number and USA eSIM sales (separate Spenza account).' : 'Texting Number / USA eSIM sales use the same Spenza keys — check them too.'}\nFix: contact Spenza support about this account (API key ending …${String(P.accounts().find(x => x.id === a.id)?.key || '').slice(-4)}). Its lines rejoin the pool on their own once Spenza lifts it.`)
  incident('account_suspended', { account: a.id, error: err.message })
}
// Every account's balance → per-account forecast + `low` flag (its lines sit out), a combined forecast in state, and the global
// pause only when every account is under the floor.
async function creditWatch() {
  const c = await cfg(), sum = { credit: 0, committed: 0, available: 0, daily: 0, renewals: 0, lineCost: 0 }; let seen = 0, lows = 0, lowNotes = [], toppedUp = false
  for (const a of c.accounts) {
    let bal; try { bal = await P.credit(a.id) } catch (err) {
      if (isSuspended(err)) { await accountSuspended(a, c, err); continue }
      if (await once(`creditfail:${a.id}:${new Date().toISOString().slice(0, 13)}`)) alert(`⚠️ Could not read the Spenza ${acctLabel(a.id)} balance: ${esc(err.message)}${err.status ? ` [HTTP ${err.status}]` : ''}. Credit checks for it are paused until it answers.`); continue }
    if (a.suspended) { await setAccount(a.id, { suspended: false, suspendedAt: null }); alert(`✅ Spenza ${acctLabel(a.id)} is active again (Spenza lifted the suspension) — its lines are back in the pool. Balance $${bal}.`) }
    const f = await forecast(c, bal, a.id), low = c.minCredit > 0 ? bal < c.minCredit : bal <= 0; seen++
    for (const k of ['credit', 'committed', 'available', 'daily', 'renewals']) sum[k] += f[k]; sum.lineCost = Math.max(sum.lineCost, f.lineCost)
    await setAccount(a.id, { credit: bal, creditAt: new Date(), forecast: f, low })
    if (low) { lows++; lowNotes.push(`${acctLabel(a.id)} $${bal}`); if (!a.low) { alert(`💳 Spenza ${acctLabel(a.id)} balance $${bal} is below the $${c.minCredit} floor — no new lines will be purchased, but existing service lines keep sending. Add credit at web.spenza.com`); incident('account_low', { account: a.id, credit: bal }) } }
    else if (a.low) { alert(`💳 Spenza ${acctLabel(a.id)} topped up ($${bal}) — ordering any missing lines now (tester/monitor first, then service).`); toppedUp = true }
    else if (a.orderBlockedBal != null && bal > a.orderBlockedBal) { await setAccount(a.id, { orderBlockedBal: null, orderBlockedAt: null }); alert(`💳 Spenza ${acctLabel(a.id)} topped up ($${bal}) — ordering the missing line(s) now.`); toppedUp = true }
    else if ((f.available < 0 || (f.runway != null && f.runway < c.creditWarnDays)) && await once(`creditwarn:${a.id}:${today()}`)) alert(`⚠️ Spenza ${acctLabel(a.id)} credit is getting low: $${bal} on the account, $${f.committed} already promised (${f.renewals} renewal(s) due within ${c.renewalWindowDays} days), ~$${f.daily}/day lately → ${f.available < 0 ? 'not enough to cover the upcoming renewals' : `about ${f.runway} day(s) left`}. Lines keep sending and bookings stay open; top up before renewals fail. Add credit at web.spenza.com`)
  }
  if (!seen) return
  // Spenza answered with our keys again → lift an auth pause on its own (it was never lifted before without /bulkresume).
  if (c.route !== 'phones' && (await state()).reasons?.includes('provider_auth')) { await resume('provider_auth'); alert('▶️ Spenza accepts our credentials again — sending resumed automatically.') }
  const r2 = (x) => Math.round(x * 100) / 100, f = { ...sum, credit: r2(sum.credit), committed: r2(sum.committed), available: r2(sum.available), daily: r2(sum.daily), runway: sum.daily > 0 ? Math.round((sum.available / sum.daily) * 10) / 10 : null, accounts: seen, low: lows, at: new Date() }
  await C('bsConfig').updateOne({ _id: 'state' }, { $set: { credit: f.credit, creditAt: new Date(), forecast: f } }, { upsert: true }).catch(() => {})
  if (lows === seen) {
    await pause('provider_credit', `Spenza balance ${lowNotes.join(', ')} is below $${c.minCredit}. Existing lines keep sending — no new lines purchased until topped up. Add credit at web.spenza.com`)
    const st = await state(); if (Date.now() - (st.creditNagAt || 0) > HOUR) { await C('bsConfig').updateOne({ _id: 'state' }, { $set: { creditNagAt: Date.now() } }); if (st.creditNagAt) alert(`⏸ Low balance: Spenza ${lowNotes.join(', ')} (floor $${c.minCredit}). Service lines keep sending. ${f.committed ? `$${f.committed} of texts are waiting. ` : ''}Add credit at web.spenza.com to buy more lines.`) }
  } else { const was = (await state()).reasons?.includes('provider_credit'); await resume('provider_credit'); if (was) toppedUp = true }
  if (toppedUp && !creditWatch.busy) { creditWatch.busy = true; try { await processLineQueue(); await autoscale(); await orders.sweep(c) } finally { creditWatch.busy = false } }
}
// Bookings stop while the balance can't cover what is already promised plus this one (no forecast yet → allowed).
async function creditShort(c) { if (c?.perOrderSims) return false; return !!(await state()).reasons?.includes('provider_credit') } // per-order: a paid order waits for the Spenza top-up instead

// ---------- inventory ----------
async function nextEsimId() { const r = await C('bsConfig').findOneAndUpdate({ _id: 'esimSeq' }, { $inc: { n: 1 } }, { upsert: true, returnDocument: 'after' }); const n = (r?.value || r).n; return `ESIM-${String(n).padStart(4, '0')}` }
const DEDICATION = ['orderCampaign', 'orderBooking', 'orderEmail', 'orderName']
async function addEsim(fields, status = 'testing') {
  // A replacement keeps serving the order of the line it replaces.
  const from = fields.dedicate || (fields.replaces && await C('bsEsims').findOne({ _id: fields.replaces }, { projection: Object.fromEntries(DEDICATION.map(k => [k, 1])) })) || {}
  const ded = from.orderCampaign ? { ...Object.fromEntries(DEDICATION.map(k => [k, from[k] ?? null])), dedicatedAt: new Date() } : {}
  const doc = { _id: await nextEsimId(), provider: P.name, account: fields.account || firstAccount(await cfg()), providerEsimId: fields.iccid || null, iccid: fields.iccid || null, imsi: fields.imsi || null, msisdn: fields.msisdn || null, providerRef: fields.providerRef || null, status, health: 'unknown', healthScore: 100, activationDate: fields.msisdn ? new Date() : null, expirationDate: fields.expirationDate || null, replaces: fields.replaces || null, role: fields.role || 'service', verify: !!fields.verify, stats: { submitted: 0, sent: 0, failed: 0 }, history: [{ status, at: new Date() }], createdAt: new Date(), ...ded }
  await C('bsEsims').insertOne(doc); return doc
}
const setEsim = (eid, status, extra = {}) => C('bsEsims').updateOne({ _id: eid }, { $set: { status, ...extra, updatedAt: new Date() }, $push: { history: { status, at: new Date(), ...(extra.note ? { note: extra.note } : {}) } } })
const liveCount = (account) => C('bsEsims').countDocuments({ ...SERVICE, status: { $nin: GONE }, ...(account ? { account } : {}) })
const roleCount = (role) => C('bsEsims').countDocuments({ role, status: { $nin: [...GONE, 'suspended'] } })
const monitorCount = () => roleCount('monitor')
const spentMonth = async () => (await C('bsConfig').findOne({ _id: `spend:${new Date().toISOString().slice(0, 7)}` }))?.usd || 0
// Most texts one account can push on `date`: its per-minute limit × the hours open for all mainland zones. More lines than
// ceiling / per-line cap add nothing, so that is the account's line ceiling; the pool ceiling is the sum over accounts unless the
// admin sets maxEsims. provisionBudget 0 = credit forecast only.
const openHours = (date, c) => Array.from({ length: 24 }, (_, h) => h).filter(h => hourOpen(date, h, c.quietStart, c.quietEnd)).length
const acctCeiling = (date, c, a) => Math.floor(a.perMin * 60 * openHours(date, c) * c.slotUtilization)
const acctMaxLines = (c, a, date = today()) => Math.max(1, Math.ceil(acctCeiling(date, c, a) / (c.esimDailyLimit * c.slotUtilization)))
const dayCeiling = (date, c) => c.accounts.reduce((s, a) => s + acctCeiling(date, c, a), 0)
const maxLines = (c, date = today()) => c.maxEsims || c.accounts.reduce((s, a) => s + acctMaxLines(c, a, date), 0)
const budgetLeft = async (c) => (c.provisionBudget ? c.provisionBudget - await spentMonth() : Infinity)
// Accounts that can take a new service line now: not low on credit, under their own line ceiling (unless maxEsims overrides), forecast
// covers a plan. Sorted by headroom so new lines spread evenly; `room` = lines it can still take.
async function acctRoom(c, role = 'service') {
  const out = []
  for (const a of c.accounts) {
    if (a.low || (a.orderBlockedBal != null && !(a.credit > a.orderBlockedBal))) continue
    const cost = await planCost(a.id), lines = await liveCount(a.id)
    // No balance floor: the order is tried and Spenza decides; a credit refusal parks the account until a top-up.
    const byCredit = Infinity, byCeiling = c.maxEsims ? Infinity : acctMaxLines(c, a) - lines
    const room = AUX.includes(role) ? (byCredit > 0 ? 1 : 0) : Math.max(0, Math.min(byCeiling, byCredit))
    if (room > 0) out.push({ ...a, lines, room, cost, ratio: lines / acctMaxLines(c, a) })
  }
  return out.sort((x, y) => x.ratio - y.ratio || x.n - y.n)
}
// How many lines could still be bought right now (line ceiling, budget if set, per-account credit forecast); 0 unless auto-provisioning is on.
async function buyable(c) {
  if (!c.autoProvision || c.manualApproval) return 0
  const rooms = await acctRoom(c), cost = Math.min(...rooms.map(r => r.cost), await planCost(firstAccount(c)))
  return Math.max(0, Math.min(maxLines(c) - await liveCount(), Math.floor((await budgetLeft(c)) / cost), rooms.reduce((s, r) => s + r.room, 0)))
}
// Spenza caps each account's sending rate, so the pool can only grow by adding accounts: tell the admin once a day when the lines
// are near the ceiling or the demand model wants more than the ceiling allows.
async function adviseAccounts(c, { lines, target } = {}) {
  const n = c.accounts.length, max = maxLines(c), ceiling = dayCeiling(today(), c), near = lines != null && max && lines >= Math.ceil(max * 0.8), over = target != null && target > ceiling
  if (c.route === 'phones' || (!near && !over) || c.maxEsims || n >= P.MAX_ACCOUNTS) return false
  if (!(await once(`acctadvice:${n}:${today()}`))) return true
  alert(`📣 Capacity is near the Spenza limit: ${lines ?? '?'} of ${max} line(s) across ${n} account(s)${over ? `, and the demand model wants ${target} SMS/day against a ceiling of ${ceiling}` : ''}. Spenza caps each account at ${c.accounts.map(a => `${a.perMin}`).join('/')} SMS/min, so more lines on the same account add nothing. To grow further, add Spenza account #${n + 1}: set SPENZA_BULK_API_KEY_${n + 1} and SPENZA_BULK_API_SECRET_${n + 1}, then redeploy — the engine connects it automatically.`)
  incident('account_advice', { lines, max, target, ceiling, accounts: n }); return true
}
async function provisionOne(reason, by, role = 'service', account = null, { want, dedicate = null, key = null } = {}) {
  const c = await cfg(), month = new Date().toISOString().slice(0, 7)
  if (c.route === 'phones') return { error: 'Phone gateway is on: lines are not bought — put a new eSIM in a gateway phone (it joins after its delivery check).' }
  if (AUX.includes(role) && (await roleCount(role)) >= Math.max(c[`${role}Esims`], want || 0)) return { error: `${role} line already present.` }
  // Spenza dropped the plan on a line recently (SUBSCRIPTION_NOT_FOUND): a new line would likely go the same way, so automatic
  // pool/tester/monitor buying waits. Customer orders (dedicate) and the admin's /bulkprovision still buy.
  if ((!by || by === 'system') && !dedicate && c.planHoldHours) {
    const lost = await C('bsEsims').countDocuments({ planLostAt: { $gt: new Date(Date.now() - c.planHoldHours * HOUR) } })
    if (lost) {
      if (await once(`planhold:${today()}`)) alert(`⏸ Automatic line buying is paused: Spenza dropped the plan on ${lost} line(s) in the last ${c.planHoldHours} h, so a new line would likely be lost too (reason: ${reason}). Ask Spenza why, then buy by hand with /bulkprovision, or /bulkset planHoldHours 0 to lift the pause.`)
      return { error: `Automatic buying paused — Spenza dropped the plan on ${lost} line(s) in the last ${c.planHoldHours} h.`, kind: 'plan_hold' }
    }
  }
  const spent = await spentMonth(), live = await liveCount()
  if (!AUX.includes(role) && live >= maxLines(c)) { await adviseAccounts(c, { lines: live }); return { error: `Inventory is at the line ceiling (${maxLines(c)}${c.maxEsims ? '' : ` — set by the Spenza sending rate of ${c.accounts.length} account(s)`}).` } }
  const rooms = await acctRoom(c, role), pick = (account && rooms.find(r => r.id === account)) || rooms[0]
  const cost = pick ? pick.cost : await planCost(account || firstAccount(c))
  if (c.provisionBudget && spent + cost > c.provisionBudget) { alert(`⛔ Provisioning blocked: monthly budget $${c.provisionBudget} (spent $${spent}).`); return { error: 'Monthly provisioning budget reached.' } }
  if (!pick) {
    // We no longer hold a line back because the credit forecast reserves money for future renewals: as long as an account is
    // not flagged low by a real Spenza refusal, the paid order is tried and Spenza decides. Only an actually-low account waits.
    const lowAll = c.accounts.length && c.accounts.every(a => a.low), f = (await state()).forecast
    if (lowAll) { if (await once(`provcredit:${today()}`)) alert(`Provisioning blocked: every Spenza account was refused for low credit (balance $${f?.credit ?? '?'}). Add credit at web.spenza.com — the missing line(s) are ordered automatically once it goes up.`); return { error: 'Spenza refused the order for low credit.', kind: 'credit' } }
    await adviseAccounts(c, { lines: live })
    return { error: 'Every Spenza account is at its line ceiling.' }
  }
  const e = await addEsim({ role, account: pick.id, dedicate }, 'purchasing')
  const buy = { key: key || e._id, account: pick.id, email: e.orderEmail || null, name: e.orderName || null }
  try {
    const r = await P.provision(buy).catch(async (err) => {
      if (err.kind !== 'temporary' && err.kind !== 'rate') throw err
      await new Promise(ok => setTimeout(ok, P.dry() ? 10 : Math.min(10, err.retryAfter || 3) * 1000))
      return P.provision(buy)
    })
    await C('bsConfig').updateOne({ _id: `spend:${month}` }, { $inc: { usd: cost } }, { upsert: true })
    await setEsim(e._id, r.phoneNumber ? 'testing' : 'provisioning', { providerRef: r.transactionId, imei: r.imei || null, iccid: r.iccid || null, providerEsimId: r.iccid || null, msisdn: r.phoneNumber || null, activationDate: r.phoneNumber ? new Date() : null })
    await C('bsConfig').updateOne({ _id: 'state', forecast: { $ne: null } }, { $inc: { 'forecast.available': -cost } }).catch(() => {})
    await C('bsAccounts').updateOne({ _id: pick.id, forecast: { $ne: null } }, { $inc: { 'forecast.available': -cost } }).catch(() => {})
    audit('provision', { esimId: e._id, reason, by, cost, role, account: pick.id }); return { ok: true, esimId: e._id, account: pick.id }
  } catch (err) {
    await setEsim(e._id, 'failed', { note: err.message }); alert(`❌ Spenza could not order a new line (${e._id}, ${role}, ${acctLabel(pick.id)}, reason: ${reason}): ${esc(err.message)}${err.status ? ` [HTTP ${err.status}]` : ''}.${err.kind === 'credit' ? ' Add credit at web.spenza.com.' : err.kind === 'auth' ? ' Check the API key/secret.' : err.kind === 'temporary' || err.kind === 'rate' ? ' Spenza is not answering — it is retried with the next booking / autoscale run, or /bulkprovision.' : ' /bulkprovision to try again once fixed.'}`); incident('provision_failed', { esimId: e._id, account: pick.id, role, reason, error: err.message, kind: err.kind || null })
    if (err.kind === 'credit') {
      const bal = await P.credit(pick.id).catch(() => pick.credit ?? 0)
      await setAccount(pick.id, { orderBlockedBal: bal, orderBlockedAt: new Date() })
      if (await once(`ordertopup:${pick.id}:${today()}`)) alert(`💳 Top up Spenza ${acctLabel(pick.id)} to buy lines: balance $${bal}, one line ≈ $${cost}. Sending on the existing lines continues; the missing line(s) are ordered automatically as soon as the balance goes up.`)
    }
    return { error: err.message, kind: err.kind || null }
  }
}
const BUY_GAP_MS = process.env.WEB_CLOUDIVR_DRY_RUN === 'true' ? 0 : 8000
const sleep = (ms) => new Promise(r => setTimeout(r, ms))
async function provisionMany(n, reason, by, role = 'service') {
  let ok = 0, error = null
  // Spaced out: two orders with the same device IMEI in the same second can fail at Spenza ("Transaction failed").
  for (let i = 0; i < n; i++) { if (i) await sleep(BUY_GAP_MS); const r = await provisionOne(reason, by, role); if (r.error) { error = r.error; break } ok++ }
  return { ok, error }
}
// Tester line (customers' 2 test texts) is bought as soon as the account is connected; the monitor only once there is demand.
async function ensureRoles(c, { monitor = true } = {}) {
  if (!c.autoProvision || c.manualApproval) return { ok: 0 }
  let ok = 0
  for (const role of monitor ? ['tester', 'monitor'] : ['tester']) {
    const missing = c[`${role}Esims`] - await roleCount(role); if (missing <= 0) continue
    const r = await provisionMany(missing, `${role} line`, 'system', role); ok += r.ok
    if (r.ok) alert(role === 'tester' ? `🧪 Bought ${r.ok} tester eSIM(s) — customers' test texts go out through it.` : `🩺 Bought ${r.ok} monitor eSIM(s) — it only receives and answers line checks.`)
  }
  // The tester always needs another number to check delivery against: no service line and no monitor → buy one monitor.
  if (!c.perOrderSims && (await roleCount('tester')) && !(await liveCount()) && !(await monitorCount())) {
    const r = await provisionOne('peer for the tester line', 'system', 'monitor', null, { want: 1 }); ok += r.ok ? 1 : 0
    if (r.ok) alert(`🩺 Bought a monitor eSIM (${r.esimId}) so the tester line has another number to check delivery against.`)
  }
  return { ok }
}
// Serialises "how many lines are missing → buy them" so two payments or a payment + autoscale never buy the same gap twice.
async function provisionFor(reason, computeNeed, buy = true) {
  if (!(await lock('provision', 120000))) return { need: 0, ok: 0, error: 'busy' }
  try { const need = await computeNeed(); const r = need && buy ? await provisionMany(need, reason) : { ok: 0, error: null }; return { need, ...r } } finally { await unlock('provision') }
}
// Per line per day: n = new conversations (counts against the cap), out/sent/failed/session, in/stops, plus the line's age that day.
async function lineLog(e, c, inc) {
  const d = dayKey(Date.now(), c), age = lineAge(e.activationDate || e.createdAt, d)
  await C('bsEsimDaily').updateOne({ _id: `${e._id}:${d}` }, { $inc: inc, $set: { age }, $setOnInsert: { esimId: e._id, day: d } }, { upsert: true }).catch(() => {})
}
// Provider-suspended / restricted line: ask for a new number (bounded per day); the new number must pass a delivery test.
async function autoReplace(e, why, c) {
  if (!c.autoReplace || e.replacedBy || e.status === 'replaced') return
  const d = dayKey(Date.now(), c), last7 = await C('bsEsimDaily').find({ esimId: e._id }, { sort: { day: -1 }, limit: 7, projection: { _id: 0, day: 1, age: 1, n: 1, out: 1, sent: 1, failed: 1, in: 1, stops: 1 } }).toArray()
  incident('line_suspended', { esimId: e._id, msisdn: e.msisdn, why, age: lineAge(e.activationDate || e.createdAt, d), stats: e.stats, last7 })
  // Per-order line: the order sweep buys its replacement with the right customer dedication (new order, never a renumber).
  if (e.orderBooking) return
  if (P.isGw(e.account)) return replaceEsim(e._id, `auto: ${why}`, 'system') // phone SIM: nothing is bought, no daily number-change limit
  const key = `replaces:${today()}`, r = await C('bsConfig').updateOne({ _id: key, n: { $not: { $gte: c.maxReplacesPerDay } } }, { $inc: { n: 1 }, $set: { at: new Date() } }, { upsert: true }).catch(x => (x.code === 11000 ? null : Promise.reject(x)))
  if (!r || !(r.modifiedCount || r.upsertedCount)) {
    // Over the daily number-change limit: no more number changes today, but the pool must not shrink — order a fresh line instead
    // (still bounded by the line ceiling, the Spenza credit forecast and the monthly budget inside provisionOne).
    if (!(await once(`replimit:${today()}:${e._id}`))) return
    await C('bsEsims').updateOne({ _id: e._id }, { $set: { replacedBy: 'pending-new-line' } })
    const nb = await orderOrQueue(`${e._id} ${why} (daily number-change limit reached)`, 'system', e.role || 'service', e.account, e._id)
    if (nb.ok) await C('bsEsims').updateOne({ _id: e._id }, { $set: { replacedBy: nb.esimId } }); else await C('bsEsims').updateOne({ _id: e._id }, { $unset: { replacedBy: 1 } })
    alert(nb.ok ? `⚠️ ${e._id} ${e.msisdn || ''}${roleTag(e)}: ${why} — today's number-change limit (${c.maxReplacesPerDay}) is reached, so a new line ${nb.esimId} was ordered on ${acctLabel(nb.account)} instead. It joins the pool after its delivery check.` : `⚠️ ${e._id} ${e.msisdn || ''}: ${why} — today's number-change limit (${c.maxReplacesPerDay}) is reached and ordering a new line failed: ${nb.error}. The pool is one line short.`)
    return
  }
  const x = await replaceEsim(e._id, `auto: ${why}`, 'system')
  if (x.ok && !x.phone) alert(`🔁 ${e._id} ${e.msisdn || ''}${roleTag(e)} ${why} → new number requested as ${x.newEsimId}; it joins the pool only after a delivery test.`)
}
// Provider fleet → inventory: new lines get an internal id, pending lines get their number, provider-suspended lines are flagged.
async function syncInventory(onlyAccount) {
  const c0 = await cfg()
  for (const a of c0.accounts) {
    if (onlyAccount && a.id !== onlyAccount) continue
    let sims; try { sims = await P.listSims(a.id) } catch (err) { if (onlyAccount) throw err; if (await once(`syncfail:${a.id}:${new Date().toISOString().slice(0, 13)}`)) alert(`⚠️ Could not list the SIMs of Spenza ${acctLabel(a.id)}: ${esc(err.message)}${err.status ? ` [HTTP ${err.status}]` : ''}. New numbers and provider suspensions are not picked up until it answers.`); continue }
    if (sims) await syncAccount(sims, a.id, c0)
  }
}
async function syncAccount(sims, account, c0) {
  for (const s of sims) {
    const msisdn = P.norm(s.phoneNumber || s.msisdn), iccid = s.iccid
    // A customer's own eSIM / Texting Number is never taken into the BulkSMS pool.
    if (iccid && await C('esimLines').findOne({ iccid }, { projection: { _id: 1 } })) { console.log(`[BulkSMS] ${iccid} is a customer line — not added to the pool`); continue }
    let e = await C('bsEsims').findOne({ iccid, status: { $ne: 'replaced' } })
    // Phone lines don't rest: a SIM taken out of use comes back at once as a new line that must pass its delivery check, and keeps
    // its campaign count (same number = same eSIM). Only a SIM that already sent its phoneLineBudget stays out for good.
    let carried = 0
    if (!e && P.isGw(account) && msisdn) {
      const prev = await C('bsEsims').find({ msisdn, account, status: { $in: GONE } }).project({ campaignSent: 1 }).toArray()
      carried = prev.reduce((n, x) => n + (x.campaignSent || 0), 0)
      if (prev.length && carried >= c0.phoneLineBudget) continue
    }
    // Lines bought with a trackable order get their own SIM from provisionCheck; only untracked ones take the next new SIM.
    // Shared with eSIM sales: only SIMs this engine ordered (matched by ICCID / order transaction) are BulkSMS lines.
    if (!e && P.sharedMain() && !P.isGw(account)) continue // (phone lines are always ours)
    if (!e) e = await C('bsEsims').findOne({ status: 'provisioning', iccid: null, account, providerRef: { $not: /^v3_/ } })
    // A bought line is still waiting for its order's SIM: leave new SIMs to provisionCheck for now (no duplicate line).
    if (!e && await C('bsEsims').findOne({ status: 'provisioning', iccid: null, account, providerRef: /^v3_/, createdAt: { $gt: new Date(Date.now() - DAY) } })) continue
    const rc = (role) => (P.isGw(account) ? C('bsEsims').countDocuments({ role, account, status: { $nin: [...GONE, 'suspended'] } }) : roleCount(role))
    if (!e) { const n = await addEsim({ iccid, msisdn, imsi: s.imsi || null, account, role: (await rc('tester')) < c0.testerEsims ? 'tester' : (await rc('monitor')) < c0.monitorEsims ? 'monitor' : 'service' }); if (carried) await C('bsEsims').updateOne({ _id: n._id }, { $set: { campaignSent: carried } }); continue }
    const set = { iccid, providerEsimId: iccid, imsi: s.imsi || e.imsi || null, account, hasDevice: !!s.device?.imei }
    if (msisdn && msisdn !== e.msisdn) Object.assign(set, { msisdn, activationDate: new Date() })
    // Number changed at Spenza on a line already in use (renew-number done by hand / outside the engine): adopt it, tell the admin.
    if (msisdn && e.msisdn && msisdn !== e.msisdn && e.status !== 'provisioning') {
      Object.assign(set, { prevMsisdn: e.msisdn, numberChangedAt: new Date(), recvMiss: 0, sendMiss: 0 })
      if (P.isGw(account)) Object.assign(set, { campaignSent: 0, spentAt: null, warnedAt: null }) // new number in the same phone slot = a new eSIM: fresh campaign budget
      alert(`🔢 ${e._id}${e.role === 'tester' ? ' (test line)' : ''}: ${P.isGw(account) ? 'the phone' : 'Spenza'} now reports ${msisdn} (was ${e.msisdn}). Number updated; sending continues from the new number.${P.isGw(account) ? ` Treated as a new eSIM: its campaign count starts again at 0/${c0.phoneLineBudget}.` : ''}`)
      incident('number_synced', { esimId: e._id, from: e.msisdn, to: msisdn })
    }
    const st = String(s.status || '').toUpperCase()
    if (/SUSPEND|DEACTIV|BLOCK/.test(st) && e.status !== 'suspended') { await setEsim(e._id, 'suspended', { ...set, note: `provider ${st}` }); alert(`⚠️ ${e._id} ${e.msisdn || ''} suspended by provider (${st}).`); await autoReplace({ ...e, ...set }, `suspended by provider (${st})`, await cfg()); continue }
    await C('bsEsims').updateOne({ _id: e._id }, { $set: set })
    if (e.status === 'provisioning' && msisdn) await setEsim(e._id, 'testing')
    // A phone SIM put back after it failed its checks (e.g. SIM-to-SIM era) gets a fresh chance too — unless its budget is used up.
    // But a failed line whose SIM never actually left the phone must NOT be revived on every sync: that loops forever
    // (test → fail → retire → revive → …). Allow at most REVIVE_MAX automatic second chances; after that it is conclusively
    // dead and only an explicit admin /bulkdc can retest it. Genuine SIM removal→return goes through the 'retired' path below.
    const failedRevivable = P.isGw(account) && e.status === 'failed' && (e.campaignSent || 0) < c0.phoneLineBudget && (e.reviveTries || 0) < REVIVE_MAX
    const back = e.status === 'retired' || failedRevivable
    if (back && msisdn) {
      // A returning line proves itself again: earlier passes don't count, old health is cleared so the instant check picks it up.
      await C('bsTests').updateMany({ esimId: e._id, type: 'check', kind: 'pre_use', result: { $in: ['passed', 'no_delivery', 'no_return'] } }, { $set: { result: 'superseded' } })
      await setEsim(e._id, 'testing', { note: 'account re-connected', recvMiss: 0, sendMiss: 0, apiFails: 0, health: 'unknown', ...(failedRevivable ? { reviveTries: (e.reviveTries || 0) + 1 } : { reviveTries: 0 }) }); alert(`♻️ ${e._id} ${msisdn} is back (${P.isGw(account) ? `its SIM is in the phone again${e.status === 'failed' ? ' — it failed its check before' : ''}` : `Spenza ${acctLabel(account)} re-connected`}) — re-checking it${birdCheck(c0) ? ` via Bird ${c0.birdCheckNumber}` : ''} before use.`) }
  }
  if (P.isGw(account)) await retireMissing(sims, account)
}
// A SIM just appeared in a phone: take it in and start its delivery check now, not at the next sync / health run.
let newLinesRun = null
function checkNewLines() {
  newLinesRun = (newLinesRun || Promise.resolve()).then(async () => {
    await syncInventory(GW.ID)
    const c = await cfg()
    for (const e of await C('bsEsims').find({ account: GW.ID, status: 'testing', msisdn: { $ne: null }, health: { $in: [...GOOD_HEALTH, 'unknown'] } }).toArray()) {
      const v = await preUse(e, c); if (v !== 'passed' && v !== 'unchecked') continue
      await setEsim(e._id, 'available', { health: 'healthy', lastOkAt: new Date() })
      if (v === 'passed') alert(`✅ ${e._id} ${e.msisdn}${AUX.includes(e.role) ? ` (${e.role} line)` : ''} passed checks and joined the pool.`)
    }
    await reconcilePhoneTester(c)
  }).catch(err => S.log(`[BulkESIM] new-line check failed: ${err.message}`))
  return newLinesRun
}
// Phone line whose SIM left the phone (missing on two syncs in a row) is retired; a test line hands its role on.
// A phone reporting no SIM at all is not a removal (reboot / permission) — the "no active SIM" alert covers that.
async function retireMissing(sims, account) {
  const seen = sims.map(s => s.iccid), phones = new Set(sims.map(s => s.device?.imei))
  for (const e of await C('bsEsims').find({ account, iccid: { $nin: seen }, status: { $nin: GONE } }).toArray()) {
    if (!phones.has(GW.deviceOf(e.iccid))) continue
    if (!e.simGoneAt) { await C('bsEsims').updateOne({ _id: e._id }, { $set: { simGoneAt: new Date() } }); continue }
    if (Date.now() - new Date(e.simGoneAt).getTime() < 4 * MIN) continue
    await setEsim(e._id, 'retired', { note: 'SIM removed from the phone', ...(e.role === 'tester' ? { role: 'service', wasTester: true } : {}) })
    incident('sim_removed_retired', { esimId: e._id, msisdn: e.msisdn, role: e.role || 'service' })
    // Failed checks against the line that just left don't count against its partners.
    await C('bsTests').updateMany({ peer: e._id, type: 'check', result: { $in: ['pending', 'no_delivery', 'no_return'] } }, { $set: { result: 'void_peer_removed' } })
    const nt = e.role === 'tester' ? await handTester(e, account) : null
    alert(`📴 ${e._id} ${e.msisdn || ''}${AUX.includes(e.role) ? ` (${e.role} line)` : ''}: its SIM is no longer in the phone — line retired. It comes back (after a new delivery check) if the SIM is put back.${e.role === 'tester' ? nt ? ` 🧪 ${nt._id} ${nt.msisdn} is now the test line${nt.status === 'testing' ? ' (campaign testing resumes once it passes its delivery check)' : ''}.` : ' ⚠️ No other line can take the test role — campaign testing stays OFF until a new SIM is added.' : ''}`)
  }
  await C('bsEsims').updateMany({ account, iccid: { $in: seen }, simGoneAt: { $ne: null } }, { $unset: { simGoneAt: 1 } })
}
async function handTester(old, account) {
  if (await C('bsEsims').findOne({ _id: { $ne: old._id }, role: 'tester', account, status: { $nin: [...GONE, 'suspended'] } })) return null
  const ok = { _id: { $ne: old._id }, account, msisdn: { $ne: null } }
  const nt = await C('bsEsims').findOne({ ...ok, status: { $in: USABLE }, health: { $in: GOOD_HEALTH } }, { sort: { activationDate: -1 } })
    || await C('bsEsims').findOne({ ...ok, status: 'testing', health: { $in: [...GOOD_HEALTH, 'unknown'] } }, { sort: { activationDate: -1 } })
  if (!nt) return null
  await C('bsEsims').updateOne({ _id: nt._id }, { $set: { role: 'tester', promotedAt: new Date(), promotedFrom: old._id } })
  incident('tester_promoted', { from: old._id, to: nt._id, reason: 'sim_removed' })
  return nt
}
// Phones: the test role floats to whatever line is actually delivering. If no healthy test line is left but another phone line
// is healthy, move the test role to it (so campaign testing / single texts keep working). When every line is down there is no
// test line; the first line to pass its checks again becomes the tester automatically (here + on the new-line / health paths).
async function reconcilePhoneTester(c) {
  if (c.route !== 'phones') return null
  const live = { status: { $in: USABLE }, health: { $in: GOOD_HEALTH }, msisdn: { $ne: null } }
  if (await C('bsEsims').findOne({ account: GW.ID, role: 'tester', ...live })) return null // already have a healthy test line
  // A line that passed a delivery check comes first (newest of those), then any other working line.
  const cand = await C('bsEsims').findOne({ account: GW.ID, role: { $ne: 'tester' }, ...live, lastCheckOkAt: { $ne: null } }, { sort: { lastCheckOkAt: -1, activationDate: -1 } })
    || await C('bsEsims').findOne({ account: GW.ID, role: { $ne: 'tester' }, ...live }, { sort: { activationDate: -1 } })
  if (!cand) return null // no eligible line — testing stays off until a SIM returns and passes its check
  const prev = await C('bsEsims').findOne({ account: GW.ID, role: 'tester', _id: { $ne: cand._id } }, { sort: { updatedAt: -1 }, projection: { msisdn: 1 } })
  await C('bsEsims').updateMany({ account: GW.ID, role: 'tester', _id: { $ne: cand._id }, status: { $nin: GONE } }, { $set: { role: 'service' } })
  await C('bsEsims').updateOne({ _id: cand._id }, { $set: { role: 'tester', promotedAt: new Date(), promotedFrom: 'health_reconcile' } })
  incident('tester_promoted', { to: cand._id, from: prev?._id || null, reason: 'health_reconcile' })
  const proof = cand.lastCheckOkAt ? `it passed its delivery check at ${fmtEt(cand.lastCheckOkAt)}` : 'it has not passed a delivery check yet — re-checked automatically'
  if (await once(`phone-tester:${cand._id}:${today()}`)) alert(`🧪 <b>Test line moved to ${cand._id} ${cand.msisdn}</b>${prev ? ` (was ${prev._id} ${prev.msisdn || ''}, which stopped passing checks)` : ''} — ${proof}. ✅ Campaign testing stays ON for all customers.`)
  return cand
}
// Phone test line went down: give the test-line role to a working line (one that passed its check first) BEFORE telling the
// admin, so the alert says testing continues instead of "testing OFF" when a replacement exists. Spenza: unchanged wording.
async function testerHandoff(e, c) {
  if (e.role !== 'tester') return roleTag(e)
  if (!P.isGw(e.account) || c.route !== 'phones') return roleTag(e)
  await reconcilePhoneTester(c)
  const t = await C('bsEsims').findOne({ account: GW.ID, role: 'tester', _id: { $ne: e._id }, status: { $in: USABLE }, health: { $in: GOOD_HEALTH }, msisdn: { $ne: null } })
  return t ? ` (was the test line — 🧪 ${t._id} ${t.msisdn} is the test line now, campaign testing stays ON)` : roleTag(e)
}
// A line that loses its number can't receive replies any more: list the campaigns that paid for replies and texted from it
// within the reply window (sessionHours) so the admin can reach out / refund.
async function replyImpact(e, reason) {
  const c = await cfg(), since = new Date(Date.now() - c.sessionHours * HOUR)
  const rows = await C('bsMessages').aggregate([{ $match: { esimId: e._id, direction: 'out', campaignId: { $ne: null }, test: { $ne: true }, status: { $in: ['sent', 'delivered', 'submitted'] }, submittedAt: { $gt: since } } }, { $group: { _id: '$campaignId', n: { $sum: 1 } } }]).toArray()
  if (!rows.length) return []
  const cps = await C('bsCampaigns').find({ _id: { $in: rows.map(r => r._id) }, replies: true }).toArray()
  const hit = cps.map(cp => ({ cid: cp.cid, campaignId: cp._id, name: cp.name, status: cp.status, sentFromLine: rows.find(r => r._id === cp._id).n, replies: cp.stats?.replies || 0, replyFee: null }))
  for (const h of hit) h.replyFee = (await C('bsBookings').findOne({ campaignId: h.campaignId }, { projection: { replyFee: 1 } }))?.replyFee ?? c.replyFee
  if (hit.length) { alert(`📵 ${e._id} ${e.msisdn || ''} lost its number (${reason}) — paid replies affected (reply window ${c.sessionHours} h):\n${hit.map(h => `• ${h.cid} — “${h.name}” [${h.campaignId}] (${h.status}): ${h.sentFromLine} text(s) went out from this line, ${h.replies} repl${h.replies === 1 ? 'y' : 'ies'} so far, reply fee $${h.replyFee}`).join('\n')}`); incident('paid_replies_affected', { esimId: e._id, reason, campaigns: hit }) }
  return hit
}
// Order a line; when Spenza credit / the line ceiling / the budget blocks it, queue the order and retry it every 2 min
// until it goes through (admin told both times). The new line joins the pool only after its delivery check.
const ROOM = /credit|ceiling|budget|balance|insufficient|fund/i
async function orderOrQueue(reason, by, role = 'service', account = null, replaces = null) {
  const old = replaces && await C('bsEsims').findOne({ _id: replaces }, { projection: Object.fromEntries(DEDICATION.map(k => [k, 1])) })
  const r = await provisionOne(reason, by, role, account, { dedicate: old?.orderCampaign ? old : null })
  if (r.ok || !(r.kind === 'credit' || ROOM.test(r.error || ''))) return r
  const q = await C('bsLineQueue').findOneAndUpdate({ status: 'waiting', role, replaces }, { $setOnInsert: { _id: id('lq'), reason, by: by || 'system', role, account, replaces, dedicate: old?.orderCampaign ? Object.fromEntries(DEDICATION.map(k => [k, old[k] ?? null])) : null, status: 'waiting', at: new Date(), tries: 0 }, $set: { lastError: r.error } }, { upsert: true, returnDocument: 'after' })
  const qid = (q?.value || q)?._id
  if (await once(`lq-alert:${qid}`)) alert(`⏳ Line order QUEUED (${role}${replaces ? ` to replace ${replaces}` : ''}): ${r.error} It is ordered automatically as soon as the Spenza balance allows.`)
  return { ...r, queued: qid }
}
async function processLineQueue() {
  for (const q of await C('bsLineQueue').find({ status: 'waiting' }).sort({ at: 1 }).toArray()) {
    if (q.replaces) { const old = await C('bsEsims').findOne({ _id: q.replaces }); if (old && USABLE.includes(old.status)) { await C('bsLineQueue').updateOne({ _id: q._id }, { $set: { status: 'dropped', note: 'line came back', doneAt: new Date() } }); continue } }
    const r = await provisionOne(`queued: ${q.reason}`, q.by || 'system', q.role, q.account, { dedicate: q.dedicate || null })
    if (!r.ok) {
      const room = r.kind === 'credit' || ROOM.test(r.error || '')
      await C('bsLineQueue').updateOne({ _id: q._id }, { $inc: { tries: 1 }, $set: { lastError: r.error, lastTryAt: new Date(), ...(room ? {} : { status: 'dropped', doneAt: new Date() }) } })
      if (!room) { alert(`⚠️ Queued line order ${q._id} (${q.role}) dropped: ${r.error}`); continue }
      break // still no room — the rest waits too
    }
    await C('bsLineQueue').updateOne({ _id: q._id }, { $set: { status: 'ordered', esimId: r.esimId, doneAt: new Date() } })
    if (q.replaces) await C('bsEsims').updateOne({ _id: q.replaces }, { $set: { replacedBy: r.esimId } })
    alert(`🆕 Queued line order went through: ${r.esimId} (${q.role}) ordered on ${acctLabel(r.account)}${q.replaces ? ` to replace ${q.replaces}` : ''} — it joins the pool after its delivery check.`)
  }
}
async function replaceEsim(eid, reason, by, { keepOnFail = false } = {}) {
  const e = await C('bsEsims').findOne({ _id: eid }); if (!e || e.status === 'replaced') return { error: 'Not found' }
  await replyImpact(e, reason).catch(() => {})
  // We never ask Spenza for a new number on the same SIM. A dead line is retired and a brand-new line is ordered to replace it.
  await setEsim(eid, 'replaced', { note: reason })
  const nt = P.isGw(e.account) && e.role === 'tester' ? await handTester(e, e.account) : null
  if (P.isGw(e.account)) await C('bsTests').updateMany({ peer: eid, type: 'check', result: { $in: ['pending', 'no_delivery', 'no_return'] } }, { $set: { result: 'void_peer_removed' } })
  if (nt) alert(`🧪 ${nt._id} ${nt.msisdn} is now the test line (replacing ${eid} ${e.msisdn || ''})${nt.status === 'testing' ? ' — campaign testing resumes once it passes its delivery check' : ' — campaign testing is ON'}.`)
  await C('bsSessions').updateMany({ esimId: eid, status: 'active' }, { $set: { status: 'reassign' } })
  if (P.isGw(e.account) && !e.orderBooking) return phoneLineDead(e, reason, by)
  // Per-order line: the order sweep rebuys it under the customer's dedication. Pool/aux line: order a fresh one here.
  if (e.orderBooking) { await C('bsReplacements').insertOne({ oldEsimId: eid, reason, providerRef: e.iccid, status: 'per_order_resweep', by: by || 'system', at: new Date() }); audit('replace', { esimId: eid, reason, by, perOrder: true }); return { ok: true, perOrder: true } }
  const bought = await orderOrQueue(`replacement of ${eid} (${reason})`, by || 'system', e.role || 'service', e.account, eid)
  if (!bought.queued) alert(bought.ok ? `🆕 New ${e.role === 'tester' ? 'tester ' : ''}line ${bought.esimId} ordered on ${acctLabel(bought.account)} to replace ${eid} ${e.msisdn || ''}${nt ? ' (test line handed over)' : roleTag(e)} — it joins the pool after its delivery check.` : `❌ ${eid} ${e.msisdn || ''}${nt ? ` (was the test line — ${nt._id} took over)` : roleTag(e)} is retired (${reason}) and ordering a replacement failed: ${esc(bought.error || 'unknown')} — ${e.role === 'tester' && !nt ? '⚠️ Campaign testing stays OFF until a new test line is bought. Run /bulkprovision to retry.' : 'the pool is one line short. Run /bulkprovision to retry.'}`)
  await C('bsReplacements').insertOne({ oldEsimId: eid, reason, providerRef: e.iccid, status: bought.ok ? 'new_line' : bought.queued ? 'queued' : 'buy_failed', boughtEsimId: bought?.esimId || null, by: by || 'system', at: new Date() })
  audit('replace', { esimId: eid, reason, by, bought: bought?.esimId || bought?.error || null })
  return { ok: !!(bought.ok || bought.queued), bought: bought.ok ? bought.esimId : null, buyError: bought.error || null, queued: !!bought.queued }
}

// A phone eSIM died: nothing can be bought — a new SIM goes in a phone. Past phoneLineCloseAt campaign texts its budget counts as
// complete (it never comes back for campaigns). Waiting texts continue on any other fresh line, on any phone.
async function phoneLineDead(e, reason, by) {
  const c = await cfg(), n = e.campaignSent || 0, closed = n >= (c.phoneLineCloseAt ?? 140) && n < c.phoneLineBudget
  if (closed) await C('bsEsims').updateOne({ _id: e._id }, { $set: { campaignSent: c.phoneLineBudget, spentAt: new Date(), budgetClosed: { at: new Date(), sent: n, why: reason } } })
  const fresh = (await freshSenders(c)).filter(x => x._id !== e._id)
  const waiting = await C('bsMessages').countDocuments({ direction: 'out', status: 'queued', campaignId: { $ne: null }, test: { $ne: true } })
  const head = closed ? `🏁 ${await lineWho(e)} died after ${n}/${c.phoneLineBudget} campaign texts — its ${c.phoneLineBudget} is marked complete (${esc(reason)}).` : `❌ ${await lineWho(e)} is out (${esc(reason)}) after ${n}/${c.phoneLineBudget} campaign texts.`
  const next = fresh.length ? `▶️ ${waiting ? `${waiting} waiting campaign text(s) continue` : 'Sending continues'} on ${fresh.map(x => `${x._id} ${x.msisdn}`).join(', ')}.` : `⏸ No other line can send right now — ${waiting ? `${waiting} campaign text(s) on hold` : 'campaigns wait'} until a new eSIM is in a phone.`
  alert(`${head}\n${next}\n📲 Put a new eSIM in a phone — it is checked and joins automatically.${closed ? '' : ' If this SIM recovers, it comes back after a delivery check (/bulkdc).'}`)
  await C('bsReplacements').insertOne({ oldEsimId: e._id, reason, providerRef: e.iccid, status: 'phone_swap', closed, sent: n, by: by || 'system', at: new Date() })
  audit('replace', { esimId: e._id, reason, by, closed, sent: n })
  return { ok: true, phone: true, closed, sent: n, next: fresh.map(x => x._id) }
}

// ---------- health ----------
async function healthCheck() {
  const c = await cfg()
  await stuckLines(c)
  // Process tester → monitor → service so critical lines get replaced/checked first when credit is limited
  const rolePrio = { tester: 0, monitor: 1, service: 2 }
  const esims = (await C('bsEsims').find({ ...routeQ(c), status: { $in: [...USABLE, 'testing', 'degraded', 'suspended'] }, iccid: { $ne: null }, replacedBy: null }).toArray()).sort((a, b) => (rolePrio[a.role] ?? 2) - (rolePrio[b.role] ?? 2))
  for (const e of esims) {
    if (!P.dry()) await new Promise(r => setTimeout(r, 600))
    let health = 'healthy', err = null, expires = e.expirationDate || null
    try { const sim = await P.getSim(e.iccid, e.account), sub = await P.subscription(e.iccid, e.account).catch(() => null), pending = /PENDING/i.test(String(sub?.status || ''))
      const noDevice = !(sim?.device?.imei || e.hasDevice) // never bound to a device (getSim has no device field; the SIM list does → hasDevice)
      const sv = pending ? null : await P.serviceState(e.iccid, e.account), st = String(sim?.status || '').toUpperCase()
      if (sub?.endDate && !isNaN(Date.parse(sub.endDate))) expires = new Date(sub.endDate)
      if (pending && noDevice) health = 'never_activated'; else if (pending) health = 'activating'; else if (expires && expires < new Date()) health = 'expired'; else if (/SUSPEND|BLOCK/.test(st)) health = 'suspended'; else if (sv && sv.sms === false) health = 'provider_restricted'; else if (st && st !== 'ACTIVE') health = 'temporarily_unavailable'
    } catch (x) { err = x; health = PLAN_GONE.test(`${x.code || ''} ${x.message || ''}`) ? 'plan_missing' : x.kind === 'temporary' || x.kind === 'rate' ? 'temporarily_unavailable' : 'technically_failed' }
    const apiFails = ['technically_failed', 'plan_missing'].includes(health) ? (e.apiFails || 0) + 1 : 0
    const recent = await C('bsMessages').find({ esimId: e._id, direction: 'out', submittedAt: { $gt: new Date(Date.now() - DAY) } }, { projection: { status: 1 } }).toArray()
    const fails = recent.filter(m => m.status === 'failed').length, rate = recent.length ? fails / recent.length : 0
    // Admin forced this phone line to finish its campaign budget: a missed loopback check no longer downgrades it (real send
    // failures still do, so paid texts are never burned into a line whose actual sends are failing).
    const forced = e.forceBudget && P.isGw(e.account) && (e.campaignSent || 0) < c.phoneLineBudget
    if (health === 'healthy' && recent.length >= 20 && rate > 0.3) health = 'sending_failure'
    else if (health === 'healthy' && !forced && (e.sendMiss || 0) >= 2 && e.status !== 'testing') health = 'sending_failure'
    else if (health === 'healthy' && !forced && (e.sendMiss || 0) >= 1 && e.status !== 'testing') health = 'suspect'
    else if (health === 'healthy' && !forced && (e.recvMiss || 0) >= 3) health = 'degraded'
    if (health === 'healthy' && e.failPause) health = 'suspect' // paused after failures in a row: out until its re-check passes
    const score = Math.max(0, Math.round(100 - rate * 100 - (e.recvMiss || 0) * 5 - (health === 'healthy' ? 0 : 30)))
    await C('bsTests').insertOne({ esimId: e._id, type: 'status', result: health, providerResponse: err?.message || null, errorCode: err?.code || null, at: new Date() })
    const set = { health, healthScore: score, lastTestAt: new Date(), expirationDate: expires, apiFails, planLostAt: health === 'plan_missing' ? (e.planLostAt || new Date()) : health === 'healthy' ? null : (e.planLostAt || null), ...(health === 'healthy' ? { lastOkAt: new Date() } : {}) }
    // SIM was never bound to a device (PENDING sub + no device IMEI) → structurally stuck, will never
    // activate. Retire immediately — don't wait 24 h. Don't try to cancel (Spenza can't cancel PENDING).
    if (health === 'never_activated') {
      await setEsim(e._id, 'failed', { ...set, note: 'Never activated — SIM has no device bound (subscription PENDING, no IMEI)' })
      incident('never_activated', { esimId: e._id, reason: 'no_device' })
      const reorder = c.reorderProviderFails && c.autoProvision && !c.manualApproval
      alert(`💀 ${e._id} ${e.msisdn || ''}: never activated — Spenza assigned this SIM but never bound it to a device (no IMEI, subscription still PENDING). Retired immediately. Ask Spenza to void or refund ICCID ${e.iccid}.${reorder ? ' Buying a replacement.' : ' No replacement bought — /bulkprovision to buy one when you want.'}`)
      if (reorder) await orderOrQueue(`${e._id} never activated (no device)`, 'system', e.role || 'service', null, e._id)
      continue
    }
    // Spenza took the order but never activated the plan (subscription PENDING, SIM INACTIVE): wait, tell the admin at 2 h,
    // retire (cancel the pending plan) and buy a replacement at 24 h — same rhythm as a number that never arrives.
    if (health === 'activating') {
      await C('bsEsims').updateOne({ _id: e._id }, { $set: set })
      const age = Date.now() - new Date(e.createdAt || e.updatedAt).getTime()
      if (age > DAY && e.status === 'testing') {
        await P.cancelSubscription(e.iccid, e.account).catch(() => null)
        await setEsim(e._id, 'failed', { note: 'Spenza never activated the plan in 24 h' }); incident('never_activated', { esimId: e._id })
        const reorder = c.reorderProviderFails && c.autoProvision && !c.manualApproval
        alert(`❌ ${e._id} ${e.msisdn || ''}: Spenza never activated its plan in 24 h (subscription still PENDING) — retired and its pending plan cancelled.${reorder ? ' Buying a replacement.' : ' No replacement bought — /bulkprovision to buy one when you want.'} Ask Spenza to refund it if it was billed.`)
        if (reorder) await orderOrQueue(`${e._id} never activated`, 'system', e.role || 'service', null, e._id)
      } else if (age > 2 * HOUR && await once(`activating:${e._id}`)) alert(`⏳ ${e._id} ${e.msisdn || ''}: Spenza has not activated its plan after ${Math.round(age / HOUR)} h (subscription PENDING, SIM INACTIVE). Check the Spenza balance or ask Spenza.${c.reorderProviderFails ? ' It is retired and replaced automatically at 24 h.' : ' It is retired at 24 h; no replacement is bought automatically.'}`)
      continue
    }
    if (health === 'expired') { await setEsim(e._id, 'expired', { ...set, note: 'plan ended' }); alert(`⌛ ${e._id} ${e.msisdn || ''}: plan ended (not renewed by Spenza — check the account credit). It left the pool.`); incident('esim_expired', { esimId: e._id }); continue }
    // Spenza says the line has no plan (SUBSCRIPTION_NOT_FOUND) — a provider-side problem a new $10 line does not fix (prod
    // 2026-12-15: testers ESIM-0364/0365/0380). The line leaves the sending pool and is re-checked every run; it comes back by
    // itself if the plan returns. Retired after 24 h, never auto-replaced. A customer's order line is retired after
    // apiFailsToReplace checks so the order sweep can rebuy it (capped by orderRebuyMax).
    if (health === 'plan_missing') {
      if (Date.now() - new Date(set.planLostAt).getTime() > DAY || (e.orderBooking && apiFails >= c.apiFailsToReplace)) {
        await setEsim(e._id, 'failed', { ...set, note: 'Spenza has no plan on this line (SUBSCRIPTION_NOT_FOUND)' })
        incident('plan_missing_retired', { esimId: e._id, role: e.role || 'service', apiFails })
        alert(`❌ ${e._id} ${e.msisdn || ''}${AUX.includes(e.role) ? ` (${e.role} line)` : ''}: Spenza still reports no plan on this line — retired. ${e.orderBooking ? `The customer's order gets a replacement (at most ${c.orderRebuyMax} extra per order).` : 'No replacement is bought automatically.'} Ask Spenza why the plan was dropped and to refund ICCID ${e.iccid}.`)
        continue
      }
      if (e.health !== 'plan_missing') { alert(`⚠️ ${e._id} ${e.msisdn || ''}${AUX.includes(e.role) ? ` (${e.role} line)` : ''}: Spenza reports no plan on this line (${esc(err.message)}). It is out of the sending pool${e.role === 'tester' ? ' — ⚠️ campaign testing is OFF while no test line is healthy' : ''}. Nothing is bought: it is re-checked every ${c.healthEveryMin} min and returns by itself if Spenza restores the plan${e.orderBooking ? '' : '; retired after 24 h otherwise'}. Check the Spenza balance / ask Spenza about ICCID ${e.iccid}.`); incident('esim_health', { esimId: e._id, health }) }
      await C('bsEsims').updateOne({ _id: e._id }, { $set: set }); continue
    }
    // A line still in testing/provisioning that keeps failing technically (e.g. plan never attached — SUBSCRIPTION_NOT_FOUND):
    // retire it. Per-order lines are rebought under the customer by the order sweep; pool lines get a fresh order here.
    if (['testing', 'provisioning'].includes(e.status) && health === 'technically_failed' && apiFails >= c.apiFailsToReplace) {
      await setEsim(e._id, 'failed', { ...set, note: `provider never attached a working plan (${apiFails} failed checks)` })
      incident('provision_failed', { esimId: e._id, health, apiFails })
      alert(`❌ ${e._id} ${e.msisdn || ''}${roleTag(e)}: Spenza never attached a working plan (${apiFails} failed checks${err ? ` — ${esc(err.message)}` : ''}). Retired.${e.orderBooking ? ' A replacement is ordered for the customer automatically.' : ''}`)
      if (!e.orderBooking) await autoReplace({ ...e, ...set, status: 'failed' }, 'never attached a plan', c)
      continue
    }
    if (e.status === 'testing' && health === 'healthy' && e.msisdn) {
      const v = await preUse(e, c); if (v !== 'passed' && v !== 'unchecked') { await C('bsEsims').updateOne({ _id: e._id }, { $set: set }); continue }
      await setEsim(e._id, 'available', set); if (v === 'passed') alert(`✅ ${e._id} ${e.msisdn}${AUX.includes(e.role) ? ` (${e.role} line)` : ''} passed checks and joined the pool.${e.role === 'tester' ? ' ✅ Campaign testing is back ON for all customers.' : ''}`); continue
    }
    if (USABLE.includes(e.status) && health === 'healthy') await dueCheck(e, c)
    if (['suspended', 'technically_failed', 'sending_failure', 'provider_restricted'].includes(health) && e.health !== health) { if (e.role === 'tester' && P.isGw(e.account)) await C('bsEsims').updateOne({ _id: e._id }, { $set: { health } }); const tn = e.role !== 'tester' ? '' : P.isGw(e.account) ? await testerHandoff(e, c) : ' — ⚠️ Campaign testing is now OFF (test line unhealthy). A replacement will be ordered automatically.'; alert(`⚠️ ${e._id} ${e.msisdn || ''}${tn}: ${health.replace(/_/g, ' ')}${err ? ` (${esc(err.message)})` : ''}. New sends avoid this line.\n\nCheck status: /bulktest`); incident('esim_health', { esimId: e._id, health }) }
    await C('bsEsims').updateOne({ _id: e._id }, { $set: set })
    if ((['suspended', 'provider_restricted', 'sending_failure'].includes(health) || (health === 'technically_failed' && apiFails >= c.apiFailsToReplace)) && [...USABLE, 'suspended'].includes(e.status)) { if (e.status !== 'suspended') await setEsim(e._id, 'suspended', { note: health }); await autoReplace({ ...e, ...set }, health.replace(/_/g, ' '), c) }
    else if (e.status === 'suspended' && health === 'healthy' && !e.replacedBy) { await setEsim(e._id, 'available', { note: 'provider lifted the suspension' }); alert(`✅ ${e._id} ${e.msisdn || ''}: suspension lifted by the provider — back in the pool.`) }
  }
  await reconcilePhoneTester(c)
}
// A requested number (or purchase) that never arrives: alert after 2 h, retire and rebuy the same role after 24 h.
// A bought line's own Spenza order decides it: failed order → the line fails now (no 24 h wait, it can't grab another SIM);
// completed → it takes exactly the SIM that order produced.
async function provisionCheck() {
  if (P.dry() || P.route() === 'phones') return
  for (const e of await C('bsEsims').find({ status: 'provisioning', iccid: null, providerRef: /^v3_/, createdAt: { $lt: new Date(Date.now() - 2 * MIN) } }).limit(10).toArray()) {
    const t = await axios.get(`https://api.spenza.com/api/v3/transactions/${encodeURIComponent(e.providerRef)}`, { timeout: 15000 }).then(r => r.data?.data).catch(() => null)
    const st = String(t?.status || '').toUpperCase()
    if (st === 'FAILED') {
      await setEsim(e._id, 'failed', { note: `Spenza order failed: ${String(t.message || t.error?.message || '').slice(0, 120)}` })
      incident('provision_failed', { esimId: e._id, ref: e.providerRef })
      alert(`❌ ${e._id} (${e.role}): Spenza's order failed (${e.providerRef}) — no line was created. Ask Spenza to refund it if it was billed.`)
    } else if (st === 'COMPLETED' && t.result?.iccid && !(await C('bsEsims').findOne({ iccid: t.result.iccid, _id: { $ne: e._id } }))) {
      const msisdn = t.result.mdn ? P.norm(t.result.mdn) : null
      await C('bsEsims').updateOne({ _id: e._id }, { $set: { iccid: t.result.iccid, providerEsimId: t.result.iccid, ...(msisdn ? { msisdn, activationDate: new Date() } : {}) } })
      if (msisdn) await setEsim(e._id, 'testing')
    }
  }
}
async function stuckLines(c) {
  for (const e of await C('bsEsims').find({ ...routeQ(c), status: { $in: ['provisioning', 'purchasing'] }, updatedAt: { $lt: new Date(Date.now() - 2 * HOUR) } }).toArray()) {
    const age = Date.now() - new Date(e.updatedAt || e.createdAt).getTime()
    if (age > DAY) { const reorder = c.reorderProviderFails && c.autoProvision && !c.manualApproval; await setEsim(e._id, 'failed', { note: 'no number after 24 h' }); alert(`❌ ${e._id} (${e.role}) never received a number in 24 h — retired.${reorder ? ' Buying a replacement.' : ' No replacement bought — /bulkprovision to buy one when you want.'}`); incident('stuck_line', { esimId: e._id, role: e.role }); if (reorder) await provisionOne(`${e._id} never got a number`, 'system', e.role || 'service') }
    else if (await once(`stuck:${e._id}`)) alert(`⏳ ${e._id} (${e.role}) has been waiting ${Math.round(age / HOUR)} h for its number from Spenza.${c.reorderProviderFails ? ' It is retired and replaced automatically at 24 h.' : ' It is retired at 24 h; no replacement is bought automatically.'}`)
  }
}
// ---------- line checks (monitor eSIM) ----------
// A check is a round trip through the webhook: line → peer (a natural, varied SMS carrying a unique 6-hex code), peer → line (a natural
// reply carrying the same code). It proves the line sends AND receives for 2 texts; wording is unbranded so carriers don't flag a
// repeated template (see checkText). Without a monitor another pool line is the peer. Preview (dry run) passes checks by itself
// unless BULK_ESIM_FAKE_CHECKS=manual.
// Two test lines take turns: today's line sends free tests, single texts and line checks; the other only receives replies
// to yesterday's single texts until it is renumbered and takes over (dailyTesterRenumber). A sick duty line hands over at once.
const TESTER_OK = { role: 'tester', status: { $in: USABLE }, health: { $in: GOOD_HEALTH }, msisdn: { $ne: null } }
async function dutyTester() {
  const d = await C('bsConfig').findOne({ _id: 'testerDuty' }) || {}
  if (d.next) { const n = await C('bsEsims').findOne({ _id: d.next, ...TESTER_OK }); if (n) { await C('bsConfig').updateOne({ _id: 'testerDuty' }, { $set: { esimId: n._id, since: new Date() }, $unset: { next: 1 } }); return n } }
  const cur = d.esimId && await C('bsEsims').findOne({ _id: d.esimId, ...TESTER_OK })
  if (cur) return cur
  const any = await C('bsEsims').findOne({ ...TESTER_OK, ...(d.next ? { _id: { $ne: d.next } } : {}) }, { sort: { activationDate: -1 } }) || await C('bsEsims').findOne(TESTER_OK)
  if (any) await C('bsConfig').updateOne({ _id: 'testerDuty' }, { $set: { esimId: any._id, since: new Date() } }, { upsert: true })
  return any
}
const monitorLine = () => C('bsEsims').findOne({ role: 'monitor', status: { $in: [...USABLE, 'testing'] }, health: { $nin: ['suspended', 'technically_failed', 'provider_restricted', 'plan_missing'] }, msisdn: { $ne: null } })
// Bird receiver: the check is one text from the SIM to our Bird number. It arrives → the SIM works; it doesn't → the SIM is bad.
// No partner SIM is involved, so a lone or brand-new SIM is checked at once and no line is ever blamed for another.
const birdCheck = (c) => !!(c.birdCheckNumber && require('../bird').enabled())
async function startBirdCheck(e, kind, round, c, pair = null) {
  const code = crypto.randomBytes(3).toString('hex'), auto = P.dry() && process.env.BULK_ESIM_FAKE_CHECKS !== 'manual'
  const md = msgDoc({ cid: 'system:health', to: c.birdCheckNumber, body: checkText(code, 'ping'), priority: 2, esimId: e._id, system: true })
  await C('bsTests').insertOne({ esimId: e._id, peer: null, receiver: 'bird', to: c.birdCheckNumber, msgId: md._id, type: 'check', kind, code, ...(round ? { round } : {}), ...(pair && !auto ? { pair } : {}), legs: { out: auto }, result: auto ? 'passed' : 'pending', at: new Date(), ...(auto ? { at2: new Date() } : {}) })
  await C('bsMessages').insertOne(md)
  if (auto) { await checkPassed(e, { kind, round }); return 'passed' }
  return 'pending'
}
// 2-step check (every check point while Bird is on): step 1 = the line texts Bird (it can send), step 2 = a SIM-to-SIM text to
// another of our lines that replies (a real mobile receives it). Both tests share a `pair` id; the line passes only when both did.
// 'admin' (from /bulkdc) pairs its own SIM-to-SIM step via twoStepTest.
const PAIRED_ELSEWHERE = new Set(['admin'])
async function startCheck(e, kind, round = null, opts = {}) {
  if (await C('bsTests').findOne({ esimId: e._id, type: 'check', result: 'pending' })) return 'pending'
  const cb = await cfg()
  if (birdCheck(cb)) {
    const pair = opts.pair || (PAIRED_ELSEWHERE.has(kind) || cb.twoStepChecks === false ? null : crypto.randomBytes(4).toString('hex'))
    const peer = pair && !opts.pair ? await checkPeer(e, opts) : null
    const r = await startBirdCheck(e, kind, round, cb, opts.pair || (peer ? pair : null))
    if (peer && r === 'pending') await startCheckWith(e, kind, peer, round, pair)
    return r
  }
  const peer = await checkPeer(e, opts)
  return peer ? startCheckWith(e, kind, peer, round, opts.pair || null) : 'no_peer'
}
async function checkPeer(e, opts = {}) {
  // anyHealth: an admin-ordered check may use a suspect line as the partner too — otherwise, once every line is suspect,
  // no check can be run at all and the admin cannot find out which line is really alive.
  const HEALTH = opts.anyHealth ? [...GOOD_HEALTH, 'suspect'] : GOOD_HEALTH
  if ((await cfg()).perOrderSims) {
    // Per-order eSIMs: the customer test line is the check partner (never another customer's eSIM); the test line itself is
    // checked against the monitor or a live order line when there is one.
    const good = { _id: { $ne: e._id }, status: { $in: USABLE }, health: { $in: HEALTH }, msisdn: { $ne: null } }
    const duty = await dutyTester()
    const peer = (duty && duty._id !== e._id ? duty : null) || await C('bsEsims').findOne({ ...good, role: 'tester' }) || await monitorLine() || (e.role === 'tester' && await C('bsEsims').findOne({ ...good, ...SERVICE }))
    return peer && peer._id !== e._id ? peer : null
  }
  // The partner must be on a sending account (phones ⇄ phones, Spenza ⇄ Spenza): a reply from a line that sits out never goes.
  // Phones: the partner's phone must be online too, or its reply never comes (→ no_peer instead of a check that can't pass).
  const c1 = await cfg(), ids = acctIds(c1), acc = { account: { $in: ids }, ...(c1.route === 'phones' ? await onlineLineQ() : {}) }
  const onSet = c1.route === 'phones' ? await onlinePhones() : null
  const on = (x) => (x && ids.includes(x.account || ids[0]) && (!onSet || !P.isGw(x.account) || onSet.has(devOf(x))) ? x : null)
  const mon = on(await monitorLine()), peer = mon && mon._id !== e._id ? mon : await C('bsEsims').findOne({ _id: { $ne: e._id }, ...SERVICE, ...acc, status: { $in: USABLE }, health: { $in: HEALTH }, msisdn: { $ne: null } })
  // Last resort: the tester and the monitor check each other while there is no service line.
  // …then any other line still under test: two new lines prove each other instead of joining unchecked.
  const aux = peer ? null : await C('bsEsims').findOne({ _id: { $ne: e._id }, ...acc, role: { $in: AUX }, status: { $in: [...USABLE, 'testing'] }, health: { $in: [...HEALTH, 'unknown'] }, msisdn: { $ne: null } })
    || await C('bsEsims').findOne({ _id: { $ne: e._id }, ...acc, status: 'testing', health: { $in: [...HEALTH, 'unknown'] }, msisdn: { $ne: null } })
  return peer || aux || await recvOnlyPeer(e, ids, onSet) || null
}
// Last-resort check partner: no healthy/unproven line is free. A conclusively send-dead line whose SIM is still in a phone and
// on a network can still RECEIVE, so it serves as the receive-end — the tested line's text reaching it proves the tested line
// can send. Gateway lines ONLY: there we can confirm the SIM is present + registered (so it genuinely receives) and never risk
// blaming the tested line for a partner that can't receive. The dead line itself is not scored and stays out of the send pool.
async function recvOnlyPeer(e, ids, onSet) {
  const cands = await C('bsEsims').find({ _id: { $ne: e._id }, account: { $in: ids }, msisdn: { $ne: null }, $or: [{ status: { $in: SEND_DEAD_STATUS } }, { health: { $in: SEND_DEAD_HEALTH } }] }).toArray()
  for (const x of cands) {
    if (!P.isGw(x.account)) continue
    if (onSet && !onSet.has(devOf(x))) continue
    if ((await simState(x)).ok) return x
  }
  return null
}
// Customer "not arrived" double-check: force a SIM-to-SIM delivery test from the suspect line to one of OUR other live lines —
// a real mobile handset, a stronger proof than the Bird toll-free. Runs even in Bird mode. It NEVER clears the suspicion (a plain
// check text can't carry the campaign's filtered content); it only tells the admin whether the line itself is dead or just filtered.
async function startPeerDoubleCheck(e, cid = null, refund = 0, kind = 'customer_peer', pair = null) {
  const c = await cfg(), ids = acctIds(c), onSet = c.route === 'phones' ? await onlinePhones() : null
  const usable = (x) => x && x._id !== e._id && x.msisdn && ids.includes(x.account) && (!onSet || !P.isGw(x.account) || onSet.has(devOf(x)))
  const mon = await monitorLine()
  // Admin diagnostic: when no partner is healthy, a suspect one is still used (healthy first) so the admin always gets an answer.
  // Admin test may also pair with a brand-new line still on its first check, so the other line still gets a real partner.
  const admin = kind === 'admin_peer'
  const found = (await C('bsEsims').find({ _id: { $ne: e._id }, account: { $in: ids }, status: { $in: admin ? [...USABLE, 'testing'] : USABLE }, health: { $in: admin ? [...GOOD_HEALTH, 'suspect', 'unknown'] : GOOD_HEALTH }, msisdn: { $ne: null } }).toArray()).filter(usable)
  const cands = []
  for (const x of found) if ((await simState(x)).ok) cands.push(x) // never a SIM pulled from the phone or without mobile service
  cands.sort((a, b) => (a.status === 'testing') - (b.status === 'testing'))
  const peer = (usable(mon) ? mon : null) || cands.find(x => x.health !== 'suspect') || cands[0] || await recvOnlyPeer(e, ids, onSet)
  if (!peer) return null
  await startCheckWith(e, kind, peer, null, pair)
  if (cid) await C('bsTests').updateOne({ esimId: e._id, kind, result: 'pending' }, { $set: { cid, refund: refund || 0 } }) // so a PASS can tell the customer, a FAIL can refund them
  return peer
}
// Admin "2-step test" (from /bulkdc): step 1 = the Bird receiver check (or SIM-to-SIM if Bird is off); step 2 = a SIM-to-SIM
// delivery test to a live line. Both results come back to the admin bot. Diagnostic only — a miss is reported, not auto-retired.
async function twoStepTest(esimId) {
  const c = await cfg(), ids = acctIds(c)
  const found = esimId ? [await C('bsEsims').findOne({ _id: esimId })].filter(Boolean)
    : await C('bsEsims').find({ account: { $in: ids }, status: { $in: [...USABLE, 'testing', 'suspended'] }, msisdn: { $ne: null } }).toArray()
  if (!found.length) return { error: esimId ? 'not_found' : 'no_lines' }
  // Only lines whose SIM is in a phone AND on a mobile network right now. A pulled SIM or one showing "Emergency calls only"
  // is reported with its reason, never tested (it cannot send, and its late "failed" result would only confuse the admin).
  const lines = [], simOut = [], noService = []
  for (const e of found) { const st = await simState(e); if (st.ok) lines.push(e); else if (st.why === 'no_service') noService.push({ id: e._id, msisdn: e.msisdn, carrier: st.carrier }); else simOut.push({ id: e._id, msisdn: e.msisdn }) }
  const phones = await phoneView()
  if (!lines.length) return { error: 'none', simOut, noService, phones }
  // First let any OVERDUE check resolve as a real miss — otherwise a line that is genuinely failing stays in limbo forever
  // when the admin keeps re-running /bulkdc faster than the check timeout (each run would void the pending miss before it counts).
  await checkTimeouts(c).catch(() => {})
  // Admin wants an answer now: a check still IN FLIGHT (not yet overdue) is dropped so step 1 isn't blocked. Overdue ones were
  // already counted above; this only supersedes the fresh in-flight checks, never erases a miss that had already been earned.
  await C('bsTests').updateMany({ esimId: { $in: lines.map(e => e._id) }, type: 'check', result: 'pending', kind: { $ne: 'customer_peer' } }, { $set: { result: 'void_admin_restart', voided: true } })
  // One run = ONE report: every test of this run carries `run`; single results are held back and finishRun sends the combined
  // verdict once all are in. A newer run replaces an unfinished older one (its tests were just voided above).
  const run = `a_${Date.now().toString(36)}${crypto.randomBytes(2).toString('hex')}`, t0 = new Date()
  await C('bsConfig').updateOne({ _id: 'adminRun' }, { $set: { id: run, at: t0, ids: lines.map(e => e._id), simOut, noService, done: false } }, { upsert: true })
  const out = []
  for (const e of lines) {
    const pair = birdCheck(c) ? crypto.randomBytes(4).toString('hex') : null // Bird off: step 1 is already SIM-to-SIM
    const bird = await startCheck(e, 'admin', null, { pair }).catch(() => 'err')
    const peer = await startPeerDoubleCheck(e, null, 0, 'admin_peer', pair).catch(() => null)
    await C('bsTests').updateMany({ esimId: e._id, type: 'check', kind: { $in: ['admin', 'admin_peer'] }, at: { $gte: t0 } }, { $set: { run } })
    out.push({ id: e._id, msisdn: e.msisdn, step1: bird, step2: peer ? peer._id : 'no second line' })
  }
  await finishRun().catch(() => {})
  return { ok: true, bird: birdCheck(c), to: c.birdCheckNumber, tested: out, simOut, noService, phones, waitMin: c.adminCheckTimeoutMin ?? 2 }
}
// Where a line's SIM is right now: ok (in a phone, on a network) · out (not in any phone) · no_service (in the phone but the
// phone shows no mobile service, e.g. "Emergency calls only" — it cannot send or receive).
async function simState(e) {
  if (!P.isGw(e.account)) return { ok: true }
  const d = await C('bsGwDevices').findOne({ _id: GW.deviceOf(e.iccid) }, { projection: { lines: 1 } }), sub = String(e.iccid).slice(String(e.iccid).lastIndexOf('-') + 1)
  const l = d && (d.lines || []).find(x => String(x.subId) === sub && x.number === e.msisdn)
  if (!l) return { ok: false, why: 'out' }
  return GW.registered(l) ? { ok: true, carrier: l.carrier } : { ok: false, why: 'no_service', carrier: l.carrier || 'No service' }
}
// What each phone holds right now, for the admin: "Pixel-1: SIM1 +1646… (vodafone, signal 2) · SIM2 +1262… (Emergency calls only ⚠️)".
async function phoneView() {
  const ds = await C('bsGwDevices').find({ approved: true, removed: { $ne: true } }).toArray()
  return ds.map(d => `📱 ${esc(d.name || d._id)}${GW.online(d) ? '' : ' (OFFLINE)'}: ${(d.lines || []).map(l => `SIM${(l.slot ?? 0) + 1} ${l.number || 'no number'} (${esc(l.carrier || '?')}${GW.registered(l) ? '' : ' ⚠️ no service'})`).join(' · ') || 'no SIM'}`)
}
// A SIM that is in the phone but has no mobile service is never tested (preUse waits) — say so once, so the admin isn't left
// waiting for a result that will not come.
async function noServiceNote(e) {
  if (!P.isGw(e.account) || !e.msisdn) return
  const st = await simState(e); if (st.why !== 'no_service') return
  const born = Math.max(new Date(e.createdAt || 0).getTime(), new Date(e.activationDate || 0).getTime())
  if (Date.now() - born < ((await cfg()).newSimGraceSec ?? 75) * 1000) return // a fresh eSIM needs a moment to register
  if (!(await once(`nosvc:${e._id}:${new Date(e.updatedAt || 0).getTime()}`))) return
  alert(`📵 ${e._id} ${e.msisdn}${AUX.includes(e.role) ? ` (${e.role} line)` : ''} is in the phone but has NO mobile service — the phone shows “${esc(st.carrier)}”. It cannot send or be tested, so it is NOT in the pool and no check result will come for it. It is tested by itself the moment it gets service. If it still shows this in a few minutes, this eSIM is deactivated/dead — swap it for a fresh one.`)
  incident('sim_no_service', { esimId: e._id, carrier: st.carrier })
}
// /bulkdc result: ONE message with a verdict per line, sent when every test of the run is back (or timed out).
const RUN_WAIT = 8 * MIN
async function finishRun() {
  const r = await C('bsConfig').findOne({ _id: 'adminRun' }); if (!r || r.done) return
  const tests = await C('bsTests').find({ type: 'check', run: r.id }).toArray()
  if (tests.some(t => t.result === 'pending') && Date.now() - new Date(r.at).getTime() < RUN_WAIT) return
  if (!(await C('bsConfig').updateOne({ _id: 'adminRun', id: r.id, done: false }, { $set: { done: true, doneAt: new Date() } })).modifiedCount) return
  const rows = [], good = [], bad = []
  for (const e of await C('bsEsims').find({ _id: { $in: r.ids } }).sort({ _id: 1 }).toArray()) {
    const mine = tests.filter(x => x.esimId === e._id), t = mine.find(x => x.receiver === 'bird') || mine[0], who = `<b>${e._id} ${e.msisdn || ''}</b> (${e.role || 'service'})`
    const st = await simState(e)
    if (!st.ok) { bad.push(e); rows.push(st.why === 'out' ? `📴 ${who} — TAKEN OUT of the phone during the test. Not counted.` : `📵 ${who} — NO SERVICE (phone shows “${esc(st.carrier)}”). Cannot send. Replace it if it stays like this.`); continue }
    if (!t) { rows.push(`⏸ ${who} — test could not start (try /bulkdc ${e._id})`); continue }
    const icon = t.pair ? await stepsIcon(t) : t.result === 'passed' ? '✅' : t.result === 'pending' ? '⏳' : FAILED.includes(t.result) ? '❌' : '⏸'
    const steps = await stepsText(t)
    const inPool = USABLE.includes(e.status) && GOOD_HEALTH.includes(e.health), birdFail = mine.some(x => x.receiver === 'bird' && FAILED.includes(x.result))
    const spent = P.isGw(e.account) && (e.campaignSent || 0) >= (await cfg()).phoneLineBudget
    let verdict
    if (icon === '✅') { verdict = inPool ? `WORKING — in the pool${spent ? ' (campaign budget used: singles/replies only)' : ''}` : `test passed — ${e.status}/${e.health}, not in the pool`; if (inPool) good.push(e) }
    else if (icon === '❌') { verdict = birdFail ? 'NOT SENDING — out of the pool. Replace this eSIM.' : 'sends to Bird, but its SIM-to-SIM text did not arrive — re-run /bulkdc before trusting it'; bad.push(e) }
    else verdict = icon === '⏳' ? 'no answer yet' : 'not counted'
    rows.push(`${icon} ${who} — ${verdict}\n     ${steps}`)
  }
  for (const x of r.noService || []) rows.push(`📵 <b>${x.id} ${x.msisdn || ''}</b> — NO SERVICE (phone shows “${esc(x.carrier)}”). Not tested: it cannot send. Replace it if it stays like this.`)
  for (const x of r.simOut || []) rows.push(`📴 <b>${x.id} ${x.msisdn || ''}</b> — not in any phone. Not tested.`)
  const phones = await phoneView()
  alert(`🔬 <b>/bulkdc result</b> — ${rows.length} line(s)\n${phones.join('\n')}\n\n${rows.join('\n')}\n\n${good.length ? `👉 <b>Can send now:</b> ${good.map(e => `${e._id} ${e.msisdn}`).join(', ')}` : '⛔ <b>No line can send right now</b> — put a working eSIM in the phone.'}${bad.length || (r.noService || []).length ? `\n🔁 <b>Replace:</b> ${[...bad.map(e => `${e._id} ${e.msisdn || ''}`), ...(r.noService || []).map(x => `${x.id} ${x.msisdn || ''}`)].join(', ')}` : ''}`)
}
// A line that truly failed its double-check: tell the customers who were waiting on it that a working line is ready, once one is.
async function drainRetryReady() {
  const waits = await C('bsRetryWait').find({}).limit(50).toArray(); if (!waits.length) return
  if (!(await freshSenders(await cfg())).length) return // no line can send yet — keep them waiting
  for (const w of waits) { await notify(w.cid, 'delivery', 'n_retry_ready', []); await C('bsRetryWait').deleteOne({ _id: w._id }) }
}
// A check passed: clear misses, un-pause a suspect line, let a new line join at once, keep a working test line.
// A 2-step test passes only when BOTH steps did. First step back → held as 'half' until the other arrives; if the other one
// already failed, the line was handled by that miss — just report the full picture.
const FAILED = ['no_delivery', 'no_return']
async function stepsDone(e, bt) {
  if (!bt?.pair || !bt._id) return true
  const sib = await C('bsTests').findOne({ pair: bt.pair, _id: { $ne: bt._id } })
  if (sib && (sib.result === 'pending' || FAILED.includes(sib.result))) {
    await C('bsTests').updateOne({ _id: bt._id, result: 'passed' }, { $set: { result: 'half' } })
    if (sib.result !== 'pending') { await checkAlert(e, bt, 'passed'); if (bt.round) await finishRound() }
    return false
  }
  if (sib?.result === 'half') await C('bsTests').updateOne({ _id: sib._id }, { $set: { result: 'passed' } })
  return true
}
async function checkPassed(e, bt) { try { return await checkPassed0(e, bt) } finally { if (bt?.run) await finishRun().catch(() => {}) } }
async function checkPassed0(e, bt) {
  if (!(await stepsDone(e, bt))) return
  await C('bsEsims').updateOne({ _id: e._id }, { $set: { recvMiss: 0, sendMiss: 0, lastCheckOkAt: new Date(), checkedSubmitted: e.stats?.submitted || 0, awaitCheck: null, reconnectMiss: 0 } })
  if (e.health !== 'suspect') await checkAlert(e, bt, 'passed')
  if (bt.round) await finishRound()
  const byAdmin = ['admin', 'admin_peer'].includes(bt.kind) // /bulkdc: the admin asked — a full pass brings any suspected line back
  if (e.health === 'suspect') {
    // Carrier-level filtering (customers say "not arrived") is INVISIBLE to a self-check: our Bird number and the SIM-to-SIM
    // peer are not spam-filtered consumer handsets, so this check passing proves nothing about real delivery. A suspicion
    // raised by real customers must NOT be cleared by it — only the admin (or a number/line replacement) can clear it.
    if (e.suspectReason === 'customer_complaints' && !byAdmin) {
      await C('bsEsims').updateOne({ _id: e._id }, { $set: { lastCheckOkAt: new Date() } })
      if (bt.kind === 'customer_peer') { alert(`✅ Double-check: ${e._id} ${e.msisdn || ''} CAN deliver a plain text to a real mobile (SIM-to-SIM to ${bt.peer} arrived). So the customer "not arrived" is most likely carrier filtering of the message CONTENT, not a dead line. It stays OUT of the pool — change the number or soften the wording.`); if (bt.cid) await notify(bt.cid, 'delivery', 'n_route_ok', []) }
      else if (await once(`cx-suspect-note:${e._id}`)) alert(`ℹ️ ${e._id} ${e.msisdn || ''}: its check text still reaches ${bt.receiver === 'bird' ? 'Bird' : 'its peer'}, but customers reported it NOT arriving — carrier filtering a self-check can't see. It stays OUT of the send pool until you replace the number/line or clear it.`)
      await reconcilePhoneTester(await cfg()).catch(() => {}) // if it was the tester, hand the role to a line that passed
      return
    }
    await C('bsEsims').updateOne({ _id: e._id, health: 'suspect' }, { $set: { health: 'healthy', failRun: 0, noSvcRun: 0, undeliveredStreak: 0, undeliveredTo: [] }, $unset: { suspectAt: '', failPause: '', suspectReason: '' } }); if (!bt.run) alert(`✅ ${e._id} ${e.msisdn}: re-check ${passWhy(bt)} — back to sending.`)
  }
  // A new / replaced line that just passed joins the pool immediately, instead of waiting for the next health check.
  const fresh = await C('bsEsims').findOne({ _id: e._id })
  const rejoin = byAdmin && fresh && (fresh.status === 'suspended' || fresh.status === 'testing') && fresh.msisdn
  if (rejoin || (fresh?.status === 'testing' && fresh.msisdn && await C('bsTests').findOne({ esimId: e._id, type: 'check', kind: 'pre_use', result: 'passed' }))) {
    await setEsim(e._id, 'available', { health: 'healthy', lastOkAt: new Date(), sendMiss: 0, recvMiss: 0, failRun: 0, noSvcRun: 0 })
    if (fresh.status === 'suspended') await C('bsEsims').updateOne({ _id: e._id }, { $unset: { replacedBy: '', suspectAt: '', failPause: '', suspectReason: '' } })
    if (!bt.run) alert(`✅ ${e._id} ${fresh.msisdn}${AUX.includes(fresh.role) ? ` (${fresh.role} line)` : ''} passed its ${byAdmin ? '/bulkdc 2-step test' : 'delivery check'} and ${fresh.status === 'suspended' ? 'is back in' : 'joined'} the pool${fresh.role === 'tester' ? ' — customer test buttons are back on' : ''}.${(fresh.campaignSent || 0) >= (await cfg()).phoneLineBudget ? ' Its campaign budget is used up, so it carries single texts and replies only.' : ''}`)
    incident('line_joined', { esimId: e._id, via: byAdmin ? 'admin_2step' : 'instant_preuse' })
    await drainRetryReady() // a new/replaced line is live → tell customers waiting after a failed line to try again
  }
  // No healthy test line left → the line that just passed becomes the test line.
  await reconcilePhoneTester(await cfg()).catch(() => {})
}
// Bird receiver: every few seconds while a Bird check is waiting, read the texts that reached our Bird number and match codes.
let birdPollBusy = false
async function pollBirdChecks() {
  if (birdPollBusy) return; birdPollBusy = true
  try {
    const c = await cfg(); if (!birdCheck(c)) return
    let pend = await C('bsTests').find({ type: 'check', receiver: 'bird', result: 'pending', failNow: { $ne: true } }).toArray(); if (!pend.length) return
    // The phone refused to send the check text: fail it now with the phone's reason instead of waiting out the timeout.
    const bad = await C('bsMessages').find({ _id: { $in: pend.map(t => t.msgId).filter(Boolean) }, status: 'failed' }, { projection: { failureReason: 1 } }).toArray()
    for (const m of bad) await C('bsTests').updateOne({ msgId: m._id, result: 'pending' }, { $set: { failNow: true, sendError: m.failureReason || 'send failed' } })
    if (bad.length) { await checkTimeouts(c); await finishRound(); pend = pend.filter(t => !bad.some(m => m._id === t.msgId)); if (!pend.length) return }
    const since = new Date(Math.min(...pend.map(t => new Date(t.at).getTime())) - 60e3)
    const msgs = await require('../bird').inboundSms(c.birdCheckNumber, since)
    for (const m of msgs) for (const code of checkCodes(m.text)) {
      const r = await C('bsTests').findOneAndUpdate({ type: 'check', receiver: 'bird', code, result: 'pending' }, { $set: { 'legs.out': true, result: 'passed', at2: new Date(), birdMsgId: m.id, from: m.from } }, { returnDocument: 'after' })
      const bt = r?.value !== undefined ? r.value : r; if (!bt) continue
      const e = await C('bsEsims').findOne({ _id: bt.esimId }); if (e) await checkPassed(e, bt)
    }
  } catch (err) { if (await once(`bird-poll-err:${new Date().toISOString().slice(0, 13)}`)) alert(`⚠️ Line checks: reading the Bird number failed (${esc(require('../bird').errOf(err))}) — checks wait and retry.`) }
  finally { birdPollBusy = false }
}
// Live line-check texts look like ordinary person-to-person SMS (varied, unbranded) so carriers don't flag a repeated template.
// The only machine-readable part is the unique 6-hex `code`; onWebhook extracts it and matches the round-trip by DB state, not wording.
const CHECK_PING = [
  (c) => `hey you around later? ${c}`,
  (c) => `lol that's so funny 😂 ${c}`,
  (c) => `omg yes finally!! ${c}`,
  (c) => `haha ok see you then ${c}`,
  (c) => `yeah i'm down, let's do it ${c}`,
  (c) => `miss you! call me when free ${c}`,
  (c) => `wait what happened 😅 ${c}`,
  (c) => `ok sounds good, ttyl ${c}`,
]
const CHECK_REPLY = [
  (c) => `haha yesss ${c}`,
  (c) => `lol ok cool ${c}`,
  (c) => `omg same 😂 ${c}`,
  (c) => `sure thing! ${c}`,
  (c) => `yeah for real ${c}`,
  (c) => `aw thanks 🙂 ${c}`,
]
const checkText = (code, leg) => { const pool = leg === 'reply' ? CHECK_REPLY : CHECK_PING; return pool[Math.floor(Math.random() * pool.length)](code) }
// Pull every 6-hex token a check code could hide in (onWebhook tries each against a pending test).
const checkCodes = (text) => [...new Set((String(text || '').toLowerCase().match(/[0-9a-f]{6}/g) || []))]
async function startCheckWith(e, kind, peer, round = null, pair = null) {
  const code = crypto.randomBytes(3).toString('hex'), auto = P.dry() && process.env.BULK_ESIM_FAKE_CHECKS !== 'manual'
  const recvOnly = sendDead(peer) // partner can only RECEIVE — its arrival alone proves this line can send; no reply is expected
  const md = msgDoc({ cid: 'system:health', to: peer.msisdn, body: checkText(code, 'ping'), priority: 2, esimId: e._id, system: true })
  await C('bsTests').insertOne({ esimId: e._id, peer: peer._id, msgId: md._id, type: 'check', kind, code, ...(round ? { round } : {}), ...(pair && !auto ? { pair } : {}), ...(recvOnly ? { recvOnly: true } : {}), legs: { out: auto, back: auto }, result: auto ? 'passed' : 'pending', at: new Date(), ...(auto ? { at2: new Date() } : {}) })
  await C('bsMessages').insertOne(md)
  if (auto) { await C('bsEsims').updateOne({ _id: e._id }, { $set: { recvMiss: 0, sendMiss: 0, lastCheckOkAt: new Date(), checkedSubmitted: e.stats?.submitted || 0, awaitCheck: null, reconnectMiss: 0 } }); await checkAlert(e, { kind, round }, 'passed'); return 'passed' }
  return 'pending'
}
// Phone SIM ready to be checked: the phone reports it registered on a network, and it appeared at least NEW_SIM_GRACE ago
// (a fresh eSIM takes a moment before texts flow). Checking earlier always "fails" and wrongly counts against the SIM.
async function simReady(e) {
  if (!P.isGw(e.account)) return true
  const d = await C('bsGwDevices').findOne({ _id: GW.deviceOf(e.iccid) }, { projection: { lines: 1, lastSeen: 1, approved: 1, paused: 1, removed: 1 } }), sub = Number(String(e.iccid).split('-').pop())
  const born = Math.max(new Date(e.createdAt || 0).getTime(), new Date(e.activationDate || 0).getTime())
  return !!d && GW.online(d) && GW.registered((d.lines || []).find(l => l.subId === sub)) && Date.now() - born >= ((await cfg()).newSimGraceSec ?? 75) * 1000
}
// New or replaced line: must pass one check before it joins the pool; two failed checks retire it (and a new eSIM is bought).
async function preUse(e, c) {
  if (!(await simReady(e))) { await noServiceNote(e).catch(() => {}); return 'wait' } // not on the network yet / just appeared — the next heartbeat tries again, nothing counted
  if (await C('bsTests').findOne({ esimId: e._id, type: 'check', kind: 'pre_use', result: 'passed' })) return 'passed'
  if ((await C('bsTests').countDocuments({ esimId: e._id, type: 'check', kind: 'pre_use', result: { $in: ['no_delivery', 'no_return'] }, dupMiss: { $ne: true } })) >= 2) {
    await setEsim(e._id, 'failed', { note: 'pre-use check failed twice' }); alert(`❌ ${e._id} ${e.msisdn}: the new ${e.role === 'monitor' ? 'monitor ' : e.role === 'tester' ? 'tester ' : ''}line does not pass the delivery check — retired.${c.autoProvision && !c.manualApproval ? ' Buying a new eSIM.' : ' Use /bulkprovision for a new eSIM.'}`); incident('verify_failed', { esimId: e._id })
    if (c.autoProvision && !c.manualApproval) await orderOrQueue(`${e._id} failed its pre-use check`, 'system', e.role || 'service', null, e._id)
    return 'failed'
  }
  const r = await startCheck(e, 'pre_use')
  if (r === 'no_peer') {
    S.log(`[BulkESIM] no_peer ${e._id}: ${JSON.stringify(await C('bsEsims').find({ _id: { $ne: e._id }, status: { $nin: GONE } }).project({ account: 1, role: 1, status: 1, health: 1 }).limit(10).toArray())}`)
    if (await once(`nopeer:${e._id}`)) alert(`⚠️ ${e._id} ${e.msisdn}: no other line to check delivery against — joined the pool UNCHECKED (it is checked as soon as another SIM is in the phone).`); return 'unchecked'
  }
  return r
}
// Active line: re-checked every testEveryHours whether it sent anything or not (so an idle/dead SIM is caught before it is
// ever picked), and at once when failures spike (3+ in an hour) or after checkEveryTexts texts since its last pass.
// Phone line that passed its check and has sent nothing since: not re-tested on a timer — it is checked right before its next
// campaign use (beforeUse). The test line and lines that are sending keep their regular checks.
const idleLine = (e, c) => c.route === 'phones' && P.isGw(e.account) && e.role !== 'tester' && !!e.lastCheckOkAt && (e.stats?.submitted || 0) - (e.checkedSubmitted || 0) <= 0
const useCheckDue = (e, c) => idleLine(e, c) && Date.now() - new Date(e.lastCheckOkAt).getTime() > c.warmStaleMin * MIN
const useChecking = (e) => e.useCheckAt && Date.now() - new Date(e.useCheckAt).getTime() < 6 * MIN && !(e.lastCheckOkAt && new Date(e.lastCheckOkAt) >= new Date(e.useCheckAt))
// Campaign text about to use idle lines: those whose last pass is older than warmStaleMin sit out and are checked now; they
// join the sending the moment the check passes (the other lines keep sending meanwhile).
async function useHold(pool, c) {
  const held = new Set()
  for (const e of pool) {
    if (!useCheckDue(e, c)) continue
    held.add(e._id)
    if (useChecking(e)) continue
    await C('bsEsims').updateOne({ _id: e._id }, { $set: { useCheckAt: new Date() } })
    await startCheck(e, 'before_use')
  }
  return held
}
async function dueCheck(e, c) {
  const since = (e.stats?.submitted || 0) - (e.checkedSubmitted || 0), sentSince = AUX.includes(e.role) || since > 0, stale = Date.now() - new Date(e.lastCheckOkAt || 0).getTime() > c.testEveryHours * HOUR
  if (since >= (e.noDlr ? c.checkEveryTextsNoDlr : c.checkEveryTexts)) return startCheck(e, 'volume')
  const spike = await C('bsMessages').countDocuments({ esimId: e._id, status: 'failed', submittedAt: { $gt: new Date(Date.now() - HOUR) } }, { limit: 3 }) >= 3
  if (spike && Date.now() - new Date(e.lastCheckOkAt || 0).getTime() > 30 * MIN) return startCheck(e, 'spike')
  if (stale && !idleLine(e, c)) return checkRound(c, 'scheduled') // one line due → every non-idle line is checked together
}
// Canary: while sending, every line texts the monitor after each checkEveryTexts texts → a silently filtered line is caught in ~15 min.
async function volumeChecks(c) {
  for (const e of await C('bsEsims').find({ ...routeQ(c), status: { $in: USABLE }, health: 'healthy', msisdn: { $ne: null } }).toArray()) {
    if ((e.stats?.submitted || 0) - (e.checkedSubmitted || 0) >= (e.noDlr ? c.checkEveryTextsNoDlr : c.checkEveryTexts)) await startCheck(e, 'volume')
  }
}
// Warm-up: a line idle for warmStaleMin is re-proven before customers use it (tester when a customer opens BulkSMS; service lines
// warmLeadMin before a booked start). A dead idle line is pulled before anything is sent from it. One check per line at a time.
async function warmUp({ roles = null } = {}) {
  const c = await cfg(), stale = new Date(Date.now() - c.warmStaleMin * MIN), q = { ...routeQ(c), status: { $in: USABLE }, health: 'healthy', msisdn: { $ne: null }, $or: [{ lastCheckOkAt: { $lt: stale } }, { lastCheckOkAt: null }] }
  if (roles === 'tester') q.role = 'tester'; else if (roles === 'service') Object.assign(q, SERVICE)
  const due = await C('bsEsims').find(q).toArray()
  if (roles === 'tester') return due.length ? ((await checkRound(c, 'customer'))?.started || 0) : 0 // customer opened BulkSMS → full round
  let n = 0
  for (const e of due) if (await startCheck(e, 'warmup') !== 'no_peer') n++
  return n
}
async function warmBookings(c) {
  const soon = await C('bsBookings').countDocuments({ paymentStatus: 'paid', status: { $in: ['confirmed', 'scheduled', 'provisioning', 'processing'] }, startAt: { $lte: new Date(Date.now() + c.warmLeadMin * MIN), $gt: new Date(Date.now() - HOUR) } }, { limit: 1 })
  if (soon) await warmUp({ roles: 'service' })
}
// Pending checks older than 10 min fail: no_delivery (line → monitor never arrived) or no_return (monitor → line never arrived).
// Several lines failing delivery to the same monitor at once means the monitor is the problem: those checks are voided and it is replaced.
async function checkTimeouts(c) {
  // No inbound text at all for 6 h means texts aren't reaching us (webhook), not that every line is dead: void the checks instead of
  // retiring lines and buying new ones in a loop; re-register the webhook and tell the admin.
  // Phones deliver in seconds, so a check that hasn't come back in phoneCheckTimeoutMin has missed (Spenza keeps 10 min).
  const tmo = c.route === 'phones' ? (c.phoneCheckTimeoutMin ?? 4) * MIN : 10 * MIN
  // 2-step: step 1 passed but step 2 was voided (partner removed / unproven / admin restart) → step 1 alone decides.
  for (const h of await C('bsTests').find({ type: 'check', result: 'half', at: { $gt: new Date(Date.now() - DAY) } }).toArray()) {
    const s = await C('bsTests').findOne({ pair: h.pair, _id: { $ne: h._id } })
    if (s && (s.result === 'pending' || FAILED.includes(s.result))) continue
    if (!(await C('bsTests').updateOne({ _id: h._id, result: 'half' }, { $set: { result: 'passed', soloPass: true } })).modifiedCount) continue
    const he = await C('bsEsims').findOne({ _id: h.esimId }); if (he) await checkPassed(he, { ...h, result: 'passed' })
  }
  // SIM-to-SIM text the phone refused to send: fail it now with the phone's reason (the Bird step does the same in pollBirdChecks).
  const s2s = await C('bsTests').find({ type: 'check', result: 'pending', failNow: { $ne: true }, receiver: { $ne: 'bird' }, msgId: { $ne: null } }, { projection: { msgId: 1 } }).toArray()
  if (s2s.length) for (const m of await C('bsMessages').find({ _id: { $in: s2s.map(t => t.msgId) }, status: 'failed' }, { projection: { failureReason: 1 } }).toArray()) await C('bsTests').updateOne({ msgId: m._id, result: 'pending' }, { $set: { failNow: true, sendError: m.failureReason || 'send failed' } })
  // /bulkdc tests answer fast: phones deliver in seconds, so the admin's run is closed after adminCheckTimeoutMin.
  const runTmo = Math.min(tmo, (c.adminCheckTimeoutMin ?? 2) * MIN)
  const due = await C('bsTests').find({ type: 'check', result: 'pending', $or: [{ failNow: true }, { at: { $lt: new Date(Date.now() - tmo) } }, { run: { $ne: null }, at: { $lt: new Date(Date.now() - runTmo) } }, { kind: 'reconnect', at: { $lt: new Date(Date.now() - (c.reconnectCheckMin ?? 4) * MIN) } }] }).toArray()
  const loop = due.filter(t => t.receiver !== 'bird') // Bird checks are read from Bird, not the phones' inbound feed
  if (loop.length && !(await C('bsWebhooks').countDocuments({ at: { $gt: new Date(Date.now() - 6 * HOUR) } }, { limit: 1 }))) {
    await C('bsTests').updateMany({ _id: { $in: loop.map(t => t._id) } }, { $set: { result: 'inbound_down', voided: true } })
    if (await once(`inbounddown:${new Date().toISOString().slice(0, 13)}`)) {
      const r = process.env.SELF_URL && !P.dry() ? await registerWebhook(process.env.SELF_URL).then(() => 're-registered').catch(e => `re-registration failed: ${e.message}`) : 'SELF_URL not set'
      alert(c.route === 'phones' ? '📭 No incoming texts have come from the gateway phones for 6 h, so line checks can\'t pass — lines are NOT retired meanwhile. Check the phones are connected (/bulkphones) and chat features (RCS) are OFF in Google Messages.' : `📭 No incoming texts have reached the platform for 6 h, so line checks can't pass — lines are NOT retired or replaced meanwhile. Webhook ${r}. If this continues, check SELF_URL and /bulkwebhook.`); incident('inbound_down', { checks: due.length })
    }
    due.splice(0, due.length, ...due.filter(t => t.receiver === 'bird'))
  }
  for (const t of due) {
    // Receive-only partner: its arrival (out leg) is the whole proof — the tested line can send. No reply is ever expected, so a
    // timeout with the out leg already in is a PASS, not a "reply never came back". (Normally handled live by the webhook; this
    // is the safety net.) If the out leg never arrived, it stays a real no_delivery below — the tested line genuinely couldn't send.
    if (t.recvOnly && t.legs?.out) {
      await C('bsTests').updateOne({ _id: t._id }, { $set: { result: 'passed', soloPass: true, ...(t.at2 ? {} : { at2: new Date() }) } })
      const e0 = await C('bsEsims').findOne({ _id: t.esimId }); if (e0) await checkPassed(e0, { ...t, result: 'passed' })
      if (t.round) await finishRound(); continue
    }
    const result = t.legs?.out ? 'no_return' : 'no_delivery'
    // The SIM was taken out of the phone while its check was waiting: nothing to conclude and nothing to tell — a "failed"
    // result about a SIM that is no longer there only confuses the admin. Not counted, no alert.
    const own = await C('bsEsims').findOne({ _id: t.esimId })
    if (own && P.isGw(own.account) && (await simState(own)).why === 'out' && await C('bsGwDevices').findOne({ _id: GW.deviceOf(own.iccid) }, { projection: { _id: 1 } })) {
      await C('bsTests').updateOne({ _id: t._id }, { $set: { result: 'void_sim_out', voided: true } }); if (t.round) await finishRound(); continue
    }
    // 2-step pair whose other step already missed: one dead line = ONE miss, not two — record it, report the full picture.
    const sib = t.pair ? await C('bsTests').findOne({ pair: t.pair, _id: { $ne: t._id } }) : null
    if (sib && FAILED.includes(sib.result)) {
      await C('bsTests').updateOne({ _id: t._id }, { $set: { result, dupMiss: true } })
      const e0 = await C('bsEsims').findOne({ _id: t.esimId }); if (e0) await checkAlert(e0, t, result, /^admin/.test(t.kind))
      if (t.round) await finishRound()
      continue
    }
    // Customer "not arrived" SIM-to-SIM double-check: diagnose only, never run it through the generic suspect/retire/recheck path
    // (the line is already suspect from the complaints). A miss here means the line itself isn't delivering, not just content.
    if (t.kind === 'customer_peer' || t.kind === 'admin_peer') {
      await C('bsTests').updateOne({ _id: t._id }, { $set: { result } })
      if (t.round) await finishRound()
      const e = await C('bsEsims').findOne({ _id: t.esimId })
      incident('peer_check_failed', { esimId: t.esimId, peer: t.peer, result, kind: t.kind })
      if (e && t.kind === 'admin_peer') await checkAlert(e, t, result, true)
      else if (e) alert(`⛔ Double-check FAILED: ${e._id} ${e.msisdn || ''} couldn't deliver a plain SIM-to-SIM text to ${t.peer} — the LINE itself is dead (not just content). Replace it. Out of the pool.`)
      if (t.cid) { // refund the single SMS, promise a working line, and alert them to retry once one is ready
        if (t.refund) await notify(t.cid, 'refund', 'n_route_down', [t.refund], { amount: t.refund })
        else await notify(t.cid, 'delivery', 'n_route_down', [0])
        await C('bsRetryWait').updateOne({ _id: t.cid }, { $setOnInsert: { cid: t.cid, at: new Date() } }, { upsert: true })
        await drainRetryReady()
      }
      continue
    }
    // The partner is a brand-new SIM that hasn't proven itself: a miss says nothing about this (proven) line — void it, no miss.
    const pr = t.peer ? await C('bsEsims').findOne({ _id: t.peer }, { projection: { status: 1, lastCheckOkAt: 1 } }) : null, me = await C('bsEsims').findOne({ _id: t.esimId }, { projection: { status: 1 } })
    if (pr && pr.status === 'testing' && me && me.status !== 'testing') { await C('bsTests').updateOne({ _id: t._id }, { $set: { result: 'void_peer_unproven', voided: true } }); if (t.round) await finishRound(); continue }
    await C('bsTests').updateOne({ _id: t._id }, { $set: { result } })
    // Reconnect check missed: the line is already held back (awaitCheck) and awaitRetry checks it again — no suspect/retire, no miss count.
    if (t.kind === 'reconnect') {
      const r = await C('bsEsims').findOneAndUpdate({ _id: t.esimId }, { $inc: { reconnectMiss: 1 } }, { returnDocument: 'after' }), e = r && r.ok !== undefined ? r.value : r
      incident('check_failed', { esimId: t.esimId, peer: t.peer, kind: t.kind, result })
      if (e && e.reconnectMiss === 3) alert(`🔴 ${e._id} ${e.msisdn || ''}${roleTag(e)}: still failing after the phone reconnected — 3 checks missed. It stays out of sending; re-checked every 15 min. Check this SIM on the phone (signal, SMS app, eSIM on).`)
      else if (e && e.reconnectMiss < 3) await checkAlert(e, t, result)
      continue
    }
    await C('bsEsims').updateOne({ _id: t.esimId }, { $inc: t.legs?.out ? { recvMiss: 1 } : { sendMiss: 1 } }); const e = await C('bsEsims').findOne({ _id: t.esimId })
    incident('check_failed', { esimId: t.esimId, peer: t.peer, kind: t.kind, result })
    // Admin forced this line to finish its budget: a missed check neither pauses nor retires it — roll the miss back, keep sending, re-check.
    if (e && e.forceBudget && P.isGw(e.account) && (e.campaignSent || 0) < c.phoneLineBudget && USABLE.includes(e.status)) {
      await C('bsEsims').updateOne({ _id: e._id }, { $inc: t.legs?.out ? { recvMiss: -1 } : { sendMiss: -1 }, $set: { health: 'healthy' } })
      await startCheck(e, 'recheck'); continue
    }
    // A line that is genuinely two-way-alive (a REAL reply came in within liveProofMin — proof it both delivers and receives) is
    // not retired on a single missed loopback check, common on gateway phones where the two SIMs text each other. Roll the miss
    // back and re-check. Sending texts OUT is NOT accepted as proof: a line can keep firing outbound while its receive path is
    // dead, so if its checks stop passing and no reply arrives, it is suspected and paused like any dead line.
    if (result === 'no_delivery' && e && USABLE.includes(e.status) && e.health === 'healthy' && (e.sendMiss || 0) < 2 && await recentlyLive(e, c)) {
      await C('bsEsims').updateOne({ _id: e._id }, { $inc: { sendMiss: -1 } })
      if (await once(`liveproof:${e._id}:${Math.floor(Date.now() / (30 * MIN))}`)) alert(`🟢 ${e._id} ${e.msisdn || ''}${roleTag(e)}: a line-check text didn't arrive, but a real reply came in just now (it is receiving) — kept sending, re-checking. If its checks keep missing and no more replies arrive, it is paused and you are asked to swap the eSIM.`)
      await startCheck(e, 'recheck')
    }
    // Silent death guard: the check text never left this line → stop sending from it now (texts move to other lines) and re-check at once.
    else if (result === 'no_delivery' && e && USABLE.includes(e.status) && e.health === 'healthy' && (e.sendMiss || 0) < 2) {
      await C('bsEsims').updateOne({ _id: e._id, health: 'healthy' }, { $set: { health: 'suspect', suspectAt: new Date() } })
      const note = `🟠 ${e._id} ${e.msisdn || ''}${await testerHandoff(e, c)}: ${t.pair ? await stepsText(t) : t.receiver === 'bird' ? `check text ${missWhy(t)}` : "a check text didn't arrive"} — paused from sending and re-checking now. A second miss retires and replaces it.${P.isGw(e.account) && (e.campaignSent || 0) < c.phoneLineBudget ? ` To keep it sending the rest of its ${c.phoneLineBudget}: /bulkforce ${e._id}` : ''}`
      if (!t.run) alert(note)
      incident('line_suspect', { esimId: e._id, kind: t.kind })
      await startCheck(e, 'recheck')
    } else if (e) await checkAlert(e, t, result)
  }
  for (const t of await C('bsTests').find({ type: { $in: ['loop', 'verify'] }, result: 'pending', at: { $lt: new Date(Date.now() - 10 * MIN) } }).toArray()) await C('bsTests').updateOne({ _id: t._id }, { $set: { result: 'no_reply' } })
  await finishRun().catch(() => {})
  const mon = await monitorLine(); if (!mon) return
  const bad = await C('bsTests').find({ type: 'check', peer: mon._id, result: 'no_delivery', kind: { $ne: 'reconnect' }, at: { $gt: new Date(Date.now() - 30 * MIN) }, voided: { $ne: true } }).toArray() // a phone outage is not the monitor's fault
  if (new Set(bad.map(t => t.esimId)).size >= 2) {
    for (const t of bad) { await C('bsTests').updateOne({ _id: t._id }, { $set: { voided: true, result: 'monitor_fault' } }); await C('bsEsims').updateOne({ _id: t.esimId }, { $inc: { sendMiss: -1 } }); await C('bsEsims').updateOne({ _id: t.esimId, health: 'suspect' }, { $set: { health: 'healthy' }, $unset: { suspectAt: '' } }) }
    alert(`🩺 Monitor line ${mon._id} ${mon.msisdn} missed checks from ${bad.length} lines — it is the suspect, not the lines. Replacing the monitor.`); incident('monitor_fault', { esimId: mon._id, lines: [...new Set(bad.map(t => t.esimId))] })
    await setEsim(mon._id, 'suspended', { health: 'technically_failed', note: 'monitor not receiving' }); await autoReplace({ ...mon, status: 'suspended' }, 'monitor not receiving checks', c)
  }
}

// Periodic proof-of-life digest for the admin: every checkDigestHours, one message listing each line's role, number, health
// and how many delivery checks (before/during/idle/periodic) passed vs missed since the last digest — so the admin sees the
// routine passes, not only the failures. Failures still alert immediately as they happen.
const ago = (d) => { if (!d) return 'never'; const m = Math.round((Date.now() - new Date(d).getTime()) / 60000); return m < 60 ? `${m}m ago` : m < 1440 ? `${Math.round(m / 60)}h ago` : `${Math.round(m / 1440)}d ago` }
// Every finished delivery check (pass or miss) reaches the admin as it happens; turn off with checkAlerts=false.
const CHECK_KIND = { before_use: 'before its next campaign use', pre_use: 'before use', volume: 'during sending', spike: 'after failures', periodic: 'periodic', idle: 'idle', reconnect: 'after reconnect', warmup: 'warm-up', recheck: 're-check', admin: 'manual test', admin_peer: 'SIM-to-SIM test', customer_peer: 'SIM-to-SIM double-check', customer_report: 'after a customer report' }
const birdWhy = (t) => t.sendError ? `the phone couldn't send it (${esc(t.sendError)})` : `it was sent but never reached Bird ${t.to}`
const missWhy = (t, res) => t?.receiver === 'bird' ? `NOT delivered to Bird — ${birdWhy(t)}` : res === 'no_return' ? 'reply never came back' : 'check text never arrived'
const passWhy = (t) => `${t?.receiver === 'bird' ? `delivered to Bird ${t.to}` : 'passed'}${t?.at2 ? ` in ${Math.max(1, Math.round((new Date(t.at2) - new Date(t.at)) / 1000))}s` : ''}`
// A line is "down" if it is gone, suspended or in a failed/suspect health — a SIM-to-SIM miss to such a partner says nothing
// about THIS line, only about the partner. Used so one dead line never turns its healthy sender into a false ❌ alert.
const DOWN_HEALTH = ['sending_failure', 'technically_failed', 'suspect', 'suspended', 'provider_restricted', 'plan_missing']
const partnerBad = async (x) => (await peerDown(x.peer)) || !!(x.run && await C('bsTests').findOne({ run: x.run, esimId: x.peer, receiver: 'bird', result: { $in: FAILED } }))
const VOID_WHY = { void_peer_removed: 'partner SIM was taken out of the phone', void_sim_out: 'SIM was taken out of the phone', void_admin_restart: 'replaced by a newer test', void_peer_unproven: 'partner is a new SIM still proving itself' }
const peerDown = async (id) => { if (!id) return false; const p = await C('bsEsims').findOne({ _id: id }, { projection: { status: 1, health: 1 } }); if (!p) return true; return GONE.includes(p.status) || p.status === 'suspended' || DOWN_HEALTH.includes(p.health) }
// One line per 2-step check: "Bird ✅ 9s · SIM-to-SIM → ESIM-0990 +1262… ✅ 13s" — so the admin sees exactly which step a line passed.
async function stepsText(t) {
  const all = t.pair ? await C('bsTests').find({ pair: t.pair }).toArray() : [await C('bsTests').findOne({ _id: t._id }) || t]
  const secs = (x) => x.at2 ? ` ${Math.max(1, Math.round((new Date(x.at2) - new Date(x.at)) / 1000))}s` : ''
  const birdOk = all.some(x => x.receiver === 'bird' && ['passed', 'half'].includes(x.result))
  const parts = []
  for (const x of all.sort((a, b) => (a.receiver === 'bird' ? 0 : 1) - (b.receiver === 'bird' ? 0 : 1))) {
    const ok = ['passed', 'half'].includes(x.result), pend = x.result === 'pending'
    if (x.receiver === 'bird') { parts.push(`Bird ${ok ? `✅${secs(x)}` : pend ? '⏳ waiting' : FAILED.includes(x.result) ? `❌ ${birdWhy(x)}` : `⏸ not counted (${VOID_WHY[x.result] || String(x.result).replace(/_/g, ' ')})`}`); continue }
    const p = await C('bsEsims').findOne({ _id: x.peer }, { projection: { msisdn: 1, status: 1, health: 1 } })
    // SIM-to-SIM miss while THIS line's own send path (Bird) passed and the partner is down → blame the partner, not this line.
    const partnerDown = FAILED.includes(x.result) && birdOk && (await partnerBad(x))
    parts.push(`SIM-to-SIM → ${x.peer} ${p?.msisdn || ''} ${ok ? `✅${secs(x)}${x.recvOnly ? ' (partner receive-only — this line\u2019s send proven)' : ''}` : pend ? '⏳ waiting' : partnerDown ? `⚠️ inconclusive — partner ${x.peer} is down (this line's own send passed)` : FAILED.includes(x.result) ? `❌ ${x.sendError ? `the phone couldn't send it (${esc(x.sendError)})` : x.result === 'no_return' ? 'arrived, but the reply never came back' : 'text never arrived'}` : `⏸ not counted (${VOID_WHY[x.result] || String(x.result).replace(/_/g, ' ')})`}`)
  }
  if (all.length === 1 && all[0].receiver === 'bird') parts.push('SIM-to-SIM — no second line to test with')
  return parts.join(' · ')
}
const stepsIcon = async (t) => {
  const all = t.pair ? await C('bsTests').find({ pair: t.pair }).toArray() : [t]
  const birdOk = all.some(x => x.receiver === 'bird' && ['passed', 'half'].includes(x.result))
  let realFail = false
  for (const x of all.filter(x => FAILED.includes(x.result))) {
    if (x.receiver !== 'bird' && birdOk && (await partnerBad(x))) continue // partner down, not this line
    realFail = true
  }
  return realFail ? '❌' : all.some(x => x.result === 'pending') ? '⏳' : '✅'
}
async function checkAlert(e, t, result, force = false) {
  if (t?.run) return // /bulkdc run: one combined report (finishRun)
  if (!force && (t?.round || (await cfg()).checkAlerts === false)) return // round checks are reported together by finishRound
  const ok = result === 'passed'
  const who = `${e._id} ${e.msisdn || ''} (${e.role || 'service'})`, kd = CHECK_KIND[t?.kind] || t?.kind || 'check'
  if (t?.pair) return alert(`${await stepsIcon(t)} ${who} · 2-step: ${await stepsText(t)} · ${kd}`)
  if (t?.receiver === 'bird') return alert(`${ok ? '✅' : '❌'} ${who} · ${ok ? passWhy(t) : missWhy(t, result)} · ${kd}`)
  if (ok && t?.peer) { const p = await C('bsEsims').findOne({ _id: t.peer }, { projection: { msisdn: 1 } }); return alert(`✅ ${who} · SIM-to-SIM: delivered to ${t.peer} ${p?.msisdn || ''}${t.recvOnly ? ' (receive-only partner — this line\u2019s send proven)' : ' and it replied'}${t.at2 ? ` in ${Math.max(1, Math.round((new Date(t.at2) - new Date(t.at)) / 1000))}s` : ''} · ${kd}`) }
  alert(`${ok ? '✅' : '⚠️'} Check ${ok ? 'passed' : `missed (${result === 'no_return' ? 'reply never came back' : 'text never arrived'})`} · ${who} · ${kd}`)
}
// Check round: every usable line is delivery-checked at the same time (every testEveryHours, or when a customer opens BulkSMS
// and the test line is due) and the admin gets ONE combined result, so the whole pool's state is seen at a glance.
const ROUND_GAP = 10 * MIN, ROUND_WAIT = 12 * MIN
async function simInPhone(e) {
  const d = await C('bsGwDevices').findOne({ _id: GW.deviceOf(e.iccid) }, { projection: { lines: 1 } }), sub = String(e.iccid).slice(String(e.iccid).lastIndexOf('-') + 1)
  return !!d && (d.lines || []).some(l => String(l.subId) === sub && l.number === e.msisdn)
}
async function checkRound(c, why) {
  // why==='admin' → the admin asked for a check from the bot: every usable line is checked right now (suspect ones too, so a
  // line the engine paused can prove itself), ignoring the normal spacing between rounds.
  const byAdmin = why === 'admin'
  // Admin: new lines still under their first check are included too (they join the pool the moment they pass).
  const lines = await C('bsEsims').find({ ...routeQ(c), status: { $in: byAdmin ? [...USABLE, 'testing'] : USABLE }, health: byAdmin ? { $in: [...GOOD_HEALTH, 'suspect', 'unknown'] } : 'healthy', msisdn: { $ne: null } }).toArray()
  const idle = byAdmin ? [] : lines.filter(e => idleLine(e, c)) // idle passed lines: checked before their next use instead
  if (idle.length) lines.splice(0, lines.length, ...lines.filter(e => !idle.includes(e)))
  if (!lines.length) return null
  // Admin wants an answer NOW: a check already waiting on a line is dropped (not counted) and a fresh one is sent.
  if (byAdmin) await C('bsTests').updateMany({ esimId: { $in: lines.map(e => e._id) }, type: 'check', result: 'pending' }, { $set: { result: 'void_admin_restart', voided: true } })
  const id = `r_${Date.now().toString(36)}${crypto.randomBytes(2).toString('hex')}`
  // Rounds are spaced by testEveryHours (scheduled) / warmStaleMin (customer) even when a check didn't pass — misses are
  // followed up by the suspect re-check, so an outage or a lone line never makes every line re-text every 10 min.
  const gap = byAdmin ? 0 : Math.max(ROUND_GAP, why === 'scheduled' ? c.testEveryHours * HOUR : c.warmStaleMin * MIN)
  try { await C('bsConfig').updateOne({ _id: 'checkRound', $or: [{ at: { $lt: new Date(Date.now() - gap) } }, { at: null }] }, { $set: { id, at: new Date(), why, ids: lines.map(e => e._id), idle: idle.length, skipped: {}, done: false } }, { upsert: true }) } catch (e) { if (e.code === 11000) return null; throw e }
  const skipped = {}; let started = 0
  for (const e of lines) { if (P.isGw(e.account) && !(await simInPhone(e))) { skipped[e._id] = 'sim_out'; continue }
    if (e.status === 'testing' && !(await simReady(e))) { skipped[e._id] = 'registering'; continue }
    const r = await startCheck(e, e.status === 'testing' ? 'pre_use' : why === 'customer' ? 'warmup' : 'periodic', id, { anyHealth: byAdmin }); if (r === 'pending' && !(await C('bsTests').findOne({ esimId: e._id, round: id }))) skipped[e._id] = 'busy'; else if (r === 'no_peer') skipped[e._id] = 'no_peer'; else started++ }
  // A phone line with no partner line: the phone's own two-way SIM test (each SIM texts the other) checks it right now.
  const simTest = []
  for (const e of lines.filter(x => skipped[x._id] === 'no_peer' && P.isGw(x.account))) {
    const dev = GW.deviceOf(e.iccid), d = await C('bsGwDevices').findOne({ _id: dev })
    if (simTest.includes(dev) || !d || (d.lines || []).filter(l => l.number).length < 2) continue
    await C('bsGwDevices').updateOne({ _id: dev }, { $set: { selfTestReq: new Date() } }); simTest.push(dev); skipped[e._id] = 'sim_test'
  }
  await C('bsConfig').updateOne({ _id: 'checkRound', id }, { $set: { skipped } })
  await finishRound()
  return { id, started, lines: lines.length, skipped, simTest }
}
// The phone's two-way SIM test counts as a delivery check: a line whose text reached the other SIM and that got the other SIM's
// text back passed, so a suspect / new line on that phone goes back to sending (a resting or retired line stays out).
// SIM subId → the pool eSIM on that slot of a phone (id + number), for naming which eSIM is up/down in SIM-test alerts.
async function simEsimMap(deviceId) {
  const out = {}
  for (const e of await C('bsEsims').find({ account: GW.ID, iccid: { $regex: `^gw-${String(deviceId).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-` }, status: { $nin: ['replaced', 'failed', 'expired', 'released'] } }).project({ msisdn: 1, iccid: 1, status: 1 }).toArray()) {
    const sub = String(e.iccid).slice(String(e.iccid).lastIndexOf('-') + 1); out[sub] = out[Number(sub)] = { id: e._id, msisdn: e.msisdn, status: e.status }
  }
  return out
}
async function applySelfTest(d, t) {
  if (!t || t.error || !t.results?.length || birdCheck(await cfg())) return [] // Bird checks only: SIM-to-SIM results don't count
  const passed = []
  for (const r of t.results) {
    const back = t.results.find(x => x.fromSub === r.toSub && x.toSub === r.fromSub)
    if (!r.received || !back?.received || r.fromSub == null) continue
    const e = await C('bsEsims').findOne({ account: GW.ID, iccid: GW.lineId(d._id, r.fromSub), status: { $in: [...USABLE, 'testing'] }, msisdn: { $ne: null } })
    if (!e) continue
    const now = new Date()
    await C('bsTests').insertOne({ esimId: e._id, type: 'check', kind: 'sim_test', result: 'passed', at: t.at || now, at2: now, device: d._id })
    await C('bsEsims').updateOne({ _id: e._id }, { $set: { recvMiss: 0, sendMiss: 0, lastCheckOkAt: now, checkedSubmitted: e.stats?.submitted || 0, awaitCheck: null, reconnectMiss: 0 } })
    if (e.health === 'suspect') { await C('bsEsims').updateOne({ _id: e._id, health: 'suspect' }, { $set: { health: 'healthy', failRun: 0, noSvcRun: 0, undeliveredStreak: 0, undeliveredTo: [] }, $unset: { suspectAt: '', failPause: '' } }); alert(`✅ ${e._id} ${e.msisdn}: phone SIM test passed — back to sending.`) }
    else if (e.status === 'testing') { await setEsim(e._id, 'available', { health: 'healthy', lastOkAt: now }); alert(`✅ ${e._id} ${e.msisdn}${AUX.includes(e.role) ? ` (${e.role} line)` : ''} passed the phone SIM test and joined the pool.`) }
    passed.push(e._id)
  }
  if (passed.length) await reconcilePhoneTester(await cfg())
  return passed
}
async function finishRound() {
  const r = await C('bsConfig').findOne({ _id: 'checkRound' }); if (!r || r.done) return
  const tests = await C('bsTests').find({ type: 'check', round: r.id }).toArray()
  if (tests.some(t => t.result === 'pending') && Date.now() - new Date(r.at).getTime() < ROUND_WAIT) return
  if (!(await C('bsConfig').updateOne({ _id: 'checkRound', id: r.id, done: false }, { $set: { done: true, doneAt: new Date() } })).modifiedCount) return
  const lines = await C('bsEsims').find({ _id: { $in: r.ids } }).toArray(), rows = []
  let pass = 0, miss = 0
  for (const e of lines) {
    const mine = tests.filter(x => x.esimId === e._id), who = `${e._id} ${e.msisdn || ''} (${e.role || 'service'})`
    const t = mine.find(x => FAILED.includes(x.result)) || mine.find(x => x.result === 'pending') || mine.find(x => x.receiver === 'bird') || mine[0]
    let res = t?.result || r.skipped?.[e._id]; if (res === 'half') res = 'passed'
    if (res === 'passed') { pass++; rows.push(`✅ ${who} · ${t.pair ? await stepsText(t) : passWhy(t)}`) }
    else if (['no_delivery', 'no_return'].includes(res)) { miss++; rows.push(`${t?.receiver === 'bird' || t?.pair ? '❌' : '⚠️'} ${who} · ${t?.pair ? await stepsText(t) : `${t?.receiver === 'bird' ? '' : 'missed — '}${missWhy(t, res)}`}${e.health === 'suspect' ? ' · paused from sending, re-checking now' : ''}`) }
    else if (res === 'pending') rows.push(`⏳ ${who} · no answer yet after 12 min`)
    else if (res === 'busy') rows.push(`⏳ ${who} · already mid-check — result comes separately`)
    else if (res === 'no_peer') rows.push(`❔ ${who} · no other line to check against`)
    else if (res === 'sim_test') rows.push(`🧪 ${who} · no partner line — the phone's two-way SIM test runs instead, result follows in ~2–4 min`)
    else if (res === 'sim_out') rows.push(`📴 ${who} · SIM is not in the phone right now — not checked (retired in a few min if it stays out)`)
    else if (res === 'registering') rows.push(`📶 ${who} · new SIM still registering on the network — it is checked automatically the moment it's ready`)
    else if (res === 'void_peer_unproven') rows.push(`⏸ ${who} · not counted — its partner is a new SIM still proving itself`)
    else rows.push(`⏸ ${who} · not counted (${String(res || 'not started').replace(/_/g, ' ')})`)
  }
  const ready = await C('bsEsims').countDocuments({ _id: { $in: r.ids }, status: { $in: USABLE }, health: 'healthy' })
  const head = `🩺 Line check round${tests.some(t => t.pair) ? ' · 2-step (Bird + SIM-to-SIM)' : tests.some(t => t.receiver === 'bird') ? ` via Bird ${tests.find(t => t.receiver === 'bird').to}` : ''} · ${r.why === 'admin' ? 'asked by admin' : r.why === 'customer' ? 'customer opened BulkSMS' : `every ${(await cfg()).testEveryHours}h`} · ${pass}/${lines.length} passed`
  alert(`${head}\n\n${rows.join('\n')}${r.idle ? `\n💤 ${r.idle} idle line(s) not re-tested — each is checked right before its next campaign use.` : ''}\n\n${miss ? '⚠️' : '✅'} ${ready}/${lines.length} line${lines.length > 1 ? 's' : ''} ready to send now.`)
}
async function checkDigest(c) {
  const everyMs = Math.max(1, c.checkDigestHours || 24) * HOUR
  const prev = (await C('bsConfig').findOne({ _id: 'checkDigest' }))?.at
  if (prev && Date.now() - new Date(prev).getTime() < everyMs) return
  const since = prev ? new Date(prev) : new Date(Date.now() - everyMs)
  const lines = await C('bsEsims').find({ ...routeQ(c), status: { $in: [...USABLE, 'testing', 'suspended'] }, iccid: { $ne: null }, replacedBy: null }).toArray()
  await C('bsConfig').updateOne({ _id: 'checkDigest' }, { $set: { at: new Date() } }, { upsert: true })
  if (!lines.length) return alert(`🩺 Line check digest · last ${c.checkDigestHours || 24}h · no active lines to check.`)
  const rolePrio = { tester: 0, monitor: 1, service: 2 }
  lines.sort((a, b) => (rolePrio[a.role] ?? 2) - (rolePrio[b.role] ?? 2))
  const rows = [], PASS = 'passed', MISS = ['no_delivery', 'no_return', 'monitor_fault']
  let totPass = 0, totMiss = 0
  for (const e of lines) {
    const tests = await C('bsTests').find({ esimId: e._id, type: 'check', at: { $gt: since }, voided: { $ne: true } }).project({ result: 1 }).toArray()
    const pass = tests.filter(t => t.result === PASS).length, miss = tests.filter(t => MISS.includes(t.result)).length
    totPass += pass; totMiss += miss
    const lastPass = await C('bsTests').findOne({ esimId: e._id, type: 'check', result: PASS }, { sort: { at: -1 }, projection: { at: 1 } })
    const ok = [...USABLE].includes(e.status) && e.health === 'healthy'
    rows.push(`${miss ? '⚠️' : ok ? '✅' : '🟠'} ${e._id} ${e.msisdn || ''} (${e.role || 'service'}) · ${String(e.health || 'unknown').replace(/_/g, ' ')} · ${pass}/${pass + miss} delivery checks passed · last pass ${ago(lastPass?.at)}`)
  }
  const head = `🩺 Line check digest · last ${c.checkDigestHours || 24}h · ${P.route() === 'phones' ? 'phone gateway' : 'eSIM'} · ${lines.length} line${lines.length > 1 ? 's' : ''}`
  const foot = totMiss ? `\n\n⚠️ ${totMiss} missed check${totMiss > 1 ? 's' : ''} in the window — see the alerts above. ${totPass} passed.` : `\n\n✅ All ${totPass} delivery check${totPass === 1 ? '' : 's'} passed. Lines are proven before use, during sending and while idle.`
  // Telegram caps a message at 4096 chars: long fleets go out in parts so none is rejected.
  const parts = [[]]; let len = 0
  for (const r of rows) { if (len + r.length > 3300 && parts[parts.length - 1].length) { parts.push([]); len = 0 } parts[parts.length - 1].push(r); len += r.length + 1 }
  parts.forEach((p, i) => alert(`${head}${parts.length > 1 ? ` · part ${i + 1}/${parts.length}` : ''}\n\n${p.join('\n')}${i === parts.length - 1 ? foot : ''}`))
}


// ---------- capacity + bookings ----------
// Lines that can carry `date` with each one's cap that day: usable healthy lines, plus (from tomorrow) lines already bought/testing.
async function fleet(date, c, pendingToo = daysAhead(date) >= 1) {
  const rows = await C('bsEsims').find({ ...SENDERS(c), ...routeQ(c), $or: [{ status: { $in: USABLE }, health: { $in: GOOD_HEALTH } }, ...(pendingToo ? [{ status: { $in: ['purchasing', 'provisioning', 'testing'] } }] : [])] }, { projection: { _id: 1, activationDate: 1, createdAt: 1 } }).toArray()
  // Resting lines that come back before this date ends count as future capacity — prevents buying duplicates
  const dateEnd = new Date(Date.parse(`${date}T00:00:00Z`) + DAY)
  const resting = !c.reuseResting ? [] : await C('bsEsims').find({ ...SENDERS(c), ...routeQ(c), status: 'resting', health: { $in: GOOD_HEALTH }, msisdn: { $ne: null }, iccid: { $ne: null }, restUntil: { $ne: null, $lte: dateEnd }, _id: { $nin: rows.map(r => r._id) } }, { projection: { _id: 1, activationDate: 1, createdAt: 1 } }).toArray()
  return [...rows, ...resting].map(e => ({ id: e._id, cap: lineCap(c, lineAge(e.activationDate || e.createdAt, date)) }))
}
// Capacity for `date`: per hour (Spenza limit vs lines × per-line rate) and per day (sum of line caps). Dates at least
// `leadDays` ahead also count lines the engine can still buy, so a big booking triggers the purchase instead of a refusal.
async function capacity(date, c) {
  // Per-order eSIMs are bought for each paid order, so only Spenza's send rate limits a day.
  if (c.perOrderSims && c.autoProvision && !c.manualApproval) return { lines: maxLines(c), projected: 0, perHour: Math.floor(ratePerMin(c) * 60 * c.slotUtilization), perDay: dayCeiling(date, c) }
  const lines = await fleet(date, c), ahead = daysAhead(date), extra = ahead >= c.leadDays ? await buyable(c) : 0
  const n = lines.length + extra, dayCap = lines.reduce((a, l) => a + l.cap, 0) + extra * lineCap(c, ahead + 1)
  return { lines: n, projected: extra, perHour: Math.floor(Math.min(ratePerMin(c), n * c.esimPerMin) * 60 * c.slotUtilization), perDay: Math.floor(dayCap * c.slotUtilization) }
}
// Lines still missing to carry everything booked for `date` (plus `extra` unmet demand); lines on their way count, unbought ones don't.
async function linesShort(date, c, { floor = 0, pendingToo = true, paidOnly = false } = {}) {
  const res = await reservedBySlot([date], { paidOnly }), dayRes = Math.max(Object.values(res).reduce((a, v) => a + v, 0), floor), hourMax = Math.max(0, ...Object.values(res))
  const lines = await fleet(date, c, pendingToo), dayCap = lines.reduce((a, l) => a + l.cap, 0) * c.slotUtilization, hourCap = Math.min(ratePerMin(c), lines.length * c.esimPerMin) * 60 * c.slotUtilization
  const per = lineCap(c, daysAhead(date) + 1) * c.slotUtilization, perHour = c.esimPerMin * 60 * c.slotUtilization
  return Math.max(0, Math.ceil((dayRes - dayCap) / per), Math.ceil((Math.min(hourMax, ratePerMin(c) * 60 * c.slotUtilization) - hourCap) / perHour))
}
// Demand model (no fixed benchmark): a day's target = what is booked + room for one more full booking (reserveBooking, once any
// customer has booked or been refused), never below
// the busiest day (booked + refused) of the last `demandDays`. Grows with customers, falls back when they leave; capped by the day ceiling.
async function demandModel(c) {
  const since = new Date(Date.now() - c.demandDays * DAY).toISOString().slice(0, 10), byDay = {}
  for (const r of await C('bsBookings').aggregate([{ $match: { date: { $gte: since }, status: { $in: ['confirmed', 'scheduled', 'provisioning', 'processing', 'completed'] } } }, { $group: { _id: '$date', v: { $sum: '$volume' } } }]).toArray()) byDay[r._id] = (byDay[r._id] || 0) + r.v
  for (const r of await C('bsDemand').aggregate([{ $match: { date: { $gte: since } } }, { $group: { _id: '$date', v: { $sum: '$volume' } } }]).toArray()) byDay[r._id] = (byDay[r._id] || 0) + r.v
  const t = today(), peak = Math.max(0, ...Object.entries(byDay).filter(([d]) => d <= t).map(([, v]) => v))
  const hasDemand = Object.values(byDay).some(v => v > 0)
  const raw = (date) => Math.max((byDay[date] || 0) + (c.reserveBooking && hasDemand ? c.maxVolume : 0), peak), target = (date) => Math.min(dayCeiling(date, c), raw(date))
  return { peak, byDay, target, raw, hasDemand }
}
// First day after `fromDate` (within 14 days) where `parts` SMS fit from some open hour.
async function nextFreeDay(parts, fromDate = today()) {
  for (let i = 1; i <= 14; i++) {
    const date = new Date(Date.parse(`${fromDate}T00:00:00Z`) + i * DAY).toISOString().slice(0, 10), { slots, dayFree, capacity: cap } = await availability(date)
    if (!cap) continue
    const h = slots.find(x => x.free > 0 && allocate(slots, x.hour, parts, dayFree)); if (h) return { date, hour: h.hour, dayFree }
  }
  return null
}
// A refused booking is demand too: remembered per customer and day so the autoscaler buys lines for the coming days.
const unmet = (cid, date, volume) => { const a = daysAhead(date); return a >= 0 && a <= 7 ? C('bsDemand').updateOne({ _id: `${cid}:${date}` }, { $max: { volume }, $set: { at: new Date(), date } }, { upsert: true }).catch(() => {}) : null }
async function unmetDemand() { const [g] = await C('bsDemand').aggregate([{ $match: { at: { $gt: new Date(Date.now() - DAY) } } }, { $group: { _id: null, v: { $sum: '$volume' } } }]).toArray(); return g?.v || 0 }
const slotKey = (date, h) => `${date}T${String(h).padStart(2, '0')}`
// paidOnly: unpaid holds (pending / awaiting_payment) still reserve slot capacity, but never make us buy lines.
async function reservedBySlot(dates, { paidOnly = false } = {}) {
  const now = new Date(), out = {}
  for (const b of await C('bsBookings').find({ date: { $in: dates }, status: { $in: LIVE_BOOKING } }).toArray()) {
    if (['pending', 'awaiting_payment'].includes(b.status) && (paidOnly || b.holdUntil < now)) continue
    for (const [k, v] of Object.entries(b.allocation || {})) out[k] = (out[k] || 0) + v
  }
  return out
}
// 24 hourly slots (UTC) with what is left; hours already over (or ending within 5 min) are closed, the current hour offers what is
// left of it pro rata ("send now"). `dayFree` caps the whole day (per-line daily limits).
async function availability(date) {
  const c = await cfg(), cap = await capacity(date, c), next = new Date(new Date(`${date}T00:00:00Z`).getTime() + DAY).toISOString().slice(0, 10)
  const prev = new Date(new Date(`${date}T00:00:00Z`).getTime() - DAY).toISOString().slice(0, 10)
  const res = await reservedBySlot([prev, date, next]), maint = (await C('bsConfig').findOne({ _id: 'maintenance' }))?.slots || []
  const dayFree = Math.max(0, cap.perDay - Object.entries(res).filter(([k]) => k.startsWith(date)).reduce((a, [, v]) => a + v, 0))
  return { capacity: cap.perHour, perDay: cap.perDay, dayFree, lines: cap.lines, projected: cap.projected, slots: Array.from({ length: 24 }, (_, h) => { const k = slotKey(date, h), start = new Date(`${k}:00:00Z`).getTime(), end = start + HOUR, past = end < Date.now() + 5 * MIN, frac = start <= Date.now() ? (end - Date.now()) / HOUR : 1, quiet = !hourOpen(date, h, c.quietStart, c.quietEnd); return { hour: h, key: k, quiet, now: start <= Date.now() && !past, free: past || quiet || maint.includes(k) || c.emergencyStop ? 0 : Math.min(dayFree, Math.max(0, Math.floor(cap.perHour * frac) - (res[k] || 0))) } }) }
}
// Discount for giving the pool lead time: bookings that start scheduleMinHours+ ahead cost scheduleDiscountPct less.
const discountFor = (c, startAt) => (c.scheduleDiscountPct > 0 && startAt.getTime() - Date.now() >= c.scheduleMinHours * HOUR ? c.scheduleDiscountPct : 0)
const priced = (c, parts, unit, startAt) => { const pct = discountFor(c, startAt), u = Math.round(unit * (1 - pct / 100) * 10000) / 10000; return { pct, unit: u, price: Math.round(parts * u * 100) / 100, list: Math.round(parts * unit * 100) / 100 } }
// "Send now or schedule?" for a campaign: can it start this hour (and what would it cost), else the earliest hour today, and the
// scheduled price (−scheduleDiscountPct from tomorrow at this hour onwards).
// "Now" = the current hour, or the next one when fewer than 5 minutes of it are left (null in the last minutes of the UTC day).
// Scheduling is shown and picked in New York time (ET); slots and bookings stay in UTC underneath.
const ET = 'America/New_York', pad2 = (n) => String(n).padStart(2, '0')
const etParts = (t) => { const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: ET, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(t)).map(x => [x.type, x.value])); return { date: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour), minute: Number(p.minute) } }
const etToUtc = (date, hour) => { for (const off of [5, 4]) { const t = new Date(new Date(`${date}T${pad2(hour)}:00:00Z`).getTime() + off * HOUR), p = etParts(t); if (p.date === date && p.hour === Number(hour)) return t } return null }
const fmtEt = (t) => { const p = etParts(t); return `${p.date} ${pad2(p.hour)}:${pad2(p.minute)} ET` }
const etToday = () => etParts(Date.now()).date
// The 24 hours of a New York day, each mapped onto its UTC slot.
async function etAvailability(etDate) {
  const hrs = Array.from({ length: 24 }, (_, h) => ({ h, t: etToUtc(etDate, h) })).filter(x => x.t), dates = [...new Set(hrs.map(x => x.t.toISOString().slice(0, 10)))], av = {}
  for (const d of dates) av[d] = await availability(d)
  const a0 = av[dates[0]]
  return { capacity: a0.capacity, perDay: a0.perDay, lines: a0.lines, projected: a0.projected, dayFree: dates.reduce((n, d) => n + av[d].dayFree, 0), slots: hrs.map(({ h, t }) => { const d = t.toISOString().slice(0, 10); return { ...av[d].slots[t.getUTCHours()], hour: h, utcDate: d, utcHour: t.getUTCHours() } }) }
}
const nowSlot = () => { const d = new Date(), h = d.getUTCHours(), left = 60 - d.getUTCMinutes(); if (left > 5) return { date: today(), hour: h }; return h === 23 ? null : { date: today(), hour: h + 1 } }
// What can go out right now: send = a working service line (single texts, "send now"), test = tester or service line.
// Working = usable, healthy, has a number, on an account with credit, and sending not paused.
// Service lines keep sending even when an account is below the provisioning floor (low) — Spenza
// will reject at the API level if the balance is truly zero.  Only provisioning is blocked.
const lineQ = (c) => ({ status: { $in: USABLE }, health: { $in: GOOD_HEALTH }, msisdn: { $ne: null }, account: { $in: [...c.accounts.map(a => a.id), ...(c.accounts[0] ? [null] : [])] } })
async function ready() {
  const c = await cfg(), st = await state()
  // provider_credit only blocks provisioning, not sending from existing lines
  const sendReasons = (st.reasons || []).filter(r => r !== 'provider_credit')
  const paused = !!sendReasons.length || !!c.emergencyStop
  // Phones: only lines on an online phone that aren't waiting for their reconnect check count (one indexed count, no full read).
  const phoneQ = c.route === 'phones' ? { awaitCheck: { $ne: true }, ...(await onlineLineQ()) } : {}
  const has = async (f) => !paused && !!(await C('bsEsims').countDocuments({ ...lineQ(c), ...f, ...phoneQ }, { limit: 1 }))
  // While the tester line is being bought, replaced or re-checked, tests stay off (they would not use the tester line).
  // On a phone gateway the tester sends campaigns too, so "send" = any line that can carry campaign texts right now
  // (freshSenders: non-monitor, healthy, phone online, under budget, room left) — matching what the engine actually sends with.
  const send = c.route === 'phones' ? (!paused && (await freshSenders(c)).length > 0) : await has(SERVICE)
  const tester = await has({ role: 'tester' }), testerBusy = !tester && !!(await C('bsEsims').countDocuments({ role: 'tester', status: { $in: TESTER_BUSY } }, { limit: 1 }))
  // Per-order eSIMs are bought for each order, so campaigns can always be sent; tests and single texts need a test line.
  if (c.perOrderSims) return { paused, send: !paused, one: tester, test: tester }
  // Phones: nothing is down for sale — when no line is delivering right now (phone offline/rebooting, SIM re-checking) but
  // phones are set up, it's a brief outage. Tell customers it's coming back (it resumes by itself when a line returns).
  const comingBack = c.route === 'phones' && !paused && !send && !tester && (await GW.approvedCount().catch(() => 0)) > 0
  return { paused, send, one: send || tester, test: tester || (send && !testerBusy), comingBack }
}
// A customer reply must go out on the line that carried the campaign text; if that line is gone the route has changed.
const DEAD = ['replaced', 'retired', 'failed', 'cancelled']
// Every reply to a forwarded response costs a flat REPLY_PRICE from the wallet (bot and web), refunded if it fails.
const REPLY_PRICE = 1
const replyBill = () => ({ paid: true, price: REPLY_PRICE, minBalance: REPLY_PRICE })
async function replyRoute(cid, sessionId) {
  const ss = await C('bsSessions').findOne({ _id: sessionId, cid }); if (!ss) return E('reply_route_changed')
  const e = await C('bsEsims').findOne({ _id: ss.esimId }, { projection: { status: 1, replacedBy: 1 } })
  if (!e || DEAD.includes(e.status) || e.replacedBy || ss.status !== 'active') return E('reply_route_changed')
  // Any conversation the customer can see can be answered ($1 a reply), whatever the recipient texted (STOP, HELP, …).
  const last = await C('bsMessages').findOne({ cid, to: ss.to, esimId: ss.esimId, direction: 'out', system: { $ne: true } }, { sort: { createdAt: -1 }, projection: { campaignId: 1 } })
  if (!last) return E('reply_campaign_only')
  return (await lineReady(ss.esimId)) ? { ok: true, session: ss } : E('off_reply')
}
async function lineReady(esimId) {
  const c = await cfg(), st = await state()
  const sendReasons = (st.reasons || []).filter(r => r !== 'provider_credit')
  return !sendReasons.length && !c.emergencyStop && !!(await C('bsEsims').countDocuments({ _id: esimId, ...lineQ(c) }, { limit: 1 }))
}
async function whenOptions(cid, campaignId) {
  const c = await cfg(), cp = await C('bsCampaigns').findOne({ _id: campaignId, cid }); if (!cp) return E('err_campaign')
  const win = await sendWindow()
  const unit = cp.withLinks ? c.priceLink : c.pricePlain, t = today(), h = nowSlot()?.hour ?? 24, { slots, dayFree, capacity: cap } = await availability(t), live = (await ready()).send
  // Phone gateway set up (a phone is approved, even if offline right now): campaigns are ALWAYS accepted. "Send now" queues and
  // the engine sends as soon as a line is ready (phone reconnects / tester auto-heals / a SIM is swapped in) — never refused.
  const serving = c.route === 'phones' && !c.emergencyStop && (await GW.approvedCount().catch(() => 0)) > 0
  const fits = (from) => !!allocate(slots, from, cp.parts, dayFree), nowOk = (live || serving) && win.open
  // "Send now" is offered whenever a line is live (or the phone gateway is set up). A batch bigger than today's capacity blasts
  // immediately and the engine auto-orders more lines while sending (up to maxVolume). "Earliest today" hints the cheaper rate.
  const later = (live || serving) && cap > 0 && !nowOk ? slots.find(s => s.hour > h && s.free > 0 && fits(s.hour)) : null
  const fee = cp.replies ? c.replyFee : 0, r2 = (x) => Math.round((x + fee) * 100) / 100, full = priced(c, cp.parts, unit, new Date()), disc = priced(c, cp.parts, unit, new Date(Date.now() + c.scheduleMinHours * HOUR + MIN))
  return { parts: cp.parts, replyFee: fee, now: nowOk ? { hour: etParts(Date.now()).hour, price: r2(full.price) } : null, later: later ? { hour: etParts(new Date(`${later.key}:00:00Z`)).hour, price: r2(full.price) } : null, lines: cap > 0 || serving, off: cap > 0 && !live && !serving, queueing: serving && !live, quiet: !win.open && (live || serving || cap > 0), window: win, schedule: { pct: disc.pct, price: r2(disc.price), list: r2(disc.list), minHours: c.scheduleMinHours } }
}
// Today's BulkSMS campaign window in UTC (8am–9pm in every mainland US zone) and whether it is open now.
async function sendWindow() {
  const c = await cfg(), d = today(), open = Array.from({ length: 24 }, (_, h) => hourOpen(d, h, c.quietStart, c.quietEnd))
  return { open: open[new Date().getUTCHours()], from: open.findIndex((o, h) => o && !open[(h + 23) % 24]), to: open.findIndex((o, h) => !o && open[(h + 23) % 24]) }
}
function allocate(slots, from, volume, dayFree = Infinity) {
  if (volume > dayFree) return null
  const alloc = {}; let left = volume
  for (const s of slots.filter(x => x.hour >= from)) { if (!left) break; if (!s.free) { if (Object.keys(alloc).length) break; continue } const n = Math.min(s.free, left); alloc[s.key] = n; left -= n }
  return left ? null : alloc
}
async function lock(key, ms = 8000) {
  for (let i = 0; i < 20; i++) { try { await C('bsLocks').findOneAndUpdate({ _id: key, until: { $lt: new Date() } }, { $set: { until: new Date(Date.now() + ms) } }, { upsert: true }); return true } catch (e) { if (e.code !== 11000) throw e; await new Promise(r => setTimeout(r, 250)) } }
  return false
}
const unlock = (key) => C('bsLocks').deleteOne({ _id: key })
// Holds capacity for `holdMinutes` while the customer pays. type: 'paid' | 'free'.
// Volume = SMS parts. Price = parts × (link/phone or plain rate). The day's allowance must have room for the whole booking.
async function createBooking(cid, { date, hour, volume, type = 'paid', campaignId, now = false, et = false }) {
  if (await campaignsClosed()) return E('campaigns_closed')
  // Phone gateway set up: campaigns are always accepted — a "send now" with no live line queues and sends when a line is ready.
  const serving = (await cfg()).route === 'phones' && !(await cfg()).emergencyStop && (await GW.approvedCount().catch(() => 0)) > 0
  if (now) { if (!(await ready()).send && !serving) return E('off_now'); if (!(await sendWindow()).open) return E('err_slot'); date = today(); hour = new Date().getUTCHours() }
  else if (et) { const u = /^\d{4}-\d{2}-\d{2}$/.test(String(date)) && Number.isInteger(Number(hour)) ? etToUtc(String(date), Number(hour)) : null; if (!u || u.getTime() + HOUR < Date.now() + 5 * MIN) return E('err_slot'); date = u.toISOString().slice(0, 10); hour = u.getUTCHours() }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date)) || isNaN(Date.parse(date)) || !(Number.isInteger(Number(hour)) && hour !== null && hour !== '' && Number(hour) >= 0 && Number(hour) < 24)) return E('err_slot')
  const c = await cfg(), cu = await C('bsCustomers').findOne({ _id: cid }), cp = campaignId ? await C('bsCampaigns').findOne({ _id: campaignId, cid }) : null
  const v = Math.round(Number(cp ? cp.parts : volume)), listUnit = cp?.withLinks ? c.priceLink : c.pricePlain, limit = cu?.dailyLimit ?? c.defaultDailyLimit
  if (cu?.status !== 'active') return E('err_suspended')
  if (cp) { const k = checkContent(cp.content, cp.withLinks, cp.optOut); if (k.error) return k; if (cp.testedHash && contentHash(cp) !== cp.testedHash) return E('err_content_changed'); if ((cp.blockedVersions || []).length >= cp.content.length) return E('err_link_flagged_all') } // the stored text must still match the paid type and the tested text
  const fee = cp?.replies && type !== 'free' ? c.replyFee : 0
  const minV = cp?.validated ? c.validatedMinVolume ?? 100 : c.minVolume
  if (!(v >= minV && v <= c.maxVolume)) return E('err_volume', minV, c.maxVolume)
  if (v > limit) return E('err_allowance_over', limit)
  if (type === 'free' && (!c.freeBookings || v > c.freeVolume)) return E('err_free')
  if (!(await capacity(date, c)).perHour && !serving) { await unmet(cid, date, v); return E('err_no_lines') }
  if (await creditShort(c, v)) return E('err_no_lines')
  const startAt = new Date(`${slotKey(date, hour)}:00:00Z`), used = (await C('bsDaily').findOne({ _id: `${cid}:${dayKey(startAt, c)}` }))?.used || 0
  if (used + v > limit) return E('err_allowance_day', Math.max(0, limit - used), dayKey(startAt, c))
  if (!(await lock(`book:${date}`))) return E('err_busy')
  try {
    // "Send now" starts immediately (empty allocation = every text due now) and the engine auto-orders lines while it sends.
    // Scheduled bookings must fit open capacity from the chosen hour, running on into the next UTC day if needed.
    const { slots, dayFree } = now ? { slots: [], dayFree: 0 } : await spanSlots(date)
    const alloc = now ? {} : allocate(slots, Number(hour), v, dayFree)
    if (!now && !alloc) { if (v > dayFree) await unmet(cid, date, v); return E('err_slot') }
    const pr = priced(c, v, listUnit, startAt), vf = type === 'paid' && cp?.validate && !cp.validatedAt ? cp.valFee || 0 : 0
    const b = { _id: id('bk'), cid, campaignId: campaignId || null, type, mode: now ? 'now' : 'scheduled', date, hour: Number(hour), startAt, estimatedCompletion: Object.keys(alloc).length ? new Date(`${Object.keys(alloc).pop()}:59:59Z`) : new Date(startAt.getTime() + (now ? etaWindow(v).hi : 6 * 60) * MIN), volume: v, unitPrice: pr.unit, listUnit, discountPct: pr.pct, listPrice: Math.round((pr.list + fee + vf) * 100) / 100, replyFee: fee, valFee: vf, allocation: alloc, price: type === 'free' ? 0 : Math.round((pr.price + fee + vf) * 100) / 100, status: 'awaiting_payment', paymentStatus: type === 'free' ? 'free' : 'unpaid', holdUntil: new Date(Date.now() + c.holdMinutes * MIN), history: [{ status: 'awaiting_payment', at: new Date() }], createdAt: new Date() }
    await C('bsBookings').insertOne(b); await C('bsDemand').deleteOne({ _id: `${cid}:${date}` }).catch(() => {}); return { booking: b }
  } finally { await unlock(`book:${date}`) }
}
async function spanSlots(date) {
  const next = new Date(new Date(`${date}T00:00:00Z`).getTime() + DAY).toISOString().slice(0, 10), a = await availability(date), b = await availability(next)
  return { slots: [...a.slots, ...b.slots.map(s => ({ ...s, hour: s.hour + 24 }))], dayFree: a.dayFree + b.dayFree }
}
// BulkSMS recipient check has its own rate (lead validation is priced separately)
const VAL_RATE = () => Number(process.env.BULK_ESIM_VALIDATE_RATE)
// After the one checkout: keep only numbers that passed validation, re-price the booking and say how much goes back
// to the wallet. `valid` = E.164 numbers. Returns { refund, removed, saved, n } or an error (too few → full refund).
async function applyValidation(bid, valid, paid) {
  const b = await C('bsBookings').findOne({ _id: bid }), cp = b?.campaignId && await C('bsCampaigns').findOne({ _id: b.campaignId })
  if (!cp?.validate) return E('err_not_found')
  const c = await cfg(), ok = new Set(valid), all = [...cp.contacts, ...(cp.skipped || [])], keep = all.filter(p => ok.has(p))
  const min = c.validatedMinVolume ?? 100
  if (keep.length < min) { await C('bsCampaigns').updateOne({ _id: cp._id }, { $set: { validatedAt: new Date(), valRemoved: all.length - keep.length } }); return { ...E('ho_few', min, keep.length), refund: paid, n: keep.length } }
  const k = checkContent(cp.content, cp.withLinks, cp.optOut); let total = 0
  keep.forEach((_, i) => { total += k.segs[i % k.parts.length] })
  const pr = priced(c, total, b.listUnit, b.startAt), price = Math.round((pr.price + (b.replyFee || 0) + (b.valFee || 0)) * 100) / 100
  const alloc = b.mode === 'now' ? {} : await (async () => { const { slots, dayFree } = await spanSlots(b.date); return allocate(slots, b.hour, total, dayFree) || b.allocation })()
  const removed = all.length - keep.length, refund = Math.max(0, Math.round((paid - price) * 100) / 100), saved = Math.round((refund - (b.valFee || 0)) * 100) / 100
  const sk = new Set(cp.skipped || [])
  await C('bsCampaigns').updateOne({ _id: cp._id }, { $set: { contacts: keep.filter(p => !sk.has(p)), skipped: keep.filter(p => sk.has(p)), parts: total, volume: keep.length, validated: true, validatedAt: new Date(), valRemoved: removed, valSaved: saved, valFee: b.valFee || 0, 'stats.skipped': keep.filter(p => sk.has(p)).length } })
  await C('bsBookings').updateOne({ _id: bid }, { $set: { volume: total, price, unitPrice: pr.unit, listPrice: Math.round((pr.list + (b.replyFee || 0) + (b.valFee || 0)) * 100) / 100, allocation: alloc, valRefund: refund } })
  await saveList(cp.cid, keep, 'checkout', cp.name)
  audit('validation_applied', { bookingId: bid, campaignId: cp._id, before: all.length, after: keep.length, refund })
  return { refund, removed, saved, n: keep.length, price }
}
// Customers' validated lists: the last 5, kept 30 days, reusable without uploading or validating again.
async function saveList(cid, numbers, source, name = null) {
  if (!numbers?.length) return
  await C('bsLists').insertOne({ _id: id('vl'), cid, name: name ? String(name).slice(0, 40) : null, numbers: [...new Set(numbers)], n: new Set(numbers).size, source, at: new Date(), expireAt: new Date(Date.now() + 30 * DAY) })
  const old = await C('bsLists').find({ cid }).sort({ at: -1 }).skip(5).project({ _id: 1 }).toArray()
  if (old.length) await C('bsLists').deleteMany({ _id: { $in: old.map(x => x._id) } })
}
const renameList = (cid, lid, name) => C('bsLists').updateOne({ _id: lid, cid }, { $set: { name: String(name).trim().slice(0, 40) } })
const savedLists = (cid) => C('bsLists').find({ cid, expireAt: { $gt: new Date() } }).sort({ at: -1 }).limit(5).toArray()
let orders = null
const setBooking = (bid, status, extra = {}) => C('bsBookings').updateOne({ _id: bid }, { $set: { status, ...extra, updatedAt: new Date() }, $push: { history: { status, at: new Date() } } })
// Payment confirmed by the bot (wallet / crypto / bank already collected). Expired holds are re-checked for capacity.
async function confirmBooking(bid, { method, amount, ref } = {}) {
  if (await campaignsClosed()) return E('campaigns_closed')
  const b = await C('bsBookings').findOne({ _id: bid }); if (!b) return E('err_not_found')
  if (!['pending', 'awaiting_payment'].includes(b.status)) return { ...E('err_not_waiting'), refund: b.price }
  if (b.holdUntil < new Date() && b.mode !== 'now') { const { slots, dayFree } = await spanSlots(b.date); if (!allocate(slots, b.hour, b.volume, dayFree)) { await setBooking(bid, 'failed', { note: 'Hold expired and the slot filled up' }); return { ...E('err_hold_full'), refund: b.price } } }
  const c0 = await cfg(), quotaDay = await reserve(b.cid, b.volume, c0, dayKey(b.startAt, c0))
  if (!quotaDay) { await setBooking(bid, 'failed', { note: 'daily allowance full' }); return { ...E('err_allowance_day', 0, dayKey(b.startAt, c0)), refund: b.price } }
  await C('bsBookings').updateOne({ _id: bid }, { $set: { quotaDay } }); b.quotaDay = quotaDay
  await C('bsPayments').insertOne({ cid: b.cid, bookingId: bid, amount: amount ?? b.price, currency: 'USD', method: method || 'wallet', reference: ref || null, status: 'paid', at: new Date() })
  const c = await cfg()
  await setBooking(bid, 'scheduled', { paymentStatus: b.type === 'free' ? 'free' : 'paid', holdUntil: new Date(Date.now() + c.holdMinutes * MIN) })
  // Per-order eSIMs are registered to the customer's email: nothing is bought or sent until it is verified (refund after emailRefundHours).
  if (c.perOrderSims && !(await orders.verifiedEmail(b.cid))) {
    await setBooking(bid, 'awaiting_email', { awaitingEmailAt: new Date(), pay: { method: method || 'wallet', amount: amount ?? b.price, ref: ref || null } })
    await notify(b.cid, 'email_needed', 'n_email_needed', [b.volume, c.emailRefundHours], { bookingId: bid })
    alert(`📧 <b>Booking paid — waiting for email check</b>\n👤 ${await userTag(b.cid)} (${b.cid})\n📊 ${b.volume} SMS · $${amount ?? b.price} via ${method || 'wallet'}\nSending starts once the customer confirms their email (refund after ${c.emailRefundHours} h).`)
    audit('booking_confirm', { bookingId: bid, method, awaitingEmail: true }); return { ok: true, needEmail: true }
  }
  return launchBooking(bid, { method, amount, ref })
}
// Customer confirmed their email: every booking that waited for it starts now.
async function resumeEmail(cid) {
  let n = 0
  for (const b of await C('bsBookings').find({ cid, status: 'awaiting_email' }).toArray()) {
    if (!(await C('bsBookings').updateOne({ _id: b._id, status: 'awaiting_email' }, { $set: { status: 'scheduled' } })).modifiedCount) continue
    await launchBooking(b._id, b.pay || {}); n++
  }
  return n
}
async function launchBooking(bid, { method, amount, ref } = {}) {
  const b = await C('bsBookings').findOne({ _id: bid }), c = await cfg()
  if (b.type === 'paid') await ensureRoles(c)
  if (c.perOrderSims) {
    const need = orders.needOf(b, c)
    // Proactive low-balance alert: tell admin before attempting to buy
    const cost = await planCost(firstAccount(c)), st = await state()
    const needUsd = Math.round(need * cost * 100) / 100, bal = st.forecast?.credit ?? st.credit ?? null
    if (bal != null && bal < needUsd && await once(`ordercredit:${bid}`)) alert(`💳 New order ${bid} needs ${need} eSIM(s) (≈ $${needUsd}) but Spenza balance is only $${bal}. Top up ≈ $${Math.ceil(needUsd - bal)} at web.spenza.com — lines are ordered automatically after the top-up.`)
    await C('bsBookings').updateOne({ _id: bid }, { $set: { orderSims: need } })
    // Lines are bought close to the start (allocAheadHours) so no paid plan days are wasted on a later booking.
    if (orders.dueForLines(b, c)) {
      const a = await orders.allocate(b, c)
      if (!(await C('bsEsims').countDocuments({ orderBooking: bid, status: { $in: USABLE } }, { limit: 1 }))) await setBooking(bid, 'provisioning')
      alert(`📦 Order ${bid} (${b.volume} SMS): ${need} eSIM(s) — ${a.reused || 0} reused, ${a.bought || 0} bought${a.waiting ? `, ${a.waiting} waiting on resting lines (back before the send starts)` : ''}${a.missing ? `, ${a.missing} still missing (${esc(a.error || 'busy')} — retried every 10 min and right after a Spenza top-up)` : ''}.`)
    } else alert(`📦 Order ${bid} (${b.volume} SMS): ${need} eSIM(s) will be prepared ${c.allocAheadHours} h before it starts (${fmtEt(b.startAt)}).`)
  } else {
  const r = await provisionFor(`booking ${bid}`, async () => Math.max(await linesShort(b.date, c), c.minEsims - await liveCount()), c.autoProvision && !c.manualApproval && b.type === 'paid')
  if (r.need) {
    await setBooking(bid, 'provisioning')
    alert(`📦 Booking ${bid} (${b.volume} SMS on ${b.date}) needs ${r.need} more line(s)${r.ok ? ` — buying ${r.ok}` : ''}${r.ok < r.need ? `. ${r.need - r.ok} still missing: ${r.error || 'approve with /bulkprovision'}` : ''}.`)
  }
  }
  if (b.campaignId) { await queueCampaign(b.campaignId, b); await refundTestCharges(b.campaignId, b.type === 'paid') }
  await notify(b.cid, 'booking', 'n_booking', [b.volume, (b.mode === 'now' ? new Date() : b.startAt).toISOString(), b.mode === 'now'], { bookingId: bid })
  const cpName = b.campaignId ? (await C('bsCampaigns').findOne({ _id: b.campaignId }))?.name : null
  const first = Object.keys((await C('bsBookings').findOne({ _id: bid }, { projection: { allocation: 1 } }))?.allocation || {}).sort()[0]
  const sendsAt = b.mode === 'now' || !first ? 'now' : fmtEt(new Date(`${first}:00:00Z`))
  alert(`💰 <b>Booking paid</b>\n👤 ${await userTag(b.cid)} (${b.cid})\n📋 ${cpName || bid}${b.campaignId ? `\n🆔 <code>${b.campaignId}</code>` : ''}\n📊 ${b.volume} SMS · $${amount ?? b.price} via ${method || 'wallet'}${ref ? ` (ref: ${ref})` : ''}\n📅 sending starts ${sendsAt}${b.mode === 'now' ? ' (send now)' : ' (scheduled)'}`)
  audit('booking_confirm', { bookingId: bid, method }); return { ok: true }
}
async function cancelBooking(bid, { by = 'customer', cid } = {}) {
  const b = await C('bsBookings').findOne({ _id: bid, ...(cid ? { cid } : {}) }); if (!b) return E('err_not_found')
  if (!['pending', 'awaiting_payment', 'awaiting_email', 'confirmed', 'scheduled', 'provisioning'].includes(b.status)) return E('err_cant_cancel')
  if (by === 'customer' && b.startAt < new Date(Date.now() + 30 * MIN) && b.paymentStatus === 'paid') return E('err_cancel_late')
  if (await C('bsMessages').countDocuments({ bookingId: bid, test: { $ne: true }, status: { $ne: 'queued' } }, { limit: 1 })) return E('err_cant_cancel')
  const paid = b.paymentStatus === 'paid'
  await setBooking(bid, paid ? 'refunded' : 'cancelled', { cancelledBy: by })
  await C('bsMessages').updateMany({ bookingId: bid, status: 'queued' }, { $set: { status: 'expired', failureReason: 'booking_cancelled' } })
  if (b.campaignId) { await C('bsCampaigns').updateOne({ _id: b.campaignId }, { $set: { status: 'cancelled' } }); await orders.rest(b.campaignId, await cfg()) }
  if (b.quotaDay) await unreserve(b.cid, b.quotaDay, b.volume)
  if (paid) await notify(b.cid, 'refund', 'n_refund_cancel', [b.volume, b.date, b.price], { amount: b.price, bookingId: bid })
  if (b.campaignId) alert(`🛑 <b>Campaign cancelled</b> before sending (by ${esc(by)})\n👤 ${await userTag(b.cid)} (${b.cid})\n🆔 <code>${b.campaignId}</code>\n📊 ${b.volume} SMS${paid ? ` · ↩️ $${b.price} refunded` : ''}`)
  audit('booking_cancel', { bookingId: bid, by }); return { ok: true, refunded: paid ? b.price : 0 }
}
// Dead lines (failed, or suspended for cancelDeadAfterDays without recovery) are cancelled with Spenza so the plan stops billing —
// unless the same eSIM (iccid) lives on in a replacement line. Expired lines are already over; 'retired' ones belong to another account.
async function cancelDead(c) {
  const cut = new Date(Date.now() - c.cancelDeadAfterDays * DAY)
  const dead = await C('bsEsims').find({ ...routeQ(c), iccid: { $ne: null }, cancelledAt: null, $or: [{ status: 'failed', updatedAt: { $lt: new Date(Date.now() - HOUR) } }, { status: 'suspended', updatedAt: { $lt: cut } }] }).limit(20).toArray()
  for (const e of dead) {
    if (await C('bsEsims').findOne({ _id: { $ne: e._id }, iccid: e.iccid, $or: [{ status: { $nin: GONE } }, { cancelledAt: { $ne: null } }] })) { await C('bsEsims').updateOne({ _id: e._id }, { $set: { cancelledAt: new Date(), note: 'eSIM lives on in its replacement or was already cancelled' } }); continue }
    if (e.cancelBlocked?.at && Date.now() - new Date(e.cancelBlocked.at).getTime() < DAY) continue
    try { await P.cancelSubscription(e.iccid, e.account); await C('bsEsims').updateOne({ _id: e._id }, { $set: { cancelledAt: new Date(), status: e.status === 'suspended' ? 'failed' : e.status } }); alert(`🗑 ${e._id} ${e.msisdn || ''} (${e.status}) cancelled with Spenza — no more monthly billing for this eSIM.`); audit('cancel_line', { esimId: e._id, iccid: e.iccid, was: e.status }) }
    catch (err) {
      // A plan that never activated (PENDING) has no billing linkage yet, so Spenza can't cancel it: retry daily, tell the admin once.
      if (err.status === 404 || /SUBSCRIPTION_NOT_FOUND|doesn.t have a subscription/i.test(err.message)) {
        const sub = await P.subscription(e.iccid, e.account).catch(() => null)
        await C('bsEsims').updateOne({ _id: e._id }, { $set: { cancelBlocked: { reason: 'plan_not_active', subStatus: sub?.status || null, at: new Date() } } })
        if (await once(`cancelpending:${e._id}`)) alert(`ℹ️ ${e._id} ${e.msisdn || ''}: Spenza can't cancel this plan because it never activated (plan ${sub?.status || 'not started'}). I'll retry daily and cancel it if it ever activates. To get the order cost back, ask Spenza support to void ICCID ${e.iccid}.`)
      } else if (await once(`cancelfail:${today()}:${e._id}`)) alert(`⚠️ Could not cancel ${e._id} with Spenza: ${esc(err.message)}. Cancel it at web.spenza.com to stop the billing.`)
    }
  }
}
async function expireHolds() {
  await C('bsConfig').deleteMany({ _id: /^(creditwarn|replaces|scale|provcredit|help|replimit|acctadvice|authfail|aifallback|aidown|lookupdown|creditfail|syncfail|noselfurl|urlcheckdown|linkflag|freecap|ordertopup|growth|planhold):/, at: { $lt: new Date(Date.now() - 30 * DAY) } }).catch(() => {})
  for (const b of await C('bsBookings').find({ status: { $in: ['pending', 'awaiting_payment'] }, holdUntil: { $lt: new Date(Date.now() - 6 * HOUR) } }).limit(100).toArray()) await setBooking(b._id, 'cancelled', { note: 'hold_expired' })
}

// ---------- campaigns + messages ----------
function msgDoc({ cid, to, body, campaignId = null, bookingId = null, sessionId = null, esimId = null, priority = 0, notBefore = null, test = false, system = false, prepaid = false, quotaDay = null, expireAt = null }) {
  return { _id: id('m'), cid, brand: cid.split(':')[0], campaignId, bookingId, sessionId, esimId, to, from: null, body, segments: segs(body), direction: 'out', status: 'queued', history: [{ s: 'queued', at: new Date() }], attempts: 0, priority, nextAt: notBefore || new Date(), test, system, prepaid, quotaDay, expireAt, createdAt: new Date() }
}
// contacts: raw text (one per line / comma separated, CSV ok). Keeps valid USA/Canada numbers, drops duplicates and opted-out ones.
// plusOne: the customer chose "Add +1" for numbers typed without a country code — applied only when the result is a
// valid USA/Canada number (never silently). Lines like "Lynn Melso 5619298395" are read by their number part.
async function parseContacts(cid, raw, { plusOne = false } = {}) {
  const seen = new Set(); let bad = 0, dup = 0, noCode = 0, fixed = 0
  for (const tok of String(raw || '').split(/[\n,;\t]+/)) {
    const line = tok.trim(); if (!line) continue
    const t = /[a-z]/i.test(line) ? (require('../contacts-import.js').phoneIn(line)?.num || line) : line
    let p = normPhone(t)
    if (!(p && validUsCa(p)) && noCountryCode(t)) {
      if (!plusOne) { noCode++; continue }
      p = `+1${t.replace(/\D/g, '')}`
      if (!validUsCa(p)) { bad++; continue }
      fixed++
    }
    if (p && validUsCa(p)) { if (seen.has(p)) dup++; seen.add(p) } else if (/\d{7,}/.test(t)) bad++
  }
  const list = [...seen], sup = new Set((await C('bsSuppression').find({ $or: [{ cid }, { cid: '*' }], phone: { $in: list }, ...BLOCKS }).toArray()).map(s => s.phone))
  return { contacts: list.filter(p => !sup.has(p)), invalid: bad, optedOut: sup.size, duplicates: dup, noCode, fixed }
}
// Content rules: each version + the opt-out line (when kept) must fit ONE SMS (160 GSM / 70 unicode chars); the declared link/phone
// choice is checked on every version (text-only may contain none; the choice is re-checked at booking, so it can't be gamed).
const MAX_PARTS = 1
const optLine = (optOut) => (optOut === false ? '' : OPT)
const bodyOf = (cp, i) => cp.content[i % cp.content.length] + optLine(cp.optOut)
// withLinks undefined → the price type comes from the text itself (any version with a link/phone = link price), so it can't be gamed.
// Versions are split on a line of only dashes (---, - - -, the long dash phones type for ---) or an inline run of 3+ dashes / "—-".
const SEP_LINE = /^[ \t]*(?:[-–—─_=][ \t]*)+$/
const SEP_INLINE = /(^|[ \t])(?:—-|-—|——|(?:[-–—][ \t]*){3,})(?=[ \t]|$)/g
const splitVersions = (text) => String(text || '').split(/\r?\n/).map(l => (SEP_LINE.test(l) ? '\u0000' : l.replace(SEP_INLINE, '$1\u0000'))).join('\n')
  .split('\u0000').map(x => x.trim()).filter(Boolean)
function checkContent(content, withLinks, optOut = true) {
  const parts = (Array.isArray(content) ? content : splitVersions(content)).map(x => String(x).trim()).filter(Boolean)
  if (!parts.length) return E('err_add_text')
  const limit = optOut === false ? 160 : 160 - OPT.length
  const over = parts.map((p, i) => ({ i: i + 1, p })).filter(x => segs(x.p + optLine(optOut)) > MAX_PARTS)
  if (over.length) {
    const bad = badChars(over.map(x => x.p).join(' ') + optLine(optOut))
    // Fits as a normal (GSM-7) SMS and only fails because of special characters → name them instead of "too long".
    if (bad.length && over.every(x => x.p.length <= limit)) return E('err_special_char', showBad(bad))
    if (bad.length) return E('err_too_long', 70 - optLine(optOut).length)
    return E('err_versions_long', over.map(x => ({ i: x.i, len: x.p.length })), limit, parts.length)
  }
  const linked = parts.some(hasLinkOrPhone)
  if (withLinks === false && linked) return E('err_has_link')
  return { parts, segs: parts.map(p => segs(p + optLine(optOut))), optOut: optOut !== false, withLinks: withLinks === undefined ? linked : !!withLinks }
}
// Number check before sending (SignalWire carrier lookup, Telnyx backup, cached cfg.lookupDays): only mobile numbers get texts; landlines, internet
// (VoIP) and invalid numbers are skipped. Free for the customer (cost logged for the admin). A failed lookup never blocks a number.
const SENDABLE = ['mobile', 'fixed line or mobile', 'unknown']
let lookupHook = null
const setLookup = (fn) => { lookupHook = fn }
const swLookup = () => require('../signalwire')
const lookupLive = () => (swLookup().enabled() || require('../telnyx-fax-account').enabled()) && (!P.dry() || process.env.BULK_ESIM_LOOKUP_LIVE === 'true')
// Alcazar first (default, US/CA), then Bird / SignalWire / AWS / Infobip as fallbacks.
async function alcazarLookup(phone) {
  const key = process.env.API_ALCAZAR
  if (!key) return null
  const clean = phone.replace(/[^0-9]/g, '')
  if (clean.length !== 11 || !clean.startsWith('1')) return null // Alcazar is US/CA only
  try {
    const r = await axios.get(`http://api.east.alcazarnetworks.com/api/2.2/lrn?tn=${clean}&extended=true&output=json&key=${key}`, { timeout: 10000 })
    if (typeof r.data === 'string' || r.data?.error || r.data?.Error || !r.data?.LINETYPE) return null
    const lt = r.data.LINETYPE
    return { type: lt === 'WIRELESS' ? 'mobile' : lt === 'LANDLINE' ? 'fixed line' : lt === 'VOIP' ? 'voip' : 'mobile', carrier: r.data.LEC || null }
  } catch { return null }
}
async function lookupOne(p, opts) {
  if (lookupHook) return lookupHook(p)
  if (!lookupLive()) { const n = Number(p.slice(-4)); return { type: n >= 9900 && n < 9950 ? 'fixed line' : n >= 9950 ? 'voip' : 'mobile', simulated: true } }
  const az = await alcazarLookup(p)
  if (az) return az
  const sw = await swLookup().lookup(p, opts)
  if (sw) return { type: sw.valid === false ? 'invalid' : sw.type, carrier: sw.carrier && sw.carrier !== 'unknown' ? sw.carrier : null }
  throw new Error('all lookup providers returned no result')
}
async function checkNumbers(cid, list) {
  const c = await cfg(), res = new Map(); let looked = 0, failed = 0, why = ''
  if (!c.numberCheck || !list.length) return { skip: [], counts: { landline: 0, voip: 0, invalid: 0, other: 0 }, sendable: list.length, looked: 0, cost: 0 }
  for (const x of await C('bsLookups').find({ _id: { $in: list }, at: { $gt: new Date(Date.now() - c.lookupDays * DAY) } }).toArray()) res.set(x._id, x)
  const todo = list.filter(p => !res.has(p))
  for (let i = 0; i < todo.length; i += 20) {
    await Promise.all(todo.slice(i, i + 20).map(async (p) => {
      try { const r = await lookupOne(p, { bulk: true, maxWait: 0 }), doc = { _id: p, type: r.type, carrier: r.carrier || null, at: new Date() }; res.set(p, doc); if (!r.simulated) { looked++; await C('bsLookups').replaceOne({ _id: p }, doc, { upsert: true }) } } catch (e) { failed++; why ||= `${e.response?.status || e.code || ''} ${e.response?.data?.errors?.[0]?.detail || e.message}`.trim() }
    }))
  }
  if (failed && await once(`lookupdown:${new Date().toISOString().slice(0, 13)}`)) alert(`⚠️ Number check: ${failed} of ${todo.length} number lookups failed — those numbers were kept (not skipped).${why ? `\nError: <code>${esc(String(why).slice(0, 160))}</code>` : ''}\nAll providers tried (Alcazar → Bird → SignalWire → AWS → Infobip). Check /bulktest for status.`)
  const kind = (t) => (t === 'fixed line' || t === 'landline' ? 'landline' : t === 'voip' ? 'voip' : t === 'invalid' ? 'invalid' : 'other')
  const skip = list.filter(p => res.has(p) && !SENDABLE.includes(res.get(p).type)), counts = { landline: 0, voip: 0, invalid: 0, other: 0 }
  for (const p of skip) counts[kind(res.get(p).type)]++
  const cost = Math.round(looked * c.lookupCost * 10000) / 10000
  await C('bsLookupLog').insertOne({ cid, at: new Date(), numbers: list.length, looked, cached: list.length - todo.length, failed, skipped: skip.length, counts, cost }).catch(() => {})
  return { skip, counts, sendable: list.length - skip.length, looked, cost }
}
const trimTok = (x) => x.replace(/[.,:;!?)\]'"]+$/, '')
const linkToks = (t) => (String(t).match(LINK_G) || []).map(trimTok).filter(Boolean)
const urlsAndPhones = (t) => new Set([...linkToks(t), ...(String(t).match(PHONE_G) || [])].map(x => x.toLowerCase()))
// AI variants of one text (Claude Opus 5.5 through the Python backend). Every variant is re-validated: fits one SMS with the opt-out
// line, no link/phone for text-only, no URL/phone that the original lacks, not a duplicate. Dry mode: simulated variants.
// swap: other links/phone numbers the customer wants rotated — variant i gets swap[i % n] in place of the original link/number of the same kind.
const isLinkTok = (t) => LINK.test(t) && !hasPhone(t)
const onlyLinkOrPhone = (t) => hasLinkOrPhone(t) && !trimTok(String(t).trim()).replace(LINK_G, '').replace(PHONE_G, '').trim()
function swapIn(text, src, alt) {
  const a = String(alt).trim(), link = isLinkTok(a), orig = [...linkToks(src).map(x => [x, true]), ...(String(src).match(PHONE_G) || []).filter(x => x.replace(/\D/g, '').length >= 7).map(x => [x, false])].find(([, l]) => l === link)
  return orig && text.includes(orig[0]) ? text.split(orig[0]).join(a) : null
}
const OPENAI_MODEL = () => process.env.BULK_ESIM_OPENAI_MODEL || 'gpt-4o-mini'
async function openaiVariants(text, limit, n, withLinks, avoid) {
  const sys = `You rewrite one SMS marketing message into ${n} alternative versions for rotation. Rules: keep the same meaning and the same offer; every version at most ${limit} characters; ${withLinks ? 'copy every link and phone number EXACTLY as written, never add new ones' : 'no links, no phone numbers, no web addresses'}; plain text, no emojis, no quotes; vary wording and order, not facts. Reply with JSON {"variants": ["..."]} only.`
  const r = await axios.post('https://api.openai.com/v1/chat/completions', { model: OPENAI_MODEL(), response_format: { type: 'json_object' }, temperature: 0.9, messages: [{ role: 'system', content: sys }, { role: 'user', content: `Message:\n${text}${avoid.length ? `\n\nDo not repeat these:\n${avoid.slice(-30).join('\n')}` : ''}` }] }, { headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}` }, timeout: 60000 })
  return JSON.parse(r.data?.choices?.[0]?.message?.content || '{}').variants || []
}
async function aiVariants(cid, { text, withLinks, optOut = true, avoid = [], swap = [] }) {
  const src = String(text || '').trim(), limit = 160 - optLine(optOut).length, want = 5
  if (!src) return E('err_add_text')
  if (withLinks === undefined) withLinks = hasLinkOrPhone(src)
  const alts = withLinks ? swap.map(x => trimTok(String(x).trim())).filter(Boolean).slice(0, 10) : []
  if (alts.some(a => !onlyLinkOrPhone(a) || swapIn(src, src, a) == null)) return E('err_links_bad')
  const allowed = urlsAndPhones([src, ...alts].join(' ')), known = new Set([src, ...avoid].map(x => x.toLowerCase()))
  const valid = (v) => { const t = String(v || '').trim(); if (!t || known.has(t.toLowerCase()) || segs(t + optLine(optOut)) > MAX_PARTS) return null; if (!withLinks && hasLinkOrPhone(t)) return null; for (const u of urlsAndPhones(t)) if (!allowed.has(u)) return null; for (const u of urlsAndPhones(src)) if (!alts.length && !t.toLowerCase().includes(u)) return null; return t }
  let raw, model = 'simulated'
  if (!process.env.EMERGENT_LLM_KEY && process.env.OPENAI_API_KEY && !P.dry()) { // production server: the customer's text goes straight to OpenAI with the owner's key
    try { raw = await openaiVariants(src, limit, want + 2, withLinks, avoid); model = OPENAI_MODEL() } catch (err) {
      const msg = err.response?.data?.error?.message || err.message; audit('ai_variants_error', { cid, error: msg })
      if (await once(`aidown:${new Date().toISOString().slice(0, 13)}`)) alert(`❌ AI variants unavailable — OpenAI failed (${msg}). Customers see "try again or keep your text". Check the OpenAI key / billing.`)
      return E('err_ai')
    }
  } else if (P.dry() && !process.env.EMERGENT_LLM_KEY) raw = Array.from({ length: want + 2 }, (_, i) => `${['Hi!', 'Hello,', 'Quick note:', 'Heads up:', 'FYI:', 'Reminder:', 'Today:'][i]} ${src}`)
  else {
    try {
      const r = await axios.post(`http://127.0.0.1:${process.env.BACKEND_PORT || 8001}/api/internal/bulk-esim/variants`, { text: src, limit, n: want + 2, with_links: withLinks, avoid: avoid.slice(-30) }, { timeout: 90000 }); raw = r.data?.variants || []; model = r.data?.model || model
      if (r.data?.fallback) { audit('ai_fallback', { cid, model, primaryError: r.data.primary_error }); if (await once(`aifallback:${new Date().toISOString().slice(0, 13)}`)) alert(`⚠️ Claude is not answering (${esc(r.data.primary_error)}) — AI variants are being served by OpenAI ${model} meanwhile. If the Universal Key balance is low, top it up: Profile → Manage plan → Universal Key → Add Balance.`) }
    } catch (err) {
      const d = err.response?.data || {}, primary = d.error || err.message
      // No AI helper on this server (e.g. production) or Claude failed → ask OpenAI directly with our own key.
      let direct = null
      if (process.env.OPENAI_API_KEY && !P.dry()) {
        try { raw = await openaiVariants(src, limit, want + 2, withLinks, avoid); model = OPENAI_MODEL(); audit('ai_fallback', { cid, model, primaryError: primary }) } catch (e2) { direct = e2.response?.data?.error?.message || e2.message }
      } else direct = 'no OPENAI_API_KEY'
      if (direct) {
        audit('ai_variants_error', { cid, error: primary, openai: direct })
        if (await once(`aidown:${new Date().toISOString().slice(0, 13)}`)) alert(`❌ AI variants unavailable — Claude helper failed (${esc(primary)}) and OpenAI failed (${esc(direct)}). Customers see "try again or keep your text". Check the OpenAI key / billing.`)
        return E('err_ai')
      }
    }
  }
  const out = []
  for (const v0 of raw) { const v = alts.length ? swapIn(String(v0 || ''), src, alts[out.length % alts.length]) : v0; const t = v && valid(v); if (t && !out.some(x => x.toLowerCase() === t.toLowerCase())) out.push(t); if (out.length === want) break }
  await C('bsAiVariants').insertOne({ _id: id('av'), cid, text: src, withLinks, optOut, model, raw, variants: out, at: new Date() })
  return out.length ? { variants: out, dropped: raw.length - out.length } : E('err_ai')
}
// Test didn't arrive → which words carriers likely filter + one safer rewrite (same AI chain as the rotation versions).
// A word list always runs too, so the customer gets tips even when the AI is down.
const TRIGGERS = [[/\bfree\b/i, 'spam trigger word'], [/\b(win|winner|won|prize|congrat\w*)\b/i, 'prize wording gets filtered'], [/\b(cash|\$\$+|money)\b/i, 'money claims get filtered'], [/\b(urgent|act now|limited time|hurry|last chance)\b/i, 'urgency wording'], [/\b(click here|claim)\b/i, 'classic spam phrase'], [/\b(loan|credit|debt|bitcoin|crypto)\b/i, 'high-risk topic'], [/\b(verify|suspended|account locked)\b/i, 'looks like phishing'], [/\b(bit\.ly|tinyurl\.com|goo\.gl|t\.co|is\.gd|cutt\.ly)\b/i, 'link shorteners are blocked — use the full link'], [/!{2,}|\?{2,}/, 'repeated punctuation']]
const ruleTips = (t) => { const out = []; for (const [re, why] of TRIGGERS) { const m = String(t).match(re); if (m) out.push({ word: m[0], why }) } for (const w of String(t).replace(/https?:\/\/\S+|www\.\S+/g, '').match(/\b[A-Z]{4,}\b/g) || []) if (out.length < 6 && !out.some(x => x.word === w)) out.push({ word: w, why: 'ALL CAPS looks like spam' }); return out.slice(0, 5) }
async function aiTips(cid, campaignId) {
  const cp = await C('bsCampaigns').findOne({ _id: campaignId, cid }); if (!cp) return E('err_campaign')
  const src = cp.content[0], limit = 160 - optLine(cp.optOut).length, rules = ruleTips(src)
  let ai = { risky: [], rewrite: '' }, model = 'rules'
  try {
    if (!process.env.EMERGENT_LLM_KEY && process.env.OPENAI_API_KEY && !P.dry()) {
      const r = await axios.post('https://api.openai.com/v1/chat/completions', { model: OPENAI_MODEL(), response_format: { type: 'json_object' }, temperature: 0.4, messages: [{ role: 'system', content: 'You are a US/Canada SMS deliverability expert. The text did not arrive (likely carrier spam filtering). Return JSON {"risky":[{"word":"...","why":"max 6 words"}],"rewrite":"..."}: at most 5 risky words, and ONE safer version with the same meaning and call to action, keeping every URL and phone number exactly, adding none, plain text.' }, { role: 'user', content: `Text:\n${src}\nRewrite at most ${limit} characters.` }] }, { headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}` }, timeout: 60000 })
      ai = JSON.parse(r.data?.choices?.[0]?.message?.content || '{}'); model = OPENAI_MODEL()
    } else if (!(P.dry() && !process.env.EMERGENT_LLM_KEY)) {
      const r = await axios.post(`http://127.0.0.1:${process.env.BACKEND_PORT || 8001}/api/internal/bulk-esim/tips`, { text: src, limit }, { timeout: 90000 }); ai = r.data || ai; model = r.data?.model || 'ai'
    }
  } catch (err) { audit('ai_tips_error', { cid, error: err.response?.data?.error || err.message }) }
  const risky = [...(Array.isArray(ai.risky) ? ai.risky : [])].filter(x => x && x.word && src.toLowerCase().includes(String(x.word).toLowerCase()))
  for (const r of rules) if (risky.length < 5 && !risky.some(x => x.word.toLowerCase() === r.word.toLowerCase())) risky.push(r)
  // The rewrite must still be one SMS and carry exactly the same links / phone numbers.
  const rw = String(ai.rewrite || '').trim(), same = (a, b) => a.size === b.size && [...a].every(x => b.has(x))
  const rewrite = rw && rw.toLowerCase() !== src.toLowerCase() && !checkContent(rw, cp.withLinks, cp.optOut).error && same(urlsAndPhones(rw), urlsAndPhones(src)) ? rw : null
  await C('bsAiTips').insertOne({ _id: id('at'), cid, campaignId, text: src, model, risky, rewrite, raw: ai, at: new Date() }).catch(() => {})
  return { risky: risky.slice(0, 5), rewrite }
}
// Link safety (Google): at the message step a flagged link rejects the text; if Google can't answer the text goes through marked
// linksUnchecked and the 10-minute sweep checks it again. Flagged links found later stop the versions that carry them (no refund).
const fmtFlag = (f) => f.map(x => `${x.link}${x.url && x.url !== x.link && !x.url.endsWith(x.link) ? ` → ${x.url}` : ''}`).join(', ')
async function screenContent(cid, parts, where = 'content') {
  const links = [].concat(parts).flatMap(linkToks), r = await U.checkLinks(links, { dry: P.dry() })
  if (r.unavailable) { if (await once(`urlcheckdown:${new Date().toISOString().slice(0, 13)}`)) alert(`⚠️ Google link check is not answering (${r.error}) — new texts with links go through unchecked and are re-checked every 10 min while sending.`); return { ok: true, unchecked: true } }
  if (r.flagged.length) {
    audit('link_flagged', { cid, where, flagged: r.flagged }); incident('link_flagged', { cid, where, flagged: r.flagged })
    if (await once(`linkflag:${cid}:${today()}`)) alert(`⛔ ${cid} tried to use a link Google flags as unsafe (${where}): ${fmtFlag(r.flagged)} — ${[...new Set(r.flagged.flatMap(x => x.threats))].join(', ')}. The text was refused.`)
    return E('err_link_flagged', fmtFlag(r.flagged))
  }
  return { ok: true, unchecked: false }
}
async function linkSweep() {
  const cps = await C('bsCampaigns').find({ withLinks: true, $or: [{ status: { $in: ['scheduled', 'running'] } }, { status: 'draft', createdAt: { $gt: new Date(Date.now() - 3 * DAY) } }] }).toArray()
  for (const cp of cps) {
    const per = cp.content.map(linkToks), r = await U.checkLinks(per.flat(), { dry: P.dry() })
    if (r.unavailable) { if (await once(`urlcheckdown:${new Date().toISOString().slice(0, 13)}`)) alert(`⚠️ Google link check is not answering (${r.error}) — running campaigns could not be re-checked this round.`); return }
    if (cp.linksUnchecked) await C('bsCampaigns').updateOne({ _id: cp._id }, { $set: { linksUnchecked: false, linksCheckedAt: new Date() } })
    if (!r.flagged.length) continue
    const bad = new Set(r.flagged.map(f => f.link.toLowerCase())), had = cp.blockedVersions || []
    const hit = per.map((ls, i) => (ls.some(l => bad.has(l.toLowerCase())) ? i : -1)).filter(i => i >= 0 && !had.includes(i))
    if (!hit.length) continue
    const blocked = [...had, ...hit], all = blocked.length === cp.content.length
    await C('bsCampaigns').updateOne({ _id: cp._id }, { $set: { blockedVersions: blocked, linkFlaggedAt: new Date(), linkFlags: r.flagged } })
    const bodies = hit.map(i => bodyOf(cp, i))
    const stopped = cp.status === 'draft' ? 0 : (await C('bsMessages').updateMany({ campaignId: cp._id, test: false, status: 'queued', body: { $in: bodies } }, { $set: { status: 'blocked', failureReason: 'link flagged by Google', updatedAt: new Date() }, $push: { history: { s: 'blocked', at: new Date() } } })).modifiedCount
    audit('link_flagged_sweep', { campaignId: cp._id, cid: cp.cid, versions: hit, stopped, flagged: r.flagged }); incident('link_flagged', { cid: cp.cid, where: 'sending', campaignId: cp._id, versions: hit, stopped, flagged: r.flagged })
    if (cp.status !== 'draft') await notify(cp.cid, 'campaign', 'n_link_flagged', [cp.name, fmtFlag(r.flagged), stopped, all], { campaignId: cp._id })
    alert(`⛔ Link flagged by Google in ${cp.cid} — “${cp.name}” [${cp._id}] (${cp.status}): ${fmtFlag(r.flagged)} [${[...new Set(r.flagged.flatMap(x => x.threats))].join(', ')}]. Version(s) ${hit.map(i => i + 1).join(', ')} stopped: ${stopped} queued text(s) cancelled, no refund.${all ? ' Every version is now stopped.' : ''}`)
  }
}
// Every uploaded number is billed; numbers in `skip` (failed the number check) are billed but never texted.
// Lists that went through paid validation may be smaller (validatedMinVolume).
// validate: numbers are validated after the one checkout (fee added to the booking, unused texting refunded to the wallet).
async function createCampaign(cid, { name, content, contacts, withLinks, optOut = true, replies = false, consent = false, uploadId = null, skip = [], linksUnchecked = false, validated = false, validate = false, followUp = false }) {
  if (await campaignsClosed()) return E('campaigns_closed')
  const c = await cfg(), k = checkContent(content, withLinks, optOut); if (k.error) return k
  if (!consent) return E('err_consent')
  let total = 0, n = 0
  for (; n < contacts.length; n++) { const s = k.segs[n % k.parts.length]; if (total + s > c.maxVolume) break; total += s }
  const min = followUp ? 1 : validated ? c.validatedMinVolume ?? 100 : c.minVolume // a follow-up to the people who replied has no minimum
  if (total < min) return E('err_few', min, total)
  const kept = contacts.slice(0, n), sk = new Set(skip), send = kept.filter(p => !sk.has(p)), skipped = kept.filter(p => sk.has(p))
  if (!send.length) return E('err_no_mobile')
  const doc = { _id: id('cp'), cid, name: String(name || 'Campaign').slice(0, 60), content: k.parts, withLinks: k.withLinks, optOut: k.optOut, replies: !!replies, consentAt: new Date(), validated: !!validated, ...(validate && !validated ? { validate: true, valFee: Math.round(n * VAL_RATE() * 100) / 100 } : {}), contacts: send, skipped, linksUnchecked: !!(linksUnchecked && k.withLinks), dropped: contacts.length - n, parts: total, uploadId, volume: n, status: 'draft', testsUsed: 0, stats: { queued: 0, sent: 0, failed: 0, rejected: 0, replies: 0, optOuts: 0, skipped: skipped.length }, createdAt: new Date() }
  if (followUp) { // a new Send again / Text repliers replaces the customer's earlier unbooked one, so taps don't pile up drafts
    const old = await C('bsCampaigns').find({ cid, status: 'draft', fromAgain: true, superseded: { $ne: true } }, { projection: { _id: 1 } }).toArray()
    const booked = new Set((await C('bsBookings').find({ campaignId: { $in: old.map(o => o._id) } }, { projection: { campaignId: 1 } }).toArray()).map(b => b.campaignId))
    const drop = old.map(o => o._id).filter(x => !booked.has(x))
    if (drop.length) await C('bsCampaigns').updateMany({ _id: { $in: drop }, status: 'draft' }, { $set: { superseded: true, supersededAt: new Date() } }) // stays a hidden draft: no extra cards in campaign lists
    doc.fromAgain = true
  }
  await C('bsCampaigns').insertOne(doc); return { campaign: doc }
}
// Paid replies (+cfg.replyFee at booking): only then are replies to this campaign's texts forwarded to the customer.
const setReplies = (cid, campaignId, on) => C('bsCampaigns').updateOne({ _id: campaignId, cid, status: 'draft' }, { $set: { replies: !!on } })
// Test texts go to any USA/Canada number (not opted out). A customer who never paid for a campaign gets ONE free test (no wallet
// needed); every other test needs a wallet that covers the campaign, is charged at the unit price (refunded when the campaign is
// booked), stays within the account quota (cfg.testsPerDay / testsPerWeek) and freezes the tested text (hash checked at booking).
const contentHash = (cp) => crypto.createHash('sha1').update(JSON.stringify([cp.content, cp.optOut !== false, !!cp.withLinks])).digest('hex').slice(0, 16)
const testUnit = (cp, c) => Math.round((cp.withLinks ? c.priceLink : c.pricePlain) * segs(bodyOf(cp, 0)) * 100) / 100
// One free test per person: keyed by the Telegram chat id across all 4 bots (a new username or another brand doesn't reset it).
const sameUser = (cid) => ({ $regex: `:${String(cid).split(':').pop().replace(/\D/g, '')}$` })
async function testStatus() {
  const r = await ready(), c = await cfg()
  const tester = (await C('bsEsims').findOne({ role: 'tester', status: { $nin: GONE } }, { sort: { createdAt: -1 } })) || (await C('bsEsims').findOne({ role: 'tester' }, { sort: { createdAt: -1 } })) || null
  const repl = tester ? await C('bsReplacements').findOne({ oldEsimId: tester._id }, { sort: { at: -1 } }) : null
  const lookupOk = !!process.env.API_ALCAZAR || swLookup() != null
  return {
    testingOn: !!r.test,
    tester: tester ? { id: tester._id, msisdn: tester.msisdn, status: tester.status, health: tester.health, role: tester.role } : null,
    replacement: repl ? { status: repl.status, newLine: repl.boughtEsimId, at: repl.at } : null,
    lookupAlcazar: !!process.env.API_ALCAZAR,
    lookupBird: swLookup() != null,
    testSends: c.testSends
  }
}

async function creditStatus() {
  const c = await cfg(), st = await state(), accounts = []
  for (const a of c.accounts) {
    const lines = await C('bsEsims').countDocuments({ account: a.id, status: { $nin: GONE } })
    const acct = await C('bsAccounts').findOne({ _id: a.id }) || {}
    accounts.push({ id: a.id, credit: acct.credit ?? '?', low: !!acct.low, suspended: !!acct.suspended, lines, creditAt: acct.creditAt, forecast: acct.forecast })
  }
  // Recent eSIM orders (last 48h)
  const since = new Date(Date.now() - 48 * 60 * 60 * 1000)
  const recentOrders = await C('bsEsims').find({ createdAt: { $gte: since } }).sort({ createdAt: -1 }).limit(10).project({ _id: 1, msisdn: 1, status: 1, role: 1, account: 1, createdAt: 1 }).toArray()
  const recentReplacements = await C('bsReplacements').find({ at: { $gte: since } }).sort({ at: -1 }).limit(10).toArray()
  const totalLines = await C('bsEsims').countDocuments({ status: { $nin: GONE } })
  return { accounts, recentOrders, recentReplacements, totalLines, paused: st.reasons || [], minCredit: c.minCredit }
}


async function testOffer(cid) {
  if (!(await cfg()).testSends) return { firstTime: false, free: true, open: !(await testBarred(cid)), barred: await testBarred(cid) } // unlimited free tests, guarded
  const paid = !!(await C('bsBookings').findOne({ cid: sameUser(cid), paymentStatus: 'paid' }, { projection: { _id: 1 } })), used = !!(await C('bsCustomers').findOne({ _id: sameUser(cid), freeTestAt: { $ne: null } }, { projection: { _id: 1 } }))
  return { firstTime: !paid, free: !paid && !used }
}
async function testQuota(cid, c) {
  const q = (ms) => C('bsMessages').countDocuments({ cid, test: true, system: { $ne: true }, createdAt: { $gt: new Date(Date.now() - ms) } })
  const day = await q(DAY), week = await q(7 * DAY)
  return { day, week, dayLeft: Math.max(0, c.testsPerDay - day), weekLeft: Math.max(0, c.testsPerWeek - week) }
}
// What a test costs right now and whether the customer may send one: verified number, campaign tests left, account quota.
async function testCheck(cid, campaignId, to, { altFrom = null } = {}) {
  const c = await cfg(), cp = await C('bsCampaigns').findOne({ _id: campaignId, cid }), p = normPhone(to)
  if (!cp) return E('err_campaign')
  // A retry after "in spam" goes from another healthy line, so it works while the test line gets its new number.
  if (!(await ready()).test && !(altFrom && (await altLine([altFrom])))) return E('off_test')
  if (!validUsCa(p)) return E('err_number')
  if (await C('bsSuppression').findOne({ $or: [{ cid }, { cid: '*' }], phone: p, ...BLOCKS })) return E('err_opted')
  if ((cp.blockedVersions || []).includes(0)) return E('err_link_flagged_all')
  if (cp.linksUnchecked) { const sc = await screenContent(cid, cp.content, 'test'); if (sc.error) return sc; if (sc.unchecked) return E('err_link_unchecked'); await C('bsCampaigns').updateOne({ _id: cp._id }, { $set: { linksUnchecked: false } }) }
  if (!c.testSends) { const g = await oneGuard(cid, p, bodyOf(cp, 0), c, 'test'); return g || { ok: true, free: true, open: true, charge: 0, left: null, to: p } }
  const o = await testOffer(cid)
  if (o.free) {
    if (await C('bsFreeTests').findOne({ _id: p })) return E('err_free_number_used')
    // freeTestsPerDay 0 = no daily cap (owner's choice); a number re-enables the cap.
    const day = c.freeTestsPerDay ? await C('bsFreeTests').countDocuments({ at: { $gt: new Date(Date.now() - DAY) } }) : 0
    if (c.freeTestsPerDay && day >= c.freeTestsPerDay) { if (await once(`freecap:${today()}`)) alert(`🎁 Free-test daily cap (${c.freeTestsPerDay}) reached — new customers must top up to test until tomorrow. Possible farming: check /bulkreport and bsFreeTests.`); return E('err_free_cap') }
    return { ok: true, free: true, charge: 0, left: 1, to: p }
  }
  if (cp.testsUsed >= c.testSends) return E('err_tests_used', c.testSends)
  const q = await testQuota(cid, c); if (!q.dayLeft || !q.weekLeft) return E('err_test_quota', c.testsPerDay, c.testsPerWeek)
  return { ok: true, free: false, charge: testUnit(cp, c), left: c.testSends - cp.testsUsed, quota: q, to: p }
}
// Test texts were paid up front; once the campaign is booked and paid they are credited back (bsNotify 'refund' → wallet).
async function refundTestCharges(campaignId, paid) {
  if (!paid) return
  const r = await C('bsCampaigns').findOneAndUpdate({ _id: campaignId, testCharges: { $gt: 0 }, testRefunded: null }, { $set: { testRefunded: new Date() } })
  const cp = r?.value !== undefined ? r.value : r; if (!cp) return
  await notify(cp.cid, 'refund', 'n_test_refund', [cp.name, cp.testCharges], { amount: cp.testCharges, campaignId, silent: true })
}
// Up to cfg.testSends test texts per campaign during setup (after testCheck passed and the wallet was debited `charge`).
async function testSend(cid, campaignId, to, { charge = 0, altFrom = null } = {}) {
  const k = await testCheck(cid, campaignId, to, { altFrom }); if (k.error) return k
  const c = await cfg(), cp = await C('bsCampaigns').findOne({ _id: campaignId, cid })
  if (k.open) {
    await C('bsCampaigns').updateOne({ _id: campaignId }, { $inc: { testsUsed: 1 }, $set: { testedHash: contentHash(cp), testedAt: new Date() } })
    const m = msgDoc({ cid, to: k.to, body: bodyOf(cp, 0), campaignId, priority: 1, test: true }); m.fp = oneFp(m.body); m.cta = oneCta(m.body)
    // Retry after "landed in spam": send from a different healthy line.
    const alt = altFrom ? await altLine([altFrom]) : null; if (alt) Object.assign(m, { esimId: alt._id, altFor: altFrom })
    await C('bsMessages').insertOne(m); return { ok: true, free: true, open: true, left: null, charge: 0, messageId: m._id, altLine: alt?._id || null }
  }
  if (k.free) {
    if (charge || !(await C('bsCustomers').updateOne({ _id: cid, freeTestAt: null }, { $set: { freeTestAt: new Date() } })).modifiedCount) return E('err_free_used')
    try { await C('bsFreeTests').insertOne({ _id: k.to, cid, campaignId, at: new Date() }) } catch (_) { await C('bsCustomers').updateOne({ _id: cid }, { $unset: { freeTestAt: 1 } }); return E('err_free_number_used') }
    await C('bsCampaigns').updateOne({ _id: campaignId }, { $set: { testedHash: contentHash(cp), testedAt: new Date(), freeTest: true } })
    const m = msgDoc({ cid, to: k.to, body: bodyOf(cp, 0), campaignId, priority: 1, test: true })
    await C('bsMessages').insertOne(m); audit('free_test', { cid, campaignId, to: k.to }); return { ok: true, free: true, left: 0, charge: 0, messageId: m._id }
  }
  const r = await C('bsCampaigns').updateOne({ _id: campaignId, testsUsed: { $lt: c.testSends } }, { $inc: { testsUsed: 1, testCharges: charge }, $set: { testedHash: contentHash(cp), testedAt: new Date() } })
  if (!r.modifiedCount) return E('err_tests_used', c.testSends)
  const m = msgDoc({ cid, to: k.to, body: bodyOf(cp, 0), campaignId, priority: 1, test: true })
  await C('bsMessages').insertOne(m); return { ok: true, left: c.testSends - cp.testsUsed - 1, charge, messageId: m._id }
}
async function queueCampaign(campaignId, b) {
  const cp = await C('bsCampaigns').findOne({ _id: campaignId }); if (!cp || cp.status !== 'draft') return
  // Texts are released per booked hour (the allocation), so campaigns sharing a day don't crowd each other's slots.
  const slots = Object.entries(b.allocation || {}).sort(([a], [z]) => a.localeCompare(z)); let si = 0, left = slots[0]?.[1] ?? Infinity
  const docs = cp.contacts.map((to, i) => {
    while (left <= 0 && si < slots.length - 1) { si++; left = slots[si][1] }
    left--; const notBefore = slots.length ? new Date(`${slots[si][0]}:00:00Z`) : b.startAt
    const m = msgDoc({ cid: cp.cid, to, body: bodyOf(cp, i), campaignId, bookingId: b._id, notBefore, prepaid: true, quotaDay: b.quotaDay, expireAt: new Date(Math.max(b.startAt.getTime(), Date.now()) + 2 * DAY) })
    if ((cp.blockedVersions || []).includes(i % cp.content.length)) Object.assign(m, { status: 'blocked', failureReason: 'link flagged unsafe' })
    return m
  })
  for (let i = 0; i < docs.length; i += 500) await C('bsMessages').insertMany(docs.slice(i, i + 500))
  await C('bsCampaigns').updateOne({ _id: campaignId }, { $set: { status: 'scheduled', bookingId: b._id, scheduledAt: b.startAt, 'stats.queued': docs.length } })
}
// One text in an existing conversation (or a new one). Same queue, same quota.
async function takenLines(cid, to) {
  return new Set((await C('bsSessions').find({ to, cid: { $ne: cid }, status: 'active', expiresAt: { $gt: new Date() } }).project({ esimId: 1 }).toArray()).map(x => x.esimId))
}
// A new single text needs a line with no other customer's open conversation with that number.
async function numberBusy(cid, to) {
  if (await C('bsSessions').findOne({ cid, to, status: 'active', expiresAt: { $gt: new Date() } })) return false
  const taken = await takenLines(cid, to); if (!taken.size) return false
  const live = { status: { $in: USABLE }, health: { $in: GOOD_HEALTH }, msisdn: { $ne: null } }
  const pool = await C('bsEsims').find({ ...SERVICE, ...live }).project({ _id: 1 }).toArray()
  const lines = pool.length ? pool : await C('bsEsims').find({ role: 'tester', ...live }).project({ _id: 1 }).toArray()
  return lines.every(e => taken.has(e._id))
}
// Free single texts ("Send one SMS") per customer, lifetime; replies inside a conversation don't count. freeOneSends 0 = no limit (oneGuard watches instead).
const ONE_OUT = { campaignId: null, sessionId: null, system: { $ne: true }, test: { $ne: true }, direction: 'out', status: { $nin: ['rejected', 'cancelled', 'blocked'] } }
const oneUsed = (cid) => C('bsMessages').countDocuments({ cid, ...ONE_OUT })
async function oneLeft(cid) {
  const lim = (await cfg()).freeOneSends ?? 2
  return lim ? Math.max(0, lim - await oneUsed(cid)) : Infinity
}
// Every real customer-to-contact text out (a single text OR a conversation reply) counts toward leaving the free intro,
// so a customer can't stay on free single texts forever by routing everything through same-number conversations.
const REAL_OUT = { campaignId: null, system: { $ne: true }, test: { $ne: true }, direction: 'out', status: { $nin: ['rejected', 'cancelled', 'blocked'] } }
const realUsed = (cid) => C('bsMessages').countDocuments({ cid, ...REAL_OUT })
// ---------- paid single texts: once a customer is "satisfied" (gave a good review, or kept sending past the free intro),
// single texts are charged (handled in bot.js against the wallet). A poor review keeps them free. Permanent, per Telegram user. ----------
const PAID_FREE_INTRO = 3 // free texts (single texts + replies) before paying starts (the 4th onward is paid)
// Single-text reviews only (campaign / test reviews don't affect single-text pricing).
const singleReviews = (ids) => C('bsReviews').find({ cid: { $in: ids }, stars: { $exists: true }, kind: { $nin: ['campaign', 'test'] } }).project({ stars: 1 }).toArray()
const userIdList = async (cid) => (await C('bsCustomers').find({ _id: sameUser(cid) }).project({ _id: 1 }).toArray()).map(x => x._id)
// Decide whether this customer's single texts are now paid. Persists the decision so it is cheap and permanent.
async function singleTextMode(cid) {
  const cu = await C('bsCustomers').findOne({ _id: cid }, { projection: { smsPaid: 1, smsExempt: 1 } })
  if (cu?.smsExempt) return { paid: false, price: 0, freeLeft: Infinity }
  if (cu?.smsPaid) return { paid: true, price: SINGLE_TEXT_PRICE, minBalance: SINGLE_TEXT_MIN_BALANCE }
  const ids = await userIdList(cid)
  const reviews = ids.length ? await singleReviews(ids) : []
  // Any single-text review (satisfied → good stars, or engaged enough to rate at all), or already past the free intro
  // (skipped the review but kept sending — single texts or conversation replies), → start paying.
  const sent = (await Promise.all(ids.map(realUsed))).reduce((a, b) => a + b, 0)
  if (reviews.some(r => Number(r.stars) > 0) || sent >= PAID_FREE_INTRO) {
    await C('bsCustomers').updateOne({ _id: cid }, { $set: { smsPaid: true, smsPricedAt: new Date() } })
    return { paid: true, price: SINGLE_TEXT_PRICE, minBalance: SINGLE_TEXT_MIN_BALANCE }
  }
  return { paid: false, price: 0, freeLeft: Math.max(0, PAID_FREE_INTRO - sent) }
}
// ---------- win-back: paid customers who stopped sending get 2 free single texts (the $20 minimum still applies) ----------
const WINBACK = { idleDays: 7, everyDays: 30, validDays: 14, texts: 2 }
// Claims (atomically) the paid customers of this brand who have gone quiet and are due an offer.
async function dueWinbacks(brandName) {
  const now = Date.now(), every = new Date(now - WINBACK.everyDays * DAY), idle = new Date(now - WINBACK.idleDays * DAY)
  const due = { $or: [{ winbackAt: { $exists: false } }, { winbackAt: { $lt: every } }] }
  const out = []
  for (const c of await C('bsCustomers').find({ brand: brandName, smsPaid: true, status: 'active', ...due }).project({ _id: 1, chatId: 1 }).limit(50).toArray()) {
    const last = await C('bsMessages').find({ cid: c._id, direction: 'out', system: { $ne: true }, test: { $ne: true } }).sort({ createdAt: -1 }).limit(1).project({ createdAt: 1 }).next()
    if (!last || last.createdAt >= idle) continue
    const r = await C('bsCustomers').updateOne({ _id: c._id, ...due }, { $set: { winbackAt: new Date(), winback: { left: WINBACK.texts, expiresAt: new Date(now + WINBACK.validDays * DAY) } } })
    if (r.modifiedCount) out.push({ cid: c._id, chatId: c.chatId || String(c._id).split(':').slice(1).join(':'), texts: WINBACK.texts, days: WINBACK.validDays })
  }
  return out
}
// Uses one free win-back text if the customer has one that hasn't expired. Returns { left } or null.
async function winbackTake(cid) {
  const r = await C('bsCustomers').findOneAndUpdate({ _id: cid, 'winback.left': { $gt: 0 }, 'winback.expiresAt': { $gt: new Date() } }, { $inc: { 'winback.left': -1 } }, { returnDocument: 'after' })
  const d = r?.value !== undefined ? r.value : r
  return d ? { left: d.winback.left } : null
}
const winbackGive = (cid) => C('bsCustomers').updateOne({ _id: cid }, { $inc: { 'winback.left': 1 } })
// ---------- a paid single text blocked by a low wallet is kept for 24 h and sent once the wallet is topped up ----------
const PENDING_TEXT_MS = 24 * 3600000
const savePendingText = (cid, p) => C('bsCustomers').updateOne({ _id: cid }, { $set: { pendingText: { ...p, savedAt: new Date(), expiresAt: new Date(Date.now() + PENDING_TEXT_MS) } } })
const clearPendingText = (cid) => C('bsCustomers').updateOne({ _id: cid }, { $unset: { pendingText: '' } })
// Claims each saved text once (so two processes can't send it twice); returns the claimed customers of this brand.
async function duePendingTexts(brandName) {
  const out = []
  for (const c of await C('bsCustomers').find({ brand: brandName, 'pendingText.to': { $exists: true }, 'pendingText.claimed': { $ne: true } }).project({ _id: 1, chatId: 1, pendingText: 1 }).limit(50).toArray()) out.push(c)
  return out
}
const claimPendingText = async (cid) => (await C('bsCustomers').updateOne({ _id: cid, 'pendingText.claimed': { $ne: true } }, { $set: { 'pendingText.claimed': true } })).modifiedCount === 1
const releasePendingText = (cid) => C('bsCustomers').updateOne({ _id: cid }, { $unset: { 'pendingText.claimed': '' } })
const SINGLE_TEXT_PRICE = 1
const SINGLE_TEXT_MIN_BALANCE = 20

// ---------- free-text abuse guard (unlimited single texts: freeOneSends 0 · unlimited campaign tests: testSends 0) ----------
// A person texts a few people and gets answers; a bulk sender texts many new numbers the same thing and gets none.
// Single texts and campaign tests are counted together, per Telegram user across all 4 bots.
const GUARD_OUT = { direction: 'out', system: { $ne: true }, status: { $nin: ['rejected', 'cancelled', 'blocked'] }, $or: [{ test: true }, { campaignId: null, sessionId: null }] }
const oneWords = (t) => String(t || '').replace(OPT, '').toLowerCase().replace(/https?:\/\/\S+|www\.\S+/g, ' link ').replace(/[^\p{L}\s]/gu, ' ').split(/\s+/).filter(Boolean)
const oneFp = (t) => crypto.createHash('sha1').update(oneWords(t).join(' ')).digest('hex').slice(0, 16)
// The call to action (link / phone number) stays the same even when the wording is rewritten for every recipient.
const oneCta = (t) => { const b = String(t || '').replace(OPT, ''); return [...new Set([...linkToks(b).map(x => x.toLowerCase().replace(/^https?:\/\/(www\.)?/, '').replace(/\/+$/, '')), ...(b.match(PHONE_G) || []).filter(hasPhone).map(x => x.replace(/\D/g, '').slice(-10))])] }
const oneSimilar = (a, b) => { const A = new Set(a), B2 = new Set(b); if (A.size < 3 || B2.size < 3) return false; let n = 0; for (const w of A) if (B2.has(w)) n++; return n / (A.size + B2.size - n) >= 0.7 }
const guardDocs = (cid) => C('bsCustomers').find({ _id: sameUser(cid), oneGuard: { $exists: true } }).project({ oneGuard: 1 }).toArray()
const guardButtons = (cid) => ({ inline_keyboard: [[{ text: '✅ Unblock', callback_data: `bg:u:${cid}` }, { text: '🛡️ Trust', callback_data: `bg:t:${cid}` }]] })
// Tests are taken away once the guard has tripped for this person (until an admin unblocks/clears/trusts): campaign submission only.
async function testBarred(cid) { const f = await guardDocs(cid); return !f.some(x => x.oneGuard.trusted || x.oneGuard.approved) && f.some(x => x.oneGuard.blocked || x.oneGuard.testOff || x.oneGuard.strikes) }
async function oneGuard(cid, p, body, c, kind = 'one') {
  const who = sameUser(cid), tg = String(cid).split(':').pop().replace(/\D/g, ''), mine = new RegExp(`:${tg}$`), test = kind === 'test', label = test ? 'Campaign tests' : 'Single texts'
  const flagged = await guardDocs(cid)
  if (flagged.some(x => x.oneGuard.trusted || x.oneGuard.approved)) return null
  if (flagged.some(x => x.oneGuard.blocked)) return E(test ? 'err_test_guard' : 'err_one_blocked')
  if (test && flagged.some(x => x.oneGuard.testOff || x.oneGuard.strikes)) return E('err_test_guard')
  if (await C('bsMessages').findOne({ cid: who, direction: 'in', from: p }, { projection: { _id: 1 } })) return null // they answered: a conversation
  const now = Date.now(), since = new Date(now - DAY), all = await C('bsMessages').find({ cid: who, ...GUARD_OUT, createdAt: { $gt: new Date(now - 7 * DAY) } }).project({ to: 1, body: 1, cta: 1, createdAt: 1 }).toArray()
  if (all.some(m => m.to === p && m.createdAt > since)) return null // same person again today, not a new number
  // Free texts share the lines and the Spenza credit with paid campaigns: a platform-wide daily ceiling keeps them from crowding those out.
  if (c.oneGuardDailyFree && await C('bsMessages').countDocuments({ ...GUARD_OUT, createdAt: { $gt: since } }) >= c.oneGuardDailyFree) { if (await once(`oneguard:budget:${today()}`)) alert(`🎁 Free texts (single + tests) reached today’s ceiling of ${c.oneGuardDailyFree} — further free texts to new numbers are refused until it clears. Raise it: /bulkset oneGuardDailyFree 500 (0 = no ceiling).`); return E('err_free_busy') }
  const tos = [...new Set(all.map(m => m.to))], replied = new Set(tos.length ? (await C('bsMessages').find({ cid: who, direction: 'in', from: { $in: tos } }).project({ from: 1 }).toArray()).map(m => m.from) : [])
  const fresh7 = all.filter(m => !replied.has(m.to)), fresh = fresh7.filter(m => m.createdAt > since), w = oneWords(body), cta = oneCta(body), uniq = (a) => new Set(a.map(m => m.to)).size
  const ring = await C('bsMessages').find({ $and: [{ $or: [{ fp: oneFp(body) }, ...(cta.length ? [{ cta: { $in: cta } }] : [])] }, { $or: GUARD_OUT.$or }], cid: { $not: mine }, direction: 'out', system: { $ne: true }, status: GUARD_OUT.status, createdAt: { $gt: since } }).project({ to: 1, cid: 1, createdAt: 1 }).toArray()
  const numbers = uniq(fresh) + 1, week = uniq(fresh7) + 1, burst = uniq(fresh.filter(m => m.createdAt > new Date(now - 10 * MIN))) + 1
  const similar = uniq(fresh.filter(m => oneSimilar(w, oneWords(m.body)) || (cta.length && (m.cta || oneCta(m.body)).some(x => cta.includes(x))))) + uniq(ring) + 1
  const answered = new Set(all.filter(m => m.createdAt > since && replied.has(m.to)).map(m => m.to)).size
  const stops = await C('bsSuppression').countDocuments({ by: who, at: { $gt: new Date(now - 7 * DAY) } })
  // Someone who has paid for a campaign gets twice the room.
  // A brand-new account that never paid gets half the room (rings of fresh accounts).
  const paid = await C('bsBookings').findOne({ cid: who, paymentStatus: 'paid' }, { projection: { _id: 1 } }), me = await C('bsCustomers').findOne({ _id: cid }, { projection: { createdAt: 1 } })
  const young = !paid && (!me?.createdAt || now - me.createdAt < (c.oneGuardNewDays ?? 3) * DAY), k = paid ? 2 : young ? 0.5 : 1, N = Math.ceil(c.oneGuardNumbers * k), S2 = Math.ceil(c.oneGuardSimilar * k)
  const ringAccts = new Set(ring.map(m => m.cid)).size
  // Content-blind signals: recipients from one number block (a list), or the same recipients other accounts already texted.
  const freshTo = [...new Set([...fresh.map(m => m.to), p])], blocks = {}; for (const x of freshTo) { const b = x.replace(/\D/g, '').slice(-10, -4); blocks[b] = (blocks[b] || 0) + 1 }
  const block = Math.max(0, ...Object.values(blocks)), shared = new Set((await C('bsMessages').find({ to: { $in: freshTo }, cid: { $not: mine }, ...GUARD_OUT, createdAt: { $gt: new Date(now - 7 * DAY) } }).project({ to: 1 }).toArray()).map(m => m.to)).size
  const why = [numbers > N && `${numbers} new numbers in 24 h`, similar > S2 && `same text / link / phone to ${similar} numbers`, burst > 5 && `${burst} new numbers in 10 min`, week > 3 * N && `${week} unanswered numbers in 7 days`, stops >= 2 && `${stops} STOP replies`, numbers > Math.ceil(N / 2) && !answered && 'nobody answered today', block >= 5 && `${block} numbers from one number block`, shared >= 3 && `${shared} numbers other accounts also texted`].filter(Boolean)
  const level = numbers > 2 * N || similar > 2 * S2 || week > 6 * N || stops >= 4 || (similar > S2 && ringAccts >= 2) || why.length >= 3 ? 2 : why.length ? 1 : 0
  if (!level) return null
  const facts = `${await userTag(cid)} (${cid})${paid ? ' · paying customer' : young ? ' · new account' : ''}\nWhy: ${why.join(' · ')}\nLast 24 h: ${numbers} new numbers · ${similar} alike${ring.length ? ` (${uniq(ring)} from ${ringAccts} other account(s))` : ''} · ${answered} answered · 7 days: ${week} unanswered · ${stops} STOP\nText: “${esc(String(body).replace(OPT, '').slice(0, 200))}”`
  if (test) {
    await C('bsCustomers').updateOne({ _id: cid }, { $set: { 'oneGuard.testOff': true, 'oneGuard.at': new Date() }, $max: { 'oneGuard.level': level } })
    if (await once(`oneguard:t:${tg}:${today()}`)) { incident('one_guard', { cid, kind, level, numbers, similar, burst, week, stops }); alert(`🧪 Campaign tests used as free BulkSMS — tests removed for this sender (they can still submit and pay for the campaign)\n${facts}\nGive tests back: /bulkguard ${cid} clear · never check this sender: /bulkguard ${cid} trust`, guardButtons(cid)) }
    return E('err_test_guard')
  }
  if (level === 1) {
    if (await once(`oneguard:1:${tg}:${today()}`)) { await C('bsCustomers').updateOne({ _id: cid }, { $set: { 'oneGuard.at': new Date() }, $max: { 'oneGuard.level': 1 } }); incident('one_guard', { cid, kind, level, numbers, similar, burst, week, stops }); alert(`🕵️ ${label} look like bulk — slowed down (1 new number every ${c.oneGuardSlowMin} min)\n${facts}\nTrust this sender: /bulkguard ${cid} trust`, guardButtons(cid)) }
    const last = Math.max(0, ...fresh.map(m => +m.createdAt), ...ring.map(m => +m.createdAt)), wait = Math.ceil((last + c.oneGuardSlowMin * MIN - now) / MIN)
    return wait > 0 ? E('err_one_slow', wait) : null
  }
  // A strike counts once per 20 h, so retrying right after a refusal (or across midnight) is not a second offence.
  const cu = await C('bsCustomers').findOneAndUpdate({ _id: cid, $or: [{ 'oneGuard.strikeAt': { $exists: false } }, { 'oneGuard.strikeAt': { $lt: new Date(now - 20 * HOUR) } }] }, { $inc: { 'oneGuard.strikes': 1 }, $set: { 'oneGuard.level': 2, 'oneGuard.testOff': true, 'oneGuard.at': new Date(), 'oneGuard.strikeAt': new Date() } }, { returnDocument: 'after' }), doc = cu?.value !== undefined ? cu.value : cu
  if (doc) {
    const strikes = doc.oneGuard?.strikes || 1
    if (strikes >= 2) await C('bsCustomers').updateOne({ _id: cid }, { $set: { 'oneGuard.blocked': true, 'oneGuard.level': 3 } })
    incident('one_guard', { cid, kind, level: strikes >= 2 ? 3 : 2, numbers, similar, burst, week, stops })
    alert(strikes >= 2 ? `⛔ Single texts BLOCKED — used as BulkSMS on ${strikes} days (tests removed too)\n${facts}\nUnblock: /bulkguard ${cid} unblock` : `🚧 Single texts used as BulkSMS — new numbers refused for 24 h, tests removed, sender pointed to a paid campaign (next time: blocked)\n${facts}\nTrust this sender: /bulkguard ${cid} trust`, guardButtons(cid))
    if (strikes >= 2) return E('err_one_blocked')
  }
  return E('err_one_bulk')
}
const oneGuardList = (showAll) => C('bsCustomers').find({ oneGuard: { $exists: true }, ...(showAll ? {} : { 'oneGuard.trusted': { $ne: true }, 'oneGuard.approved': { $ne: true } }) }).project({ oneGuard: 1, username: 1, firstName: 1 }).sort({ 'oneGuard.at': -1 }).limit(30).toArray()
async function oneGuardSet(cid, what, by) {
  const op = what === 'trust' ? { $set: { oneGuard: { trusted: true, at: new Date() } } }
    : what === 'clear' ? { $unset: { oneGuard: 1 } }
    : what === 'unblock' ? { $set: { 'oneGuard.blocked': false, 'oneGuard.testOff': false, 'oneGuard.strikes': 0, 'oneGuard.approved': true, 'oneGuard.approvedBy': by, 'oneGuard.approvedAt': new Date(), 'oneGuard.at': new Date() } }
    : null
  if (!op) return { error: 'Use: /bulkguard <customer> unblock | clear | trust' }
  const r = await C('bsCustomers').updateOne({ _id: cid }, op); audit('one_guard', { cid, what, by })
  if (!r.matchedCount) return { error: 'Customer not found.' }
  // Notify the user (and their accounts on other bots) that the restriction is lifted
  const related = await C('bsCustomers').find({ _id: sameUser(cid) }).project({ _id: 1 }).toArray()
  for (const doc of related) notify(doc._id, 'info', 'guard_cleared').catch(() => {})
  return { ok: true }
}
async function sendOne(cid, to, text, sessionId, { optOut = true, unlimited = false, charge = null } = {}) {
  const cu = await C('bsCustomers').findOne({ _id: cid }), p = normPhone(to), body = String(text || '').trim(), c = await cfg(), lim = c.freeOneSends ?? 2, counted = !sessionId && !unlimited
  if (cu?.status !== 'active') return E('err_suspended')
  if (counted && !(await oneLeft(cid))) return E('err_one_used', lim)
  if (counted && p && await numberBusy(cid, p)) return E('err_number_busy', c.sessionHours)
  if (!validUsCa(p)) return E('err_number')
  if (!body) return E('err_add_text')
  if (sessionId) { const rr = await replyRoute(cid, sessionId); if (rr.error) return rr } else if (!(await ready()).one) return E('off_one')
  const full = sessionId || !optOut ? body : body + OPT
  if (segs(full) > 3) { const bad = badChars(full); return bad.length && full.length <= 3 * 153 ? E('err_special_char', showBad(bad)) : E('err_one_too_long', body.length, 3 * 153 - (full.length - body.length)) }
  if (hasLinkOrPhone(body)) { const sc = await screenContent(cid, [body], 'one-off text'); if (sc.error) return sc }
  if (!unlimited && (await usage(cid)).remaining < segs(full)) return E('err_quota_used')
  if (await C('bsSuppression').findOne({ $or: [{ cid }, { cid: '*' }], phone: p, ...BLOCKS })) return E('err_opted')
  if (counted && !lim) { const g = await oneGuard(cid, p, body, c); if (g) return g }
  const m = msgDoc({ cid, to: p, body: full, sessionId: sessionId || null, priority: 1 }); if (unlimited && !sessionId) m.unlimited = true; if (charge) m.charge = charge; if (!sessionId) { m.fp = oneFp(body); m.cta = oneCta(body) } await C('bsMessages').insertOne(m)
  const seq = counted ? await oneUsed(cid) : 0
  if (seq >= 1 && seq <= 2) await C('bsReviews').insertOne({ _id: m._id, cid, to: p, seq, status: 'waiting', at: new Date(), dueAt: new Date(Date.now() + REVIEW_AFTER) }).catch(() => {})
  return { ok: true, messageId: m._id, segments: m.segments, left: counted && lim ? Math.max(0, lim - seq) : null }
}
// Guided test: the customer says whether the test arrived. "No" too early → still on its way; otherwise it counts as a complaint on that line.
// answer: 'yes' (inbox) · 'spam' (arrived in the spam / junk folder) · 'no'. Booleans still work (true = yes).
async function testFeedback(cid, messageId, answer) {
  const a = answer === true ? 'yes' : answer === false ? 'no' : String(answer)
  const m = await C('bsMessages').findOne({ _id: messageId, cid, test: true }); if (!m) return E('err_not_found')
  if (a === 'no' && ['queued', 'submitted', 'sending'].includes(m.status) && Date.now() - m.createdAt < 2 * MIN) return { ok: true, wait: true }
  await C('bsReviews').updateOne({ _id: m._id }, { $setOnInsert: { cid, to: m.to, kind: 'test', seq: 0, status: 'asked', at: new Date() } }, { upsert: true })
  await C('bsCampaigns').updateOne({ _id: m.campaignId }, { $set: { testArrived: a === 'yes', testInbox: a, testAnsweredAt: new Date() } })
  const r = await reviewAnswer(m._id, cid, 'arrived', { yes: 'y', spam: 's', no: 'n' }[a] || 'n')
  // The retry from another line landed in the inbox: that line becomes the test line, the flagged one gets a new number.
  const promoted = a === 'yes' && m.altFor ? await promoteTester(m.esimId, m.altFor, cid) : null
  return { ok: true, ...r, promoted }
}
// A healthy service line other than the one(s) that just landed in spam, least recently flagged first.
async function altLine(exclude = []) {
  const c = await cfg(), open = openAccounts(c)
  const pool = await C('bsEsims').find({ ...SERVICE, ...routeQ(c), _id: { $nin: exclude }, status: { $in: USABLE }, health: { $in: GOOD_HEALTH }, msisdn: { $ne: null } }).sort({ lastSpamAt: 1, 'stats.submitted': 1 }).toArray()
  return pool.find(e => open.includes(e.account || firstAccount(c))) || null
}
async function promoteTester(newId, oldId, cid) {
  const [nw, old] = await Promise.all([C('bsEsims').findOne({ _id: newId }), C('bsEsims').findOne({ _id: oldId })])
  if (!nw || !old || old.role !== 'tester' || nw.role === 'tester' || !USABLE.includes(nw.status)) return null
  if (!(await once(`promote:${oldId}`))) return null
  // The spam report usually renumbered the old test line already: its successor holds the tester role → it becomes a service line.
  const succ = old.replacedBy && old.replacedBy !== 'pending-new-line' ? await C('bsEsims').findOne({ _id: old.replacedBy, role: 'tester' }) : null
  await C('bsEsims').updateOne({ _id: newId }, { $set: { role: 'tester', promotedAt: new Date(), promotedFrom: oldId } })
  await C('bsEsims').updateOne({ _id: oldId }, { $set: { role: 'service' } })
  if (succ) await C('bsEsims').updateOne({ _id: succ._id }, { $set: { role: 'service' } })
  await C('bsLineQueue').updateMany({ status: 'waiting', replaces: oldId, role: 'tester' }, { $set: { role: 'service' } })
  alert(`🔁 Test line switched: ${old._id} ${old.msisdn || ''} landed in spam for ${cid}; the retry from ${nw._id} ${nw.msisdn || ''} reached the inbox, so ${nw._id} is now the test line. ${succ ? `${succ._id} (its new number)` : old._id} rejoins the sending pool as a normal line after its delivery check.`)
  incident('tester_promoted', { from: oldId, to: newId, cid })
  const rp = old.status === 'replaced' ? { ok: true, already: old.replacedBy } : await replaceEsim(oldId, 'test line landed in spam', 'spam-report').catch(e => ({ error: e.message }))
  return { tester: newId, renumbered: oldId, replace: rp }
}
// Per-day sends from a line (14 days) — attached to spam / renumber alerts to see when it got flagged.
async function lineUsage(eid, days = 14) {
  const rows = await C('bsMessages').aggregate([{ $match: { esimId: eid, direction: 'out', createdAt: { $gt: new Date(Date.now() - days * DAY) } } }, { $group: { _id: { $dateToString: { format: '%m-%d', date: '$createdAt' } }, n: { $sum: 1 }, t: { $sum: { $cond: ['$test', 1, 0] } }, to: { $addToSet: '$to' }, cids: { $addToSet: '$cid' } } }, { $sort: { _id: 1 } }]).toArray()
  return rows.map(r => `${r._id}: ${r.n} sent (${r.t} tests) · ${r.to.length} numbers · ${r.cids.length} customers`).join('\n') || 'no sends'
}
// Retired: we no longer ask Spenza for a fresh number on the same eSIM (no renumbering). A tester line is only ever
// replaced by a brand-new order when it actually goes bad (health check). Kept as a no-op so the scheduler stays wired.
async function dailyTesterRenumber() {
  return null
}
const REVIEW_AFTER = 3 * MIN
// Customers always see a steady, size-based time window — never the raw speed of our lines (which swings with carriers,
// swaps and quiet hours). ~25–30 min for 500–700 numbers, ~30–40 min for 1000, scaling up linearly from there.
const fmtRange = (lo, hi) => lo < 60 && hi < 60 ? `${lo}–${hi} min` : `${(lo / 60).toFixed(1).replace(/\.0$/, '')}–${(hi / 60).toFixed(1).replace(/\.0$/, '')} h`
const etaWindow = (n) => { const lo = Math.max(15, Math.round((17.5 + 0.0125 * n) / 5) * 5), hi = Math.max(lo + 5, Math.round((15 + 0.025 * n) / 5) * 5); return { lo, hi } }
const etaText = (n) => { const w = etaWindow(n); return fmtRange(w.lo, w.hi) }
// Remaining time at a progress milestone: the same window, scaled by how much is still to go (so it only ever counts down).
const etaLeft = (n, done, total) => { if (!total || done >= total) return null; const w = etaWindow(n), f = (total - done) / total, lo = Math.max(1, Math.round(w.lo * f)), hi = Math.max(lo + 2, Math.round(w.hi * f)); return fmtRange(lo, hi) }
async function dueReviews(brand) {
  const out = []
  for (const r of await C('bsReviews').find({ status: 'waiting', cid: new RegExp(`^${brand}:`), at: { $lt: new Date(Date.now() - 30000) } }).limit(20).toArray()) {
    if (r.kind === 'campaign') {
      if ((await C('bsReviews').updateOne({ _id: r._id, status: 'waiting' }, { $set: { status: 'asked', askedAt: new Date() } })).modifiedCount) out.push({ ...r, chatId: r.cid.split(':').slice(1).join(':') })
      continue
    }
    const m = await C('bsMessages').findOne({ _id: r._id })
    if (!m || ['rejected', 'cancelled', 'blocked', 'failed'].includes(m.status) || Date.now() - r.at > 2 * HOUR) { await C('bsReviews').updateOne({ _id: r._id }, { $set: { status: 'skipped', msgStatus: m?.status || null } }); continue }
    if (m.status !== 'delivered' && (!['submitted', 'sent'].includes(m.status) || r.dueAt > new Date())) continue
    if ((await C('bsReviews').updateOne({ _id: r._id, status: 'waiting' }, { $set: { status: 'asked', askedAt: new Date() } })).modifiedCount) out.push({ ...r, chatId: r.cid.split(':').slice(1).join(':') })
  }
  return out
}
// Customer answer: arrived (y/n/u), stars (1-5) or comment. "No" re-checks the sending line both ways at once; a failed check runs
// the usual suspect → retire → replace / new-line process.
async function reviewAnswer(id, cid, field, value) {
  const r = await C('bsReviews').findOne({ _id: id, cid }); if (!r) return null
  if (r.kind === 'campaign') {
    const set = field === 'stars' ? { stars: Math.min(5, Math.max(1, Number(value) || 0)), status: 'done', doneAt: new Date() } : { comment: String(value || '').slice(0, 1000) }
    await C('bsReviews').updateOne({ _id: id }, { $set: set })
    return { ...r, ...set }
  }
  const m = await C('bsMessages').findOne({ _id: id }), e = m?.esimId ? await C('bsEsims').findOne({ _id: m.esimId }) : null
  const set = field === 'arrived' ? { arrived: { y: 'yes', s: 'spam', n: 'no', u: 'not_sure' }[value] || 'not_sure', arrivedAt: new Date() } : field === 'stars' ? { stars: Math.min(5, Math.max(1, Number(value) || 0)), status: 'done', doneAt: new Date() } : { comment: String(value || '').slice(0, 1000) }
  await C('bsReviews').updateOne({ _id: id }, { $set: { ...set, esimId: e?._id || null, from: m?.from || e?.msisdn || null, msgStatus: m?.status || null } })
  let check = null
  if (field === 'arrived' && set.arrived === 'spam' && !r.arrived && e?._id) {
    await C('bsEsims').updateOne({ _id: e._id }, { $set: { lastSpamAt: new Date() }, $inc: { spamReports: 1 } })
    incident('customer_spam', { esimId: e._id, cid, to: r.to, messageId: id, test: !!m?.test })
    const reports = await C('bsReviews').find({ esimId: e._id, arrived: 'spam', arrivedAt: { $gt: new Date(Date.now() - 2 * DAY) } }).project({ cid: 1 }).toArray(), who = new Set(reports.map(x => x.cid)).size
    alert(`📥 ${cid} says a ${m?.test ? 'test ' : ''}text from ${e._id} ${e.msisdn || ''}${e.role === 'tester' ? ' (test line)' : ''} landed in SPAM (${reports.length} spam report(s) from ${who} customer(s) in 48 h).${m?.altFor ? ' This was already the retry from another line — the message content is the likely cause.' : ''}\n📊 Last 14 days:\n${await lineUsage(e._id).catch(() => '')}`)
    // A spam report → that number is filtered by carriers: ask Spenza for a new number right away (the customer's retry goes
    // from another line). Refused (e.g. number-change limit) → admin alert + a new line is ordered (queued if credit is short).
    // Not when this was already the retry from another line: then the content is the cause, not the number.
    if (!m?.altFor && USABLE.includes(e.status) && !e.replacedBy && (await once(`spam-renum:${e._id}`))) {
      const x = await replaceEsim(e._id, 'customer reported spam', 'spam-report').catch(err => ({ error: err.message }))
      if (x.ok && !x.phone) alert(`🔁 ${e._id}${e.role === 'tester' ? ' (test line)' : ''}: new number requested after the spam report (${x.newEsimId}); it rejoins after its delivery check.`)
    }
  }
  if (field === 'arrived' && set.arrived === 'no' && !r.arrived) {
    incident('customer_not_arrived', { esimId: e?._id, cid, to: r.to, messageId: id })
    check = e && USABLE.includes(e.status) && e.msisdn ? await startCheck(e, 'customer_report') : 'no_line'
    await C('bsReviews').updateOne({ _id: id }, { $set: { check } })
    // Auto-suspect: ≥2 customer "not arrived" complaints on the same line in 48 h means
    // carrier-level delivery issues that internal health checks cannot detect (bug 2026-11,
    // ESIM-0008/0009 vs reliable ESIM-0006/0007). Mark the line suspect so it leaves the
    // send pool until admin investigates.
    if (e?._id) {
      const complaints48h = await C('bsReviews').countDocuments({ esimId: e._id, arrived: 'no', arrivedAt: { $gt: new Date(Date.now() - 2 * DAY) } })
      if (complaints48h >= 2 && USABLE.includes(e.status) && GOOD_HEALTH.includes(e.health)) {
        await C('bsEsims').updateOne({ _id: e._id }, { $set: { health: 'suspect', suspectAt: new Date(), suspectReason: 'customer_complaints' } })
        // Phone line: move the test-line role NOW to a line that passed its check, so campaigns/testing keep working on a trusted
        // number while this one is out. A self-check can't clear this suspicion (carrier filtering), so admin must replace it.
        let moved = ''
        if (P.isGw(e.account)) { const t = await reconcilePhoneTester(await cfg()).catch(() => null); if (t && t._id !== e._id) moved = ` 🧪 Test line moved to ${t._id} ${t.msisdn || ''} (passed its check).` }
        const single = m && !m.campaignId && !m.test
        const dc = await startPeerDoubleCheck(await C('bsEsims').findOne({ _id: e._id }), cid, single ? SINGLE_TEXT_PRICE : 0).catch(() => null)
        alert(`🚨 ${e._id} ${e.msisdn || ''}${e.role === 'tester' ? ' (was the test line)' : ''}: ${complaints48h} customer "not arrived" complaints in 48 h — marked suspect, OUT of the send pool.${moved} ${dc ? `Running a SIM-to-SIM double-check (→ ${dc._id} ${dc.msisdn}) to confirm whether the line is dead or just content-filtered; result follows.` : 'No second live line to double-check against — replace the number/line.'} Its own check text may still pass — that CANNOT see carrier filtering, so it will NOT rejoin on its own.`)
        incident('customer_suspect', { esimId: e._id, complaints: complaints48h })
      }
    }
  }
  return { ...r, ...set, esimId: e?._id || null, from: m?.from || e?.msisdn || null, msgStatus: m?.status || null, check }
}

// ---------- send worker (leader only) ----------
const me = id('w')
const win = { acct: {}, esim: {} }
const inflight = new Set() // lines with a send in progress: one text at a time per line (Spenza takes ~5 s per send)
let freed = [] // lanes waiting for a busy line to finish its send
// A phone sends one text at a time whatever its SIM count: one line per phone in flight.
const devOf = (e) => (e && P.isGw(e.account) ? GW.deviceOf(e.iccid) : null)
const inflightDev = new Map() // phone id → line sending on it now
const release = (id) => { inflight.delete(id); for (const [d, l] of inflightDev) if (l === id) inflightDev.delete(d); const r = freed.shift(); if (r) r() } // hand the freed line to ONE waiting lane, not all (avoids a thundering herd that all re-collide)
const lineRoom = (e, c) => !inflight.has(e._id) && !(devOf(e) && inflightDev.has(devOf(e))) && roomIn(win.esim[e._id] ||= [], c.esimPerMin)
const roomIn = (arr, per) => { const t = Date.now() - MIN; while (arr.length && arr[0] < t) arr.shift(); return arr.length < per }
// An account can take another text now: not low on credit, our own minute window has room, and Spenza's headers don't say exhausted.
const headersExhausted = (id) => { const rl = P.smsRate(id); return rl.remaining != null && rl.remaining < 1 + (S.rateMargin || 0) && !!rl.resetAt && rl.resetAt > Date.now() && Date.now() - rl.at < 2 * MIN }
const acctOpen = (c, id) => { const a = c.accounts.find(x => x.id === id) || c.accounts[0]; return !!a && !a.low && roomIn(win.acct[a.id] ||= [], a.perMin) && !headersExhausted(a.id) }
const openAccounts = (c) => acctIds(c).filter(id => acctOpen(c, id))
// Tests / admin: take the worker lock for this process (another process — e.g. the preview app on the same DB — may hold it).
const claimWorker = () => C('bsLocks').updateOne({ _id: 'worker' }, { $set: { owner: me, until: new Date(Date.now() + 60000) } }, { upsert: true })
async function leader() { try { await C('bsLocks').findOneAndUpdate({ _id: 'worker', $or: [{ until: { $lt: new Date() } }, { owner: me }] }, { $set: { owner: me, until: new Date(Date.now() + 20000) } }, { upsert: true }); return true } catch (e) { if (e.code === 11000) return false; throw e } }
const mark = (m, status, extra = {}) => C('bsMessages').updateOne({ _id: m._id }, { $set: { status, ...extra }, $push: { history: { s: status, at: new Date(), ...(extra.failureReason ? { r: extra.failureReason } : {}) } } })
// Texts sent today per phone (all its lines, any status).
async function phoneToday(d) {
  const lines = await C('bsEsims').find({ account: GW.ID }, { projection: { iccid: 1 } }).toArray(), dev = Object.fromEntries(lines.map(e => [e._id, GW.deviceOf(e.iccid)]))
  const out = {}
  for (const x of await C('bsEsimDaily').find({ _id: { $in: lines.map(e => `${e._id}:${d}`) } }).toArray()) { const k = dev[x._id.split(':')[0]]; if (k) out[k] = (out[k] || 0) + (x.n || 0) }
  return out
}
// Phone lines: 5 failed texts in a row (or 3 "no service"/"radio off") → the line pauses at once, its texts go to other lines,
// the admin is told, and a delivery re-check runs every 30 min until it passes (back to sending) or fails twice (line retired).
const NO_SERVICE = [2, 4] // Android SmsManager RESULT_ERROR_RADIO_OFF / RESULT_ERROR_NO_SERVICE
async function lineFailed(e, err, c) {
  if (!e || !P.isGw(e.account) || err.kind === 'rate' || [503, 404].includes(err.status)) return // phone offline / not paired: not the line's fault
  const nosvc = NO_SERVICE.includes(Number(err.status))
  const x = await C('bsEsims').findOneAndUpdate({ _id: e._id }, { $inc: { failRun: 1, ...(nosvc ? { noSvcRun: 1 } : {}) }, ...(nosvc ? {} : { $set: { noSvcRun: 0 } }) }, { returnDocument: 'after' })
  const l = x?.value !== undefined ? x.value : x
  if (!l || l.failPause || !USABLE.includes(l.status)) return
  const why = (l.noSvcRun || 0) >= c.lineNoServicePause ? `${l.noSvcRun} "no service" errors in a row` : (l.failRun || 0) >= c.lineFailPause ? `${l.failRun} failed texts in a row` : null
  if (why) await pauseLine(l, why, err.message, c)
}
async function pauseLine(e, why, last, c) {
  const l = e, err = { message: last }
  const r = await C('bsEsims').updateOne({ _id: e._id, failPause: null }, { $set: { health: 'suspect', suspectAt: new Date(), suspectReason: 'failed_in_a_row', failPause: { at: new Date(), why, last: String(err.message || '').slice(0, 120), recheckAt: new Date(Date.now() + c.lineRecheckMin * MIN), rechecks: 0 } } })
  if (!r.modifiedCount) return
  const dv = await C('bsGwDevices').findOne({ _id: GW.deviceOf(l.iccid) }, { projection: { name: 1 } })
  incident('line_paused', { esimId: e._id, why, error: err.message })
  alert(`⏸ Line ${e._id} 📞 ${l.msisdn || '?'} on phone <b>${esc(dv?.name || GW.deviceOf(l.iccid) || '?')}</b> paused: ${why} (last: ${esc(String(err.message || '?'))}). Its waiting texts go out on the other lines; a delivery re-check runs in ${c.lineRecheckMin} min.`)
}
async function recheckPaused(c) {
  for (const e of await C('bsEsims').find({ 'failPause.recheckAt': { $lte: new Date() }, status: { $in: USABLE } }).toArray()) {
    const v = await startCheck(e, 'failures')
    await C('bsEsims').updateOne({ _id: e._id }, { $set: { 'failPause.recheckAt': new Date(Date.now() + c.lineRecheckMin * MIN), 'failPause.lastCheck': v }, $inc: { 'failPause.rechecks': 1 } })
  }
}
async function pickEsim(m, c, skipSession = false) {
  const open = openAccounts(c), onOpen = (e) => e && open.includes(e.account || firstAccount(c)), onAcc = { account: { $in: [...open, ...(open.includes(firstAccount(c)) ? [null] : [])] } } // lines of accounts that sit out (Spenza ⇄ phones) are never candidates
  if (m.esimId) { const e = await C('bsEsims').findOne({ _id: m.esimId, msisdn: { $ne: null } }); return onOpen(e) && lineRoom(e, c) ? e : null } // pinned lines keep the per-line pace too
  if (m.test) { const t = c.perOrderSims ? await dutyTester() : await C('bsEsims').findOne({ role: 'tester', ...onAcc, status: { $in: USABLE }, health: { $in: GOOD_HEALTH }, msisdn: { $ne: null } }); if (t) return !t.awaitCheck && onOpen(t) && lineRoom(t, c) ? t : null }
  // A customer reply is pinned to its session's line — never moved to another line.
  if (m.sessionId) { const ss = await C('bsSessions').findOne({ _id: m.sessionId }), e = ss && await C('bsEsims').findOne({ _id: ss.esimId, msisdn: { $ne: null } }); return e && !e.awaitCheck && USABLE.includes(e.status) && GOOD_HEALTH.includes(e.health) && onOpen(e) && lineRoom(e, c) ? e : null }
  const s = skipSession ? null : await C('bsSessions').findOne({ cid: m.cid, to: m.to, status: 'active' }, { sort: { lastActivityAt: -1 } })
  // Lines where another customer already has an open conversation with this number: a reply there couldn't be routed.
  const taken = s ? new Set() : await takenLines(m.cid, m.to)
  const ok = (e) => e && !e.awaitCheck && !taken.has(e._id) && USABLE.includes(e.status) && GOOD_HEALTH.includes(e.health) && onOpen(e) && lineRoom(e, c)
  const spent1 = (e) => c.route === 'phones' && m.campaignId && !m.test && (e?.campaignSent || 0) >= c.phoneLineBudget
  if (s) { const e = await C('bsEsims').findOne({ _id: s.esimId }); if (ok(e) && !spent1(e)) return e; if (spent1(e)) return pickEsim({ ...m, sessionId: null }, c, true); if (e && USABLE.includes(e.status) && GOOD_HEALTH.includes(e.health)) return null }
  // New conversations respect each line's daily cap (warm-up); replies inside a session stay on their line regardless.
  // Per-order eSIMs: an order's texts go only from its own lines; other texts never use a line that belongs to an order.
  const ded = c.perOrderSims && m.campaignId && !m.test ? !!(await C('bsEsims').countDocuments({ orderCampaign: m.campaignId }, { limit: 1 })) : false
  if (ded) m._ded = true
  // Phone gateway: the test line sends campaigns too (both SIMs on a single phone drain the queue instead of one sitting idle).
  // It still handles customer test sends and acts as the check peer. Other routes keep the dedicated, campaign-barred tester.
  const rolePool = c.route === 'phones' && m.campaignId && !m.test ? { role: { $ne: 'monitor' } } : SERVICE
  const pool = await C('bsEsims').find({ ...rolePool, ...onAcc, ...(ded ? { orderCampaign: m.campaignId } : c.perOrderSims ? { orderCampaign: null } : {}), status: { $in: USABLE }, health: { $in: GOOD_HEALTH }, msisdn: { $ne: null } }).sort({ 'stats.submitted': 1 }).toArray(), d = dayKey(Date.now(), c)
  const used = Object.fromEntries((await C('bsEsimDaily').find({ _id: { $in: pool.map(e => `${e._id}:${d}`) } }).toArray()).map(x => [x._id, x.n]))
  const lineFits = (e) => (used[`${e._id}:${d}`] || 0) < Math.max(lineCap(c, lineAge(e.activationDate || e.createdAt, d)), e.orderCampaign ? Math.ceil(c.textsPerSim * (1 + c.simOverflowPct / 100)) : 0)
  // Phones: least busy phone first (not sending now, fewest texts today), then its least-used line; each phone has its own daily cap.
  const devToday = c.route === 'phones' ? await phoneToday(d) : null, devOn = c.route === 'phones' ? await onlinePhones() : null
  const spentFor = (e) => c.route === 'phones' && m.campaignId && !m.test && (e.campaignSent || 0) >= c.phoneLineBudget // used-up eSIM: singles + replies only
  const held = c.route === 'phones' && m.campaignId && !m.test ? await useHold(pool, c) : new Set()
  const fits = (e) => lineFits(e) && !spentFor(e) && !e.awaitCheck && !held.has(e._id) && (!devOn || !devOf(e) || devOn.has(devOf(e))) && (!devToday || !devOf(e) || (devToday[devOf(e)] || 0) < c.phoneDeviceDailyLimit)
  if (devToday) pool.sort((x, y) => (inflightDev.has(devOf(x)) - inflightDev.has(devOf(y))) || ((devToday[devOf(x)] || 0) - (devToday[devOf(y)] || 0)) || ((used[`${x._id}:${d}`] || 0) - (used[`${y._id}:${d}`] || 0)) || ((x.stats?.submitted || 0) - (y.stats?.submitted || 0)))
  // Campaigns fall back to a shared line rather than stall (an ambiguous reply is held for admin review).
  const avoid = new Set(m.avoid || []) // a retried text goes out on another line; its failed line only if nothing else fits
  const hit = pool.find(e => ok(e) && fits(e) && !avoid.has(e._id)) || pool.find(e => ok(e) && fits(e)) || (m.campaignId && taken.size ? pool.find(e => taken.has(e._id) && USABLE.includes(e.status) && GOOD_HEALTH.includes(e.health) && onOpen(e) && lineRoom(e, c) && fits(e)) : null)
  // Admin unlimited text to a number another customer is talking to: share their line; no session, so replies stay with them.
  const shareOk = (e) => e && taken.has(e._id) && USABLE.includes(e.status) && GOOD_HEALTH.includes(e.health) && onOpen(e) && lineRoom(e, c)
  if (!hit && m.unlimited && taken.size) { const sh = pool.find(e => shareOk(e) && fits(e)); if (sh) { m._shared = true; return sh } }
  if (hit || m.campaignId || pool.length) return hit || null
  // No service line yet (always so with per-order eSIMs): a single text goes out on the (duty) tester line.
  const t = c.perOrderSims ? await dutyTester() : await C('bsEsims').findOne({ role: 'tester', ...onAcc, status: { $in: USABLE }, health: { $in: GOOD_HEALTH }, msisdn: { $ne: null } })
  if (!ok(t) && m.unlimited && shareOk(t)) { m._shared = true; return t }
  return ok(t) ? t : null
}
// A campaign's wording (all versions) for the spam watch, re-read every minute so an edit is judged again.
const mwCamps = new Map()
async function mwCampaign(id) {
  const hit = mwCamps.get(id); if (hit && Date.now() - hit.at < 60000) return hit.v
  const cp = await C('bsCampaigns').findOne({ _id: id }, { projection: { content: 1, name: 1 } })
  const text = [].concat(cp?.content || []).map(x => (typeof x === 'string' ? x : x?.text || x?.body || '')).filter(Boolean).join('\n— or —\n')
  const v = text ? { text, name: cp.name || id, hash: require('crypto').createHash('sha1').update(text).digest('hex').slice(0, 10) } : null
  if (mwCamps.size > 500) mwCamps.clear()
  mwCamps.set(id, { at: Date.now(), v })
  return v
}
async function processOne(m, c) {
  const later = (ms, extra = {}) => C('bsMessages').updateOne({ _id: m._id }, { $set: { status: 'queued', nextAt: new Date(Date.now() + ms), ...extra } })
  if (!m.system) {
    const cu = await C('bsCustomers').findOne({ _id: m.cid })
    const drop = async (status, why) => { if (m.prepaid && m.quotaDay) await unreserve(m.cid, m.quotaDay, c.countSegments ? m.segments : 1); return mark(m, status, { failureReason: why }) }
    if (cu?.status !== 'active') return drop('rejected', 'customer_suspended')
    if (await C('bsSuppression').findOne({ $or: [{ cid: m.cid }, { cid: '*' }], phone: m.to, ...BLOCKS })) return drop('rejected', 'opted_out')
    // Spam watch: a campaign is judged once (first text seen); single texts and replies one by one.
    if (!m.test && !P.dry()) {
      const cp = m.campaignId ? await mwCampaign(m.campaignId) : null
      const mw = await MW.gate({ store: C('bsHeld'), groupKey: cp ? `camp:${m.campaignId}:${cp.hash}` : `msg:${m._id}`, chatId: m.cid, where: cp ? `BulkSMS campaign “${cp.name}” [${m.campaignId}]` : 'BulkSMS single text', to: m.to, text: cp ? cp.text : m.body })
      if (mw.act === 'hold') return later(60000)
      if (mw.act === 'reject') return drop('blocked', 'content')
    }
    if (m.sessionId) { const ss = await C('bsSessions').findOne({ _id: m.sessionId }), e = ss && await C('bsEsims').findOne({ _id: ss.esimId }, { projection: { status: 1, replacedBy: 1 } }); if (!e || DEAD.includes(e.status) || e.replacedBy) return drop('failed', 'route_changed') }
    if (m.expireAt && new Date(m.expireAt) < new Date()) return drop('expired', 'too_late')
    // Quiet hours apply to campaigns only; single texts, replies and tests go out immediately.
    if (m.campaignId && !m.test && !m.sessionId) { const w = quietWait(m.to, c.quietStart, c.quietEnd); if (w) return later(w) }
  }
  const e = await pickEsim(m, c)
  if (!e && !openAccounts(c).length) { await later(0); return 'acct' } // the account's minute filled while other lanes sent: back in line, no delay
  if (!e && inflight.size) { await later(0); return 'busy' } // its line may just be mid-send on another lane: retry once one finishes
  if (!e) { await later(15000); return m.esimId || m.sessionId || m._ded ? 'starved_pinned' : 'starved' }
  const acctId = e.account || firstAccount(c)
  // Parallel senders: re-check and reserve in one synchronous step, so two lanes never take the same line or overrun a cap.
  if (!acctOpen(c, acctId)) { await later(0); return 'acct' }
  if (!lineRoom(e, c)) { await later(0); return 'busy' }
  inflight.add(e._id); if (devOf(e)) inflightDev.set(devOf(e), e._id); m._line = e._id
  win.acct[acctId] ||= []; win.acct[acctId].push(Date.now()); (win.esim[e._id] ||= []).push(Date.now())
  const n = c.countSegments ? m.segments : 1, day = m.system || m.unlimited ? null : m.quotaDay || await reserve(m.cid, n, c)
  if (!m.system && !m.unlimited && !day) { await mark(m, 'rejected', { failureReason: 'daily_allowance' }); return notifyQuotaOnce(m.cid, c) }
  await mark(m, 'submitted', { esimId: e._id, account: acctId, from: e.msisdn, quotaDay: day, submittedAt: new Date() })
  await C('bsEsims').updateOne({ _id: e._id }, { $inc: { 'stats.submitted': 1 } })
  if (!m.system) await lineLog(e, c, { n: m.sessionId ? 0 : 1, out: 1, session: m.sessionId ? 1 : 0 })
  try {
    const sr = await P.sendSms({ from: e.msisdn, to: m.to, text: m.body, key: m._id, account: acctId })
    await mark(m, 'sent', { sentAt: new Date(), providerId: sr?.providerId || null, ...((await C('bsDlr').countDocuments({}, { limit: 1 })) ? {} : { sendResp: sr?.resp || null }) }); await C('bsEsims').updateOne({ _id: e._id }, { $inc: { 'stats.sent': 1 }, ...(e.failRun || e.noSvcRun ? { $set: { failRun: 0, noSvcRun: 0 } } : {}) }); if (!m.system) await lineLog(e, c, { sent: 1 })
    if (day) await countDay(m.cid, day, 'sent')
    if (!m.system && !m._shared) await C('bsSessions').updateOne({ cid: m.cid, esimId: e._id, to: m.to }, { $set: { status: 'active', lastActivityAt: new Date(), expiresAt: new Date(Date.now() + c.sessionHours * HOUR) }, $setOnInsert: { _id: id('s'), from: e.msisdn, startedAt: new Date() } }, { upsert: true })
    if (m.campaignId) await C('bsCampaigns').updateOne({ _id: m.campaignId }, { $inc: { 'stats.sent': 1 } })
    if (m.campaignId && !m.test && !m.system && c.route === 'phones') await spendLine(e, c)
  } catch (err) {
    const retryable = ['rate', 'credit', 'auth'].includes(err.kind) || (err.kind === 'temporary' && m.attempts < 3)
    await lineFailed(e, err, c)
    if (err.kind === 'rate' && m.campaignId) await C('bsCampaigns').updateOne({ _id: m.campaignId }, { $inc: { 'stats.throttled': 1 } }).catch(() => {})
    if (retryable) { if (day && !m.prepaid) await unreserve(m.cid, day, n); await later(err.kind === 'rate' ? (err.retryAfter || 30) * 1000 : err.kind === 'temporary' ? 30000 * 2 ** m.attempts : 60000, { quotaDay: m.prepaid ? day : null, attempts: m.attempts + (err.kind === 'temporary' ? 1 : 0), lastError: err.message, ...(err.kind === 'temporary' ? { avoid: [...new Set([...(m.avoid || []), e._id])].slice(-4), ...(P.isGw(e.account) && !m.system && !m.test && !m.sessionId ? { esimId: null } : {}) } : {}) }) }
    else { await mark(m, 'failed', { failureReason: err.message, failureKind: err.kind || 'unknown', failureStatus: err.status || null }); await C('bsEsims').updateOne({ _id: e._id }, { $inc: { 'stats.failed': 1 } }); if (!m.system) await lineLog(e, c, { failed: 1 }); if (day) { if (c.refundFailed) await unreserve(m.cid, day, n, 'failed'); else await countDay(m.cid, day, 'failed') } if (m.campaignId) await C('bsCampaigns').updateOne({ _id: m.campaignId }, { $inc: { 'stats.failed': 1 } }); await C('bsReputation').insertOne({ esimId: e._id, cid: m.cid, campaignId: m.campaignId || null, deliveryStatus: 'failed', providerError: err.message, providerKind: err.kind || 'unknown', providerStatus: err.status || null, incidentType: err.status === 400 ? 'invalid_recipient' : 'provider_rejection', at: new Date() }) }
    if (err.kind === 'credit') { await setAccount(acctId, { low: true }); await creditWatch() }
    if (err.kind === 'auth') { if (c.accounts.length > 1) { await setAccount(acctId, { low: true, authFailed: err.message }); if (await once(`authfail:${acctId}:${today()}`)) alert(`🔑 Spenza ${acctLabel(acctId)} rejected our credentials (${esc(err.message)}) — its lines sit out, the other account(s) keep sending. Check the API key/secret for this account.`) } else await pause('provider_auth', err.message) }
  }
}
async function notifyQuotaOnce(cid, c) {
  const k = `${cid}:${dayKey(Date.now(), c)}`
  const r = await C('bsDaily').updateOne({ _id: k, quotaNotified: { $ne: true } }, { $set: { quotaNotified: true } })
  if (r.modifiedCount) alert(`⛔ ${cid} used up the daily SMS allowance — texts over it were not sent (resets ${nextReset(c).toISOString().slice(11, 16)} UTC). /bulklimit ${cid} to raise it.`)
}
// Prepaid texts still waiting 2 days after the start (long pause, no healthy line) expire; their allowance is returned.
// Sending is impossible right now: paused (credit, admin…) or not one usable service line on any account (e.g. an account swap).
async function outage() {
  if ((await state()).reasons?.length) return true
  return !(await C('bsEsims').countDocuments({ ...SERVICE, status: { $in: USABLE }, health: { $in: GOOD_HEALTH }, msisdn: { $ne: null } }, { limit: 1 }))
}
async function outageClock() {
  const st = await state(), down = await outage()
  if (down) { if (!st.outageSince) await C('bsConfig').updateOne({ _id: 'state' }, { $set: { outageSince: new Date() } }, { upsert: true }); return true }
  if (st.outageSince) {
    const ms = Date.now() - new Date(st.outageSince).getTime()
    const r = await C('bsMessages').updateMany({ prepaid: true, status: 'queued' }, [{ $set: { expireAt: { $add: ['$expireAt', ms] } } }])
    await C('bsConfig').updateOne({ _id: 'state' }, { $unset: { outageSince: 1 } })
    if (r.modifiedCount) alert(`▶️ Sending is possible again after ${Math.round(ms / 60000)} min — ${r.modifiedCount} queued campaign text(s) continue exactly where they stopped (their deadline moved by the same time).`)
    incident('outage_end', { minutes: Math.round(ms / 60000), resumedTexts: r.modifiedCount })
  }
  return false
}
// Phone eSIMs carry a lifetime budget of campaign texts: early warning, then "used up" → swap it; campaign texts wait for the new one.
async function spendLine(e, c) {
  const r = await C('bsEsims').findOneAndUpdate({ _id: e._id }, { $inc: { campaignSent: 1 } }, { returnDocument: 'after' })
  const n = (r && r.ok !== undefined ? r.value : r)?.campaignSent || 0
  await spentCheck({ ...e, campaignSent: n }, c)
}
// Thresholds are crossings (>=), claimed once per eSIM, so a lowered limit still alerts on the next text.
async function spentCheck(e, c) {
  const n = e.campaignSent || 0
  if (n >= c.phoneLineBudget) { if ((await C('bsEsims').updateOne({ _id: e._id, spentAt: null }, { $set: { spentAt: new Date() }, $unset: { forceBudget: '' } })).modifiedCount) await spentRemind(c, true); return }
  if (n >= c.phoneLineWarnAt && (await C('bsEsims').updateOne({ _id: e._id, warnedAt: null }, { $set: { warnedAt: new Date() } })).modifiedCount) alert(`🔶 ${await lineWho(e)} has sent ${n}/${c.phoneLineBudget} campaign texts — get its replacement eSIM ready. Campaign sending stops on it at ${c.phoneLineBudget}.`)
}
const lineWho = async (e) => { const d = devOf(e) && await C('bsGwDevices').findOne({ _id: devOf(e) }, { projection: { name: 1 } }); return `${e._id} ${e.msisdn || ''}${devOf(e) ? ` on phone ${d?.name || devOf(e)}` : ''}` }
// Admin override: a phone eSIM that missed its delivery check but still has campaign budget left keeps sending the rest of its
// budget (missed checks no longer pause it; real send failures still do). It stops on its own at the budget → a fresh eSIM is needed.
async function forceToBudget(esimId, on = true) {
  const c = await cfg(), e = await C('bsEsims').findOne({ _id: esimId })
  if (!e) return { error: `${esimId} not found.` }
  if (!P.isGw(e.account)) return { error: `${esimId} is not a phone line — the budget override only applies to phone eSIMs.` }
  if (!on) { await C('bsEsims').updateOne({ _id: esimId }, { $unset: { forceBudget: '' } }); return { ok: true, off: true } }
  if ((e.campaignSent || 0) >= c.phoneLineBudget) return { error: `${esimId} already sent its ${c.phoneLineBudget} campaign texts — put in a fresh eSIM.` }
  await C('bsEsims').updateOne({ _id: esimId }, { $set: { forceBudget: true, health: 'healthy', sendMiss: 0, recvMiss: 0, failRun: 0, noSvcRun: 0 }, $unset: { suspectAt: '', suspectReason: '', failPause: '', awaitCheck: '' } })
  const left = c.phoneLineBudget - (e.campaignSent || 0)
  alert(`▶️ ${esimId} ${e.msisdn || ''}: forced to keep sending the remaining ${left} of ${c.phoneLineBudget} campaign texts despite its failed check. It stops on its own at ${c.phoneLineBudget} — put in a fresh eSIM then. /bulkforce ${esimId} off cancels.`)
  incident('line_forced', { esimId, left })
  return { ok: true, left }
}
// Genuine round-trip proof the line is alive in the last liveProofMin: a REAL reply was received on it (someone we texted
// answered → the line both delivered and received). Sending texts OUT is NOT proof — the gateway accepting a message says
// nothing about delivery or the receive path, which is exactly what a line check tests. So only a received reply counts.
async function recentlyLive(e, c) {
  if (!e || !e.msisdn) return false
  const since = new Date(Date.now() - (c.liveProofMin ?? 8) * MIN)
  return !!(await C('bsMessages').findOne({ esimId: e._id, direction: 'in', createdAt: { $gt: since } }, { projection: { _id: 1 } }))
}
// Used-up phone eSIMs still in the phone (they keep single texts + replies), with the campaign texts waiting for a fresh line.
// The test line sends campaigns too now, so it is included here (only a monitor line is excluded) — a used-up test line must also raise the swap reminder.
async function spentLines(c) {
  if (c.route !== 'phones') return []
  return C('bsEsims').find({ account: GW.ID, role: { $ne: 'monitor' }, status: { $in: USABLE }, campaignSent: { $gte: c.phoneLineBudget } }).toArray()
}
// While no phone line can carry campaign texts (eSIM used up, phone offline, all full today), their deadlines move forward by the waiting time (like an outage), so nothing
// expires during the wait or right after the new eSIM joins.
// Phones that can send right now (approved, not paused, seen in the last few minutes).
const onlinePhones = async () => new Set((await C('bsGwDevices').find({ removed: { $ne: true } }).toArray()).filter(GW.online).map(d => d._id))
// Mongo filter: non-phone lines, or phone lines whose phone is online now.
async function onlineLineQ() {
  const on = [...await onlinePhones()].map(x => String(x).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  return { $or: [{ account: { $ne: GW.ID } }, on.length ? { iccid: { $regex: `^gw-(${on.join('|')})-` } } : { _id: null }] }
}
// Lines that can really carry campaign texts now: not used up, healthy, phone online, room left today on the line and its phone.
// On a phone gateway the test line sends campaigns too (only the monitor is excluded), so a 2-SIM phone uses both SIMs.
async function freshSenders(c) {
  const on = await onlinePhones(), d = dayKey(Date.now(), c), dev = await phoneToday(d)
  const lines = (await C('bsEsims').find({ account: GW.ID, role: { $ne: 'monitor' }, status: { $in: USABLE }, health: { $in: GOOD_HEALTH }, msisdn: { $ne: null }, campaignSent: { $not: { $gte: c.phoneLineBudget } }, awaitCheck: { $ne: true } }).toArray()).filter(e => on.has(devOf(e)) && (dev[devOf(e)] || 0) < c.phoneDeviceDailyLimit)
  const used = Object.fromEntries((await C('bsEsimDaily').find({ _id: { $in: lines.map(e => `${e._id}:${d}`) } }).toArray()).map(x => [x._id, x.n || 0]))
  return lines.filter(e => (used[`${e._id}:${d}`] || 0) < lineCap(c, lineAge(e.activationDate || e.createdAt, d)))
}
// Phone back after being offline: its lines must pass a delivery check before they send again; texts wait (deadlines held).
const phoneLines = (devId) => C('bsEsims').find({ account: GW.ID, status: { $in: USABLE }, msisdn: { $ne: null }, iccid: { $regex: `^gw-${String(devId).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-` } }).toArray()
async function phoneBack(d) {
  for (const e of await phoneLines(d._id)) {
    // Checks start after reconnectSettleSec (awaitRetry): a text sent the moment the phone is back is often lost while the radio re-registers.
    await C('bsEsims').updateOne({ _id: e._id }, { $set: { awaitCheck: true, awaitSince: new Date(), reconnectMiss: 0 } })
  }
}
// A reconnect check that missed or was voided is simply re-run while the line still waits.
async function awaitRetry(c) {
  const settled = new Date(Date.now() - (c.reconnectSettleSec ?? 90) * 1000)
  for (const e of await C('bsEsims').find({ account: GW.ID, awaitCheck: true, status: { $in: USABLE }, $or: [{ awaitSince: { $lte: settled } }, { awaitSince: null }] }).toArray()) {
    if (await C('bsTests').findOne({ esimId: e._id, type: 'check', result: 'pending' })) continue
    if ((e.reconnectMiss || 0) >= 3 && await C('bsTests').findOne({ esimId: e._id, type: 'check', kind: 'reconnect', at: { $gt: new Date(Date.now() - 15 * MIN) } })) continue // back off
    if (!(await onlinePhones()).has(devOf(e))) continue
    if (await startCheck(e, 'reconnect') === 'no_peer') await C('bsEsims').updateOne({ _id: e._id }, { $set: { awaitCheck: null } })
  }
}
async function holdSpent(c) {
  // Limit raised again: lines back under it lose their used-up / warned marks, so the next crossing alerts at once.
  if (c.route === 'phones') { await C('bsEsims').updateMany({ account: GW.ID, spentAt: { $ne: null }, campaignSent: { $lt: c.phoneLineBudget } }, { $set: { spentAt: null } }); await C('bsEsims').updateMany({ account: GW.ID, warnedAt: { $ne: null }, campaignSent: { $lt: c.phoneLineWarnAt } }, { $set: { warnedAt: null } }) }
  const st = await C('bsConfig').findOne({ _id: 'spentHold' }), wait = c.route === 'phones' && !(await freshSenders(c)).length // used up, phone offline / no internet, or all full today
  if (!wait) {
    if (!st?.at) return null
    await C('bsConfig').updateOne({ _id: 'spentHold' }, { $unset: { at: 1 } })
    // Campaigns were on hold (eSIM used up, line unhealthy, phone offline or all full) and a line can send again: tell the admin.
    const waiting = await C('bsMessages').countDocuments({ direction: 'out', status: 'queued', campaignId: { $ne: null }, test: { $ne: true } })
    if (waiting) { const fr = await freshSenders(c), camps = await C('bsCampaigns').countDocuments({ status: 'running' }); alert(`▶️ BulkSMS sending resumed after ${ago(st.at).replace(/ ago$/, '')} on hold — ${fr.length} line(s) sending (${fr.map(e => `${e._id} ${e.msisdn}`).join(', ')}). ${waiting} campaign text(s) still to go${camps ? ` across ${camps} running campaign(s)` : ''}. The texts continue where they stopped.`) }
    return null
  }
  const nowD = new Date(), ms = st?.at ? nowD - new Date(st.at) : 0
  await C('bsConfig').updateOne({ _id: 'spentHold' }, { $set: { at: nowD } }, { upsert: true })
  if (ms > 0) await C('bsMessages').updateMany({ prepaid: true, status: 'queued', campaignId: { $ne: null } }, [{ $set: { expireAt: { $add: ['$expireAt', ms] } } }])
}
async function spentRemind(c, now = false) {
  const lines = await spentLines(c); if (!lines.length) return
  // Over a lowered limit (never stamped): it counts as just used up → the 🛑 alert goes out now.
  for (const e of lines) if (!e.spentAt && (await C('bsEsims').updateOne({ _id: e._id, spentAt: null }, { $set: { spentAt: new Date() } })).modifiedCount) { e.spentAt = new Date(); now = true }
  if (!now) {
    if (!c.spentRemind) return
    try { const r = await C('bsConfig').updateOne({ _id: 'spentRemind', $or: [{ at: { $lt: new Date(Date.now() - c.spentRemindMin * MIN) } }, { at: null }] }, { $set: { at: new Date() } }, { upsert: true }); if (!r.modifiedCount && !r.upsertedCount) return } catch (err) { if (err.code === 11000) return; throw err }
  } else await C('bsConfig').updateOne({ _id: 'spentRemind' }, { $set: { at: new Date() } }, { upsert: true })
  const fresh = (await freshSenders(c)).length
  const waiting = await C('bsMessages').countDocuments({ direction: 'out', status: 'queued', campaignId: { $ne: null }, test: { $ne: true } })
  const who = []; for (const e of lines) who.push(`${await lineWho(e)} · ${e.campaignSent}/${c.phoneLineBudget} sent${e.spentAt ? ` · used up ${ago(e.spentAt)}` : ''}`)
  alert(`${now ? '🛑' : '⏰'} Replace eSIM: ${who.join('; ')}.\nIt no longer sends campaign texts (single texts and replies still work). ${waiting} campaign text(s) waiting${fresh ? ` · ${fresh} fresh line(s) sending` : ' · no fresh line can send now (used up, phone offline or full for today) — campaigns are on hold'}.\nSwap in the new eSIM on the phone: it is checked and joins automatically, and the waiting texts resume.${c.spentRemind ? `\nReminder every ${c.spentRemindMin} min · /bulkremind off to stop.` : ''}`)
}
// No service line can carry campaign texts right now and it is NOT because they are used up (that is spentRemind's job): the
// service line stopped passing its delivery check / went unhealthy, or every phone is offline. The waiting campaign texts are held
// (deadlines pushed by holdSpent), the admin is alerted and reminded every spentRemindMin, and sending resumes by itself once a
// healthy line joins. Mutually exclusive with spentRemind so the admin never gets both for the same outage.
async function noSenderRemind(c) {
  if (c.route !== 'phones') return
  const spent = (await spentLines(c)).length, fresh = (await freshSenders(c)).length
  const waiting = await C('bsMessages').countDocuments({ direction: 'out', status: 'queued', campaignId: { $ne: null }, test: { $ne: true } })
  if (spent || fresh || !waiting) {
    const st = await C('bsConfig').findOne({ _id: 'noSenderRemind' })
    if (st?.at) {
      await C('bsConfig').updateOne({ _id: 'noSenderRemind' }, { $unset: { at: 1 } })
      // Campaigns were on hold and a line can send again: tell the admin it is ongoing and how much is left.
      // (the "sending resumed" alert comes from holdSpent, which covers every kind of hold)
    }
    return
  }
  const first = !(await C('bsConfig').findOne({ _id: 'noSenderRemind', at: { $ne: null } }))
  if (!first && !c.spentRemind) return // reminders off: only the first alert of an incident
  try { const r = await C('bsConfig').updateOne({ _id: 'noSenderRemind', $or: [{ at: { $lt: new Date(Date.now() - c.spentRemindMin * MIN) } }, { at: null }] }, { $set: { at: new Date() } }, { upsert: true }); if (!r.modifiedCount && !r.upsertedCount) return } catch (err) { if (err.code === 11000) return; throw err }
  const svc = await C('bsEsims').find({ account: GW.ID, role: { $ne: 'monitor' }, status: { $in: USABLE }, msisdn: { $ne: null } }).toArray()
  const why = svc.length ? 'the sending line stopped passing its delivery check (unhealthy or its phone is offline)' : 'no sending line is available'
  alert(`🛑 Campaign sending on hold — ${why}. ${waiting} campaign text(s) waiting. Single texts and replies still work.\nAdd or swap in a new eSIM on the phone: it is delivery-checked and joins automatically, and the waiting texts resume where they stopped.${c.spentRemind ? `\nReminder every ${c.spentRemindMin} min · /bulkremind off to stop.` : ''}`)
  incident('campaigns_on_hold', { waiting, service: svc.map(e => e._id) })
}
async function expireStale(c) {
  const down = await outageClock()
  // A send cut off by a restart/deploy (no result after 10 min) goes out again: Spenza's Idempotency-Key (message id) stops a double send.
  const cut = new Date(Date.now() - 10 * MIN)
  const r0 = await C('bsMessages').updateMany({ direction: 'out', $or: [{ status: 'submitted', submittedAt: { $lt: cut } }, { status: 'processing', processingAt: { $lt: cut } }] }, { $set: { status: 'queued', nextAt: new Date() }, $push: { history: { s: 'queued', at: new Date(), r: 'send_interrupted' } } })
  if (r0.modifiedCount) S.log(`[BulkESIM] ${r0.modifiedCount} interrupted send(s) re-queued`)
  // 'processing'/'submitted' left behind by a crash: outcome unknown, counted as failed so the customer is refunded.
  for (const m of await C('bsMessages').find({ prepaid: true, status: { $in: down ? ['processing', 'submitted'] : ['queued', 'processing', 'submitted'] }, expireAt: { $lt: new Date() } }).limit(2000).toArray()) {
    const r = await C('bsMessages').updateOne({ _id: m._id, status: m.status }, { $set: { status: m.status === 'queued' ? 'expired' : 'failed', failureReason: m.status === 'queued' ? 'too_late' : 'stuck_unknown' } })
    if (r.modifiedCount && m.quotaDay) await unreserve(m.cid, m.quotaDay, c.countSegments ? m.segments : 1)
  }
}
// Paid campaign done: SMS parts that failed or never went out go back to the wallet.
// A text that failed because the NUMBER is bad (provider "invalid recipient", HTTP 400) — a landline, VoIP or non-existent number.
// Cleaning these out is exactly what paid validation does, so it is only refunded when the customer paid for validation; without
// it, the customer keeps the cost of their own bad numbers (our own failures — line down, rate, expired, opt-out — are still refunded).
const BAD_NUMBER = { status: 'failed', $or: [{ failureStatus: 400 }, { failureKind: 'invalid' }, { failureReason: /invalid (recipient|number|destination|msisdn)|not a valid|unroutable|no route to/i }] }
const paidValidation = (cp) => (cp.valFee || 0) > 0 || !!cp.validatedAt
async function refundUnsent(cp) {
  const b = await C('bsBookings').findOne({ _id: cp.bookingId }); if (!b || b.paymentStatus !== 'paid' || b.refundedUnsent != null) return
  const match = { campaignId: cp._id, test: { $ne: true }, direction: 'out', status: { $in: ['failed', 'rejected', 'expired'] } }
  if (!paidValidation(cp)) match.$nor = [BAD_NUMBER] // no paid validation → the customer's own invalid numbers are not refunded
  const [g] = await C('bsMessages').aggregate([{ $match: match }, { $group: { _id: null, parts: { $sum: '$segments' } } }]).toArray()
  const [bad] = paidValidation(cp) ? [] : await C('bsMessages').aggregate([{ $match: { campaignId: cp._id, test: { $ne: true }, direction: 'out', ...BAD_NUMBER } }, { $group: { _id: null, n: { $sum: 1 }, parts: { $sum: '$segments' } } }]).toArray()
  const sentAny = await C('bsMessages').countDocuments({ campaignId: cp._id, test: { $ne: true }, direction: 'out', status: { $in: ['sent', 'delivered'] } }, { limit: 1 })
  const parts = Math.min(g?.parts || 0, b.volume), fee = !sentAny && b.replyFee ? b.replyFee : 0, amount = Math.round((parts * (b.unitPrice ?? b.price / b.volume) + fee) * 100) / 100
  const r = await C('bsBookings').updateOne({ _id: b._id, refundedUnsent: null }, { $set: { refundedUnsent: amount, refundedParts: parts, refundedReplyFee: fee, ...(bad?.n ? { badNumbersNotRefunded: bad.n } : {}) } })
  if (r.modifiedCount) {
    if (amount > 0) { await notify(cp.cid, 'refund', 'n_refund_unsent', [cp.name, parts, amount], { amount, bookingId: b._id, campaignId: cp._id, silent: true }); alert(`↩️ ${cp.cid} “${cp.name}” [${cp._id}]: ${parts} SMS failed or couldn’t be sent — $${amount} refunded to the customer’s wallet.`) }
    if (bad?.n) alert(`ℹ️ “${cp.name}” [${cp._id}]: ${bad.n} text(s) failed on invalid numbers (landline/VoIP/non-existent) — NOT refunded (no paid validation). Paid validation would have removed and refunded these up front.`)
  }
  return r.modifiedCount ? amount : 0
}
// A restart between "campaign completed" and its booking update left the booking 'processing' forever: close those.
async function healBookings() {
  for (const b of await C('bsBookings').find({ status: { $in: ['scheduled', 'processing'] }, campaignId: { $ne: null } }, { projection: { campaignId: 1 } }).toArray()) {
    const cp = await C('bsCampaigns').findOne({ _id: b.campaignId, status: 'completed' }, { projection: { completedAt: 1 } })
    if (cp) await setBooking(b._id, 'completed', { note: 'closed: campaign already completed', completedAt: cp.completedAt || new Date() })
  }
}
// Campaign has texts due now but nothing went out for stallMin while lines look able to send (a hold with no line is
// reported by the hold alerts instead): tell the admin once, and again when it moves.
async function stallWatch(cp, c) {
  const last = await C('bsMessages').findOne({ campaignId: cp._id, test: false, submittedAt: { $ne: null } }, { sort: { submittedAt: -1 }, projection: { submittedAt: 1 } })
  const quietFor = Date.now() - new Date(last?.submittedAt || cp.startedAt || Date.now()).getTime()
  if (cp.stallAt) { if (last?.submittedAt && new Date(last.submittedAt) > new Date(cp.stallAt)) { await C('bsCampaigns').updateOne({ _id: cp._id }, { $unset: { stallAt: '' } }); alert(`▶️ “${cp.name}” [${cp._id}] is sending again.`) } return }
  if (quietFor < (c.stallMin ?? 20) * MIN) return
  const due = await C('bsMessages').countDocuments({ campaignId: cp._id, test: false, status: 'queued', nextAt: { $lte: new Date() } })
  if (!due) return // waiting on purpose (recipients' quiet hours, schedule, pacing)
  const fr = c.route === 'phones' ? await freshSenders(c) : null
  if (fr && !fr.length) return // on hold: the hold alerts (Replace eSIM / sending on hold) already tell the admin
  if (!(await C('bsCampaigns').updateOne({ _id: cp._id, stallAt: null }, { $set: { stallAt: new Date() } })).modifiedCount) return
  alert(`⚠️ “${cp.name}” [${cp._id}] has sent nothing for ${Math.round(quietFor / MIN)} min — ${due} text(s) due now${fr ? `, ${fr.length} line(s) look ready (${fr.map(e => `${e._id} ${e.msisdn}`).join(', ')})` : ''}. Check /bulk (line checks, daily caps, phone connection).`)
  incident('campaign_stalled', { campaignId: cp._id, due })
}
async function finishCampaigns() {
  const c0 = await cfg()
  await expireStale(c0)
  await healBookings()
  for (const cp of await C('bsCampaigns').find({ status: { $in: ['scheduled', 'running'] } }).toArray()) {
    const open = await C('bsMessages').countDocuments({ campaignId: cp._id, test: false, status: { $in: ['queued', 'processing', 'submitted'] } })
    const started = await C('bsMessages').countDocuments({ campaignId: cp._id, test: false, status: { $ne: 'queued' } })
    if (cp.status === 'scheduled' && started) { await C('bsCampaigns').updateOne({ _id: cp._id }, { $set: { status: 'running' } }); await setBooking(cp.bookingId, 'processing') }
    // Tell the customer (and admin) the MOMENT sending really begins — the first SIM picked up a queued text. Fires once for
    // both "send now" and scheduled campaigns (deduped by startNotifiedAt); the customer is never shown the word "queued".
    if (started && !cp.startNotifiedAt && (await C('bsCampaigns').updateOne({ _id: cp._id, startNotifiedAt: { $in: [null, undefined] } }, { $set: { startNotifiedAt: new Date(), ...(cp.startedAt ? {} : { startedAt: new Date() }) } })).modifiedCount) {
      cp.startedAt = cp.startedAt || new Date()
      await notify(cp.cid, 'campaign', 'n_started', [cp.name, new Date().toISOString()], { campaignId: cp._id })
      alert(`📣 <b>Campaign started</b>\n👤 ${await userTag(cp.cid)} (${cp.cid})\n📋 ${cp.name}\n🆔 <code>${cp._id}</code>\n📊 ${cp.total || cp.parts || '?'} SMS`)
      // Large campaign vs phone-eSIM budget: warn the admin up front how many eSIM swaps it will take (each SIM sends phoneLineBudget, then is swapped).
      if (c0.route === 'phones') { const ls = await C('bsEsims').find({ account: GW.ID, role: { $ne: 'monitor' }, status: { $in: USABLE }, msisdn: { $ne: null } }).toArray(); const left = ls.reduce((s, e) => s + Math.max(0, c0.phoneLineBudget - (e.campaignSent || 0)), 0); const size = cp.total || cp.parts || cp.stats?.queued || open; if (size > left) alert(`📦 Heads-up: “${cp.name}” [${cp._id}] is ${size} SMS, but the eSIMs now in the phones can send ${left} more before hitting their ${c0.phoneLineBudget}-text budgets. It will send ${left}, then pause for about ${Math.ceil((size - left) / c0.phoneLineBudget)} fresh eSIM swap(s) — keep spares ready. Waiting texts don't expire; sending resumes automatically after each swap. /bulk shows every line's budget.`) }
    }
    if (open && !cp.lateNotified && cp.scheduledAt && Date.now() - new Date(cp.scheduledAt).getTime() > 2 * HOUR && started < (cp.stats?.queued || 0) / 2) { const r = await C('bsCampaigns').updateOne({ _id: cp._id, lateNotified: { $ne: true } }, { $set: { lateNotified: true } }); if (r.modifiedCount) alert(`⏳ ${cp.cid} “${cp.name}” [${cp._id}] is running behind: ${cp.stats?.sent || 0} of ${cp.stats?.queued || 0} texts out 2 h after its start. Check lines / balance (/bulk).`) }
    // Progress milestones to the customer at 25/50/75% with an ETA (once each; completion is handled below).
    if (started && open) {
      const total = await C('bsMessages').countDocuments({ campaignId: cp._id, test: false, direction: 'out' })
      const sentN = await C('bsMessages').countDocuments({ campaignId: cp._id, test: false, direction: 'out', status: { $in: ['sent', 'delivered'] } })
      if (total > 0) {
        const pct = Math.floor((sentN / total) * 100)
        const hit = [25, 50, 75].filter(m => pct >= m && !(cp.progressNotified || []).includes(m))
        if (hit.length && (await C('bsCampaigns').updateOne({ _id: cp._id }, { $addToSet: { progressNotified: { $each: hit } } })).modifiedCount) {
          const eta = etaLeft(total, sentN, total)
          await notify(cp.cid, 'campaign', 'n_progress', [cp.name, Math.max(...hit), sentN, total, eta, cp.startedAt ? new Date(cp.startedAt).toISOString() : null], { campaignId: cp._id })
          const fr = c0.route === 'phones' ? await freshSenders(c0) : null
          alert(`📈 “${cp.name}” [${cp._id}] ${Math.max(...hit)}% — ${sentN}/${total} sent${eta ? ` · about ${eta} to go` : ''}${fr ? ` · ${fr.length} line(s) sending${fr.length ? ` (${fr.map(e => `${e._id} ${e.campaignSent || 0}/${c0.phoneLineBudget}`).join(', ')})` : ''}` : ''}`)
        }
      }
    }
    if (started && open) await stallWatch(cp, c0)
    if (started && !open) { await C('bsCampaigns').updateOne({ _id: cp._id }, { $set: { status: 'completed', completedAt: new Date() } }); await setBooking(cp.bookingId, 'completed'); await orders.rest(cp._id, await cfg()); const refunded = await refundUnsent(cp), r = await report(cp._id); const sb = await skipBreakdown((await C('bsCampaigns').findOne({ _id: cp._id }, { projection: { skipped: 1 } }))?.skipped || []), allReplies = r.replies + (r.kept || 0); if (cp.valRemoved) await notify(cp.cid, 'campaign', 'n_saved', [cp.valRemoved, cp.valSaved || 0, cp.valFee || 0], { campaignId: cp._id }); await notify(cp.cid, 'campaign', 'n_done', [cp.name, r.sent, r.failed, r.rejected + (r.blocked || 0), allReplies, r.skipped, refunded || 0, sb.landline], { campaignId: cp._id }); await nextSteps(cp); alert(`✅ <b>Campaign completed</b>\n👤 ${await userTag(cp.cid)} (${cp.cid})\n📋 ${cp.name}\n🆔 <code>${cp._id}</code>\n📥 ${r.sent + r.failed + r.rejected + (r.blocked || 0) + r.skipped} numbers${r.skipped ? ` · 🚫 ${r.skipped} skipped (${[['landline', 'landlines'], ['voip', 'VoIP'], ['invalid', 'invalid'], ['other', 'other']].filter(([k]) => sb[k]).map(([k, l]) => `${sb[k]} ${l}`).join(', ')})` : ''}\n📊 ${r.sent} sent · ${r.failed} failed · ${allReplies} replies${r.kept ? ` (${r.kept} not forwarded — replies off)` : ''} · ⛔ ${r.optOuts} opt-outs${cp.valRemoved ? `\n✅ validation removed ${cp.valRemoved} numbers · saved the customer $${cp.valSaved || 0}` : ''}\n💵 cost $${r.cost}${r.costPerReply != null ? ` · $${r.costPerReply}/reply` : ''}${refunded ? `\n↩️ $${refunded} refunded` : ''}`); const total = r.sent + r.failed + r.rejected + (r.blocked || 0); if (!(cp.blockedVersions || []).length && !r.blocked && total && r.sent / total >= CHANNEL_MIN_RATE) await C('bsNotify').insertOne({ brand: 'Nomadly', type: 'channel_campaign', campaign: { id: String(cp._id), sent: r.sent, total: r.sent + r.failed + r.rejected + (r.blocked || 0), replies: allReplies, numbers: r.sent + r.failed + r.rejected + (r.blocked || 0) }, sent: false, at: new Date() }).catch(() => {}); await C('bsReviews').insertOne({ _id: `cpr_${cp._id}`, kind: 'campaign', cid: cp.cid, campaignId: cp._id, name: cp.name, status: 'waiting', at: new Date(), dueAt: new Date() }).catch(() => {}) }
  }
}
// Spenza tells each account's real SMS limit in X-RateLimit-* headers: adopt a changed limit as that account's rate (so capacity,
// bookings and the planner follow it). Returns true when every account's window is exhausted → the worker waits instead of hitting 429s.
async function paceByHeaders(c) {
  let seen = 0, exhausted = 0
  for (const a of c.accounts) {
    const rl = P.smsRate(a.id); if (rl.limit == null || Date.now() - rl.at > 2 * MIN) continue
    seen++
    if (c.platformPerMinAuto && rl.limit > 0 && rl.limit !== a.limitPerMin) { await setAccount(a.id, { perMin: rl.limit }); alert(`📶 Spenza ${acctLabel(a.id)} SMS rate limit is ${rl.limit}/min (was ${a.perMin}) — capacity, bookings and the planner now follow it.`); audit('rate_limit_adopted', { account: a.id, from: a.perMin, to: rl.limit }) }
    if (headersExhausted(a.id)) exhausted++
  }
  return seen > 0 && exhausted === c.accounts.length
}
let busy = false
async function tick() {
  if (busy || process.env.BULK_ESIM_WORKER === 'false' || !(await leader())) return
  busy = true
  try {
    let c = await cfg(); const st = await state(), platformToday = await C('bsMessages').countDocuments({ direction: 'out', submittedAt: { $gte: new Date(new Date().toISOString().slice(0, 10)) } })
    // provider_credit only blocks provisioning — existing service lines keep sending
    const sendReasons = (st.reasons || []).filter(r => r !== 'provider_credit')
    if (sendReasons.length || c.emergencyStop || platformToday >= c.platformDailyLimit) return
    if (await paceByHeaders(c)) return
    c = await cfg(); let pinned = 0
    // Single texts never wait for quiet hours: release any long deferral (e.g. set by an older worker during a rolling deploy).
    await C('bsMessages').updateMany({ status: 'queued', direction: 'out', campaignId: null, sessionId: null, system: { $ne: true }, nextAt: { $gt: new Date(Date.now() + 10 * MIN) } }, { $set: { nextAt: new Date() } })
    // Fair share: system/test/single texts first, then due campaigns in rotation — every order starts on time, none waits behind another.
    const base = () => ({ status: 'queued', direction: 'out', nextAt: { $lte: new Date() } })
    const take = (q) => C('bsMessages').findOneAndUpdate(q, { $set: { status: 'processing', processingAt: new Date() } }, { sort: { priority: -1, nextAt: 1 }, returnDocument: 'after' }).then(r => (r?.value !== undefined ? r.value : r))
    let camps = null, rr = 0, stop = false
    const claim = async () => {
      const hi = await take({ ...base(), priority: { $gt: 0 } }); if (hi) return hi
      if (!camps) camps = await C('bsMessages').distinct('campaignId', base())
      while (camps.length) { const i = rr++ % camps.length, m = await take({ ...base(), campaignId: camps[i] }); if (m) return m; camps.splice(i, 1) }
      return null
    }
    const lane = async () => {
      let busy = 0
      while (!stop && openAccounts(c).length) {
        const m = await claim(); if (!m) break
        let res; try { res = await processOne(m, c) } finally { if (m._line) release(m._line) }
        if (res === 'busy') { if (++busy > 40 || !inflight.size) break; await new Promise(r => { let done = false; const w = () => { if (done) return; done = true; const i = freed.indexOf(w); if (i >= 0) freed.splice(i, 1); r() }; freed.push(w); setTimeout(w, 2000) }); continue } // wait for a line to free (woken one-at-a-time by release), 2 s fallback
        busy = 0
        if (res === 'acct') break
        // A campaign with no free line steps aside for this tick; the others keep going.
        if ((res === 'starved' || res === 'starved_pinned') && m.campaignId) { if (camps) camps = camps.filter(x => x !== m.campaignId); continue }
        if (res === 'starved') break // no line can take a new conversation → wait for the next tick
        if (res === 'starved_pinned' && ++pinned > 50) { stop = true; break } // texts pinned to a throttled line: don't spin on them
        if ((await state()).reasons?.length || !(await leader())) { stop = true; break } // lease renewed per text: no second worker starts while we send
      }
    }
    await Promise.all(Array.from({ length: c.route === 'phones' ? Math.max(1, await GW.onlineLineCount()) : Math.max(1, Number(c.sendLanes) || 1) }, lane)) // phones: one sender per online line
  } catch (e) { S.log(`[BulkESIM] tick: ${e.message}`) } finally { busy = false }
}

// ---------- inbound ----------
const DEAD_LINE = ['retired', 'failed', 'replaced', 'cancelled', 'released', 'provision_failed']
async function onWebhook(raw, headers, body, { verified = false } = {}) {
  if (!P.dry() && !verified) { const secrets = [...(await C('bsAccounts').find({ 'webhook.signingSecret': { $ne: null } }).toArray()).map(a => a.webhook.signingSecret), (await C('bsConfig').findOne({ _id: 'webhook' }))?.signingSecret].filter(Boolean); if (!secrets.some(s => P.verify(raw, headers['x-spenza-signature'], headers['x-spenza-timestamp'], s))) { const pi = (() => { try { return P.parseInbound(body) || {} } catch { return {} } })(), line = pi.to ? await C('bsEsims').findOne({ msisdn: pi.to }, { projection: { status: 1, account: 1 } }) : null; S.log(`[BulkESIM] webhook signature rejected (to ${pi.to ? `…${String(pi.to).slice(-4)}` : '?'}, line ${line?._id || 'unknown'} ${line?.status || ''})`); if (line && DEAD_LINE.includes(line.status)) return { status: 401 } /* retired line on an old account: ignore */; if (await once(`sigfail:${new Date().toISOString().slice(0, 13)}`)) { const fixed = process.env.SELF_URL ? await registerWebhook(process.env.SELF_URL).then(() => true).catch(() => false) : false; alert(fixed ? `⚠️ Incoming texts were rejected (Spenza's signature didn't match our stored secret) — the webhook was re-registered automatically with a fresh secret. Texts sent while it was broken are not re-delivered.` : `🚨 Incoming texts are being REJECTED: Spenza's signature doesn't match our stored secret (${secrets.length} on file), and automatic re-registration failed. Run /bulkwebhook.`) }; return { status: 401 } } }
  const x = P.parseInbound(body); if (x.event === 'webhook.test' || x.direction !== 'inbound' || !x.text) return { status: 200 }
  const key = x.providerId || crypto.createHash('sha1').update(`${x.from}|${x.to}|${x.text}|${Math.floor(Date.now() / MIN)}`).digest('hex')
  try { await C('bsWebhooks').insertOne({ _id: key, eventType: 'incoming-sms', providerMessageId: x.providerId, payload: body, status: 'received', at: new Date() }) } catch (e) { if (e.code === 11000) return { status: 200 }; throw e }
  const isStop = STOP.test(kw(x.text)), isHelp = HELP.test(kw(x.text))
  // STOP blocks the number for every customer, even when the line or the reply can't be matched.
  const lastOut = isStop ? await C('bsMessages').findOne({ to: x.from, direction: 'out', campaignId: { $ne: null } }, { sort: { sentAt: -1 }, projection: { campaignId: 1 } }) : null
  const newStop = isStop && (await C('bsSuppression').updateOne({ cid: '*', phone: x.from }, { $setOnInsert: { reason: 'STOP', source: 'inbound', line: x.to, campaignId: lastOut?.campaignId || null, at: new Date() } }, { upsert: true })).upsertedCount
  const e = await C('bsEsims').findOne({ msisdn: x.to, status: { $ne: 'replaced' } })
  if (!e) { await C('bsWebhooks').updateOne({ _id: key }, { $set: { status: 'unmatched_number' } }); return { status: 200 } }
  const peer = await C('bsEsims').findOne({ msisdn: x.from }, { sort: { status: 1 } })
  if (peer) {
    // Line-check round-trip between two of our own lines. Content is natural/varied; the only key is the 6-hex code, matched by DB state.
    // A number can have several records (an old replaced/failed one + the live one) → match the test against ALL of them.
    const ids = async (num) => (await C('bsEsims').find({ msisdn: num }, { projection: { _id: 1 } }).toArray()).map(r => r._id)
    const [toIds, fromIds] = await Promise.all([ids(x.to), ids(x.from)])
    let handled = false
    for (const code of checkCodes(x.text)) {
      // Return leg: the receiving line (e) was the one under test → the loop is complete, check passed.
      const back = await C('bsTests').findOneAndUpdate({ type: 'check', code, esimId: { $in: toIds }, result: 'pending' }, { $set: { 'legs.back': true, result: 'passed', at2: new Date() } }, { returnDocument: 'after' })
      const bt = back?.value !== undefined ? back.value : back
      if (bt) { handled = true; await checkPassed((await C('bsEsims').findOne({ _id: bt.esimId })) || e, bt); break }
      // First leg: the sending line (peer) is the one under test → it arrived, so answer naturally to prove this line can receive too.
      const out = await C('bsTests').findOneAndUpdate({ type: 'check', code, esimId: { $in: fromIds }, result: 'pending' }, { $set: { 'legs.out': true } })
      const ot = out?.value !== undefined ? out.value : out
      if (ot) {
        handled = true
        if (ot.recvOnly) {
          // The partner can only receive (send-dead): its arrival alone proves the tested line can send. Pass now — no reply is
          // expected back, and the dead partner is not scored and not rejoined to the pool.
          await C('bsTests').updateOne({ _id: ot._id }, { $set: { result: 'passed', soloPass: true, at2: new Date() } })
          await checkPassed((await C('bsEsims').findOne({ _id: ot.esimId })) || e, { ...ot, result: 'passed', 'legs': { ...ot.legs, out: true } })
        } else {
          await C('bsMessages').insertOne(msgDoc({ cid: 'system:health', to: x.from, body: checkText(code, 'reply'), priority: 2, esimId: ot.peer || e._id, system: true }))
        }
        break
      }
    }
    await C('bsWebhooks').updateOne({ _id: key }, { $set: { status: handled ? 'health_test' : 'health_noise' } }); return { status: 200 }
  }
  const helpOnce = isHelp && (await C('bsConfig').updateOne({ _id: `help:${x.from}:${new Date().toISOString().slice(0, 10)}` }, { $setOnInsert: { at: new Date() } }, { upsert: true })).upsertedCount
  if (helpOnce && !newStop) await C('bsMessages').insertOne(msgDoc({ cid: 'system:compliance', to: x.from, body: 'Business text messages sent via CloudIVR. Reply STOP to opt out. Msg & data rates may apply.', esimId: e._id, priority: 2, system: true }))
  const sess = await C('bsSessions').find({ esimId: e._id, to: x.from, status: 'active', expiresAt: { $gt: new Date() } }).sort({ lastActivityAt: -1 }).toArray()
  const owners = [...new Set(sess.map(s => s.cid))]
  if (owners.length !== 1) { await C('bsMessages').insertOne({ _id: id('m'), cid: null, esimId: e._id, from: x.from, to: x.to, body: x.text, direction: 'in', status: owners.length ? 'review' : 'unrouted', providerMessageId: x.providerId, createdAt: new Date() }); if (owners.length) { incident('ambiguous_inbound', { esimId: e._id, from: x.from, owners }); alert(`❓ Reply from ${x.from} to ${e._id} ${e.msisdn || ''} matches ${owners.length} customers (${owners.join(', ')}) — held for review, not forwarded.\nText: “${String(x.text || '').slice(0, 300)}”`) } await C('bsWebhooks').updateOne({ _id: key }, { $set: { status: owners.length ? 'review' : 'unrouted' } }); return { status: 200 } }
  const s = sess[0], cid = s.cid
  await lineLog(e, await cfg(), { in: 1, stops: isStop ? 1 : 0 })
  await C('bsSessions').updateOne({ _id: s._id }, { $set: { lastActivityAt: new Date() } })
  const outQ = { cid, to: x.from, direction: 'out', system: { $ne: true }, status: { $in: ['sent', 'delivered', 'submitted'] } }
  const last = (await C('bsMessages').findOne({ ...outQ, esimId: e._id }, { sort: { submittedAt: -1 } })) || (await C('bsMessages').findOne(outQ, { sort: { submittedAt: -1 } }))
  const lastCp = last?.campaignId ? await C('bsCampaigns').findOne({ _id: last.campaignId }, { projection: { replies: 1 } }) : null
  let forward = !lastCp || lastCp.replies === true, sample = false
  // Campaign without the replies add-on: its first reply is shown free (proves it's two-way), the rest wait to be unlocked.
  if (!forward && !isStop && (await C('bsCampaigns').updateOne({ _id: lastCp._id, sampleShown: { $ne: true } }, { $set: { sampleShown: true, sampleAt: new Date() } })).modifiedCount) forward = sample = true
  await C('bsMessages').insertOne({ _id: id('m'), cid, brand: cid.split(':')[0], sessionId: s._id, esimId: e._id, from: x.from, to: x.to, body: x.text, direction: 'in', status: forward ? 'received' : 'kept', forwarded: forward, ...(sample ? { sample: true } : {}), campaignId: last?.campaignId || null, providerMessageId: x.providerId, createdAt: new Date() })
  if (last?.campaignId) await C('bsCampaigns').updateOne({ _id: last.campaignId }, { $inc: { 'stats.replies': 1 } })
  if (isStop) {
    await C('bsSuppression').updateOne({ cid: '*', phone: x.from }, { $set: { by: cid } })
    if (last?.campaignId) await C('bsCampaigns').updateOne({ _id: last.campaignId }, { $inc: { 'stats.optOuts': 1 } })
    await optOutWatch(cid)
  }
  if (sample) await notify(cid, 'inbound', 'n_inbound_sample', [x.from, x.text, (await cfg()).replyFee], { sessionId: s._id, from: x.from, canReply: false, campaignId: lastCp._id, buttons: [[{ k: 'unlock_btn', a: [(await cfg()).replyFee], d: `bse-unlock:${lastCp._id}` }], [{ k: 'reply_btn', d: `bse-reply:${s._id}` }]] })
  else if (forward) await notify(cid, 'inbound', 'n_inbound', [x.from, x.text], { sessionId: s._id, from: x.from, canReply: true })
  await C('bsWebhooks').updateOne({ _id: key }, { $set: { status: forward ? 'routed' : 'kept', cid } }); return { status: 200 }
}
// Many opt-outs in a day → admin alert (suspension stays a human decision).
async function optOutWatch(cid) {
  const n = await C('bsSuppression').countDocuments({ by: cid, at: { $gt: new Date(Date.now() - DAY) } })
  if (n === 25 || n === 100) { alert(`🚩 ${cid}: ${n} opt-outs in 24 h. Review the customer.`); incident('excessive_opt_outs', { cid, n }) }
}
// One webhook URL for every account (each account signs with its own secret; the handler tries them all).
// Spenza delivery-status callback: store every payload (schema unpublished), match it to our text, record delivered/failed.
async function onStatus(raw, headers, body) {
  if (!P.dry()) { const secrets = [...(await C('bsAccounts').find({ 'webhook.signingSecret': { $ne: null } }).toArray()).map(a => a.webhook.signingSecret), (await C('bsConfig').findOne({ _id: 'webhook' }))?.signingSecret].filter(Boolean); if (!secrets.some(s => P.verify(raw, headers['x-spenza-signature'], headers['x-spenza-timestamp'], s))) return { status: 401 } }
  return recordStatus(raw, body)
}
// Delivery report (Spenza callback or a gateway phone) → match it to our text, record delivered/failed.
async function recordStatus(raw, body) {
  const x = P.parseStatus(body), dupKey = crypto.createHash('sha1').update(String(raw)).digest('hex')
  try { await C('bsDlr').insertOne({ _id: dupKey, payload: body, parsed: x, at: new Date() }) } catch (e) { if (e.code === 11000) return { status: 200 }; throw e }
  if (x.test || !x.state) return { status: 200 }
  const recent = { direction: 'out', status: { $in: ['sent', 'delivered'] }, sentAt: { $gt: new Date(Date.now() - 3 * 86400000) } }
  const m = (x.providerId && await C('bsMessages').findOne({ providerId: x.providerId })) || (x.to && await C('bsMessages').findOne({ ...recent, to: x.to, ...(x.from ? { from: x.from } : {}), deliveryStatus: null }, { sort: { sentAt: 1 } }))
  if (!m) { await C('bsDlr').updateOne({ _id: dupKey }, { $set: { matched: false } }); return { status: 200 } }
  await C('bsDlr').updateOne({ _id: dupKey }, { $set: { matched: m._id } })
  if (m.deliveryStatus === x.state) return { status: 200 }
  if (x.state === 'delivered' && m.esimId) await C('bsEsims').updateOne({ _id: m.esimId }, { $set: { undeliveredStreak: 0, undeliveredTo: [] } })
  await C('bsMessages').updateOne({ _id: m._id }, { $set: { deliveryStatus: x.state, deliveryAt: new Date(), deliveryRaw: x.raw, ...(x.error ? { deliveryError: String(x.error).slice(0, 200) } : {}), ...(x.state === 'delivered' ? { status: 'delivered' } : {}) }, $push: { history: { s: `dlr_${x.state}`, at: new Date() } } })
  if (m.esimId) await C('bsEsims').updateOne({ _id: m.esimId, noDlr: true }, { $unset: { noDlr: '' } }) // reports arrive again → normal canary
  if (x.state === 'failed' && !m.system && !m.test) {
    if (m.esimId) await undeliveredSwap(m)
    alert(`📵 Text ${m._id} to ${m.to} was not delivered by the carrier (${x.raw}${x.error ? `: ${x.error}` : ''}) — line ${m.esimId || '?'}`)
  }
  return { status: 200 }
}
// N texts in a row undelivered to M+ different numbers → swap the line: new number on the same eSIM first, new line if that fails.
async function undeliveredSwap(m) {
  const c = await cfg()
  const r = await C('bsEsims').findOneAndUpdate({ _id: m.esimId }, { $inc: { 'stats.undelivered': 1, undeliveredStreak: 1 }, $addToSet: { undeliveredTo: m.to } }, { returnDocument: 'after' })
  const e = r?.value !== undefined ? r.value : r
  // Phones can't swap numbers: N undelivered in a row (the phone 'sent' them, the carrier dropped them) pauses the line instead.
  if (e && P.isGw(e.account)) return (e.undeliveredStreak || 0) >= c.lineFailPause && USABLE.includes(e.status) ? pauseLine(e, `${e.undeliveredStreak} texts in a row not delivered`, 'carrier delivery report: failed', c) : undefined
  if (!e || e.status === 'replaced' || e.replacedBy || (e.undeliveredStreak || 0) < c.swapUndelivered || (e.undeliveredTo || []).length < c.swapUndeliveredTo) return
  if (!(await once(`undelivswap:${e._id}`))) return
  alert(`🔁 ${e._id} ${e.msisdn || ''}${roleTag(e)}: ${e.undeliveredStreak} texts in a row undelivered to ${e.undeliveredTo.length} different numbers — taking it out of use and ordering a new line to replace it.`)
  const out = await replaceEsim(e._id, `${e.undeliveredStreak} texts in a row undelivered`, 'system')
  if (out.bought) alert(`✅ New line ${out.bought} ordered to replace ${e._id} — it joins the pool after its delivery check.`)
  return out
}
// Texts with no delivery report 10 min after sending → one admin alert per run (only once Spenza has sent us any report).
async function dlrWatch() {
  const q = { direction: 'out', status: 'sent', system: { $ne: true }, deliveryStatus: null, dlrLate: { $ne: true }, sentAt: { $lt: new Date(Date.now() - 10 * MIN), $gt: new Date(Date.now() - 6 * HOUR) } }
  const late = await C('bsMessages').find(q).project({ to: 1, esimId: 1 }).limit(50).toArray(); if (!late.length) return
  await C('bsMessages').updateMany({ _id: { $in: late.map(m => m._id) } }, { $set: { dlrLate: true } })
  if (!(await C('bsDlr').countDocuments({ matched: { $exists: true } }, { limit: 1 }))) { if (await once('dlr:none-yet')) alert('📭 No delivery reports received from Spenza yet — texts show "sent" until the first report arrives.'); return }
  // Some carriers (e.g. Wi-Fi-calling SIMs on the phone gateway) never return delivery reports: a line that has never had one
  // gets a single explanation instead of an alert per text; delivery checks still prove it works.
  const byLine = {}; for (const m of late) (byLine[m.esimId] = byLine[m.esimId] || []).push(m)
  const usual = []
  for (const id of Object.keys(byLine)) {
    // A new line whose first report is just late is not labelled yet: it needs 5+ sent texts with none ever reported.
    if (await C('bsMessages').countDocuments({ esimId: id, direction: 'out', deliveryStatus: { $ne: null } }, { limit: 1 })
      || await C('bsMessages').countDocuments({ esimId: id, direction: 'out', sentAt: { $ne: null } }, { limit: 5 }) < 5) { usual.push(id); continue }
    await C('bsEsims').updateOne({ _id: id }, { $set: { noDlr: true } }) // canary checks every checkEveryTextsNoDlr texts instead
    const e = await C('bsEsims').findOne({ _id: id }, { projection: { msisdn: 1, lastCheckOkAt: 1 } })
    const works = e?.lastCheckOkAt ? `The line itself works — last delivery check passed ${ago(e.lastCheckOkAt)}.` : 'It has no passed delivery check yet, so watch its next check.'
    if (await once(`dlr:never:${id}`)) alert(`ℹ️ ${id} ${e?.msisdn || ''}: its carrier does not send delivery reports, so its texts stay "sent" instead of "delivered". ${works} It is now delivery-checked every ${(await cfg()).checkEveryTextsNoDlr} texts instead of ${(await cfg()).checkEveryTexts}, and gets no further "no delivery report" alerts.`)
  }
  if (!usual.length) return
  const n = usual.reduce((a, id) => a + byLine[id].length, 0)
  alert(`⏱ ${n} text(s) have no delivery report 10+ min after sending (lines: ${usual.join(', ')}). These lines normally get reports, so the carrier may be delaying or filtering them.`)
}
// Older registrations had no status URL → add it once on startup.
async function ensureStatusWebhook() {
  if (!process.env.SELF_URL || P.dry() || P.sharedMain()) return
  for (const a of (await cfg()).accounts) { const d = await C('bsAccounts').findOne({ _id: a.id }); if (!d?.webhook?.statusUrl && await once(`statuswh:${a.id}`)) await registerWebhook(process.env.SELF_URL, a.id).then(() => S.log(`[BulkESIM] delivery-status webhook added for ${a.id}`)).catch(e => { C('bsConfig').deleteOne({ _id: `statuswh:${a.id}` }).catch(() => {}); alert(`⚠️ Could not add the delivery-status webhook for ${acctLabel(a.id)}: ${e.message}`) }) }
}
async function registerWebhook(baseUrl, onlyAccount) {
  // Shared account: Spenza keeps one SMS webhook, owned by eSIM sales (spenza.js), which hands BulkSMS lines' texts to onWebhook.
  if (P.sharedMain()) return { url: null, accounts: [], shared: true }
  const url = `${String(baseUrl || '').replace(/\/$/, '')}/api/bulk-esim/webhook`, out = []
  for (const a of (await cfg()).accounts) { if (onlyAccount && a.id !== onlyAccount) continue; const r = await P.registerWebhook(url, a.id), prev = (await C('bsAccounts').findOne({ _id: a.id }))?.webhook; await setAccount(a.id, { webhook: { ...r, signingSecret: r.signingSecret || prev?.signingSecret || null, at: new Date() } }); out.push({ account: a.id, ...r }) }
  return { url, accounts: out, simulated: out.every(x => x.simulated) }
}

// ---------- reports + admin ----------
// Why numbers were skipped before sending (from the number check): { landline, voip, invalid, other }.
async function skipBreakdown(skipped = []) {
  const out = { landline: 0, voip: 0, invalid: 0, other: 0 }
  if (!skipped.length) return out
  for (const r of await C('bsLookups').aggregate([{ $match: { _id: { $in: skipped } } }, { $group: { _id: '$type', n: { $sum: 1 } } }]).toArray()) {
    const k = ['fixed line', 'landline'].includes(r._id) ? 'landline' : r._id === 'voip' ? 'voip' : r._id === 'invalid' ? 'invalid' : 'other'; out[k] += r.n
  }
  out.other += Math.max(0, skipped.length - Object.values(out).reduce((a, b) => a + b, 0))
  return out
}
// ---------- return usage: locked replies, send again, text those who replied, 7-day follow-up ----------
// distinct() is rejected by the app's Mongo client (serverApi strict:true, not in Stable API v1) — same result via aggregate.
const distinctOf = async (col, field, filter) => (await C(col).aggregate([{ $match: filter }, { $group: { _id: `$${field}` } }]).toArray()).map(r => r._id).filter(v => v != null)
const sentTo = async (campaignId) => {
  const nums = await distinctOf('bsMessages', 'to', { campaignId, direction: 'out', test: { $ne: true }, system: { $ne: true }, status: { $in: ['sent', 'delivered', 'submitted'] } })
  const sup = new Set(await distinctOf('bsSuppression', 'phone', { phone: { $in: nums }, ...BLOCKS })); return nums.filter(n => !sup.has(n))
}
const repliersOf = async (campaignId) => {
  const ins = await C('bsMessages').find({ campaignId, direction: 'in' }, { projection: { from: 1, body: 1 } }).toArray()
  const sup = new Set(await distinctOf('bsSuppression', 'phone', { phone: { $in: ins.map(m => m.from) }, ...BLOCKS }))
  return [...new Set(ins.filter(m => !STOP.test(kw(m.body)) && !sup.has(m.from)).map(m => m.from))]
}
const keptOf = (campaignId) => C('bsMessages').countDocuments({ campaignId, direction: 'in', status: 'kept' })
async function nextSteps(cp) {
  const c = await cfg(), kept = cp.replies ? 0 : await keptOf(cp._id), rp = (await repliersOf(cp._id)).length
  if (kept) await notify(cp.cid, 'campaign', 'n_replies_locked', [kept, c.replyFee], { campaignId: cp._id, buttons: [[{ k: 'unlock_btn', a: [c.replyFee], d: `bse-unlock:${cp._id}` }]] })
  if (!cp.cid.startsWith('CloudIVR:')) await notify(cp.cid, 'campaign', 'n_next', [cp.name], // web shows these as buttons on the campaign card
    { campaignId: cp._id, buttons: [[{ k: 'again_btn', d: `bse-again:${cp._id}` }], ...(rp ? [[{ k: 'fu_btn', a: [rp], d: `bse-fu:${cp._id}` }]] : [])] })
}
// Unlock = the replies add-on bought after the fact (caller charged replyFee): held replies are delivered, new ones flow.
async function unlockReplies(cid, campaignId) {
  const r = await C('bsCampaigns').updateOne({ _id: campaignId, cid, replies: { $ne: true } }, { $set: { replies: true, repliesUnlockedAt: new Date() } })
  if (!r.matchedCount) return E((await C('bsCampaigns').findOne({ _id: campaignId, cid })) ? 'err_unlock_done' : 'not_found')
  const held = await C('bsMessages').find({ campaignId, cid, direction: 'in', status: 'kept' }).sort({ createdAt: 1 }).toArray()
  await C('bsMessages').updateMany({ _id: { $in: held.map(m => m._id) } }, { $set: { status: 'received', forwarded: true, unlockedAt: new Date() } })
  await notify(cid, 'campaign', 'n_unlocked', [held.length], { campaignId })
  for (const m of held.slice(0, 30)) await notify(cid, 'inbound', 'n_inbound', [m.from, m.body], { sessionId: m.sessionId, from: m.from, canReply: true })
  if (held.length > 30) await notify(cid, 'campaign', 'n_unlocked_more', [held.length - 30], { campaignId })
  audit('replies_unlocked', { cid, campaignId, n: held.length }); return { ok: true, n: held.length }
}
async function unlockQuote(cid, campaignId) {
  const cp = await C('bsCampaigns').findOne({ _id: campaignId, cid }); if (!cp) return E('not_found'); if (cp.replies) return E('err_unlock_done')
  return { ok: true, fee: (await cfg()).replyFee, kept: await keptOf(campaignId) }
}
// Send again / text those who replied: the numbers + text to start a new campaign from (the wizard then tests, schedules, pays).
async function againFrom(cid, campaignId, kind = 'again') {
  const cp = campaignId ? await C('bsCampaigns').findOne({ _id: campaignId, cid }) : await C('bsCampaigns').findOne({ cid, status: 'completed' }, { sort: { completedAt: -1 } })
  if (!cp) return E(campaignId ? 'not_found' : 'err_no_last')
  const contacts = kind === 'repliers' ? await repliersOf(cp._id) : await sentTo(cp._id)
  if (!contacts.length) return E(kind === 'repliers' ? 'err_no_repliers' : 'err_no_last')
  // Both go to numbers that already took a text from us: no campaign minimum (a one-tap re-send must never bounce on it).
  return { ok: true, campaign: cp, contacts, content: cp.content, optOut: cp.optOut !== false, followUp: true }
}
// A week after a customer's last campaign finished (and nothing newer): one reminder with its results and "Send again".
async function followUps() {
  // Catches up after downtime (up to 30 days) — but only for campaigns finished after the feature went live (no first-deploy burst).
  const since = (await C('bsConfig').findOneAndUpdate({ _id: 'followUpsSince' }, { $setOnInsert: { at: new Date() } }, { upsert: true, returnDocument: 'after' }))
  const sinceAt = (since && since.ok !== undefined ? since.value : since)?.at || new Date()
  const from = new Date(Math.max(Date.now() - 30 * DAY, +new Date(sinceAt))), to = new Date(Date.now() - 7 * DAY)
  for (const cp of await C('bsCampaigns').find({ status: 'completed', completedAt: { $gt: from, $lte: to }, followUpAt: null }).toArray()) {
    if (!(await C('bsCampaigns').updateOne({ _id: cp._id, followUpAt: null }, { $set: { followUpAt: new Date() } })).modifiedCount) continue
    if (await C('bsCampaigns').findOne({ cid: cp.cid, createdAt: { $gt: cp.createdAt }, status: { $nin: ['draft', 'cancelled'] } }, { projection: { _id: 1 } })) continue
    const r = await report(cp._id)
    await notify(cp.cid, 'campaign', 'n_followup', [cp.name, r.sent, r.replies + (r.kept || 0)], { campaignId: cp._id, buttons: [[{ k: 'again_btn', d: `bse-again:${cp._id}` }]] })
  }
}
async function report(campaignId) {
  const rows = await C('bsMessages').aggregate([{ $match: { campaignId, test: { $ne: true } } }, { $group: { _id: { d: '$direction', s: '$status' }, n: { $sum: 1 } } }]).toArray()
  const g = (d, s) => rows.filter(r => r._id.d === d && (!s || s.includes(r._id.s))).reduce((a, r) => a + r.n, 0)
  const sent = g('out', ['sent', 'delivered']), failed = g('out', ['failed']), total = g('out')
  const cp = await C('bsCampaigns').findOne({ _id: campaignId }, { projection: { 'stats.skipped': 1, 'stats.throttled': 1, cid: 1 } })
  const replies = g('in', ['received'])
  // Send errors grouped by Spenza's reason (rate / credit / auth / invalid recipient / rejection).
  const errRows = await C('bsReputation').aggregate([{ $match: { campaignId, deliveryStatus: 'failed' } }, { $group: { _id: { k: '$providerKind', t: '$incidentType' }, n: { $sum: 1 } } }]).toArray()
  const errorsByReason = errRows.reduce((a, r) => { const key = r._id.t === 'invalid_recipient' ? 'invalid' : (r._id.k && r._id.k !== 'unknown' ? r._id.k : 'rejected'); a[key] = (a[key] || 0) + r.n; return a }, {})
  // Opt-outs (STOP) and spend for this campaign.
  const optOuts = await C('bsSuppression').countDocuments({ source: 'inbound', campaignId }).catch(() => 0)
  const spend = (await C('bsBookings').aggregate([{ $match: { campaignId, paymentStatus: { $ne: 'unpaid' } } }, { $group: { _id: null, usd: { $sum: '$price' } } }]).toArray())[0]?.usd || 0
  return { skipped: cp?.stats?.skipped || 0, blocked: g('out', ['blocked']), total, sent, failed, rejected: g('out', ['rejected', 'expired']), queued: g('out', ['queued', 'processing', 'submitted']), replies, kept: g('in', ['kept']), optOuts, throttled: cp?.stats?.throttled || 0, cost: Math.round(spend * 100) / 100, costPerReply: replies ? Math.round((spend / replies) * 100) / 100 : null, errorsByReason, successPct: total ? Math.round((sent / total) * 1000) / 10 : 0 }
}
async function overview() {
  const d = dayKey(Date.now(), await cfg())
  const [esims, st, c, bookings, todayRows, used] = await Promise.all([C('bsEsims').find({}, { projection: { history: 0 } }).sort({ _id: 1 }).toArray(), state(), cfg(), C('bsBookings').aggregate([{ $group: { _id: { s: '$status', t: '$type' }, n: { $sum: 1 }, usd: { $sum: '$price' } } }]).toArray(), C('bsMessages').aggregate([{ $match: { direction: 'out', createdAt: { $gte: new Date(d) } } }, { $group: { _id: '$status', n: { $sum: 1 } } }]).toArray(), C('bsEsimDaily').find({ day: d }).toArray()])
  const by = (s) => esims.filter(e => s.includes(e.status)).length, cap = await capacity(d, c), tomorrow = await capacity(new Date(Date.now() + DAY).toISOString().slice(0, 10), c)
  const list = esims.map(e => ({ ...e, today: used.find(u => u.esimId === e._id)?.n || 0, cap: lineCap(c, lineAge(e.activationDate || e.createdAt, d)) }))
  const accounts = c.accounts.map(a => ({ id: a.id, n: a.n, perMin: a.perMin, lines: esims.filter(e => (e.account || firstAccount(c)) === a.id && !AUX.includes(e.role) && !GONE.includes(e.status)).length, maxLines: acctMaxLines(c, a), ceiling: acctCeiling(d, c, a), credit: a.credit, available: a.forecast?.available ?? null, low: a.low, suspended: a.suspended }))
  return { paused: st.reasons || [], notes: st.notes || {}, credit: st.credit ?? null, forecast: st.forecast || null, accounts, esims: { total: esims.length, active: by(USABLE), available: by(['available']), allocated: by(['allocated']), testing: by(['testing']), pending: by(['pending', 'purchasing', 'provisioning', 'activating']), failed: by(['failed']), suspended: by(['suspended']), replaced: by(['replaced']), expired: by(['expired']), list }, capacity: { perHour: cap.perHour, perDay: cap.perDay, lines: cap.lines, tomorrow: tomorrow.perDay, unmet: await unmetDemand(), maxLines: maxLines(c) }, bookings, today: Object.fromEntries(todayRows.map(x => [x._id, x.n])), config: c }
}
// Per-line history (age, daily volumes, replies, STOPs, suspensions) — the raw data for tuning caps / a warm-up later.
async function lineHistory(days = 14) {
  const since = new Date(Date.now() - days * DAY).toISOString().slice(0, 10), c = await cfg(), d = dayKey(Date.now(), c)
  const [esims, rows, inc] = await Promise.all([C('bsEsims').find({}, { projection: { history: 0 } }).sort({ _id: 1 }).toArray(), C('bsEsimDaily').find({ day: { $gte: since } }).sort({ day: 1 }).toArray(), C('bsIncidents').find({ type: { $in: ['line_suspended', 'esim_health', 'verify_failed', 'esim_expired'] }, at: { $gt: new Date(Date.now() - days * DAY) } }).toArray()])
  return esims.map(e => ({ id: e._id, msisdn: e.msisdn, status: e.status, health: e.health, age: lineAge(e.activationDate || e.createdAt, d), stats: e.stats, days: rows.filter(r => r.esimId === e._id).map(r => ({ day: r.day, age: r.age, n: r.n || 0, out: r.out || 0, sent: r.sent || 0, failed: r.failed || 0, in: r.in || 0, stops: r.stops || 0 })), incidents: inc.filter(x => x.esimId === e._id).map(x => ({ type: x.type, why: x.why || x.health || null, age: x.age ?? null, at: x.at })) }))
}
// Admin switch (/bulkphones on|off): BulkSMS sends from the paired phones instead of Spenza, or back to Spenza.
async function setRoute(route, by) {
  const r = route === 'phones' ? 'phones' : 'spenza'
  await C('bsConfig').updateOne({ _id: 'route' }, { $set: { value: r, by, at: new Date() } }, { upsert: true }); P.setRoute(r); audit('route', { by, route: r })
  if (r === 'phones') { await resume('provider_auth'); await syncInventory(GW.ID).catch(e => S.log(`[BulkESIM] phone sync: ${e.message}`)) }
  alert(r === 'phones' ? '📱 BulkSMS now sends from the paired phones (Spenza lines sit out). New phone lines join after their delivery check.' : '🛰 BulkSMS is back on Spenza (phone lines sit out).')
  return { ok: true, route: r }
}
async function setConfig(patch, by) {
  const allowed = Object.keys(DEFAULTS), clean = {}
  for (const [k, v] of Object.entries(patch || {})) if (allowed.includes(k)) clean[`values.${k}`] = typeof DEFAULTS[k] === 'boolean' ? v === true || v === 'true' || v === 'on' : typeof DEFAULTS[k] === 'string' ? String(v ?? '').trim() : Number(v)
  if (!Object.keys(clean).length) return { error: `Unknown setting. Use one of: ${allowed.join(', ')}` }
  await C('bsConfig').updateOne({ _id: 'settings' }, { $set: clean }, { upsert: true }); audit('config', { by, patch }); return { ok: true }
}
async function setCustomer(cid, { dailyLimit, status }, by) {
  const c = await cfg(), set = {}
  if (dailyLimit != null) { const n = Number(dailyLimit); if (!(n >= 0 && n <= c.maxCustomerLimit)) return { error: `Limit must be 0–${c.maxCustomerLimit}.` }; set.dailyLimit = n }
  if (status) set.status = status === 'suspended' ? 'suspended' : 'active'
  const r = await C('bsCustomers').updateOne({ _id: cid }, { $set: set }); audit('customer', { cid, set, by }); return r.matchedCount ? { ok: true } : { error: 'Customer not found.' }
}
// Every 30 min: keep the minimum, meet the demand model for the next 7 days (from tomorrow; today's lines can't be bought in time),
// release bookings whose lines arrived.
async function plan(c) {
  const dm = await demandModel(c), rows = []
  for (let i = 0; i < 7; i++) {
    const date = new Date(Date.now() + i * DAY).toISOString().slice(0, 10), booked = Object.values(await reservedBySlot([date], { paidOnly: true })).reduce((a, v) => a + v, 0)
    const have = (await fleet(date, c, true)).reduce((a, l) => a + l.cap, 0) * c.slotUtilization, target = i >= 1 ? dm.target(date) : booked
    rows.push({ date, booked, target, want: i >= 1 ? dm.raw(date) : booked, have: Math.floor(have), ceiling: dayCeiling(date, c), short: await linesShort(date, c, { floor: target, paidOnly: true }) })
  }
  return { peak: dm.peak, lines: await liveCount(), maxLines: maxLines(c), rows }
}
async function autoscale() {
  const c = await cfg(), total = await liveCount()
  const started = total > 0 || (await demandModel(c)).hasDemand || !!(await C('bsMessages').countDocuments({ prepaid: true, status: 'queued' }, { limit: 1 }))
  await ensureRoles(c, { monitor: started })
  if (c.perOrderSims) return // lines are bought per order (orders.allocate / orders.sweep)
  // Texts already paid and waiting (e.g. after an account swap or a credit pause) need lines too, even when their booked day has passed.
  const backlog = await C('bsMessages').countDocuments({ prepaid: true, status: 'queued' }), backlogLines = Math.ceil(backlog / c.esimDailyLimit)
  const needOf = async () => { const p = await plan(c); return { p, n: Math.min(Math.max(0, started || backlog ? c.minEsims - p.lines : 0, backlogLines - p.lines, ...p.rows.map(r => r.short)), Math.max(0, p.maxLines - p.lines)) } }
  for (const b of await C('bsBookings').find({ status: 'provisioning' }).toArray()) if (b.startAt < new Date() || !(await linesShort(b.date, c, { pendingToo: false }))) await setBooking(b._id, 'scheduled')
  const { p, n: need } = await needOf()
  const wanted = Math.max(0, ...p.rows.map(r => r.want))
  if (!need) { await adviseAccounts(c, { lines: p.lines, target: wanted }); return }
  const why = (started || backlog) && total < c.minEsims ? 'below minimum inventory' : `paid bookings / demand: peak ${p.peak} SMS/day, next-7-day target up to ${wanted} SMS`
  const healthy = await C('bsEsims').countDocuments({ status: { $in: USABLE }, health: { $in: GOOD_HEALTH } })
  if (c.autoProvision && !c.manualApproval) {
    // Growth notice: tell the admin what the extra lines cost against the balance, so top-ups follow the business (no floor kept).
    const st = await state(), cost = await planCost(firstAccount(c)), bal = st.forecast?.credit, needUsd = Math.round(need * cost * 100) / 100
    if (bal != null && bal < needUsd + 1 && await once(`growth:${today()}:${need}`)) alert(`📈 Paid bookings need ${need} more line(s) (≈ $${needUsd}) — Spenza balance $${bal}. Top up about $${Math.round((needUsd - bal + 1) * 100) / 100}; whatever can't be bought now is ordered automatically after the top-up.`)
    const r = await provisionFor(why, async () => (await needOf()).n)
    if (r.ok) alert(`📈 Bought ${r.ok} eSIM(s) (${why}; ${healthy} healthy, ${total} total before).`); if (r.ok < r.need && await once(`scale:${today()}`)) alert(`📈 ${r.need - r.ok} more line(s) needed but not bought: ${String(r.error || `line ceiling ${p.maxLines} reached`).replace(/\.$/, '')}.`)
    await adviseAccounts(c, { lines: await liveCount(), target: wanted })
  }
  else if (await once(`scale:${today()}`)) alert(`📈 Capacity: ${healthy} healthy eSIM(s), ${total} total (min ${c.minEsims}); ${need} more line(s) needed for the next 7 days (${why}). Provisioning needs approval: /bulkprovision, or /bulkset autoProvision true + /bulkset manualApproval false.`)
}

// Spenza accounts in the environment vs the ones we know (bsAccounts): a new account is connected (SIMs synced, credit read, webhook
// registered, admin told); a changed key retires that account's lines; an account that left the environment is disabled and its
// lines retired. The tester line is bought on the first account; the monitor + starter lines come with the first paid booking.
// 4 bots share one engine database and start together: only one runs the start-up at a time (no double tester purchase).
async function bootstrap() {
  if (!(await lock('bootstrap', 5 * MIN))) return { ok: true, skipped: 'another bot is starting BulkSMS' }
  try { return await bootstrapRun() } finally { await unlock('bootstrap') }
}
async function bootstrapRun() {
  const envAccts = P.envAccounts(); if (!envAccts.length) return { skipped: true }
  const hash = (k) => crypto.createHash('sha256').update(k).digest('hex').slice(0, 16)
  const legacy = await C('bsConfig').findOne({ _id: 'provider' }) // single-account installs before bsAccounts existed
  if (legacy && !(await C('bsAccounts').countDocuments())) { await setAccount('spenza1', { keyHash: legacy.keyHash }); await C('bsEsims').updateMany({ account: null }, { $set: { account: 'spenza1' } }); await C('bsConfig').deleteOne({ _id: 'provider' }) }
  const known = await C('bsAccounts').find({ _id: { $ne: GW.ID } }).toArray(); let retired = 0, added = [], changed = []
  for (const a of envAccts) {
    const k = known.find(x => x._id === a.id), h = hash(a.key)
    if (k?.keyHash === h && k.status !== 'disabled') continue
    if (k?.keyHash && k.keyHash !== h) { retired += (await C('bsEsims').updateMany({ account: a.id, status: { $nin: GONE } }, { $set: { status: 'retired', note: 'previous Spenza credentials', updatedAt: new Date() } })).modifiedCount; changed.push(a.id) } else added.push(a.id)
    await setAccount(a.id, { keyHash: h, status: 'active', low: false, perMin: null })
  }
  for (const k of known) if (!envAccts.some(a => a.id === k._id) && k.status !== 'disabled') { retired += (await C('bsEsims').updateMany({ account: k._id, status: { $nin: GONE } }, { $set: { status: 'retired', note: 'Spenza account removed', updatedAt: new Date() } })).modifiedCount; await setAccount(k._id, { status: 'disabled' }); alert(`🔑 Spenza ${acctLabel(k._id)} is no longer configured — its lines were retired.`) }
  if (!added.length && !changed.length) return retired || known.some(k => k.status !== 'disabled' && !envAccts.some(a => a.id === k._id)) ? { ok: true, retired, added, changed } : { same: true }
  for (const id of changed) alert(`🔑 New credentials for Spenza ${acctLabel(id)} — its previous lines were retired. Syncing the account…`)
  for (const id of added) alert(known.some(k => k.keyHash && k._id !== id) || added.indexOf(id) > 0 ? `🔑 Spenza ${acctLabel(id)} connected — the pool now spans ${envAccts.length} accounts (each with its own ${DEFAULTS.platformPerMin} SMS/min from Spenza). Syncing its SIMs and credit…` : '🔑 Spenza BulkSMS account connected — syncing its SIMs and credit…')
  if (!process.env.SELF_URL && !P.dry() && await once(`noselfurl:${today()}`)) alert('⚠️ SELF_URL is not set, so the Spenza webhook was not registered — replies and STOP texts will not reach the platform. Set SELF_URL and run /bulkwebhook.')
  if (retired) for (const e of await C('bsEsims').find({ status: 'retired', updatedAt: { $gt: new Date(Date.now() - 5 * MIN) } }).toArray()) await replyImpact(e, 'Spenza account replaced/removed').catch(() => {})
  for (const id of [...added, ...changed]) await syncInventory(id).catch(e => alert(`⚠️ Could not list the SIMs of ${acctLabel(id)}: ${e.message}`))
  await creditWatch()
  if (process.env.SELF_URL && !P.dry()) for (const id of [...added, ...changed]) await registerWebhook(process.env.SELF_URL, id).catch(e => alert(`⚠️ Webhook registration failed for ${acctLabel(id)}: ${e.message}`))
  const c = await cfg(); await ensureRoles(c, { monitor: false })
  if (retired || changed.length) await autoscale().catch(e => alert(`⚠️ Could not order lines after the account change: ${e.message}`))
  const st = await state(), o = { lines: await liveCount(), monitors: await monitorCount(), testers: await roleCount('tester'), accounts: c.accounts.length }
  alert(`🔑 Account${o.accounts > 1 ? 's' : ''} ready: ${o.testers}/${c.testerEsims} tester line for customers' test texts · ${o.lines} service line(s) · ${o.accounts} Spenza account(s), line ceiling ${maxLines(c)} · credit $${st.credit ?? '?'}${st.forecast ? ` · free $${st.forecast.available}` : ''}. ${c.autoProvision && !c.manualApproval ? `The monitor line + ${c.minEsims} starter lines are bought at the first paid booking.` : 'Auto-buy is OFF.'}`)
  audit('bootstrap', { retired, added, changed, ...o }); return { ok: true, retired, added, changed, ...o }
}
// Backfill missing customer identity: look up chatIds in the main bot's `nameOf` collection
// to fill username for bsCustomers records that still show "unknown" or null.
// Safe to run repeatedly (idempotent — only fills empty fields, never overwrites known data).
async function backfillIdentity(nameOfCollection) {
  if (!nameOfCollection) return { ok: false, error: 'nameOf collection not provided' }
  const missing = await C('bsCustomers').find({ $or: [{ username: null }, { username: { $exists: false } }, { username: 'unknown' }] }).toArray()
  let updated = 0, notFound = 0
  for (const cu of missing) {
    const chatId = cu.chatId || cu._id.split(':').slice(1).join(':')
    if (!chatId) { notFound++; continue }
    const nameDoc = await nameOfCollection.findOne({ _id: String(chatId) })
    const username = nameDoc?.val || null
    if (username && typeof username === 'string' && username !== 'unknown') {
      const set = { username, backfilledAt: new Date() }
      await C('bsCustomers').updateOne({ _id: cu._id }, { $set: set })
      updated++
    } else { notFound++ }
  }
  return { ok: true, total: missing.length, updated, notFound }
}

function init({ db, log = console.log, notifyAdmin }) {
  const own = db, url = process.env.BULK_ESIM_MONGO_URL
  S = { db: own, log, notifyAdmin }
  GW.bind(() => S.db)
  const ready = url ? MongoClient.connect(url).then(cl => { S.db = cl.db(process.env.BULK_ESIM_DB || 'bulkesim') }) : Promise.resolve()
  return ready.then(() => {
    C('bsEsims').createIndex({ orderCampaign: 1 }).catch(() => {}); C('bsEsims').createIndex({ orderBooking: 1 }).catch(() => {})
    MW.addStore(C('bsHeld')); C('bsHeld').createIndex({ groupKey: 1 }, { unique: true, sparse: true }).catch(() => {})
    C('bsMessages').createIndex({ status: 1, priority: -1, nextAt: 1 }).catch(() => {}); C('bsMessages').createIndex({ campaignId: 1, status: 1 }).catch(() => {}); C('bsMessages').createIndex({ cid: 1, createdAt: -1 }).catch(() => {}); C('bsMessages').createIndex({ fp: 1, createdAt: -1 }, { sparse: true }).catch(() => {})
    C('bsSessions').createIndex({ esimId: 1, to: 1, status: 1 }).catch(() => {}); C('bsLists').createIndex({ expireAt: 1 }, { expireAfterSeconds: 0 }).catch(() => {}); C('bsLists').createIndex({ cid: 1, at: -1 }).catch(() => {}); C('bsSuppression').createIndex({ cid: 1, phone: 1 }, { unique: true }).catch(() => {}); C('bsNotify').createIndex({ brand: 1, sent: 1 }).catch(() => {}); C('bsEsims').createIndex({ msisdn: 1 }).catch(() => {}); C('bsEsimDaily').createIndex({ day: 1 }).catch(() => {}); C('bsTests').createIndex({ esimId: 1, type: 1, result: 1 }).catch(() => {}); C('bsTests').createIndex({ round: 1 }, { sparse: true }).catch(() => {}); C('bsMessages').createIndex({ esimId: 1, direction: 1, deliveryStatus: 1 }).catch(() => {})
    C('bsGwJobs').createIndex({ deviceId: 1, status: 1, at: 1 }).catch(() => {}); C('bsGwDevices').createIndex({ tokenHash: 1 }).catch(() => {})
    if (process.env.BULK_ESIM_WORKER === 'false') return
    if (!configured()) { log('[BulkESIM] needs SPENZA_BULK_API_KEY/SECRET and BULK_ESIM_MONGO_URL (shared DB) — engine idle'); return }
    const every = (ms, fn, name) => setInterval(async () => { try { if (await leader()) await fn() } catch (e) { log(`[BulkESIM] ${name}: ${e.message}`) } }, ms)
    bootstrap().catch(e => log(`[BulkESIM] bootstrap: ${e.message}`))
    ensureStatusWebhook().catch(e => log(`[BulkESIM] status webhook: ${e.message}`))
    setInterval(tick, 2000)
    every(2 * MIN, creditWatch, 'credit'); every(HOUR, followUps, 'followups'); every(5 * MIN, syncInventory, 'sync'); every(MIN, async () => { await finishCampaigns(); await expireHolds(); const c = await cfg(); await checkTimeouts(c); await finishRound(); await holdSpent(c); await spentRemind(c); await noSenderRemind(c); await dlrWatch(); await volumeChecks(c); await warmBookings(c); if (c.route === 'phones') { await GW.watch(alert, once, phoneBack); await awaitRetry(c) } }, 'campaigns')
    every(10 * MIN, healthCheck, 'health'); every(30 * MIN, async () => checkDigest(await cfg()), 'checkDigest'); every(MIN, async () => recheckPaused(await cfg()), 'recheckPaused'); every(MIN, async () => reconcilePhoneTester(await cfg()).catch(() => {}), 'tester'); every(10 * 1000, pollBirdChecks, 'birdChecks'); every(2 * MIN, provisionCheck, 'provisionCheck'); every(5 * MIN, dailyTesterRenumber, 'testerRenumber'); every(2 * MIN, processLineQueue, 'lineQueue'); every(30 * MIN, autoscale, 'autoscale'); every(HOUR, async () => cancelDead(await cfg()), 'cancelDead'); every(10 * MIN, async () => { const c = await cfg(); if (c.perOrderSims) await ensureRoles(c, { monitor: false }); await orders.sweep(c) }, 'orders'); every(10 * MIN, linkSweep, 'linkSweep')
    log(`[BulkESIM] engine ready (${P.dry() ? 'simulated provider' : 'live Spenza'}${url ? ', shared DB' : ''})`)
  })
}
const db = () => S.db

// Live (non-simulated) use needs the shared database so all bots use one pool and one Spenza rate limit.
const configured = () => P.configured() && (P.dry() || !!process.env.BULK_ESIM_MONGO_URL)
orders = require('./orders').createOrders({ C, P, DAY, HOUR, GONE, USABLE, lock, unlock, setEsim, setBooking, provisionOne, cancelBooking, notify, alert, audit, esc, userTag, planCost: () => planCost(), log: (m) => (S?.log || console.log)(m) })
module.exports = { startPeerDoubleCheck, twoStepTest, birdCheckNumber: async () => { const c = await cfg(); return birdCheck(c) ? c.birdCheckNumber : null }, keptOf, unlockReplies, unlockQuote, againFrom, followUps, nextSteps, repliersOf, checkNewLines, reconcilePhoneTester, segs, lineFailed, recheckPaused, campaignsClosed, setCampaignsClosed, joinWaitlist, onWaitlist, waitlistCount, notifyWaitlist, phoneToday, recordStatus, setRoute, gateway: GW, REPLY_PRICE, replyBill, dutyTester, resumeEmail, verifiedEmail: (cid) => orders.verifiedEmail(cid), setEmail: (cid, email) => orders.setEmail(cid, email), orderSweep: async () => orders.sweep(await cfg()), restOrder: async (id) => orders.rest(id, await cfg()), etParts, etToUtc, fmtEt, etToday, etAvailability, provisionCheck, applyValidation, saveList, savedLists, renameList, VAL_RATE, orderOrQueue, processLineQueue, replaceEsim, altLine, promoteTester, lineUsage, dailyTesterRenumber, aiTips, testFeedback, testBarred, oneGuardList, oneGuardSet, adminAlert: alert, dueReviews, reviewAnswer, singleTextMode, savePendingText, clearPendingText, duePendingTexts, claimPendingText, releasePendingText, dueWinbacks, winbackTake, winbackGive, WINBACK, SINGLE_TEXT_PRICE, SINGLE_TEXT_MIN_BALANCE, warmUp, volumeChecks, warmBookings, checkTimeouts, checkDigest, checkRound, finishRound, finishRun, simState, etaWindow, etaText, stepsText, stepsIcon, peerDown, applySelfTest, simEsimMap, pollBirdChecks, spendLine, spentLines, spentRemind, noSenderRemind, forceToBudget, recentlyLive, holdSpent, pickEsim, syncAccount, freshSenders, phoneBack, awaitRetry, ready, lineReady, acctOpen, linksIn: (t) => [...linkToks(t), ...(String(t).match(PHONE_G) || []).filter(hasPhone)], screenContent, linkSweep, onlyLinkOrPhone, splitVersions, checkNumbers, setLookup, swapIn, OPT, MAX_PARTS, testOffer, testQuota, testCheck, testStatus, creditStatus, contentHash, bodyOf, aiVariants, setReplies, replyImpact, claimWorker, whenOptions, sendWindow, oneLeft, onStatus, dlrWatch, undeliveredSwap, replyRoute, numberBusy, discountFor, acctRoom, adviseAccounts, ratePerMin, acctMaxLines, setAccount, paceByHeaders, stuckLines, nextFreeDay, cancelDead, ensureRoles, roleCount, bootstrap, startCheck, preUse, dueCheck, monitorLine, monitorCount, plan, demandModel, maxLines, dayCeiling, lineHistory, lineLog, provisionFor, capacity, linesShort, lineCap, lineAge, forecast, provisionMany, autoReplace, unmetDemand, checkContent, hasLinkOrPhone, refundUnsent, expireStale, init, db, configured, cfg, DEFAULTS, cidOf, customer, usage, createCampaign, parseContacts, testSend, createBooking, confirmBooking, cancelBooking, availability, sendOne, onWebhook, registerWebhook, report, overview, setConfig, setCustomer, provisionOne, healthCheck, syncInventory, creditWatch, pause, closed, closedCached, resume, state, addEsim, setEsim, tick, autoscale, finishCampaigns, segs, normPhone, backfillIdentity }
