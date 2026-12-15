// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// Voice Service — Call Handling with IVR, Recording, Limits & Feature-Gating
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
const { log } = require('console')
const { get, set, setFields, atomicIncrement } = require('./db.js')
const planLifecycle = require('./plan-lifecycle.js')
const sipLogins = require('./sip-logins.js')
const { formatPhone, formatDuration, canAccessFeature, plans, OVERAGE_RATE_MIN, OVERAGE_RATE_SMS, CALL_FORWARDING_RATE_MIN, CALL_CONNECTION_FEE, escapeHtml, isTwilioEnabled } = require('./phone-config.js')
const { getBalance, smartWalletDeduct, smartWalletCheck, forceWalletDebit } = require('./utils.js')
const dialGuard = require('./dial-rate-guard.js')
const callSessionStore = require('./call-session-store.js')
const numberHours = require('./number-hours.js')
const browserRing = require('./relay-call/incoming') // CloudIVR web "Ring me in the browser" (ringing banner + online map)
const browserCallKey = require('./browser-call-key.js')
const vmGreeting = require('./voicemail-greeting.js')
// CloudIVR web accounts (reserved chatId range): voicemail is kept, transcribed and emailed. Loaded lazily (see _webVoicemail).
let _webVoicemailDeliver = null
// CloudIVR web call-event feed (webhooks / Zapier); a no-op until the web app is mounted.
const webEvents = () => require('./cloudivr-web/events.js')
// Ring groups: inbound call_control_id → { legs, answered, done, cfg, timer } while several phones ring at once.
const ringGroups = {}

let _bot = null
let _db = null
let _phoneNumbersOf = null
let _phoneLogs = null
let _telnyxApi = null
let _telnyxResources = null
let _translation = null
let _ivrAnalytics = null
let _walletOf = null
let _payments = null
let _nanoid = null
let _twilioSipDomain = null
let _selfUrl = null

// i18n helper: get user language and translate
const _langCache = new Map()
// Tell a bot user their custom caller ID was refused by the phone carriers (never names the provider).
const CID_REJECTED = {
  en: (n, own) => `⚠️ <b>Phone carriers rejected caller ID ${n}.</b>\nYour call went out from your own number ${own} instead. Try a different caller ID.`,
  fr: (n, own) => `⚠️ <b>Les opérateurs ont refusé le numéro affiché ${n}.</b>\nVotre appel est parti de votre numéro ${own}. Essayez un autre numéro.`,
  zh: (n, own) => `⚠️ <b>电信运营商拒绝了来电号码 ${n}。</b>\n本次通话已改用您自己的号码 ${own} 拨出。请尝试其他来电号码。`,
  hi: (n, own) => `⚠️ <b>फ़ोन कैरियर्स ने कॉलर ID ${n} अस्वीकार कर दिया।</b>\nआपकी कॉल आपके अपने नंबर ${own} से गई। कोई दूसरा कॉलर ID आज़माएँ।`,
  fa: (n, own) => `⚠️ <b>اپراتورهای تلفن شماره نمایشی ${n} را رد کردند.</b>\nتماس شما از شماره خودتان ${own} برقرار شد. شماره نمایشی دیگری امتحان کنید.`,
}
const _cidRejectedSent = new Map()
// "Show as" numbers the network refused as unverified (D51): skipped for 24 h, then tried once again.
// Shared across servers/restarts via Mongo (cidRefused: { _id: number, at, error }).
const CID_UNVERIFIED = /D51|not been verified|unverified origination/i
const CID_SKIP_MS = 24 * 60 * 60 * 1000
const _cidRefused = new Map()
let _cidRefusedCol = null
async function cidRefusedRecently(n) {
  const now = Date.now(), hit = _cidRefused.get(n)
  if (hit !== undefined && now - hit.checked < 60000) return now - hit.at < CID_SKIP_MS
  const doc = await _cidRefusedCol?.findOne({ _id: n }).catch(() => null)
  const at = doc?.at ? new Date(doc.at).getTime() : 0
  _cidRefused.set(n, { at, checked: now })
  return now - at < CID_SKIP_MS
}
async function markCidRefused(n, error) {
  _cidRefused.set(n, { at: Date.now(), checked: Date.now() })
  await _cidRefusedCol?.updateOne({ _id: n }, { $set: { at: new Date(), error: String(error || '').slice(0, 200) } }, { upsert: true }).catch(() => {})
}
function _notifyCidRejected(chatId, n, own, meta = {}) {
  if (chatId) require('./cloudivr-web/caller-ids').logDecline(chatId, n, meta.via || 'sip', meta.to, meta.how || 'telnyx', meta.code)
  if (!_bot || !chatId) return
  const key = `${chatId}:${n}`
  if (Date.now() - (_cidRejectedSent.get(key) || 0) < 3600000) return
  _cidRejectedSent.set(key, Date.now())
  _getUserLang(chatId).then(l => _bot.sendMessage(chatId, (CID_REJECTED[l] || CID_REJECTED.en)(n, own), { parse_mode: 'HTML' })).catch(() => {})
}

async function _getUserLang(chatId) {
  if (_langCache.has(chatId)) return _langCache.get(chatId)
  try {
    if (!_state) return 'en' // guard: state collection not yet initialized
    const user = await get(_state, chatId)
    const lang = user?.userLanguage || 'en'
    _langCache.set(chatId, lang)
    setTimeout(() => _langCache.delete(chatId), 300000) // cache 5 min
    return lang
  } catch { return 'en' }
}
const BACKUP_TIP = {
  en: '💡 Add a backup number (up to 4) in Call Forwarding — when this phone doesn’t answer, the next one rings instead of losing the caller.',
  fr: '💡 Ajoutez un numéro de secours (jusqu’à 4) dans le transfert d’appel — si ce téléphone ne répond pas, le suivant sonne.',
  hi: '💡 कॉल फ़ॉरवर्डिंग में बैकअप नंबर जोड़ें (4 तक) — यह फ़ोन न उठे तो अगला नंबर बजेगा।',
  zh: '💡 在呼叫转接中添加备用号码（最多 4 个）——此电话无人接听时，会转到下一个号码。',
  fa: '💡 در انتقال تماس یک شماره پشتیبان (تا ۴) اضافه کنید — اگر این تلفن پاسخ ندهد، شماره بعدی زنگ می‌خورد.',
}
function _trans(key, lang, ...args) {
  if (!_translation) return null
  const t = _translation(key, lang, ...args)
  return t
}
let _state = null
let _twilioService = null
let _loyalty = null
let _testOutboundSipMatch = null
let _notifyAdmin = null

// In-memory stores for in-flight call sessions. Each is wrapped in a write-through Proxy
// (js/call-session-store.js) so every create/delete is mirrored to the Mongo `callSessions`
// collection (TTL-indexed). A blue/green cutover (or a crash) therefore never drops a live call:
// the new slot warm-loads these on boot and read-through fills any gap, so Twilio/Telnyx webhooks
// for an ongoing call still find their session instead of a "session expired" dead-end.
const _activeCallsRaw = {}       // callControlId → session data
const _pendingBridgesRaw = {}    // bridgeId → { twilioNumber, destination, chatId, num, callControlId }
const _outboundIvrCallsRaw = {}  // callControlId → outbound IVR session data
const _twilioIvrSessionsRaw = {} // sessionId → { chatId, callerId, targetNumber, ... } (Twilio IVR)
function _persistentStore(kind, raw) {
  return new Proxy(raw, {
    set(o, p, v) { o[p] = v; if (typeof p === 'string') callSessionStore.persist(kind, p, v); return true },
    deleteProperty(o, p) { delete o[p]; if (typeof p === 'string') callSessionStore.remove(kind, p); return true },
  })
}
const activeCalls = _persistentStore('activeCalls', _activeCallsRaw)
const pendingBridges = _persistentStore('pendingBridges', _pendingBridgesRaw)
const outboundIvrCalls = _persistentStore('outboundIvrCalls', _outboundIvrCallsRaw)
const twilioIvrSessions = _persistentStore('twilioIvrSessions', _twilioIvrSessionsRaw)
// Raw (un-proxied) refs — warm-load / read-through / snapshot write here so restoring a session
// from Mongo does NOT trigger a redundant write-back, and for fast key counts in /health.
const _callSessionStores = {
  activeCalls: _activeCallsRaw,
  pendingBridges: _pendingBridgesRaw,
  outboundIvrCalls: _outboundIvrCallsRaw,
  twilioIvrSessions: _twilioIvrSessionsRaw,
}
const CALL_SESSION_SNAPSHOT_MS = parseInt(process.env.CALL_SESSION_SNAPSHOT_MS || '15000', 10)
let _callSessionSnapshotTimer = null

// Live phone-call session counts — consumed by /health so deploy.sh can hold the blue/green
// nginx flip (drain the old slot) while total > 0, so a redeploy never cuts off an active call.
function getLiveCallCounts() {
  const ac = Object.keys(_activeCallsRaw).length
  const pb = Object.keys(_pendingBridgesRaw).length
  const oic = Object.keys(_outboundIvrCallsRaw).length
  const tis = Object.keys(_twilioIvrSessionsRaw).length
  // Calls on our own Asterisk (campaigns, softphones, AI) are controlled by this process over ARI — count them too.
  let ce = 0
  try { ce = require('./callengine').liveLegs?.() || 0 } catch (_) { /* call engine not loaded */ }
  return { activeCalls: ac, pendingBridges: pb, outboundIvrCalls: oic, twilioIvrSessions: tis, callEngineLegs: ce, total: ac + pb + oic + tis + ce }
}
const lastIvrCallParams = new Map() // chatId → last IVR call params for Redial feature

// ── Ended Calls Tracker ──
// Tracks call_control_ids that have received hangup events.
// Prevents race condition where gather/speak commands are issued after call.hangup.
const _endedCalls = new Set()
const ENDED_CALL_TTL_MS = 60_000 // Auto-cleanup after 60s

// Throttles admin alerts for orphaned (no-owner) inbound numbers: phoneNumber → last-alert ms.
// A single de-provisioned number hammered by a robocaller must not spam the admin chat.
const _orphanAlertThrottle = new Map()

function markCallEnded(callControlId) {
  if (!callControlId) return
  _endedCalls.add(callControlId)
  setTimeout(() => _endedCalls.delete(callControlId), ENDED_CALL_TTL_MS)
}

function isCallEnded(callControlId) {
  return _endedCalls.has(callControlId)
}

// Telnyx sends call.recording.saved AFTER call.hangup when the caller hangs up mid-recording (the usual end of a voicemail),
// so the ended session is kept here for a few minutes to deliver the voicemail / call recording.
const _endedRecordingSessions = new Map()
const ENDED_RECORDING_TTL_MS = 10 * 60_000

// ── Voice mapping: TTS voice → Twilio Polly voice & Telnyx voice gender ──
// Used as the FALLBACK voice for Twilio say() when a matching-voice audio clip
// isn't available. ElevenLabs voices are mapped by GENDER so the fallback at least
// matches the greeting's gender (bug fix 2026-08-07).
const OPENAI_TO_TWILIO_VOICE = {
  // OpenAI voices
  'alloy': 'Polly.Joanna-Neural',      // Female, neutral
  'fable': 'Polly.Brian-Neural',        // Male, British expressive
  'nova': 'Polly.Salli-Neural',         // Female, warm friendly
  'shimmer': 'Polly.Kimberly-Neural',   // Female, clear pleasant
  'echo': 'Polly.Matthew-Neural',       // Male, warm deep
  'onyx': 'Polly.Stephen-Neural',       // Male, deep authoritative
  // ElevenLabs female voices → female Polly
  'marin': 'Polly.Joanna-Neural', 'rachel': 'Polly.Joanna-Neural', 'sarah': 'Polly.Kimberly-Neural', 'laura': 'Polly.Salli-Neural',
  'emily': 'Polly.Joanna-Neural', 'domi': 'Polly.Kimberly-Neural', 'dorothy': 'Polly.Salli-Neural',
  'glinda': 'Polly.Joanna-Neural',
  // ElevenLabs male voices → male Polly
  'drew': 'Polly.Matthew-Neural', 'charlie': 'Polly.Brian-Neural', 'clyde': 'Polly.Stephen-Neural',
  'adam': 'Polly.Matthew-Neural', 'josh': 'Polly.Stephen-Neural', 'arnold': 'Polly.Matthew-Neural',
  'sam': 'Polly.Brian-Neural', 'thomas': 'Polly.Matthew-Neural',
}
const OPENAI_TO_TELNYX_VOICE = {
  'alloy': 'female', 'fable': 'male', 'nova': 'female',
  'shimmer': 'female', 'echo': 'male', 'onyx': 'male',
  'marin': 'female', 'rachel': 'female', 'sarah': 'female', 'laura': 'female', 'emily': 'female',
  'domi': 'female', 'dorothy': 'female', 'glinda': 'female',
  'drew': 'male', 'charlie': 'male', 'clyde': 'male', 'adam': 'male',
  'josh': 'male', 'arnold': 'male', 'sam': 'male', 'thomas': 'male',
}
function getTwilioVoice(voiceName) {
  return OPENAI_TO_TWILIO_VOICE[(voiceName || '').toLowerCase()] || 'Polly.Matthew-Neural'
}
function getTelnyxVoice(voiceName) {
  return OPENAI_TO_TELNYX_VOICE[(voiceName || '').toLowerCase()] || 'female'
}

// SIP outbound rate limiter: key (sipUser:destination) → { count, firstCallTime }
const sipRateLimit = {}
const SIP_RATE_LIMIT_MAX = 3       // Max calls per window
const SIP_RATE_LIMIT_WINDOW = 60000 // 60 seconds window

// Calls over a user's simultaneous-call limit wait in a queue instead of being hung up.
const sipQueue = require('./sip-call-queue')

// Expired test credential block set — prevents auto-route retry storm from expired test SIP users.
// Key: sipUsername, Value: timestamp when blocked. Entries auto-expire after 10 minutes.
const _expiredTestBlockSet = new Map()
const EXPIRED_TEST_BLOCK_DURATION = 600000  // 10 minutes

// ── UNIDENTIFIED-CREDENTIAL COST-LEAK GUARD ──
// A SIP credential that repeatedly fails to map to an owner keeps generating billable inbound SIP legs
// (Telnyx bills the leg + the Call Control per-leg fee) plus a wasteful 250-credential reverse lookup,
// with NO user to charge. After N consecutive identification failures we hard-block it briefly to stop
// the recurring cost leak. Auto-expires (self-heals a transient DB hiccup); cleared on any success.
const _unidentifiedFailCount = new Map()  // sipUsername → { count, firstAt }
const _unidentifiedBlockSet = new Map()   // sipUsername → blockedAt
const UNIDENTIFIED_FAIL_THRESHOLD = 3
const UNIDENTIFIED_FAIL_WINDOW = 300000    // 5 min window to accumulate failures
const UNIDENTIFIED_BLOCK_DURATION = 600000 // 10 min hard block
function _recordUnidentifiedFailure(sipUsername) {
  if (!sipUsername) return false
  const now = Date.now()
  let e = _unidentifiedFailCount.get(sipUsername)
  if (!e || now - e.firstAt > UNIDENTIFIED_FAIL_WINDOW) e = { count: 0, firstAt: now }
  e.count++
  _unidentifiedFailCount.set(sipUsername, e)
  if (e.count >= UNIDENTIFIED_FAIL_THRESHOLD) {
    _unidentifiedBlockSet.set(sipUsername, now)
    _unidentifiedFailCount.delete(sipUsername)
    return true
  }
  return false
}
function _isUnidentifiedBlocked(sipUsername) {
  if (!sipUsername) return false
  const blockedAt = _unidentifiedBlockSet.get(sipUsername)
  if (!blockedAt) return false
  if (Date.now() - blockedAt > UNIDENTIFIED_BLOCK_DURATION) { _unidentifiedBlockSet.delete(sipUsername); return false }
  return true
}
function _clearUnidentifiedFailure(sipUsername) {
  if (!sipUsername) return
  if (_unidentifiedFailCount.has(sipUsername)) _unidentifiedFailCount.delete(sipUsername)
  if (_unidentifiedBlockSet.has(sipUsername)) _unidentifiedBlockSet.delete(sipUsername)
}

// ── TEST CALL RATE LIMITER ──
// Strict per-user rate limit specifically for test SIP credentials.
// Much tighter than paid user limits to prevent abuse of free test calls.
const testCallRateLimit = {}
const TEST_CALL_RATE_MAX = 2           // Max 2 test calls per window
const TEST_CALL_RATE_WINDOW = 120000   // 2-minute window

function checkTestCallRateLimit(chatId) {
  if (!chatId) return true
  const key = `test_${chatId}`
  const now = Date.now()
  const entry = testCallRateLimit[key]
  if (!entry || (now - entry.firstCallTime) > TEST_CALL_RATE_WINDOW) {
    testCallRateLimit[key] = { count: 1, firstCallTime: now }
    return true
  }
  entry.count++
  if (entry.count > TEST_CALL_RATE_MAX) {
    return false
  }
  return true
}

// ── PRE-DIAL BLOCKLIST ──
// In-memory cache of SIP credentials that should be INSTANTLY rejected.
// Checked at the TOP of handleOutboundSipCall BEFORE any async/DB operations.
// This prevents auto-routed calls from reaching PSTN for known-blocked users.
// Populated by: (1) wallet monitor scan, (2) LOW_BALANCE_LOCK on first fail, (3) DB on startup.
// Removed by: wallet top-up above LOW_BALANCE_RESUME threshold.
const _sipPreDialBlocklist = new Map()  // sipUsername → { chatId, reason, blockedAt, phoneNumber }

function addSipPreDialBlock(sipUsername, chatId, reason = 'low_balance', phoneNumber = '') {
  if (!sipUsername) return
  _sipPreDialBlocklist.set(sipUsername, { chatId, reason, blockedAt: Date.now(), phoneNumber })
  // Also persist to DB (async, non-blocking)
  try {
    const db = _phoneNumbersOf?.s?.db
    if (db) {
      db.collection('sipPreDialBlocklist').updateOne(
        { _id: sipUsername },
        { $set: { chatId, reason, phoneNumber, blockedAt: new Date() } },
        { upsert: true }
      ).catch(() => {})
    }
  } catch (e) { /* non-critical */ }
}

// True when the SIP login is a live free-test credential (in-memory first, then testCredentials).
async function _isActiveTestCredential(sipUsername) {
  if (_recentTestCredentials.has(sipUsername)) return true
  const db = _phoneNumbersOf?.s?.db
  if (!db) return false
  return !!(await db.collection('testCredentials').findOne({ sipUsername, expired: { $ne: true } }, { projection: { _id: 1 } }).catch(() => null))
}

function removeSipPreDialBlock(sipUsername) {
  if (!sipUsername) return
  _sipPreDialBlocklist.delete(sipUsername)
  // Also remove from DB
  try {
    const db = _phoneNumbersOf?.s?.db
    if (db) {
      db.collection('sipPreDialBlocklist').deleteOne({ _id: sipUsername }).catch(() => {})
    }
  } catch (e) { /* non-critical */ }
}

const isPreDialBlocked = (chatId) => [..._sipPreDialBlocklist.values()].some(e => String(e.chatId) === String(chatId) && e.reason === 'low_balance')

// Remove ALL blocks for a given chatId (called when wallet is topped up)
function removeSipPreDialBlockByChatId(chatId) {
  let removed = 0
  const target = String(chatId)
  for (const [username, entry] of _sipPreDialBlocklist.entries()) {
    if (String(entry.chatId) === target) {
      _sipPreDialBlocklist.delete(username)
      removed++
    }
  }
  // Also remove from DB
  try {
    const db = _phoneNumbersOf?.s?.db
    if (db) {
      db.collection('sipPreDialBlocklist').deleteMany({ chatId: { $in: [target, Number(target)] } }).catch(() => {})
    }
  } catch (e) { /* non-critical */ }
  // ALWAYS clear lingering wallet-reject cooldowns for this user — they outlive
  // the in-memory pre-dial block (escalating up to 2h) and would keep rejecting
  // SIP calls with a bare "503" even after the wallet is topped up.
  let cooldownsCleared = 0
  if (walletRejectCooldown[`chatId:${target}`]) { delete walletRejectCooldown[`chatId:${target}`]; cooldownsCleared++ }
  for (const [key, entry] of Object.entries(walletRejectCooldown)) {
    if (String(entry?.chatId) === target) { delete walletRejectCooldown[key]; cooldownsCleared++ }
  }
  if (removed > 0 || cooldownsCleared > 0) {
    log(`[Voice] PRE-DIAL: Cleared ${removed} block(s) + ${cooldownsCleared} cooldown(s) for chatId ${chatId} — wallet topped up`)
  }
  return removed + cooldownsCleared
}

// Notify a blocked user (throttled) WHY their outbound call was rejected. This
// covers the FAST pre-dial instant-block path, which previously rejected calls
// SILENTLY — so a user whose SIP call hit the cached blocklist (incl. after a
// partial top-up, or dialing again from a SIP client) got no explanation and
// assumed the call feature was broken. Throttled to at most once per
// PRE_DIAL_NOTIFY_MS per credential so repeated redials don't spam the chat.
const PRE_DIAL_NOTIFY_MS = 10 * 60 * 1000
// English fallback header so a low-balance lock alert is NEVER silently dropped
// when a translation string is missing — otherwise the user only sees the raw
// SIP "503" in their softphone and opens a support ticket.
const LOCK_FALLBACK_HEADER = '🚫 <b>Outbound Calling Locked</b>\n\n'
function notifyPreDialLowBalance(block) {
  try {
    if (!_bot || !block || !block.chatId || block.reason !== 'low_balance') return
    const now = Date.now()
    if (block._lastNotifiedAt && (now - block._lastNotifiedAt) < PRE_DIAL_NOTIFY_MS) return
    block._lastNotifiedAt = now
    // Fire-and-forget: never block/slow the sub-millisecond call rejection.
    ;(async () => {
      try {
        const lang = await _getUserLang(block.chatId)
        const baseMsg = _trans('vs.outboundCallingLocked', lang) || LOCK_FALLBACK_HEADER
        const fullMsg = baseMsg +
          `Your wallet balance is below $${LOW_BALANCE_TRIGGER}, so outbound calls are temporarily locked.\n\n` +
          `💰 <b>Top up to at least $${LOW_BALANCE_RESUME}</b> to resume calling.\n` +
          `Use 👛 <b>Wallet</b> to add funds.`
        _bot.sendMessage(block.chatId, fullMsg, {
          parse_mode: 'HTML',
          reply_markup: { inline_keyboard: [[{ text: '💰 Top Up Now', callback_data: 'wallet_topup_quick' }]] },
        }).catch(() => {})
      } catch (_) { /* non-critical */ }
    })()
  } catch (_) { /* non-critical */ }
}


async function _loadSipPreDialBlocklist() {
  try {
    const db = _phoneNumbersOf?.s?.db
    if (!db) return
    const entries = await db.collection('sipPreDialBlocklist').find({}).toArray()
    for (const entry of entries) {
      _sipPreDialBlocklist.set(entry._id, {
        chatId: entry.chatId,
        reason: entry.reason,
        blockedAt: entry.blockedAt?.getTime?.() || Date.now(),
        phoneNumber: entry.phoneNumber || '',
      })
    }
    if (entries.length > 0) {
      log(`[Voice] PRE-DIAL: Loaded ${entries.length} blocked credential(s) from DB`)
    }
  } catch (e) { log(`[Voice] PRE-DIAL: Error loading blocklist: ${e.message}`) }
}

// ── Recent Test Credential Cache ──
// Tracks recently created test SIP credentials for fast, reliable user identification.
// Solves the multi-match disambiguation problem: when multiple test users share the same
// SIP connection + ANI, the system couldn't determine which user was calling.
// Now: phone-test-routes.js registers credentials here → voice webhook checks here FIRST.
// Key: sipUsername, Value: { chatId, registeredAt }
const _recentTestCredentials = new Map()
const RECENT_TEST_CREDENTIAL_TTL = 30 * 60 * 1000  // 30 minutes (test calls should happen within minutes)

/**
 * Register a recently created test SIP credential for fast lookup during voice webhooks.
 * Called by phone-test-routes.js after credential creation.
 */
function registerRecentTestCredential(sipUsername, chatId) {
  _recentTestCredentials.set(sipUsername, { chatId, registeredAt: Date.now() })
  log(`[Voice] Registered recent test credential: ${sipUsername} → chatId ${chatId}`)
  // Auto-cleanup after TTL
  setTimeout(() => {
    if (_recentTestCredentials.has(sipUsername)) {
      const entry = _recentTestCredentials.get(sipUsername)
      if (Date.now() - entry.registeredAt >= RECENT_TEST_CREDENTIAL_TTL) {
        _recentTestCredentials.delete(sipUsername)
      }
    }
  }, RECENT_TEST_CREDENTIAL_TTL + 1000)
}

/**
 * Look up a chatId from the recent test credential cache.
 * Returns { chatId, registeredAt } or null if not found/expired.
 */

// Fix #4 → Fix #5: Auto-routed call REAL-TIME billing.
// When rate-limit/hard-block rejects a call but Telnyx auto-routed it to PSTN,
// we now bill in real-time (connection fee + per-minute timer) instead of deferring to hangup.
// If wallet is too low, the call is hung up immediately — prevents unbilled call duration.
const autoRoutedPendingBilling = {} // Legacy — kept for hangup fallback
const AUTO_ROUTE_BILLING_TTL = 600000 // 10 min — auto-expire stale entries

// ── Self-originated PSTN transfer-leg guard ──
// When we `transfer` an outbound SIP call to the PSTN, Telnyx creates a NEW outbound leg that fires
// its OWN call.initiated (direction=outgoing, from=<our ANI>, no SIP credential). Without this guard
// that leg re-enters handleOutboundSipCall and triggers a wasteful 250-credential reverse lookup,
// resolves the WRONG user, and delays the call ~3s. We tag the new leg via Telnyx
// `target_leg_client_state` (primary) and also record a short-TTL guard (backup) so the leg is skipped.
const PSTN_LEG_STATE = 'nomadly_pstn_leg'
const PSTN_LEG_GUARD_TTL = 20000 // 20s
const _pstnLegGuard = new Map() // `${connectionId}|${to}|${ani}` → ts
function _markSelfPstnLeg(connectionId, to, ani) {
  if (_pstnLegGuard.size > 500) {
    const cutoff = Date.now() - PSTN_LEG_GUARD_TTL
    for (const [k, t] of _pstnLegGuard) if (t < cutoff) _pstnLegGuard.delete(k)
  }
  _pstnLegGuard.set(`${connectionId}|${(to || '').replace(/[^+\d]/g, '')}|${(ani || '').replace(/[^+\d]/g, '')}`, Date.now())
}
function _isSelfPstnLeg(payload) {
  // Primary: Telnyx echoes our target_leg_client_state (base64) on the new leg's webhooks.
  try {
    if (payload.client_state) {
      const cs = Buffer.from(payload.client_state, 'base64').toString('utf8')
      if (cs === PSTN_LEG_STATE) return true
    }
  } catch (e) { /* not base64 — ignore */ }
  // Backup: short-TTL guard recorded right before we issued the transfer.
  const connectionId = payload.connection_id || ''
  const to = (payload.to || '').replace(/[^+\d]/g, '')
  const from = (payload.from || '').replace(/[^+\d]/g, '')
  const key = `${connectionId}|${to}|${from}`
  const ts = _pstnLegGuard.get(key)
  if (ts && Date.now() - ts < PSTN_LEG_GUARD_TTL) { _pstnLegGuard.delete(key); return true }
  return false
}

// Fix #5: Real-time billing for auto-routed calls that bypass normal flow
// Called from rate-limit/hard-block handlers when isAutoRouted=true.
// Does: user lookup → wallet check → connection fee → session + per-minute timer → hangup if broke
async function handleAutoRoutedRealTimeBilling(callControlId, sipUsername, fromClean, destination, reason) {
  try {
    const lookupResult = await findNumberBySipUser(sipUsername, fromClean, null)
    if (!lookupResult?.chatId || !lookupResult?.num) {
      // Can't identify user — store for deferred billing as fallback
      autoRoutedPendingBilling[callControlId] = { sipUsername, fromClean, destination, startedAt: new Date(), reason }
      setTimeout(() => { delete autoRoutedPendingBilling[callControlId] }, AUTO_ROUTE_BILLING_TTL)
      log(`[Voice] Fix #5: Auto-routed call ${callControlId} — user not found, deferred billing fallback`)
      return
    }

    const { chatId, num } = lookupResult
    const rate = getCallRate(destination) + surchargeOfNum(num)

    // ── Wallet check — hang up immediately if wallet too low ──
    if (_walletOf) {
      try {
        const walletCheck = await smartWalletCheck(_walletOf, chatId, rate + CALL_CONNECTION_FEE)
        if (walletCheck.usdBal < LOW_BALANCE_TRIGGER) {
          log(`[Voice] Fix #5: Auto-routed LOW BALANCE LOCK — $${walletCheck.usdBal.toFixed(2)} < $${LOW_BALANCE_TRIGGER}, hanging up ${callControlId}`)
          await _telnyxApi.hangupCall(callControlId).catch(() => {})
          const lang = await _getUserLang(chatId)
          const msg = _trans('vs.callDisconnectedAutoRouted', lang, walletCheck.usdBal.toFixed(2), LOW_BALANCE_TRIGGER, LOW_BALANCE_RESUME)
            || `🚫 <b>Call Disconnected</b>\n\nWallet: <b>$${walletCheck.usdBal.toFixed(2)}</b> — below the $${LOW_BALANCE_TRIGGER} minimum.\n💰 Top up at least $${LOW_BALANCE_RESUME} to resume calling.`
          _bot?.sendMessage(chatId, msg, { parse_mode: 'HTML' }).catch(() => {})
          return
        }
        if (!walletCheck.sufficient) {
          log(`[Voice] Fix #5: Auto-routed insufficient wallet — hanging up ${callControlId}`)
          await _telnyxApi.hangupCall(callControlId).catch(() => {})
          const lang = await _getUserLang(chatId)
          const msg = _trans('vs.callDisconnectedWalletInsufficient', lang, rate, CALL_CONNECTION_FEE)
            || `🚫 <b>Call Disconnected</b> — wallet balance too low for this call (need ~$${(rate + CALL_CONNECTION_FEE).toFixed(2)}).\n💰 Top up via 👛 <b>Wallet</b> to resume calling.`
          _bot?.sendMessage(chatId, msg, { parse_mode: 'HTML' }).catch(() => {})
          return
        }
      } catch (e) { log(`[Voice] Fix #5: Wallet check error: ${e.message}`) }
    }

    // ── Charge connection fee immediately ──
    if (CALL_CONNECTION_FEE > 0 && _walletOf) {
      try {
        const feeResult = await smartWalletDeduct(_walletOf, chatId, CALL_CONNECTION_FEE, {
          type: 'connection_fee', callType: 'AutoRoute_SIPOutbound',
          description: `Connection fee: ${num.phoneNumber} → ${destination}`,
          destination, phoneNumber: num.phoneNumber,
        })
        if (feeResult.success) {
          const feeRef = _nanoid?.() || `connfee_autoroute_${Date.now()}`
          const feeStr = `$${CALL_CONNECTION_FEE.toFixed(2)}`
          if (_payments) set(_payments, feeRef, `ConnectionFee,AutoRoute_SIPOutbound,$${CALL_CONNECTION_FEE.toFixed(2)},${chatId},${num.phoneNumber},${destination},${new Date()}`)
          log(`[Voice] Fix #5: Connection fee charged: ${feeStr} for ${num.phoneNumber} → ${destination}`)
        }
      } catch (e) { log(`[Voice] Fix #5: Connection fee error: ${e.message}`) }
    }

    // ── Create active session — same as normal calls ──
    activeCalls[callControlId] = {
      chatId,
      num,
      from: num.phoneNumber,
      to: destination,
      startedAt: new Date(),
      phase: 'outbound_telnyx',
      direction: 'outgoing',
      recordingEnabled: false,
      isAutoRouted: true,
      autoRouteReason: reason,
    }

    // ── Start per-minute billing timer — charges every 60s, hangs up if wallet exhausted ──
    const session = activeCalls[callControlId]
    session._limitTimer = setInterval(async () => {
      const sess = activeCalls[callControlId]
      if (!sess) { clearInterval(session._limitTimer); return }
      if (_walletOf) {
        try {
          const deductResult = await smartWalletDeduct(_walletOf, chatId, rate, {
            type: 'sip_per_minute', callType: 'AutoRoute_SIPOutbound',
            description: `SIP call: ${num.phoneNumber} → ${destination} ($${rate}/min)`,
            destination, phoneNumber: num.phoneNumber,
          })
          if (!deductResult.success) {
            log(`[Voice] Fix #5: Mid-call wallet exhausted for auto-routed ${num.phoneNumber} → ${destination}. Disconnecting.`)
            clearInterval(session._limitTimer)
            sess._limitDisconnect = true
            await _telnyxApi.hangupCall(callControlId).catch(() => {})
            const lang = await _getUserLang(chatId)
            const msg = _trans('vs.callDisconnectedWalletExhausted', lang)
            if (msg) _bot?.sendMessage(chatId, msg, { parse_mode: 'HTML' }).catch(() => {})
            return
          }
        } catch (e) { log(`[Voice] Fix #5: Mid-call billing error: ${e.message}`) }
      }
    }, 60000)

    log(`[Voice] Fix #5: Auto-routed call ${callControlId} now has REAL-TIME billing — session created, per-min timer active (${num.phoneNumber} → ${destination}, $${rate}/min, reason=${reason})`)
  } catch (e) {
    // Fatal error — fall back to deferred billing
    autoRoutedPendingBilling[callControlId] = { sipUsername, fromClean, destination, startedAt: new Date(), reason }
    setTimeout(() => { delete autoRoutedPendingBilling[callControlId] }, AUTO_ROUTE_BILLING_TTL)
    log(`[Voice] Fix #5: Real-time billing failed (${e.message}), falling back to deferred billing for ${callControlId}`)
  }
}

// Wallet rejection cooldown — caches "wallet too low" rejections by from-number.
// If rejected within cooldown, immediately reject without expensive credential lookups.
const walletRejectCooldown = {}
const WALLET_REJECT_COOLDOWN_MS = 300000 // 5 minutes (base cooldown)

// ── Escalating Wallet Cooldown ──
// Prevents abuse where users repeatedly dial despite low balance.
// Cooldown escalates: 5min → 30min → 2h after repeated hits.
// Notifications are suppressed after the first to prevent Telegram spam.
const WALLET_COOLDOWN_ESCALATION = [
  { hits: 1,  durationMs: 5 * 60 * 1000,   label: '5min' },   // 1st rejection: 5 min cooldown
  { hits: 5,  durationMs: 30 * 60 * 1000,  label: '30min' },  // 5+ rejections: 30 min cooldown
  { hits: 10, durationMs: 2 * 60 * 60 * 1000, label: '2h' },  // 10+ rejections: 2 hour cooldown
]
const WALLET_COOLDOWN_NOTIFY_MAX = 2 // Max Telegram notifications per cooldown cycle

// Low Balance Lock — when AVAILABLE balance drops below LOW_BALANCE_TRIGGER, lock
// outbound calling until the user tops up to LOW_BALANCE_RESUME. This prevents
// near-zero-balance users from spam-dialing indefinitely.
// NOTE: LOW_BALANCE_RESUME applies to a SINGLE call (bot Quick IVR + outbound SIP).
// BULK campaigns enforce their own floor via BULK_CALL_MIN_WALLET (see _index.js /
// bulk-call-service). Both default to $20. Env-overridable for ops tuning.
const LOW_BALANCE_TRIGGER = parseFloat(process.env.CALL_LOW_BALANCE_TRIGGER || '1')  // USD threshold that activates the lock
const LOW_BALANCE_RESUME = parseFloat(process.env.CALL_LOW_BALANCE_RESUME || '20')   // USD minimum required to unlock calling

// ── Concurrency Guard: per-user outbound fund reservation ──────────────────
// A single wallet balance check at dial-time cannot prevent OVER-COMMITMENT
// when many outbound calls start almost simultaneously (the 2026-07-30 chatId
// 7898648919 [BillingLeak]: ~15 rapid calls all passed the balance check while
// the wallet was still funded, then collectively cost more than the balance).
// We now reserve an estimate of each in-flight call's not-yet-billed cost and
// subtract the reserved total from the available balance when authorizing the
// NEXT call. Reservations are released at hangup (+ a TTL safety-net so a
// missed hangup event can never strand funds forever). Purely in-memory & keyed
// by callControlId — safe to lose on restart (only affects concurrent gating).
const OUTBOUND_RESERVE_MINUTES = parseFloat(process.env.OUTBOUND_RESERVE_MINUTES || '2') // est. minutes reserved per concurrent call
const RESERVATION_TTL_MS = 2 * 60 * 60 * 1000 // 2h hard cap — auto-release stranded reservations
const _outboundReservations = {} // { [chatId]: { [callControlId]: { amount, timer } } }

function _reservedTotal(chatId) {
  const m = _outboundReservations[String(chatId)]
  if (!m) return 0
  let sum = 0
  for (const k in m) sum += (m[k]?.amount || 0)
  return sum
}
function _reserveOutbound(chatId, callControlId, amount) {
  if (!chatId || !callControlId || !(amount > 0)) return
  const cid = String(chatId)
  ;(_outboundReservations[cid] ||= {})
  // Replace any existing reservation for this call (idempotent on retries)
  _releaseOutbound(cid, callControlId)
  const timer = setTimeout(() => {
    log(`[Voice] ⏱️ Reservation TTL expired — auto-releasing $${amount.toFixed(2)} for chatId ${cid} call ${callControlId}`)
    _releaseOutbound(cid, callControlId)
  }, RESERVATION_TTL_MS)
  if (timer.unref) timer.unref()
  _outboundReservations[cid][callControlId] = { amount, timer }
  log(`[Voice] 🔒 Reserved $${amount.toFixed(2)} for chatId ${cid} call ${callControlId} (in-flight reserved total: $${_reservedTotal(cid).toFixed(2)})`)
}
function _releaseOutbound(chatId, callControlId) {
  const cid = String(chatId)
  const m = _outboundReservations[cid]
  if (!m || !m[callControlId]) return
  try { if (m[callControlId].timer) clearTimeout(m[callControlId].timer) } catch (_) { /* noop */ }
  delete m[callControlId]
  if (Object.keys(m).length === 0) delete _outboundReservations[cid]
}

// ── User Wallet Low Balance Notification System ──
// Thresholds for proactive warnings sent via Telegram bot
const USER_BALANCE_WARN = parseFloat(process.env.USER_BALANCE_WARN || '5')    // $5 — "getting low"
const USER_BALANCE_CRIT = parseFloat(process.env.USER_BALANCE_CRIT || '2')    // $2 — "critical"
const USER_BALANCE_EMPTY = parseFloat(process.env.USER_BALANCE_EMPTY || '0')  // $0 — "empty"

// ── Anti-spam design ──
// 1. Base cooldown: 24 hours per user — max 1 notification per day
// 2. Escalation bypass: If level WORSENS (warning→critical→empty), send immediately BUT max 2 escalations per 24h window
// 3. Same-level repeat: NEVER re-send same level within 24h (even if user tops up and drops again)
// 4. Post-call + periodic share same history — can't stack
// Result: Max 3 notifications per 24h absolute worst case (warning + critical + empty escalation)
const BALANCE_NOTIFY_COOLDOWN_MS = 24 * 60 * 60 * 1000
const _balanceNotifyHistory = {}  // { chatId: { level, ts, escalationCount, windowStart } }
const LEVEL_SEVERITY = { warning: 1, critical: 2, empty: 3 }
const MAX_ESCALATIONS_PER_DAY = 2  // After 2 escalations in 24h, stop completely

// ── Forwarding-specific low-balance nudge (minutes-based, destination-aware) ──
const FORWARD_LOW_MIN_THRESHOLD = parseInt(process.env.FORWARD_LOW_MIN_THRESHOLD || '10', 10) // warn when < N min of forwarding left
const FORWARD_LOW_NOTIFY_COOLDOWN_MS = 6 * 60 * 60 * 1000 // 6h safety re-nag gap
const _forwardLowNotifyHistory = {} // chatId -> { armed: bool, ts }

// ── FIX #9: MongoDB persistence for balance notify history ──
// Prevents mass-warning flood after redeployments by persisting anti-spam state.
let _balanceNotifyHistoryCol = null

/**
 * Load notification history from MongoDB into memory on startup.
 * Called during initVoiceService.
 */
async function _loadBalanceNotifyHistory(db) {
  try {
    _balanceNotifyHistoryCol = db.collection('balanceNotifyHistory')
    const docs = await _balanceNotifyHistoryCol.find({}).toArray()
    const now = Date.now()
    let loaded = 0
    for (const doc of docs) {
      // Only load entries still within cooldown window (skip stale ones)
      if (doc.ts && (now - doc.ts) < BALANCE_NOTIFY_COOLDOWN_MS) {
        _balanceNotifyHistory[doc._id] = {
          level: doc.level,
          ts: doc.ts,
          escalationCount: doc.escalationCount || 0,
          windowStart: doc.windowStart || doc.ts,
        }
        loaded++
      }
    }
    log(`[UserWalletMonitor] Loaded ${loaded} active notification histories from DB (${docs.length} total, ${docs.length - loaded} expired/skipped)`)
  } catch (e) {
    log(`[UserWalletMonitor] Warning: Failed to load notification history from DB: ${e.message}`)
  }
}

/**
 * Persist a single notification history entry to MongoDB.
 * Called after updating _balanceNotifyHistory[chatId].
 */
function _persistBalanceNotifyEntry(chatId, entry) {
  if (!_balanceNotifyHistoryCol) return
  _balanceNotifyHistoryCol.updateOne(
    { _id: chatId },
    { $set: { level: entry.level, ts: entry.ts, escalationCount: entry.escalationCount, windowStart: entry.windowStart } },
    { upsert: true }
  ).catch(e => log(`[UserWalletMonitor] DB persist error for ${chatId}: ${e.message}`))
}

/**
 * Post-call low balance notification — sends Telegram warning if wallet is low after billing.
 * Called after every billCallMinutesUnified charge. Deduplicates within 4h per level.
 * Includes loyalty tier info and top-up incentive.
 */
async function notifyLowBalance(chatId, phoneNumber) {
  try {
    // ⚠️ FIX: Skip group chats (negative chatIds)
    // Balance reminders should only go to individual users, not groups
    if (chatId < 0) {
      console.log(`[notifyLowBalance] Skipped group chat: ${chatId}`)
      return
    }

    const { getBalance } = require('./utils')
    const { usdBal } = await getBalance(_walletOf, chatId)
    const totalBal = usdBal

    let level = null
    let icon = ''
    let urgency = ''

    if (totalBal <= USER_BALANCE_EMPTY) {
      level = 'empty'
      icon = '🚨'
      urgency = `Your wallet is <b>empty</b>. All outbound calls and overage billing are now <b>paused</b>.`
    } else if (totalBal <= USER_BALANCE_CRIT) {
      level = 'critical'
      icon = '⚠️'
      urgency = `Your wallet is <b>critically low</b>. Calls may be disconnected mid-conversation.`
    } else if (totalBal <= USER_BALANCE_WARN) {
      level = 'warning'
      icon = '💡'
      urgency = `Your wallet balance is getting low. Top up soon to avoid call interruptions.`
    }

    if (!level) return // Balance is fine

    // ── Anti-spam gate ──
    const now = Date.now()
    const prev = _balanceNotifyHistory[chatId]
    if (prev) {
      const elapsed = now - prev.ts
      const windowElapsed = now - (prev.windowStart || prev.ts)
      // Reset 24h window if expired
      if (windowElapsed >= BALANCE_NOTIFY_COOLDOWN_MS) {
        // Fresh 24h window — allow this notification
      } else {
        const newSeverity = LEVEL_SEVERITY[level] || 0
        const prevSeverity = LEVEL_SEVERITY[prev.level] || 0
        if (newSeverity <= prevSeverity) {
          // Same or better level — skip (don't re-nag within 24h)
          return
        }
        // Escalation (worse level) — check escalation cap
        if ((prev.escalationCount || 0) >= MAX_ESCALATIONS_PER_DAY) {
          return // Hit daily escalation limit — stop completely
        }
      }
    }

    // Update history
    const windowStart = (prev && (now - (prev.windowStart || prev.ts)) < BALANCE_NOTIFY_COOLDOWN_MS)
      ? (prev.windowStart || prev.ts) : now
    const escalationCount = (prev && (now - (prev.windowStart || prev.ts)) < BALANCE_NOTIFY_COOLDOWN_MS)
      ? (prev.escalationCount || 0) + (prev.level !== level ? 1 : 0) : 0
    _balanceNotifyHistory[chatId] = { level, ts: now, escalationCount, windowStart }
    // FIX #9: Also persist post-call notification history
    _persistBalanceNotifyEntry(chatId, _balanceNotifyHistory[chatId])

    const balStr = `$${usdBal.toFixed(2)}`

    // Include loyalty tier incentive
    let tierLine = ''
    const webAcct = require('./cloudivr-web/notify.js').isWebChatId(chatId)
    // Loyalty tiers are a bot programme; web accounts don't have them.
    if (_loyalty && _walletOf && !webAcct) {
      try {
        const tier = await _loyalty.getUserTier(_walletOf, chatId)
        if (tier.discount > 0) {
          tierLine = `\n${tier.badge} Your <b>${tier.name}</b> tier gives you <b>${tier.discountPercent}% off</b> all calls & purchases!`
        } else if (tier.nextTier) {
          tierLine = `\n${tier.badge} Spend $${tier.spendToNext.toFixed(0)} more to unlock <b>${tier.nextTier.badge} ${tier.nextTier.name}</b> tier — <b>${Math.round(tier.nextTier.discount * 100)}% off</b> all calls & purchases!`
        }
      } catch (e) { /* ignore tier lookup errors */ }
    }

    const msg = [
      `${icon} <b>Low Wallet Balance</b>`,
      ``,
      `💰 Balance: <b>${balStr}</b>`,
      urgency,
      tierLine,
      ``,
      webAcct ? `💳 Top up anytime from <b>Wallet</b>.` : `💳 Top up via <b>👛 Wallet</b> in the bot menu.`,
    ].filter(Boolean).join('\n')

    _bot?.sendMessage(chatId, msg, { parse_mode: 'HTML' }).catch(() => {})
    log(`[WalletNotify] ${level.toUpperCase()} alert sent to ${chatId} — balance: ${balStr}`)
  } catch (e) {
    log(`[WalletNotify] Error checking balance for ${chatId}: ${e.message}`)
  }
}

/**
 * Forwarding-specific low-balance nudge. Fires after a forwarded call is billed (and from the
 * pre-call wallet gate) when the wallet can cover fewer than FORWARD_LOW_MIN_THRESHOLD minutes
 * of forwarding at the destination's rate. De-duplicated via a falling-edge + cooldown gate so
 * the user is nudged once per low-balance episode (re-armed once they top back up).
 */
async function notifyLowForwardingBalance(chatId, phoneNumber, destinationNumber) {
  try {
    if (!_walletOf || !_bot) return
    if (chatId < 0) return // skip group chats
    const { getBalance } = require('./utils')
    const { usdBal } = await getBalance(_walletOf, chatId)
    const rate = getCallRate(destinationNumber)
    if (!(rate > 0)) return
    const minutesLeft = Math.floor(usdBal / rate)
    const hist = _forwardLowNotifyHistory[chatId] || { armed: true, ts: 0 }
    // Comfortably above the threshold → re-arm (e.g., after a top-up) and stay quiet
    if (minutesLeft > FORWARD_LOW_MIN_THRESHOLD) {
      _forwardLowNotifyHistory[chatId] = { armed: true, ts: hist.ts }
      return
    }
    const now = Date.now()
    // Only nudge on the falling edge, or after the cooldown as a safety re-nag
    if (!hist.armed && (now - (hist.ts || 0)) < FORWARD_LOW_NOTIFY_COOLDOWN_MS) return
    _forwardLowNotifyHistory[chatId] = { armed: false, ts: now }
    const lang = await _getUserLang(chatId)
    const msg = _trans('vs.lowBalanceForward', lang, usdBal.toFixed(2), minutesLeft)
    if (msg) _bot?.sendMessage(chatId, msg, { parse_mode: 'HTML' }).catch(() => {})
    log(`[Voice] Forwarding low-balance nudge to ${chatId}: ~${minutesLeft} min left ($${usdBal.toFixed(2)}, rate $${rate})`)
  } catch (e) {
    log(`[Voice] Forwarding low-balance check error: ${e.message}`)
  }
}

/**
 * Periodic user wallet monitor — scans ALL users with wallets (not just phone users)
 * and sends proactive low-balance warnings via Telegram.
 * Includes loyalty tier info and top-up incentives.
 * Runs every 6 hours. Does NOT charge anything — just warns.
 */
async function runUserWalletMonitor() {
  if (!_walletOf || !_bot) return
  const { getBalance } = require('./utils')
  log('[UserWalletMonitor] Running periodic wallet scan (all users)...')

  try {
    // Scan ALL wallets — not just phone users
    const allWallets = await _walletOf.find({}).toArray()
    let warned = 0, scanned = 0, skippedWelcomeOnly = 0

    // ── FIX: Build set of users who made real deposits (wallet-topup or admin-credit) ──
    // Welcome-bonus-only users should NOT receive low-balance warnings — they never
    // deposited real money, so nagging them to "top up" is spam, not a useful reminder.
    const db = _walletOf.s?.db || _walletOf.s?.namespace?.db
    let realDepositChatIds = new Set()
    try {
      const txnCol = (typeof db === 'object' && db.collection) ? db.collection('transactions') : null
      if (txnCol) {
        const realTxns = await txnCol.find(
          { type: { $in: ['wallet-topup', 'admin-credit'] } },
          { projection: { chatId: 1 } }
        ).toArray()
        realDepositChatIds = new Set(realTxns.map(t => String(t.chatId)))
      }
    } catch (e) {
      log(`[UserWalletMonitor] Warning: Could not load real deposits — skipping welcome-only filter: ${e.message}`)
    }

    // Customers who just spent on a purchase get no reminder for an hour (the next scan picks them up).
    let justBought = new Set()
    try {
      const txnCol = (typeof db === 'object' && db.collection) ? db.collection('transactions') : null
      if (txnCol) justBought = new Set(await txnCol.distinct('chatId', { createdAt: { $gt: new Date(Date.now() - 3600000) }, amount: { $gte: 1 }, type: { $not: /topup|refund|credit|bonus|reward/i } }).then(l => l.map(String)))
    } catch (e) { log(`[UserWalletMonitor] Warning: recent purchases not loaded: ${e.message}`) }

    for (const wallet of allWallets) {
      const chatId = String(wallet._id) // Ensure string for consistency
      scanned++
      if (justBought.has(chatId)) continue

      try {
        // ⚠️ FIX: Skip group chats (negative chatIds)
        // Balance reminders should only go to individual users, not groups
        if (chatId < 0) {
          console.log(`[UserWalletMonitor] Skipped group chat: ${chatId}`)
          continue
        }

        const usdBal = (wallet.usdIn || 0) - (wallet.usdOut || 0)
        const totalBal = usdBal

        // Skip users who never had meaningful balance (never topped up)
        if ((wallet.usdIn || 0) < 1) continue

        // ── FIX: Skip welcome-bonus-only users ──
        // Users who only received the free welcome bonus and never deposited real money
        // should not be warned about low balance — it's spam, not a helpful reminder.
        if (realDepositChatIds.size > 0 && !realDepositChatIds.has(chatId)) {
          skippedWelcomeOnly++
          continue
        }

        let level = null
        if (totalBal <= USER_BALANCE_EMPTY) level = 'empty'
        else if (totalBal <= USER_BALANCE_CRIT) level = 'critical'
        else if (totalBal <= USER_BALANCE_WARN) level = 'warning'

        if (!level) continue

        // ── Anti-spam gate (same logic as post-call) ──
        const now = Date.now()
        const prev = _balanceNotifyHistory[chatId]
        if (prev) {
          const windowElapsed = now - (prev.windowStart || prev.ts)
          if (windowElapsed < BALANCE_NOTIFY_COOLDOWN_MS) {
            const newSeverity = LEVEL_SEVERITY[level] || 0
            const prevSeverity = LEVEL_SEVERITY[prev.level] || 0
            if (newSeverity <= prevSeverity) continue // Same or better — skip
            if ((prev.escalationCount || 0) >= MAX_ESCALATIONS_PER_DAY) continue // Hit daily cap
          }
        }

        const windowStart = (prev && (now - (prev.windowStart || prev.ts)) < BALANCE_NOTIFY_COOLDOWN_MS)
          ? (prev.windowStart || prev.ts) : now
        const escalationCount = (prev && (now - (prev.windowStart || prev.ts)) < BALANCE_NOTIFY_COOLDOWN_MS)
          ? (prev.escalationCount || 0) + (prev.level !== level ? 1 : 0) : 0
        _balanceNotifyHistory[chatId] = { level, ts: now, escalationCount, windowStart }
        // FIX #9: Persist to MongoDB so anti-spam state survives redeployments
        _persistBalanceNotifyEntry(chatId, _balanceNotifyHistory[chatId])
        const balStr = `$${usdBal.toFixed(2)}`
        const icon = level === 'empty' ? '🚨' : level === 'critical' ? '⚠️' : '💡'
        const urgency = level === 'empty'
          ? `Your wallet is <b>empty</b>. Outbound calls and overage billing are paused until you top up.`
          : level === 'critical'
            ? `Your balance is <b>critically low</b>. Active calls may be disconnected if balance runs out.`
            : `Your balance is getting low. Top up soon to avoid service interruptions.`

        // Loyalty tier incentive
        let tierLine = ''
        const webAcct = require('./cloudivr-web/notify.js').isWebChatId(chatId)
        if (_loyalty && _walletOf && !webAcct) {
          try {
            const tier = await _loyalty.getUserTier(_walletOf, chatId)
            if (tier.discount > 0) {
              tierLine = `\n${tier.badge} Your <b>${tier.name}</b> tier saves you <b>${tier.discountPercent}%</b> on all calls & purchases!`
            } else if (tier.nextTier) {
              tierLine = `\n${tier.badge} Spend $${tier.spendToNext.toFixed(0)} more to unlock <b>${tier.nextTier.badge} ${tier.nextTier.name}</b> — <b>${Math.round(tier.nextTier.discount * 100)}% off</b> all calls & purchases!`
            }
          } catch (e) { /* ignore */ }
        }

        // Check if user has active phone numbers for context
        let phoneLine = ''
        if (_phoneNumbersOf) {
          try {
            const phoneData = await _phoneNumbersOf.findOne({ _id: chatId })
            const activeNums = (phoneData?.val?.numbers || []).filter(n => n.status !== 'suspended' && n.status !== 'released').map(n => n.phoneNumber)
            if (activeNums.length > 0) {
              phoneLine = `\n📞 Active numbers: ${activeNums.join(', ')}`
            }
          } catch (e) { /* ignore */ }
        }

        const msg = [
          `${icon} <b>Wallet Balance Reminder</b>`,
          ``,
          `💰 Balance: <b>${balStr}</b>`,
          phoneLine,
          ``,
          urgency,
          tierLine,
          ``,
          webAcct ? `💳 Top up anytime from <b>Wallet</b>.` : `💳 Top up anytime via <b>👛 Wallet</b> in the bot menu.`,
        ].filter(Boolean).join('\n')

        // Inline keyboard adds a one-tap "💰 Top Up Wallet" button, surfaced
        // for CRITICAL or EMPTY severity (balance < $1) where seconds matter
        // and the user is mid-campaign (root-caused via @johngambino
        // 2026-05-05 01:08 UTC: $0.42 balance during an active IVR campaign
        // — the existing message ended with "Top up anytime via 👛 Wallet"
        // but gave the user nothing to tap, costing both us and them.)
        const severity = level  // alias for readability and test-grep
        const replyMarkup = (severity === 'critical' || severity === 'empty')
          ? { inline_keyboard: [[{ text: '💰 Top Up Wallet', callback_data: 'wallet_topup_quick' }]] }
          : undefined
        await _bot.sendMessage(chatId, msg, {
          parse_mode: 'HTML',
          ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
        }).catch(() => {})
        warned++
      } catch (e) { /* skip individual user errors */ }
    }

    log(`[UserWalletMonitor] Scan complete: ${scanned} wallets checked, ${warned} low-balance warnings sent, ${skippedWelcomeOnly} welcome-only users skipped`)

    // ── PRE-DIAL BLOCKLIST SCAN ──
    // After the wallet scan, identify SIP users with balance below LOW_BALANCE_TRIGGER
    // and add them to the instant-block list. This pre-populates the cache so even
    // FIRST calls from low-balance users are rejected in <1ms.
    try {
      if (_phoneNumbersOf) {
        let preDialBlocked = 0
        let preDialUnblocked = 0
        const allPhoneData = await _phoneNumbersOf.find({}).toArray()
        for (const phoneDoc of allPhoneData) {
          const chatId = String(phoneDoc._id) // Ensure string for consistency
          if (chatId < 0) continue // skip group chats
          const numbers = phoneDoc?.val?.numbers || []
          const sipCredentials = numbers.filter(n => n.telnyxSipUsername || n.sipUsername).map(n => ({
            sipUsername: n.telnyxSipUsername || n.sipUsername,
            phoneNumber: n.phoneNumber,
          }))
          if (sipCredentials.length === 0) continue

          // Get wallet balance
          try {
            const wallet = await _walletOf.findOne({ _id: chatId })
            const usdBal = (wallet?.usdIn || 0) - (wallet?.usdOut || 0)

            for (const cred of sipCredentials) {
              if (usdBal < LOW_BALANCE_TRIGGER) {
                // Below threshold → block
                if (!_sipPreDialBlocklist.has(cred.sipUsername)) {
                  addSipPreDialBlock(cred.sipUsername, chatId, 'low_balance', cred.phoneNumber)
                  preDialBlocked++
                }
              } else if (usdBal >= LOW_BALANCE_RESUME) {
                // Above resume threshold → unblock if previously blocked
                if (_sipPreDialBlocklist.has(cred.sipUsername)) {
                  removeSipPreDialBlock(cred.sipUsername)
                  preDialUnblocked++
                }
              }
            }
          } catch (e) { /* skip individual errors */ }
        }
        if (preDialBlocked > 0 || preDialUnblocked > 0) {
          log(`[UserWalletMonitor] PRE-DIAL: ${preDialBlocked} credential(s) blocked, ${preDialUnblocked} unblocked — ${_sipPreDialBlocklist.size} total in blocklist`)
        }
      }
    } catch (e) {
      log(`[UserWalletMonitor] PRE-DIAL scan error: ${e.message}`)
    }
  } catch (e) {
    log(`[UserWalletMonitor] Error: ${e.message}`)
  }
}

// Schedule periodic wallet monitor — every 6 hours
const USER_WALLET_MONITOR_INTERVAL = 6 * 60 * 60 * 1000
let _walletMonitorTimer = null
function initUserWalletMonitor() {
  // First run 2 minutes after startup
  setTimeout(() => {
    runUserWalletMonitor().catch(e => log(`[UserWalletMonitor] Startup scan error: ${e.message}`))
  }, 2 * 60 * 1000)
  // Then every 6 hours
  _walletMonitorTimer = setInterval(() => {
    runUserWalletMonitor().catch(e => log(`[UserWalletMonitor] Scheduled scan error: ${e.message}`))
  }, USER_WALLET_MONITOR_INTERVAL)
  log(`[UserWalletMonitor] Initialized — scanning every 6h (warn=$${USER_BALANCE_WARN}, crit=$${USER_BALANCE_CRIT}, empty=$${USER_BALANCE_EMPTY})`)
}

function checkSipRateLimit(sipUsername, destination) {
  const key = `${sipUsername}:${destination}`
  const now = Date.now()
  const entry = sipRateLimit[key]
  if (!entry || (now - entry.firstCallTime) > SIP_RATE_LIMIT_WINDOW) {
    sipRateLimit[key] = { count: 1, firstCallTime: now }
    return true // allowed
  }
  entry.count++
  if (entry.count > SIP_RATE_LIMIT_MAX) {
    return false // blocked
  }
  return true // allowed
}

// Answer the caller's leg, say why the call can't go through, then hang up.
async function sayAndHangup(callControlId, text) {
  try {
    await _telnyxApi.answerCall(callControlId)
    await _telnyxApi.speakOnCall(callControlId, text)
  } catch (e) { /* call may already be ended */ }
  setTimeout(() => { _telnyxApi.hangupCall(callControlId).catch(() => {}) }, 9000)
}

// Over the simultaneous-call limit: the caller hears a queued message + hold music until a line frees.
// Returns true when the call may proceed, false when it gave up (timeout or caller hung up).
async function queueUntilFree(chatId, callControlId, destination) {
  log(`[Voice] 📥 SIP QUEUE: chatId ${chatId} has ${sipQueue.liveCount(_activeCallsRaw, chatId)} live calls (max ${sipQueue.MAX_LIVE}) — queuing ${callControlId} → ${destination}`)
  try {
    await _telnyxApi.answerCall(callControlId)
    await _telnyxApi.speakOnCall(callControlId, 'All your lines are busy. Your call is queued and will connect automatically. Please hold.')
  } catch (e) { /* caller may have hung up */ }
  const music = setTimeout(() => { if (sipQueue.isQueued(callControlId)) _telnyxApi.playbackStart(callControlId, HOLD_MUSIC_URL, { loop: 'infinity' }).catch(() => {}) }, 7000)
  const lang = await _getUserLang(chatId)
  _bot?.sendMessage(chatId, _trans('vs.sipCallQueued', lang, formatPhone(destination), sipQueue.MAX_LIVE)
    || `⏳ Your call to ${formatPhone(destination)} is queued: you already have ${sipQueue.MAX_LIVE} calls connected. It connects automatically when one ends.`).catch(() => {})
  const result = await sipQueue.waitForSlot(_activeCallsRaw, chatId, callControlId)
  clearTimeout(music)
  log(`[Voice] 📤 SIP QUEUE: ${callControlId} → ${result}`)
  if (result === 'go') {
    await _telnyxApi.playbackStop(callControlId).catch(() => {})
    return true
  }
  _releaseOutbound(chatId, callControlId)
  if (result === 'timeout') {
    await _telnyxApi.playbackStop(callControlId).catch(() => {})
    await sayAndHangup(callControlId, 'All your lines are still busy. Please try again in a minute.')
  }
  return false
}

// Check if a from-number was recently rejected for low wallet balance
// Returns false if expired, true if still in cooldown. Uses escalating duration.
function isWalletRejectCooldown(fromNumber) {
  const entry = walletRejectCooldown[fromNumber]
  if (!entry) return false
  // Determine effective cooldown duration based on hit count (escalation)
  const effectiveCooldown = getEscalatedCooldownMs(entry.hitCount || 1)
  if (Date.now() - entry.timestamp > effectiveCooldown) {
    delete walletRejectCooldown[fromNumber]
    return false
  }
  // Increment hit count for escalation tracking
  entry.hitCount = (entry.hitCount || 1) + 1
  entry.lastHitAt = Date.now()
  return true
}

/**
 * Get the escalated cooldown duration based on consecutive hit count
 */
function getEscalatedCooldownMs(hitCount) {
  let duration = WALLET_REJECT_COOLDOWN_MS // base: 5min
  for (const tier of WALLET_COOLDOWN_ESCALATION) {
    if (hitCount >= tier.hits) {
      duration = tier.durationMs
    }
  }
  return duration
}

/**
 * Check if we should still send Telegram notifications for this cooldown entry
 * Returns true if notification should be sent, false if suppressed
 */
function shouldSendWalletCooldownNotification(fromNumber) {
  const entry = walletRejectCooldown[fromNumber]
  if (!entry) return true
  return (entry.notifyCount || 0) < WALLET_COOLDOWN_NOTIFY_MAX
}

/**
 * Record that a notification was sent for this cooldown entry
 */
function markWalletCooldownNotified(fromNumber) {
  const entry = walletRejectCooldown[fromNumber]
  if (entry) {
    entry.notifyCount = (entry.notifyCount || 0) + 1
  }
}

// Record a wallet rejection for a from-number
function setWalletRejectCooldown(fromNumber, chatId) {
  const existing = walletRejectCooldown[fromNumber]
  walletRejectCooldown[fromNumber] = {
    timestamp: Date.now(),
    chatId,
    hitCount: existing ? (existing.hitCount || 1) + 1 : 1,
    notifyCount: existing ? (existing.notifyCount || 0) : 0,
    lastHitAt: Date.now(),
  }
}

// Cleanup stale rate limit entries every 5 minutes
// Remove an old call session only when Telnyx confirms the call ended (non-Telnyx keys and anything past
// SESSION_HARD_CAP_MS go as before). Live calls are re-checked every 5 minutes.
const SESSION_HARD_CAP_MS = 6 * 3600 * 1000
const _walletEndNoticeAt = new Map() // chatId → last 'wallet ran out' notice (parallel calls end together)
const _aliveChecking = new Set()
function _expireIfDead(store, key, ageMs, onDelete) {
  const e = store[key]
  if (!e || _aliveChecking.has(key)) return
  if (e._aliveCheckedAt && Date.now() - e._aliveCheckedAt < 5 * 60000 && ageMs < SESSION_HARD_CAP_MS) return
  const drop = () => { if (store[key] !== e) return; onDelete?.(e); delete store[key]; log(`[Voice] Memory cleanup: removed ended session ${key} (age ${Math.round(ageMs / 60000)} min)`) }
  if (ageMs >= SESSION_HARD_CAP_MS || !String(key).startsWith('v3:') || !_telnyxApi?.isCallAlive) return drop()
  _aliveChecking.add(key)
  _telnyxApi.isCallAlive(key).then(alive => {
    if (alive === false) return drop()
    if (store[key]) store[key]._aliveCheckedAt = Date.now()
    if (alive) log(`[Voice] Long call still live — keeping session ${key} (${Math.round(ageMs / 60000)} min)`)
  }).catch(() => {}).finally(() => _aliveChecking.delete(key))
}

setInterval(() => {
  const now = Date.now()
  for (const key of Object.keys(sipRateLimit)) {
    if ((now - sipRateLimit[key].firstCallTime) > SIP_RATE_LIMIT_WINDOW * 2) {
      delete sipRateLimit[key]
    }
  }
  for (const key of Object.keys(walletRejectCooldown)) {
    const entry = walletRejectCooldown[key]
    const effectiveCooldown = getEscalatedCooldownMs(entry.hitCount || 1)
    if ((now - entry.timestamp) > effectiveCooldown * 2) {
      delete walletRejectCooldown[key]
    }
  }

  // Clean expired test credential block entries
  for (const [key, blockedAt] of _expiredTestBlockSet) {
    if (now - blockedAt > EXPIRED_TEST_BLOCK_DURATION * 2) {
      _expiredTestBlockSet.delete(key)
    }
  }

  // Clean expired recent test credential cache entries
  for (const [key, entry] of _recentTestCredentials) {
    if (now - entry.registeredAt > RECENT_TEST_CREDENTIAL_TTL * 2) {
      _recentTestCredentials.delete(key)
    }
  }

  // ── Memory Leak Prevention: Cleanup orphaned call session stores ──
  // Old Telnyx call sessions are removed only once Telnyx says the call is over, so a long call keeps
  // its end-of-call billing and its wallet guard (prod 2026-11-05: a 32-min transfer was never billed).
  // These stores rely on webhook events for cleanup. If webhooks are missed
  // (network glitch, server restart during active call), entries stay forever.
  // Clean up entries older than their max expected lifetime.
  // Fix #5: Reduced ACTIVE_CALL_MAX_AGE from 2h → 30min. No typical call on this
  // platform lasts 30 minutes, and the old 2h threshold let orphans accumulate to 133-140.
  const ACTIVE_CALL_MAX_AGE = 30 * 60 * 1000          // 30 minutes (was 2 hours)
  const IVR_SESSION_MAX_AGE = 15 * 60 * 1000           // 15 minutes for IVR sessions (was 30)
  const BRIDGE_TRANSFER_MAX_AGE = 30 * 60 * 1000       // 30 minutes for bridge transfers (was 1h)
  const HOLD_TRANSFER_MAX_AGE = 5 * 60 * 1000          // 5 minutes for pending hold transfers (was 10)
  const NATIVE_TRANSFER_MAX_AGE = 5 * 60 * 1000        // 5 minutes for native transfers (was 10)

  let cleaned = 0

  // activeCalls: each entry has startedAt timestamp
  for (const key of Object.keys(activeCalls)) {
    const entry = activeCalls[key]
    // CallEngine call whose Asterisk channel is gone (its hangup went to the other slot during a blue/green flip).
    if (String(key).startsWith('ae:') && entry?.startedAt && now - new Date(entry.startedAt).getTime() > 120000 && !_aliveChecking.has(key)) {
      _aliveChecking.add(key)
      require('./callengine').ari().get(`/channels/${encodeURIComponent(key.slice(3))}`, { timeout: 5000 })
        .then(() => {}, (err) => { if (err.response?.status === 404 && activeCalls[key] === entry) { if (entry._limitTimer) clearInterval(entry._limitTimer); delete activeCalls[key]; log(`[Voice] Memory cleanup: removed ended CallEngine session ${key} (channel gone)`) } })
        .finally(() => _aliveChecking.delete(key))
    }
    if (entry?.startedAt && (now - new Date(entry.startedAt).getTime()) > ACTIVE_CALL_MAX_AGE) {
      _expireIfDead(activeCalls, key, now - new Date(entry.startedAt).getTime(), e => { if (e._limitTimer) clearInterval(e._limitTimer) })
    }
  }

  // outboundIvrCalls: each entry has startTime (Date.now()) or startedAt or createdAt
  for (const key of Object.keys(outboundIvrCalls)) {
    const entry = outboundIvrCalls[key]
    const ts = entry?.startedAt || entry?.createdAt || entry?.startTime
    // Same as above: a CallEngine IVR call whose channel is gone no longer counts as live (it held deploy drains).
    const t0 = ts instanceof Date ? ts.getTime() : new Date(ts || 0).getTime()
    if (String(key).startsWith('ae:') && t0 && now - t0 > 120000 && !_aliveChecking.has(key)) {
      _aliveChecking.add(key)
      require('./callengine').ari().get(`/channels/${encodeURIComponent(key.slice(3))}`, { timeout: 5000 })
        .then(() => {}, (err) => { if (err.response?.status === 404 && outboundIvrCalls[key] === entry) { if (entry._limitTimer) clearInterval(entry._limitTimer); delete outboundIvrCalls[key]; log(`[Voice] Memory cleanup: removed ended CallEngine IVR session ${key} (channel gone)`) } })
        .finally(() => _aliveChecking.delete(key))
    }
    if (ts && (now - (ts instanceof Date ? ts.getTime() : ts)) > IVR_SESSION_MAX_AGE) {
      _expireIfDead(outboundIvrCalls, key, now - (ts instanceof Date ? ts.getTime() : ts), e => { if (e._limitTimer) clearInterval(e._limitTimer) })
    }
  }

  // twilioIvrSessions: check for startTime, createdAt or startedAt
  for (const key of Object.keys(twilioIvrSessions)) {
    const entry = twilioIvrSessions[key]
    const ts = entry?.createdAt || entry?.startedAt || entry?.startTime
    // The Twilio account is closed, so a Twilio IVR session can't still be live after 10 minutes.
    if (ts && (now - (ts instanceof Date ? ts.getTime() : new Date(ts).getTime())) > Math.min(IVR_SESSION_MAX_AGE, 10 * 60000)) {
      delete twilioIvrSessions[key]
      cleaned++
    }
  }

  // pendingHoldTransfers: short-lived, clean aggressively
  for (const key of Object.keys(pendingHoldTransfers)) {
    const entry = pendingHoldTransfers[key]
    const ts = entry?.createdAt
    if (ts && (now - new Date(ts).getTime()) > HOLD_TRANSFER_MAX_AGE) {
      delete pendingHoldTransfers[key]
      cleaned++
    }
  }

  // activeBridgeTransfers: check startedAt or createdAt
  for (const key of Object.keys(activeBridgeTransfers)) {
    const entry = activeBridgeTransfers[key]
    const ts = entry?.startedAt || entry?.createdAt
    if (ts && (now - new Date(ts).getTime()) > BRIDGE_TRANSFER_MAX_AGE) {
      _expireIfDead(activeBridgeTransfers, key, now - new Date(ts).getTime())
    }
  }

  // pendingNativeTransfers: short-lived
  for (const key of Object.keys(pendingNativeTransfers)) {
    const entry = pendingNativeTransfers[key]
    const ts = entry?.createdAt || entry?.initiatedAt
    if (ts && (now - (ts instanceof Date ? ts.getTime() : ts)) > NATIVE_TRANSFER_MAX_AGE) {
      if (entry._timeout) clearTimeout(entry._timeout)
      delete pendingNativeTransfers[key]
      cleaned++
    }
  }

  // ivrTransferLegs: check for timeout or age
  for (const key of Object.keys(ivrTransferLegs)) {
    const entry = ivrTransferLegs[key]
    const ts = entry?.createdAt || entry?.startedAt || entry?.startTime
    if (ts && (now - (ts instanceof Date ? ts.getTime() : ts)) > IVR_SESSION_MAX_AGE) {
      _expireIfDead(ivrTransferLegs, key, now - (ts instanceof Date ? ts.getTime() : ts), e => { if (e._transferTimeout) clearTimeout(e._transferTimeout) })
    }
  }

  if (cleaned > 0) {
    log(`[Voice] Memory cleanup: removed ${cleaned} orphaned session(s). Current: activeCalls=${Object.keys(activeCalls).length}, outboundIvr=${Object.keys(outboundIvrCalls).length}, twilioIvr=${Object.keys(twilioIvrSessions).length}, bridges=${Object.keys(activeBridgeTransfers).length}`)
  }
}, 60000) // Fix #5: Run cleanup every 60s (was 300s/5min) — reduces orphan accumulation

/**
 * Twilio direct call fallback — used when Telnyx SIP transfer fails
 * (e.g., auto-routing race condition killed the call before transfer).
 * Creates a fresh outbound call via Twilio REST API.
 */
// A bridge that cannot be established is abandoned WITHOUT any fallback PSTN call. The old "Twilio direct
// call" fallback dialled the destination after the SIP caller was already gone → unbillable ghost calls
// (prod audit 2026-09-16: 32/week, 4 answered by real people).
async function _abandonBridge({ chatId, num, destination, bridgeId, callControlId, reason, notify = true }) {
  log(`[Voice] Outbound SIP (Twilio): bridge abandoned — ${reason}. ${num.phoneNumber} → ${destination}. No fallback call placed.`)
  if (bridgeId) delete pendingBridges[bridgeId]
  if (!notify) return
  await _telnyxApi.hangupCall(callControlId).catch(() => {})
  _releaseOutbound(chatId, callControlId)
  const lang = await _getUserLang(chatId)
  const msg = _trans('vs.outboundCallFailedRouting', lang, formatPhone(num.phoneNumber), formatPhone(destination))
  if (msg) _bot?.sendMessage(chatId, msg, { parse_mode: 'HTML' }).catch(() => {})
}

function initVoiceService(deps) {
  if (deps.phoneNumbersOf) sipLogins.loadKnown(deps.phoneNumbersOf, log)
  _bot = deps.bot
  _phoneNumbersOf = deps.phoneNumbersOf
  _phoneLogs = deps.phoneLogs
  _telnyxApi = deps.telnyxApi
  // SignalWire RELAY calls arrive as Telnyx-shaped events on the same handler.
  require('./signalwire').voice.start((evt) => {
    const p = evt.data.payload
    log(`📞 SignalWire voice event: ${evt.data.event_type} | from=${p.from} | to=${p.to}`)
    return handleVoiceWebhook({ body: evt }, { sendStatus() {}, status() { return this }, send() {}, json() {} })
  }).catch((e) => log(`[Voice] SignalWire voice start failed: ${e.message}`))
  require('./callengine').start((evt) => {
    log(`📞 CallEngine voice event: ${evt.data.event_type} | from=${evt.data.payload.from} | to=${evt.data.payload.to}`)
    return handleVoiceWebhook({ body: evt }, { sendStatus() {}, status() { return this }, send() {}, json() {} })
  }).catch((e) => log(`[Voice] CallEngine start failed: ${e.message}`))
  require('./infobip').voice.setSink((evt) => {
    log(`📞 Infobip voice event: ${evt.data.event_type} | from=${evt.data.payload.from} | to=${evt.data.payload.to}`)
    return handleVoiceWebhook({ body: evt }, { sendStatus() {}, status() { return this }, send() {}, json() {} })
  })
  _telnyxResources = deps.telnyxResources
  _translation = deps.translation
  _ivrAnalytics = deps.ivrAnalytics
  _walletOf = deps.walletOf
  _payments = deps.payments
  _nanoid = deps.nanoid
  _twilioSipDomain = deps.twilioSipDomainName || null
  _selfUrl = deps.selfUrl || null
  _twilioService = deps.twilioService || null
  _state = deps.state || null
  _loyalty = deps.loyalty || null
  _testOutboundSipMatch = deps.testOutboundSipMatch || null
  _notifyAdmin = deps.notifyAdmin || null

  // FIX #9: Load persisted notification history from MongoDB to prevent mass-warning on deploy
  if (deps.db) {
    _db = deps.db
    _cidRefusedCol = deps.db.collection('cidRefused')
    _loadBalanceNotifyHistory(deps.db).catch(e => log(`[VoiceService] Failed to load balance history: ${e.message}`))
    // Call-session persistence — survive blue/green cutovers & crashes (see call-session-store.js).
    callSessionStore.init(deps.db).then(ok => {
      if (!ok) return
      callSessionStore.loadAll(_callSessionStores).catch(e => log(`[VoiceService] call-session warm-load failed: ${e.message}`))
      if (!_callSessionSnapshotTimer) {
        _callSessionSnapshotTimer = setInterval(() => {
          try { callSessionStore.snapshot(_callSessionStores) } catch (_) { /* noop */ }
        }, CALL_SESSION_SNAPSHOT_MS)
        if (_callSessionSnapshotTimer.unref) _callSessionSnapshotTimer.unref()
      }
    }).catch(e => log(`[VoiceService] call-session-store init failed: ${e.message}`))
    // Every customer SignalWire number gets linked to Bird so Bird can place its outbound calls.
    require('./active-slot').singletonInterval('bird-autolink', () => birdAutoLinkTick().catch(e => log(`[BirdVerify] auto-link: ${e.message}`)), 3 * 60000)
    // Telnyx SIP-trunk numbers: tell the SIP server which brand answers each one (re-sent after every reconnect).
    require('./callengine').onConnect(() => telnyxDidSync().catch(e => log(`[TelnyxSIP] DID sync: ${e.message}`)))
    require('./active-slot').singletonInterval('telnyx-did-sync', () => telnyxDidSync().catch(e => log(`[TelnyxSIP] DID sync: ${e.message}`)), 5 * 60000)
  }

  // PRE-DIAL: Load blocklist from DB + run initial scan after a delay
  setTimeout(() => {
    _loadSipPreDialBlocklist().catch(e => log(`[VoiceService] Failed to load pre-dial blocklist: ${e.message}`))
  }, 5000)

  log('[VoiceService] Initialized with IVR + Recording + Analytics + Limits + Overage billing + SIP Bridge + Twilio IVR + Loyalty Discounts + Pre-Dial Prevention')
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// USAGE LIMIT HELPERS
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

/**
 * Check if a phone number is US or Canada (+1 prefix)
 */
function isUSCanada(phoneNumber) {
  const clean = (phoneNumber || '').replace(/[^+\d]/g, '')
  return clean.startsWith('+1')
}

/**
 * Get per-minute overage rate based on destination country
 * US/Canada (+1): OVERAGE_RATE_MIN ($0.15)
 * International: CALL_FORWARDING_RATE_MIN ($0.50)
 */
function getCallRate(destinationNumber) {
  // High-cost destinations (satellite/premium blocked → recovery rate; expensive
  // prefixes → cost×markup surcharge). null for standard → apply US/CA vs intl below.
  const hc = dialGuard.getHighCostRate(destinationNumber)
  if (hc != null) return hc
  return isUSCanada(destinationNumber) ? OVERAGE_RATE_MIN : CALL_FORWARDING_RATE_MIN
}

// ── IVR outbound base rate (same as bulk IVR) — plan minutes are for inbound only ──
const IVR_CALL_RATE = parseFloat(process.env.BULK_CALL_RATE_PER_MIN || '0.15')
const IVR_CALL_TYPES = ['IVR_Outbound', 'IVR_Transfer', 'IVR_Outbound_Twilio']

/**
 * Per-minute rate for Quick IVR / Bulk IVR product legs (IVR_Outbound + IVR_Transfer).
 * Policy (user directive 2026-08-07): US/Canada (+1) = the IVR flat rate ($0.15/min);
 * INTERNATIONAL (non-US/CA) = the $0.50/min forwarding rate — an international IVR leg is a
 * real international outbound PSTN cost. Applied identically on Telnyx & Twilio (parity).
 */
function getIvrCallRate(destinationNumber) {
  // High-cost destinations override the flat IVR rate (satellite/premium → recovery;
  // expensive prefixes → cost×markup surcharge). null for standard → US/CA vs intl below.
  const hc = dialGuard.getHighCostRate(destinationNumber)
  if (hc != null) return hc
  return isUSCanada(destinationNumber) ? IVR_CALL_RATE : CALL_FORWARDING_RATE_MIN
}

function getMinuteLimit(planKey) {
  const plan = plans[planKey]
  if (!plan) return 0
  if (plan.minutes === 'Unlimited') return Infinity
  return plan.minutes || 0
}

function getSmsLimit(planKey) {
  const plan = plans[planKey]
  if (!plan) return 0
  return plan.sms || 0
}

// Limits are ONE shared allowance for a main line and its extra lines (main line's plan). Pass the owner's
// numbers array; without it only `num` itself is counted.
function isMinuteLimitReached(num, numbers) {
  const u = planLifecycle.poolUsage(numbers || [num], num)
  return u.minuteLimit !== Infinity && u.minutesUsed >= u.minuteLimit
}

function isSmsLimitReached(num, numbers) {
  const u = planLifecycle.poolUsage(numbers || [num], num)
  return u.smsUsed >= u.smsLimit
}

// Atomically increment minutesUsed for a phone number in DB
async function incrementMinutesUsed(chatId, phoneNumber, minutes) {
  try {
    // BUGFIX: Use MongoDB atomic $inc to prevent race conditions.
    // Previous approach: read numbers → modify minutesUsed → write back entire array
    // This caused concurrent IVR/forwarding setting changes to be overwritten.
    // Now: atomically increment minutesUsed on the specific array element, then read back.
    await require('./live-number').updateLive(_phoneNumbersOf, chatId, phoneNumber,
      { $inc: { 'val.numbers.$.minutesUsed': minutes } }
    )

    // Read back updated state for billing calculations — shared allowance of the main line + its extra lines
    const userData = await get(_phoneNumbersOf, chatId)
    const numbers = userData?.numbers || []
    const num = numbers.find(n => n.phoneNumber === phoneNumber)
    if (!num) return { used: 0, limit: 0, overageMinutes: 0 }

    const pool = planLifecycle.poolUsage(numbers, num)
    const used = pool.minutesUsed
    const limit = pool.minuteLimit

    if (limit !== Infinity && used >= limit && !pool.main._minLimitNotified) {
      // Atomically set the notification flag (on the main line) — no array overwrite
      await require('./live-number').updateLive(_phoneNumbersOf, chatId, pool.main.phoneNumber,
        { $set: { 'val.numbers.$._minLimitNotified': true } }
      )
      const lang = await _getUserLang(chatId)
      const msg = _trans('vs.planMinutesExhausted', lang, formatPhone(phoneNumber), used, limit)
      if (msg) _bot?.sendMessage(chatId, msg, { parse_mode: 'HTML' }).catch(() => {})
    }

    const overageMinutes = limit !== Infinity ? Math.max(0, used - limit) : 0
    return { used, limit, overageMinutes }
  } catch (e) {
    log(`[Voice] incrementMinutesUsed error: ${e.message}`)
    return { used: 0, limit: 0, overageMinutes: 0 }
  }
}

/**
 * Unified billing: Plan minutes first → wallet overage at destination-based rate
 * Works for ALL call types: inbound, forwarded, SIP outbound, IVR outbound, IVR transfer
 *
 * @param {string} chatId - User's chat ID
 * @param {string} phoneNumber - User's phone number (plan minutes are tracked here)
 * @param {number} minutesBilled - Minutes to bill
 * @param {string} destinationNumber - The remote party number (determines overage rate)
 * @param {string} callType - Label for payment logs (e.g. 'Inbound', 'Forwarding', 'SIPOutbound', 'IVR_Outbound', 'IVR_Transfer')
 * @returns {{ planMinUsed: number, overageMin: number, overageCharge: number, rate: number }}
 */
// Telephony infrastructure surcharge per wallet-billed minute on Retell-sourced numbers (extra carrier legs).
const TELEPHONY_SURCHARGE = parseFloat(process.env.TELEPHONY_SURCHARGE_PER_MIN || '0.05')
const surchargeOfNum = (num) => (num?.provider === 'retell' ? TELEPHONY_SURCHARGE : 0)
// Plivo numbers carry the surcharge on forwarded minutes only.
const FORWARD_TYPES = ['Forwarding', 'Bridge_Transfer', 'Plivo_Forwarding']
let _rtNums = null, _rtAt = 0, _plNums = null
async function surchargeFor(phoneNumber, callType = null) {
  if (!TELEPHONY_SURCHARGE || !_phoneNumbersOf) return 0
  if (!_rtNums || Date.now() - _rtAt > 300000) {
    const docs = await _phoneNumbersOf.find({ 'val.numbers.provider': 'retell' }).project({ 'val.numbers.phoneNumber': 1, 'val.numbers.provider': 1 }).toArray().catch(() => null)
    const pl = await _phoneNumbersOf.find({ 'val.numbers.provider': 'plivo' }).project({ 'val.numbers.phoneNumber': 1, 'val.numbers.provider': 1 }).toArray().catch(() => null)
    if (docs) { _rtNums = new Set(docs.flatMap(d => (d.val?.numbers || []).filter(n => n.provider === 'retell').map(n => n.phoneNumber))); _rtAt = Date.now() }
    if (pl) _plNums = new Set(pl.flatMap(d => (d.val?.numbers || []).filter(n => n.provider === 'plivo').map(n => n.phoneNumber)))
  }
  if (_plNums?.has(phoneNumber)) return FORWARD_TYPES.includes(callType) ? TELEPHONY_SURCHARGE : 0
  return _rtNums?.has(phoneNumber) ? TELEPHONY_SURCHARGE : 0
}
const surchargeNote = (x) => (x ? ` · incl. $${x}/min telephony infrastructure surcharge` : '')

// ━━━ Outbound call types: charge wallet directly, do NOT use plan minutes ━━━
const OUTBOUND_CALL_TYPES = [
  'SIPOutbound', 'Forwarding', 'Bridge_Transfer', 'Plivo_Forwarding',
  'IVR_Outbound', 'IVR_Transfer',
  'IVR_Outbound_Twilio', 'Twilio_SIP_Bridge', 'Twilio_SIP_Outbound', 'Twilio_Forwarding',
  'Telnyx_SIP_Leg', 'AutoRoute_SIPOutbound',
]

async function billCallMinutesUnified(chatId, phoneNumber, minutesBilled, destinationNumber, callType, callRef = null) {
  if (minutesBilled <= 0) return { planMinUsed: 0, overageMin: 0, overageCharge: 0, rate: 0, used: 0, limit: 0 }

  // IVR product legs: US/CA at flat IVR rate, INTERNATIONAL at the $0.50 forwarding rate
  // (user policy 2026-08-07). Non-IVR legs: destination-based rate (getCallRate).
  let baseRate = IVR_CALL_TYPES.includes(callType) ? getIvrCallRate(destinationNumber) : getCallRate(destinationNumber)
  const isOutbound = OUTBOUND_CALL_TYPES.includes(callType)

  // ━━━ LOYALTY TIER DISCOUNT — applies to all call billing ━━━
  let loyaltyDiscount = 0
  let tierInfo = null
  let rate = baseRate
  if (_loyalty && _walletOf) {
    try {
      tierInfo = await _loyalty.getUserTier(_walletOf, chatId)
      if (tierInfo && tierInfo.discount > 0) {
        loyaltyDiscount = tierInfo.discount
        rate = +(baseRate * (1 - loyaltyDiscount)).toFixed(4)
        log(`[Voice] Loyalty discount: ${tierInfo.badge} ${tierInfo.name} (${tierInfo.discountPercent}% off) — rate $${baseRate} → $${rate} for ${callType}`)
      }
    } catch (e) { log(`[Voice] Loyalty tier lookup error: ${e.message}`) }
  }
  const surcharge = await surchargeFor(phoneNumber, callType).catch(() => 0)
  if (surcharge) rate = +(rate + surcharge).toFixed(4)
  const sNote = surchargeNote(surcharge)
  const discountLine = tierInfo && loyaltyDiscount > 0
    ? `\n${tierInfo.badge} <b>${tierInfo.name} ${tierInfo.discountPercent}% off</b> applied`
    : ''

  // ━━━ OUTBOUND: Charge wallet directly — plan minutes are for inbound only ━━━
  if (isOutbound) {
    const totalCharge = +(minutesBilled * rate).toFixed(4)
    try {
      if (_walletOf) {
        const deductResult = await smartWalletDeduct(_walletOf, chatId, totalCharge, {
          type: 'outbound_call', callType,
          description: `Outbound ${callType}: ${phoneNumber} → ${destinationNumber} (${minutesBilled} min × $${rate})${sNote}`,
          destination: destinationNumber, phoneNumber,
          callRef, // idempotency key — duplicate webhooks for same callRef will no-op
        })
        if (deductResult.success) {
          if (deductResult.idempotent) {
            log(`[Voice] Outbound idempotent: $${totalCharge.toFixed(2)} for ${callType} (${callRef}) already billed — skipping notifications`)
            return { planMinUsed: 0, overageMin: minutesBilled, overageCharge: totalCharge, rate, used: 0, limit: 0, idempotent: true }
          }
          const ref = _nanoid?.() || `out_${callType}_${Date.now()}`
          const chargedStr = deductResult.currency === 'ngn' ? `₦${deductResult.chargedNgn}` : `$${totalCharge.toFixed(2)}`
          if (_payments) set(_payments, ref, `Outbound,${callType},$${totalCharge.toFixed(2)},${chatId},${phoneNumber},${destinationNumber},${new Date()}${deductResult.currency === 'ngn' ? `,${deductResult.chargedNgn} NGN` : ''},loyaltyDiscount=${loyaltyDiscount}`)
          log(`[Voice] Outbound billed: ${chargedStr} (${minutesBilled} min × $${rate} ${isUSCanada(destinationNumber) ? 'US/CA' : 'Intl'}) for ${callType}`)
          const lang = await _getUserLang(chatId)
          const region = isUSCanada(destinationNumber) ? 'US/CA' : 'International'
          const msg = _trans('vs.callTypeCharge', lang, callType, minutesBilled, rate, chargedStr, region, discountLine)
          if (msg) _bot?.sendMessage(chatId, msg, { parse_mode: 'HTML' }).catch(() => {})
        } else {
          // ── Hard-fail path REPLACED (2026-07-31 BillingLeak fix): ──
          // smartWalletDeduct is atomic-conditional and silently no-ops when the
          // wallet can't cover an ALREADY-CONNECTED outbound call — the call was
          // delivered but $0 was billed, permanently LOSING the revenue. This is
          // exactly the [BillingLeak] alerts seen for chatId 7898648919 on
          // 2026-07-30 (rapid concurrent dialing drained the wallet below the
          // per-call cost, so the deferred settlement for the last few calls
          // failed). There is NO owedUsd-recovery anywhere, so those rows were a
          // true loss.
          //
          // The service is already rendered, so it MUST be billed. We now
          // FORCE-SETTLE the charge as recoverable debt (balance may go
          // negative), mirroring the retroactive-ivr-billing precedent. The debt
          // nets out on the user's next deposit (balance = usdIn - usdOut), and
          // the LOW_BALANCE_LOCK (<$1) already blocks fresh calls while negative,
          // so this cannot be abused to accumulate unbounded debt. Idempotent via
          // callRef → duplicate hangup webhooks never double-charge.
          const debtResult = await forceWalletDebit(_walletOf, chatId, totalCharge, {
            type: 'outbound_call', callType,
            description: `Outbound ${callType} (settled as debt): ${phoneNumber} → ${destinationNumber} (${minutesBilled} min × $${rate})`,
            destination: destinationNumber, phoneNumber,
            callRef,
          })
          if (debtResult.idempotent) {
            log(`[Voice] Outbound debt-settle idempotent: $${totalCharge.toFixed(2)} for ${callType} (${callRef}) already billed — skipping`)
            return { planMinUsed: 0, overageMin: minutesBilled, overageCharge: totalCharge, rate, used: 0, limit: 0, idempotent: true }
          }
          const newBal = debtResult.balanceAfter || 0
          log(`[Voice] ⚠️ Outbound charge FORCE-SETTLED as debt: $${totalCharge.toFixed(2)} for ${callType} — service delivered, balance now $${newBal.toFixed(2)} (recovered on next top-up)`)
          if (_payments) {
            const ref = _nanoid?.() || `debt_${callType}_${Date.now()}`
            set(_payments, ref, `Outbound,${callType},$${totalCharge.toFixed(2)},${chatId},${phoneNumber},${destinationNumber},${new Date()},settledAsDebt=true`)
          }
          try {
            const lang = await _getUserLang(chatId)
            const dmMsg = ({
              en: `⚠️ <b>Outbound call charged — wallet now negative</b>\n\n📞 ${phoneNumber} → ${destinationNumber} (${minutesBilled} min, $${totalCharge.toFixed(2)})\n💳 Balance: <b>$${newBal.toFixed(2)}</b>\n\nThis charge was applied on credit. Top up your wallet to clear it — further outbound calls are locked until your balance is positive.`,
              fr: `⚠️ <b>Appel sortant facturé — solde négatif</b>\n\n📞 ${phoneNumber} → ${destinationNumber} (${minutesBilled} min, $${totalCharge.toFixed(2)})\n💳 Solde: <b>$${newBal.toFixed(2)}</b>\n\nRechargez votre portefeuille pour régler ce montant — les appels sortants sont bloqués tant que le solde est négatif.`,
              zh: `⚠️ <b>拨出电话已计费 — 钱包余额为负</b>\n\n📞 ${phoneNumber} → ${destinationNumber}（${minutesBilled} 分钟，$${totalCharge.toFixed(2)}）\n💳 余额: <b>$${newBal.toFixed(2)}</b>\n\n此费用以信用方式扣除。请充值以结清，余额为负时拨出电话将被锁定。`,
              hi: `⚠️ <b>आउटबाउंड कॉल शुल्क लिया गया — वॉलेट अब ऋणात्मक</b>\n\n📞 ${phoneNumber} → ${destinationNumber} (${minutesBilled} मिनट, $${totalCharge.toFixed(2)})\n💳 शेष: <b>$${newBal.toFixed(2)}</b>\n\nयह शुल्क उधार पर लिया गया। इसे चुकाने के लिए टॉप-अप करें — शेष ऋणात्मक रहने तक आउटबाउंड कॉल लॉक रहेंगी।`,
            }[lang] || `⚠️ <b>Outbound call charged — wallet now negative</b>\n\n📞 ${phoneNumber} → ${destinationNumber} (${minutesBilled} min, $${totalCharge.toFixed(2)})\n💳 Balance: <b>$${newBal.toFixed(2)}</b>\n\nTop up your wallet to clear it — outbound calls are locked until your balance is positive.`)
            _bot?.sendMessage(chatId, dmMsg, { parse_mode: 'HTML', reply_markup: { inline_keyboard: [[{ text: '💰 Top Up Now', callback_data: 'wallet_topup_quick' }]] } }).catch(() => {})
          } catch (_) { /* noop */ }
          if (_notifyAdmin) {
            _notifyAdmin(`💸 [BillingRecovered] $${totalCharge.toFixed(2)} ${callType} settled as DEBT (was a leak)\nchatId: <code>${chatId}</code>\n${phoneNumber} → ${destinationNumber}\nminutes: ${minutesBilled} · rate: $${rate}\nbalance now: $${newBal.toFixed(2)} (recovers on next top-up)`).catch(() => {})
          }
        }
      }
    } catch (e) { log(`[Voice] Outbound charge error: ${e.message}`) }
    return { planMinUsed: 0, overageMin: minutesBilled, overageCharge: totalCharge, rate, used: 0, limit: 0 }
  }

  // ━━━ INBOUND: Use plan minutes first, then overage from wallet ━━━
  // Step 1: Increment plan minutes
  const { used, limit, overageMinutes } = await incrementMinutesUsed(chatId, phoneNumber, minutesBilled)

  // Step 2: If there are overage minutes, charge wallet at discounted rate
  let overageCharge = 0
  if (overageMinutes > 0 && _walletOf) {
    const previousUsed = used - minutesBilled
    const previousOverage = limit !== Infinity ? Math.max(0, previousUsed - limit) : 0
    const newOverageMin = overageMinutes - previousOverage
    if (newOverageMin > 0) {
      overageCharge = newOverageMin * rate
      try {
        const deductResult = await smartWalletDeduct(_walletOf, chatId, overageCharge, {
          type: 'overage_charge', callType,
          description: `Overage ${callType}: ${phoneNumber} → ${destinationNumber} (${newOverageMin} min × $${rate})${sNote}`,
          destination: destinationNumber, phoneNumber,
        })
        if (deductResult.success) {
          const ref = _nanoid?.() || `ov_${callType}_${Date.now()}`
          const chargedStr = deductResult.currency === 'ngn' ? `₦${deductResult.chargedNgn}` : `$${overageCharge.toFixed(2)}`
          if (_payments) set(_payments, ref, `Overage,${callType},$${overageCharge.toFixed(2)},${chatId},${phoneNumber},${destinationNumber},${new Date()}${deductResult.currency === 'ngn' ? `,${deductResult.chargedNgn} NGN` : ''},loyaltyDiscount=${loyaltyDiscount}`)
          log(`[Voice] Overage billed: ${chargedStr} (${newOverageMin} min × $${rate} ${isUSCanada(destinationNumber) ? 'US/CA' : 'Intl'}) for ${callType}`)
          const lang = await _getUserLang(chatId)
          const region = isUSCanada(destinationNumber) ? 'US/CA' : 'International'
          const msg = _trans('vs.overageCharge', lang, newOverageMin, rate, chargedStr, region, discountLine)
          if (msg) _bot?.sendMessage(chatId, msg, { parse_mode: 'HTML' }).catch(() => {})
        }
      } catch (e) { log(`[Voice] Overage charge error: ${e.message}`) }
    }
  }

  const planMinUsed = minutesBilled - (overageMinutes > 0 ? Math.min(minutesBilled, overageMinutes) : 0)
  log(`[Voice] Billed ${callType}: ${minutesBilled} min (${planMinUsed} plan + ${minutesBilled - planMinUsed} overage @ $${rate}) for ${phoneNumber}`)

  // ── Post-call low balance warning ──
  // After every billable call, check remaining wallet and warn user if getting low
  if (_walletOf && _bot) {
    notifyLowBalance(chatId, phoneNumber).catch(() => {})
    // Forwarding-specific proactive nudge — warn before the wallet can no longer cover forwards
    if (callType === 'Forwarding' || callType === 'Bridge_Transfer') {
      notifyLowForwardingBalance(chatId, phoneNumber, destinationNumber).catch(() => {})
    }
  }

  return { planMinUsed, overageMin: minutesBilled - planMinUsed, overageCharge, rate, used, limit }
}

// Atomically increment smsUsed for a phone number in DB
async function incrementSmsUsed(chatId, phoneNumber) {
  try {
    // BUGFIX: Use MongoDB atomic $inc to prevent race conditions.
    // Same fix as incrementMinutesUsed — avoid read-modify-write that overwrites concurrent changes.
    await require('./live-number').updateLive(_phoneNumbersOf, chatId, phoneNumber,
      { $inc: { 'val.numbers.$.smsUsed': 1 } }
    )

    // Read back to check limits — shared allowance of the main line + its extra lines
    const userData = await get(_phoneNumbersOf, chatId)
    const numbers = userData?.numbers || []
    const num = numbers.find(n => n.phoneNumber === phoneNumber)
    if (!num) return

    const pool = planLifecycle.poolUsage(numbers, num)
    const limit = pool.smsLimit
    const used = pool.smsUsed
    if (limit > 0 && used >= limit && !pool.main._smsLimitNotified) {
      await require('./live-number').updateLive(_phoneNumbersOf, chatId, pool.main.phoneNumber,
        { $set: { 'val.numbers.$._smsLimitNotified': true } }
      )
      const msg = `⚠️ <b>Plan SMS Exhausted</b>\n\n📞 ${formatPhone(phoneNumber)}\nUsed: <b>${used}/${limit}</b> plan SMS this cycle (received texts + web replies, shared with your extra lines).\n\nOverage billing is now active at <b>$${OVERAGE_RATE_SMS}/SMS</b> from your wallet. Service pauses if wallet is empty. Top up or upgrade your plan.`
      _bot?.sendMessage(chatId, msg, { parse_mode: 'HTML' }).catch(() => {})
    }
  } catch (e) {
    log(`[Voice] incrementSmsUsed error: ${e.message}`)
  }
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// MAIN WEBHOOK HANDLER
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

// Hold music URL — soft jazz instrumental loop (no voice, TTS handles announcement separately)
const HOLD_MUSIC_URL = `${process.env.SELF_URL || process.env.SELF_URL_PROD || ''}/assets/hold-music-jazz.mp3?v=1`
const RINGBACK_URL = `${process.env.SELF_URL || process.env.SELF_URL_PROD || ''}/assets/us-ringback.wav?v=1`

/**
 * Play hold music to the caller, then transfer.
 * Flow: Start hold music loop → wait for Telnyx to buffer → transfer call
 * The hold music keeps playing until the transfer target answers and calls are bridged.
 *
 * Note: speakOnCall + playbackStart conflict in Telnyx (can't overlay by default).
 * Using playbackStart alone is reliable — music signals "please wait" to the caller.
 *
 * @param {string} callControlId - Active call to play hold music on
 * @param {string} forwardTo - Number to transfer to
 * @param {string} fromNumber - Caller ID for the transfer
 * @param {object} config - { holdMusic: true/false }
 */
// Pending hold-music transfers: callControlId → { forwardTo, fromNumber }
// Used to defer the transfer until after the TTS announcement finishes
const pendingHoldTransfers = {}
// Hold music start in flight: callControlId → promise (stopped only after it has started)
const holdPlayback = {}

// Active bridge transfers: originalCallControlId → { transferCallControlId, forwardTo, fromNumber }
// Used to track the two-leg bridge approach for hold music during transfer
const activeBridgeTransfers = {}

// Track pending non-hold-music transfers: callControlId → { forwardTo, initiatedAt }
// Used to detect when a native transferCall target didn't answer
const pendingNativeTransfers = {}

// "Show my own number" needs a carrier that passes any caller ID (CALLER_ID_PASSTHROUGH_LIVE=true). Without one only
// Bird-verified numbers can be shown; anything else falls back to the business / test number so the call still connects.
const _cidPresentable = async (n) => process.env.CALLER_ID_PASSTHROUGH_LIVE === 'true' || await require('./bird').presentable(n).catch(() => false)

const _sayNum = (n) => { const d = String(n || '').replace(/\D/g, '').replace(/^1(?=\d{10}$)/, ''); return d.length === 10 ? [d.slice(0, 3), d.slice(3, 6), d.slice(6)].map(g => g.split('').join(' ')).join(', ') : d.split('').join(' ') }
const callerAnnouncement = (from, to) => `Call from ${/\d{5}/.test(String(from || '')) ? _sayNum(from) : 'a hidden number'}, to your number ending ${_sayNum(String(to || '').replace(/\D/g, '').slice(-4))}.`

async function playHoldMusicAndTransfer(callControlId, forwardTo, fromNumber, config) {
  // ── Self-call prevention: reject forwarding to own number or caller's number ──
  const session = activeCalls[callControlId]
  if (session) {
    const ownNumber = (session.to || '').replace(/[^+\d]/g, '')
    const callerNumber = (fromNumber || '').replace(/[^+\d]/g, '')
    const targetNumber = (forwardTo || '').replace(/[^+\d]/g, '')
    if (targetNumber && (targetNumber === ownNumber || targetNumber === callerNumber)) {
      log(`[Voice] ❌ Self-call loop blocked: cannot forward ${ownNumber} to ${targetNumber}`)
      await _telnyxApi.speakOnCall(callControlId, 'Sorry, call forwarding to your own number is not allowed. Goodbye.').catch(() => {})
      setTimeout(() => _telnyxApi.hangupCall(callControlId).catch(() => {}), 3000)
      if (session.chatId) {
        _bot?.sendMessage(session.chatId,
          `📞 <b>Self-Call Loop Blocked</b>\n❌ Cannot forward to ${forwardTo} (same number).\n💡 Update your forwarding settings.`,
          { parse_mode: 'HTML' }
        ).catch(() => {})
      }
      return
    }
  }
  // Backup numbers (busy / no answer → next one) need the tracked bridge path, so they always use it.
  const backups = (Array.isArray(config?.backups) ? config.backups : []).filter(b => b && b !== forwardTo).slice(0, 4)
  // A call that arrived through Plivo is handed back to Plivo, which forwards it (showing the caller when allowed).
  if (session && require('./plivo').enabled() && await require('./plivo/voice').handBack(session.to, session.from || config?.presentFrom, [forwardTo, ...backups], config?.ringTimeout).catch(() => false)) {
    log(`[Voice] Plivo hand-back: ${session.to} call from ${session.from} → ${forwardTo} (Plivo forwards it)`)
    await _telnyxApi.hangupCall(callControlId).catch(() => {})
    return
  }
  if (session && backups.length && !session.transferBackups) session.transferBackups = backups
  // "Announce the caller": the phone that answers hears who is calling and for which number, then is connected.
  const announce = !!(config?.inbound && config.announceCaller && session)
  if (session) session.announceCaller = announce
  const useHoldMusic = config?.holdMusic === true || !!session?.transferBackups?.length || announce
  // Show the caller (callbacks) or the lead (IVR transfers) to the person answering; our number is the fallback if refused.
  const shownRaw = String(config?.presentFrom || '').replace(/[^+\d]/g, '')
  let presentFrom = /^\+\d{8,15}$/.test(shownRaw) && shownRaw !== String(fromNumber || '').replace(/[^+\d]/g, '') ? shownRaw : null
  if (presentFrom && !(await _cidPresentable(presentFrom))) presentFrom = null
  // Inbound forwarding: the business number unless the owner chose "show the caller" — then US destinations go out
  // through the passthrough trunk (MultiTEL keeps the caller's number); refused or elsewhere → business number.
  let via = null
  if (config?.inbound) {
    via = process.env.CALLER_ID_PASSTHROUGH_TRUNK || null
    if (!(config.showCallerId && via && (!session?.num || require('./capabilities').showCallerFor(session.num) === 'ok') && /^\+1\d{10}$/.test(String(forwardTo)) && String(callControlId).startsWith('ae:'))) { presentFrom = null; via = null }
  }

  if (useHoldMusic) {
    // Two-phase approach:
    // Phase 1: Speak TTS announcement
    // Phase 2 (on speak.ended): Start hold music + create outbound call to destination
    // Phase 3 (on destination answered): Bridge the two calls (stops music automatically)
    pendingHoldTransfers[callControlId] = { forwardTo, fromNumber, presentFrom, via, createdAt: new Date() }
    // Safety: speak.ended never arrived (TTS is ~3-4s) → start the music and dial anyway instead of leaving the caller in silence.
    setTimeout(() => {
      if (pendingHoldTransfers[callControlId]) {
        log(`[Voice] speak.ended never arrived for ${callControlId} — starting hold music + dialing anyway`)
        handleSpeakEnded({ call_control_id: callControlId }).catch(e => log(`[Voice] Hold transfer after timeout: ${e.message}`))
      }
    }, 10000)
    log(`[Voice] Speaking hold announcement for ${callControlId}, will bridge-transfer to ${forwardTo}`)
    const spoke = await _telnyxApi.speakOnCall(callControlId, 'Please hold while your call is being transferred.').catch(() => null)
    if (!spoke && pendingHoldTransfers[callControlId]) {
      log(`[Voice] Hold announcement failed for ${callControlId} — starting hold music + dialing now`)
      await handleSpeakEnded({ call_control_id: callControlId })
    }
  } else {
    // Track native transfer for timeout/no-answer detection
    pendingNativeTransfers[callControlId] = {
      forwardTo,
      fromNumber,
      initiatedAt: Date.now(),
      connected: false,
    }
    // Safety timeout: if native transfer doesn't connect in 35s, mark as timed out
    // (Telnyx will hang up both legs, but we track it for accurate notification)
    const transferTimeout = setTimeout(() => {
      const transfer = pendingNativeTransfers[callControlId]
      if (transfer && !transfer.connected) {
        transfer.timedOut = true
        log(`[Voice] Native transfer timeout: ${forwardTo} didn't answer in 35s (call: ${callControlId})`)
      }
    }, 35000)
    pendingNativeTransfers[callControlId]._timeout = transferTimeout

    if (presentFrom) {
      try { await (via ? require('./callengine') : _telnyxApi).transferCall(callControlId, forwardTo, presentFrom, { fallbackFrom: fromNumber, trunk: via }); return } catch (e) { log(`[Voice] Transfer showing caller ${presentFrom} refused (${e.message}) — retrying with ${fromNumber}`) }
    }
    await (via ? require('./callengine') : _telnyxApi).transferCall(callControlId, forwardTo, fromNumber, via ? { trunk: via } : {})
  }
}

// ── Bridge Transfer Handlers ──
// When the outbound leg (to transfer destination) answers, bridge it with the original leg
async function handleBridgeTransferAnswered(payload) {
  const callControlId = payload.call_control_id
  const transfer = activeBridgeTransfers[callControlId]
  if (!transfer) return false

  // Ring group: the first phone to answer wins; every other ringing phone stops.
  if (transfer.type === 'ring_group') {
    const g = ringGroups[transfer.originalCallControlId]
    if (!g || g.answered || g.done) {
      transfer.cancelled = true
      await _telnyxApi.hangupCall(callControlId).catch(() => {})
      return true
    }
    g.answered = callControlId
    clearTimeout(g.timer)
    for (const leg of g.legs) {
      if (leg === callControlId || !activeBridgeTransfers[leg]) continue
      activeBridgeTransfers[leg].cancelled = true
      _telnyxApi.hangupCall(leg).catch(() => {})
    }
    const rs = activeCalls[transfer.originalCallControlId]
    if (rs) { rs.phase = 'forwarding'; rs.ringGroupAnsweredBy = transfer.forwardTo }
    log(`[Voice] Ring group: ${transfer.forwardTo} answered first for ${rs?.to || transfer.fromNumber}`)
  }

  if (transfer.phase === 'bridged') return true
  const os = activeCalls[transfer.originalCallControlId]
  if (os?.announceCaller && !transfer.type && !transfer.announced) {
    transfer.announced = true; transfer.announcing = true
    log(`[Voice] Announcing caller ${os.from} to ${transfer.forwardTo} before connecting`)
    setTimeout(() => { if (activeBridgeTransfers[callControlId]?.announcing) handleSpeakEnded({ call_control_id: callControlId }).catch(() => {}) }, 12000)
    const spoke = await _telnyxApi.speakOnCall(callControlId, callerAnnouncement(os.from, os.to)).catch(() => null)
    if (spoke) return true
  }
  transfer.announcing = false

  log(`[Voice] Bridge transfer destination answered: ${transfer.forwardTo}, bridging with original call`)

  // If original inbound call hasn't been answered yet (SIP ring without auto-answer),
  // answer it now before bridging
  if (transfer.unanswered) {
    try {
      await _telnyxApi.answerCall(transfer.originalCallControlId)
      transfer.unanswered = false
      log(`[Voice] Answered original inbound call for SIP bridge`)
    } catch (e) {
      log(`[Voice] Failed to answer original call for bridge: ${e.message}`)
      await _telnyxApi.hangupCall(callControlId).catch(() => {})
      delete activeBridgeTransfers[callControlId]
      return true
    }
  }

  // Stop hold music/ringback on original leg and bridge the two calls (a very quick answer: let the music start first)
  await holdPlayback[transfer.originalCallControlId]
  await _telnyxApi.playbackStop(transfer.originalCallControlId).catch(() => {})
  await _telnyxApi.bridgeCalls(transfer.originalCallControlId, callControlId)

  transfer.phase = 'bridged'
  transfer.bridgeTime = Date.now()
  if (activeCalls[transfer.originalCallControlId]?.queue) { activeCalls[transfer.originalCallControlId].queue = null; activeCalls[transfer.originalCallControlId].transferBackups = null } // answered — no longer waiting in the queue
  if (transfer.type === 'sip_ring') browserRing.removeByCcid(transfer.originalCallControlId) // answered by voice

  // LEAK sweeper coverage (2026-08-07): record a durable pending-bill row for this Telnyx
  // bridge/transfer leg, keyed by the EXACT callRef handleBridgeTransferHangup bills under
  // (telnyx_<callControlId>, Bridge_Transfer). If that hangup callback is dropped, the
  // reconciler DETECTS it (needs_review + admin alert). Telnyx legs are NOT auto-settled:
  // Telnyx reports 0s for bridged legs, so the true duration (tracked locally via bridgeTime)
  // cannot be reconstructed server-side after a missed callback. Scoped to non-trial, billable
  // sessions — mirrors the billing guard in handleBridgeTransferHangup.
  try {
    const _ps = outboundIvrCalls[transfer.originalCallControlId] || activeCalls[transfer.originalCallControlId]
    if (_ps && !_ps.isTrial) {
      const _reconciler = require('./call-billing-reconciler.js')
      _reconciler.recordPendingBill({
        callRef: `telnyx_${callControlId}`,
        chatId: _ps.chatId != null ? String(_ps.chatId) : null,
        phoneNumber: _ps.callerId || _ps.num?.phoneNumber || null,
        destination: transfer.forwardTo,
        callType: 'Bridge_Transfer',
        provider: 'telnyx',
      }).catch(() => {})
    }
  } catch (_) { /* never break the bridge path */ }
  const MAX_BRIDGE_MINUTES = 10
  transfer._bridgeTimeout = setTimeout(async () => {
    const t = activeBridgeTransfers[callControlId]
    if (t && t.phase === 'bridged') {
      log(`[Voice] Bridge safety timeout: ${transfer.forwardTo} exceeded ${MAX_BRIDGE_MINUTES} min — disconnecting`)
      await _telnyxApi.hangupCall(callControlId).catch(() => {})
      // handleBridgeTransferHangup will clean up the original leg
    }
  }, MAX_BRIDGE_MINUTES * 60 * 1000)

  // Notify bot user
  const parentSession = outboundIvrCalls[transfer.originalCallControlId] || activeCalls[transfer.originalCallControlId]
  if (parentSession) {
    parentSession.transferConnected = true
    if (parentSession.api) { apiStep(parentSession, 'connected'); return true }
    const chatId = String(parentSession.chatId) // Ensure string for consistency
    const msg = transfer.type === 'sip_ring'
      ? `✅ <b>SIP Call Connected</b>\nIncoming call bridged to your device`
      : `✅ <b>Transfer Connected</b>\n📞 ${transfer.forwardTo} connected`
    _bot?.sendMessage(chatId, msg, { parse_mode: 'HTML' }).catch(() => {})
  }
  return true
}

// Nobody picked up an unanswered ring (SIP device, or the web app's "Ring me in the browser"): answer the waiting
// caller, then forward (no answer / busy) → voicemail → missed. `t` = { vmConfig, fwdConfig, num, chatId, fromNumber,
// unanswered, type } (the SIP ring transfer record, or the browser-ring context saved on the session).
async function noAnswerFallback(originalCcid, t, hangupCause) {
  const origSession = activeCalls[originalCcid]
  if (!origSession) return
  const via = t.type === 'sip_ring' ? 'SIP' : 'Browser ring'
  // This function routes the call; the call.answered it triggers must not route it again (that played the voicemail
  // greeting twice, recording the second one).
  origSession._fallbackRouting = true
  // If the original inbound was never answered (unanswered ring), answer it now for the fallback
  if (t.unanswered) {
    try {
      await _telnyxApi.answerCall(originalCcid)
      t.unanswered = false
      log(`[Voice] ${via} no answer → answered original call for fallback`)
      // Small delay to let Telnyx process the answer before issuing speak/playback
      await new Promise(r => setTimeout(r, 500))
    } catch (e) {
      log(`[Voice] Failed to answer original call for fallback: ${e.message} — hanging up`)
      await _telnyxApi.hangupCall(originalCcid).catch(() => {})
      notifyUser(t.chatId, t.num, 'missed', origSession)
      return
    }
  }

  const vm = t.vmConfig
  const fwd = t.fwdConfig
  // A keypad "ring my phones" key: its own no-answer choice (voicemail / back to the menu / message).
  if (t.ivrKey) { origSession.phase = 'ivr'; return ivrKeyNoAnswer(originalCcid, origSession, t.ivrKey, ivrSpeechOf(origSession)) }
  // Try forwarding based on mode (no_answer OR busy when the ring reports busy / was declined)
  const sipHangupCause = hangupCause || ''
  const isSipBusy = sipHangupCause === 'USER_BUSY' || sipHangupCause === 'BUSY'
  const shouldForwardAfterSip = (fwd?.enabled && fwd.forwardTo && fwd.mode === 'no_answer')
    || (fwd?.enabled && fwd.forwardTo && fwd.mode === 'busy' && isSipBusy)
  if (shouldForwardAfterSip) {
    origSession.phase = 'forwarding'
    origSession.forwardingRate = CALL_FORWARDING_RATE_MIN
    const modeLabel = fwd.mode === 'busy' ? `${via} busy` : `${via} no answer`
    log(`[Voice] ${modeLabel} → forwarding to ${fwd.forwardTo}`)
    await playHoldMusicAndTransfer(originalCcid, fwd.forwardTo, activeCalls[originalCcid]?.to || t.fromNumber, { ...fwd, inbound: true, presentFrom: activeCalls[originalCcid]?.from })
  }
  // Try voicemail (if configured and plan allows)
  else if (vm?.enabled && canAccessFeature(t.num.plan, 'voicemail')) {
    origSession.phase = 'voicemail_greeting'
    log(`[Voice] ${via} no answer → playing voicemail for ${t.num.phoneNumber}`)
    await playVoicemailGreeting(originalCcid, t.num, vm)
  }
  // No forwarding or voicemail — missed call
  else {
    origSession.phase = 'missed'
    log(`[Voice] ${via} no answer → missed call for ${t.num.phoneNumber}`)
    await _telnyxApi.speakOnCall(originalCcid, 'The person you are calling is currently unavailable. Please try again later.')
    setTimeout(() => _telnyxApi.hangupCall(originalCcid), 4000)
    notifyUser(t.chatId, t.num, 'missed', origSession)
  }
}

// The web app rang (no SIP device on the number) but nobody took the call, or the owner declined it → the
// number's usual fallback. A decline counts as busy (so "forward when busy" applies too).
async function browserNoAnswer(ccid, cause) {
  const s = activeCalls[ccid]
  if (!s || s.phase !== 'ringing_browser' || !s._browserRing || isCallEnded(ccid)) return false
  browserRing.removeByCcid(ccid)
  s.phase = 'browser_fallback'
  s._fallbackRouting = true // handleCallAnswered must not route this call a second time
  log(`[Voice] Browser ring ${cause} for ${s.to} — running the number's fallback`)
  await noAnswerFallback(ccid, s._browserRing, cause === 'declined' ? 'USER_BUSY' : 'timeout')
  return true
}

// Owner answers a ringing inbound call AS TEXT from the web app: hand the still-unanswered call over to the text
// relay engine. Atomic (first tab/device wins). Text calls bill like outgoing text calls (call rate + relay fee),
// so the plan-minute timer stops here. → { ccid, from, to, chatId } or null when it was already answered / ended.
function takeInboundForText(ccid, chatId) {
  const s = activeCalls[ccid]
  if (!s || String(s.chatId) !== String(chatId) || s._hangupProcessed || isCallEnded(ccid)) return null
  const ring = s.sipRingCallControlId
  const sipRing = ring ? activeBridgeTransfers[ring] : null
  const ok = (s.phase === 'ringing_browser' && s._browserRing?.unanswered) || (s.phase === 'ringing_sip' && sipRing?.unanswered && sipRing.phase !== 'bridged')
  if (!ok) return null
  s.phase = 'taken_text'
  if (s._limitTimer) clearInterval(s._limitTimer)
  if (sipRing) {
    delete activeBridgeTransfers[ring] // first, so the ring leg's hangup does not run the no-answer fallback
    _telnyxApi.hangupCall(ring).catch(() => {})
  }
  browserRing.removeByCcid(ccid)
  const out = { ccid, from: s.from, to: s.to, chatId: String(s.chatId) }
  delete activeCalls[ccid]
  log(`[Voice] Inbound ${s.from} → ${s.to} taken as a text call by the web app`)
  return out
}

// Owner declines a ringing call in the web app → run the fallback now (voicemail / forwarding / missed).
async function declineBrowserRing(ccid, chatId) {
  const s = activeCalls[ccid]
  browserRing.removeByCcid(ccid)
  if (!s || String(s.chatId) !== String(chatId)) return false
  if (s.phase === 'ringing_browser') return browserNoAnswer(ccid, 'declined')
  const ring = s.sipRingCallControlId
  if (s.phase === 'ringing_sip' && ring && activeBridgeTransfers[ring] && activeBridgeTransfers[ring].phase !== 'bridged') {
    log(`[Voice] Browser ring declined for ${s.to} — ending the SIP ring (fallback follows)`)
    await _telnyxApi.hangupCall(ring).catch(() => {}) // handleBridgeTransferHangup runs the fallback
    return true
  }
  return false
}

// When either leg of a bridge transfer hangs up, clean up and ensure other leg disconnects

  // Calculate transfer leg duration from when destination answered (bridgeTime) to now
// Bill the transfer leg's connected time (original leg billing is separate in handleOutboundIvrHangup)
async function handleBridgeTransferHangup(payload) {
  const callControlId = payload.call_control_id
  const transfer = activeBridgeTransfers[callControlId]
  if (!transfer) return false

  // Mark as ended to prevent race conditions
  markCallEnded(callControlId)

  // Ring group phone that never connected (declined, no answer, or stopped because another phone answered).
  if (transfer.type === 'ring_group' && transfer.phase !== 'bridged') {
    delete activeBridgeTransfers[callControlId]
    const g = ringGroups[transfer.originalCallControlId]
    if (g) {
      g.legs.delete(callControlId)
      if (!g.answered && !g.done && !g.legs.size) await ringGroupFallback(transfer.originalCallControlId).catch(e => log(`[Voice] Ring group fallback error: ${e.message}`))
    }
    return true
  }

  const hangupCause = payload.hangup_cause || 'unknown'

  // Clear bridge safety timeout if set
  if (transfer._bridgeTimeout) clearTimeout(transfer._bridgeTimeout)
  // Telnyx reports 0s for bridged legs, so we track it ourselves
  const transferDuration = transfer.bridgeTime ? Math.round((Date.now() - transfer.bridgeTime) / 1000) : 0
  const transferMinutes = transferDuration > 0 ? Math.ceil(transferDuration / 60) : 0

  log(`[Voice] Bridge transfer leg hangup: ${transfer.forwardTo} (${transferDuration}s = ${transferMinutes} min, cause: ${hangupCause})`)

  // Bill the transfer leg's minutes (this is a separate outbound call to the destination)
  if (transferMinutes > 0 && transfer.phase === 'bridged') {
    // Check both outboundIvrCalls and activeCalls for the parent session
    const parentSession = outboundIvrCalls[transfer.originalCallControlId] || activeCalls[transfer.originalCallControlId]
    if (parentSession && !parentSession.isTrial && !parentSession.isTestCall) {
      try {
        // For inbound calls, the owner is already in the session (chatId, num)
        // For outbound IVR, we need to look up the callerId
        let ownerId, ownerNum
        if (parentSession.callerId) {
          // Outbound IVR session — look up by callerId
          const lookup = await findNumberOwner(parentSession.callerId)
          ownerId = lookup.chatId
          ownerNum = lookup.num
        } else if (parentSession.chatId && parentSession.num) {
          // Inbound call session — owner info already available
          ownerId = parentSession.chatId
          ownerNum = parentSession.num
        }

        if (ownerId && ownerNum) {
          const billingInfo = await billCallMinutesUnified(ownerId, ownerNum.phoneNumber, transferMinutes, transfer.forwardTo, 'Bridge_Transfer', `telnyx_${callControlId}`)
          if (billingInfo.idempotent) {
            log(`[Voice] Transfer leg billing idempotent for ${callControlId} — skipping user DM`)
            return
          }
          log(`[Voice] Billed transfer leg: ${transferMinutes} min to ${transfer.forwardTo} for ${ownerNum.phoneNumber}`)

          const remaining = billingInfo.limit > 0 ? Math.max(0, billingInfo.limit - billingInfo.used) : null
          const planLine = remaining !== null
            ? `📊 Transfer: ${transferMinutes} min deducted · <b>${remaining}/${billingInfo.limit}</b> min remaining`
            : `📊 Transfer: ${transferMinutes} min used`
          const lang = await _getUserLang(ownerId)
          const msg = _trans('vs.transferEnded', lang, formatPhone(transfer.forwardTo), formatDuration(transferDuration), planLine)
          if (msg) _bot?.sendMessage(ownerId, msg, { parse_mode: 'HTML' }).catch(() => {})
        } else {
          log(`[Voice] Bridge transfer billing: could not find owner for parent session`)
        }
      } catch (e) { log(`[Voice] Bridge transfer billing error: ${e.message}`) }
    }
  }

  // Stop any playback (ringback/hold music) on the original leg (after it has started, if the leg failed at once)
  await holdPlayback[transfer.originalCallControlId]
  await _telnyxApi.playbackStop(transfer.originalCallControlId).catch(() => {})

  // If destination never answered (no_answer, busy, timeout), handle fallback
  if (transfer.phase !== 'bridged') {
    // Special handling for SIP ring: DON'T hang up original leg — fall through to voicemail/forwarding/missed
    if (transfer.type === 'sip_ring') {
      browserRing.removeByCcid(transfer.originalCallControlId)
      await noAnswerFallback(transfer.originalCallControlId, transfer, hangupCause)
      delete activeBridgeTransfers[callControlId]
      return true
    }

    // Busy / no answer: the owner's next backup number rings while the caller keeps hearing hold music.
    if (await failoverBridge(transfer)) {
      delete activeBridgeTransfers[callControlId]
      return true
    }
    // Call queue: nobody answered this round → keep the caller waiting (next round) or overflow.
    if (await queueContinue(transfer.originalCallControlId).catch(e => { log(`[Voice] Queue error: ${e.message}`); return false })) {
      delete activeBridgeTransfers[callControlId]
      return true
    }
    // Off-hours forward: none of the backup numbers answered → voicemail or the closed message instead of hanging up.
    const offS = activeCalls[transfer.originalCallControlId]
    if (offS?.offHoursFallback && !isCallEnded(transfer.originalCallControlId)) {
      offS.offHoursFallback = false
      offS.offHoursTried = true
      offS.bridgeRingSecs = null
      await offHoursEnd(transfer.originalCallControlId, offS).catch(e => log(`[Voice] Off-hours fallback error: ${e.message}`))
      delete activeBridgeTransfers[callControlId]
      return true
    }
    // Forwarding failed and nobody answered: voicemail (if the number has it) instead of dropping the caller.
    const inS = activeCalls[transfer.originalCallControlId]
    if (inS?.num && !inS._vmAfterForward && !isCallEnded(transfer.originalCallControlId) && inS.num.features?.voicemail?.enabled && canAccessFeature(inS.num.plan, 'voicemail')) {
      inS._vmAfterForward = true
      log(`[Voice] Forward to ${transfer.forwardTo} failed (${hangupCause}) → voicemail`)
      await noAnswerFallback(transfer.originalCallControlId, { vmConfig: inS.num.features.voicemail, fwdConfig: null, num: inS.num, chatId: inS.chatId, fromNumber: inS.to, unanswered: false, type: 'forward_failed' }, hangupCause).catch(e => log(`[Voice] Voicemail after failed forward: ${e.message}`))
      delete activeBridgeTransfers[callControlId]
      return true
    }
    // Regular bridge transfer failure — hang up original leg and notify user
    await _telnyxApi.hangupCall(transfer.originalCallControlId).catch(() => {})
    const parentSession = outboundIvrCalls[transfer.originalCallControlId] || activeCalls[transfer.originalCallControlId]
    if (parentSession) {
      const chatId = parentSession.chatId
      let reason = hangupCause === 'no_answer' || hangupCause === 'timeout' ? 'No answer' :
                   hangupCause === 'user_busy' ? 'Busy' : hangupCause
      const lang = await _getUserLang(chatId)
      const msg = _trans('vs.transferFailed', lang, formatPhone(transfer.forwardTo), reason)
      if (msg) _bot?.sendMessage(chatId, msg, { parse_mode: 'HTML' }).catch(() => {})
    }
  } else {
    // Bridge was active and one leg hung up — hang up the other leg too
    await _telnyxApi.hangupCall(transfer.originalCallControlId).catch(() => {})
  }

  delete activeBridgeTransfers[callControlId]
  return true
}

// Used to recognize new call legs that Telnyx creates during call transfers
const ivrTransferLegs = {}

// ── Webhook Event Buffer ──
// Handles race condition where call.hangup arrives before call.initiated
// Buffers early hangups and processes them after initiated is handled
const _eventBuffer = new Map() // call_control_id → { hangupPayload, timer }
const EVENT_BUFFER_TIMEOUT_MS = 5000 // Max 5s to wait for matching initiated event

function bufferHangup(callControlId, payload) {
  // Clear any existing timer for this call
  const existing = _eventBuffer.get(callControlId)
  if (existing?.timer) clearTimeout(existing.timer)

  _eventBuffer.set(callControlId, {
    hangupPayload: payload,
    timer: setTimeout(() => {
      // Timeout: process the orphan hangup
      const entry = _eventBuffer.get(callControlId)
      if (entry) {
        _eventBuffer.delete(callControlId)
        log(`[Voice] Buffer timeout — processing late hangup for ${callControlId} (no matching call.initiated seen in ${EVENT_BUFFER_TIMEOUT_MS}ms — e.g. a secondary/bridge leg or a duplicate hangup webhook)`)
        processHangup(entry.hangupPayload)
      }
    }, EVENT_BUFFER_TIMEOUT_MS)
  })
  log(`[Voice] Buffered early hangup for ${callControlId} (waiting for call.initiated)`)
}

async function processHangup(payload) {
  if (await handleBridgeTransferHangup(payload)) return
  // BUG FIX: handleOutboundIvrHangup and handleIvrTransferLegHangup are async — must be awaited.
  if (await handleOutboundIvrHangup(payload)) return
  if (await handleIvrTransferLegHangup(payload)) return
  await handleCallHangup(payload)
}

// Track which call_control_ids have been initiated (processed)
const _initiatedCalls = new Set()
const INITIATED_CALL_TTL_MS = 120_000 // Clean up after 2 min

async function handleVoiceWebhook(req, res) {
  res.sendStatus(200)

  try {
    const event = req.body?.data || req.body
    const eventType = event?.event_type || event?.type
    const payload = event?.payload || event

    if (!eventType) return

    log(`[Voice] Event: ${eventType}`)
    
    // Detailed payload logging for call debugging
    if (eventType === 'call.initiated' || eventType === 'call.hangup') {
      log(`[Voice] PAYLOAD DUMP: direction=${payload.direction}, from=${payload.from}, to=${payload.to}, connection_id=${payload.connection_id}, call_control_id=${payload.call_control_id}, call_leg_id=${payload.call_leg_id}, hangup_cause=${payload.hangup_cause || 'N/A'}, hangup_source=${payload.hangup_source || 'N/A'}, sip_hangup_cause=${payload.sip_hangup_cause || 'N/A'}, state=${payload.state}`)
    }

    const callControlId = payload?.call_control_id

    // AI agent calls (OpenAI Realtime over a Telnyx media stream) are handled entirely by js/ai-agent.
    const aiAgent = require('./ai-agent')
    if (callControlId && aiAgent.owns(callControlId, payload)) { await aiAgent.onWebhook(eventType, payload); return }
    // Text calls for deaf / hard-of-hearing users (typed → speech, speech → live text) are handled by js/relay-call.
    const relayCall = require('./relay-call')
    if (callControlId && relayCall.owns(callControlId, payload)) { await relayCall.onWebhook(eventType, payload); return }

    // Read-through: if this call's session isn't in local memory (e.g. it began on the OLD slot
    // during a blue/green drain that exceeded the 30-min cap), restore it from Mongo so the
    // webhook is handled here instead of hitting a "session expired" dead-end. Gated on a
    // memory-miss, so the common (in-memory hit) path makes no DB call.
    if (callControlId && !_activeCallsRaw[callControlId] && !_outboundIvrCallsRaw[callControlId] && !_pendingBridgesRaw[callControlId]) {
      await callSessionStore.rehydrate(callControlId, _callSessionStores)
    }

    switch (eventType) {
      case 'call.initiated': {
        // Mark as initiated and process
        if (callControlId) {
          _initiatedCalls.add(callControlId)
          setTimeout(() => _initiatedCalls.delete(callControlId), INITIATED_CALL_TTL_MS)
        }

        if (handleOutboundIvrInitiated(payload)) break
        // BUG FIX: handleIvrTransferLegInitiated is async — must be awaited.
        // Without `await`, the returned Promise is always truthy, so `break` always
        // fires and handleCallInitiated() is NEVER called for inbound calls.
        // This caused all inbound calls (forwarding/IVR/voicemail) to silently drop
        // — Telnyx parks the call but the bot never tells it what to do.
        if (await handleIvrTransferLegInitiated(payload)) break
        // Skip normal routing for bridge transfer legs (e.g., SIP ring, call forwarding)
        if (activeBridgeTransfers[callControlId]) {
          log(`[Voice] call.initiated for bridge transfer leg ${callControlId} — skipping normal routing`)
        }
        // Skip SIP device delivery legs — Telnyx auto-routes these to the registered device
        // These arrive on the SIP Connection with state=bridging when we ring a SIP URI
        // FIX: Only skip if `to` is a SIP URI or gencred (delivery leg). Outbound SIP calls to PSTN numbers
        // (e.g., +17123393700) must NOT be skipped — they need handleOutboundSipCall() routing.
        // NOTE: Telnyx sometimes strips the "sip:" prefix from delivery legs, sending
        // to=gencredXXX instead of to=sip:gencredXXX@sip.telnyx.com. Without this check,
        // the gencred string gets digit-stripped (e.g., "762442") and triggers false orphaned alerts.
        else if (payload.state === 'bridging' && sipLogins.isSipConnection(payload.connection_id) && ((payload.to || '').startsWith('sip:') || (payload.to || '').startsWith('gencred') || sipLogins.isShortLogin(payload.to))) {
          log(`[Voice] call.initiated for SIP device delivery leg ${callControlId} — skipping (Telnyx auto-routes)`)
        } else {
          await handleCallInitiated(payload)
        }

        // Check if we have a buffered hangup for this call
        const buffered = _eventBuffer.get(callControlId)
        if (buffered) {
          clearTimeout(buffered.timer)
          _eventBuffer.delete(callControlId)
          log(`[Voice] Processing buffered hangup for ${callControlId} (arrived before initiated)`)
          await processHangup(buffered.hangupPayload)
        }
        break
      }
      case 'call.answered':
        if (await handleBridgeTransferAnswered(payload)) break
        if (await handleOutboundIvrAnswered(payload)) break
        // BUG FIX: handleIvrTransferLegAnswered is async — must be awaited.
        if (await handleIvrTransferLegAnswered(payload)) break
        await handleCallAnswered(payload)
        break
      case 'call.hangup': {
        sipQueue.drop(callControlId)
        // If we haven't seen call.initiated for this call yet, buffer the hangup
        // UNLESS it's a known bridge transfer leg — those can be processed directly
        if (callControlId && !_initiatedCalls.has(callControlId) && !activeBridgeTransfers[callControlId]) {
          // Recognize known benign hangup patterns that don't need buffering:
          // 1. SIP bridge delivery legs (to=sip:bridge_*@speechcue-*)
          // 2. SIP device delivery legs (to=sip:* or to=gencred*)
          // These commonly arrive after deployment restarts when _initiatedCalls is empty
          const toField = (payload?.to || '')
          const isBenignLeg = toField.includes('bridge_') || toField.startsWith('sip:bridge_') || toField.startsWith('gencred') || sipLogins.isShortLogin(toField) || (CID_DECLINE_SIP.has(String(payload?.sip_hangup_cause || '')) && (() => { try { return Buffer.from(payload.client_state || '', 'base64').toString('utf8') === PSTN_LEG_STATE } catch (_) { return false } })())
          if (isBenignLeg) {
            log(`[Voice] Hangup for known bridge/delivery leg ${callControlId} — processing directly (no buffer)`)
          } else {
            bufferHangup(callControlId, payload)
            break
          }
        }
        if (await handleBridgeTransferHangup(payload)) break
        // BUG FIX: handleOutboundIvrHangup and handleIvrTransferLegHangup are async — must be awaited.
        if (await handleOutboundIvrHangup(payload)) break
        if (await handleIvrTransferLegHangup(payload)) break
        await handleCallHangup(payload)
        break
      }
      case 'call.gather.ended':
        if (await handleOutboundIvrGatherEnded(payload)) break
        await handleGatherEnded(payload)
        break
      case 'call.recording.saved':
        await handleRecordingSaved(payload)
        break
      case 'call.speak.ended':
        if (await handleVoicemailDropEnded(payload)) break
        await handleSpeakEnded(payload)
        break
      case 'call.playback.ended':
        if (await handleVoicemailDropEnded(payload)) break
        // Only route to handleSpeakEnded for voicemail flows, NOT for hold music
        // Hold music transfers are handled via call.speak.ended only
        if (!pendingHoldTransfers[payload?.call_control_id]) {
          await handleSpeakEnded(payload)
        }
        break
      case 'call.bridged':
        handleCallBridged(payload)
        break
      case 'call.playback.started':
      case 'call.speak.started':
      case 'call.dtmf.received':
        // Informational events — already handled via gather.ended
        // (call.speak.started arrives on every TTS prompt; we react to
        //  call.speak.ended, not the start event.)
        break
      case 'call.machine.detection.ended': {
        // AMD result from Telnyx — store in outbound IVR session
        const amdCallControlId = payload.call_control_id
        const amdSession = outboundIvrCalls[amdCallControlId]
        const amdResult = payload.result || 'unknown' // 'human', 'machine', 'not_sure'
        log(`[Voice] AMD result: ${amdResult} for callControlId=${amdCallControlId}`)
        if (amdSession) {
          amdSession.answeredBy = amdResult === 'machine' ? 'machine'
            : amdResult === 'human' ? 'human'
            : 'unknown'
          log(`[OutboundIVR] AMD: ${amdSession.targetNumber} → ${amdSession.answeredBy}`)
          // Bulk IVR: a voicemail can't press a key — leave the voicemail clip (if set) or hang up.
          if ((amdSession.campaignId || amdSession.onVoicemail) && amdSession.answeredBy === 'machine' && !amdSession.digitPressed && amdSession.phase === 'playing') {
            voicemailSide(amdCallControlId, amdSession)
            if (amdSession.voicemailAudioUrl || vmSpoken(amdSession.onVoicemail)) {
              await startVoicemailWait(amdCallControlId, amdSession)
            } else {
              log(`[OutboundIVR] Bulk AMD machine → hanging up ${amdSession.targetNumber} (campaign ${amdSession.campaignId})`)
              await _telnyxApi.hangupCall(amdCallControlId).catch(() => {})
            }
          }
        }
        break
      }
      case 'call.machine.greeting.ended':
        // greeting_end: mailbox greeting finished (beep or silence) → drop the message now
        log(`[Voice] AMD greeting ended: ${payload.result || 'ended'} for callControlId=${payload.call_control_id}`)
        await playVoicemailDrop(payload.call_control_id, `greeting ${payload.result || 'ended'}`, { fromGreeting: true })
        break
      case 'fax.received':
      case 'fax.receiving.started':
      case 'fax.media.processing.started':
      case 'fax.failed':
        // Fax events — handled by dedicated /telnyx/fax-webhook endpoint
        // If they arrive here via voice webhook, log and skip
        log(`[Voice] Fax event received on voice webhook: ${eventType} — use /telnyx/fax-webhook for fax handling`)
        break
      default:
        log(`[Voice] Unhandled event: ${eventType}`)
    }
  } catch (e) {
    log(`[Voice] Webhook error: ${e.message}`)
  }
}

// ── Bulk voicemail drop (Telnyx "greeting_end" AMD) ──
// machine detected → stop the IVR prompt, wait for the end of the mailbox greeting (greeting.ended) or a
// fallback timeout, play the campaign's voicemail clip once, then hang up when it finishes.
// greeting.ended WITHOUT a prior machine result also drops the clip right away (the greeting just ended,
// so a mailbox is recording). Prod 2026-10-22→26: with 'detect_beep' Telnyx sent NO call.machine.* webhooks
// at all → 0 of 749 voicemail-drop leads (8 campaigns) ever got a message.
const VM_AMD_MODES = ['greeting_end', 'detect_words', 'detect_beep', 'detect']
const VM_AMD_MODE = VM_AMD_MODES.includes(process.env.BULK_VM_AMD_MODE) ? process.env.BULK_VM_AMD_MODE : 'greeting_end'
const VM_BEEP_WAIT_MS = parseInt(process.env.BULK_VM_BEEP_WAIT_MS || '30000', 10)
const VM_MAX_PLAY_MS = 180000 // safety stop for a playing voicemail clip (normally playback.ended hangs up first)
// Per-call cap of voicemail-drop campaigns (maxCallMs = BULK_VM_MAX_CALL_SEC): hang up this much BEFORE the limit.
// The hang-up webhook lands ~1 s after the command and billing rounds UP to whole minutes, so a cap that fired at
// exactly 60 s billed 61 s = 2 minutes. Never applies while transferring/bridged or once a voicemail is being left.
const VM_CAP_MARGIN_MS = Math.max(0, parseFloat(process.env.BULK_VM_CAP_MARGIN_SEC || '3') * 1000)
const CAP_EXEMPT_PHASES = ['transferring', 'bridged', 'voicemail_wait', 'voicemail_playing']
const capDelayMs = (maxCallMs) => (maxCallMs > VM_CAP_MARGIN_MS * 2 ? maxCallMs - VM_CAP_MARGIN_MS : maxCallMs)

// "If voicemail answers" row: text / email / notify once, alongside the voicemail drop or hang-up.
// "If voicemail answers → leave a message" row: spoken after the mailbox beep, like a voicemail clip.
const vmSpoken = (o) => !!(o && o.action === 'message' && String(o.message || '').trim())

function voicemailSide(callControlId, session) {
  if (!session.onVoicemail || session._vmSide || session.onVoicemail.action === 'hangup' || session.onVoicemail.action === 'message') return
  session._vmSide = true
  require('./ob-actions').runSide(session, session.onVoicemail, 'voicemail', callControlId, _db).catch(e => log(`[OutboundIVR] voicemail action failed: ${e.message}`))
}

async function startVoicemailWait(callControlId, session) {
  session.phase = 'voicemail_wait'
  log(`[OutboundIVR] Bulk AMD machine → waiting for beep to leave voicemail on ${session.targetNumber} (campaign ${session.campaignId})`)
  // Arm the fallback BEFORE awaiting gather_stop: a greeting.ended that lands while gather_stop is
  // in flight starts the clip + its max-play timer, which must not be overwritten afterwards.
  session._vmTimer = setTimeout(() => playVoicemailDrop(callControlId, 'beep wait timeout').catch(() => {}), VM_BEEP_WAIT_MS)
  await _telnyxApi.gatherStop(callControlId).catch(() => {})
}

async function playVoicemailDrop(callControlId, reason, { fromGreeting = false } = {}) {
  const session = outboundIvrCalls[callControlId]
  if (!session || isCallEnded(callControlId)) return
  // Greeting ended but no machine-detection result arrived (or it was 'not_sure') → it is a mailbox: drop now.
  if (fromGreeting && session.phase === 'playing' && (session.campaignId || session.onVoicemail) && (session.voicemailAudioUrl || vmSpoken(session.onVoicemail)) &&
      !session.digitPressed && session.answeredBy !== 'human') {
    session.answeredBy = 'machine'
    session.phase = 'voicemail_wait' // set BEFORE gather_stop so the stopped prompt's gather.ended is ignored
    log(`[OutboundIVR] Mailbox greeting ended without a machine result on ${session.targetNumber} (campaign ${session.campaignId}) — leaving voicemail now`)
    voicemailSide(callControlId, session)
    await _telnyxApi.gatherStop(callControlId).catch(() => {})
    if (isCallEnded(callControlId)) return
  }
  if (session.phase !== 'voicemail_wait') return
  if (session._vmTimer) clearTimeout(session._vmTimer)
  // A message that has started is never cut off by the per-call cap (VM_MAX_PLAY_MS below is the only safety stop).
  if (session._capTimer) { clearTimeout(session._capTimer); session._capTimer = null }
  session.phase = 'voicemail_playing'
  session.voicemailDropped = true
  log(`[OutboundIVR] Leaving voicemail on ${session.targetNumber} (${reason})`)
  const started = session.voicemailAudioUrl ? await _telnyxApi.playbackStart(callControlId, session.voicemailAudioUrl)
    : await _telnyxApi.speakOnCall(callControlId, String(session.onVoicemail.message).slice(0, 500)).then(() => true).catch(() => false)
  if (!started) {
    session.voicemailDropped = false
    log(`[OutboundIVR] Voicemail clip failed to play on ${session.targetNumber} — hanging up`)
    await _telnyxApi.hangupCall(callControlId).catch(() => {})
    return
  }
  if (isCallEnded(callControlId)) return  // hung up while playback_start was in flight — no timer
  session._vmTimer = setTimeout(() => _telnyxApi.hangupCall(callControlId).catch(() => {}), VM_MAX_PLAY_MS)
}

async function handleVoicemailDropEnded(payload) {
  const callControlId = payload.call_control_id
  const session = outboundIvrCalls[callControlId]
  if (!session || session.phase !== 'voicemail_playing') return false
  if (session.voicemailAudioUrl && payload.media_url && payload.media_url !== session.voicemailAudioUrl) return true
  if (session._vmTimer) clearTimeout(session._vmTimer)
  log(`[OutboundIVR] Voicemail message finished on ${session.targetNumber} — hanging up`)
  await _telnyxApi.hangupCall(callControlId).catch(() => {})
  return true
}

/**
 * Handle call.bridged — mark active/IVR sessions as bridged
 */
function handleCallBridged(payload) {
  const callControlId = payload.call_control_id
  const session = outboundIvrCalls[callControlId]
  if (session) {
    session.phase = 'bridged'
    log(`[OutboundIVR] Bridged: ${session.targetNumber} → ${session.ivrNumber}`)
    if (session.api) return apiStep(session, 'connected')
    _bot?.sendMessage(session.chatId, ivrOutbound.formatCallNotification('transferred', session), { parse_mode: 'HTML' }).catch(() => {})
    return
  }
  const active = activeCalls[callControlId]
  if (active) {
    // Mark native transfer as connected if one exists
    const nativeTransfer = pendingNativeTransfers[callControlId]
    // A connected forward stays a forward (billed at the forwarding rate).
    if (!(nativeTransfer && ['forwarding', 'ivr_forward'].includes(active.phase))) active.phase = 'bridged'
    log(`[Voice] Call bridged: ${active.from} ↔ ${active.to}`)
    if (nativeTransfer) {
      nativeTransfer.connected = true
      if (nativeTransfer._timeout) clearTimeout(nativeTransfer._timeout)
      log(`[Voice] Native transfer connected: ${nativeTransfer.forwardTo}`)
    }
    return
  }
  // Check if this is a transfer leg being bridged
  const transfer = ivrTransferLegs[callControlId]
  if (transfer) {
    log(`[OutboundIVR] Transfer leg bridged: ${transfer.ivrNumber}`)
    return
  }
}

// Desk phones / softphone apps ring only on plans with SIP. On browser-phone plans (Starter) the line rings only while the
// owner's CloudIVR tab is open with "Ring me in the browser" on.
// SIP URI for ringing a number's softphone: Kamailio-managed credentials register on the number's own domain, not sip.telnyx.com.
function sipUriOf(num) {
  const user = num.telnyxSipUsername || num.sipUsername
  const isKam = num.telnyxCredentialId && String(num.telnyxCredentialId).startsWith('kam:')
  const domain = isKam ? (num.sipDomain || 'sip.speechcue.com') : 'sip.telnyx.com'
  return `sip:${user}@${domain}`
}
function sipRingable(num, chatId) {
  if (!num?.sipUsername) return false
  if (canAccessFeature(num.plan, 'sipCredentials')) return true
  return canAccessFeature(num.plan, 'browserPhone') && !!num.features?.browserRing?.enabled && browserRing.isOnline(chatId)
}
// "Phone apps are not on your plan" notice — at most once per 10 minutes per account (apps retry fast).
const _sipPlanNotices = new Map()
function _sipPlanNotice(chatId) {
  const k = String(chatId), now = Date.now()
  if (now - (_sipPlanNotices.get(k) || 0) < 10 * 60000) return false
  _sipPlanNotices.set(k, now)
  return true
}


// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// CALL INITIATED — Answer or reject based on limits
// Also handles OUTBOUND SIP calls (Twilio bridge)
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

async function handleCallInitiated(payload) {
  const callControlId = payload.call_control_id
  let to = (payload.to || '').replace(/[^+\d]/g, '')
  let from = (payload.from || '').replace(/[^+\d]/g, '')
  const direction = payload.direction
  const connectionId = payload.connection_id || ''
  const sipConnectionId = process.env.TELNYX_SIP_CONNECTION_ID || ''

  // Webhook delivery delay diagnostic — Telnyx sometimes delivers events with multi-second lag
  if (payload.start_time) {
    const ageMs = Date.now() - new Date(payload.start_time).getTime()
    if (ageMs > 5000) {
      log(`[Voice] ⚠️ Stale call.initiated: ${ageMs}ms old cc=${callControlId} to=${to}`)
    }
  }

  log(`[Voice] handleCallInitiated: ${direction || '?'} from=${from} to=${to} conn=${connectionId} cc=${callControlId}`)

  // Bird is calling one of our numbers armed for caller-ID verification: answer, record its spoken code, hang up.
  if (direction === 'incoming' && _db && require('./bird').enabled()) {
    try {
      // A Retell number reaches us on its landing number: Bird's calls are matched to the customer number.
      const vTo = (await _phoneNumbersOf?.findOne({ 'val.numbers.landingNumber': to }, { projection: { 'val.numbers.phoneNumber': 1, 'val.numbers.landingNumber': 1 } }).catch(() => null))?.val?.numbers?.find(n => n.landingNumber === to)?.phoneNumber || to
      // Proof call for the Bird caller-ID test: note which caller ID arrived, then decline.
      if (await _db.collection('birdProofWatch').findOne({ _id: vTo, until: { $gt: new Date() } })) {
        await _db.collection('birdProofCalls').insertOne({ to: vTo, from, at: new Date() })
        log(`[Voice] Bird proof call arrived on ${vTo} showing ${from}`)
        await _telnyxApi.rejectCall(callControlId).catch(() => {})
        delete activeCalls[callControlId]
        return
      }
      // Only Bird's verification line is intercepted — real callers to an armed customer number are handled normally.
      if (await birdVerify().isArmed(vTo)) {
        log(`[Voice] Bird verification call ${from} → ${vTo}: answering and recording the code`)
        activeCalls[callControlId] = { chatId: null, from, to: vTo, startedAt: new Date(), phase: 'bird_verify', direction: 'incoming' }
        await _telnyxApi.answerCall(callControlId)
        await _telnyxApi.startRecording(callControlId, 'single', 'mp3')
        setTimeout(async () => {
          await _telnyxApi.stopRecording(callControlId).catch(() => {})
          setTimeout(() => _telnyxApi.hangupCall(callControlId).catch(() => {}), 3000)
        }, 40000)
        return
      }
    } catch (e) { log(`[Voice] Bird verification answer failed for ${to}: ${e.message}`) }
  }

  // ── SKIP: our own outbound PSTN leg created by an auto-routed transfer ──
  // Telnyx fires call.initiated for the NEW leg we created via `transfer` (direction=outgoing,
  // from=<our ANI>, no SIP credential). It's already tracked/billed on the A-leg. Re-processing it
  // would run a 250-credential reverse lookup, resolve the WRONG user, and delay the call ~3s.
  if (_isSelfPstnLeg(payload)) {
    log(`[Voice] Skipping self-originated PSTN transfer leg cc=${callControlId} to=${to} (already tracked on A-leg)`)
    return
  }

  // ── OUTBOUND / SIP CALLS ──
  // Route to SIP handler if:
  // 1. direction is 'outgoing' (explicit outbound)
  // 2. connection_id matches SIP Connection (outbound from SIP device)
  const isFromSipConnection = (sipConnectionId && connectionId === sipConnectionId) || sipLogins.isSipConnection(connectionId)
  if (direction === 'outgoing' || (isFromSipConnection && direction !== 'incoming')) {
    await handleOutboundSipCall(payload)
    return
  }

  // ── INBOUND CALLS (via Call Control App) ──
  // With numbers assigned to Call Control App, all inbound calls arrive here
  // with direction='incoming'. We answer and apply IVR/forwarding/voicemail.

  // eSIM set to "Ring in CloudIVR" (Spenza SIP gateway): the call runs the menu of the calling number the owner picked.
  const esimLine = _db && /^\+1\d{10}$/.test(to) ? await _db.collection('esimLines').findOne({ phoneNumber: to, status: 'active', callsTo: 'browser', ivrNumber: { $ne: null } }).catch(() => null) : null
  if (esimLine) log(`[Voice] eSIM ${to} → menu of ${esimLine.ivrNumber}`)
  // A number bought elsewhere (e.g. Retell) forwards to a landing number of ours: run the bought number's setup.
  // Infobip fax numbers: straight to the fax receiver on our SIP server (no menu, no billing as a call).
  if (direction === 'incoming' && String(callControlId).startsWith('ib:') && await require('./infobip/fax').isFaxNumber(to).catch(() => false)) return require('./infobip/fax').inbound(callControlId, from, to)
  const landed = !esimLine && _phoneNumbersOf ? await _phoneNumbersOf.findOne({ 'val.numbers': { $elemMatch: { landingNumber: to, status: { $in: ['active', 'suspended'] } } } }).catch(() => null) : null
  const landedNum = landed?.val?.numbers?.find(n => n.landingNumber === to)
  if (landedNum) { log(`[Voice] Landing ${to} → ${landedNum.phoneNumber}`); to = landedNum.phoneNumber }
  if (landedNum?.provider === '2chat' && from === landedNum.phoneNumber) {
    const real = await require('./twochat').realCaller(landedNum.phoneNumber)
    if (real) { log(`[Voice] 2Chat real caller ${real}`); from = real; payload.from = real }
  }
  // Lookup number owner — get FRESH data from DB
  const owner = await findNumberOwner(esimLine ? esimLine.ivrNumber : to)
  if (esimLine && owner.chatId && String(owner.chatId) !== String(esimLine.chatId)) owner.chatId = null
  const { chatId, num, numbers: ownerNumbers } = owner
  if (esimLine) { to = esimLine.ivrNumber; payload.esimNumber = esimLine.phoneNumber }
  if (!chatId || !num) {
    log(`[Voice] ⚠️ ORPHANED NUMBER: No owner found for ${to} — inbound call from ${from} rejected. Number may need cleanup.`)
    // Reject BEFORE answering. A robocaller/scanner flooding an orphaned or
    // de-provisioned number sends bursts of call.initiated that hang up in <1s;
    // answering+speaking on those legs produced 90102 (answer on outbound leg) and
    // 90034 (speak before answered) error storms. reject() sends a SIP rejection
    // without ever answering — no billed answer, no error storm.
    await _telnyxApi.rejectCall(callControlId, 'CALL_REJECTED').catch(() => {})
    // Throttle the admin alert — one alert per number per 6h so a flood can't spam admin.
    const _nowMs = Date.now()
    const _lastAlert = _orphanAlertThrottle.get(to) || 0
    if (_nowMs - _lastAlert > 6 * 3600000) {
      _orphanAlertThrottle.set(to, _nowMs)
      if (_bot && process.env.TELEGRAM_ADMIN_CHAT_ID) {
        const msg = _trans('vs.orphanedNumberAlert', 'en', to, from)
        if (msg) _bot.sendMessage(process.env.TELEGRAM_ADMIN_CHAT_ID, msg, { parse_mode: 'HTML' }).catch(() => {})
      }
    }
    return
  }

  log(`[Voice] Number owner found: chatId=${chatId} plan=${num.plan} status=${num.status} sip=${!!num.sipUsername} fwd=${!!num.features?.callForwarding?.enabled}(${num.features?.callForwarding?.mode || 'n/a'}) ivr=${!!num.features?.ivr?.enabled} vm=${!!num.features?.voicemail?.enabled}`)

  // ── CHECK: Number suspended? ──
  if (num.status !== 'active') {
    log(`[Voice] Number ${to} is ${num.status}, rejecting call`)
    try {
      await _telnyxApi.answerCall(callControlId)
      await _telnyxApi.speakOnCall(callControlId, 'This number is no longer in service.')
      setTimeout(() => _telnyxApi.hangupCall(callControlId), 4000)
    } catch (e) {
      await _telnyxApi.hangupCall(callControlId).catch(() => {})
    }
    return
  }

  webEvents().emit(chatId, 'call.started', { number: to, from, direction: 'inbound', callId: callControlId })

  // ── AI agent answers (Business, billed per started minute from the wallet; plan minutes untouched) ──
  // Forward-always wins over the AI agent: the owner asked for every call to ring their phone.
  const _fwdAlways = num.features?.callForwarding?.enabled && num.features.callForwarding.mode === 'always' && num.features.callForwarding.forwardTo
  let _aiClosed = false
  if (num.features?.aiAgent?.enabled && !_fwdAlways) {
    try { const r = await require('./ai-agent').tryInbound({ payload, chatId, num }); if (r === 'voicemail') _aiClosed = true; else if (r) return } catch (e) { log(`[AIAgent] inbound error: ${e.message}`) }
  }

  const _freeTestRing = require('./test-my-number').isFreeTestRing(from, to)
  if (_freeTestRing) log(`[Voice] Free Test My Number ring ${from} → ${to} — not billed`)

  // ── CHECK: Inbound minutes limit reached? → Try overage billing ──
  if (!_freeTestRing && isMinuteLimitReached(num, ownerNumbers)) {
    const inboundRate = getCallRate(from) + surchargeOfNum(num) // Rate based on caller's country
    let overageAllowed = false
    if (_walletOf) {
      try {
        const check = await smartWalletCheck(_walletOf, chatId, inboundRate)
        if (check.sufficient) {
          overageAllowed = true
          log(`[Voice] Minutes limit reached for ${to}, but wallet has funds (${check.currency}) — allowing overage at $${inboundRate}/min`)
        }
      } catch (e) { log(`[Voice] Overage check error: ${e.message}`) }
    }
    if (!overageAllowed) {
      const inboundRate = getCallRate(from)
      const _pool = planLifecycle.poolUsage(ownerNumbers, num)
      log(`[Voice] Minutes limit reached for ${to} (${_pool.minutesUsed}/${_pool.minuteLimit} shared), no wallet balance — rejecting call`)
      try {
        await _telnyxApi.answerCall(callControlId)
        await _telnyxApi.speakOnCall(callControlId, 'Your inbound minutes limit has been reached and wallet balance is insufficient. Please top up your wallet or upgrade your plan.')
        setTimeout(() => _telnyxApi.hangupCall(callControlId), 6000)
      } catch (e) {
        await _telnyxApi.hangupCall(callControlId).catch(() => {})
      }
      const lang = await _getUserLang(chatId)
      const region = isUSCanada(from) ? 'US/CA' : 'Intl'
      const msg = _trans('vs.incomingCallBlockedWalletEmpty', lang, formatPhone(to), formatPhone(from), inboundRate, region)
      if (msg) _bot?.sendMessage(chatId, msg, { parse_mode: 'HTML' }).catch(() => {})
      return
    }
  }

  // Store session data
  activeCalls[callControlId] = {
    chatId,
    num,
    from,
    to,
    esimNumber: payload.esimNumber || null,
    startedAt: new Date(),
    phase: 'answering',
    isTestCall: _freeTestRing,
    recordingEnabled: num.features?.recording === true && canAccessFeature(num.plan, 'callRecording'),
    // On/off hours (CloudIVR web): outside the hours the number doesn't ring (voicemail / message / backups) — see routeOffHours.
    offHours: _aiClosed || !!(num.features?.hours?.enabled && !numberHours.isOpen(num.features.hours)),
    // AI receptionist closed + "send to voicemail": straight to voicemail (no backups, no closed-message choice).
    aiClosed: _aiClosed,
  }

  // ── MID-CALL LIMIT MONITOR ──
  // All call types: plan minutes first, then overage at destination-based rate
  const _callPool = planLifecycle.poolUsage(ownerNumbers, num)
  const minuteLimit = _callPool.minuteLimit
  const sessionRef = activeCalls[callControlId]
  sessionRef._limitTimer = setInterval(async () => {
    const sess = activeCalls[callControlId]
    if (!sess) { clearInterval(sessionRef._limitTimer); return }
    if (sess.isTestCall) return
    const elapsedSec = Math.floor((Date.now() - sess.startedAt.getTime()) / 1000)
    const elapsedMin = Math.ceil(elapsedSec / 60)

    // Determine destination for rate calculation
    const isForwarded = sess.phase === 'forwarding' || sess.phase === 'ivr_forward'
    const isOutbound = sess.direction === 'outgoing'
    const destination = isForwarded
      ? (num.features?.callForwarding?.forwardTo || from)
      : isOutbound ? to : from
    const rate = getCallRate(destination)

    // Check plan minutes + overage
    if (minuteLimit !== Infinity) {
      const projectedTotal = _callPool.minutesUsed + elapsedMin
      if (projectedTotal >= minuteLimit) {
        let canContinue = false
        if (_walletOf) {
          try {
            const deductResult = await smartWalletDeduct(_walletOf, chatId, rate, {
              type: 'twilio_per_minute_overage', callType: 'TwilioCall',
              description: `Twilio overage: ${from} → ${to} ($${rate}/min)`,
              destination, phoneNumber: num.phoneNumber,
            })
            if (deductResult.success) {
              canContinue = true
              if (!sess._overageNotified) {
                sess._overageNotified = true
                const chargedStr = deductResult.currency === 'ngn' ? `₦${deductResult.chargedNgn}/min` : `$${rate}/min`
                const lang = await _getUserLang(chatId)
                const region = isUSCanada(destination) ? 'US/CA' : 'Intl'
                const msg = _trans('vs.overageActive', lang, chargedStr, region, deductResult.currency.toUpperCase())
                if (msg) _bot?.sendMessage(chatId, msg, { parse_mode: 'HTML' }).catch(() => {})
              }
            }
          } catch (e) { log(`[Voice] Mid-call overage error: ${e.message}`) }
        }
        if (!canContinue) {
          log(`[Voice] Mid-call limit reached for ${to}: projected ${projectedTotal}/${minuteLimit} min, no wallet balance. Disconnecting.`)
          clearInterval(sessionRef._limitTimer)
          sess._limitDisconnect = true
          try {
            await _telnyxApi.speakOnCall(callControlId, 'Your call limit and wallet balance have been exhausted. This call will now end.')
            setTimeout(() => _telnyxApi.hangupCall(callControlId), 5000)
          } catch (e) {
            await _telnyxApi.hangupCall(callControlId).catch(() => {})
          }
          const lang = await _getUserLang(chatId)
          const msg = _trans('vs.callEndedPlanWalletExhausted', lang, elapsedMin)
          if (msg) _bot?.sendMessage(chatId, msg, { parse_mode: 'HTML' }).catch(() => {})
        }
      }
    }
  }, 60000)

  // ── SIP DEVICE RING (NO AUTO-ANSWER) ──
  // If number has SIP credentials, ring the SIP device BEFORE answering.
  // The caller hears real network ringback. Only answer when SIP device picks up.
  // If SIP device doesn't answer → answer + voicemail/forwarding/missed fallback.
  const fwdConfig = num.features?.callForwarding
  const ivrConfig = num.features?.ivr
  // Free test ring: also ring the line's SIP login when only the web browser phone is signed in to it.
  const hasSip = sipRingable(num, chatId) || (sessionRef.isTestCall && !!num.sipUsername)
  const hasIvr = ivrConfig?.enabled && canAccessFeature(num.plan, 'ivr') && ivrConfig.options && Object.keys(ivrConfig.options).length > 0
  // A ring group (several phones at once) needs the answered call too, like forward-always.
  const hasForwardAlways = (fwdConfig?.enabled && fwdConfig.forwardTo && fwdConfig.mode === 'always') || ringGroupOn(num)

  // ── BROWSER RING (CloudIVR web "Ring me in the browser", Pro+; answering as text needs Business) ──
  // While the owner has the web app open, a big ringing banner offers: answer as text (relay engine), answer by voice
  // (browser phone, through the SIP ring below) or decline. Same exclusions as the SIP ring. No tab open → unchanged.
  const brCfg = num.features?.browserRing
  if (brCfg?.enabled && canAccessFeature(num.plan, 'browserRing') && !hasIvr && !hasForwardAlways && !sessionRef.offHours && browserRing.isOnline(chatId)) {
    const ringSecs = fwdConfig?.ringTimeout || 25
    if (hasSip) {
      // The SIP ring below keeps the caller ringing and runs the fallback on timeout; the banner is an extra alert.
      browserRing.add({ chatId, phone: to, from, ccid: callControlId, timeoutMs: ringSecs * 1000 })
    } else {
      sessionRef.phase = 'ringing_browser'
      sessionRef._browserRing = { vmConfig: num.features?.voicemail, fwdConfig, num, chatId, fromNumber: to, unanswered: true, type: 'browser_ring' }
      browserRing.add({ chatId, phone: to, from, ccid: callControlId, timeoutMs: ringSecs * 1000, onTimeout: () => browserNoAnswer(callControlId, 'timeout').catch(e => log(`[Voice] browser ring fallback error: ${e.message}`)) })
      log(`[Voice] Ringing the web app (unanswered) for ${num.phoneNumber} (timeout: ${ringSecs}s)`)
      const lang = await _getUserLang(chatId)
      const msg = _trans('vs.incomingCall', lang, formatPhone(from), formatPhone(to))
      if (msg) _bot?.sendMessage(chatId, msg, { parse_mode: 'HTML' }).catch(() => {})
      return // Don't answer — the web app decides, or the timer falls back
    }
  }

  // Only do unanswered SIP ring if: has SIP, no IVR, no forward-always (those need answered call), and the number is not off
  // Landed (Retell-forwarded) calls: Retell doesn't pass a caller hang-up on while unanswered, so answer and ring with ringback.
  if (hasSip && !hasIvr && !hasForwardAlways && !sessionRef.offHours && !landedNum) {
    sessionRef.phase = 'ringing_sip'
    const sipUser = num.telnyxSipUsername || num.sipUsername
    const sipUri = sipUriOf(num)
    const ringTimeout = fwdConfig?.ringTimeout || 25
    const vmConfig = num.features?.voicemail
    log(`[Voice] Ringing SIP device (unanswered): ${sipUri} for ${num.phoneNumber} (timeout: ${ringTimeout}s)`)
    require('./sip-presence').noteIfOffline({ db: _db, bot: _bot, chatId, num, from: formatPhone(from), web: require('./cloudivr-web/notify.js').isWebChatId(chatId), log }).catch(e => log(`[SipPresence] ${e.message}`))

    try {
      const newCall = await _telnyxApi.createOutboundCall(from, sipUri, null, null, { ringFor: callControlId })
      // Pass original caller's number as 'from' so SIP device shows correct caller ID
      if (newCall?.callControlId) {
        activeBridgeTransfers[newCall.callControlId] = {
          originalCallControlId: callControlId,
          forwardTo: sipUri,
          fromNumber: to,
          type: 'sip_ring',
          vmConfig,
          fwdConfig,
          chatId,
          num,
          phase: 'ringing',
          unanswered: true, // Original inbound NOT yet answered
          createdAt: new Date(),
        }
        sessionRef.sipRingCallControlId = newCall.callControlId // Track for hangup cleanup

        const lang = await _getUserLang(chatId)
        const msg = _trans('vs.incomingCall', lang, formatPhone(from), formatPhone(to))
        if (msg) _bot?.sendMessage(chatId, msg, { parse_mode: 'HTML' }).catch(() => {})

        // Timeout: SIP device didn't answer — answer inbound + fallback
        setTimeout(async () => {
          const transfer = activeBridgeTransfers[newCall.callControlId]
          if (transfer && transfer.phase !== 'bridged') {
            log(`[Voice] SIP ring timeout: device didn't answer in ${ringTimeout}s — falling through`)
            await _telnyxApi.hangupCall(newCall.callControlId).catch(() => {})
          }
        }, ringTimeout * 1000)
        return // Don't answer — wait for SIP device
      }
    } catch (e) {
      log(`[Voice] Failed to ring SIP device: ${e.message} — answering and routing normally`)
    }
    // If SIP ring failed, fall through to normal answer + routing
    browserRing.removeByCcid(callControlId)
  }

  // Answer the call — for non-SIP numbers, or SIP ring failed, or IVR/forwarding-always
  log(`[Voice] Answering call for ${to} (hasSip=${hasSip}, hasIvr=${hasIvr}, hasForwardAlways=${hasForwardAlways}) — waiting for call.answered to apply features`)
  try {
    const ansResult = await _telnyxApi.answerCall(callControlId)
    // Fix #3: answerCall now returns null for 90018 (call already ended) instead of throwing
    if (ansResult === null) {
      log(`[Voice] answerCall returned null (call ended before answer) for ${to} cc=${callControlId} — skipping feature routing`)
      if (sessionRef._limitTimer) clearInterval(sessionRef._limitTimer)
      delete activeCalls[callControlId]
      return
    }
    log(`[Voice] answerCall accepted for ${to} cc=${callControlId} — Telnyx will fire call.answered next`)
  } catch (answerErr) {
    const errMsg = answerErr?.message || ''
    log(`[Voice] answerCall error for ${to}: ${errMsg}`)
    if (sessionRef._limitTimer) clearInterval(sessionRef._limitTimer)
    delete activeCalls[callControlId]
    return
  }
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// OUTBOUND SIP CALL — Bridge Twilio numbers through Twilio PSTN
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

async function handleOutboundSipCall(payload) {
  const callControlId = payload.call_control_id
  const rawTo = payload.to || ''
  const rawFrom = payload.from || ''
  const connectionId = payload.connection_id || ''

  // ── CRITICAL FIX: Check if this is an outbound IVR call FIRST ──
  // Outbound IVR calls (initiated via bot) arrive with direction='outgoing' but are NOT SIP-originated.
  // If we have a session for this call, it should NOT be processed here as a SIP call.
  if (outboundIvrCalls[callControlId]) {
    log(`[Voice] Outbound IVR call detected: ${callControlId} — routing to IVR handler`)
    // Let the standard webhook handler (handleOutboundIvrInitiated) process this
    return
  }

  // Detect SIP-originated calls using multiple methods:
  // 1. sip: prefix or @ in from field (SIP URI format — user dialing via SIP client with URI)
  // 2. connection_id matches our SIP Connection ID (Telnyx credential connection outbound —
  //    from field will be phone number, not SIP URI)
  const sipConnectionId = process.env.TELNYX_SIP_CONNECTION_ID || ''
  const isSipByFromField = rawFrom.startsWith('sip:') || rawFrom.includes('@')
  const isSipByConnection = (sipConnectionId && connectionId === sipConnectionId) || sipLogins.isSipConnection(connectionId)
  const fromClean = rawFrom.replace(/[^+\d]/g, '')
  const toClean = rawTo.replace(/[^+\d]/g, '')

  // For connection_id based detection, check if we already have an active session
  // that initiated a transfer to this destination (avoid double-processing transfer legs)
  const isDuplicateSession = activeCalls[callControlId] !== undefined
  
  const isSipOriginated = isSipByFromField || isSipByConnection

  if (!isSipOriginated) {
    log(`[Voice] Outbound call from ${rawFrom} to ${rawTo} (conn=${connectionId}) — not on SIP connection, ignoring`)
    return
  }

  if (isDuplicateSession) {
    log(`[Voice] Outbound SIP: Already tracking call ${callControlId}, skipping duplicate`)
    return
  }

  // Determine if Telnyx auto-routed this call (state=bridging means already routing)
  const isAutoRouted = isSipByConnection && !isSipByFromField
  log(`[Voice] SIP call detected: byFromField=${isSipByFromField}, byConnection=${isSipByConnection}, autoRouted=${isAutoRouted}, connection_id=${connectionId}`)

  // Parse destination number from SIP URI: sip:+1234567890@domain → +1234567890
  let destination = rawTo.replace(/[^+\d]/g, '')
  if (rawTo.startsWith('sip:')) {
    destination = rawTo.replace('sip:', '').split('@')[0].replace(/[^+\d]/g, '')
  }

  // E.164 normalization — SIP clients may dial without + prefix
  // 10 digits (US/CA local) → prepend +1
  // 11 digits starting with 1 (US/CA with country code) → prepend +
  // Already has + → leave as-is
  // Softphone international prefixes: 011 (US/CA) or 00 → +
  if (/^(011|00)[1-9]\d{6,}$/.test(destination)) destination = '+' + destination.replace(/^(011|00)/, '')
  if (destination && !destination.startsWith('+')) {
    if (destination.length === 10) {
      destination = '+1' + destination
    } else if (destination.length === 11 && destination.startsWith('1')) {
      destination = '+' + destination
    } else if (destination.length > 6) {
      destination = '+' + destination // International — assume country code included
    }
  }

  // ── CRITICAL FIX: Extract actual SIP credential username ──
  // When calls go through the shared Telnyx SIP connection, the webhook 'from' field
  // contains the connection's phone number (e.g. +18889020132), NOT the SIP username.
  // This caused findNumberBySipUser to match the connection's number owner (wrong user)
  // instead of the actual SIP caller. We must extract the real SIP username from:
  // 1. SIP URI in 'from' field (sip:user@domain)
  // 2. custom_headers (Telnyx may forward SIP headers)
  // 3. sip_headers field
  // 4. from_display_name
  let sipUsername = rawFrom
  let credentialExtracted = false

  // Method 1: Parse from SIP URI format
  if (rawFrom.includes('@')) {
    sipUsername = rawFrom.replace(/^sip:/, '').split('@')[0]
    credentialExtracted = true
  }

  // Method 1b: Check from_sip_uri field — Telnyx includes the actual SIP URI of the caller
  // This is the MOST RELIABLE source for connection-based calls where 'from' is just the phone number
  // Value format varies: "sip:gencredXYZ@domain" or just "gencredXYZ@domain" (no sip: prefix)
  if (!credentialExtracted && payload.from_sip_uri) {
    const uri = payload.from_sip_uri.replace(/^sip:/, '')
    const atIdx = uri.indexOf('@')
    if (atIdx > 0) {
      const uriUser = uri.substring(0, atIdx)
      if (uriUser && !uriUser.startsWith('+') && !/^\d+$/.test(uriUser)) {
        sipUsername = uriUser
        credentialExtracted = true
        log(`[Voice] SIP credential extracted from from_sip_uri: ${sipUsername} (uri=${payload.from_sip_uri})`)
      }
    }
  }

  // Method 2: Check custom_headers for SIP identity
  if (!credentialExtracted && Array.isArray(payload.custom_headers)) {
    for (const h of payload.custom_headers) {
      const hName = (h.name || '').toLowerCase()
      // Look for common SIP headers that contain the authenticated user
      if (['p-asserted-identity', 'x-authenticated-user', 'x-credential-username', 'from', 'remote-party-id'].includes(hName)) {
        const sipMatch = (h.value || '').match(/sip:([^@>]+)@/)
        if (sipMatch && sipMatch[1] && !sipMatch[1].startsWith('+')) {
          sipUsername = sipMatch[1]
          credentialExtracted = true
          log(`[Voice] SIP credential extracted from custom_headers[${h.name}]: ${sipUsername}`)
          break
        }
      }
    }
  }

  // Method 3: Check sip_headers
  if (!credentialExtracted && payload.sip_headers && typeof payload.sip_headers === 'object') {
    for (const [hName, hValue] of Object.entries(payload.sip_headers)) {
      if (['from', 'p-asserted-identity', 'contact'].includes(hName.toLowerCase())) {
        const sipMatch = (hValue || '').match(/sip:([^@>]+)@/)
        if (sipMatch && sipMatch[1] && !sipMatch[1].startsWith('+')) {
          sipUsername = sipMatch[1]
          credentialExtracted = true
          log(`[Voice] SIP credential extracted from sip_headers[${hName}]: ${sipUsername}`)
          break
        }
      }
    }
  }

  // Method 4: Check from_display_name (some SIP clients set this to the SIP username)
  // Method 3b: a per-number short login's own connection tells us the user directly.
  if (!credentialExtracted && sipLogins.userForConnection(connectionId)) {
    sipUsername = sipLogins.userForConnection(connectionId)
    credentialExtracted = true
    log(`[Voice] SIP user ${sipUsername} identified by its own connection ${connectionId}`)
  }
  if (!credentialExtracted && payload.from_display_name && (payload.from_display_name.startsWith('gencred') || sipLogins.isShortLogin(payload.from_display_name))) {
    sipUsername = payload.from_display_name
    credentialExtracted = true
    log(`[Voice] SIP credential extracted from from_display_name: ${sipUsername}`)
  }

  // ── Full payload dump for SIP calls (helps diagnose credential extraction) ──
  if (!credentialExtracted && isSipByConnection) {
    try {
      const payloadKeys = Object.keys(payload).join(', ')
      log(`[Voice] SIP FULL PAYLOAD KEYS: ${payloadKeys}`)
      log(`[Voice] SIP PAYLOAD DETAIL: custom_headers=${JSON.stringify(payload.custom_headers)}, sip_headers=${JSON.stringify(payload.sip_headers)}, from_display_name=${payload.from_display_name || 'N/A'}, client_state=${payload.client_state || 'N/A'}, from_sip_uri=${payload.from_sip_uri || 'N/A'}, to_sip_uri=${payload.to_sip_uri || 'N/A'}`)
    } catch (e) { /* ignore logging errors */ }
  }

  log(`[Voice] Outbound SIP: from=${sipUsername} (cleaned=${fromClean}) to=${destination} (${callControlId}, conn=${connectionId}, credentialExtracted=${credentialExtracted})`)

  // ── PRE-DIAL INSTANT BLOCK ──
  // Check in-memory blocklist BEFORE any async/DB operations.
  // Sub-millisecond check: if this SIP credential is known-blocked (low balance, etc.),
  // immediately reject the call. For auto-routed calls, this rejects so fast that
  // the PSTN leg likely hasn't connected yet → zero carrier charge.
  // Free test logins are never billed, so a balance block must not stop them (e.g. a block left from when the wallet was $0).
  if (credentialExtracted && sipUsername && (_sipPreDialBlocklist.has(sipUsername) || isWalletRejectCooldown(sipUsername)) && await _isActiveTestCredential(sipUsername)) {
    log(`[Voice] Free test login ${sipUsername} — clearing balance block, test calls are free`)
    removeSipPreDialBlock(sipUsername)
    delete walletRejectCooldown[sipUsername]
  }
  if (credentialExtracted && sipUsername && _sipPreDialBlocklist.has(sipUsername)) {
    const block = _sipPreDialBlocklist.get(sipUsername)
    log(`[Voice] PRE-DIAL BLOCK: ${sipUsername} (chatId ${block.chatId}) — instant reject (reason: ${block.reason})`)
    try {
      if (isAutoRouted) {
        await _telnyxApi.hangupCall(callControlId)
      } else {
        await _telnyxApi.rejectCall(callControlId, 'CALL_REJECTED')
      }
    } catch (e) { /* call may have already ended */ }
    // Increment hit counter for logging reduction
    if (!block._hits) block._hits = 0
    block._hits++
    if (block._hits <= 3 || block._hits % 20 === 0) {
      log(`[Voice] PRE-DIAL BLOCK: ${sipUsername} rejected (hit #${block._hits}) — ${block.reason}`)
    }
    // Notify the user why (throttled) so SIP-originated blocked calls are not silent.
    notifyPreDialLowBalance(block)
    return
  }

  // ── EXPIRED TEST CREDENTIAL EARLY BLOCK ──
  // If this SIP user was recently identified as an expired test credential,
  // silently drop without any DB lookups or API calls (saves resources)
  if (credentialExtracted && sipUsername && _expiredTestBlockSet.has(sipUsername)) {
    const blockedAt = _expiredTestBlockSet.get(sipUsername)
    if (Date.now() - blockedAt < EXPIRED_TEST_BLOCK_DURATION) {
      return // silent drop — expired test user keeps retrying
    }
    _expiredTestBlockSet.delete(sipUsername) // expired block, allow re-check
  }

  // ── UNIDENTIFIED-CREDENTIAL COST-LEAK BLOCK ──
  // A credential that repeatedly failed to map to an owner is temporarily hard-blocked so it stops
  // generating billable legs (and the expensive 250-credential reverse lookup) with no user to charge.
  if (credentialExtracted && sipUsername && _isUnidentifiedBlocked(sipUsername)) {
    try { await _telnyxApi.hangupCall(callControlId) } catch (e) { /* call may have already ended */ }
    return
  }

  // ── SIP Rate Limiting — prevent spam dialing ──
  if (!checkSipRateLimit(sipUsername, destination)) {
    log(`[Voice] ⚠️ SIP RATE LIMIT: ${sipUsername} → ${destination} — exceeded ${SIP_RATE_LIMIT_MAX} calls/${SIP_RATE_LIMIT_WINDOW/1000}s, rejecting`)
    // Not billed — the call never reaches the destination; the caller hears why.
    await sayAndHangup(callControlId, `You have called this number ${SIP_RATE_LIMIT_MAX} times in the last minute. Please wait a minute and try again.`)
    return
  }

  // ── Wallet rejection cooldown — skip expensive credential lookup if recently rejected ──
  // When a user's wallet is too low, we cache the rejection for 5 minutes.
  // Subsequent calls from the same number are immediately rejected without
  // the costly 116-credential reverse lookup, DB queries, or wallet API calls.
  //
  // CRITICAL FIX: Only use early cooldown for calls where we extracted the actual SIP credential
  // (credentialExtracted=true). For connection-based calls (from=shared connection ANI like +18556820054),
  // ALL users share the same 'from' number, so keying cooldown on fromClean would block ALL users
  // when just ONE user has low balance. For these shared-connection calls, the cooldown check
  // is deferred to AFTER user identification (see post-identification cooldown check below).
  const cooldownKey = credentialExtracted ? sipUsername : null
  if (cooldownKey && isWalletRejectCooldown(cooldownKey)) {
    const cooldownEntry = walletRejectCooldown[cooldownKey]
    const hitCount = cooldownEntry?.hitCount || 1
    const effectiveDuration = getEscalatedCooldownMs(hitCount)
    // Reduced logging after first few hits (prevent log spam)
    if (hitCount <= 3) {
      log(`[Voice] ⚠️ WALLET COOLDOWN: ${cooldownKey} — rejected for low balance (hit #${hitCount}, cooldown=${effectiveDuration / 60000}min)`)
    } else if (hitCount % 10 === 0) {
      log(`[Voice] ⚠️ WALLET COOLDOWN: ${cooldownKey} — still blocked (hit #${hitCount}, cooldown=${effectiveDuration / 60000}min)`)
    }
    // Send low-balance notification only for first N hits (suppress spam)
    if (_bot && cooldownEntry?.chatId && shouldSendWalletCooldownNotification(cooldownKey)) {
      markWalletCooldownNotified(cooldownKey)
      const lang = await _getUserLang(cooldownEntry.chatId)
      const baseMsg = _trans('vs.outboundCallingLocked', lang)
      const fullMsg = baseMsg + 
        `Your wallet balance has dropped below $${LOW_BALANCE_TRIGGER}. To protect your account, outbound calls are temporarily locked.\n\n` +
        `💰 <b>Top up at least $${LOW_BALANCE_RESUME}</b> to resume calling.\n` +
        `Use 👛 <b>Wallet</b> to add funds.`
      if (baseMsg) _bot.sendMessage(cooldownEntry.chatId, fullMsg, { parse_mode: 'HTML' }).catch(() => {})
    }
    try {
      await _telnyxApi.hangupCall(callControlId)
    } catch (e) { /* silently reject */ }
    return
  }

  // Look up the SIP user → find their phone number and provider
  // Pass the SIP connection's phone number to prevent wrong-user matching
  // When from=connection_number and no credential was extracted, the old code would match
  // the connection's number owner (wrong user) instead of the actual SIP caller
  // Detect: when call is from SIP connection and sipUsername looks like a phone number (not a gencred),
  // it's the connection's default number, not the actual SIP user
  const isConnectionDefaultNumber = isSipByConnection && !credentialExtracted && /^\+?\d+$/.test(sipUsername)
  const connectionPhoneNumber = isConnectionDefaultNumber ? fromClean : null
  
  if (isConnectionDefaultNumber) {
    log(`[Voice] SIP from=${fromClean} is connection's default number (no credential in payload) — phone match will be blocked to prevent wrong-user billing`)
  }
  
  // ── FAST PATH: Check recent test credential cache BEFORE expensive DB/API lookups ──
  // When a user just created a test credential via /testsip, we can instantly identify them
  // without scanning all 145+ Telnyx credentials. This also solves the multi-match
  // disambiguation bug where the wrong user's low balance killed another user's call.
  let lookupResult = { chatId: null, num: null }
  let skipReverseLookup = false
  
  if (!credentialExtracted && isSipByConnection) {
    // Scan the recent test credentials cache for any entry matching this connection
    // The user who JUST created their credential (seconds/minutes ago) is almost certainly the caller
    // If multiple recent entries exist, prefer the most recently registered one
    let bestCacheMatch = null
    let bestCacheTime = 0
    for (const [cachedSipUser, cacheEntry] of _recentTestCredentials) {
      if (Date.now() - cacheEntry.registeredAt < RECENT_TEST_CREDENTIAL_TTL && cacheEntry.registeredAt > bestCacheTime) {
        bestCacheMatch = { sipUser: cachedSipUser, entry: cacheEntry }
        bestCacheTime = cacheEntry.registeredAt
      }
    }
    if (bestCacheMatch) {
      const cachedLookup = await findNumberBySipUser(bestCacheMatch.sipUser, null, null)
      if (cachedLookup.chatId === bestCacheMatch.entry.chatId && cachedLookup.num) {
        lookupResult = cachedLookup
        sipUsername = bestCacheMatch.sipUser
        credentialExtracted = true
        skipReverseLookup = true
        log(`[Voice] ✅ Fast-path match via recent test credential cache: ${sipUsername} → chatId ${bestCacheMatch.entry.chatId} (created ${Math.round((Date.now() - bestCacheMatch.entry.registeredAt) / 1000)}s ago)`)
      }
    }
  }
  
  if (!lookupResult.chatId && !skipReverseLookup) {
    lookupResult = await findNumberBySipUser(sipUsername, fromClean, connectionPhoneNumber)
  }
  
  // ── FALLBACK: If credential wasn't extracted from payload and no match found,
  // try reverse lookup via Telnyx credentials API ──
  if (!lookupResult.chatId && !credentialExtracted && isSipByConnection) {
    log(`[Voice] SIP credential not in payload and phone match blocked — trying Telnyx credentials reverse lookup`)
    try {
      const telnyxService = require('./telnyx-service.js')
      const credentials = await telnyxService.listSIPCredentials(connectionId)
      log(`[Voice] Found ${credentials.length} Telnyx credentials on connection`)
      
      // Try each credential username against our DB — collect ALL matches
      const matches = []
      for (const cred of credentials) {
        if (cred.sipUsername) {
          const tryResult = await findNumberBySipUser(cred.sipUsername, null, null)
          if (tryResult.chatId && tryResult.num && tryResult.num.status === 'active') {
            matches.push({ ...tryResult, credUsername: cred.sipUsername })
          }
        }
      }
      
      if (matches.length === 1) {
        // Only one active user with SIP credential — must be them
        lookupResult = matches[0]
        sipUsername = matches[0].credUsername
        log(`[Voice] Telnyx reverse lookup: unique match → ${sipUsername} → chatId ${lookupResult.chatId}, number ${lookupResult.num.phoneNumber}`)
      } else if (matches.length > 1) {
        // Multiple active users — disambiguate using recent call activity
        log(`[Voice] Telnyx reverse lookup: ${matches.length} possible users, trying recent-activity heuristic`)
        
        // Strategy: check each user's recent SIP call history — the one who most recently
        // made/received a call is most likely the current caller
        try {
          const db = _phoneNumbersOf?.s?.db
          const callLogs = db ? db.collection('callLogs') : null
          let bestMatch = null
          let bestTime = 0
          if (callLogs) {
            for (const m of matches) {
              const recentCall = await callLogs.findOne(
                { chatId: m.chatId, direction: 'outbound' },
                { sort: { createdAt: -1 }, projection: { createdAt: 1 } }
              )
              const t = recentCall?.createdAt ? new Date(recentCall.createdAt).getTime() : 0
              if (t > bestTime) {
                bestTime = t
                bestMatch = m
              }
            }
          }
          if (bestMatch) {
            lookupResult = bestMatch
            sipUsername = bestMatch.credUsername
            log(`[Voice] Multi-match resolved by recent activity: ${sipUsername} → chatId ${lookupResult.chatId} (last call: ${new Date(bestTime).toISOString()})`)
          } else {
            // No call history — use MOST RECENTLY CREATED test credential from DB
            // This is the critical fix: when multiple test users share the same SIP connection,
            // the user who just created their credential (via /testsip) is the one calling.
            let resolvedByCreation = false
            try {
              const testCredsCollection = db ? db.collection('testCredentials') : null
              if (testCredsCollection) {
                const matchUsernames = matches.map(m => m.credUsername)
                const mostRecent = await testCredsCollection.find({
                  sipUsername: { $in: matchUsernames },
                  expired: { $ne: true }
                }).sort({ createdAt: -1 }).limit(1).toArray()
                
                if (mostRecent.length > 0) {
                  const recentCred = mostRecent[0]
                  const match = matches.find(m => m.credUsername === recentCred.sipUsername)
                  if (match) {
                    lookupResult = match
                    sipUsername = match.credUsername
                    resolvedByCreation = true
                    log(`[Voice] ✅ Multi-match resolved by most recent credential creation: ${sipUsername} → chatId ${lookupResult.chatId} (created: ${recentCred.createdAt?.toISOString?.() || 'unknown'})`)
                  }
                }
              }
            } catch (dbErr) {
              log(`[Voice] testCredentials lookup failed: ${dbErr.message}`)
            }
            
            if (!resolvedByCreation) {
              // Absolute last resort — use first match (with warning)
              lookupResult = matches[0]
              sipUsername = matches[0].credUsername
              log(`[Voice] ⚠️ Multiple SIP credential matches, no call history AND no testCredentials resolution — using first: ${sipUsername} → chatId ${lookupResult.chatId}`)
            }
          }
        } catch (e) {
          // Call history check failed — try testCredentials creation time as fallback
          let resolvedByCreation = false
          try {
            const db2 = _phoneNumbersOf?.s?.db
            const testCredsCollection = db2 ? db2.collection('testCredentials') : null
            if (testCredsCollection) {
              const matchUsernames = matches.map(m => m.credUsername)
              const mostRecent = await testCredsCollection.find({
                sipUsername: { $in: matchUsernames },
                expired: { $ne: true }
              }).sort({ createdAt: -1 }).limit(1).toArray()
              
              if (mostRecent.length > 0) {
                const recentCred = mostRecent[0]
                const match = matches.find(m => m.credUsername === recentCred.sipUsername)
                if (match) {
                  lookupResult = match
                  sipUsername = match.credUsername
                  resolvedByCreation = true
                  log(`[Voice] ✅ Multi-match resolved by credential creation (call history err: ${e.message}): ${sipUsername} → chatId ${lookupResult.chatId}`)
                }
              }
            }
          } catch (_) { /* ignore nested error */ }
          
          if (!resolvedByCreation) {
            lookupResult = matches[0]
            sipUsername = matches[0].credUsername
            log(`[Voice] ⚠️ Multiple SIP credential matches (activity check failed: ${e.message}) — using first: ${sipUsername} → chatId ${lookupResult.chatId}`)
          }
        }
        log(`[Voice] Other matches: ${matches.filter(m => m.credUsername !== sipUsername).map(m => `${m.credUsername}→${m.chatId}`).join(', ')}`)
      } else {
        log(`[Voice] Telnyx reverse lookup found no matching users with active numbers`)
      }
    } catch (e) {
      log(`[Voice] Telnyx credentials reverse lookup error: ${e.message}`)
    }
  }
  
  const { chatId, num, expiredTest, expiredSipUser } = lookupResult

  // ── EXPIRED TEST CREDENTIAL: silent drop to prevent auto-route retry storm ──
  // When a test SIP user exhausts their free calls, the credential is marked expired.
  // But the SIP client stays registered and keeps re-dialing → Telnyx auto-routes →
  // webhook → "No owner found" → hangup → auto-route again → infinite loop.
  // Fix: detect expired test credentials, add to temporary block set, and hard-block.
  if (expiredTest) {
    const blockKey = expiredSipUser || sipUsername
    if (!_expiredTestBlockSet.has(blockKey)) {
      log(`[Voice] Expired test credential ${blockKey} — adding to 10-min block set (auto-route prevention)`)
      _expiredTestBlockSet.set(blockKey, Date.now())
      // Notify the user once that their test expired
      if (lookupResult.expiredChatId && _bot) {
        const lang = await _getUserLang(lookupResult.expiredChatId)
        const msg = _trans('vs.testCallsExpired', lang)
        if (msg) _bot.sendMessage(lookupResult.expiredChatId, msg, { parse_mode: 'HTML' }).catch(() => {})
      }
    }
    try { await _telnyxApi.hangupCall(callControlId) } catch (e) { /* silent */ }
    return
  }

  if (!chatId || !num) {
    const nowBlocked = (credentialExtracted && sipUsername) ? _recordUnidentifiedFailure(sipUsername) : false
    log(`[Voice] Outbound SIP: No owner found for SIP user ${sipUsername}, rejecting${nowBlocked ? ` — ${UNIDENTIFIED_FAIL_THRESHOLD} consecutive failures, credential BLOCKED for ${UNIDENTIFIED_BLOCK_DURATION / 60000}min to stop billable-leg cost leak` : ''}`)
    // Cost-leak visibility: record the unbillable billable-leg so the operator can see/reconcile it.
    try {
      const db = _phoneNumbersOf?.s?.db
      if (db) db.collection('unidentifiedCallLeaks').insertOne({
        sipUsername: sipUsername || null, from: fromClean || null, destination: destination || null,
        callControlId, isAutoRouted: !!isAutoRouted, blocked: nowBlocked, createdAt: new Date(),
      }).catch(() => {})
    } catch (e) { /* non-critical */ }
    try {
      await _telnyxApi.hangupCall(callControlId)
    } catch (e) { log(`[Voice] Reject error: ${e.message}`) }
    return
  }
  // Identification succeeded — clear any prior unidentified-failure state for this credential.
  if (credentialExtracted && sipUsername) _clearUnidentifiedFailure(sipUsername)

  // ── PLAN GATE: SIP apps and desk phones need a plan with SIP; the CloudIVR browser phone (signed header) works on
  // browser-phone plans (Starter). Free test credentials are not numbers on a plan. ──
  if (!lookupResult.isTestCall && !canAccessFeature(num.plan, 'sipCredentials')) {
    const fromBrowser = canAccessFeature(num.plan, 'browserPhone') && browserCallKey.valid(num.phoneNumber, browserCallKey.fromPayload(payload))
    if (!fromBrowser) {
      log(`[Voice] Outbound SIP: ${num.phoneNumber} (plan ${num.plan}) has no SIP apps and the call is not from the browser phone — rejecting`)
      try { await _telnyxApi.hangupCall(callControlId) } catch (e) { log(`[Voice] Reject error: ${e.message}`) }
      if (_sipPlanNotice(chatId)) {
        const msg = _trans('vs.sipPlanBlocked', await _getUserLang(chatId), formatPhone(num.phoneNumber), formatPhone(destination))
        if (msg) _bot?.sendMessage(chatId, msg, { parse_mode: 'HTML' }).catch(() => {})
      }
      return
    }
  }

  // ── TEST OUTBOUND SIP HOOK ──
  // If this user has an active "Test Outbound SIP" session, short-circuit the call:
  // hang up cleanly (no PSTN leg, no wallet charge, no connection fee) and report back.
  if (_testOutboundSipMatch) {
    try {
      const intercepted = await _testOutboundSipMatch(chatId, num, sipUsername, {
        provider: num.provider,
        destination,
        callControlId,
        autoRouted: isAutoRouted,
      })
      if (intercepted) {
        log(`[Voice] Outbound SIP test intercept: ${sipUsername} → ${destination} (chatId=${chatId}) — hung up, no billing`)
        return
      }
    } catch (e) {
      log(`[Voice] testOutboundSipMatch error (non-fatal): ${e.message}`)
    }
  }

  // ── POST-IDENTIFICATION WALLET COOLDOWN CHECK ──
  // For shared-connection calls (where early cooldown was skipped because fromClean is shared),
  // we now check using the USER-SPECIFIC chatId. This ensures only the specific low-balance user
  // is blocked, not all users on the SIP connection.
  const userCooldownKey = `chatId:${chatId}`
  if (!lookupResult.isTestCall && isWalletRejectCooldown(userCooldownKey)) {
    const cooldownEntry = walletRejectCooldown[userCooldownKey]
    const hitCount = cooldownEntry?.hitCount || 1
    const effectiveDuration = getEscalatedCooldownMs(hitCount)
    // Reduced logging after first few hits
    if (hitCount <= 3) {
      log(`[Voice] ⚠️ WALLET COOLDOWN (post-ID): chatId ${chatId} (${num.phoneNumber}) — rejected (hit #${hitCount}, cooldown=${effectiveDuration / 60000}min)`)
    } else if (hitCount % 10 === 0) {
      log(`[Voice] ⚠️ WALLET COOLDOWN (post-ID): chatId ${chatId} — still blocked (hit #${hitCount}, cooldown=${effectiveDuration / 60000}min)`)
    }
    // Suppress notification spam — only send first N
    if (_bot && shouldSendWalletCooldownNotification(userCooldownKey)) {
      markWalletCooldownNotified(userCooldownKey)
      const lang = await _getUserLang(chatId)
      const baseMsg = _trans('vs.outboundCallingLocked', lang)
      const fullMsg = baseMsg + 
        `Your wallet balance has dropped below $${LOW_BALANCE_TRIGGER}. To protect your account, outbound calls are temporarily locked.\n\n` +
        `💰 <b>Top up at least $${LOW_BALANCE_RESUME}</b> to resume calling.\n` +
        `Use 👛 <b>Wallet</b> to add funds.`
      if (baseMsg) _bot.sendMessage(chatId, fullMsg, { parse_mode: 'HTML' }).catch(() => {})
    }
    try {
      await _telnyxApi.hangupCall(callControlId)
    } catch (e) { /* silently reject */ }
    return
  }

  // Number suspended check
  if (num.status !== 'active') {
    log(`[Voice] Outbound SIP: Number ${num.phoneNumber} is ${num.status}, rejecting`)
    try {
      await _telnyxApi.hangupCall(callControlId)
    } catch (e) { log(`[Voice] Reject error: ${e.message}`) }
    const lang = await _getUserLang(chatId)
    const msg = _trans('vs.outboundCallBlocked', lang, formatPhone(num.phoneNumber), formatPhone(destination), num.status)
    if (msg) _bot?.sendMessage(chatId, msg, { parse_mode: 'HTML' }).catch(() => {})
    return
  }

  // CloudIVR web accounts must add their personal / business details before any outgoing call.
  if (!lookupResult.isTestCall && _db && Number.isFinite(Number(chatId))) {
    const acc = await _db.collection('webAccounts').findOne({ _id: Number(chatId) }, { projection: { legalProfile: 1 } }).catch(() => null)
    if (acc && !acc.legalProfile?.completedAt) {
      log(`[Voice] Outbound SIP: ${chatId} has no personal/business details yet — call to ${destination} blocked`)
      await _telnyxApi.hangupCall(callControlId).catch(() => {})
      return
    }
  }

  // Wallet balance check — outbound calls charge directly from wallet (plan minutes are for inbound only)
  const sipRate = getCallRate(destination) + surchargeOfNum(num)
  const minRequired = sipRate + CALL_CONNECTION_FEE  // Per-minute rate + connection fee
  // Free test calls (bot/web test logins, CloudIVR landing lines) are capped and never billed — no wallet needed.
  if (_walletOf && !lookupResult.isTestCall) {
    try {
      const walletCheck = await smartWalletCheck(_walletOf, chatId, minRequired)
      // ── Concurrency Guard: subtract funds already committed to in-flight
      // outbound calls so simultaneous dials can't collectively overspend. ──
      const reservedNow = _reservedTotal(chatId)
      const availableBal = walletCheck.usdBal - reservedNow
      const availableSufficient = availableBal >= minRequired
      if (reservedNow > 0) {
        log(`[Voice] Concurrency Guard: chatId ${chatId} balance $${walletCheck.usdBal.toFixed(2)} − reserved $${reservedNow.toFixed(2)} = available $${availableBal.toFixed(2)} (need $${minRequired.toFixed(2)})`)
      }

      // ── LOW BALANCE LOCK ──
      // When AVAILABLE USD balance (net of in-flight reservations) drops below
      // $1, lock outbound calling entirely. User must top up to $50+ to resume.
      if (availableBal < LOW_BALANCE_TRIGGER) {
        log(`[Voice] Outbound SIP: LOW BALANCE LOCK for ${num.phoneNumber} → ${destination} (Available: $${availableBal.toFixed(2)} < $${LOW_BALANCE_TRIGGER} trigger [balance $${walletCheck.usdBal.toFixed(2)}, reserved $${reservedNow.toFixed(2)}], need $${LOW_BALANCE_RESUME} to resume)`)
        // Use chatId-based key so only THIS user is cooldown-blocked, not all users on the shared SIP connection
        setWalletRejectCooldown(`chatId:${chatId}`, chatId)
        if (credentialExtracted) setWalletRejectCooldown(sipUsername, chatId) // Also cache by SIP username for early check
        // ── PRE-DIAL: Add to instant-block list so ALL future calls are rejected in <1ms ──
        // Only hard-block by SIP username when the ACTUAL balance is low (not merely
        // reserved), otherwise concurrent in-flight calls would wrongly lock the user
        // out even though their real balance recovers as each call settles.
        if (credentialExtracted && sipUsername && walletCheck.usdBal < LOW_BALANCE_TRIGGER) {
          addSipPreDialBlock(sipUsername, chatId, 'low_balance', num.phoneNumber)
          log(`[Voice] PRE-DIAL: Added ${sipUsername} to instant-block list (balance $${walletCheck.usdBal.toFixed(2)})`)
        }
        // Use rejectCall for non-auto-routed calls (prevents PSTN leg from being created = zero cost)
        if (isAutoRouted) {
          await _telnyxApi.hangupCall(callControlId)
        } else {
          await _telnyxApi.rejectCall(callControlId, 'CALL_REJECTED')
        }
        const lang = await _getUserLang(chatId)
        const baseMsg = _trans('vs.outboundCallingLocked', lang) || LOCK_FALLBACK_HEADER
        const reservedNote = reservedNow > 0
          ? `\n\n(You have other calls in progress reserving <b>$${reservedNow.toFixed(2)}</b>.)`
          : ''
        const fullMsg = baseMsg + 
          `Your available wallet balance (<b>$${availableBal.toFixed(2)}</b>) is below $${LOW_BALANCE_TRIGGER}. To protect your account, outbound calls are temporarily locked.${reservedNote}\n\n` +
          `💰 <b>Top up at least $${LOW_BALANCE_RESUME}</b> to resume calling.\n` +
          `Use 👛 <b>Wallet</b> to add funds.`
        _bot?.sendMessage(chatId, fullMsg, { parse_mode: 'HTML', reply_markup: { inline_keyboard: [[{ text: '💰 Top Up Now', callback_data: 'wallet_topup_quick' }]] } }).catch(() => {})
        return
      }

      if (!availableSufficient) {
        log(`[Voice] Outbound SIP: wallet too low for ${num.phoneNumber} → ${destination} (Available: $${availableBal.toFixed(2)} [balance $${walletCheck.usdBal.toFixed(2)}, reserved $${reservedNow.toFixed(2)}])`)
        setWalletRejectCooldown(`chatId:${chatId}`, chatId)
        if (credentialExtracted && walletCheck.usdBal < minRequired) setWalletRejectCooldown(sipUsername, chatId)
        if (isAutoRouted) {
          await _telnyxApi.hangupCall(callControlId)
        } else {
          await _telnyxApi.rejectCall(callControlId, 'CALL_REJECTED')
        }
        const lang = await _getUserLang(chatId)
        const region = isUSCanada(destination) ? 'US/CA' : 'Intl'
        const msg = _trans('vs.sipCallBlocked', lang, sipRate, CALL_CONNECTION_FEE, region, availableBal.toFixed(2), 0)
          || `🚫 <b>SIP Call Blocked</b> — wallet balance too low (need $${sipRate}/min + $${CALL_CONNECTION_FEE} connect fee ${region}).\nBalance: $${availableBal.toFixed(2)}\n💰 Top up via 👛 <b>Wallet</b> to resume calling.`
        _bot?.sendMessage(chatId, msg, { parse_mode: 'HTML' }).catch(() => {})
        return
      }
    } catch (e) { log(`[Voice] Wallet check error: ${e.message}`) }
  }

  // ── Concurrency Guard: RESERVE this call's estimated not-yet-billed cost ──
  // Keyed by callControlId; released at hangup (+ TTL safety-net). This is what
  // lets the check above see funds committed to sibling calls started moments ago.
  if (!lookupResult.isTestCall) _reserveOutbound(chatId, callControlId, sipRate * OUTBOUND_RESERVE_MINUTES)

  // ── SIMULTANEOUS-CALL LIMIT: extra calls wait in a queue (nothing is charged while queued) ──
  let legAnswered = false // a queued call's leg is already answered
  if (!lookupResult.webTest && !sipQueue.admit(_activeCallsRaw, chatId, callControlId)) {
    if (!(await queueUntilFree(chatId, callControlId, destination))) return
    legAnswered = true
  }

  // ── CONNECTION FEE: Charge $CALL_CONNECTION_FEE per call attempt ──
  if (CALL_CONNECTION_FEE > 0 && _walletOf && !lookupResult.isTestCall) {
    try {
      const feeResult = await smartWalletDeduct(_walletOf, chatId, CALL_CONNECTION_FEE, {
        type: 'connection_fee', callType: 'SIPOutbound',
        description: `Connection fee: ${num.phoneNumber} → ${destination}`,
        destination, phoneNumber: num.phoneNumber,
      })
      if (feeResult.success) {
        const feeRef = _nanoid?.() || `connfee_${Date.now()}`
        const feeStr = `$${CALL_CONNECTION_FEE.toFixed(2)}`
        if (_payments) set(_payments, feeRef, `ConnectionFee,SIPOutbound,$${CALL_CONNECTION_FEE.toFixed(2)},${chatId},${num.phoneNumber},${destination},${new Date()}`)
        log(`[Voice] Connection fee charged: ${feeStr} for ${num.phoneNumber} → ${destination}`)
      } else {
        log(`[Voice] Connection fee deduction failed (insufficient funds) — proceeding anyway`)
      }
    } catch (e) { log(`[Voice] Connection fee charge error: ${e.message}`) }
  }

  // ── TELNYX NUMBER, or any softphone call that reached our own call engine: route to PSTN via transfer ──
  // Engine calls (ae:) work for every provider; MultiTEL numbers leave on the MultiTEL trunk so their own caller ID shows.
  const viaEngine = String(callControlId).startsWith('ae:') && num.provider !== 'twilio'
  const trunkOpt = viaEngine && num.provider === 'multitel' && process.env.CALLER_ID_PASSTHROUGH_TRUNK ? { trunk: process.env.CALLER_ID_PASSTHROUGH_TRUNK } : {}
  // MultiTEL / Infobip numbers whose softphone call reached us over Telnyx (e.g. the free SIP test login) are
  // placed the same way — the test shows our test caller ID, otherwise the number's own.
  const viaTelnyx = num.provider === 'telnyx' || ['multitel', 'infobip', 'retell', '2chat', 'plivo'].includes(num.provider) || (!!lookupResult?.isTestCall && num.provider !== 'twilio')
  if (viaTelnyx || viaEngine) {
    const callerDisplay = num.phoneNumber || 'TEST-SIP'
    log(`[Voice] Outbound SIP (Telnyx): ${callerDisplay} → ${destination} — routing to PSTN`)

    // Check if this is a test credential call (enforce limits)
    // FIX: Pass chatId for fallback lookup when credential extraction fails on auto-routed calls
    let testCallInfo = { isTestCall: false }
    try {
      const { checkTestCredentialCall } = require('./phone-test-routes.js')
      testCallInfo = await checkTestCredentialCall(sipUsername, chatId, destination)
      if (testCallInfo.isTestCall) {
        log(`[Voice] TEST CALL detected — max ${testCallInfo.maxDuration}s, ${testCallInfo.callsRemaining} calls remaining`)
        if (testCallInfo.callsRemaining < 0) {
          log(`[Voice] TEST CALL LIMIT EXCEEDED for chatId ${chatId} — hanging up`)
          try { await _telnyxApi.hangupCall(callControlId) } catch (e) { /* already ended */ }
          return
        }
        // Strict rate limit for test calls — 2 calls per 2 minutes
        if (!checkTestCallRateLimit(chatId)) {
          log(`[Voice] ⚠️ TEST CALL RATE LIMIT: chatId ${chatId} — exceeded ${TEST_CALL_RATE_MAX} test calls/${TEST_CALL_RATE_WINDOW/1000}s, rejecting`)
          try { await _telnyxApi.hangupCall(callControlId) } catch (e) { /* already ended */ }
          return
        }
      }
    } catch (e) { /* phone-test-routes not loaded, ignore */ }

    activeCalls[callControlId] = {
      chatId,
      num,
      from: num.phoneNumber,
      to: destination,
      startedAt: new Date(),
      phase: 'outbound_telnyx',
      direction: 'outgoing',
      recordingEnabled: num.features?.recording === true,
      isTestCall: testCallInfo.isTestCall || !!lookupResult?.isTestCall,
      testCredId: testCallInfo.credId || null,
    }
    sipQueue.settled(callControlId)

    // Auto-hangup for test calls after max duration
    if (testCallInfo.isTestCall && testCallInfo.maxDuration) {
      const maxMs = testCallInfo.maxDuration * 1000
      setTimeout(async () => {
        if (activeCalls[callControlId]) {
          log(`[Voice] Test call time limit (${testCallInfo.maxDuration}s) reached — hanging up ${callControlId}`)
          await _telnyxApi.hangupCall(callControlId).catch(() => {})
        }
      }, maxMs)
    }

    // Mid-call wallet monitor — outbound calls billed from wallet only (plan minutes are for inbound)
    if (!activeCalls[callControlId].isTestCall) {
      const outboundSession = activeCalls[callControlId]
      outboundSession._limitTimer = setInterval(async () => {
        const sess = activeCalls[callControlId]
        if (!sess) { clearInterval(outboundSession._limitTimer); return }
        const rate = getCallRate(destination)
        // Check wallet balance each minute
        if (_walletOf) {
          try {
            const deductResult = await smartWalletDeduct(_walletOf, chatId, rate, {
              type: 'sip_per_minute', callType: 'SIPOutbound',
              description: `SIP call: ${num.phoneNumber} → ${destination} ($${rate}/min)`,
              destination, phoneNumber: num.phoneNumber,
            })
            if (!deductResult.success) {
              log(`[Voice] Mid-call wallet exhausted for outbound ${num.phoneNumber}: insufficient funds. Disconnecting.`)
              clearInterval(outboundSession._limitTimer)
              sess._limitDisconnect = true
              await _telnyxApi.hangupCall(callControlId).catch(() => {})
              const lang = await _getUserLang(chatId)
              const msg = _trans('vs.callDisconnectedWalletExhausted', lang)
              if (msg) _bot?.sendMessage(chatId, msg, { parse_mode: 'HTML' }).catch(() => {})
              return
            }
          } catch (e) { log(`[Voice] Mid-call wallet check error: ${e.message}`) }
        }
      }, 60000)
    }

    // ── MULTI-USER CALLER ID FIX ──
    // Always set per-call ANI via transferCall for ALL outbound SIP calls.
    // Auto-routed calls use the shared SIP connection ANI override,
    // which is a single global value — wrong for multi-user. transferCall's `from` param
    // overrides this per-call, ensuring each user's correct phone number displays as caller ID.

    // "Show as": the browser phone may ask to display a caller ID this account verified (X-Civr-Show-As).
    // Softphones can't add headers, so the number's saved default caller ID is used when no header is sent.
    // Business-plan users may use any number (resolve() handles plan check + guard blocklist).
    const _cid = require('./cloudivr-web/caller-ids')
    const showAsHdr = (payload.custom_headers || []).find(x => String(x?.name || '').toLowerCase() === 'x-civr-show-as')?.value || await _cid.defaultFor(chatId, num.phoneNumber).catch(() => null)
    let outFrom = num.phoneNumber
    let useMultitelTrunk = false
    if (lookupResult?.isTestCall) {
      // Free SIP test: the user's chosen caller ID only while custom caller IDs are on; else our rotating system numbers.
      if (lookupResult.testShowAs && _cid.enabled()) { outFrom = String(lookupResult.testShowAs); useMultitelTrunk = !!process.env.CALLER_ID_PASSTHROUGH_TRUNK }
      else outFrom = (await require('./ivr-outbound').getTrialCaller({ purpose: 'sip_test_call', chatId, to: destination }).catch(() => null))?.callerId || outFrom
    } else if (showAsHdr && _cid.enabled()) {
      // Try resolve (which allows Business-plan passthrough + guard check)
      const resolved = await _cid.resolve(chatId, showAsHdr).catch(() => null)
      if (resolved) {
        outFrom = resolved
        // Check if this number is NOT owned by the account — if so, route through MultiTEL
        const phoneDoc = _phoneNumbersOf ? await _phoneNumbersOf.findOne({ _id: chatId }).catch(() => null) : null
        const ownedNumbers = phoneDoc?.val?.numbers || []
        const isOwned = ownedNumbers.some(n => String(n.phoneNumber || '').replace(/\D/g, '') === String(outFrom).replace(/\D/g, ''))
        if (!isOwned) useMultitelTrunk = true
      }
    }
    if (outFrom !== num.phoneNumber) _cid.logUse(chatId, outFrom, lookupResult?.isTestCall ? 'sip_test_call' : 'sip', destination)
    if ((payload.custom_headers || []).some(x => String(x?.name || '').toLowerCase() === 'x-civr-show-as')) _cid.rememberLast(chatId, num.phoneNumber, outFrom !== num.phoneNumber ? outFrom : null)
    if (outFrom !== num.phoneNumber && !(await _cidPresentable(outFrom))) { log(`[Voice] Outbound SIP: ${outFrom} can't be shown (no passthrough carrier) — showing ${num.phoneNumber}`); outFrom = num.phoneNumber; useMultitelTrunk = false }
    if (outFrom !== num.phoneNumber) log(`[Voice] Outbound SIP: showing${useMultitelTrunk ? ' (via MultiTEL)' : ''} caller ID ${outFrom} for ${num.phoneNumber}`)
    const trunkOpt = useMultitelTrunk ? { trunk: process.env.CALLER_ID_PASSTHROUGH_TRUNK || 'multitel-out' } : {}
    const transferApi = useMultitelTrunk ? require('./callengine') : _telnyxApi
    try {
      const callState = activeCalls[callControlId]
      if (callState && callState.phase === 'outbound_telnyx') {
        callState._pendingTransfer = { destination, callerNumber: outFrom, ownNumber: num.phoneNumber, connectionId: payload.connection_id }
      }
      // Tag the NEW PSTN leg so its own call.initiated is skipped (no reverse lookup / re-route).
      _markSelfPstnLeg(payload.connection_id, destination, outFrom)
      await transferApi.transferCall(callControlId, destination, outFrom, { targetLegClientState: PSTN_LEG_STATE, fallbackFrom: num.phoneNumber, timeoutSecs: SIP_OUT_RING_SECS, ...trunkOpt })
      log(`[Voice] Outbound SIP${useMultitelTrunk ? ' (MultiTEL)' : ' (Telnyx)'}: Transfer initiated ${callerDisplay} → ${destination} (autoRouted=${isAutoRouted})`)
    } catch (e) {
      const errMsg = e.message || ''
      // Handle race condition: call not answered yet — schedule retry
      if (errMsg.includes('not been answered') || errMsg.includes('not answered')) {
        log(`[Voice] Outbound SIP: Transfer too early, scheduling retry for ${callControlId} → ${destination}`)
        const retryTransfer = async (retryCount = 0) => {
          if (retryCount >= 5) {
            log(`[Voice] Outbound SIP: Transfer retry exhausted for ${callControlId}`)
            return
          }
          await new Promise(r => setTimeout(r, 1500))
          try {
            _markSelfPstnLeg(payload.connection_id, destination, outFrom)
            await transferApi.transferCall(callControlId, destination, outFrom, { targetLegClientState: PSTN_LEG_STATE, fallbackFrom: num.phoneNumber, timeoutSecs: SIP_OUT_RING_SECS, ...trunkOpt })
            log(`[Voice] Outbound SIP: Transfer retry ${retryCount + 1} succeeded ${callerDisplay} → ${destination}`)
          } catch (retryErr) {
            if ((retryErr.message || '').includes('not been answered') || (retryErr.message || '').includes('not answered')) {
              return retryTransfer(retryCount + 1)
            }
            log(`[Voice] Outbound SIP: Transfer retry ${retryCount + 1} failed — ${retryErr.message}`)
          }
        }
        retryTransfer(0).catch(() => {})
      } else if (outFrom !== num.phoneNumber) {
        // Carrier refused the custom caller ID — place the call from the user's own number instead of dropping it.
        log(`[Voice] Outbound SIP: custom caller ID ${outFrom} refused (${errMsg}) — retrying from ${num.phoneNumber}`)
        _notifyCidRejected(chatId, outFrom, num.phoneNumber, { via: 'sip', to: destination, how: useMultitelTrunk ? 'multitel' : 'telnyx' })
        try {
          _markSelfPstnLeg(payload.connection_id, destination, num.phoneNumber)
          // Retry via same path (call engine for MultiTEL, Telnyx otherwise) — Telnyx account is blocked so don't fall back to it
          await transferApi.transferCall(callControlId, destination, num.phoneNumber, { targetLegClientState: PSTN_LEG_STATE, timeoutSecs: SIP_OUT_RING_SECS, ...trunkOpt })
        } catch (e2) { log(`[Voice] Outbound SIP: own-number retry failed — ${e2.message}`) }
      } else {
        log(`[Voice] Outbound SIP: Transfer failed — ${errMsg}`)
        if (isAutoRouted) {
          log(`[Voice] Outbound SIP: Auto-routed call may proceed with connection ANI — still tracking`)
        } else {
          const sess = activeCalls[callControlId]
          if (sess?._limitTimer) clearInterval(sess._limitTimer)
          delete activeCalls[callControlId]
          _releaseOutbound(chatId, callControlId) // Concurrency Guard: free reservation on transfer failure
          const lang = await _getUserLang(chatId)
          const msg = _trans('vs.outboundCallFailedRouting', lang, formatPhone(num.phoneNumber), formatPhone(destination))
          if (msg) _bot?.sendMessage(chatId, msg, { parse_mode: 'HTML' }).catch(() => {})
        }
      }
    }

    // Notify user about the outbound call
    if (testCallInfo.isTestCall) {
      const lang = await _getUserLang(chatId)
      const msg = _trans('vs.freeSipTestCall', lang, formatPhone(num.phoneNumber), formatPhone(destination), testCallInfo.callsRemaining ?? 0, testCallInfo.maxDuration)
      if (msg) _bot?.sendMessage(chatId, msg, { parse_mode: 'HTML' }).catch(() => {})
    } else {
      let walletLine = ''
      if (_walletOf) {
        try {
          const { usdBal } = await getBalance(_walletOf, chatId)
          const estMinutes = Math.floor(usdBal / sipRate)
          const connFeeNote = CALL_CONNECTION_FEE > 0 ? ` + $${CALL_CONNECTION_FEE} connect fee` : ''
          walletLine = `💳 Wallet: <b>$${usdBal.toFixed(2)}</b> (~${estMinutes} min at $${sipRate}/min${connFeeNote} ${isUSCanada(destination) ? 'US/CA' : 'Intl'})`
        } catch (e) { /* ignore */ }
      }
      const lang = await _getUserLang(chatId)
      const msg = _trans('vs.sipOutboundCall', lang, formatPhone(num.phoneNumber), formatPhone(destination), walletLine)
      if (msg) _bot?.sendMessage(chatId, msg, { parse_mode: 'HTML' }).catch(() => {})
    }
    return
  }

  // ── TWILIO NUMBER: Bridge through Twilio SIP → Twilio PSTN ──
  if (num.provider === 'twilio') {
    if (!_twilioSipDomain) {
      log(`[Voice] Outbound SIP (Twilio): No Twilio SIP domain available, rejecting`)
      await _telnyxApi.hangupCall(callControlId)
      const lang = await _getUserLang(chatId)
      const msg = _trans('vs.outboundCallFailedTempUnavailable', lang, formatPhone(num.phoneNumber), formatPhone(destination))
      if (msg) _bot?.sendMessage(chatId, msg, { parse_mode: 'HTML' }).catch(() => {})
      return
    }

    // ── CRITICAL: Answer the call IMMEDIATELY to STOP Telnyx auto-routing ──
    // This MUST happen BEFORE any DB queries or API calls. Even a 50-100ms delay allows
    // Telnyx to auto-route the call via the SIP Connection's outbound voice profile.
    // The auto-routed call uses the wrong caller ID (connection-level ANI override, not
    // the user's Twilio number), causing the callee to reject → call dies → our transfer fails.
    // Answering immediately claims the call on Telnyx's side, preventing the auto-route race.
    try {
      if (!legAnswered) await _telnyxApi.answerCall(callControlId)
      log(`[Voice] Outbound SIP (Twilio): Answered call IMMEDIATELY to prevent auto-routing race`)
    } catch (ansErr) {
      await _abandonBridge({ chatId, num, destination, callControlId, reason: `answer failed: ${ansErr.message}` })
      return
    }

    // ── PRE-FLIGHT: Ensure sub-account credentials are available before bridge attempt ──
    // If credentials are missing from num, recover them proactively so both the bridge
    // and the direct-call fallback have what they need.
    // This happens AFTER answering to avoid any delay that could trigger auto-routing.
    if (!num.twilioSubAccountToken || !num.subAccountAuthToken) {
      try {
        const userData = await _phoneNumbersOf.findOne({ _id: chatId })
        const subSid = num.twilioSubAccountSid || userData?.val?.twilioSubAccountSid
        let subToken = userData?.val?.twilioSubAccountToken
        if (subSid && !subToken && _twilioService) {
          const subAcct = await _twilioService.getSubAccount(subSid)
          if (subAcct?.authToken && !subAcct.error) {
            subToken = subAcct.authToken
            await _phoneNumbersOf.updateOne({ _id: chatId }, { $set: { 'val.twilioSubAccountSid': subSid, 'val.twilioSubAccountToken': subToken } })
            log(`[Voice] Pre-flight: Recovered & persisted sub-account token for chatId=${chatId}`)
          }
        }
        if (subSid) num.subAccountSid = subSid
        if (subToken) num.subAccountAuthToken = subToken
      } catch (e) { log(`[Voice] Pre-flight credential check error: ${e.message}`) }
    }

    log(`[Voice] Outbound SIP (Twilio): Bridging ${num.phoneNumber} → ${destination} via ${_twilioSipDomain}`)

    // Generate unique bridge ID
    const bridgeId = `bridge_${_nanoid ? _nanoid() : Date.now()}`

    // Store bridge context for the Twilio SIP voice handler to pick up
    pendingBridges[bridgeId] = {
      twilioNumber: num.phoneNumber,
      destination,
      chatId,
      num,
      callControlId,
      selfUrl: _selfUrl,
      createdAt: Date.now(),
    }

    // Auto-expire bridge after 60s to prevent memory leaks
    setTimeout(() => { delete pendingBridges[bridgeId] }, 60000)

    // Store session for tracking
    activeCalls[callControlId] = {
      chatId,
      num,
      from: num.phoneNumber,
      to: destination,
      startedAt: new Date(),
      phase: 'outbound_twilio_bridge',
      direction: 'outgoing',
      bridgeId,
      alive: true,  // Track if call is still active for race condition detection
    }
    sipQueue.settled(callControlId)

    // ── Mid-call wallet monitor for Twilio bridge calls ──
    // Outbound calls charge directly from wallet (plan minutes are for inbound only).
    // Without this, a Twilio bridge call could run indefinitely with exhausted wallet.
    const bridgeSession = activeCalls[callControlId]
    bridgeSession._limitTimer = setInterval(async () => {
      const sess = activeCalls[callControlId]
      if (!sess) { clearInterval(bridgeSession._limitTimer); return }
      const rate = getCallRate(destination)
      if (_walletOf) {
        try {
          const deductResult = await smartWalletDeduct(_walletOf, chatId, rate, {
            type: 'twilio_bridge_per_minute', callType: 'TwilioBridge',
            description: `Twilio bridge: ${num.phoneNumber} → ${destination} ($${rate}/min)`,
            destination, phoneNumber: num.phoneNumber,
          })
          if (!deductResult.success) {
            log(`[Voice] Mid-call wallet exhausted for Twilio bridge ${num.phoneNumber} → ${destination}. Disconnecting.`)
            clearInterval(bridgeSession._limitTimer)
            sess._limitDisconnect = true
            // Hang up the Telnyx SIP leg — Twilio PSTN leg will end automatically
            await _telnyxApi.hangupCall(callControlId).catch(() => {})
            const lang = await _getUserLang(chatId)
            const msg = _trans('vs.callDisconnectedWalletExhausted', lang)
            if (msg) _bot?.sendMessage(chatId, msg, { parse_mode: 'HTML' }).catch(() => {})
            return
          }
        } catch (e) { log(`[Voice] Mid-call wallet check error (Twilio bridge): ${e.message}`) }
      }
    }, 60000)

    // ── Strategy: Use a valid Telnyx number as 'from' for the SIP transfer ──
    // The user's Twilio number can't be used as 'from' on Telnyx (D51 error).
    // The connection ANI override may also be set to a non-Telnyx number.
    // Solution: Use TELNYX_DEFAULT_ANI (a verified Telnyx number) as 'from'.
    // The Twilio SIP handler (/twilio/sip-voice) will use the correct Twilio
    // number as caller ID for the final PSTN leg.
    let telnyxDefaultAni = process.env.TELNYX_DEFAULT_ANI || ''

    // ── DEFENSIVE: If TELNYX_DEFAULT_ANI is missing or invalid, find a valid Telnyx number ──
    // Query the account's phone numbers on the SIP connection and use the first one.
    if (!telnyxDefaultAni) {
      try {
        const sipNumbers = await _telnyxApi.listNumbers()
        const sipConnId = process.env.TELNYX_SIP_CONNECTION_ID || ''
        const validNum = (sipNumbers || []).find(n =>
          n.status === 'active' && String(n.connection_id) === String(sipConnId)
        )
        if (validNum) {
          telnyxDefaultAni = validNum.phone_number
          log(`[Voice] No TELNYX_DEFAULT_ANI configured — using ${telnyxDefaultAni} from SIP connection`)
        }
      } catch (e) { log(`[Voice] Dynamic ANI lookup failed: ${e.message}`) }
    }

    const sipUri = `sip:${bridgeId}@${_twilioSipDomain}`

    // ── FIX: Restore ANI to user's actual number after transfer attempt ──
    // Setting ANI to TELNYX_DEFAULT_ANI causes a problem: if the user retries their SIP call
    // (e.g., after a failed transfer), the auto-routed call arrives with from=TELNYX_DEFAULT_ANI
    // and findNumberBySipUser can't match it to any owner → "No owner found", call rejected.
    // We still use TELNYX_DEFAULT_ANI for the transfer 'from' param, but we restore the
    // connection-level ANI back to the user's number afterward so retries are identifiable.
    const sipConnectionId = process.env.TELNYX_SIP_CONNECTION_ID || ''

    // ── CRITICAL FIX: Add small delay to allow call to stabilize before transfer ──
    // Some calls receive immediate 603 (user_busy) rejection. If we try to transfer before
    // the hangup webhook arrives, we get "call is no longer active" error + double billing.
    // Wait 200ms for potential immediate rejections to be caught.
    await new Promise(resolve => setTimeout(resolve, 200))

    // ── CHECK: Is the call still alive? The hangup handler already billed/notified/cleaned up. ──
    const callSession = activeCalls[callControlId]
    if (!callSession || callSession.alive === false) {
      await _abandonBridge({ chatId, num, destination, bridgeId, callControlId, reason: 'SIP caller hung up before transfer', notify: false })
      return
    }

    try {
      log(`[Voice] Transferring SIP call to Twilio: ${sipUri} (from=${telnyxDefaultAni || 'none'})`)
      const transferResult = await _telnyxApi.transferCall(callControlId, sipUri, telnyxDefaultAni || undefined)

      if (!transferResult) {
        await _abandonBridge({ chatId, num, destination, bridgeId, callControlId, reason: 'Telnyx transfer returned null' })
        return
      }
    } catch (e) {
      await _abandonBridge({ chatId, num, destination, bridgeId, callControlId, reason: `Telnyx→Twilio transfer failed: ${e.message}` })
      return
    }

    // NOTE: Do NOT restore connection-level ANI to user's number.
    // The ANI was set to a verified LOCAL number at startup for STIR/SHAKEN attestation.
    // Overwriting with toll-free/Twilio numbers causes auto-routed call rejections.

    // Notify user
    if (_walletOf) {
      try {
        const { usdBal } = await getBalance(_walletOf, chatId)
        const estMinutes = Math.floor(usdBal / sipRate)
        const connFeeNote = CALL_CONNECTION_FEE > 0 ? ` + $${CALL_CONNECTION_FEE} connect fee` : ''
        const lang = await _getUserLang(chatId)
        const msg = _trans('vs.sipOutboundCallWithRate', lang, formatPhone(num.phoneNumber), formatPhone(destination), sipRate, connFeeNote, estMinutes)
        if (msg) _bot?.sendMessage(chatId, msg, { parse_mode: 'HTML' }).catch(() => {})
      } catch (e) { /* ignore */ }
    }
    return
  }

  // Unknown provider — reject gracefully without trying to answer outbound calls
  log(`[Voice] Outbound SIP: Unknown provider '${num.provider}' for ${num.phoneNumber}`)
  try {
    // Only attempt answer+speak on incoming calls; outbound calls can't be answered
    if (payload.direction === 'incoming') {
      await _telnyxApi.answerCall(callControlId)
      await _telnyxApi.speakOnCall(callControlId, 'Outbound calling is not available for this number.')
      setTimeout(() => _telnyxApi.hangupCall(callControlId), 3000)
    } else {
      log(`[Voice] Outbound SIP: no route for this number — hanging up`)
      await _telnyxApi.hangupCall(callControlId).catch(() => {})
    }
    _releaseOutbound(chatId, callControlId)
  } catch (e) {
    log(`[Voice] Reject error: ${e.message}`)
  }
}

// Find a phone number record by SIP username (across all providers)
// connectionPhoneNumber: the SIP connection's default number (e.g. +18889020132)
// When from=connectionPhoneNumber, we must NOT match by phone number (it would match wrong user)
async function findNumberBySipUser(sipUsername, fromPhone, connectionPhoneNumber) {
  try {
    // US mobile number browser login → outbound through Telnyx from that number, billed from the wallet like any SIP call.
    const ml = _db && sipUsername ? await _db.collection('esimLines').findOne({ 'sip.username': sipUsername, kind: 'mobile', status: 'active' }) : null
    if (ml) return { chatId: ml.chatId, num: { phoneNumber: ml.phoneNumber, provider: 'telnyx', status: 'active', plan: 'business', mobileLine: ml._id, features: {} } }
    const allUsers = await _phoneNumbersOf.find({}).toArray()
    // A login set to call from another of the owner's active numbers uses (and bills) that number.
    const via = (user, num, cid, extra) => { const alt = cid && (user.val?.numbers || []).find(x => x.phoneNumber === cid && x.status === 'active'); if (alt) log(`[Voice] SIP ${sipUsername} calls from ${alt.phoneNumber} (login on ${num.phoneNumber})`); return { chatId: user._id, num: alt || num, ...(extra || {}) } }
    for (const user of allUsers) {
      const numbers = user.val?.numbers || []
      for (const num of numbers) {
        if (num.status !== 'active' && num.status !== 'suspended') continue
        // Match by SIP username (Telnyx gencred or legacy)
        if (num.telnyxSipUsername && num.telnyxSipUsername === sipUsername) {
          return via(user, num, num.sipCallerId)
        }
        if (num.sipUsername && num.sipUsername === sipUsername) {
          return via(user, num, num.sipCallerId)
        }
        const extra = (num.extraSip || []).find(x => x.username === sipUsername)
        if (extra && require('./plan-lifecycle').sipLoginOk(num, extra)) return via(user, num, extra.callerId, { sipLogin: extra.label || extra.username })
        // Match by phone number (in case 'from' is the phone number)
        // CRITICAL: Skip phone number matching if 'from' is the SIP connection's own number
        // because that number belongs to a different user — not the actual SIP caller
        if (fromPhone && (!connectionPhoneNumber || fromPhone !== connectionPhoneNumber)) {
          const normalizedFrom = fromPhone.replace(/^\+/, '')
          const normalizedNum = num.phoneNumber?.replace(/[^+\d]/g, '').replace(/^\+/, '')
          if (normalizedFrom === normalizedNum) {
            return { chatId: user._id, num }
          }
        }
      }
    }

    // Fallback: check testCredentials — test SIP users won't be in phoneNumbersOf
    // All test calls route through @hostbay_support's phone number plan
    const TEST_ACCOUNT_CHAT_ID = 5168006768
    const db = _phoneNumbersOf?.s?.db
    if (db) {
      const testCred = await db.collection('testCredentials').findOne({
        sipUsername, expired: { $ne: true }
      })
      if (testCred) {
        log(`[Voice] Found test credential for SIP user ${sipUsername}, chatId=${testCred.chatId} — routing via test account ${TEST_ACCOUNT_CHAT_ID}`)
        // Always use @hostbay_support's phone number for test calls
        const testAccountDoc = await _phoneNumbersOf.findOne({ _id: TEST_ACCOUNT_CHAT_ID })
        const testNumbers = testAccountDoc?.val?.numbers || []
        const testNum = testNumbers.find(n => n.status === 'active')
        if (testNum) {
          return { chatId: testCred.chatId, num: testNum, isTestCall: true, webTest: !!testCred.webTest, testShowAs: testCred.showAs || null }
        }
        // FALLBACK: Test account has no active number — create a virtual test number
        // using TELNYX_DEFAULT_ANI so test calls can still be routed via the SIP connection
        const fallbackAni = process.env.TELNYX_DEFAULT_ANI
        if (fallbackAni) {
          log(`[Voice] Test account ${TEST_ACCOUNT_CHAT_ID} has no active number — using TELNYX_DEFAULT_ANI ${fallbackAni} as fallback for test call`)
          const virtualTestNum = {
            phoneNumber: fallbackAni,
            provider: 'telnyx',
            status: 'active',
            plan: 'test',
            _isVirtualTestNumber: true
          }
          return { chatId: testCred.chatId, num: virtualTestNum, isTestCall: true, webTest: !!testCred.webTest, testShowAs: testCred.showAs || null }
        }
        log(`[Voice] Test account ${TEST_ACCOUNT_CHAT_ID} has no active number and no TELNYX_DEFAULT_ANI fallback — cannot route test call`)
      }

      // ── EXPIRED TEST CREDENTIAL DETECTION ──
      // If the SIP user has an expired test credential, return a special marker
      // so handleOutboundSipCall() can silently reject instead of logging "No owner found"
      // and triggering Telnyx auto-route retry storms.
      const expiredCred = await db.collection('testCredentials').findOne({ sipUsername, expired: true })
      if (expiredCred) {
        return { chatId: null, num: null, expiredTest: true, expiredSipUser: sipUsername, expiredChatId: expiredCred.chatId }
      }
    }

    return {}
  } catch (e) {
    log(`[Voice] findNumberBySipUser error: ${e.message}`)
    return {}
  }
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// CALL ANSWERED — Route based on features
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

// ── Voicemail greeting ──
// Own audio when set (greetingType 'custom'), else the standard greeting — spoken in the chosen language for numbers
// that picked one (CloudIVR web), or the original English wording. `say` = { text, language } overrides the speech.
async function playVoicemailGreeting(callControlId, num, vm = {}, say = null) {
  const audioUrl = vm.greetingType === 'custom' ? (vm.customAudioGreetingUrl || vm.customGreetingUrl || null) : null
  const legacy = `The person at ${formatPhone(num.phoneNumber)} is unavailable. Please leave a message after the tone.`
  if (audioUrl && !say) {
    try {
      // Through the call router: engine (ae:) calls play on our own engine, Telnyx calls on Telnyx.
      if (!(await _telnyxApi.playbackStart(callControlId, audioUrl))) throw new Error('playback not started')
      return
    } catch (e) {
      log(`[Voice] Custom audio playback failed, falling back to TTS: ${e.message}`)
      if (!vm.language) return _telnyxApi.speakOnCall(callControlId, vm.customGreetingText || legacy)
    }
  }
  if (say) return _telnyxApi.speakOnCall(callControlId, say.text, 'female', say.language)
  if (vm.greetingType === 'custom' && vm.customGreetingText) return _telnyxApi.speakOnCall(callControlId, vm.customGreetingText)
  if (vm.language) {
    const g = vmGreeting.standardGreeting(vm.language, num.phoneNumber)
    return _telnyxApi.speakOnCall(callControlId, g.text, 'female', g.language)
  }
  return _telnyxApi.speakOnCall(callControlId, legacy)
}

// ── On/off hours ──
// Outside a number's hours nothing rings: the backup numbers are tried one after another (offAction 'forward', ~20 s
// each), else the caller gets voicemail (plans with voicemail, unless the owner chose "message") or the closed message.
// Only numbers with hours switched on get here.
const OFF_HOURS_RING_SECS = 20
async function routeOffHours(callControlId, session) {
  const { num, chatId, to, from } = session
  const hrs = num.features?.hours || {}
  const fwd = !session.aiClosed && hrs.offAction === 'forward' ? [...new Set(hrs.offForward || [])].filter(n => n && n !== to && n !== from && !dialGuard.classifyDial(n).blocked).slice(0, 5) : []
  if (fwd.length && _walletOf) {
    const { usdBal } = await getBalance(_walletOf, chatId).catch(() => ({ usdBal: CALL_FORWARDING_RATE_MIN }))
    if (usdBal < CALL_FORWARDING_RATE_MIN + surchargeOfNum(num)) { log(`[Voice] Off-hours forward wallet check: $${usdBal} < $${CALL_FORWARDING_RATE_MIN} — not forwarding`); fwd.length = 0 }
  }
  if (!fwd.length) return offHoursEnd(callControlId, session)
  log(`[Voice] ${to} is OFF (outside hours, tz=${hrs.timezone}) — forwarding ${from} to ${fwd.join(' → ')}`)
  logEvent(to, from, 'off_hours', 0)
  _bot?.sendMessage(chatId, `📴 <b>Call outside your hours</b>\n\n📞 To: ${formatPhone(to)}\n👤 From: ${formatPhone(from)}\nForwarding to your backup numbers.`, { parse_mode: 'HTML' }).catch(() => {})
  session.phase = 'forwarding'
  session.forwardingRate = CALL_FORWARDING_RATE_MIN
  session.offHoursFallback = true // nobody answers → offHoursEnd (see handleBridgeTransferHangup)
  session.bridgeRingSecs = OFF_HOURS_RING_SECS
  await playHoldMusicAndTransfer(callControlId, fwd[0], to, { holdMusic: true, backups: fwd.slice(1), inbound: true, presentFrom: activeCalls[callControlId]?.from })
}

// Voicemail or the closed message (also after none of the off-hours backup numbers answered).
async function offHoursEnd(callControlId, session) {
  const { num, chatId, to, from } = session
  const hrs = session.aiClosed ? { offAction: 'voicemail', timezone: 'receptionist hours' } : num.features?.hours || {}
  const vm = num.features?.voicemail || {}
  const lang = vm.language || 'en'
  const toVoicemail = hrs.offAction !== 'message' && canAccessFeature(num.plan, 'voicemail')
  const tried = session.offHoursTried
  log(`[Voice] ${to} is OFF (outside hours, tz=${hrs.timezone}) — ${toVoicemail ? 'voicemail' : 'closed message'} for ${from}${tried ? ' (no backup number answered)' : ''}`)
  if (!tried) logEvent(to, from, 'off_hours', 0)
  const what = toVoicemail ? 'They were offered voicemail.' : 'They heard your closed message.'
  _bot?.sendMessage(chatId, `📴 <b>Call outside your hours</b>\n\n📞 To: ${formatPhone(to)}\n👤 From: ${formatPhone(from)}\n${tried ? 'None of your backup numbers answered. ' : ''}${what}`, { parse_mode: 'HTML' }).catch(() => {})
  if (toVoicemail) {
    session.phase = 'voicemail_greeting'
    const custom = String(hrs.offMessage || '').trim()
    const ownAudio = vm.greetingType === 'custom' && (vm.customAudioGreetingUrl || vm.customGreetingUrl)
    await playVoicemailGreeting(callControlId, num, vm, (custom || !ownAudio) ? vmGreeting.closedMessage(lang, custom, true) : null)
    return
  }
  session.phase = 'off_hours'
  const say = vmGreeting.closedMessage(lang, hrs.offMessage, false)
  await _telnyxApi.speakOnCall(callControlId, say.text, 'female', say.language)
  // Hang up when the message ends (handleSpeakEnded); this is the safety net.
  setTimeout(() => { if (activeCalls[callControlId] && !isCallEnded(callControlId)) _telnyxApi.hangupCall(callControlId).catch(() => {}) }, 25000)
}

// Lazily builds the web voicemail deliverer (keeps voice-service free of web deps at load time).
function _webVoicemail() {
  if (_webVoicemailDeliver) return _webVoicemailDeliver
  const { createVoicemailDelivery } = require('./cloudivr-web/voicemail-delivery.js')
  const audioLib = require('./audio-library-service.js')
  const { transcribe } = require('./voicemail-transcribe.js')
  const { sendMail } = require('./cloudivr-web/auth.js')
  _webVoicemailDeliver = createVoicemailDelivery({ saveBuffer: audioLib.saveBuffer, transcribe, sendMail, phoneLogs: _phoneLogs, bot: _bot, formatPhone, log })
  return _webVoicemailDeliver
}

// Bird reads a caller-ID verification code aloud when it calls a number. If that number was armed for Bird verification,
// the recording of that inbound call is transcribed and the spoken code submitted to Bird automatically.
let _birdVerify = null
function birdVerify() {
  if (_birdVerify) return _birdVerify
  const { createBirdVerify } = require('./bird-callerid-verify.js')
  const { transcribe } = require('./voicemail-transcribe.js')
  _birdVerify = createBirdVerify({ bird: require('./bird'), transcribe, db: _db, log , onVerified: async (n) => { const d = await _db.collection('phoneNumbersOf').findOne({ 'val.numbers.phoneNumber': n }); const num = d?.val?.numbers?.find(x => x.phoneNumber === n); _notifyAdmin?.(`🔗 <b>Linked to Bird</b>: ${n}${num ? ` (${num.provider}, ${d._id})` : ''} can now be used as caller ID on outbound calls.`) }})
  return _birdVerify
}
// This brand's active numbers that sit on the Telnyx SIP trunk.
async function telnyxSipNumbers() {
  const txs = require('./telnyx-sip')
  if (!_db || !txs.enabled()) return []
  const on = await txs.refreshOwned()
  const out = new Set()
  for (const d of await _db.collection('phoneNumbersOf').find({}, { projection: { 'val.numbers.phoneNumber': 1, 'val.numbers.status': 1 } }).toArray())
    for (const n of d.val?.numbers || []) if (on.has(n.phoneNumber) && !/released|expired|cancel/i.test(String(n.status || ''))) out.add(n.phoneNumber)
  return [...out]
}
// This brand's active numbers on Zadarma (SIP URI forwarded to our server).
async function zadarmaNumbers() {
  const zd = require('./zadarma/provider')
  if (!_db || !require('./zadarma').enabled()) return []
  await zd.refreshOwned()
  const zdSet = new Set(zd.ownedNumbers())
  const out = new Set()
  for (const d of await _db.collection('phoneNumbersOf').find({}, { projection: { 'val.numbers.phoneNumber': 1, 'val.numbers.status': 1 } }).toArray())
    for (const n of d.val?.numbers || []) if (zdSet.has(n.phoneNumber) && !/released|expired|cancel/i.test(String(n.status || ''))) out.add(n.phoneNumber)
  return [...out]
}
// This brand's active MultiTEL numbers (SIP URI to our server).
async function multitelNumbers() {
  const mt = require('./multitel')
  if (!_db || !mt.enabled()) return []
  const owned = new Set(await mt.refreshOwned())
  const out = new Set()
  for (const d of await _db.collection('phoneNumbersOf').find({}, { projection: { 'val.numbers.phoneNumber': 1, 'val.numbers.status': 1 } }).toArray())
    for (const n of d.val?.numbers || []) if (owned.has(n.phoneNumber) && !/released|expired|cancel/i.test(String(n.status || ''))) out.add(n.phoneNumber)
  return [...out]
}
// This brand's Plivo numbers: Plivo sends their calls to our SIP server, so the DID must map to this brand's app.
async function plivoNumbers() {
  if (!_db || !require('./plivo').enabled()) return []
  const docs = await _db.collection('phoneNumbersOf').find({ 'val.numbers.provider': 'plivo' }, { projection: { 'val.numbers.phoneNumber': 1, 'val.numbers.provider': 1, 'val.numbers.status': 1 } }).toArray()
  return docs.flatMap(d => (d.val?.numbers || []).filter(n => n.provider === 'plivo' && !/released|expired|cancel/i.test(String(n.status || ''))).map(n => n.phoneNumber))
}
async function telnyxDidSync() {
  const nums = await telnyxSipNumbers()
  const zdNums = await zadarmaNumbers()
  const all = [...nums, ...zdNums, ...await multitelNumbers(), ...await plivoNumbers()]
  if (all.length) await require('./callengine').setDidApps(all)
}
const { LINK_RETRY_MS: BIRD_LINK_RETRY_MS, LINK_ROUNDS: BIRD_LINK_ROUNDS } = require('./bird-callerid-verify')
async function birdAutoLinkTick() {
  if (!_db || !require('./bird').enabled()) return
  // Only Infobip and MultiTEL numbers are linked to Bird (Telnyx / SignalWire / Zadarma caller IDs were removed on request).
  const ib = require('./infobip'), mt = require('./multitel')
  // Bird-only outbound: system caller IDs + every MultiTEL/Infobip number on a customer account are linked on Bird.
  const ibNums = [...(ib.enabled() ? await ib.refreshOwned() : []), ...(mt.enabled() ? await mt.refreshOwned() : [])]
  const sw = new Set(ibNums)
  const numbers = new Set()
  for (const n of require('./ivr-outbound').SYSTEM_CALLERS()) if (sw.has(n)) numbers.add(n)
  // Infobip fax numbers send via Bird, so they need linking too.
  for (const f of await _db.collection('faxNumbers').find({ provider: 'infobip_fax', status: 'active' }, { projection: { _id: 1 } }).toArray()) numbers.add(f._id)
  // Retell numbers are customer numbers too (bought on Retell, so not in the Infobip/MultiTEL lists) — only ones really on the Retell account.
  const rt = require('./retell')
  const rtOwned = rt.enabled() ? new Set((await rt.listOwned().catch(() => null) || []).map(n => n.phone_number)) : new Set()
  for (const d of await _db.collection('phoneNumbersOf').find({}, { projection: { 'val.numbers.phoneNumber': 1, 'val.numbers.status': 1, 'val.numbers.capabilities': 1, 'val.numbers.provider': 1 } }).toArray())
    for (const n of d.val?.numbers || []) if ((sw.has(n.phoneNumber) || (n.provider === 'retell' && n.status !== 'provisioning' && (!rtOwned.size || rtOwned.has(n.phoneNumber))) || (['2chat', 'plivo'].includes(n.provider) && n.status === 'active')) && n.capabilities?.voice !== false && !/released|expired|cancel|provisioning|failed/i.test(String(n.status || ''))) numbers.add(n.phoneNumber)
  const wanted = [...require('./signalwire').birdWanted].filter(n => sw.has(n))
  const onGiveUp = (n, why) => {
    const msg = `🚨 [Bird] ${n} still can't show as caller ID on outgoing calls after ${BIRD_LINK_ROUNDS} tries (${why || 'no code'}). Calls in work; calls out show "pending". Check Bird → Verified numbers.`
    log(`[BirdVerify] gave up on ${n}: ${why}`)
    if (process.env.TELEGRAM_ADMIN_CHAT_ID) _bot?.sendMessage(process.env.TELEGRAM_ADMIN_CHAT_ID, msg).catch(() => {})
  }
  const r = await birdVerify().autoLinkTick({ numbers: [...new Set([...wanted, ...numbers])], retryMs: BIRD_LINK_RETRY_MS, maxRounds: BIRD_LINK_ROUNDS, onGiveUp })
  if (r.armed || r.error) log(`[BirdVerify] auto-link: ${JSON.stringify(r)}`)
  if (r.armed) require('./bird').forgetCallerIds()
}

async function handleCallAnswered(payload) {
  const callControlId = payload.call_control_id
  const session = activeCalls[callControlId]
  if (!session) {
    log(`[Voice] handleCallAnswered: NO SESSION for cc=${callControlId} (likely outbound or expired) — skipping`)
    return
  }

  if (session.phase === 'bird_verify') return
  const { num, chatId, to, from } = session
  // Browser-ring fallback routes the call itself (noAnswerFallback) — only start recording here.
  if (session._fallbackRouting) {
    if (session.recordingEnabled && !session.isRecording) {
      await _telnyxApi.startRecording(callControlId, 'single').catch(() => {})
      session.isRecording = true
    }
    return
  }
  log(`[Voice] handleCallAnswered: chatId=${chatId} to=${to} from=${from} phase=${session.phase} hasFwd=${!!num.features?.callForwarding?.enabled}(${num.features?.callForwarding?.mode || 'n/a'}→${num.features?.callForwarding?.forwardTo || 'n/a'}) hasIvr=${!!num.features?.ivr?.enabled} hasVm=${!!num.features?.voicemail?.enabled}`)

  // Outbound SIP calls: skip inbound feature routing (IVR, forwarding, voicemail)
  // Just start recording if enabled and update phase
  if (session.direction === 'outgoing' || session.phase === 'outbound_telnyx' || session.phase === 'outbound_twilio_bridge') {
    log(`[Voice] Outbound call answered: ${from} → ${to} (phase: ${session.phase})`)
    if (session.recordingEnabled) {
      log(`[Voice] Starting call recording for outbound ${num.phoneNumber}`)
      await _telnyxApi.startRecording(callControlId, 'single')
      session.isRecording = true
    }
    session.phase = session.phase === 'outbound_telnyx' ? 'outbound_telnyx_active' : session.phase
    return
  }

  // On/off hours: outside the number's hours nothing rings or forwards (checked before recording starts).
  if (session.offHours) {
    if (afterHoursMenuOn(num)) {
      session.ivrRoot = 'after'
      log(`[Voice] ${num.phoneNumber} is outside its hours — playing the after-hours menu`)
      await startIvrMenu(callControlId, session)
      return
    }
    await routeOffHours(callControlId, session)
    return
  }

  // Start recording if Business plan + recording enabled
  if (session.recordingEnabled) {
    log(`[Voice] Starting call recording for ${num.phoneNumber}`)
    await _telnyxApi.startRecording(callControlId, 'single')
    session.isRecording = true
  }

  // Answered because the owner's SIP / browser phone picked up: the call is being bridged — nothing left to route.
  const sipRing = session.phase === 'ringing_sip' && activeBridgeTransfers[session.sipRingCallControlId]
  if (sipRing && !sipRing.cancelled) return

  // Route based on features priority:
  //   Forwarding(always) > IVR > Forwarding(busy) > Forwarding(no_answer) > Ring SIP Device > Voicemail > Missed Call
  // NOTE: Forwarding-mode "always" is deliberately the highest priority — it's an explicit user
  // statement that EVERY call should forward. If IVR were checked first, calls would always hit the
  // IVR menu and never forward (which is exactly the bug @wizardchop reported on +15162719167).
  const ivrConfig = num.features?.ivr
  const fwdConfig = num.features?.callForwarding
  const vmConfig = num.features?.voicemail

  // Helper: wallet pre-check before any forwarding action. Returns true if forwarding is allowed,
  // false if blocked (in which case it has already spoken/hung up + notified the user).
  async function _forwardingWalletGate() {
    if (!_walletOf) return true
    try {
      const { usdBal } = await getBalance(_walletOf, chatId)
      if (usdBal >= CALL_FORWARDING_RATE_MIN + surchargeOfNum(num)) {
        // De-duplicated, destination-aware low-balance nudge (shared with the post-billing alert)
        await notifyLowForwardingBalance(chatId, num.phoneNumber, fwdConfig.forwardTo)
        return true
      }
      log(`[Voice] Forwarding wallet check: $${usdBal} < $${CALL_FORWARDING_RATE_MIN} required — blocking forward`)
      await _telnyxApi.speakOnCall(callControlId, 'Your wallet balance is insufficient for call forwarding. Please top up your wallet.')
      setTimeout(() => _telnyxApi.hangupCall(callControlId), 5000)
      const lang = await _getUserLang(chatId)
      const msg = _trans('vs.forwardingBlocked', lang, usdBal.toFixed(2), CALL_FORWARDING_RATE_MIN)
      if (msg) _bot?.sendMessage(chatId, msg, { parse_mode: 'HTML' }).catch(() => {})
      return false
    } catch (e) {
      log(`[Voice] Forwarding wallet check error: ${e.message}`)
      return true // fail-open on transient wallet errors so we don't drop legit forwards
    }
  }

  // 0. Ring group (CloudIVR web, Pro+): every call rings several phones at once; first to answer gets it.
  if (ringGroupOn(num)) {
    if (_walletOf) {
      const { usdBal } = await getBalance(_walletOf, chatId).catch(() => ({ usdBal: CALL_FORWARDING_RATE_MIN }))
      if (usdBal < CALL_FORWARDING_RATE_MIN + surchargeOfNum(num)) {
        log(`[Voice] Ring group wallet check: $${usdBal} < $${CALL_FORWARDING_RATE_MIN} — not ringing`)
        await _telnyxApi.speakOnCall(callControlId, 'Sorry, this line cannot take calls right now. Please try again later.').catch(() => {})
        setTimeout(() => _telnyxApi.hangupCall(callControlId).catch(() => {}), 5000)
        const msg = _trans('vs.forwardingBlocked', await _getUserLang(chatId), usdBal.toFixed(2), CALL_FORWARDING_RATE_MIN)
        if (msg) _bot?.sendMessage(chatId, msg, { parse_mode: 'HTML' }).catch(() => {})
        return
      }
    }
    session.phase = 'ring_group'
    session.forwardingRate = CALL_FORWARDING_RATE_MIN
    await startRingGroup(callControlId, session)
    return
  }

  // 1. Call Forwarding — "always" mode (highest priority — user explicitly opted in for every call)
  if (fwdConfig?.enabled && fwdConfig.forwardTo && (fwdConfig.mode || 'always') === 'always') {
    const allowed = await _forwardingWalletGate()
    if (!allowed) return
    session.phase = 'forwarding'
    session.forwardingRate = CALL_FORWARDING_RATE_MIN
    const rate = getCallRate(fwdConfig.forwardTo)
    const ivrSkipped = ivrConfig?.enabled && canAccessFeature(num.plan, 'ivr') && ivrConfig.options && Object.keys(ivrConfig.options).length > 0
    log(`[Voice] Forwarding call to ${fwdConfig.forwardTo} from ${to} (rate: $${rate}/min ${isUSCanada(fwdConfig.forwardTo) ? 'US/CA' : 'Intl'})${ivrSkipped ? ' — IVR skipped (always-forward overrides)' : ''}`)
    await playHoldMusicAndTransfer(callControlId, fwdConfig.forwardTo, to, { ...fwdConfig, inbound: true, presentFrom: activeCalls[callControlId]?.from })
    return
  }

  // 2. IVR — Pro and Business plans (only reached when forwarding is NOT in "always" mode)
  if (ivrConfig?.enabled && canAccessFeature(num.plan, 'ivr') && ivrConfig.options && Object.keys(ivrConfig.options).length > 0) {
    log(`[Voice] Starting IVR for ${num.phoneNumber}`)
    await startIvrMenu(callControlId, session)
    return
  }

  // 3. Call Forwarding — "busy" / "no_answer" modes
  if (fwdConfig?.enabled && fwdConfig.forwardTo) {
    const allowed = await _forwardingWalletGate()
    if (!allowed) return

    session.phase = 'forwarding'
    session.forwardingRate = CALL_FORWARDING_RATE_MIN
    const mode = fwdConfig.mode || 'always'

    if (mode === 'busy') {
      // Detect busy: check if there's already another active call for this phone number
      const isNumberBusy = Object.values(activeCalls).some(s =>
        s !== session && s.to === to && s.phase !== 'ended' && s.phase !== 'voicemail_greeting'
      )
      if (isNumberBusy) {
        const rate = getCallRate(fwdConfig.forwardTo)
        log(`[Voice] Number ${to} is BUSY (concurrent call detected) — forwarding to ${fwdConfig.forwardTo} (rate: $${rate}/min)`)
        await playHoldMusicAndTransfer(callControlId, fwdConfig.forwardTo, to, { ...fwdConfig, inbound: true, presentFrom: activeCalls[callControlId]?.from })
        const lang = await _getUserLang(chatId)
        const msg = _trans('vs.forwardedBusy', lang, formatPhone(from), formatPhone(fwdConfig.forwardTo))
        if (msg) _bot?.sendMessage(chatId, msg, { parse_mode: 'HTML' }).catch(() => {})
        return
      }
      // Not busy — don't forward, fall through to SIP ring / voicemail / missed
      log(`[Voice] Number ${to} is NOT busy — skipping forward-when-busy, falling through to next handler`)
      session.phase = 'answering' // Reset phase so next handler picks up
    } else if (mode === 'no_answer') {
      session.phase = 'ringing'
      session.forwardAfterTimeout = true
      session.forwardingRate = CALL_FORWARDING_RATE_MIN
      const ringTime = (fwdConfig.ringTimeout || 25) * 1000
      // Play ringback tone to caller during the wait (prevents silence)
      if (!sipRingable(num, chatId)) {
        _telnyxApi.playbackStart(callControlId, RINGBACK_URL, { loop: 'infinity' }).catch(e => {
          log(`[Voice] Ringback playback during no-answer wait failed: ${e.message}`)
        })
      }
      setTimeout(async () => {
        const current = activeCalls[callControlId]
        if (current && current.phase === 'ringing') {
          const rate = getCallRate(fwdConfig.forwardTo)
          log(`[Voice] No answer after ${fwdConfig.ringTimeout}s, forwarding to ${fwdConfig.forwardTo} from ${to} (rate: $${rate}/min ${isUSCanada(fwdConfig.forwardTo) ? 'US/CA' : 'Intl'})`)
          current.phase = 'forwarding'
          await playHoldMusicAndTransfer(callControlId, fwdConfig.forwardTo, to, { ...fwdConfig, inbound: true, presentFrom: activeCalls[callControlId]?.from })
        }
      }, ringTime)
      return
    }
  }

  // 4. Ring SIP device — only reached when call was already answered (IVR/fwd-busy/no_answer fallthrough or SIP ring failed in handleCallInitiated)
  // Primary unanswered SIP ring is handled in handleCallInitiated
  if (sipRingable(num, chatId) && session.phase !== 'ringing_sip') {
    session.phase = 'ringing_sip'
    const sipUser = num.telnyxSipUsername || num.sipUsername
    const sipUri = sipUriOf(num)
    const ringTimeout = fwdConfig?.ringTimeout || 25
    log(`[Voice] Ringing SIP device (answered path): ${sipUri} for ${num.phoneNumber} (timeout: ${ringTimeout}s)`)
    require('./sip-presence').noteIfOffline({ db: _db, bot: _bot, chatId, num, from: formatPhone(from), web: require('./cloudivr-web/notify.js').isWebChatId(chatId), log }).catch(e => log(`[SipPresence] ${e.message}`))

    // Play ringback tone to the CALLER while the SIP device rings (tracked so a ring that fails at once stops it first)
    holdPlayback[callControlId] = _telnyxApi.playbackStart(callControlId, RINGBACK_URL, { loop: 'infinity' }).catch(e => {
      log(`[Voice] Ringback playback failed: ${e.message}`)
    }).finally(() => setTimeout(() => delete holdPlayback[callControlId], 60000))

    try {
      // Use Call Control App ID — POST /v2/calls only accepts Call Control Apps, not SIP Connection IDs
      // The SIP device registered on the credential connection is reachable via its SIP URI
      const newCall = await _telnyxApi.createOutboundCall(from, sipUri, null, null, { ringFor: callControlId })
      // Pass original caller's number as 'from' so SIP device shows correct caller ID
      if (newCall?.callControlId) {
        // Track as SIP ring bridge — handleBridgeTransferAnswered/Hangup handles the rest
        activeBridgeTransfers[newCall.callControlId] = {
          originalCallControlId: callControlId,
          forwardTo: sipUri,
          fromNumber: to,
          type: 'sip_ring',
          vmConfig,
          fwdConfig,
          chatId,
          num,
          phase: 'ringing',
        }
        session.sipRingCallControlId = newCall.callControlId // caller hang-up stops the ring

        const lang = await _getUserLang(chatId)
        const msg = _trans('vs.incomingCall', lang, formatPhone(from), formatPhone(to))
        if (msg) _bot?.sendMessage(chatId, msg, { parse_mode: 'HTML' }).catch(() => {})

        // Timeout: SIP device didn't answer — hang up outbound leg (triggers fallback in handleBridgeTransferHangup)
        setTimeout(async () => {
          const transfer = activeBridgeTransfers[newCall.callControlId]
          if (transfer && transfer.phase !== 'bridged') {
            log(`[Voice] SIP ring timeout: device didn't answer in ${ringTimeout}s — falling through`)
            await _telnyxApi.hangupCall(newCall.callControlId).catch(() => {})
            // handleBridgeTransferHangup will handle voicemail/forwarding/missed fallback
          }
        }, ringTimeout * 1000)
        return
      }
    } catch (e) {
      log(`[Voice] Failed to ring SIP device: ${e.message} — falling through to voicemail/missed`)
    }
    // If we get here, SIP ring failed — fall through to voicemail/missed below
  }

  // 5. Voicemail — Pro/Business (also counts toward minutes)
  if (vmConfig?.enabled && canAccessFeature(num.plan, 'voicemail')) {
    session.phase = 'voicemail_greeting'
    await playVoicemailGreeting(callControlId, num, vmConfig)
    return
  }

  // 6. No features / no SIP device — notify missed call and hang up
  session.phase = 'missed'
  await _telnyxApi.speakOnCall(callControlId, 'This number is currently unavailable. Please try again later.')
  setTimeout(async () => {
    await _telnyxApi.hangupCall(callControlId)
  }, 5000)

  notifyUser(chatId, num, 'missed', session)
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// IVR MENU HELPERS + KEYS THAT REACH YOUR DEVICES, TEAM, AI AGENT, FAX AND CALL BACK
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

// After-hours menu: outside the number's hours callers get this menu instead of the closed routing.
function afterHoursMenuOn(num) {
  const ivr = num?.features?.ivr, ah = ivr?.afterHours
  return !!(ivr?.enabled && canAccessFeature(num.plan, 'ivr') && ah?.enabled && Object.keys(ah.options || {}).length)
}
const ivrRootOf = (session) => { const ivr = session.num.features?.ivr || {}; return session.ivrRoot === 'after' && ivr.afterHours?.options ? ivr.afterHours : ivr }
// A language sub-menu ("press 2 para español") switches the spoken language for the rest of the call.
const ivrSpeechOf = (session) => vmGreeting.ivrSpeech(session.ivrLang || session.num.features?.ivr?.language)
const menuNodeAt = (cfg, path) => { let node = cfg; for (const d of path) node = node?.options?.[d]?.subMenu; return node }
const extensionsOf = (session) => (session.ivrRoot === 'after' ? [] : (session.num.features?.ivr?.extensions || []).filter(e => e?.code))
// Waits for one key of `menu`; at the top of the main menu also for a staff extension (a short pause ends a single key).
function menuGather(id, session, text, menu, { audioUrl, timeout = 15000 } = {}) {
  const ivrL = ivrSpeechOf(session)
  const exts = menu === ivrRootOf(session) ? extensionsOf(session) : []
  const valid = [...new Set(Object.keys(menu?.options || {}).join('') + exts.map(e => e.code).join(''))].join('') || '0123456789'
  const o = { minDigits: 1, maxDigits: exts.length ? Math.max(...exts.map(e => String(e.code).length)) : 1, timeout, validDigits: valid, language: ivrL.tts, ...(exts.length ? { interDigitTimeout: 2500 } : {}) }
  if (audioUrl && _telnyxApi.gatherDTMFWithAudio) return _telnyxApi.gatherDTMFWithAudio(id, audioUrl, o)
  return _telnyxApi.gatherDTMF(id, text, o)
}
async function startIvrMenu(id, session) {
  session.phase = 'ivr'
  session.ivrPath = []
  session.ivrRetried = false
  const root = ivrRootOf(session)
  await menuGather(id, session, root.greeting || ivrSpeechOf(session).fallback, root, { audioUrl: root.greetingAudioUrl })
}

// Staff extension: rings that person's phone, or this number's own browser phone / desk phones.
async function dialExtension(id, session, ext, ivrL) {
  log(`[Voice] IVR extension ${ext.code} (${ext.name || 'no name'}) on ${session.to}`)
  trackIvrAnalytics(session.num.phoneNumber, session.chatId, session.from, `ext ${ext.code}`, ext.action === 'devices' ? 'devices' : 'forward')
  if (ext.action === 'devices') return ringOwnDevices(id, session, { digit: `ext ${ext.code}`, label: ext.name, noAnswer: ext.noAnswer || 'voicemail' }, ivrL)
  if (!(await ivrForwardAllowed(id, session, ext.forwardTo))) return
  session.phase = 'ivr_forward'
  await playHoldMusicAndTransfer(id, ext.forwardTo, session.to, { ...(session.num.features?.callForwarding || {}), inbound: true, presentFrom: session.from })
  notifyUser(session.chatId, session.num, 'ivr_forward', session, { digit: `ext ${ext.code}`, forwardTo: ext.forwardTo })
}

// Key → ring this number's own browser phone and desk / mobile phone apps (its SIP login), with ringback for the caller.
async function ringOwnDevices(id, session, o, ivrL) {
  const { num, chatId } = session
  if (!num.sipUsername) return ivrKeyNoAnswer(id, session, o, ivrL)
  const sipUri = sipUriOf(num)
  const ringSecs = Math.min(60, Math.max(10, Number(o.ringSecs) || 25))
  session.phase = 'ringing_sip'
  holdPlayback[id] = _telnyxApi.playbackStart(id, RINGBACK_URL, { loop: 'infinity' }).catch(() => {}).finally(() => setTimeout(() => delete holdPlayback[id], 60000))
  const leg = await _telnyxApi.createOutboundCall(session.from, sipUri, null, null, { ringFor: id }).catch(e => { log(`[Voice] IVR devices ring failed: ${e.message}`); return null })
  if (!leg?.callControlId) { await _telnyxApi.playbackStop(id).catch(() => {}); return ivrKeyNoAnswer(id, session, o, ivrL) }
  activeBridgeTransfers[leg.callControlId] = { originalCallControlId: id, forwardTo: sipUri, fromNumber: session.to, type: 'sip_ring', vmConfig: null, fwdConfig: null, chatId, num, phase: 'ringing', ivrKey: o, createdAt: new Date() }
  session.sipRingCallControlId = leg.callControlId
  if (browserRing.isOnline(chatId)) browserRing.add({ chatId, phone: session.to, from: session.from, ccid: id, timeoutMs: ringSecs * 1000 })
  log(`[Voice] IVR key ${o.digit}: ringing your phones (${sipUri}) for ${ringSecs}s`)
  require('./cloudivr-web/notify').push(chatId, `📞 ${formatPhone(session.from)} pressed ${o.digit}${o.label ? ` (${o.label})` : ''} on ${formatPhone(session.to)} — your browser phone and phone apps are ringing.`, null, { kind: 'call' }).catch(() => {})
  setTimeout(() => { const t = activeBridgeTransfers[leg.callControlId]; if (t && t.phase !== 'bridged') _telnyxApi.hangupCall(leg.callControlId).catch(() => {}) }, ringSecs * 1000)
}
// Nobody picked up a devices key: voicemail (its own box), back to the menu, or the key's message.
async function ivrKeyNoAnswer(id, session, o, ivrL) {
  if (!stillOn(id, session)) return
  log(`[Voice] IVR key ${o.digit}: nobody answered → ${o.noAnswer || 'message'}`)
  if (o.noAnswer === 'voicemail' && canAccessFeature(session.num.plan, 'voicemail')) {
    session.phase = 'voicemail_greeting'
    session.vmBox = o.box?.name || o.box?.email ? { ...o.box, digit: o.digit } : session.vmBox
    return _telnyxApi.speakOnCall(id, `Sorry, nobody could take your call. ${ivrL.leaveMessage}`, 'female', ivrL.tts)
  }
  if (o.noAnswer === 'menu') {
    session.ivrRetried = false
    session.phase = 'ivr'
    const root = ivrRootOf(session)
    return menuGather(id, session, `Sorry, nobody is available right now. ${root.greeting || ivrL.fallback}`, root)
  }
  notifyUser(session.chatId, session.num, 'missed', session)
  return sayAndEnd(id, session, o.noAnswerMessage || 'Sorry, nobody is available to take your call right now. Please try again later. Goodbye.', ivrL)
}

// Key → the number's ring group (its phones ring together; its own no-answer choice applies).
async function ringGroupKey(id, session, o, ivrL) {
  const rg = session.num.features?.ringGroup
  if (!rg?.members?.length || !canAccessFeature(session.num.plan, 'ringGroup')) return sayAndEnd(id, session, 'Sorry, nobody is available right now. Goodbye.', ivrL)
  if (!(await ivrForwardAllowed(id, session, rg.members[0]))) return
  session.phase = 'ring_group'
  session.forwardingRate = CALL_FORWARDING_RATE_MIN
  log(`[Voice] IVR key ${o.digit}: ringing the team group (${rg.members.length} phones)`)
  await startRingGroup(id, session)
}

// Key → one of the owner's AI agents takes the call from here (billed like an AI-answered call).
async function aiAgentKey(id, session, o, ivrL) {
  session.phase = 'ivr_check'
  await _telnyxApi.speakOnCall(id, o.message || 'Connecting you to our assistant.', 'female', ivrL.tts).catch(() => {})
  const r = await require('./ai-agent').takeFromIvr({ ccid: id, chatId: session.chatId, num: session.num, agentId: o.agentId, from: session.from }).catch(e => { log(`[Voice] IVR AI handover error: ${e.message}`); return false })
  if (r === true) {
    if (session._limitTimer) clearInterval(session._limitTimer)
    trackIvrAnalytics(session.num.phoneNumber, session.chatId, session.from, String(o.digit), 'ai')
    delete activeCalls[id] // the AI agent owns this call (its events, billing and summary) from now on
    return
  }
  if (r === 'voicemail' && canAccessFeature(session.num.plan, 'voicemail')) {
    session.phase = 'voicemail_greeting'
    return _telnyxApi.speakOnCall(id, `Our assistant is closed right now. ${ivrL.leaveMessage}`, 'female', ivrL.tts)
  }
  require('./cloudivr-web/notify').push(session.chatId, `⚠️ A caller pressed ${o.digit} for your AI agent on ${formatPhone(session.to)}, but it could not take the call (agent removed or off, or the wallet is too low).`, null, { kind: 'call' }).catch(() => {})
  return sayAndEnd(id, session, o.unavailableMessage || 'Sorry, our assistant is not available right now. Please try again later. Goodbye.', ivrL)
}

// Fax key: the caller typed their fax number → send the owner's document from their fax number.
async function faxKeyNumber(id, session, c, ivrL) {
  const o = c.option, raw = c.entered
  if (!raw) return sayAndEnd(id, session, ivrL.goodbye, ivrL)
  const to = raw.length === 10 && /^\+1/.test(session.to) ? `+1${raw}` : raw.length === 11 && raw.startsWith('1') ? `+${raw}` : `+${raw}`
  session.phase = 'ivr_check'
  try {
    await require('./fax-service').sendIvrDoc({ chatId: session.chatId, faxFrom: o.faxFrom, fileId: o.fileId, pages: o.pages, to })
    log(`[Voice] IVR fax key ${c.digit}: "${o.docName || 'document'}" faxed to ${to} from ${o.faxFrom}`)
    require('./cloudivr-web/notify').push(session.chatId, `📠 ${formatPhone(session.from)} asked for "${o.docName || 'your document'}" — faxing it to ${formatPhone(to)}.`, null, { kind: 'call' }).catch(() => {})
    return sayThenMenuOrEnd(id, session, o.message || 'Thank you. Your fax is on its way and should arrive in a few minutes.', c, ivrL)
  } catch (e) {
    log(`[Voice] IVR fax key ${c.digit} failed: ${e.message}`)
    if (e.code === 'bad_number' && !session.faxRetried) {
      session.faxRetried = true
      session.collect = { kind: 'fax', option: o, path: c.path, digit: c.digit }
      session.phase = 'ivr_collect'
      return _telnyxApi.gatherDTMF(id, 'That fax number did not work. Please enter it again with the area code, then press pound.', { minDigits: 7, maxDigits: 15, timeout: 20000, validDigits: '0123456789', language: ivrL.tts })
    }
    require('./cloudivr-web/notify').push(session.chatId, `⚠️ A caller asked for a fax of "${o.docName || 'your document'}", but it was not sent: ${e.message}`, null, { kind: 'call' }).catch(() => {})
    return sayAndEnd(id, session, 'Sorry, we could not send the fax right now. Please try again later. Goodbye.', ivrL)
  }
}

// Call back key: the caller hangs up and keeps their place — you get the request, or (auto) your phone rings and
// pressing 1 calls them back.
async function callbackKey(id, session, o, ivrL) {
  const { num, chatId, from } = session
  session.callbackRequested = true
  log(`[Voice] IVR key ${o.digit}: ${from} asked for a call back on ${session.to}${o.auto ? ` — ringing ${o.callbackTo}` : ''}`)
  logEvent(session.to, from, 'callback_request', 0)
  notifyUser(chatId, num, 'ivr_queue_callback', session, { digit: o.digit })
  await sayAndEnd(id, session, o.message || 'Thank you. We have your number and will call you back as soon as we can. Goodbye.', ivrL)
  if (!o.auto || !o.callbackTo) return
  setTimeout(async () => {
    const greetingText = `A caller from your keypad menu, ${spokenDigits(from)}, asked for a call back${o.label ? ` about ${o.label}` : ''}. Press 1 to call them now. To skip, just hang up.`
    const r = await initiateOutboundIvrCall({ chatId, callerId: num.phoneNumber, targetNumber: o.callbackTo, ivrNumber: from, greetingText, activeKeys: ['1'], ivrMode: 'transfer', templateName: 'Call back request', holdMusic: false, provider: 'telnyx' }).catch(e => ({ error: e.message }))
    if (r?.error) require('./cloudivr-web/notify').push(chatId, `⚠️ ${formatPhone(from)} asked for a call back, but your phone could not be rung: ${r.error}. Call them back from the app.`, null, { kind: 'call' }).catch(() => {})
  }, 8000)
}
const spokenDigits = (p) => String(p || '').replace(/\D/g, '').split('').join(' ')

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// GATHER ENDED — IVR DTMF selection
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

async function handleGatherEnded(payload) {
  const callControlId = payload.call_control_id
  const session = activeCalls[callControlId]
  if (!session) return

  // ── Race condition guard: skip if call already ended ──
  if (isCallEnded(callControlId)) {
    log(`[Voice] Skipping gather for ${session.num?.phoneNumber} — call already ended`)
    return
  }

  const digits = payload.digits || ''
  const { num, chatId } = session
  const ivrConfig = ivrRootOf(session)
  const ivrL = ivrSpeechOf(session)

  // Queue callback offer between rounds: 1 = call me back, anything else = keep waiting.
  if (session.queue?.offering) return queueOfferEnded(callControlId, session, digits)
  // If a 'collect' / 'pin' key is waiting for the caller's typed digits, handle them here (not as a menu key press).
  if (session.collect) return handleCollectedDigits(callControlId, session, digits, ivrL)

  // session.ivrPath is the array of sub-menu keys entered so far (e.g. ['1','2'] = key 1 then key 2).
  // Back-compat: an older single-digit string path is treated as a one-element array.
  const ivrPath = Array.isArray(session.ivrPath) ? session.ivrPath : (session.ivrPath ? [String(session.ivrPath)] : [])
  const inSubMenu = ivrPath.length > 0
  // A staff extension typed at the top of the menu (more than one digit, or a one-digit code that is not a key).
  const ext = !inSubMenu && digits && extensionsOf(session).find(e => String(e.code) === digits)
  if (ext && (digits.length > 1 || !ivrConfig?.options?.[digits])) return dialExtension(callControlId, session, ext, ivrL)
  const curMenu = inSubMenu ? (menuNodeAt(ivrConfig, ivrPath) || {}) : ivrConfig
  const optionsMap = curMenu?.options || {}
  log(`[Voice] DTMF received: "${digits}" for ${num.phoneNumber}${inSubMenu ? ` (sub-menu ${ivrPath.join('.')})` : ''}`)

  // Track IVR analytics — prefix digit with parent path for sub-menu selections
  const analyticsDigit = inSubMenu ? `${ivrPath.join('.')}.${digits}` : digits
  trackIvrAnalytics(num.phoneNumber, chatId, session.from, analyticsDigit, optionsMap?.[digits]?.action || 'invalid')

  if (!digits || !optionsMap?.[digits]) {
    if (!session.ivrRetried) {
      session.ivrRetried = true
      await menuGather(callControlId, session, ivrL.invalid, curMenu, { timeout: 10000 })
    } else {
      await _telnyxApi.speakOnCall(callControlId, ivrL.goodbye, 'female', ivrL.tts)
      setTimeout(() => _telnyxApi.hangupCall(callControlId), 2000)
    }
    return
  }

  const option = optionsMap[digits]

  // If the caller picked a sub-menu key (at any depth), append it to session.ivrPath and
  // play that sub-menu's greeting. The next DTMF resolves against the deeper menu (up to 3 levels).
  // A sub-menu with its own language ("press 2 para español") switches the spoken language from here on.
  if (option.action === 'submenu') {
    session.ivrPath = [...ivrPath, digits]
    session.ivrRetried = false // reset retry counter for the new menu level
    const sub = option.subMenu || {}
    if (sub.language) session.ivrLang = sub.language
    const subL = ivrSpeechOf(session)
    const greetingText = sub.greeting || subL.sub
    try {
      await menuGather(callControlId, session, greetingText, sub, { audioUrl: sub.greetingType === 'audio' ? sub.greetingAudioUrl : null, timeout: 10000 })
      // Notify owner that a caller entered the sub-menu
      _bot?.sendMessage(chatId, `📞 <b>IVR Call — Key ${digits}</b>\nFrom: ${session.from}\n📂 Entering sub-menu <b>${escapeHtml(option.label && option.label.trim() ? option.label.trim() : 'Sub-Menu ' + digits)}</b> (${Object.keys(sub.options || {}).length} options)`, { parse_mode: 'HTML' }).catch(() => {})
    } catch (e) {
      log(`[Voice] Sub-menu gather failed: ${e.message}`)
      await _telnyxApi.speakOnCall(callControlId, ivrL.error, 'female', ivrL.tts)
      setTimeout(() => _telnyxApi.hangupCall(callControlId), 2000)
    }
    return
  }

  switch (option.action) {
    case 'forward': {
      if (!(await ivrForwardAllowed(callControlId, session, option.forwardTo))) break
      const ivrFwdRate = getCallRate(option.forwardTo)
      session.phase = 'ivr_forward'
      log(`[Voice] IVR: forwarding to ${option.forwardTo} from ${session.to} (rate: $${ivrFwdRate}/min ${isUSCanada(option.forwardTo) ? 'US/CA' : 'Intl'})`)
      await playHoldMusicAndTransfer(callControlId, option.forwardTo, session.to, { ...(num.features?.callForwarding || {}), inbound: true, presentFrom: session.from })
      notifyUser(chatId, num, 'ivr_forward', session, { digit: digits, forwardTo: option.forwardTo })
      break
    }

    case 'voicemail':
      session.phase = 'voicemail_greeting'
      session.vmBox = option.box?.name || option.box?.email ? { ...option.box, digit: [...ivrPath, digits].join('.') } : null
      await _telnyxApi.speakOnCall(callControlId, option.box?.greeting || ivrL.leaveMessage, 'female', ivrL.tts)
      break

    case 'devices':
      await ringOwnDevices(callControlId, session, { ...option, digit: digits }, ivrL)
      break

    case 'ringgroup':
      await ringGroupKey(callControlId, session, { ...option, digit: digits }, ivrL)
      break

    case 'ai':
      await aiAgentKey(callControlId, session, { ...option, digit: digits }, ivrL)
      break

    case 'email': {
      // Lead alert to the owner (we don't know an incoming caller's email).
      const key = [...ivrPath, digits].join('.')
      const lead = { chatId, targetNumber: session.from, leadName: null }
      require('./ob-actions').sendEmails(lead, { ...option, emailTo: 'owner', subject: '' }, key, _db).catch(e => log(`[Voice] IVR email key: ${e.message}`))
      require('./cloudivr-web/notify').push(chatId, `🔔 ${formatPhone(session.from)} pressed ${key}${option.label ? ` (${option.label})` : ''} on ${formatPhone(session.to)}`, null, { kind: 'call' }).catch(() => {})
      session.phase = 'ivr_message'
      await _telnyxApi.speakOnCall(callControlId, option.message || 'Thank you. Someone from our team will get back to you shortly. Goodbye.', 'female', ivrL.tts).catch(() => {})
      setTimeout(() => _telnyxApi.hangupCall(callControlId).catch(() => {}), 9000)
      break
    }

    case 'stop': {
      let saved = true
      try { await require('./ai-agent').store.addDnc(chatId, session.from, 'pressed the stop key on your menu') } catch (e) { saved = false; log(`[Voice] IVR stop key: ${e.message}`) }
      session.phase = 'ivr_message'
      await _telnyxApi.speakOnCall(callControlId, option.message || (saved ? 'You will not receive calls from us again. Goodbye.' : 'Thank you. Goodbye.'), 'female', ivrL.tts).catch(() => {})
      setTimeout(() => _telnyxApi.hangupCall(callControlId).catch(() => {}), 6000)
      _bot?.sendMessage(chatId, `🚫 <b>Stop key pressed</b>
${formatPhone(session.from)} ${saved ? 'is now on your do-not-call list.' : 'asked not to be called — saving failed, please add it to your do-not-call list.'}`, { parse_mode: 'HTML' }).catch(() => {})
      break
    }

    case 'hangup':
      session.phase = 'ivr_message'
      if (option.message) await _telnyxApi.speakOnCall(callControlId, option.message, 'female', ivrL.tts).catch(() => {})
      setTimeout(() => _telnyxApi.hangupCall(callControlId).catch(() => {}), option.message ? 6000 : 300)
      break

    case 'fax': {
      session.phase = 'ivr_collect'
      session.collect = { kind: 'fax', option, path: ivrPath.slice(), digit: digits }
      await _telnyxApi.gatherDTMF(callControlId, option.prompt || 'Please enter your fax number, including the area code, then press pound.', { minDigits: 7, maxDigits: 15, timeout: 20000, terminatingDigit: '#', validDigits: '0123456789', language: ivrL.tts })
      break
    }

    case 'callback':
      await callbackKey(callControlId, session, { ...option, digit: digits }, ivrL)
      break

    case 'message':
      session.phase = 'ivr_message'
      // Play saved audio if available, otherwise fall back to TTS
      if (option.audioUrl) {
        try {
          const selfUrl = process.env.SELF_URL_PROD || process.env.SELF_URL || ''
          const audioUrl = option.audioUrl
          // Validate local file exists (restore from MongoDB if needed)
          if (selfUrl && (audioUrl.includes('/assets/user-audio/') || audioUrl.startsWith(selfUrl + '/assets/'))) {
            const urlPath = new URL(audioUrl).pathname
            const localPath = require('path').join(__dirname, urlPath)
            if (!require('fs').existsSync(localPath)) {
              // Try restoring from MongoDB
              try {
                const stored = await _db.collection('ivrAudioStore').findOne({ _id: num.phoneNumber + ':option:' + digits })
                if (stored && stored.buffer) {
                  const dir = require('path').dirname(localPath)
                  if (!require('fs').existsSync(dir)) require('fs').mkdirSync(dir, { recursive: true })
                  require('fs').writeFileSync(localPath, Buffer.from(stored.buffer, 'base64'))
                  log(`[Voice] IVR option audio restored from MongoDB: ${localPath}`)
                }
              } catch (e) { log(`[Voice] IVR option audio restore failed: ${e.message}`) }
            }
          }
          await _telnyxApi.playbackStart(callControlId, audioUrl)
        } catch (e) {
          log(`[Voice] IVR message audio playback failed, falling back to TTS: ${e.message}`)
          await _telnyxApi.speakOnCall(callControlId, option.message || ivrL.thanks, 'female', ivrL.tts)
        }
      } else {
        await _telnyxApi.speakOnCall(callControlId, option.message || ivrL.thanks, 'female', ivrL.tts)
      }
      // Hang up when the message finishes (handleSpeakEnded); this is only a safety net for a lost "ended" event.
      setTimeout(() => { if (activeCalls[callControlId]?.phase === 'ivr_message') _telnyxApi.hangupCall(callControlId).catch(() => {}) }, 180000)
      notifyUser(chatId, num, 'ivr_message', session, { digit: digits, message: option.message })
      break

    case 'pay':
      if (option.payVia === 'provider') {
        if (option.amountFrom === 'lookup') {
          session.phase = 'ivr_collect'
          session.collect = { kind: 'pay', option, path: ivrPath.slice(), digit: digits }
          await _telnyxApi.gatherDTMF(callControlId, option.prompt || 'Please enter your account number, then press pound.', { minDigits: 1, maxDigits: Math.min(20, Math.max(1, Number(option.length) || 6)), timeout: 15000, terminatingDigit: '#', validDigits: '0123456789', language: ivrL.tts })
        } else await startProviderPay(callControlId, session, { option, path: ivrPath.slice(), digit: digits }, null, ivrL)
        break
      }
    // falls through
    case 'sms': {
      session.phase = 'ivr_sms'
      const r = await sendIvrText(chatId, option, session.from, num.phoneNumber)
      const said = r.ok ? (option.message || ivrL.textSent) : ivrL.textFailed
      if (option.after === 'menu') {
        session.ivrRetried = false
        const menu = inSubMenu ? (menuNodeAt(ivrConfig, ivrPath) || ivrConfig) : ivrConfig
        await menuGather(callControlId, session, `${said} ${menu.greeting || (inSubMenu ? ivrL.sub : ivrL.fallback)}`, menu)
      } else {
        await _telnyxApi.speakOnCall(callControlId, said, 'female', ivrL.tts)
        setTimeout(() => _telnyxApi.hangupCall(callControlId), 6000)
      }
      break
    }

    case 'webhook': {
      if (usesLive(option)) { notifyUser(chatId, num, 'ivr_webhook', session, { digit: digits, url: option.url }); await runCheckedKey(callControlId, session, { kind: 'webhook', option, entered: '', path: ivrPath.slice(), digit: digits }, ivrL); break }
      session.phase = 'ivr_webhook'
      fireIvrWebhook(option, { from: session.from, to: num.phoneNumber, digit: digits, path: ivrPath.join('.'), chatId }).catch(() => {})
      const said = option.message || ivrL.thanks
      if (option.after === 'menu') {
        session.ivrRetried = false
        const menu = inSubMenu ? (menuNodeAt(ivrConfig, ivrPath) || ivrConfig) : ivrConfig
        await menuGather(callControlId, session, `${said} ${menu.greeting || (inSubMenu ? ivrL.sub : ivrL.fallback)}`, menu)
      } else {
        await _telnyxApi.speakOnCall(callControlId, said, 'female', ivrL.tts)
        setTimeout(() => _telnyxApi.hangupCall(callControlId), 6000)
      }
      notifyUser(chatId, num, 'ivr_webhook', session, { digit: digits, url: option.url })
      break
    }

    case 'queue':
      await startQueue(callControlId, session, { ...option, digit: digits }, ivrL)
      break

    case 'collect': {
      session.phase = 'ivr_collect'
      session.collect = { kind: 'collect', option, path: ivrPath.slice(), digit: digits }
      const len = Math.min(20, Math.max(1, Number(option.length) || 6))
      await _telnyxApi.gatherDTMF(callControlId, option.prompt || ivrL.collect || 'Please enter your number, then press pound.', { minDigits: 1, maxDigits: len, timeout: 15000, terminatingDigit: '#', validDigits: '0123456789', language: ivrL.tts })
      break
    }

    case 'pin': {
      session.phase = 'ivr_pin'
      session.collect = { kind: 'pin', option, path: ivrPath.slice(), tries: 0, digit: digits }
      const plen = pinLen(option)
      await _telnyxApi.gatherDTMF(callControlId, option.prompt || ivrL.pin || 'Please enter your code, then press pound.', { minDigits: 1, maxDigits: plen, timeout: 15000, terminatingDigit: '#', validDigits: '0123456789', language: ivrL.tts })
      break
    }

    default:
      await _telnyxApi.speakOnCall(callControlId, ivrL.goodbye, 'female', ivrL.tts)
      setTimeout(() => _telnyxApi.hangupCall(callControlId), 2000)
  }
}

// Wallet check before an IVR key connects the caller to a phone (forward / collect / pin / queue). False = blocked and handled.
async function ivrForwardAllowed(callControlId, session, to) {
  const { num, chatId } = session
  if (!_walletOf) return true
  try {
    const rate = getCallRate(to) + surchargeOfNum(num)
    const { usdBal } = await getBalance(_walletOf, chatId)
    if (usdBal < rate) {
      log(`[Voice] IVR forward blocked: wallet $${usdBal} < $${rate}/min for ${to}`)
      await _telnyxApi.speakOnCall(callControlId, 'Your wallet balance is insufficient for call forwarding. Please top up your wallet.')
      setTimeout(() => _telnyxApi.hangupCall(callControlId), 5000)
      const lang = await _getUserLang(chatId)
      const msg = _trans('vs.ivrForwardBlocked', lang, formatPhone(num.phoneNumber), formatPhone(to), usdBal.toFixed(2), rate, isUSCanada(to) ? 'US/CA' : 'Intl')
      if (msg) _bot?.sendMessage(chatId, msg, { parse_mode: 'HTML' }).catch(() => {})
      return false
    }
    if (usdBal < 5) {
      const lang = await _getUserLang(chatId)
      const msg = _trans('vs.lowBalanceIvrForward', lang, usdBal.toFixed(2), Math.floor(usdBal / rate))
      if (msg) _bot?.sendMessage(chatId, msg, { parse_mode: 'HTML' }).catch(() => {})
    }
  } catch (e) { log(`[Voice] IVR forward wallet check error: ${e.message}`) }
  return true
}

// ── Call queue key: the caller waits on hold music while the team's phones ring in turn, round after round,
// until someone answers or the maximum wait passes; then the overflow (voicemail / another phone / a message). ──
const queueTurn = {}
function queuePosition(id) {
  const me = activeCalls[id]
  return 1 + Object.entries(activeCalls).filter(([k, c]) => k !== id && c?.queue && !isCallEnded(k) && c.num?.phoneNumber === me.num?.phoneNumber && c.queue.startedAt < me.queue.startedAt).length
}
async function queueDial(id, s, text, offer = false) {
  const q = s.queue
  const n = q.agents.length
  const start = (q.offset + q.round) % n
  const order = q.agents.map((_, i) => q.agents[(start + i) % n])
  s.transferBackups = order.slice(1)
  if (offer) {
    // Callback offer: listen for one key during this update only; no key → queueOfferEnded carries on ringing the team.
    q.offering = order[0]
    setTimeout(() => { if (activeCalls[id]?.queue?.offering) queueOfferEnded(id, activeCalls[id], '').catch(e => log(`[Voice] Queue offer timeout: ${e.message}`)) }, 20000)
    const asked = await _telnyxApi.gatherDTMF(id, text, { minDigits: 1, maxDigits: 1, timeout: 5000, validDigits: '1', language: q.tts }).catch(() => null)
    if (!asked && activeCalls[id]?.queue?.offering) await queueOfferEnded(id, s, '')
    return
  }
  pendingHoldTransfers[id] = { forwardTo: order[0], fromNumber: s.to, presentFrom: null, via: null, createdAt: new Date() }
  setTimeout(() => { if (pendingHoldTransfers[id]) handleSpeakEnded({ call_control_id: id }).catch(e => log(`[Voice] Queue dial after timeout: ${e.message}`)) }, 12000)
  log(`[Voice] Queue ${s.to}: round ${q.round + 1}, ringing ${order.join(' → ')}`)
  const spoke = await _telnyxApi.speakOnCall(id, text, 'female', q.tts).catch(() => null)
  if (!spoke && pendingHoldTransfers[id]) await handleSpeakEnded({ call_control_id: id })
}
// The caller answered (or ignored) the callback offer made between queue rounds.
async function queueOfferEnded(id, s, digits) {
  const q = s?.queue
  if (!q?.offering || isCallEnded(id)) return
  const first = q.offering
  q.offering = null
  if (digits === '1') {
    s.queue = null; s.transferBackups = null; s.bridgeRingSecs = null
    s.phase = 'ivr_message'
    s.callbackRequested = true
    log(`[Voice] Queue ${s.to}: ${s.from} asked for a call back after ${Math.round((Date.now() - q.startedAt) / 1000)}s`)
    notifyUser(s.chatId, s.num, 'ivr_queue_callback', s, { digit: q.digit })
    await _telnyxApi.speakOnCall(id, 'Thank you. We have your number and will call you back as soon as we can. Goodbye.', 'female', q.tts).catch(() => {})
    setTimeout(() => _telnyxApi.hangupCall(id).catch(() => {}), 7000)
    return
  }
  pendingHoldTransfers[id] = { forwardTo: first, fromNumber: s.to, presentFrom: null, via: null, createdAt: new Date() }
  await handleSpeakEnded({ call_control_id: id })
}
async function startQueue(id, session, option, ivrL) {
  const agents = [...new Set(option.agents || [])].filter(a => a && a !== session.to && a !== session.from).slice(0, 5)
  if (!agents.length || !(await ivrForwardAllowed(id, session, agents[0]))) { if (!agents.length) { await _telnyxApi.speakOnCall(id, ivrL.goodbye, 'female', ivrL.tts); setTimeout(() => _telnyxApi.hangupCall(id).catch(() => {}), 2000) } return }
  const key = session.num.phoneNumber
  queueTurn[key] = ((queueTurn[key] || 0) + 1) % agents.length
  session.phase = 'ivr_forward'
  session.bridgeRingSecs = Math.min(40, Math.max(10, Number(option.ringSecs) || 20))
  session.queue = { agents, startedAt: Date.now(), maxWait: Math.min(900, Math.max(30, Number(option.maxWait) || 180)) * 1000, round: 0, offset: queueTurn[key], overflow: option.overflow || {}, callback: option.callback === true, announce: option.announcePosition !== false, tts: ivrL.tts, digit: option.digit }
  const pos = queuePosition(id)
  await queueDial(id, session, `${option.message || 'Please hold while we connect you to the next available person.'}${session.queue.announce && pos > 1 ? ` You are number ${pos} in the queue.` : ''}`)
}
// Nobody answered this round. True = the queue took care of the caller (next round or overflow).
async function queueContinue(id) {
  const s = activeCalls[id]
  const q = s?.queue
  if (!q || isCallEnded(id)) return false
  const left = q.maxWait - (Date.now() - q.startedAt)
  if (left > (s.bridgeRingSecs || 20) * 500) {
    q.round++
    const pos = queuePosition(id)
    await queueDial(id, s, `Everyone is still busy.${q.announce ? ` You are number ${pos} in the queue.` : ''} ${q.callback ? 'Press 1 and we will call you back, or stay on the line.' : 'Please stay on the line.'}`, q.callback)
    return true
  }
  s.queue = null
  s.transferBackups = null
  s.bridgeRingSecs = null
  const o = q.overflow
  log(`[Voice] Queue ${s.to}: nobody answered in ${Math.round((Date.now() - q.startedAt) / 1000)}s → overflow ${o.action || 'message'}`)
  notifyUser(s.chatId, s.num, 'ivr_queue_overflow', s, { digit: q.digit })
  if (o.action === 'voicemail' && canAccessFeature(s.num.plan, 'voicemail')) {
    s.phase = 'voicemail_greeting'
    await _telnyxApi.speakOnCall(id, ivrSpeechOf(s).leaveMessage, 'female', q.tts)
  } else if (o.action === 'forward' && o.forwardTo && await ivrForwardAllowed(id, s, o.forwardTo)) {
    await playHoldMusicAndTransfer(id, o.forwardTo, s.to, { ...(s.num.features?.callForwarding || {}), inbound: true, presentFrom: s.from, holdMusic: true })
  } else if (o.action !== 'forward') {
    s.phase = 'ivr_message'
    await _telnyxApi.speakOnCall(id, o.message || 'Sorry, nobody is available right now. Please try again later. Goodbye.', 'female', q.tts)
    setTimeout(() => _telnyxApi.hangupCall(id).catch(() => {}), 8000)
  }
  return true
}

// Handle digits typed after a 'collect', 'pin' or 'pay' key. Resolves the key's follow-up action.
const pinLen = (option) => (option.check?.source ? Math.min(12, Math.max(3, Number(option.length) || 6)) : String((Array.isArray(option.pins) ? option.pins[0] : option.pin) || '').replace(/\D/g, '').length || 6)
const pinAsk = (id, session, c, ivrL) => {
  session.collect = { kind: 'pin', option: c.option, path: c.path, digit: c.digit }
  return _telnyxApi.gatherDTMF(id, c.option.failMessage || 'That code was not recognised. Please try again, then press pound.', { minDigits: 1, maxDigits: pinLen(c.option), timeout: 15000, terminatingDigit: '#', validDigits: '0123456789', language: ivrL.tts })
}
// wrong PIN — retry up to 3 times
async function pinWrong(id, session, c, ivrL) {
  const tries = (session.collectTries || 0) + 1
  session.collectTries = tries
  session.pinPoundUntil = String(c.entered || '').length >= pinLen(c.option) ? Date.now() + 4000 : 0
  if (tries < 3) return pinAsk(id, session, c, ivrL)
  await _telnyxApi.speakOnCall(id, c.option.failMessage || ivrL.goodbye, 'female', ivrL.tts)
  setTimeout(() => _telnyxApi.hangupCall(id).catch(() => {}), 2000)
}

async function handleCollectedDigits(callControlId, session, digits, ivrL) {
  const { num, chatId } = session
  const { kind, option, path = [], digit = '' } = session.collect || {}
  session.collect = null
  const entered = String(digits || '').replace(/\D/g, '')
  const c = { kind, option, path, digit, entered }

  if (kind === 'fax') return faxKeyNumber(callControlId, session, c, ivrL)
  if (kind === 'pin') {
    // A full code ends the entry by itself; the pound the caller presses after it arrives as an empty entry — not a try.
    if (!entered && session.pinPoundUntil && Date.now() < session.pinPoundUntil) { session.pinPoundUntil = 0; return pinAsk(callControlId, session, c, ivrL) }
    if (usesLive(option) && entered) return runCheckedKey(callControlId, session, c, ivrL)
    const allowed = (Array.isArray(option.pins) ? option.pins : [option.pin]).map(p => String(p || '').replace(/\D/g, '')).filter(Boolean)
    const ok = allowed.length > 0 && allowed.includes(entered)
    const ok2 = option.onOk || {}
    if (ok) {
      if (ok2.action === 'forward' && ok2.forwardTo) {
        if (!(await ivrForwardAllowed(callControlId, session, ok2.forwardTo))) return
        session.phase = 'ivr_forward'
        if (ok2.message) await _telnyxApi.speakOnCall(callControlId, ok2.message, 'female', ivrL.tts)
        await playHoldMusicAndTransfer(callControlId, ok2.forwardTo, session.to, { ...(num.features?.callForwarding || {}), inbound: true, presentFrom: session.from })
        notifyUser(chatId, num, 'ivr_forward', session, { digit: option.digit || '#', forwardTo: ok2.forwardTo })
      } else {
        session.phase = 'ivr_message'
        await _telnyxApi.speakOnCall(callControlId, ok2.message || option.okMessage || 'Thank you, that is correct.', 'female', ivrL.tts)
        setTimeout(() => _telnyxApi.hangupCall(callControlId).catch(() => {}), 6000)
      }
      return
    }
    return pinWrong(callControlId, session, c, ivrL)
  }

  // collect / pay: nothing typed → say goodbye.
  if (!entered) {
    await _telnyxApi.speakOnCall(callControlId, ivrL.goodbye, 'female', ivrL.tts)
    setTimeout(() => _telnyxApi.hangupCall(callControlId).catch(() => {}), 2000)
    return
  }
  if (kind === 'pay') {
    session.phase = 'ivr_check'
    const r = await liveData.resolve(chatId, option, { from: session.from, to: num.phoneNumber, digit, entered, event: 'ivr_pay' })
    if (!stillOn(callControlId, session)) return
    log(`[Voice] IVR pay lookup for ${session.to}: ${r.found && r.amount ? `amount ${r.amount}` : `nothing to pay${r.error ? ` (${r.error})` : ''}`}`)
    if (!r.found || !r.amount) return sayAndEnd(callControlId, session, option.check?.notFound || 'Sorry, we could not find an amount to pay for that number. Goodbye.', ivrL)
    return startProviderPay(callControlId, session, c, { amount: r.amount, currency: r.currency, note: entered }, ivrL)
  }
  // collect: send what they typed to the webhook (if set), then confirm / forward.
  if (option.webhook && option.check?.source !== 'reply') postIvrHook(option.webhook, { event: 'ivr_collect', from: session.from, to: num.phoneNumber, collected: entered, at: new Date().toISOString() })
  _bot?.sendMessage(chatId, `📞 <b>IVR — digits collected</b>\nFrom: ${formatPhone(session.from)}\nEntered: <b>${escapeHtml(entered)}</b>`, { parse_mode: 'HTML' }).catch(() => {})
  if (usesLive(option)) return runCheckedKey(callControlId, session, c, ivrL)
  if (option.forwardTo) {
    if (!(await ivrForwardAllowed(callControlId, session, option.forwardTo))) return
    session.phase = 'ivr_forward'
    if (option.message) await _telnyxApi.speakOnCall(callControlId, option.message, 'female', ivrL.tts)
    await playHoldMusicAndTransfer(callControlId, option.forwardTo, session.to, { ...(num.features?.callForwarding || {}), inbound: true, presentFrom: session.from })
  } else {
    session.phase = 'ivr_message'
    await _telnyxApi.speakOnCall(callControlId, option.message || ivrL.thanks || 'Thank you.', 'female', ivrL.tts)
    setTimeout(() => _telnyxApi.hangupCall(callControlId).catch(() => {}), 6000)
  }
}

// ── Live-data keys: your database / your system's reply decides what the caller hears or where the call goes;
//    with "confirm" on, the caller waits on hold until you press Accept or Decline in the app. ──
const liveData = require('./ivr-live-data')
const IVR_CONFIRM_MS = 45000, IVR_PAY_WAIT_MS = 180000
const usesLive = (o) => !!(o && (o.check?.source || o.confirm))
const stillOn = (id, session) => activeCalls[id] === session && !isCallEnded(id)
const routeOk = (to) => !!to && !require('./phone-config').isBlockedPrefix(to) && !require('./dial-check').dialIssue(to)

async function sayAndEnd(id, session, text, ivrL) {
  session.phase = 'ivr_message'
  await _telnyxApi.speakOnCall(id, text, 'female', ivrL.tts)
  setTimeout(() => { if (activeCalls[id] === session && session.phase === 'ivr_message') _telnyxApi.hangupCall(id).catch(() => {}) }, 90000)
}
// Say the live answer in full, then connect (the connection starts when the sentence has finished).
async function sayThenRoute(id, session, say, route, ivrL, digit) {
  if (!route) return sayAndEnd(id, session, say || ivrL.thanks || 'Thank you.', ivrL)
  if (!(await ivrForwardAllowed(id, session, route))) return
  const go = async () => {
    if (session.routeGo !== go) return
    session.routeGo = null
    if (!stillOn(id, session)) return
    session.phase = 'ivr_forward'
    await playHoldMusicAndTransfer(id, route, session.to, { ...(session.num.features?.callForwarding || {}), inbound: true, presentFrom: session.from })
    notifyUser(session.chatId, session.num, 'ivr_forward', session, { digit: digit || '#', forwardTo: route })
  }
  session.routeGo = go
  if (!say) return go()
  session.phase = 'ivr_say_route'
  await _telnyxApi.speakOnCall(id, say, 'female', ivrL.tts)
  setTimeout(() => go().catch(e => log(`[Voice] IVR route after speak: ${e.message}`)), 25000)
}
async function sayThenMenuOrEnd(id, session, said, c, ivrL) {
  if (c.option.after !== 'menu') return sayAndEnd(id, session, said, ivrL)
  const ivrConfig = ivrRootOf(session)
  const menu = (c.path || []).length ? (menuNodeAt(ivrConfig, c.path) || ivrConfig) : ivrConfig
  session.ivrRetried = false
  session.phase = 'ivr'
  await menuGather(id, session, `${said} ${menu.greeting || ivrL.fallback}`, menu)
}

async function runCheckedKey(id, session, c, ivrL) {
  const o = c.option
  session.phase = 'ivr_check'
  if (o.check?.source) {
    c.r = await liveData.resolve(session.chatId, o, { from: session.from, to: session.num.phoneNumber, digit: c.digit, entered: c.entered, event: c.kind === 'webhook' ? 'ivr_key' : c.kind === 'pin' ? 'ivr_pin' : 'ivr_collect' })
    log(`[Voice] IVR ${c.kind} check (${o.check.source}) for ${session.to}: ${c.r.found ? 'found' : `not found${c.r.error ? ` — ${c.r.error}` : ''}`}${c.r.route ? ` → route ${c.r.route}` : ''}`)
  } else if (c.kind === 'pin') {
    c.r = { found: (Array.isArray(o.pins) ? o.pins : [o.pin]).map(p => String(p || '').replace(/\D/g, '')).filter(Boolean).includes(c.entered) }
  } else c.r = { found: true }
  if (c.r.route && !routeOk(c.r.route)) c.r.route = ''
  if (!stillOn(id, session)) return
  if (o.confirm) return startIvrConfirm(id, session, c, ivrL)
  return finishChecked(id, session, c, c.r.found, ivrL)
}

// accepted = the lookup found it (or you pressed Accept). why: 'declined' | 'timeout' | undefined (lookup result).
async function finishChecked(id, session, c, accepted, ivrL, why) {
  const o = c.option, r = c.r || {}
  // Your own choice for Accept / Decline (timeout counts as Decline) wins over the key's usual result.
  const own = why === 'accepted' ? o.onAccept : (why === 'declined' || why === 'timeout') ? o.onDecline : null
  if (own?.action) return runOwnOutcome(id, session, c, c.liveMsg ? { ...own, message: c.liveMsg } : own, ivrL)
  if (c.kind === 'pin') {
    if (!accepted) return pinWrong(id, session, c.liveMsg ? { ...c, option: { ...o, failMessage: `${c.liveMsg} Please try again, then press pound.` } } : c, ivrL)
    const ok2 = o.onOk || {}, route = r.route || (ok2.forwardTo || '')
    return sayThenRoute(id, session, r.say || ok2.message || (route ? '' : o.okMessage || 'Thank you, that is correct.'), route, ivrL, c.digit)
  }
  if (!accepted) return sayAndEnd(id, session, c.liveMsg || (why ? o.declineMessage : o.check?.notFound) || o.declineMessage || o.check?.notFound || (c.kind === 'collect' ? 'Sorry, we could not confirm that number. Goodbye.' : 'Sorry, we could not help with that right now. Goodbye.'), ivrL)
  if (c.kind === 'collect') { const route = r.route || o.forwardTo || ''; return sayThenRoute(id, session, r.say || o.message || (route ? '' : ivrL.thanks || 'Thank you.'), route, ivrL, c.digit) }
  if (r.route) return sayThenRoute(id, session, r.say || o.message, r.route, ivrL, c.digit)
  return sayThenMenuOrEnd(id, session, r.say || o.message || ivrL.thanks, c, ivrL)
}

async function runOwnOutcome(id, session, c, out, ivrL) {
  log(`[Voice] IVR ${c.kind} key ${c.digit}: owner's choice → ${out.action}`)
  if (out.action === 'forward' && out.forwardTo) return sayThenRoute(id, session, out.message, out.forwardTo, ivrL, c.digit)
  if (out.action === 'menu') return sayThenMenuOrEnd(id, session, out.message || '', { ...c, option: { ...c.option, after: 'menu' } }, ivrL)
  if (out.action === 'voicemail' && canAccessFeature(session.num.plan, 'voicemail')) { session.phase = 'voicemail_greeting'; return _telnyxApi.speakOnCall(id, `${out.message ? `${out.message} ` : ''}${ivrL.leaveMessage}`, 'female', ivrL.tts) }
  if (out.action === 'end' && !out.message) { session.phase = 'ended_by_owner'; return _telnyxApi.hangupCall(id).catch(() => {}) }
  return sayAndEnd(id, session, out.message || (out.action === 'end' ? ivrL.goodbye : ivrL.thanks || 'Thank you. Goodbye.'), ivrL)
}

async function startIvrConfirm(id, session, c, ivrL) {
  const at = Date.now()
  session.phase = 'ivr_confirm'
  session.confirm = { ...c, ivrL, at }
  await _telnyxApi.speakOnCall(id, 'Please hold for a moment while we check that.', 'female', ivrL.tts)
  setTimeout(() => { if (activeCalls[id] === session && session.confirm?.at === at) _telnyxApi.playbackStart(id, HOLD_MUSIC_URL, { loop: 'infinity' }).catch(() => {}) }, 3500)
  setTimeout(() => { if (activeCalls[id] === session && session.confirm?.at === at) resolveIvrConfirm(id, 'timeout').catch(e => log(`[Voice] IVR confirm timeout: ${e.message}`)) }, IVR_CONFIRM_MS)
  const what = c.kind === 'webhook' ? `pressed key ${c.digit}` : `typed ${c.entered}`
  log(`[Voice] IVR confirm: ${session.from} ${c.kind === 'webhook' ? what : 'typed a number'} on ${session.to} — waiting for Accept / Decline`)
  require('./cloudivr-web/notify').push(session.chatId, `🔑 A caller (${formatPhone(session.from)}) ${what} on ${formatPhone(session.to)} and is on hold. Open CloudIVR now to Accept or Decline.`, null, { kind: 'call' }).catch(() => {})
}

const confirmView = (id, s) => {
  const c = s.confirm, o = c.option, r = c.r || {}
  const route = r.route || (c.kind === 'pin' ? o.onOk?.forwardTo : c.kind === 'collect' ? o.forwardTo : '') || null
  const checked = o.check?.source ? (r.found ? (o.check.source === 'db' ? 'Found in your database' : 'Your system says yes') : (r.error || (o.check.source === 'db' ? 'Not found in your database' : 'Your system says no'))) : c.kind === 'pin' ? (r.found ? 'Matches your code' : 'Does not match your code') : ''
  return { id, kind: 'ivr', ivrKind: c.kind, state: 'code', to: s.from, number: s.to, code: c.kind === 'webhook' ? `Key ${c.digit}` : c.entered, label: o.label || '', title: c.kind === 'pin' ? 'Code entered' : c.kind === 'collect' ? 'Number entered' : 'Caller is waiting', checked, found: !!r.found, say: r.say || '', attempt: c.kind === 'pin' ? (s.collectTries || 0) + 1 : 1, maxAttempts: c.kind === 'pin' ? 3 : 1, holdEndsAt: new Date(c.at + IVR_CONFIRM_MS), connectTo: o.onAccept?.action ? (o.onAccept.action === 'forward' ? o.onAccept.forwardTo : null) : route, onAccept: o.onAccept?.action || null, onDecline: o.onDecline?.action || null, declineTo: o.onDecline?.action === 'forward' ? o.onDecline.forwardTo : null, canReplay: c.kind !== 'webhook', replayMessage: o.replayMessage || '', declineMessage: o.onDecline?.message || o.declineMessage || '' }
}
function pendingIvrConfirms(chatId) {
  return Object.entries(activeCalls).filter(([, s]) => s && s.phase === 'ivr_confirm' && s.confirm && String(s.chatId) === String(chatId)).map(([id, s]) => confirmView(id, s))
}
// Replay: say your message, then ask for the code / number again (doesn't use up a try; no limit).
async function ivrReplay(id, session, c, ivrL, message) {
  const o = c.option, pin = c.kind === 'pin'
  const say = message || o.replayMessage || (pin ? 'That code was not recognised.' : 'We could not confirm that number.')
  const ask = o.prompt || (pin ? ivrL.pin || 'Please enter your code, then press pound.' : ivrL.collect || 'Please enter your number, then press pound.')
  session.phase = pin ? 'ivr_pin' : 'ivr_collect'
  session.collect = { kind: c.kind, option: o, path: c.path, digit: c.digit }
  const len = pin ? pinLen(o) : Math.min(20, Math.max(1, Number(o.length) || 6))
  return _telnyxApi.gatherDTMF(id, `${say} ${ask}`, { minDigits: 1, maxDigits: len, timeout: 15000, terminatingDigit: '#', validDigits: '0123456789', language: ivrL.tts })
}
async function resolveIvrConfirm(id, action, chatId, message) {
  const session = activeCalls[id]
  if (!session || session.phase !== 'ivr_confirm' || !session.confirm || (chatId !== undefined && String(session.chatId) !== String(chatId))) return { error: 'not_waiting' }
  const c = session.confirm, ivrL = c.ivrL
  if (action === 'replay' && c.kind === 'webhook') return { error: 'no_replay' }
  session.confirm = null
  session.phase = 'ivr_check'
  await _telnyxApi.playbackStop(id).catch(() => {})
  log(`[Voice] IVR confirm for ${session.to}: ${action}`)
  if (action === 'hangup') { await _telnyxApi.hangupCall(id).catch(() => {}); return { state: 'hung_up' } }
  if (action === 'replay') { await ivrReplay(id, session, c, ivrL, message); return { state: 'replayed' } }
  if (message) c.liveMsg = message
  if (action === 'timeout' && c.option.confirmTimeout === 'voicemail' && canAccessFeature(session.num.plan, 'voicemail')) {
    session.phase = 'voicemail_greeting'
    await _telnyxApi.speakOnCall(id, `Sorry, nobody could confirm that right now. ${ivrL.leaveMessage}`, 'female', ivrL.tts)
    return { state: 'timeout' }
  }
  await finishChecked(id, session, c, action === 'accept', ivrL, action === 'accept' ? 'accepted' : action === 'timeout' ? 'timeout' : 'declined')
  return { state: action === 'accept' ? 'accepted' : action === 'timeout' ? 'timeout' : 'declined' }
}

// Payment key with your own provider account: create a link for the exact amount, text it, optionally wait for the payment.
async function startProviderPay(id, session, c, pre, ivrL) {
  const o = c.option, { chatId, num } = session
  session.phase = 'ivr_sms'
  let pay
  try { pay = await liveData.startPayment(chatId, o, { caller: session.from, to: num.phoneNumber, amount: pre ? pre.amount : o.amount, currency: (pre && pre.currency) || o.currency, note: pre?.note }) } catch (e) {
    log(`[Voice] IVR payment link failed for ${session.to}: ${e.message}`)
    require('./cloudivr-web/notify').push(chatId, `⚠️ A caller (${session.from}) pressed your payment key, but the link could not be created: ${e.friendly ? e.message : 'the payment provider did not answer.'}`, null, { kind: 'call' }).catch(() => {})
    return sayAndEnd(id, session, 'Sorry, we could not create your payment link right now. Please try again later. Goodbye.', ivrL)
  }
  const sent = await sendIvrText(chatId, { ...o, smsTexts: null, smsText: `${o.payNote || 'Pay securely here:'} ${pay.url}` }, session.from)
  if (sent.error) return stillOn(id, session) ? sayAndEnd(id, session, ivrL.textFailed, ivrL) : null
  log(`[Voice] IVR payment link for ${pay.amount} ${pay.currency} texted to ${session.from}${o.waitPaid ? ' — caller is waiting for confirmation' : ''}`)
  if (!o.waitPaid || !stillOn(id, session)) {
    liveData.watchPayment(pay.token)
    return stillOn(id, session) ? sayThenMenuOrEnd(id, session, o.message || ivrL.textSent, c, ivrL) : null
  }
  session.phase = 'ivr_pay_wait'
  session.payToken = pay.token
  const waiting = () => activeCalls[id] === session && session.phase === 'ivr_pay_wait' && session.payToken === pay.token
  await _telnyxApi.speakOnCall(id, `We have sent you a text with a payment link for ${pay.amount} ${pay.currency}. Stay on the line and we will confirm your payment, or hang up and pay later.`, 'female', ivrL.tts)
  setTimeout(() => { if (waiting()) _telnyxApi.playbackStart(id, HOLD_MUSIC_URL, { loop: 'infinity' }).catch(() => {}) }, 10000)
  liveData.watchPayment(pay.token, async () => { if (!waiting()) return; await _telnyxApi.playbackStop(id).catch(() => {}); await sayAndEnd(id, session, o.paidMessage || 'Thank you. Your payment was received. Goodbye.', ivrL) })
  setTimeout(async () => { if (!waiting()) return; await _telnyxApi.playbackStop(id).catch(() => {}); await sayAndEnd(id, session, 'We have not received the payment yet. You can still pay with the link we sent. Goodbye.', ivrL) }, IVR_PAY_WAIT_MS)
}

// IVR webhook key: best-effort POST to one of the owner's own https endpoints when a caller presses the key.
async function fireIvrWebhook(option, info) {
  return postIvrHook(option.url, { event: 'ivr_key', from: info.from, to: info.to, digit: info.digit, path: info.path || '', at: new Date().toISOString() })
}
// Owner-typed URL: https only, never into private/internal networks (checked again at connect time by safe-url).
async function postIvrHook(rawUrl, body) {
  const url = String(rawUrl || '').trim()
  const safeUrl = require('./safe-url')
  try {
    safeUrl.assertSendable(url)
    await require('axios').post(url, body, { timeout: 8000, maxContentLength: 64 * 1024, headers: { 'User-Agent': 'CloudIVR-Webhook/1' }, ...safeUrl.sendOptions() })
    log(`[Voice] IVR webhook delivered (${body.event})`)
  } catch (e) { log(`[Voice] IVR webhook failed (${body.event}): ${e.code || e.message}`) }
}

// IVR "send a text" key: the caller gets the owner's text from one of their eSIM / mobile texting numbers.
// Several versions (smsTexts) rotate: each caller gets the next one in turn.
async function pickIvrText(chatId, option) {
  const list = Array.isArray(option.smsTexts) ? option.smsTexts.filter(Boolean) : []
  if (list.length < 2 || !_db) return option.smsText
  const id = `${chatId}|${option.smsFrom}|${require('crypto').createHash('sha1').update(list.join('\u0000')).digest('hex').slice(0, 16)}`
  const r = await _db.collection('ivrSmsRotation').findOneAndUpdate({ _id: id }, { $inc: { n: 1 }, $set: { at: new Date() } }, { upsert: true, returnDocument: 'before' }).catch(() => null)
  const doc = r && 'value' in r ? r.value : r
  return list[(doc?.n || 0) % list.length]
}

async function sendIvrText(chatId, option, caller, number) {
  let text
  if (option.action === 'pay' && option.payVia === 'mollie') {
    try {
      const link = await require('./cloudivr-web/mollie').ivrPayLink({ chatId, amount: option.amount, currency: option.currency, description: option.description, payer: caller, phone: caller, smsFrom: option.smsFrom, inboundNumber: number })
      text = `${option.payNote || `${option.description || 'Payment'}: ${option.amount} ${option.currency}. Pay securely here:`} ${link.url}`
    } catch (e) {
      log(`[Voice] IVR payment link for ${caller} failed: ${e.message}`)
      require('./cloudivr-web/notify').push(chatId, `⚠️ A caller (${caller}) pressed your payment key, but the payment link couldn't be created: ${e.message}`, null, { kind: 'sms' }).catch(() => {})
      return { error: e.message }
    }
  } else text = await pickIvrText(chatId, option)
  const r = await require('./spenza.js').sendSms(chatId, option.smsFrom, caller, text).catch(e => ({ error: e.message }))
  log(`[Voice] IVR text to ${caller}: ${r.error ? 'failed — ' + r.error : 'sent'}`)
  if (r.error) require('./cloudivr-web/notify').push(chatId, `⚠️ A caller (${caller}) pressed a key for a text, but it wasn't sent: ${r.error}`, null, { kind: 'sms' }).catch(() => {})
  return r.error ? { error: r.error } : { ok: true }
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// SPEAK ENDED — After IVR/Voicemail greeting
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

// Upload the file: Telegram can't fetch some links itself (Infobip WAV via our proxy → "failed to get HTTP URL content").
async function sendRecordingAudio(chatId, url, caption, name) {
  const r = await require('axios').get(url, { responseType: 'arraybuffer', timeout: 30000, maxContentLength: 45 * 1024 * 1024 })
  const type = String(r.headers['content-type'] || 'audio/mpeg').split(';')[0]
  return _bot.sendAudio(chatId, Buffer.from(r.data), { caption, parse_mode: 'HTML' }, { filename: `${name}.${/wav/.test(type) ? 'wav' : 'mp3'}`, contentType: type })
}

async function handleSpeakEnded(payload) {
  const callControlId = payload.call_control_id
  if (activeBridgeTransfers[callControlId]?.announcing) { activeBridgeTransfers[callControlId].announcing = false; await handleBridgeTransferAnswered(payload); return }

  // Check if there's a pending hold-music transfer waiting for this speak to end
  const pending = pendingHoldTransfers[callControlId]
  if (pending) {
    delete pendingHoldTransfers[callControlId]
    if (isCallEnded(callControlId)) { log(`[Voice] Caller left ${callControlId} before the hold transfer to ${pending.forwardTo} — not dialing`); return }
    log(`[Voice] Hold announcement done for ${callControlId}, starting hold music + dialing ${pending.forwardTo}`)

    // Phase 2: Start hold music on the ORIGINAL call leg (caller hears music)
    // Music starts and the destination is dialed at the same time (no extra wait before ringing it).
    holdPlayback[callControlId] = _telnyxApi.playbackStart(callControlId, HOLD_MUSIC_URL, { loop: 'infinity' }).catch(e => log(`[Voice] Hold music on ${callControlId} failed: ${e.message}`)).finally(() => setTimeout(() => delete holdPlayback[callControlId], 60000))

    // Phase 2b: Create new outbound call to the transfer destination
    if ((pending.presentFrom && await dialBridgeLeg(callControlId, pending.forwardTo, pending.presentFrom, pending.via).catch(e => { log(`[Voice] Bridge leg showing caller ${pending.presentFrom} refused (${e.message}) — retrying with ${pending.fromNumber}`); return false })) || await dialBridgeLeg(callControlId, pending.forwardTo, pending.fromNumber)) {
      // dialed — answered → bridged; busy / no answer → handleBridgeTransferHangup (backup numbers, then hang up)
    } else {
      // Failed to create outbound call — fall back to regular transfer with tracking
      log(`[Voice] Failed to create outbound call to ${pending.forwardTo}, falling back to transfer`)
      await holdPlayback[callControlId]
      await _telnyxApi.playbackStop(callControlId).catch(() => {})
      // Track the fallback transfer for no-answer detection
      pendingNativeTransfers[callControlId] = {
        forwardTo: pending.forwardTo,
        fromNumber: pending.fromNumber,
        initiatedAt: Date.now(),
        connected: false,
      }
      const fallbackTimeout = setTimeout(() => {
        const transfer = pendingNativeTransfers[callControlId]
        if (transfer && !transfer.connected) {
          transfer.timedOut = true
          log(`[Voice] Fallback transfer timeout: ${pending.forwardTo} didn't answer in 35s`)
        }
      }, 35000)
      pendingNativeTransfers[callControlId]._timeout = fallbackTimeout
      await _telnyxApi.transferCall(callControlId, pending.forwardTo, pending.fromNumber)
    }
    return
  }

  const session = activeCalls[callControlId]
  if (!session) return

  // ── Race condition guard: skip if call already ended ──
  if (isCallEnded(callControlId)) return

  if (session.phase === 'off_hours') {
    await _telnyxApi.hangupCall(callControlId).catch(() => {})
    return
  }

  if (session.phase === 'ivr_say_route' && session.routeGo) return session.routeGo()

  if (session.phase === 'ivr_message') {
    session.phase = 'ivr_message_done'
    setTimeout(() => _telnyxApi.hangupCall(callControlId).catch(() => {}), 1000)
    return
  }

  if (session.phase === 'voicemail_greeting') {
    session.phase = 'voicemail_recording'
    log(`[Voice] Starting voicemail recording for ${session.num.phoneNumber}`)
    // Call recording ON: nobody answered, so that recording holds only the greeting — stop it (its file is dropped) so the
    // voicemail gets its own recording with the beep instead of a rejected second record_start.
    if (session.isRecording) {
      session._dropNextRecording = true
      await _telnyxApi.stopRecording(callControlId).catch(() => {})
    }
    await _telnyxApi.startRecording(callControlId, 'single', 'mp3', { playBeep: true }) // the greeting promises "the tone"

    setTimeout(async () => {
      const current = activeCalls[callControlId]
      if (current && current.phase === 'voicemail_recording') {
        await _telnyxApi.stopRecording(callControlId)
        await _telnyxApi.hangupCall(callControlId)
      }
    }, 60000)
  }
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// RECORDING SAVED — Deliver voicemail / call recording
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

async function handleRecordingSaved(payload) {
  const callControlId = payload.call_control_id
  const session = activeCalls[callControlId] || _endedRecordingSessions.get(callControlId)
  if (!session) return
  if (session._dropNextRecording) { session._dropNextRecording = false; return } // greeting-only call recording (see voicemail start)
  _endedRecordingSessions.delete(callControlId)

  const recordingUrl = payload.recording_urls?.mp3 || payload.public_recording_urls?.mp3 || payload.recording_urls?.wav
  const duration = payload.duration_secs || 0
  const { chatId, num, from, to } = session
  const time = new Date().toLocaleString()

  if (session.phase === 'bird_verify') {
    try {
      const axios = require('axios')
      const buf = Buffer.from((await axios.get(recordingUrl, { responseType: 'arraybuffer', timeout: 30000, maxContentLength: 25 * 1024 * 1024 })).data)
      log(`[Voice] Bird verification capture for ${to}: ${JSON.stringify(await birdVerify().captureFromRecording(to, buf))}`)
    } catch (e) { log(`[Voice] Bird verification capture failed for ${to}: ${e.message}`) }
    delete activeCalls[payload.call_control_id]
    return
  }

  if (session.phase === 'voicemail_recording') {
    log(`[Voice] Voicemail saved for ${to} from ${from}: ${recordingUrl}`)

    // Bird caller-ID verification call to one of our numbers → capture the spoken code instead of filing a voicemail.
    if (recordingUrl && _db && require('./bird').enabled()) {
      try {
        if (await birdVerify().isArmed(to)) {
          const axios = require('axios')
          const buf = Buffer.from((await axios.get(recordingUrl, { responseType: 'arraybuffer', timeout: 30000, maxContentLength: 25 * 1024 * 1024 })).data)
          const r = await birdVerify().captureFromRecording(to, buf)
          log(`[Voice] Bird verification capture for ${to}: ${JSON.stringify(r)}`)
          if (r.handled) return
        }
      } catch (e) { log(`[Voice] Bird verification capture failed for ${to}: ${e.message}`) }
    }

    // CloudIVR web accounts: keep the MP3 (Telnyx links expire), transcribe, inbox + email. Falls back to the bot path on error.
    if (recordingUrl && require('./cloudivr-web/notify.js').isWebChatId(chatId)) {
      try { await _webVoicemail()({ chatId, num, from, to, recordingUrl, duration, box: session.vmBox || null }); return } catch (e) { log(`[Voice] Web voicemail delivery failed, using default delivery: ${e.message}`) }
    }

    if (num.features?.voicemail?.forwardToTelegram && recordingUrl) {
      const caption = `🎙️ <b>New Voicemail</b>\n\n📞 To: ${formatPhone(to)}\n👤 From: ${formatPhone(from)}\n⏱️ Duration: ${formatDuration(duration)}\n🕐 ${time}`
      try {
        await sendRecordingAudio(chatId, recordingUrl, caption, 'voicemail')
      } catch (e) {
        log(`[Voice] Failed to send voicemail audio: ${e.message}`)
        _bot.sendMessage(chatId, caption + `\n\n🔗 <a href="${recordingUrl}">Listen</a>`, { parse_mode: 'HTML' }).catch(() => {})
      }
    }

    logEvent(to, from, 'voicemail', duration, recordingUrl)
    return
  }

  if (session.isRecording && recordingUrl) {
    log(`[Voice] Call recording saved for ${to} from ${from}: ${recordingUrl}`)
    const caption = `🔴 <b>Call Recording</b>\n\n📞 To: ${formatPhone(to)}\n👤 From: ${formatPhone(from)}\n⏱️ Duration: ${formatDuration(duration)}\n🕐 ${time}`
    try {
      await sendRecordingAudio(chatId, recordingUrl, caption, 'call-recording')
    } catch (e) {
      log(`[Voice] Failed to send recording audio: ${e.message}`)
      _bot.sendMessage(chatId, caption + `\n\n🔗 <a href="${recordingUrl}">Listen</a>`, { parse_mode: 'HTML' }).catch(() => {})
    }

    logEvent(to, from, 'call_recording', duration, recordingUrl)
  }
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// CALL HANGUP — Cleanup + REAL-TIME minute tracking
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

// A carrier declined the custom caller ID on the PSTN leg (SIP 403/603/607/608 before answer) while the SIP caller is
// still waiting → redial once from the user's own number and tell them why.
const CID_DECLINE_SIP = new Set(['403', '603', '607', '608'])
// Softphone / dialer calls ring up to 60 s (was 30 s: cut calls off before voicemail answered; the dialer saw "Decline").
const SIP_OUT_RING_SECS = 60
async function _retryDeclinedCid(payload) {
  if (!CID_DECLINE_SIP.has(String(payload.sip_hangup_cause || ''))) return false
  const n = (v) => String(v || '').replace(/[^+\d]/g, '')
  const to = n(payload.to), from = n(payload.from)
  const hit = Object.entries(activeCalls).find(([, s]) => s.phase === 'outbound_telnyx' && !s._cidRetried && s._pendingTransfer?.ownNumber &&
    (!payload.connection_id || !s._pendingTransfer.connectionId || s._pendingTransfer.connectionId === payload.connection_id) &&
    n(s._pendingTransfer.destination) === to && n(s._pendingTransfer.callerNumber) === from && n(s._pendingTransfer.ownNumber) !== from)
  if (!hit) return false
  const [aLeg, s] = hit
  const pt = s._pendingTransfer
  s._cidRetried = true
  log(`[Voice] Outbound SIP (Telnyx): carrier declined caller ID ${from} (SIP ${payload.sip_hangup_cause}) → ${to} — redialing from ${pt.ownNumber}`)
  _notifyCidRejected(s.chatId, from, pt.ownNumber, { via: 'sip', to: pt.destination, how: 'carrier', code: payload.sip_hangup_cause })
  pt.callerNumber = pt.ownNumber
  _markSelfPstnLeg(pt.connectionId, pt.destination, pt.ownNumber)
  await _telnyxApi.transferCall(aLeg, pt.destination, pt.ownNumber, { targetLegClientState: PSTN_LEG_STATE, timeoutSecs: SIP_OUT_RING_SECS })
    .catch(e => log(`[Voice] Outbound SIP (Telnyx): own-number redial failed — ${e.message}`))
  return true
}

async function handleCallHangup(payload) {
  const callControlId = payload.call_control_id
  const hangupCauseRaw = payload.hangup_cause || payload.sip_hangup_cause || 'unknown'
  const hangupSourceRaw = payload.hangup_source || 'unknown'
  
  // Mark as ended IMMEDIATELY to prevent race conditions with concurrent gather/speak events
  markCallEnded(callControlId)

  const session = activeCalls[callControlId]
  // Bird code call: nothing to bill; keep the session briefly for the recording that arrives after hang-up.
  if (session?.phase === 'bird_verify') { setTimeout(() => { delete activeCalls[callControlId] }, 120000); return }
  if (!session) {
    // ── Fix #5 FALLBACK: Deferred billing for auto-routed calls that bypassed real-time billing ──
    // This only fires if handleAutoRoutedRealTimeBilling failed to create a session (e.g., user lookup failed).
    // Normal auto-routed calls now have activeCalls sessions and are handled by the regular hangup flow above.
    const pendingBill = autoRoutedPendingBilling[callControlId]
    if (pendingBill) {
      delete autoRoutedPendingBilling[callControlId]
      const duration = payload.duration_secs || Math.floor((Date.now() - pendingBill.startedAt.getTime()) / 1000)
      const minutesBilled = duration > 0 ? Math.ceil(duration / 60) : 1 // 1-min minimum for outbound
      log(`[Voice] Fix #4: Deferred billing for auto-routed call ${callControlId}: ${pendingBill.fromClean} → ${pendingBill.destination}, ${duration}s (${minutesBilled} min), reason=${pendingBill.reason}`)
      try {
        // Look up user from SIP credential
        const lookupResult = await findNumberBySipUser(pendingBill.sipUsername, pendingBill.fromClean, null)
        if (lookupResult.chatId && lookupResult.num) {
          const { chatId, num } = lookupResult
          // Charge connection fee
          if (CALL_CONNECTION_FEE > 0 && _walletOf) {
            const feeResult = await smartWalletDeduct(_walletOf, chatId, CALL_CONNECTION_FEE, {
              type: 'connection_fee', callType: 'AutoRoute_Deferred',
              description: `Deferred conn fee: ${num.phoneNumber} → ${pendingBill.destination}`,
              destination: pendingBill.destination, phoneNumber: num.phoneNumber,
              callRef: `telnyx_${callControlId}_connfee`, // idempotent: separate from per-minute callRef
            })
            if (feeResult.success && !feeResult.idempotent) {
              const feeRef = _nanoid?.() || `connfee_autoroute_${Date.now()}`
              const feeStr = `$${CALL_CONNECTION_FEE.toFixed(2)}`
              if (_payments) set(_payments, feeRef, `ConnectionFee,AutoRoute_SIPOutbound,$${CALL_CONNECTION_FEE.toFixed(2)},${chatId},${num.phoneNumber},${pendingBill.destination},${new Date()}`)
              log(`[Voice] Fix #4: Connection fee charged (deferred): ${feeStr} for ${num.phoneNumber} → ${pendingBill.destination}`)
            }
          }
          // Charge per-minute billing
          const billingInfo = await billCallMinutesUnified(chatId, num.phoneNumber, minutesBilled, pendingBill.destination, 'AutoRoute_SIPOutbound', `telnyx_${callControlId}`)
          log(`[Voice] Fix #4: Auto-routed call billed: ${num.phoneNumber} → ${pendingBill.destination}, ${minutesBilled} min @ $${billingInfo.rate}, reason=${pendingBill.reason}`)
          // Notify user
          const rate = billingInfo.rate || getCallRate(pendingBill.destination)
          logEvent(num.phoneNumber, pendingBill.destination, 'outbound_sip', duration, null, null, { chatId: String(chatId), minutesBilled, planMinUsed: billingInfo.planMinUsed || 0, callControlId, autoRouted: true, charge: Math.round(((billingInfo.overageCharge || 0) + CALL_CONNECTION_FEE) * 100) / 100 })
          const lang = await _getUserLang(chatId)
          const msg = _trans('vs.sipCallEndedAutoRouted', lang, formatPhone(num.phoneNumber), formatPhone(pendingBill.destination), formatDuration(duration), minutesBilled, rate)
          if (msg) _bot?.sendMessage(chatId, msg, { parse_mode: 'HTML' }).catch(() => {})
        } else {
          log(`[Voice] Fix #4: Could not identify owner for auto-routed call — unbilled: ${pendingBill.sipUsername} → ${pendingBill.destination}`)
        }
      } catch (e) {
        log(`[Voice] Fix #4: Deferred billing error: ${e.message}`)
      }
      return
    }
    // Log hangup details even for untracked calls (helps debug SIP failures)
    if (await _retryDeclinedCid(payload).catch(e => { log(`[Voice] caller-ID decline retry error: ${e.message}`); return false })) return
    log(`[Voice] Hangup for untracked call ${callControlId}: cause=${hangupCauseRaw}, source=${hangupSourceRaw}, from=${payload.from}, to=${payload.to}, duration=${payload.duration_secs || 0}s`)
    return
  }

  // ── FIX: Mark call as dead for race condition prevention ──
  // If this call is in 'outbound_twilio_bridge' phase and hangup arrives BEFORE transfer completes,
  // mark it as dead so the transfer logic can detect and skip the transfer attempt.
  // This prevents "call is no longer active" errors and double billing.
  if (session.phase === 'outbound_twilio_bridge' && session.alive === true) {
    log(`[Voice] Call ${callControlId} hung up during transfer setup window — marking as dead to prevent transfer attempt`)
    session.alive = false
  }

  // ── CLEANUP SIP RING LEG ──
  // If the inbound caller hangs up while SIP device is still ringing,
  // we must hang up the outbound SIP ring leg so the WebRTC client stops ringing
  if (session.sipRingCallControlId) {
    const sipRingTransfer = activeBridgeTransfers[session.sipRingCallControlId]
    if (sipRingTransfer && sipRingTransfer.phase !== 'bridged') {
      log(`[Voice] Caller hung up during SIP ring — hanging up SIP ring leg ${session.sipRingCallControlId}`)
      await _telnyxApi.hangupCall(session.sipRingCallControlId).catch(() => {})
      delete activeBridgeTransfers[session.sipRingCallControlId]
      session._neverAnswered = true // missed while ringing → not billed
    }
  }

  // Caller hung up while the web app was ringing → drop the banner; it was a missed call.
  browserRing.removeByCcid(callControlId)
  if (session.phase === 'ringing_browser') { session.phase = 'missed'; session._neverAnswered = true } // never answered → never billed

  // Prevent duplicate hangup processing (Telnyx can fire multiple hangup events for transferred calls)
  if (session._hangupProcessed) return
  session._hangupProcessed = true

  const payloadDuration = payload.duration_secs || 0
  // Telnyx doesn't always include duration_secs for credential connection calls
  // Calculate from session start time as fallback
  const duration = session._neverAnswered ? 0 : payloadDuration > 0 ? payloadDuration : Math.floor((Date.now() - session.startedAt.getTime()) / 1000)
  const hangupCause = payload.hangup_cause || payload.sip_hangup_cause || 'unknown'
  const hangupSource = payload.hangup_source || 'unknown'
  const { chatId, num, from, to } = session
  const time = new Date().toLocaleString()

  // Ring group still ringing when the caller hung up → missed; stop the timer (the legs are hung up below).
  if (ringGroups[callControlId]) {
    clearTimeout(ringGroups[callControlId].timer)
    ringGroups[callControlId].done = true
    delete ringGroups[callControlId]
    if (session.phase === 'ring_group') session.phase = 'missed'
  }
  {
    const p = session.phase
    const outcome = p === 'bridged' || p === 'forwarding' || p === 'ivr_forward' ? 'forwarded' : p === 'missed' || p === 'answering' || p === 'ringing_sip' ? 'missed'
      : /^voicemail/.test(p) ? 'voicemail' : p === 'off_hours' ? 'off_hours' : String(p || '').startsWith('ivr') ? 'ivr' : 'answered'
    webEvents().emit(chatId, 'call.ended', { number: num.phoneNumber, from, to, direction: session.direction === 'outgoing' ? 'outbound' : 'inbound', duration, outcome, answeredBy: session.ringGroupAnsweredBy || null, callId: callControlId })
  }

  // Log hangup details for all calls (helps diagnose outbound drops)
  const isOutbound = session.direction === 'outgoing'
  if (isOutbound) {
    log(`[Voice] Outbound call hangup: ${from} → ${to}, duration=${duration}s, cause=${hangupCause}, source=${hangupSource}`)
  }

  // ── UNIFIED BILLING: plan minutes → overage at destination-based rate ──
  // ALL calls billed minimum 1 minute — answered or not, outbound or forwarded.
  // Inbound missed calls: no charge (receiver doesn't pay for missed inbound).
  const isForwarded = session.phase === 'forwarding' || session.phase === 'ivr_forward'
  const missedInbound = !isOutbound && session.phase === 'missed' // nobody took it: the caller only heard our "unavailable" message
  const minutesBilled = missedInbound ? 0 : duration > 0
    ? Math.ceil(duration / 60)
    : ((isOutbound || isForwarded) ? 1 : 0) // Outbound/Forwarded: 1-min minimum even if unanswered. Inbound: no charge if missed.

  // Determine if this is a Twilio bridge (call goes through both Telnyx SIP + Twilio PSTN)
  const isTwilioBridge = session.phase === 'outbound_twilio_bridge'

  // Determine destination for rate calculation
  const destination = isForwarded
    ? (num.features?.callForwarding?.forwardTo || from)
    : isOutbound ? to : from

  let billingInfo = { planMinUsed: 0, overageMin: 0, overageCharge: 0, rate: 0, used: 0, limit: 0 }
  if (minutesBilled > 0 && !session.isTestCall) {
    // Use callControlId as idempotency key so duplicate Telnyx hangup webhooks
    // (cross-pod or post-restart retries) cannot double-bill the same call.
    const callRef = `telnyx_${callControlId}`
    if (isTwilioBridge) {
      // ── DUAL-LEG BILLING: Telnyx SIP leg charge (Twilio PSTN leg billed separately via /twilio/voice-dial-status) ──
      const callType = 'Telnyx_SIP_Leg'
      billingInfo = await billCallMinutesUnified(chatId, num.phoneNumber, minutesBilled, destination, callType, callRef)
      log(`[Voice] Telnyx SIP leg billed: ${minutesBilled} min @ $${billingInfo.rate} for bridge call ${num.phoneNumber} → ${destination}`)
    } else {
      // Standard single-carrier billing
      const callType = isForwarded ? 'Forwarding' : isOutbound ? 'SIPOutbound' : 'Inbound'
      billingInfo = await billCallMinutesUnified(chatId, num.phoneNumber, minutesBilled, destination, callType, callRef)
    }
  } else if (session.isTestCall) {
    log(`[Voice] Skipping billing for test call (${duration}s) — free test call`)
    const connected = session.phase === 'bridged'
    require('./phone-test-routes').testCallEnded(session.testCredId, connected).catch(e => log(`[PhoneTest] testCallEnded error: ${e.message}`))
    if (connected) require('./phone-test-routes').askForReview(chatId, duration).catch(() => {})
  }

  // Clean up mid-call limit timer
  if (session._limitTimer) {
    clearInterval(session._limitTimer)
  }
  // ── Concurrency Guard: release this call's outbound fund reservation ──
  // The actual charges have now been applied (or force-settled as debt), so the
  // committed estimate must be freed for the user's next call.
  _releaseOutbound(chatId, callControlId)

  // Build plan usage line for notifications
  const remaining = billingInfo.limit > 0 ? Math.max(0, billingInfo.limit - billingInfo.used) : null
  const planLine = remaining !== null
    ? `📊 ${minutesBilled} min deducted · <b>${remaining}/${billingInfo.limit}</b> min remaining`
    : `📊 ${minutesBilled} min used`

  // Notify based on phase
  if (isForwarded) {
    const forwardTo = num.features?.callForwarding?.forwardTo || 'unknown'
    // Check if the forward/transfer actually connected
    const nativeTransfer = pendingNativeTransfers[callControlId]
    const transferConnected = nativeTransfer ? nativeTransfer.connected : (session.phase === 'bridged')
    if (nativeTransfer) {
      if (nativeTransfer._timeout) clearTimeout(nativeTransfer._timeout)
      delete pendingNativeTransfers[callControlId]
    }

    if (transferConnected) {
      const lang = await _getUserLang(chatId)
      const msg = _trans('t.vs_callForwarded', lang, formatPhone(to), formatPhone(forwardTo), formatPhone(from), formatDuration(duration), planLine, time) || `📞 <b>Call Forwarded</b>\n\n📞 ${formatPhone(to)} → 📲 ${formatPhone(forwardTo)}\n👤 ${formatPhone(from)}\n⏱️ ${formatDuration(duration)}\n${planLine}\n🕐 ${time}`
      _bot.sendMessage(chatId, msg, { parse_mode: 'HTML' }).catch(() => {})
    } else {
      const lang2 = await _getUserLang(chatId)
      const msg = _trans('t.vs_forwardFailed', lang2, formatPhone(to), formatPhone(forwardTo), formatPhone(from), time) || `📞 <b>Forward — No Answer</b>\n\n📞 ${formatPhone(to)} → 📲 ${formatPhone(forwardTo)}\n👤 ${formatPhone(from)}\n🕐 ${time}`
      const tip = (num.features?.callForwarding?.backups || []).length ? '' : `\n\n${BACKUP_TIP[lang2] || BACKUP_TIP.en}`
      _bot.sendMessage(chatId, msg + tip, { parse_mode: 'HTML' }).catch(() => {})
    }
    logEvent(to, from, transferConnected ? 'forwarded' : 'forward_failed', duration)
  } else if (isOutbound) {
    // Check if there was a native transfer that failed to connect (SIP → Twilio bridge)
    const nativeTransfer = pendingNativeTransfers[callControlId]
    if (nativeTransfer) {
      if (nativeTransfer._timeout) clearTimeout(nativeTransfer._timeout)
      if (!nativeTransfer.connected) {
        const msg = `📞 <b>SIP Call — Transfer No Answer</b>\n\n📞 From: ${formatPhone(from)}\n📲 To: ${formatPhone(to)}\n📲 Transfer to ${formatPhone(nativeTransfer.forwardTo)} didn't connect\n🕐 ${time}`
        _bot?.sendMessage(chatId, msg, { parse_mode: 'HTML' }).catch(() => {})
      } else {
        const msg = `📞 <b>SIP Call Ended</b>\n\n📞 From: ${formatPhone(from)}\n📲 To: ${formatPhone(to)}\n⏱️ ${formatDuration(duration)}\n${planLine}\n🕐 ${time}`
        _bot?.sendMessage(chatId, msg, { parse_mode: 'HTML' }).catch(() => {})
      }
      delete pendingNativeTransfers[callControlId]
    } else if (session.isTestCall) {
      const msg = `📞 <b>Free Test Call Ended</b>\n\n📞 From: ${formatPhone(from)}\n📲 To: ${formatPhone(to)}\n⏱️ ${formatDuration(duration)}\n🆓 Free test call — no charges\n🕐 ${time}`
      _bot?.sendMessage(chatId, msg, { parse_mode: 'HTML' }).catch(() => {})
    } else {
      const hangupInfo = hangupCause !== 'unknown' ? `\n🔍 Cause: ${hangupCause}` : ''
      const msg = `📞 <b>SIP Call Ended</b>\n\n📞 From: ${formatPhone(from)}\n📲 To: ${formatPhone(to)}\n⏱️ ${formatDuration(duration)}\n${planLine}${hangupInfo}\n🕐 ${time}`
      _bot?.sendMessage(chatId, msg, { parse_mode: 'HTML' }).catch(() => {})
    }
    logEvent(from, to, 'outbound_sip', duration, null, null, { chatId: String(chatId), minutesBilled, planMinUsed: billingInfo.planMinUsed || 0, callControlId, charge: session.isTestCall ? 0 : Math.round(((billingInfo.overageCharge || 0) + CALL_CONNECTION_FEE) * 100) / 100, ...(num.mobileLine ? { esim: num.mobileLine } : {}) })
  } else if (session.phase === 'missed' || session.phase === 'answering') {
    const langMissed = await _getUserLang(chatId)
    const msg = _trans('t.vs_missedCall', langMissed, formatPhone(to), formatPhone(from), time) || `📞 <b>Missed Call</b>\n\n📞 To: ${formatPhone(to)}\n👤 From: ${formatPhone(from)}\n🕐 ${time}`
    _bot.sendMessage(chatId, msg, { parse_mode: 'HTML' }).catch(() => {})
    logEvent(to, from, 'missed', 0)
    require('./cloudivr-web/missed-textback').onMissed({ chatId, num, from }).catch(e => log(`[TextBack] ${e.message}`))
  } else if (session.phase === 'bridged' && session.ringGroupAnsweredBy) {
    logEvent(to, from, 'forwarded', duration, null, session.ringGroupAnsweredBy)
  } else if (session.phase === 'voicemail_recording' || session.phase === 'voicemail_greeting') {
    // Voicemail call — billing already happened above; send notification with plan usage
    const overageLine = billingInfo.overageCharge > 0
      ? `\n💰 Overage: $${billingInfo.overageCharge.toFixed(2)}`
      : ''
    const msg = `🎤 <b>Voicemail Call Ended</b>\n\n📞 To: ${formatPhone(to)}\n👤 From: ${formatPhone(from)}\n⏱️ ${formatDuration(duration)}\n${planLine}${overageLine}\n🕐 ${time}`
    _bot?.sendMessage(chatId, msg, { parse_mode: 'HTML' }).catch(() => {})
  }

  // Cleanup any bridge transfer legs tied to this call (e.g., caller hung up during hold music)
  for (const [transferLegId, transfer] of Object.entries(activeBridgeTransfers)) {
    if (transfer.originalCallControlId === callControlId) {
      log(`[Voice] Inbound leg hung up — cancelling bridge transfer leg ${transferLegId} to ${transfer.forwardTo}`)
      await _telnyxApi.hangupCall(transferLegId).catch(() => {})
      delete activeBridgeTransfers[transferLegId]
    }
  }

  // Cleanup any pending hold transfers that never completed
  delete pendingHoldTransfers[callControlId]

  // Cleanup any pending native transfers
  const remainingNativeTransfer = pendingNativeTransfers[callControlId]
  if (remainingNativeTransfer) {
    if (remainingNativeTransfer._timeout) clearTimeout(remainingNativeTransfer._timeout)
    delete pendingNativeTransfers[callControlId]
  }

  // Cleanup
  if (session.phase === 'voicemail_recording' || session.isRecording) {
    _endedRecordingSessions.set(callControlId, session)
    setTimeout(() => _endedRecordingSessions.delete(callControlId), ENDED_RECORDING_TTL_MS).unref?.()
  }
  delete activeCalls[callControlId]
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// HELPERS
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

async function findNumberOwner(phoneNumber) {
  try {
    const clean = phoneNumber.replace(/[^+\d]/g, '')
    const allUsers = await _phoneNumbersOf.find({}).toArray()
    for (const user of allUsers) {
      const numbers = user.val?.numbers || []
      for (const num of numbers) {
        if (num.phoneNumber?.replace(/[^+\d]/g, '') === clean && (num.status === 'active' || num.status === 'suspended')) {
          return { chatId: user._id, num, numbers }
        }
      }
    }
    return {}
  } catch (e) {
    log(`[Voice] findNumberOwner error: ${e.message}`)
    return {}
  }
}

async function notifyUser(chatId, num, type, session, extra = {}) {
  const time = new Date().toLocaleString()
  const lang = await _getUserLang(chatId)
  let msg = ''
  if (type === 'missed') {
    msg = _trans('t.vs_missedCall', lang, formatPhone(session.to), formatPhone(session.from), time) || `📞 <b>Missed Call</b>\n\n📞 To: ${formatPhone(session.to)}\n👤 From: ${formatPhone(session.from)}\n🕐 ${time}`
  } else if (type === 'ivr_forward') {
    msg = _trans('t.vs_ivrCallRouted', lang, formatPhone(session.to), formatPhone(session.from), extra.digit, formatPhone(extra.forwardTo), time) || `📞 <b>IVR Call Routed</b>\n\n📞 To: ${formatPhone(session.to)}\n👤 From: ${formatPhone(session.from)}\nPressed: <b>${extra.digit}</b> → Forwarded to ${formatPhone(extra.forwardTo)}\n🕐 ${time}`
  } else if (type === 'ivr_message') {
    msg = _trans('t.vs_ivrCall', lang, formatPhone(session.to), formatPhone(session.from), extra.digit, time) || `📞 <b>IVR Call</b>\n\n📞 To: ${formatPhone(session.to)}\n👤 From: ${formatPhone(session.from)}\nPressed: <b>${extra.digit}</b> → Played message\n🕐 ${time}`
  } else if (type === 'ivr_queue_callback') {
    msg = `📞 <b>Call back requested</b>\n\n👤 ${formatPhone(session.from)} was waiting in your queue on ${formatPhone(session.to)} and asked to be called back.\n🕐 ${time}`
  } else if (type === 'ivr_queue_overflow') {
    msg = `📞 <b>Queue — nobody answered</b>\n\n📞 To: ${formatPhone(session.to)}\n👤 From: ${formatPhone(session.from)}\nThe caller waited and was sent to your overflow.\n🕐 ${time}`
  } else if (type === 'ivr_webhook') {
    msg = `📞 <b>IVR Call</b>\n\n📞 To: ${formatPhone(session.to)}\n👤 From: ${formatPhone(session.from)}\nPressed: <b>${extra.digit}</b> → Called your webhook\n🕐 ${time}`
  }
  if (msg) _bot.sendMessage(chatId, msg, { parse_mode: 'HTML' }).catch(() => {})
}

function logEvent(to, from, type, duration, recordingUrl, forwardTo, extra) {
  if (!_phoneLogs) return
  _phoneLogs.insertOne({
    phoneNumber: to,
    from,
    type,
    duration: duration || 0,
    recordingUrl: recordingUrl || null,
    ...(forwardTo ? { forwardTo } : {}),
    ...(extra || {}),
    timestamp: new Date().toISOString(),
  }).catch(e => log(`[Voice] Log error: ${e.message}`))
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// IVR ANALYTICS
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

function trackIvrAnalytics(phoneNumber, chatId, callerFrom, digit, action) {
  if (!_ivrAnalytics) return
  _ivrAnalytics.insertOne({
    phoneNumber,
    chatId,
    callerFrom,
    digit,
    action,
    timestamp: new Date().toISOString(),
  }).catch(e => log(`[Voice] IVR analytics log error: ${e.message}`))
}

async function getIvrAnalytics(phoneNumber, days = 30) {
  if (!_ivrAnalytics) return { totalCalls: 0, optionBreakdown: [], topOption: null, recentCalls: [] }
  try {
    const since = new Date()
    since.setDate(since.getDate() - days)
    const sinceStr = since.toISOString()

    const all = await _ivrAnalytics.find({
      phoneNumber,
      timestamp: { $gte: sinceStr },
    }).sort({ timestamp: -1 }).toArray()

    const totalCalls = all.length

    const digitCounts = {}
    for (const entry of all) {
      const d = entry.digit || '?'
      digitCounts[d] = (digitCounts[d] || 0) + 1
    }

    const optionBreakdown = Object.entries(digitCounts)
      .map(([digit, count]) => ({ digit, count, percent: totalCalls > 0 ? Math.round((count / totalCalls) * 100) : 0 }))
      .sort((a, b) => b.count - a.count)

    const topOption = optionBreakdown.length > 0 ? optionBreakdown[0] : null

    const recentCalls = all.slice(0, 5).map(e => ({
      from: e.callerFrom,
      digit: e.digit,
      action: e.action,
      time: e.timestamp,
    }))

    return { totalCalls, optionBreakdown, topOption, recentCalls }
  } catch (e) {
    log(`[Voice] IVR analytics query error: ${e.message}`)
    return { totalCalls: 0, optionBreakdown: [], topOption: null, recentCalls: [] }
  }
}

// ── Outbound MENU analytics (Phase 2 parity) — track which menu keys callers press
// on outbound calls, mirroring inbound trackIvrAnalytics but tagged direction:'outbound'.
function recordOutboundMenuPress({ callerId, chatId, targetNumber, digit, action, campaignId } = {}) {
  if (!_ivrAnalytics) return
  _ivrAnalytics.insertOne({
    phoneNumber: callerId || null,
    chatId: chatId || null,
    callerFrom: targetNumber || null,
    digit,
    action,
    direction: 'outbound',
    campaignId: campaignId || null,
    timestamp: new Date().toISOString(),
  }).catch(e => log(`[Voice] Outbound menu analytics log error: ${e.message}`))
}

async function getOutboundMenuAnalytics(chatId, days = 30) {
  if (!_ivrAnalytics) return { totalPresses: 0, keyBreakdown: [], topKey: null, recent: [] }
  try {
    const since = new Date()
    since.setDate(since.getDate() - days)
    const sinceStr = since.toISOString()
    const all = await _ivrAnalytics.find({ chatId, direction: 'outbound', timestamp: { $gte: sinceStr } }).sort({ timestamp: -1 }).toArray()
    const total = all.length
    const counts = {}
    for (const e of all) {
      const key = `${e.digit || '?'}`
      if (!counts[key]) counts[key] = { count: 0, action: e.action }
      counts[key].count++
    }
    const keyBreakdown = Object.entries(counts)
      .map(([digit, v]) => ({ digit, action: v.action, count: v.count, percent: total ? Math.round((v.count / total) * 100) : 0 }))
      .sort((a, b) => b.count - a.count)
    const topKey = keyBreakdown[0] || null
    const recent = all.slice(0, 5).map(e => ({ to: e.callerFrom, digit: e.digit, action: e.action, time: e.timestamp }))
    return { totalPresses: total, keyBreakdown, topKey, recent }
  } catch (e) {
    log(`[Voice] Outbound menu analytics query error: ${e.message}`)
    return { totalPresses: 0, keyBreakdown: [], topKey: null, recent: [] }
  }
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// OUTBOUND IVR CALL — Place automated IVR calls
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
const ivrOutbound = require('./ivr-outbound.js')

/**
 * Initiate an outbound IVR call via Telnyx
 * @param {object} params - Call parameters from bot flow
 * @returns {{ callControlId, error }}
 */
// Caller ID on the leg a key press connects to (a verified "Show as" number for Call me first / text callbacks).
const legFrom = (s) => s.transferCallerId || s.callerId

// One update per step of a CRM API call (ringing / answered / connected / completed) → apiCalls + the account webhook.
function apiStep(session, step, data) {
  if (!session?.api) return
  session._apiSteps = session._apiSteps || new Set()
  if (session._apiSteps.has(step)) return
  session._apiSteps.add(step)
  require('./cloudivr-web/crm-api').onEvent(session.api, step, data).catch(e => log(`[CrmApi] ${step}: ${e.message}`))
}

async function initiateOutboundIvrCall(params) {
  if (!params.campaignId) require('./scam-watch').watch({ chatId: params.chatId, where: params.isTrial ? 'Free trial IVR call' : 'Quick IVR call', data: { greetingText: params.greetingText, templateName: params.templateName, placeholderValues: params.placeholderValues, menu: params.menu, otpConfirmMsg: params.otpConfirmMsg, otpRejectMsg: params.otpRejectMsg } })
  // Spam watch: a caught call is dialed as usual (alert only) or waits for the admin when the hold switch is on.
  if (!params.campaignId && !params._cwOk) { const waiting = await require('./call-watch').quickIvr(params); if (waiting) return waiting }
  const { chatId, callerId, displayCallerId: _askedCid, transferCallerId, targetNumber, ivrNumber, menu, audioUrl, greetingText, activeKeys, stopKey, templateName, placeholderValues, voiceName, isTrial, holdMusic, campaignId, leadIndex, bulkMode, ivrMode, otpLength, otpMaxAttempts, otpConfirmMsg, otpRejectMsg, voicemailAudioUrl, connectOnAnswer, machinePolicy, api, noPress, onVoicemail, leadName, leadEmail, leadFax, campaignName } = params
  // Custom caller IDs (trial or paid) only while the admin switch is on; otherwise the system / line number shows.
  const displayCallerId = require('./cloudivr-web/caller-ids').enabled() ? _askedCid : null
  // Backup transfer numbers, tried in order when the transfer number is busy or doesn't answer.
  const transferBackups = ivrNumber ? [...new Set((params.transferBackups || []).map(n => String(n || '').replace(/[^+\d]/g, '')))]
    .filter(n => /^\+[1-9]\d{7,14}$/.test(n) && n !== ivrNumber && !dialGuard.classifyDial(n).blocked).slice(0, 4) : []

  // ── Block satellite / premium-rate destinations (target + transfer leg) ──
  for (const dest of [targetNumber, ivrNumber].filter(Boolean)) {
    if (dialGuard.classifyDial(dest).blocked) {
      return { error: `❌ ${dest} is a restricted premium/satellite destination and cannot be dialed. Contact support if you believe this is an error.` }
    }
  }

  // ── Wallet balance check (skip for trial calls) ──
  // Outbound IVR always charges wallet at flat IVR rate (plan minutes are for inbound only)
  if (!isTrial && _walletOf) {
    try {
      const { chatId: ownerId } = await findNumberOwner(callerId)
      if (ownerId) {
        const { usdBal } = await getBalance(_walletOf, ownerId)
        // Require at least 1 min at the ACTUAL rate for the leg(s) — international IVR legs
        // cost $0.50/min (policy 2026-08-07), not the flat $0.15. Use the max across the
        // primary target + transfer leg so an intl call can't start under-funded.
        const startRate = Math.max(getIvrCallRate(targetNumber), ivrNumber ? getIvrCallRate(ivrNumber) : 0)
        if (usdBal < startRate) {
          return { error: `Insufficient wallet balance ($${usdBal.toFixed(2)}). This ${campaignId ? 'Bulk' : 'Quick'} IVR call costs $${startRate.toFixed(2)}/min from wallet. Top up your wallet.` }
        }
        log(`[OutboundIVR] Wallet check passed: $${usdBal.toFixed(2)} (IVR rate: $${startRate}/min)`)
      }
    } catch (e) {
      log(`[OutboundIVR] Wallet check error: ${e.message}`)
    }
  }

  // ── TWILIO PATH: Use Twilio REST API + TwiML endpoints ──
  const provider = params.provider || 'telnyx'
  if (provider === 'twilio' && _twilioService) {
    // Reversible guard: while Twilio is disabled (account suspended), don't attempt a
    // Twilio call (which would 401). Show a friendly "being upgraded" message instead.
    if (!isTwilioEnabled()) {
      log(`[OutboundIVR] Twilio disabled (TWILIO_ENABLED=false) — returning friendly upgrade notice for ${params.callerId}`)
      return { error: '⚠️ This number is being upgraded to our new calling network, so calls from it are paused for a short while. We\'re moving it over — please try again later or tap 💬 Support.' }
    }
    // ── TRIAL CALLS: Use main Twilio account (trial number lives on main account) ──
    if (isTrial) {
      log(`[OutboundIVR] Trial call via Twilio main account: ${callerId} → ${targetNumber}`)
      const crypto = require('crypto')
      const sessionId = crypto.randomUUID()
      twilioIvrSessions[sessionId] = {
        chatId,
        callerId,
        targetNumber,
        ivrNumber,
        audioUrl,
        activeKeys: activeKeys || ['1'], stopKey: stopKey || null,
        menu: menu || null,
        obPath: null,
        templateName: templateName || 'Custom',
        placeholderValues: placeholderValues || {},
        voiceName: voiceName || 'Rachel',
        isTrial: true,
        holdMusic: holdMusic || false,
        bulkMode: null,
        campaignId: null,
        leadIndex: null,
        phase: 'initiated',
        digitPressed: null,
        startTime: Date.now(),
        // OTP Collection fields
        ivrMode: ivrMode || 'transfer',
        otpLength: otpLength || 6,
        otpMaxAttempts: otpMaxAttempts || 3,
        otpAttempt: 0,
        otpDigits: null,
        otpStatus: null,
        otpHoldStartedAt: null,
        otpConfirmMsg: params.otpConfirmMsg || null,
        otpRejectMsg: params.otpRejectMsg || null,
        answeredBy: null,
      }

      const twimlUrl = `${_selfUrl}/twilio/single-ivr?sessionId=${encodeURIComponent(sessionId)}`
      const statusUrl = `${_selfUrl}/twilio/single-ivr-status?sessionId=${encodeURIComponent(sessionId)}`

      const result = await _twilioService.makeTrialOutboundCall(
        callerId, targetNumber, twimlUrl,
        {
          statusCallback: statusUrl,
          statusCallbackEvent: ['initiated', 'ringing', 'answered', 'completed'],
          timeout: 30,
          machineDetection: 'Enable',
        }
      )

      if (result.error) {
        delete twilioIvrSessions[sessionId]
        return { error: result.error }
      }

      twilioIvrSessions[sessionId].callSid = result.callSid
      log(`[OutboundIVR] Trial Twilio call initiated: ${result.callSid} ${callerId} → ${targetNumber} (sessionId: ${sessionId})`)
      return { callSid: result.callSid, sessionId, provider: 'twilio' }
    }

    // ━━━ SECURITY: Block non-trial Twilio calls without sub-account credentials ━━━
    if (!params.twilioSubAccountSid || !params.twilioSubAccountToken) {
      log(`[OutboundIVR] SECURITY BLOCK: Twilio call rejected — missing sub-account credentials for chatId ${chatId}`)
      return { error: 'This number cannot place calls right now. Please contact support.' }
    }
    const crypto = require('crypto')
    const sessionId = crypto.randomUUID()
    twilioIvrSessions[sessionId] = {
      chatId,
      callerId,
      targetNumber,
      ivrNumber,
      audioUrl,
      activeKeys: activeKeys || ['1'], stopKey: stopKey || null,
      menu: menu || null,
      obPath: null,
      templateName: templateName || 'Custom',
      placeholderValues: placeholderValues || {},
      voiceName: voiceName || 'Rachel',
      isTrial: isTrial || false,
      holdMusic: holdMusic || false,
      bulkMode: bulkMode || null,
      campaignId: campaignId || null,
      leadIndex: leadIndex != null ? leadIndex : null,
      phase: 'initiated',
      digitPressed: null,
      startTime: Date.now(),
      // OTP Collection fields
      ivrMode: ivrMode || 'transfer',
      otpLength: otpLength || 6,
      otpMaxAttempts: otpMaxAttempts || 3,
      otpAttempt: 0,
      otpDigits: null,
      otpStatus: null,
      otpHoldStartedAt: null,
      otpConfirmMsg: params.otpConfirmMsg || null,
      otpRejectMsg: params.otpRejectMsg || null,
      answeredBy: null,
    }

    const twimlUrl = `${_selfUrl}/twilio/single-ivr?sessionId=${encodeURIComponent(sessionId)}`
    const statusUrl = `${_selfUrl}/twilio/single-ivr-status?sessionId=${encodeURIComponent(sessionId)}`

    const result = await _twilioService.makeOutboundCall(
      callerId, targetNumber, twimlUrl,
      params.twilioSubAccountSid || null,
      params.twilioSubAccountToken || null,
      {
        statusCallback: statusUrl,
        statusCallbackEvent: ['initiated', 'ringing', 'answered', 'completed'],
        timeout: 30,
        machineDetection: 'Enable',
      }
    )

    // ── Persist rotated sub-token back to DB (self-heal, added 2026-08-01) ──
    // makeOutboundCall now returns liveToken + tokenRotated when it self-heals via
    // the master account. We atomically cache it on the caller number so subsequent
    // calls skip the master-account round-trip. See voice-service.js Twilio branch.
    if (result.tokenRotated && result.liveToken && chatId && callerId && _phoneNumbersOf) {
      try {
        await require('./live-number').updateLive(_phoneNumbersOf, chatId, callerId,
          { $set: {
              'val.numbers.$.twilioSubAccountToken': result.liveToken,
              'val.twilioSubAccountToken': result.liveToken,
          } }
        )
        log(`[OutboundIVR] ✓ Persisted rotated Twilio sub-token for ${callerId} (chatId=${chatId})`)
      } catch (e) {
        log(`[OutboundIVR] Failed to persist rotated sub-token: ${e.message}`)
      }
    }

    if (result.error) {
      delete twilioIvrSessions[sessionId]
      return { error: result.error, transientAuth: !!result.transientAuth, subAccountStatus: result.subAccountStatus }
    }

    twilioIvrSessions[sessionId].callSid = result.callSid
    log(`[OutboundIVR] Twilio call initiated: ${result.callSid} ${callerId} → ${targetNumber} (sessionId: ${sessionId})`)
    return { callSid: result.callSid, sessionId, provider: 'twilio' }
  }

  // ── TELNYX PATH (default): Use Telnyx Call Control API ──
  // Pass LaML callback URLs to the wrapped API for SignalWire REST fallback when RELAY is offline.
  const swRestSessionId = require('crypto').randomUUID()
  const webhookUrl = `${_selfUrl}/telnyx/voice-webhook`
  // Voicemail drop needs the end of the mailbox greeting (call.machine.greeting.ended) so the message records cleanly.
  // CRM API connect-on-answer that skips voicemail: machine detection first, so only live people are connected.
  const amdOpts = voicemailAudioUrl || vmSpoken(onVoicemail) ? { answering_machine_detection: VM_AMD_MODE } : (connectOnAnswer && machinePolicy !== 'connect') || onVoicemail ? { answering_machine_detection: 'detect' } : {}
  // Provide LaML callback URLs for the SignalWire REST fallback in the wrapper
  amdOpts._campaign = !!campaignId
  amdOpts._swRestCallbackUrl = `${_selfUrl}/twilio/single-ivr?sessionId=${encodeURIComponent(swRestSessionId)}`
  amdOpts._swRestStatusUrl = `${_selfUrl}/twilio/single-ivr-status?sessionId=${encodeURIComponent(swRestSessionId)}`
  // Pre-create the TwiML session in case SignalWire REST is used (cleaned up if unused)
  twilioIvrSessions[swRestSessionId] = {
    chatId, callerId, targetNumber, ivrNumber,
    audioUrl, activeKeys: activeKeys || ['1'], stopKey: stopKey || null, menu: menu || null,
    obPath: null, templateName: templateName || 'Custom',
    placeholderValues: placeholderValues || {}, voiceName: voiceName || 'Rachel',
    isTrial: isTrial || false, holdMusic: holdMusic || false,
    bulkMode: bulkMode || null, campaignId: campaignId || null,
    leadIndex: leadIndex != null ? leadIndex : null,
    phase: 'initiated', digitPressed: null, startTime: Date.now(),
    ivrMode: ivrMode || 'transfer', otpLength: otpLength || 6,
    otpMaxAttempts: otpMaxAttempts || 3, otpAttempt: 0,
    otpDigits: null, otpStatus: null, otpHoldStartedAt: null,
    otpConfirmMsg: params.otpConfirmMsg || null, otpRejectMsg: params.otpRejectMsg || null,
    answeredBy: null,
  }
  // A "show as" number refused as unverified in the last 24 h is skipped: dial straight from the customer's own number.
  const skipCid = displayCallerId && (await cidRefusedRecently(displayCallerId) || !(await _cidPresentable(displayCallerId)))
  if (skipCid) log(`[OutboundIVR] ${displayCallerId} can't be shown right now — calling from ${callerId}`)
  // When using a custom (unowned) caller ID, route through MultiTEL trunk via Asterisk instead of Telnyx.
  const useMultitel = displayCallerId && !skipCid && params.provider === 'multitel'
  let result
  if (useMultitel) {
    // Route through Asterisk ARI → MultiTEL trunk with the custom caller ID
    const trunk = process.env.CALLER_ID_PASSTHROUGH_TRUNK || 'multitel-out'
    try {
      result = await require('./callengine').originate(
        { connection: null, session: `ivr-${require('crypto').randomBytes(4).toString('hex')}`, ownFrom: callerId },
        displayCallerId, targetNumber, 45, trunk
      )
      if (result?.error || result?.ended) {
        result = { error: result?.error || `MultiTEL call to ${targetNumber} failed`, callControlId: null }
      } else {
        result = { callControlId: result?.id || `mt-${Date.now()}`, _provider: 'multitel' }
      }
    } catch (e) {
      log(`[OutboundIVR] MultiTEL originate failed: ${e.message} — no fallback (Telnyx account blocked)`)
      result = { error: `Call failed: ${e.message}`, callControlId: null }
    }
  } else {
    result = await _telnyxApi.createOutboundCall(skipCid ? callerId : (displayCallerId || callerId), targetNumber, webhookUrl, undefined, amdOpts)
  }
  // If the call went through SignalWire REST, finalize the pre-created session
  if (!result.error && result._provider === 'signalwire-rest') {
    twilioIvrSessions[swRestSessionId].callSid = result.sid || result.callControlId
    if (result.callerSwapped) twilioIvrSessions[swRestSessionId].callerId = result.callerSwapped.used
    log(`[OutboundIVR] SignalWire REST call initiated: ${result.sid || result.callControlId} ${callerId} → ${targetNumber} (sessionId: ${swRestSessionId})`)
    return { callControlId: result.callControlId, sessionId: swRestSessionId, provider: 'signalwire-rest', callerUsed: result.callerSwapped?.used || undefined }
  }
  // Not used by SignalWire REST — clean up pre-created session and REST callback URLs
  delete twilioIvrSessions[swRestSessionId]
  delete amdOpts._swRestCallbackUrl
  delete amdOpts._swRestStatusUrl
  const badDest = (r) => r?.error && (/D50|valid LRN|destination number is invalid|unallocated|D35\b/i.test(String(r.error)) || /^D(50|35)$/.test(String(r.code || '')))
  if (skipCid) {
    if (!result.error) result.callerIdRejected = true
    if (!bulkMode) _notifyCidRejected(chatId, displayCallerId, callerId, { via: 'ivr', to: targetNumber, how: useMultitel ? 'multitel' : 'telnyx', skipped: true })
  } else if (displayCallerId && result.error && !badDest(result) && !_telnyxApi.isLineLimitError?.(result)) {
    // Carrier refused the custom caller ID — place the call from the user's own number instead.
    log(`[OutboundIVR] custom caller ID ${displayCallerId} refused (${result.error}) — retrying from ${callerId}`)
    if (CID_UNVERIFIED.test(String(result.error)) || String(result.code || '') === 'D51') await markCidRefused(displayCallerId, result.error)
    // Bulk campaigns: no message while the campaign runs — the final report lists refused caller IDs.
    if (bulkMode) require('./cloudivr-web/caller-ids').logDecline(chatId, displayCallerId, 'bulk', targetNumber, useMultitel ? 'multitel' : 'telnyx')
    else _notifyCidRejected(chatId, displayCallerId, callerId, { via: 'ivr', to: targetNumber, how: useMultitel ? 'multitel' : 'telnyx' })
    // Retry from the user's own number on the normal route (Bird, or whichever trunk failover says is up) — not MultiTEL again.
    result = await _telnyxApi.createOutboundCall(callerId, targetNumber, webhookUrl, undefined, amdOpts)
    if (!result.error) result.callerIdRejected = true
  } else if (displayCallerId) require('./cloudivr-web/caller-ids').logUse(chatId, displayCallerId, bulkMode ? 'bulk' : 'ivr', targetNumber)
  if (badDest(result)) {
    log(`[OutboundIVR] Carrier rejected ${targetNumber} as not in service: ${result.error}`)
    result = { ...result, error: `${targetNumber} isn’t an in-service number, so the call couldn’t go through. Nothing was charged — check the number and try again.`, invalidNumber: true }
  }
  if (!result.error && !result.callerIdRejected && !isTrial && !campaignId) require('./cloudivr-web/caller-ids').rememberLast(chatId, callerId, displayCallerId || transferCallerId || null)

  if (result.error) {
    return { error: result.error, lineLimit: _telnyxApi.isLineLimitError?.(result) || false, invalidNumber: !!result.invalidNumber }
  }

  // Store outbound IVR session
  outboundIvrCalls[result.callControlId] = {
    chatId,
    callerId,
    displayCallerId: displayCallerId || null,
    transferCallerId: transferCallerId || null,
    targetNumber,
    ivrNumber,
    audioUrl,
    greetingText: greetingText || null, // spoken greeting when there is no audio file (CloudIVR demo line)
    activeKeys: activeKeys || ['1'], stopKey: stopKey || null,
    menu: menu || null,
    obPath: null,
    templateName: templateName || 'Custom',
    placeholderValues: placeholderValues || {},
    voiceName: voiceName || 'Rachel',
    isTrial: isTrial || false,
    holdMusic: holdMusic || false,
    transferBackups: transferBackups.length ? transferBackups : null,
    transferBackupsAll: transferBackups.length ? [...transferBackups] : null, // untouched copy (transferBackups is consumed while dialing) — for Redial
    phase: 'initiated',
    digitPressed: null,
    startTime: Date.now(),
    // Bulk campaign fields
    campaignId: campaignId || null,
    leadIndex: leadIndex != null ? leadIndex : null,
    bulkMode: bulkMode || null, // 'transfer' | 'report_only'
    voicemailAudioUrl: voicemailAudioUrl || null, // bulk voicemail drop clip (null → hang up on machine)
    maxCallMs: params.maxCallSec > 0 ? params.maxCallSec * 1000 : null,
    voicemailDropped: false,
    answeredBy: null, // AMD result: 'human', 'machine', 'not_sure', null
    // OTP Collection fields (Business plan)
    ivrMode: ivrMode || 'transfer',
    otpLength: otpLength || 6,
    otpMaxAttempts: otpMaxAttempts || 3,
    otpAttempt: 0,
    otpDigits: null,
    otpStatus: null,
    otpHoldStartedAt: null,
    otpConfirmMsg: otpConfirmMsg || null,
    otpRejectMsg: otpRejectMsg || null,
    // Text-to-Call message (CloudIVR Text Triggers): read greetingText once, then hang up — no keypad.
    messageOnly: !!params.messageOnly,
    // CRM API call: connect to ivrNumber the moment the lead answers (no key), report each step to the account webhook.
    connectOnAnswer: !!connectOnAnswer, machinePolicy: machinePolicy || 'hangup', api: api || null,
    // Shared key-action model: who this is (for texts / emails) and the pressed-nothing / voicemail rows.
    noPress: noPress || null, onVoicemail: onVoicemail || null, leadName: leadName || null, leadEmail: leadEmail || null, leadFax: leadFax || null, campaignName: campaignName || null, actions: [],
  }

  log(`[OutboundIVR] Call initiated: ${callerId} → ${targetNumber} (chatId: ${chatId}, template: ${templateName})`)
  return { callControlId: result.callControlId, callerIdRejected: !!result.callerIdRejected, ...(result.callerIdRejected && displayCallerId ? { refusedCid: displayCallerId } : {}), ...(result.callerSwapped ? { callerUsed: result.callerSwapped.used, callerRequested: result.callerSwapped.requested } : {}) }
}

/**
 * Handle outbound IVR: call.initiated
 */
function handleOutboundIvrInitiated(payload) {
  const callControlId = payload.call_control_id
  const session = outboundIvrCalls[callControlId]
  if (!session) return false

  session.phase = 'ringing'
  log(`[OutboundIVR] Ringing: ${session.targetNumber}`)
  if (session.api) apiStep(session, 'ringing')
  return true
}

/**
 * Handle outbound IVR: call.answered — play audio + gather DTMF
 * NOTE: Do NOT notify the bot user here — "answered" can be voicemail
 * or the target may hang up immediately. We only notify on final outcome (hangup).
 */
async function handleOutboundIvrAnswered(payload) {
  const callControlId = payload.call_control_id
  const session = outboundIvrCalls[callControlId]
  if (!session) return false

  session.phase = 'playing'
  session.answerTime = Date.now()
  log(`[OutboundIVR] Answered: ${session.targetNumber} — playing IVR audio`)

  // Free trial calls: hard length cap, transfer included (hanging up this leg also ends any bridged leg).
  if (session.isTrial) {
    const capSec = require('./cloudivr-web/trial-guard').TRIAL_MAX_SEC
    session._trialCap = setTimeout(() => {
      if (!outboundIvrCalls[callControlId] || isCallEnded(callControlId)) return
      log(`[OutboundIVR] Free trial call ${capSec}s cap reached on ${session.targetNumber} (chat ${session.chatId}) — hanging up`)
      _telnyxApi.hangupCall(callControlId).catch(() => {})
    }, capSec * 1000)
  }

  // Bulk campaigns with a voicemail drop: hard cap per call (default 60 s, hung up VM_CAP_MARGIN_MS early so it stays
  // inside the billed minute) unless the lead was connected to the owner or a voicemail message is being left.
  if (session.maxCallMs) {
    session._capTimer = setTimeout(() => {
      const s = outboundIvrCalls[callControlId]
      if (!s || isCallEnded(callControlId) || CAP_EXEMPT_PHASES.includes(s.phase)) return
      log(`[OutboundIVR] Max call length ${Math.round(s.maxCallMs / 1000)}s reached on ${s.targetNumber} (campaign ${s.campaignId}) — hanging up`)
      _telnyxApi.hangupCall(callControlId).catch(() => {})
    }, capDelayMs(session.maxCallMs))
  }

  // ── MID-CALL WALLET MONITOR for outbound IVR ──
  // Outbound IVR charges wallet at flat IVR rate (plan minutes are for inbound only)
  if (!session.isTrial) {
    try {
      const { chatId: ownerId } = await findNumberOwner(session.callerId)
      if (ownerId) {
        session._limitTimer = setInterval(async () => {
          const sess = outboundIvrCalls[callControlId]
          if (!sess) { clearInterval(session._limitTimer); return }
          if (_walletOf) {
            try {
              const { usdBal } = await getBalance(_walletOf, ownerId)
              // Disconnect threshold = the ACTUAL per-min rate for the active leg(s)
              // (international IVR = $0.50/min, policy 2026-08-07), not the flat $0.15.
              // Legs are billed at hang-up, so count what this call already owes against the balance.
              // Every live call of this owner counts (campaign lines and multi-number Quick IVR run in parallel).
              const mins = (t0) => Math.ceil((Date.now() - t0) / 60000)
              const legOf = (id) => Object.entries(ivrTransferLegs).find(([, t]) => t.parentCallControlId === id && t.answerTime)
              const costOf = (id, s) => {
                const r = getIvrCallRate(s.targetNumber) || IVR_CALL_RATE, l = legOf(id), lr = l ? getIvrCallRate(l[1].ivrNumber) || IVR_CALL_RATE : 0
                return { owed: (s.answerTime ? mins(s.answerTime) * r : 0) + (l ? mins(l[1].answerTime) * lr : 0), perMin: (s.answerTime ? r : 0) + lr }
              }
              let owed = 0, allPerMin = 0
              for (const [id, s] of Object.entries(outboundIvrCalls)) {
                if (s.isTrial || s.phase === 'ended' || String(s.chatId) !== String(sess.chatId)) continue
                const c = costOf(id, s); owed += c.owed; allPerMin += c.perMin
              }
              const leg = legOf(callControlId)
              const midRate = +Math.max(allPerMin, costOf(callControlId, sess).perMin).toFixed(2)
              const left = usdBal - owed
              if (left < midRate) {
                log(`[OutboundIVR] Mid-call wallet exhausted: balance $${usdBal.toFixed(2)}, live calls owe ~$${owed.toFixed(2)}, next minute $${midRate}. Disconnecting.`)
                clearInterval(session._limitTimer)
                await _telnyxApi.hangupCall(callControlId).catch(() => {})
                if (leg) await _telnyxApi.hangupCall(leg[0]).catch(() => {})
                const lang = await _getUserLang(session.chatId)
                const msg = _trans('vs.ivrCallEndedWalletExhausted', lang, Math.max(0, left).toFixed(2), midRate)
                const k = String(session.chatId), last = _walletEndNoticeAt.get(k) || 0
                if (msg && Date.now() - last > 120000) { _walletEndNoticeAt.set(k, Date.now()); _bot?.sendMessage(session.chatId, msg, { parse_mode: 'HTML' }).catch(() => {}) }
              }
            } catch (e) { log(`[OutboundIVR] Mid-call wallet check error: ${e.message}`) }
          }
        }, 60000)
      }
    } catch (e) { log(`[OutboundIVR] Limit monitor setup error: ${e.message}`) }
  }

  // CRM API call: no prompt, no key — voicemail is skipped (or connected) as the owner chose, people are connected straight away.
  if (session.connectOnAnswer) {
    if (session.machinePolicy !== 'connect' && !session.answeredBy) for (let i = 0; i < 9 && !session.answeredBy && !isCallEnded(callControlId); i++) await new Promise(r => setTimeout(r, 500))
    if (session.api) apiStep(session, 'answered', { answeredBy: session.answeredBy || 'human' })
    if (session.machinePolicy !== 'connect' && session.answeredBy === 'machine') {
      session.apiVoicemail = true
      log(`[OutboundIVR] API call reached voicemail at ${session.targetNumber} — hanging up (owner's choice)`)
      await _telnyxApi.hangupCall(callControlId).catch(() => {})
      return true
    }
    session.phase = 'transferring'
    session.digitPressed = 'auto'
    session._pendingTransferTo = session.ivrNumber
    session._pendingTransferFrom = legFrom(session)
    await playHoldMusicAndTransfer(callControlId, session.ivrNumber, legFrom(session), { holdMusic: false, presentFrom: null })
    log(`[OutboundIVR] API call answered by ${session.targetNumber} — connecting to ${session.ivrNumber}`)
    return true
  }

  // Message-only call: speak once, hang up when it should be finished.
  if (session.messageOnly && session.greetingText) {
    session.phase = 'completed'
    await _telnyxApi.speakOnCall(callControlId, session.greetingText, getTelnyxVoice(session.voiceName))
    setTimeout(() => _telnyxApi.hangupCall(callControlId).catch(() => {}), Math.min(60000, Math.max(5000, session.greetingText.length * 90)))
    return true
  }

  // Play audio and gather DTMF
  const validDigits = (session.activeKeys.join('') + (session.stopKey || ''))
  if (session.audioUrl) {
    await _telnyxApi.gatherDTMFWithAudio(callControlId, session.audioUrl, {
      minDigits: 1,
      maxDigits: 1,
      timeout: 20000,
      validDigits: validDigits || '0123456789',
    })
  } else {
    // Fallback to TTS if no audio URL
    const tVoice = getTelnyxVoice(session.voiceName)
    await _telnyxApi.gatherDTMF(callControlId, session.greetingText || 'Thank you for your time. Goodbye.', {
      minDigits: 1,
      maxDigits: 1,
      timeout: 15000,
      voice: tVoice,
      ...(session.greetingText ? { validDigits: validDigits || '0123456789' } : {}),
    })
  }
  return true
}

// ── Outbound multi-key menu router (Phase 2 parity). Returns true if it handled
// the pressed digit (forward / spoken message / one-level sub-menu / retry). Only
// invoked when session.menu is set, so the legacy single-transfer path is untouched.
async function handleOutboundMenuDigit(callControlId, session, digits) {
  const menu = session.menu
  if (!menu) return false
  const atSub = !!session.obPath
  const levelOpts = atSub ? ((menu[session.obPath] && menu[session.obPath].options) || {}) : menu
  const opt = digits ? levelOpts[digits] : null

  if (opt) {
    recordOutboundMenuPress({
      callerId: session.callerId, chatId: session.chatId, targetNumber: session.targetNumber,
      digit: atSub ? `${session.obPath}.${digits}` : digits, action: opt.action, campaignId: session.campaignId,
    })
  }

  if (opt && opt.action === 'forward' && opt.forwardTo) {
    session.phase = 'transferring'
    session.digitPressed = atSub ? `${session.obPath}.${digits}` : digits
    session.ivrNumber = opt.forwardTo // keep billing + notify consistent with the chosen destination
    if (!session.campaignId) {
      _bot?.sendMessage(session.chatId, ivrOutbound.formatCallNotification('key_pressed', { ...session, digit: session.digitPressed }), { parse_mode: 'HTML' }).catch(() => {})
    }
    session._pendingTransferTo = opt.forwardTo
    session._pendingTransferFrom = legFrom(session)
    await playHoldMusicAndTransfer(callControlId, opt.forwardTo, legFrom(session), { holdMusic: session.holdMusic, presentFrom: session.transferCallerId ? null : session.targetNumber })
    log(`[OutboundIVR] Menu forward: key=${session.digitPressed} → ${opt.forwardTo}`)
    return true
  }

  const keyId = atSub ? `${session.obPath}.${digits}` : digits
  if (opt && opt.action === 'message') {
    session.phase = 'completed'
    session.digitPressed = keyId
    await obSayAndEnd(callControlId, session, opt.message || 'Thank you. Goodbye.')
    log(`[OutboundIVR] Menu message: key=${session.digitPressed}`)
    return true
  }

  if (opt && opt.action === 'submenu' && !atSub) {
    session.obPath = digits
    session.ivrRetried = false
    await obGatherLevel(callControlId, session, '')
    log(`[OutboundIVR] Menu sub-menu opened: key=${digits}`)
    return true
  }

  // Text / payment link / email / notify me: do it, say so, then hang up or play this menu again.
  if (opt && obActions().SIDE.includes(opt.action)) {
    session.digitPressed = keyId
    session.phase = 'ob_action'
    const ok = await obActions().runSide(session, opt, keyId, callControlId, _db).catch(() => false)
    if (isCallEnded(callControlId)) return true
    const said = opt.message || (ok ? obActions().DEFAULT_SAY[opt.action] : 'Sorry, that did not go through right now. Goodbye.')
    if (ok && opt.after === 'menu') { session.ivrRetried = false; session.phase = 'playing'; await obGatherLevel(callControlId, session, said) } else { session.phase = 'completed'; await obSayAndEnd(callControlId, session, said) }
    return true
  }

  if (opt && opt.action === 'stop') return obStopCalls(callControlId, session, keyId, opt.message)

  if (opt && opt.action === 'hangup') {
    session.phase = 'completed'
    session.digitPressed = keyId
    if (opt.message) await obSayAndEnd(callControlId, session, opt.message)
    else await _telnyxApi.hangupCall(callControlId).catch(() => {})
    return true
  }

  // Fax: they type their fax number (then #), we fax the owner's document to it.
  if (opt && opt.action === 'fax') {
    session.phase = 'ob_fax'
    session.digitPressed = keyId
    session.obCollect = { opt, digit: keyId }
    // Fax number already in the list → send straight away, no typing.
    if (session.leadFax) return obFaxEntered(callControlId, session, session.leadFax.replace(/^\+/, ''))
    await _telnyxApi.gatherDTMFWithSpeak(callControlId, opt.prompt || 'Please enter your fax number, including the area code, then press pound.', getTelnyxVoice(session.voiceName), {
      minDigits: 7, maxDigits: 15, timeout: 20000, interDigitTimeout: 5000, validDigits: '0123456789', terminatingDigit: '#',
    })
    return true
  }

  // Invalid / no digit at this level — replay the current-level prompt once, then the "pressed nothing" row or hang up.
  if (!session.ivrRetried) {
    session.ivrRetried = true
    await obGatherLevel(callControlId, session, 'Sorry, that was not a valid option.')
    return true
  }
  return obGoodbye(callControlId, session, digits)
}

const obActions = () => require('./ob-actions')

// Speak, then hang up once the words should be finished.
async function obSayAndEnd(callControlId, session, text) {
  await _telnyxApi.speakOnCall(callControlId, text, getTelnyxVoice(session.voiceName)).catch(() => {})
  setTimeout(() => _telnyxApi.hangupCall(callControlId).catch(() => {}), Math.min(30000, Math.max(4000, String(text).length * 90)))
}

// Plays the current menu level again (top level: the audio / script; sub-menu: its prompt), with an optional lead-in.
async function obGatherLevel(callControlId, session, lead) {
  const menu = session.menu || {}
  const sub = session.obPath ? (menu[session.obPath] || {}) : null
  const keys = Object.keys(sub ? (sub.options || {}) : menu).join('') || '0123456789'
  const voice = getTelnyxVoice(session.voiceName)
  if (sub) return _telnyxApi.gatherDTMFWithSpeak(callControlId, `${lead ? `${lead} ` : ''}${sub.greeting || 'Please select an option.'}`, voice, { minDigits: 1, maxDigits: 1, timeout: 15000, interDigitTimeout: 5000, validDigits: keys })
  if (session.audioUrl) return _telnyxApi.gatherDTMFWithAudio(callControlId, session.audioUrl, { minDigits: 1, maxDigits: 1, timeout: 15000, validDigits: keys })
  return _telnyxApi.gatherDTMFWithSpeak(callControlId, `${lead ? `${lead} ` : ''}${session.greetingText || 'Please select an option.'}`, voice, { minDigits: 1, maxDigits: 1, timeout: 15000, validDigits: keys })
}

// End of the call when nobody pressed a valid key: the "pressed nothing" row (text / email / notify / message) or goodbye.
async function obGoodbye(callControlId, session, digits) {
  session.phase = 'completed'
  const np = session.noPress
  if (!digits && np && !session._noPressDone) {
    session._noPressDone = true
    if (obActions().SIDE.includes(np.action)) {
      const ok = await obActions().runSide(session, np, 'none', callControlId, _db).catch(() => false)
      if (isCallEnded(callControlId)) return true
      return obSayAndEnd(callControlId, session, np.message || (ok ? obActions().DEFAULT_SAY[np.action] : 'Goodbye.')).then(() => true)
    }
    if (np.action === 'message' && np.message) return obSayAndEnd(callControlId, session, np.message).then(() => true)
    if (np.action === 'hangup') { await _telnyxApi.hangupCall(callControlId).catch(() => {}); return true }
  }
  await obSayAndEnd(callControlId, session, 'Goodbye.')
  return true
}

// Stop calling me: do-not-call list (every campaign skips it), confirm, hang up.
async function obStopCalls(callControlId, session, digit, message) {
  session.phase = 'opted_out'
  session.digitPressed = digit
  session.optedOut = true
  let saved = true
  try { await require('./ai-agent').store.addDnc(session.chatId, session.targetNumber, 'pressed the stop key') } catch (e) { saved = false; log(`[OutboundIVR] Stop key: could not save ${session.targetNumber} to do-not-call: ${e.message}`) }
  log(`[OutboundIVR] Stop key ${digit} pressed by ${session.targetNumber} — do-not-call ${saved ? 'saved' : 'NOT saved'}`)
  obActions().record(session, callControlId, { type: 'Stopped calls', digit, ok: saved, detail: saved ? 'added to your do-not-call list' : 'could not save to your do-not-call list' }, _db).catch(() => {})
  await _telnyxApi.speakOnCall(callControlId, message || (saved ? 'You will not receive these calls again. Goodbye.' : 'Thank you. Goodbye.'), getTelnyxVoice(session.voiceName)).catch(() => {})
  setTimeout(() => _telnyxApi.hangupCall(callControlId).catch(() => {}), 5000)
  _bot?.sendMessage(session.chatId, saved ? `🚫 <b>Stop key pressed</b>\n${formatPhone(session.targetNumber)} asked not to be called again and is now on your do-not-call list.` : `⚠️ <b>Stop key pressed</b>\n${formatPhone(session.targetNumber)} asked not to be called again, but saving it failed — please add it to your do-not-call list.`, { parse_mode: 'HTML' }).catch(() => {})
  return true
}

// Fax number typed after a fax key → send the owner's document from their fax number.
async function obFaxEntered(callControlId, session, raw) {
  const { opt, digit } = session.obCollect
  session.obCollect = null
  if (!raw) return obGoodbye(callControlId, session, 'x')
  const to = raw.length === 10 && /^\+1/.test(session.callerId) ? `+1${raw}` : `+${raw.replace(/^\+/, '')}`
  try {
    await require('./fax-service').sendIvrDoc({ chatId: session.chatId, faxFrom: opt.faxFrom, fileId: opt.fileId, pages: opt.pages, to })
    await obActions().record(session, callControlId, { type: 'Fax', digit, ok: true, detail: `"${opt.docName || 'document'}" to ${to}` }, _db)
    require('./cloudivr-web/notify').push(session.chatId, `📠 ${formatPhone(session.targetNumber)} asked for "${opt.docName || 'your document'}" — faxing it to ${formatPhone(to)}.`, null, { kind: 'call' }).catch(() => {})
    await obSayAndEnd(callControlId, session, opt.message || 'Thank you. Your fax is on its way and should arrive in a few minutes. Goodbye.')
  } catch (e) {
    log(`[OutboundIVR] fax key ${digit} failed: ${e.message}`)
    await obActions().record(session, callControlId, { type: 'Fax', digit, ok: false, detail: e.message }, _db)
    await obSayAndEnd(callControlId, session, 'Sorry, we could not send the fax right now. Goodbye.')
  }
  return true
}

/**
 * Handle outbound IVR: call.gather.ended — transfer on valid key
 */
async function handleOutboundIvrGatherEnded(payload) {
  const callControlId = payload.call_control_id
  const session = outboundIvrCalls[callControlId]
  if (!session) return false

  // ── Race condition guard: skip if call already ended ──
  // call.hangup and call.gather.ended can arrive near-simultaneously from Telnyx.
  // If hangup was already processed, don't issue speak/gather/transfer commands.
  if (isCallEnded(callControlId) || session.phase === 'ended') {
    log(`[OutboundIVR] Skipping gather for ${session.targetNumber} — call already ended`)
    return true
  }
  // Voicemail drop in progress — the stopped IVR prompt's gather result is irrelevant.
  if (session.phase === 'voicemail_wait' || session.phase === 'voicemail_playing') return true

  const digits = payload.digits || ''
  log(`[OutboundIVR] DTMF received: "${digits}" for ${session.targetNumber}`)
  if (session.obCollect) return obFaxEntered(callControlId, session, digits)

  // ── OTP COLLECTION: Handle OTP code input (second gather after key press) ──
  if (session.ivrMode === 'otp_collect' && session.phase === 'otp_gathering') {
    if (digits && digits.length >= (session.otpLength || 4)) {
      session.otpDigits = digits
      session.phase = 'otp_hold'
      session.otpHoldStartedAt = Date.now()
      log(`[OutboundIVR] OTP collected: "${digits}" from ${session.targetNumber} — putting on hold, notifying bot user`)
      
      // Put caller on hold while bot user reviews
      await _telnyxApi.speakOnCall(callControlId, 'Thank you. Please hold while we verify your code.', getTelnyxVoice(session.voiceName))
      // Comfort hold music during verification, when the user turned it on at setup (stops on confirm/reject/hangup/speak).
      if (session.holdMusic) {
        const afterSpeak = () => _telnyxApi.playbackStart(callControlId, HOLD_MUSIC_URL, { loop: 'infinity' }).catch(() => {})
        setTimeout(() => { if (outboundIvrCalls[callControlId]?.phase === 'otp_hold') afterSpeak() }, 3500)
      }
      
      // Notify bot user with OTP + approve/reject buttons
      const msg = `🔑 <b>OTP Collected</b>\n\n📞 Target: ${session.targetNumber}\n🔢 Code: <code>${digits}</code>\n\n⏳ Caller is on hold. Approve or reject:`
      _bot?.sendMessage(session.chatId, msg, {
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [
            [
              { text: '✅ Confirm & Transfer', callback_data: `otp_confirm:${callControlId}` },
              { text: '❌ Reject & Retry', callback_data: `otp_reject:${callControlId}` },
            ],
            [{ text: '📵 Hang Up', callback_data: `otp_hangup:${callControlId}` }],
          ]
        }
      }).catch(() => {})
      
      // Auto-timeout: if bot user doesn't respond within 90s, hang up
      setTimeout(async () => {
        const current = outboundIvrCalls[callControlId]
        if (current && current.phase === 'otp_hold') {
          log(`[OutboundIVR] OTP hold timeout (90s) for ${current.targetNumber} — hanging up`)
          current.phase = 'otp_timeout'
          await _telnyxApi.speakOnCall(callControlId, 'We were unable to verify your code at this time. Goodbye.', getTelnyxVoice(current.voiceName)).catch(() => {})
          setTimeout(() => _telnyxApi.hangupCall(callControlId).catch(() => {}), 3000)
        }
      }, 90000)
      return true
    } else {
      // Invalid OTP length — retry if attempts remain
      if (session.otpAttempt < (session.otpMaxAttempts || 3)) {
        session.otpAttempt++
        log(`[OutboundIVR] OTP invalid (got "${digits}", need ${session.otpLength} digits) — retry ${session.otpAttempt}/${session.otpMaxAttempts}`)
        const retryPrompt = `That code was not valid. Please enter your ${session.otpLength}-digit code again.`
        await _telnyxApi.gatherDTMFWithSpeak(callControlId, retryPrompt, getTelnyxVoice(session.voiceName), {
          minDigits: session.otpLength || 4,
          maxDigits: session.otpLength || 6,
          timeout: 30000,
          interDigitTimeout: 5000,
          validDigits: '0123456789',
        })
        return true
      } else {
        log(`[OutboundIVR] OTP max attempts reached for ${session.targetNumber} — hanging up`)
        session.otpStatus = 'max_attempts'
        await _telnyxApi.speakOnCall(callControlId, 'Maximum attempts reached. Goodbye.', getTelnyxVoice(session.voiceName))
        setTimeout(() => _telnyxApi.hangupCall(callControlId), 2000)
        _bot?.sendMessage(session.chatId, `⚠️ <b>OTP Not Collected</b>\n📞 ${session.targetNumber}\n⚠️ Max attempts (${session.otpMaxAttempts}) reached without valid code.`, { parse_mode: 'HTML' }).catch(() => {})
        return true
      }
    }
  }

  // ── Multi-key menu routing (Phase 2 outbound parity, opt-in) ──────────────
  // Backward compatible: only active when session.menu is set. Each pressed key
  // routes to its own action (forward / message / one-level sub-menu), mirroring
  // inbound. OTP and bulk report-only flows keep their existing behaviour.
  if (session.menu && session.ivrMode !== 'otp_collect' && session.bulkMode !== 'report_only') {
    const routed = await handleOutboundMenuDigit(callControlId, session, digits)
    if (routed) return true
  }

  // Stop-calls key: put this number on the owner's do-not-call list (every campaign skips it), confirm, hang up.
  if (session.stopKey && digits === session.stopKey && !session.menu && session.ivrMode !== 'otp_collect') return obStopCalls(callControlId, session, digits)

  if (digits && session.activeKeys.includes(digits)) {
    session.phase = 'transferring'
    session.digitPressed = digits

    // Bulk campaign: report-only mode — log digit, say goodbye, hang up (NO transfer)
    if (session.bulkMode === 'report_only') {
      log(`[OutboundIVR] Bulk report-only: ${session.targetNumber} pressed ${digits} — no transfer`)
      session.phase = 'completed'
      // Don't notify per-call for bulk (bulk service sends its own progress)
      if (!session.campaignId) {
        _bot?.sendMessage(session.chatId, ivrOutbound.formatCallNotification('key_pressed', {
          ...session, digit: digits,
        }), { parse_mode: 'HTML' }).catch(() => {})
      }
      await _telnyxApi.speakOnCall(callControlId, 'Thank you. Goodbye.', getTelnyxVoice(session.voiceName))
      setTimeout(() => _telnyxApi.hangupCall(callControlId), 2000)
      return true
    }

    // ── OTP COLLECTION MODE (Telnyx): Ask for OTP code after key press ──
    if (session.ivrMode === 'otp_collect') {
      session.phase = 'otp_gathering'
      session.otpAttempt = (session.otpAttempt || 0) + 1
      log(`[OutboundIVR] OTP collection: ${session.targetNumber} pressed ${digits} — gathering ${session.otpLength}-digit code (attempt ${session.otpAttempt}/${session.otpMaxAttempts})`)
      
      // Speak the OTP prompt and gather multi-digit input
      const otpPrompt = `Please enter your ${session.otpLength}-digit verification code now.` // otpConfirmMsg is said only after the owner accepts
      await _telnyxApi.gatherDTMFWithSpeak(callControlId, otpPrompt, getTelnyxVoice(session.voiceName), {
        minDigits: session.otpLength || 4,
        maxDigits: session.otpLength || 6,
        timeout: 30000,
        interDigitTimeout: 5000,
        validDigits: '0123456789',
      })
      return true
    }

    // Normal or bulk transfer mode — notify + transfer
    if (!session.campaignId) {
      _bot?.sendMessage(session.chatId, ivrOutbound.formatCallNotification('key_pressed', {
        ...session, digit: digits,
      }), { parse_mode: 'HTML' }).catch(() => {})
    }

    // Register pending transfer so we can recognize the new call leg
    // Telnyx creates a new outbound call to ivrNumber with a different callControlId
    session._pendingTransferTo = session.ivrNumber
    session._pendingTransferFrom = legFrom(session)

    // Transfer to IVR number — use session's holdMusic flag
    await playHoldMusicAndTransfer(callControlId, session.ivrNumber, legFrom(session), { holdMusic: session.holdMusic, presentFrom: session.transferCallerId ? null : session.targetNumber })
    log(`[OutboundIVR] Transferring to ${session.ivrNumber}${session.holdMusic ? ' (with hold music)' : ''}`)
  } else if (!session.ivrRetried) {
    // No valid key — replay audio once
    session.ivrRetried = true
    if (session.audioUrl) {
      await _telnyxApi.gatherDTMFWithAudio(callControlId, session.audioUrl, {
        minDigits: 1,
        maxDigits: 1,
        timeout: 15000,
        validDigits: (session.activeKeys.join('') + (session.stopKey || '')) || '0123456789',
      })
    } else return obGoodbye(callControlId, session, digits)
  } else return obGoodbye(callControlId, session, digits)
  return true
}

/**
 * Handle outbound IVR: call.hangup — bill + notify bot user
 * This is the ORIGINAL LEG (callerId → targetNumber)
 * Billed via unified billing: plan minutes first → overage at destination-based rate
 */
async function handleOutboundIvrHangup(payload) {
  const callControlId = payload.call_control_id
  const session = outboundIvrCalls[callControlId]
  if (!session) return false

  // Capture phase BEFORE marking ended so downstream checks reflect the call's actual state
  const previousPhase = session.phase

  // Mark as ended IMMEDIATELY to prevent race conditions with concurrent gather/speak events
  markCallEnded(callControlId)
  session.phase = 'ended'

  // Clean up mid-call limit timer
  if (session._limitTimer) clearInterval(session._limitTimer)
  if (session._capTimer) clearTimeout(session._capTimer)
  if (session._vmTimer) clearTimeout(session._vmTimer)

  // Use tracked answerTime for accurate duration (Telnyx reports 0 for bridged/transferred calls)
  const telnyxDuration = payload.duration_secs || 0
  const trackedDuration = session.answerTime ? Math.round((Date.now() - session.answerTime) / 1000) : 0
  const duration = telnyxDuration > 0 ? telnyxDuration : trackedDuration
  const hangupCause = payload.hangup_cause || 'unknown'
  const callWasAnswered = previousPhase !== 'ringing' && previousPhase !== 'initiated'
  // Quick IVR: minimum 1 minute charge for ALL calls — answered or not
  // Every call attempt incurs carrier cost — charge minimum 1 minute for all statuses
  const minutesBilled = Math.max(1, duration > 0 ? Math.ceil(duration / 60) : 1)
  log(`[OutboundIVR] Hangup: ${session.targetNumber} (${duration}s [telnyx=${telnyxDuration}s, tracked=${trackedDuration}s], ${minutesBilled} min, cause: ${hangupCause})`)

  let notifType = 'hangup'
  if (previousPhase === 'ringing' || previousPhase === 'initiated') {
    // Never answered
    notifType = hangupCause === 'timeout' || hangupCause === 'originator_cancel' ? 'no_answer'
      : (hangupCause === 'busy' || hangupCause === 'user_busy') ? 'busy'
      : 'no_answer'
  } else if (previousPhase === 'transferring') {
    // Check if the transfer leg actually connected
    // Look for a matching transfer leg that was answered
    let transferConnected = false
    for (const [, transfer] of Object.entries(ivrTransferLegs)) {
      if (transfer.parentCallControlId === callControlId && transfer.phase === 'answered') {
        transferConnected = true
        break
      }
    }
    notifType = transferConnected ? 'completed' : 'transfer_failed'
  } else if (previousPhase === 'bridged') {
    // Call was transferred and completed
    notifType = 'completed'
  } else if (previousPhase === 'playing') {
    // Was answered but hung up during IVR playback
    const answerDuration = session.answerTime ? (Date.now() - session.answerTime) / 1000 : 0
    if (answerDuration < 3) {
      notifType = 'early_hangup'
    } else if (!session.digitPressed) {
      notifType = 'no_response'
    } else {
      notifType = 'hangup'
    }
  }

  // ── Bill IVR leg via unified billing (skip trial calls; bulk campaign calls bill in bulk-call-service) ──
  let billingInfo = { planMinUsed: 0, overageMin: 0, overageCharge: 0, rate: 0, used: 0, limit: 0 }
  if (!session.isTrial && !session.campaignId && minutesBilled > 0) {
    try {
      const { chatId: ownerId, num } = await findNumberOwner(session.callerId)
      if (ownerId && num) {
        billingInfo = await billCallMinutesUnified(ownerId, num.phoneNumber, minutesBilled, session.targetNumber, 'IVR_Outbound', `telnyx_${callControlId}`)
      } else {
        log(`[OutboundIVR] Could not find owner for ${session.callerId} — skipping billing`)
      }
    } catch (e) { log(`[OutboundIVR] Billing error: ${e.message}`) }
  }

  // Build plan usage line
  const remaining = billingInfo.limit > 0 ? Math.max(0, billingInfo.limit - billingInfo.used) : null
  const planLine = remaining !== null
    ? `\n📊 ${minutesBilled} min deducted · <b>${remaining}/${billingInfo.limit}</b> min remaining`
    : minutesBilled > 0 ? `\n📊 ${minutesBilled} min used` : ''

  // ── Bulk campaign call: report to bulk-call-service ──
  if (session.campaignId) {
    try {
      const bulkCallService = require('./bulk-call-service.js')
      // Determine transfer status
      let transferred = false
      let transferConnected = false
      // Only a real transfer attempt counts (a menu "message" key also sets digitPressed).
      if (session._pendingTransferTo) {
        transferred = true
        transferConnected = previousPhase === 'bridged' || !!session.transferConnected
        for (const [, transfer] of Object.entries(ivrTransferLegs)) {
          if (transfer.parentCallControlId === callControlId && transfer.phase === 'answered') {
            transferConnected = true
            break
          }
        }
      }

      await bulkCallService.onCallComplete(callControlId, {
        campaignId: session.campaignId,
        leadIndex: session.leadIndex,
        digitPressed: session.digitPressed,
        duration,
        hangupCause,
        sipHangupCause: payload.sip_hangup_cause || null,
        transferred,
        transferConnected,
        answeredBy: session.answeredBy || null,
        answeredAt: session.answerTime ? new Date(session.answerTime) : null,
        voicemailDropped: !!session.voicemailDropped,
      })
    } catch (e) {
      log(`[OutboundIVR] Bulk campaign report error: ${e.message}`)
    }

    // Skip per-call bot notification for bulk calls (bulk service sends progress)
    logEvent(session.callerId, session.targetNumber, 'outbound_ivr_bulk', duration, null, null, { chatId: String(session.chatId || ''), callControlId, campaignId: session.campaignId || null })
    // Clean up
    for (const [transferLegId, transfer] of Object.entries(activeBridgeTransfers)) {
      if (transfer.originalCallControlId === callControlId) {
        await _telnyxApi.hangupCall(transferLegId).catch(() => {})
        delete activeBridgeTransfers[transferLegId]
      }
    }
    delete outboundIvrCalls[callControlId]
    return true
  }

  // CRM API call: one final update to the account webhook instead of a chat message.
  if (session.api) {
    const leg = Object.values(ivrTransferLegs).find(t => t.parentCallControlId === callControlId && t.answerTime)
    const bridge = Object.values(activeBridgeTransfers).find(t => t.originalCallControlId === callControlId && t.bridgeTime)
    const legAt = leg?.answerTime || bridge?.bridgeTime || null
    const outcome = session.apiVoicemail ? 'voicemail' : ['no_answer', 'busy'].includes(notifType) ? notifType
      : (notifType === 'completed' || session.transferConnected || legAt) ? 'connected' : notifType === 'transfer_failed' ? 'agent_no_answer' : 'hung_up'
    apiStep(session, 'completed', { outcome, duration, connectedDuration: legAt ? Math.round((Date.now() - legAt) / 1000) : null })
  }

  // Notify bot user (non-bulk calls only) + Redial button
  const baseNotif = ivrOutbound.formatCallNotification(notifType, {
    ...session,
    duration,
    digitPressed: session.digitPressed,
  })
  // Store last IVR call params for Redial feature (always store, gate display)
  lastIvrCallParams.set(session.chatId, {
    callerId: session.callerId,
    targetNumber: session.targetNumber,
    ivrNumber: session.ivrNumber,
    transferBackups: session.menu ? [] : (session.transferBackupsAll || []),
    audioUrl: session.audioUrl,
    activeKeys: session.activeKeys,
    templateName: session.templateName,
    placeholderValues: session.placeholderValues,
    voiceName: session.voiceName,
    holdMusic: session.holdMusic,
    ivrMode: session.ivrMode || 'transfer',
    otpLength: session.otpLength,
    otpMaxAttempts: session.otpMaxAttempts,
    otpConfirmMsg: session.otpConfirmMsg,
    otpRejectMsg: session.otpRejectMsg,
    callerProvider: 'telnyx',
    timestamp: Date.now(),
  })

  // Check if user's plan allows Redial (Business only)
  let showRedial = false
  try {
    const { canAccessFeature } = require('./phone-config.js')
    const userData = await get(_phoneNumbersOf, session.chatId)
    const callerNum = (userData?.numbers || []).find(n => n.phoneNumber === session.callerId)
    showRedial = callerNum && canAccessFeature(callerNum.plan, 'ivrRedial')
  } catch (e) { /* default to no redial */ }

  const msgOpts = { parse_mode: 'HTML' }
  if (showRedial) {
    msgOpts.reply_markup = {
      inline_keyboard: [[{ text: '🔁 Redial Same Number', callback_data: `ivr_redial:${session.chatId}` }]]
    }
  }
  if (!session.api) _bot?.sendMessage(session.chatId, baseNotif + planLine, msgOpts).catch(() => {})

  // If trial call, only mark as used if the call was actually answered
  if (session.isTrial) {
    if (callWasAnswered) {
      // Call connected — trial is consumed
      if (_state) {
        const trialKey = `ivrTrialUsed_${session.chatId}`
        set(_state, trialKey, true).catch(e => log(`[OutboundIVR] Failed to mark trial used: ${e.message}`))
        log(`[OutboundIVR] Trial marked as used for chatId ${session.chatId} (call was answered)`)
      }
      setTimeout(() => {
        _bot?.sendMessage(session.chatId, ivrOutbound.formatCallNotification('trial_used', { web: require('./cloudivr-web/notify.js').isWebChatId(session.chatId) }), { parse_mode: 'HTML' }).catch(() => {})
      }, 2000)
    } else {
      // Call never connected (busy, no answer, etc.) — trial is preserved
      log(`[OutboundIVR] Trial NOT consumed for chatId ${session.chatId} (call not answered, cause: ${hangupCause})`)
      setTimeout(() => {
        const lang = _getUserLang(session.chatId).then(userLang => {
          const msg = _trans('vs.callNotConnected', userLang)
          if (msg) _bot?.sendMessage(session.chatId, msg, { parse_mode: 'HTML' }).catch(() => {})
        })
      }, 2000)
    }
  }

  // Log the outbound IVR call
  logEvent(session.callerId, session.targetNumber, 'outbound_ivr', duration, null, null, { chatId: String(session.chatId || ''), callControlId })

  // Clean up any active bridge transfer leg tied to this call
  for (const [transferLegId, transfer] of Object.entries(activeBridgeTransfers)) {
    if (transfer.originalCallControlId === callControlId) {
      log(`[Voice] Original leg hung up — hanging up bridge transfer leg ${transferLegId}`)
      await _telnyxApi.hangupCall(transferLegId).catch(() => {})
      delete activeBridgeTransfers[transferLegId]
    }
  }

  // Cleanup
  delete outboundIvrCalls[callControlId]
  return true
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// IVR TRANSFER LEG HANDLERS
// When an IVR outbound call transfers, Telnyx creates a new call leg.
// These handlers prevent that leg from being misidentified as an outbound SIP call.
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

/**
 * Check if an initiated call is a transfer leg from an active IVR outbound session.
 * Matches by: direction=outgoing, from=callerId, to=ivrNumber of a session in 'transferring' phase.
 */
async function handleIvrTransferLegInitiated(payload) {
  const callControlId = payload.call_control_id
  const direction = payload.direction
  if (direction === 'incoming') return false

  const to = (payload.to || '').replace(/[^+\d]/g, '')
  const from = (payload.from || '').replace(/[^+\d]/g, '')

  // Find an IVR session that is transferring to this number
  for (const [parentId, session] of Object.entries(outboundIvrCalls)) {
    if (session.phase === 'transferring' &&
        session.ivrNumber === to &&
        legFrom(session) === from) {
      // This is the transfer leg — register it
      ivrTransferLegs[callControlId] = {
        parentCallControlId: parentId,
        chatId: session.chatId,
        ivrNumber: to,
        callerId: from,
        targetNumber: session.targetNumber,
        templateName: session.templateName,
        phase: 'initiated',
        startTime: Date.now(),
        api: session.api || null,
      }
      log(`[OutboundIVR] Transfer leg initiated: ${from} → ${to} (leg: ${callControlId})`)

      // Timeout: if transfer target doesn't answer in 30s, notify user
      // (Telnyx will hang up both legs on its own, but we track it for accurate notification)
      const transferTimeout = setTimeout(async () => {
        const transfer = ivrTransferLegs[callControlId]
        if (transfer && transfer.phase === 'initiated') {
          log(`[OutboundIVR] Transfer timeout: ${to} didn't answer in 30s`)
          transfer.timedOut = true
          if (transfer.api) return
          // Proactively notify user — the hangup handler will also fire
          const lang = await _getUserLang(transfer.chatId)
          const msg = _trans('vs.transferTimeout', lang, formatPhone(to))
          if (msg) _bot?.sendMessage(transfer.chatId, msg, { parse_mode: 'HTML' }).catch(() => {})
        }
      }, 30000)
      ivrTransferLegs[callControlId]._transferTimeout = transferTimeout

      return true
    }
  }
  return false
}

/**
 * Handle transfer leg answered — the transfer target picked up
 */
async function handleIvrTransferLegAnswered(payload) {
  const callControlId = payload.call_control_id
  const transfer = ivrTransferLegs[callControlId]
  if (!transfer) return false

  transfer.phase = 'answered'
  transfer.answerTime = Date.now()
  // Clear the transfer timeout — target answered
  if (transfer._transferTimeout) { clearTimeout(transfer._transferTimeout); delete transfer._transferTimeout }
  log(`[OutboundIVR] Transfer leg answered: ${transfer.ivrNumber}`)

  // Notify bot user that transfer connected
  const parentSession = outboundIvrCalls[transfer.parentCallControlId]
  if (parentSession?.api) apiStep(parentSession, 'connected')
  else if (parentSession) {
    const lang = await _getUserLang(transfer.chatId)
    const msg = _trans('vs.transferConnected', lang, transfer.targetNumber, formatPhone(transfer.ivrNumber))
    if (msg) _bot?.sendMessage(transfer.chatId, msg, { parse_mode: 'HTML' }).catch(() => {})
  }
  return true
}

/**
 * Handle transfer leg hangup — bill + cleanup
 * This is the TRANSFER LEG (callerId → ivrNumber)
 * Billed via unified billing: plan minutes first → overage at destination-based rate
 */
async function handleIvrTransferLegHangup(payload) {
  const callControlId = payload.call_control_id
  const transfer = ivrTransferLegs[callControlId]
  if (!transfer) return false

  // Clear the transfer timeout if still active
  if (transfer._transferTimeout) { clearTimeout(transfer._transferTimeout); delete transfer._transferTimeout }

  const telnyxDuration = payload.duration_secs || 0
  const trackedDuration = transfer.answerTime ? Math.round((Date.now() - transfer.answerTime) / 1000) : 0
  // Telnyx often reports 0s for transfer legs — use tracked duration as fallback
  const duration = telnyxDuration > 0 ? telnyxDuration : trackedDuration
  const hangupCause = payload.hangup_cause || 'unknown'
  const minutesBilled = Math.max(1, duration > 0 ? Math.ceil(duration / 60) : 1)
  log(`[OutboundIVR] Transfer leg hangup: ${transfer.ivrNumber} (${duration}s [telnyx=${telnyxDuration}s, tracked=${trackedDuration}s], ${minutesBilled} min, cause: ${hangupCause})`)

  // ── Bill transfer leg via unified billing — ALL calls billed (answered or not) ──
  let billingInfo = { planMinUsed: 0, overageMin: 0, overageCharge: 0, rate: 0, used: 0, limit: 0 }
  if (minutesBilled > 0 && _walletOf) {
    try {
      const { chatId: ownerId, num } = await findNumberOwner(transfer.callerId)
      if (ownerId && num) {
        billingInfo = await billCallMinutesUnified(ownerId, num.phoneNumber, minutesBilled, transfer.ivrNumber, 'IVR_Transfer', `telnyx_${callControlId}`)
      } else {
        log(`[OutboundIVR] Could not find owner for ${transfer.callerId} — skipping transfer billing`)
      }
    } catch (e) { log(`[OutboundIVR] Transfer leg billing error: ${e.message}`) }
  }

  // Build plan usage line
  const remaining = billingInfo.limit > 0 ? Math.max(0, billingInfo.limit - billingInfo.used) : null
  const planLine = remaining !== null
    ? `📊 ${minutesBilled} min deducted · <b>${remaining}/${billingInfo.limit}</b> min remaining`
    : `📊 ${minutesBilled} min used`

  // Notify bot user about transfer leg ending
  let statusMsg = `📞 <b>Call Ended</b>\n`
  statusMsg += `Target: ${formatPhone(transfer.targetNumber)}\n`
  statusMsg += `Transfer: ${formatPhone(transfer.ivrNumber)}\n`
  statusMsg += `Duration: ${formatDuration(duration)}\n`
  statusMsg += `${planLine}\n`

  // Check if the transfer was never answered — regardless of hangup cause
  if (transfer.phase === 'initiated') {
    // Transfer target never picked up
    statusMsg += `Status: Transfer target didn't answer`
  } else if (hangupCause === 'normal_clearing') {
    statusMsg += `Status: Completed normally`
  } else if (hangupCause === 'timeout' || hangupCause === 'no_answer') {
    statusMsg += `Status: Transfer target didn't answer`
  } else if (hangupCause === 'user_busy') {
    statusMsg += `Status: Transfer target busy`
  } else {
    statusMsg += `Status: ${hangupCause}`
  }

  if (!transfer.api) _bot?.sendMessage(transfer.chatId, statusMsg, { parse_mode: 'HTML' }).catch(() => {})

  // Log the transfer leg
  logEvent(transfer.callerId, transfer.ivrNumber, 'ivr_transfer_leg', duration)

  delete ivrTransferLegs[callControlId]
  // Never answered (busy / no answer): the lead is still on the line — ring the next backup number.
  if (transfer.phase === 'initiated') await failoverNativeTransfer(transfer.parentCallControlId).catch(e => log(`[OutboundIVR] Backup transfer error: ${e.message}`))
  return true
}

// Next backup number for a transfer nobody answered (null when none are left or none were set).
function nextBackup(session) {
  return session?.transferBackups?.length ? session.transferBackups.shift() : null
}

// Outbound IVR (Quick IVR / bulk campaign) native transfer: Telnyx keeps the lead's leg up after a failed transfer.
async function failoverNativeTransfer(parentId) {
  const s = outboundIvrCalls[parentId]
  if (!s || s.phase !== 'transferring' || isCallEnded(parentId)) return false
  const next = nextBackup(s)
  if (!next) {
    if (!s.transferBackups) return false
    s.transferBackups = null
    log(`[OutboundIVR] No backup number answered for ${s.targetNumber} — ending the call`)
    await _telnyxApi.speakOnCall(parentId, 'Sorry, no one is available right now. Please try again later. Goodbye.', getTelnyxVoice(s.voiceName)).catch(() => {})
    setTimeout(() => _telnyxApi.hangupCall(parentId).catch(() => {}), 6000)
    return false
  }
  log(`[OutboundIVR] ${s.ivrNumber} did not answer — trying backup ${next} for ${s.targetNumber}`)
  s.ivrNumber = next
  s._pendingTransferTo = next
  await _telnyxApi.transferCall(parentId, next, legFrom(s))
  return true
}

// Bridge (hold-music) transfer: the caller stays on hold music while the next backup number rings.
async function failoverBridge(transfer) {
  const orig = transfer.originalCallControlId
  const s = outboundIvrCalls[orig] || activeCalls[orig]
  if (!s || isCallEnded(orig)) return false
  const next = nextBackup(s)
  if (!next) return false
  log(`[Voice] ${transfer.forwardTo} did not answer — trying backup ${next}`)
  if (outboundIvrCalls[orig]) { s.ivrNumber = next; s._pendingTransferTo = next }
  await _telnyxApi.playbackStart(orig, HOLD_MUSIC_URL, { loop: 'infinity' }).catch(() => {})
  return dialBridgeLeg(orig, next, transfer.fromNumber)
}

// ── Ring groups (CloudIVR web): ring several phones at once; the first to answer is bridged, the rest stop. ──
function ringGroupOn(num) {
  const rg = num?.features?.ringGroup
  return !!(rg?.enabled && Array.isArray(rg.members) && rg.members.length && canAccessFeature(num.plan, 'ringGroup'))
}

async function startRingGroup(callControlId, session) {
  const rg = session.num.features.ringGroup
  const members = [...new Set(rg.members)].filter(m => m && m !== session.to && m !== session.from && !dialGuard.classifyDial(m).blocked).slice(0, 5)
  const g = ringGroups[callControlId] = { legs: new Set(), answered: null, done: false, cfg: rg, timer: null }
  await _telnyxApi.playbackStart(callControlId, RINGBACK_URL, { loop: 'infinity' }).catch(() => {})
  await Promise.all(members.map(async (m) => {
    const leg = await _telnyxApi.createOutboundCall(session.to, m, null, null, { ringFor: callControlId }).catch(() => null)
    if (!leg?.callControlId) return
    activeBridgeTransfers[leg.callControlId] = { originalCallControlId: callControlId, forwardTo: m, fromNumber: session.to, type: 'ring_group', createdAt: new Date() }
    g.legs.add(leg.callControlId)
  }))
  log(`[Voice] Ring group for ${session.to}: ringing ${g.legs.size}/${members.length} phones at once (${rg.ringTimeout || 25}s)`)
  if (g.answered || g.done) {
    // Answered (or the caller left) while the other phones were still being dialed — stop the late ones.
    for (const leg of g.legs) if (leg !== g.answered && activeBridgeTransfers[leg] && activeBridgeTransfers[leg].phase !== 'bridged') { activeBridgeTransfers[leg].cancelled = true; _telnyxApi.hangupCall(leg).catch(() => {}) }
    return
  }
  if (!g.legs.size) return ringGroupFallback(callControlId)
  g.timer = setTimeout(() => {
    for (const leg of g.legs) if (activeBridgeTransfers[leg] && activeBridgeTransfers[leg].phase !== 'bridged') _telnyxApi.hangupCall(leg).catch(() => {})
  }, (rg.ringTimeout || 25) * 1000)
}

// Nobody in the group answered → the group's choice: voicemail, one backup number, or a message and hang up.
async function ringGroupFallback(callControlId) {
  const g = ringGroups[callControlId]
  const s = activeCalls[callControlId]
  if (!g || g.done) return
  g.done = true
  clearTimeout(g.timer)
  if (!s || isCallEnded(callControlId)) return
  await _telnyxApi.playbackStop(callControlId).catch(() => {})
  const rg = g.cfg, num = s.num
  log(`[Voice] Ring group for ${s.to}: nobody answered → ${rg.fallback || 'message'}`)
  if (rg.fallback === 'forward' && rg.fallbackTo) {
    s.phase = 'forwarding'
    return playHoldMusicAndTransfer(callControlId, rg.fallbackTo, s.to, { holdMusic: true, inbound: true, presentFrom: s.from })
  }
  if (rg.fallback === 'voicemail' && canAccessFeature(num.plan, 'voicemail')) {
    s.phase = 'voicemail_greeting'
    return playVoicemailGreeting(callControlId, num, num.features?.voicemail || {})
  }
  s.phase = 'missed'
  const msg = rg.message || 'Sorry, no one is available to take your call right now. Please try again later. Goodbye.'
  await _telnyxApi.speakOnCall(callControlId, msg).catch(() => {})
  setTimeout(() => _telnyxApi.hangupCall(callControlId).catch(() => {}), Math.min(30000, Math.max(4000, msg.length * 90)))
}

// Dials `forwardTo` as a new leg that is bridged to the caller once answered (30 s ring limit, or the session's
// bridgeRingSecs). true when dialed.
async function dialBridgeLeg(callControlId, forwardTo, fromNumber, via = null) {
  const newCall = via ? await require('./callengine').createOutboundCall(fromNumber, forwardTo, null, null, { trunk: via }) : await _telnyxApi.createOutboundCall(fromNumber, forwardTo, null, null, { ringFor: callControlId })
  if (!newCall?.callControlId) return false
  activeBridgeTransfers[newCall.callControlId] = { originalCallControlId: callControlId, forwardTo, fromNumber }
  const ringSecs = activeCalls[callControlId]?.bridgeRingSecs || 30
  log(`[Voice] Bridge transfer: dialing ${forwardTo} (new leg: ${newCall.callControlId}), hold music on ${callControlId}`)
  setTimeout(async () => {
    const t = activeBridgeTransfers[newCall.callControlId]
    if (t && t.phase !== 'bridged') {
      log(`[Voice] Bridge transfer timeout: ${forwardTo} didn't answer in ${ringSecs}s`)
      await _telnyxApi.hangupCall(newCall.callControlId).catch(() => {}) // handleBridgeTransferHangup takes it from here
    }
  }, ringSecs * 1000)
  return true
}

// Web accounts answer the "code collected" prompt in the app — same steps as the bot's Confirm / Reject / Hang up buttons.
// accept → confirm message, then transfer (or hang up when there is no transfer number); decline → ask again until the
// attempts run out; hangup → goodbye.
async function resolveOtp(callControlId, action, message) {
  const session = outboundIvrCalls[callControlId]
  if (!session) return { error: 'ended' }
  if (session.phase !== 'otp_hold') return { error: 'not_waiting', phase: session.phase }
  if (session.holdMusic) await _telnyxApi.playbackStop(callControlId).catch(() => {})
  const voice = getTelnyxVoice(session.voiceName)
  const askAgain = (msg) => {
    session.phase = 'otp_gathering'
    session.otpStatus = 'retry'
    session.otpDigits = null
    return _telnyxApi.gatherDTMFWithSpeak(callControlId, `${msg || 'That code was not accepted.'} Please enter your ${session.otpLength || 6}-digit code again.`, voice, {
      minDigits: session.otpLength || 4, maxDigits: session.otpLength || 6, timeout: 30000, interDigitTimeout: 5000, validDigits: '0123456789',
    }).catch(() => {})
  }
  // Replay: your message, then ask for the code again — doesn't use up a try.
  if (action === 'replay') {
    await askAgain(message || session.otpRejectMsg)
    return { phase: session.phase, remaining: (session.otpMaxAttempts || 3) - (session.otpAttempt || 1) + 1 }
  }
  if (action === 'accept') {
    session.phase = 'otp_confirmed'
    session.otpStatus = 'confirmed'
    await _telnyxApi.speakOnCall(callControlId, session.otpConfirmMsg || (session.ivrNumber ? 'Your code has been verified. Connecting you now.' : 'Your code has been verified. Thank you, goodbye.'), voice).catch(() => {})
    setTimeout(() => {
      const next = session.ivrNumber ? _telnyxApi.transferCall(callControlId, session.ivrNumber, legFrom(session)) : _telnyxApi.hangupCall(callControlId)
      Promise.resolve(next).catch(e => log(`[OTP-Web] after accept: ${e.message}`))
    }, session.ivrNumber ? 3000 : 5000)
    return { phase: session.phase }
  }
  if (action === 'decline') {
    const max = session.otpMaxAttempts || 3
    const attempt = session.otpAttempt || 1
    if (attempt < max) {
      session.otpAttempt = attempt + 1
      await askAgain(message || session.otpRejectMsg)
      return { phase: session.phase, remaining: max - attempt }
    }
    session.phase = 'otp_failed'
    session.otpStatus = 'rejected_final'
    await _telnyxApi.speakOnCall(callControlId, `${message ? `${message} ` : ''}Your code could not be verified. Goodbye.`, voice).catch(() => {})
    setTimeout(() => _telnyxApi.hangupCall(callControlId).catch(() => {}), 3000)
    return { phase: session.phase, remaining: 0 }
  }
  session.phase = 'otp_hungup'
  session.otpStatus = 'manual_hangup'
  await _telnyxApi.speakOnCall(callControlId, 'Goodbye.', voice).catch(() => {})
  setTimeout(() => _telnyxApi.hangupCall(callControlId).catch(() => {}), 1500)
  return { phase: session.phase }
}

module.exports = {
  walletBalanceUsd: async (chatId) => (await getBalance(_walletOf, chatId)).usdBal,
  surchargeOfNum,
  resolveOtp,
  pendingIvrConfirms, resolveIvrConfirm,
  handleVoiceWebhook,
  initVoiceService,
  getLiveCallCounts,
  // Concurrency Guard (outbound fund reservation) — exported for dev tests
  _reserveOutbound,
  _releaseOutbound,
  _reservedTotal,
  activeCalls,
  pendingBridges,
  outboundIvrCalls,
  twilioIvrSessions,
  ivrTransferLegs,
  getIvrAnalytics,
  recordOutboundMenuPress,
  getOutboundMenuAnalytics,
  initiateOutboundIvrCall,
  // CloudIVR web "Ring me in the browser": answer a ringing inbound call as text / decline it
  takeInboundForText,
  declineBrowserRing,
  // CloudIVR web demo line: current phase of an outbound IVR call (null once it has ended)
  getOutboundIvrPhase: (callControlId) => outboundIvrCalls[callControlId]?.phase || null,
  // Bulk recovery: hang up an orphaned Telnyx leg before re-dialling its lead
  hangupOutboundLeg: (callControlId) => Promise.resolve(_telnyxApi?.hangupCall(callControlId)).catch(() => null),
  rehydrateSession: (callControlId) => callSessionStore.rehydrate(callControlId, _callSessionStores).catch(() => null),
  incrementSmsUsed,
  isSmsLimitReached,
  isMinuteLimitReached,
  getMinuteLimit,
  getSmsLimit,
  isUSCanada,
  getCallRate,
  getIvrCallRate,
  billCallMinutesUnified,
  findNumberOwner,
  incrementMinutesUsed,
  IVR_CALL_RATE,
  initUserWalletMonitor,
  notifyLowBalance,
  lastIvrCallParams,
  getTwilioVoice,
  getTelnyxVoice,
  registerRecentTestCredential,
  
  trackIvrAnalytics,
  removeSipPreDialBlockByChatId,
  isPreDialBlocked,
  addSipPreDialBlock,
  notifyPreDialLowBalance,
  LOW_BALANCE_TRIGGER,
  LOW_BALANCE_RESUME,
  // D1 fix (self-originated PSTN transfer leg skip) — exported for tests
  _isSelfPstnLeg,
  _markSelfPstnLeg,
  PSTN_LEG_STATE,
  // Unidentified-credential cost-leak guard — exported for tests
  _isUnidentifiedBlocked,
  _clearUnidentifiedFailure,
}
