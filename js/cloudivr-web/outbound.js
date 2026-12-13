'use strict'
// Outbound IVR on the web, at parity with the bot's Quick IVR wizard: script templates, transfer or OTP collection,
// per-key menus, several numbers per call, saved setups (presets), recent numbers, redial, scheduling, menu stats,
// one free trial call and a saved voice. Calls run on the bot's outbound IVR engine (voice-service).
const crypto = require('crypto')
const phoneConfig = require('../phone-config')
const ivrOb = require('../ivr-outbound')
const personalize = require('../personalize')
const { walletOps } = require('./wallet')
const callerIds = require('./caller-ids')
const { normPhone, E164, parseBackups } = require('./numbers')
const { dialIssue } = require('../dial-check')
const obActions = require('../ob-actions')
const trialGuard = require('./trial-guard')

const dryRun = () => process.env.WEB_CLOUDIVR_DRY_RUN === 'true'
const MAX_TARGETS = 10
const MAX_PRESETS = 20
const MIN_WALLET = 1
const KEYS = /^[0-9*#]$/
const uid = () => crypto.randomUUID()
const strip = (s) => String(s || '').replace(/<[^>]+>/g, '').slice(0, 200)

// Script templates (the bot's catalogue). Smart placeholders: auto = we generate, list = pick a preset reason.
function templates() {
  const cats = ivrOb.OUTBOUND_CATEGORIES.filter(c => c.key !== 'custom')
  return {
    categories: cats.map(c => ({ key: c.key, name: c.name, icon: c.icon })),
    templates: cats.flatMap(c => (ivrOb.OUTBOUND_TEMPLATES[c.key] || []).map(t => ({ key: t.key, category: c.key, name: t.name, text: t.text, placeholders: t.placeholders || ivrOb.extractPlaceholders(t.text), activeKeys: t.activeKeys || ['1'] }))),
    smart: Object.fromEntries(Object.entries(ivrOb.SMART_PLACEHOLDERS).map(([k, v]) => [k, { label: v.label, type: v.type, hint: v.hint || v.description || null, presets: v.presets || null }])),
  }
}

// Per-key menu for outbound calls (shared key-action model: connect, message, text, payment link, email, notify, fax,
// stop calls, hang up, one level of sub-menu). Engine shape: submenu.greeting + .options.
function cleanMenu(menu, callerId) {
  const entries = Object.entries(menu || {})
  if (entries.length > 10) throw new Error('Up to 10 keys per menu.')
  const out = {}
  for (const [d, o] of entries) {
    if (!/^[0-9]$/.test(d)) throw new Error(`Menu key "${d}" must be a single digit 0-9.`)
    out[d] = obActions.cleanAction(o, `Key ${d}`, { allowSub: true, callerId })
  }
  return out
}
// "If they press nothing" / "If voicemail answers" rows (both optional).
function cleanRows(b) {
  return { noPress: obActions.cleanFallback(b.noPress, 'If they press nothing'), onVoicemail: obActions.cleanFallback(b.onVoicemail, 'If voicemail answers') }
}
function firstForward(menu) {
  for (const o of Object.values(menu || {})) {
    if (o.action === 'forward') return o.forwardTo
    if (o.action === 'submenu') for (const s of Object.values(o.options || {})) if (s.action === 'forward') return s.forwardTo
  }
  return null
}

function parseTargets(b) {
  const raw = Array.isArray(b.targets) ? b.targets : String(b.targets || b.to || '').split(/[,;\s]+/)
  const list = [...new Set(raw.map(x => normPhone(x) || String(x || '').trim()).filter(Boolean))] // no country code → kept raw so the E164 check rejects it with the fix
  return list
}

// ── Code collection (OTP) state for the app ───────────────────────────────────────────────────────────────
// Engine phases → one plain state the screens show; the last state is kept a while after the call is gone.
const PHASE = { initiated: 'calling', ringing: 'calling', otp_gathering: 'waiting_code', otp_hold: 'code', otp_confirmed: 'accepted', otp_failed: 'declined', otp_hungup: 'hung_up', otp_timeout: 'timeout', ended: 'ended', completed: 'ended' }
const OTP_HOLD_MS = 90000
const lastOtp = new Map()
function remember(ccid, st) {
  lastOtp.set(ccid, { ...st, at: Date.now() })
  for (const [k, v] of lastOtp) if (Date.now() - v.at > 30 * 60000) lastOtp.delete(k)
  return st
}

// Preview (dry-run) stand-in: rings, plays, then "collects" a code after ~11 s; Decline asks again.
const otpSim = (() => {
  const sims = new Map()
  const code = (n) => Array.from({ length: n }, () => Math.floor(Math.random() * 10)).join('')
  const notice = (s) => { try { require('./notify').push(s.chatId, `🔑 Code collected (preview)\nFrom: ${s.to}\nCode: ${s.code}\nAccept or decline it on the Quick IVR call page or right here.`, null, { kind: 'call', meta: { otp: { callControlId: s.id, to: s.to } } }) } catch (_) { /* inbox is optional */ } }
  return {
    has: (id) => sims.has(id),
    all: () => [...sims.values()],
    start(chatId, to, cfg) {
      const id = `sim-${uid()}`, now = Date.now()
      const s = { id, chatId: String(chatId), to, length: cfg.otp?.length || 6, replayMessage: cfg.otp?.rejectMsg || '', max: 3, attempt: 1, startedAt: now, holdAt: now + 11000, code: null, decided: null, transferTo: cfg.transferTo || null }
      s.code = code(s.length)
      sims.set(id, s)
      setTimeout(() => notice(s), 11000).unref?.()
      for (const [k, v] of sims) if (now - v.startedAt > 30 * 60000) sims.delete(k)
      return id
    },
    get(id) { return sims.get(id) },
    phase(s) {
      const now = Date.now()
      if (s.decided) return s.decided
      if (now < s.startedAt + 3000) return 'calling'
      if (now < s.startedAt + 7000) return 'playing'
      if (now < s.holdAt) return 'waiting_code'
      return now < s.holdAt + OTP_HOLD_MS ? 'code' : 'timeout'
    },
    decide(id, action) {
      const s = sims.get(id)
      if (action === 'accept') s.decided = 'accepted'
      else if (action === 'hangup') s.decided = 'hung_up'
      else if (action === 'replay') { s.holdAt = Date.now() + 6000; s.code = code(s.length); setTimeout(() => notice(s), 6000).unref?.() }
      else if (s.attempt < s.max) { s.attempt += 1; s.holdAt = Date.now() + 6000; s.code = code(s.length); setTimeout(() => notice(s), 6000).unref?.() }
      else s.decided = 'declined'
    },
  }
})()

const pubOtp = ({ chatId: _c, at: _a, ...st }) => st
let engine = null // voiceService, set by routes()

// Codes waiting for the account's answer right now (any call) — shown as a banner on every page of the app.
function pendingOtp(chatId) {
  const ids = otpSim.all().filter(s => s.chatId === String(chatId)).map(s => s.id)
  for (const [ccid, s] of Object.entries(engine?.outboundIvrCalls || {})) if (String(s.chatId) === String(chatId) && s.ivrMode === 'otp_collect' && s.phase === 'otp_hold') ids.push(ccid)
  return [...ids.map(id => ({ id, ...otpState(chatId, id, engine) })).filter(o => o.state === 'code').map(pubOtp), ...(engine?.pendingIvrConfirms ? engine.pendingIvrConfirms(chatId) : []), ...require('./ivr-connections').previewList(chatId)]
}

function otpState(chatId, ccid, voiceService) {
  const sim = otpSim.get(ccid)
  if (sim) {
    if (sim.chatId !== String(chatId)) return null
    const state = otpSim.phase(sim)
    return { state, to: sim.to, code: state === 'code' || state === 'accepted' ? sim.code : null, length: sim.length, attempt: sim.attempt, maxAttempts: sim.max, holdEndsAt: state === 'code' ? new Date(sim.holdAt + OTP_HOLD_MS) : null, connectTo: sim.transferTo, preview: true, canReplay: true, replayMessage: sim.replayMessage, declineMessage: sim.replayMessage }
  }
  const s = voiceService.outboundIvrCalls[ccid]
  if (!s) { const last = lastOtp.get(ccid); return last && last.chatId === String(chatId) ? { ...last, state: ['accepted', 'declined', 'hung_up', 'timeout'].includes(last.state) ? last.state : 'ended', holdEndsAt: null } : null }
  if (String(s.chatId) !== String(chatId) || s.ivrMode !== 'otp_collect') return null
  const state = PHASE[s.phase] || 'playing'
  return remember(ccid, { chatId: String(chatId), state, to: s.targetNumber, code: state === 'code' || state === 'accepted' ? s.otpDigits : null, length: s.otpLength || 6, attempt: s.otpAttempt || 1, maxAttempts: s.otpMaxAttempts || 3, holdEndsAt: state === 'code' && s.otpHoldStartedAt ? new Date(s.otpHoldStartedAt + OTP_HOLD_MS) : null, connectTo: s.ivrNumber || null, preview: false, canReplay: true, replayMessage: s.otpRejectMsg || '', declineMessage: s.otpRejectMsg || '' })
}

// Free-call status. Like the bot, it is used up only once someone answers (the call engine then sets state
// ivrTrialUsed_<id>); a started free call is held for TRIAL_HOLD_MS so it can't run twice at once.
const TRIAL_HOLD_MS = 5 * 60000
async function trialStatus(db, numbersApi, chatId) {
  const [p, st, nums, tries] = await Promise.all([
    db.collection('webPrefs').findOne({ _id: chatId }),
    db.collection('state').findOne({ _id: `ivrTrialUsed_${chatId}` }),
    numbersApi.myNumbers(chatId),
    db.collection('webQuickCalls').countDocuments({ chatId, trial: true }),
  ])
  const hasCaller = nums.some(n => n.status === 'active' && ['telnyx', 'signalwire', 'multitel', 'infobip', 'retell', '2chat', 'plivo'].includes(n.provider) && phoneConfig.canAccessFeature(n.plan, 'ivrOutbound'))
  const used = !!p?.ivrTrialUsed || st?.val === true || tries >= trialGuard.MAX_ATTEMPTS
  const heldUntil = p?.ivrTrialPendingAt ? new Date(p.ivrTrialPendingAt).getTime() + TRIAL_HOLD_MS : 0
  const inProgress = !used && heldUntil > Date.now()
  return { available: !used && !hasCaller, used, inProgress, retryAt: inProgress ? new Date(heldUntil) : null, callerId: ivrOb.SYSTEM_CALLERS()[0] || ivrOb.TRIAL_CALLER_ID, callerIds: ivrOb.SYSTEM_CALLERS(), customCallerId: callerIds.enabled() }
}

function routes(router, { db, h, numbersApi, audioLibraryService, voiceService, ttsService, log = console.log }) {
  const w = walletOps(db)
  engine = voiceService
  const bad = (res, status, error, message) => res.status(status).json({ error, message })
  const prefs = db.collection('webPrefs')
  const history = db.collection('webQuickCalls')
  const scheduled = db.collection('scheduledCalls')
  history.createIndex({ chatId: 1, at: -1 }).catch(() => {})
  history.createIndex({ trial: 1, at: -1 }).catch(() => {})
  history.createIndex({ 'cfg.targets': 1 }).catch(() => {})
  const getPrefs = async (chatId) => (await prefs.findOne({ _id: chatId })) || {}
  const businessTier = (plan) => phoneConfig.canAccessFeature(plan, 'ivrRedial') // Business-only outbound extras

  // Validates a call request → { cfg } or { err: [status, code, message] }. `trial` uses the shared demo caller ID.
  async function buildCall(chatId, b, { trial = false } = {}) {
    let caller = null
    if (!trial) {
      caller = await numbersApi.findMine(chatId, b.callerId)
      if (!caller || caller.status !== 'active') return { err: [400, 'invalid_caller', 'Pick one of your active numbers as caller ID.'] }
      if (!['telnyx', 'signalwire', 'multitel', 'infobip', 'retell', '2chat', 'plivo'].includes(caller.provider) || caller.provider === 'signalwire_fax') return { err: [400, 'invalid_caller', 'This number cannot place outbound IVR calls.'] }
      if (!phoneConfig.canAccessFeature(caller.plan, 'ivrOutbound')) return { err: [403, 'plan_upgrade_required', 'Quick IVR calls need the Pro plan or higher on the caller number.'] }
    }
    let callerId = trial ? null : caller.phoneNumber
    let showAs = null
    if (b.showAs && trial && callerIds.enabled()) {
      // Free trial: any number the AI guard clears may be shown (banks, government, hotlines, emergency are blocked).
      showAs = String(b.showAs).replace(/[^\d+]/g, '')
      if (!showAs.startsWith('+')) showAs = showAs.length === 10 ? `+1${showAs}` : `+${showAs}`
      if (!/^\+[1-9]\d{7,14}$/.test(showAs)) return { err: [400, 'invalid_show_as', 'Enter the caller ID with country code, e.g. +14155550100.'] }
      const g = await require('./cid-guard').guard(showAs, { chatId, channel: 'web_trial' })
      if (!g.allowed) return { err: [400, 'blocked_caller_id', g.reason || 'This number cannot be used as caller ID.'] }
    } else if (b.showAs) {
      try { showAs = await callerIds.resolve(chatId, b.showAs) } catch (e) { return { err: [400, e.code || 'invalid_show_as', e.message] } }
    }
    let targets = parseTargets(b)
    if (!targets.length && Array.isArray(b.contacts)) targets = [...new Set(b.contacts.map(c => normPhone(c.number) || String(c.number || '').trim()).filter(Boolean))]
    if (!targets.length) return { err: [400, 'invalid_number', 'Enter the number to call with country code, e.g. +14155550100.'] }
    if (targets.length > (trial ? 1 : MAX_TARGETS)) return { err: [400, 'too_many_numbers', trial ? 'The free call goes to one number.' : `Up to ${MAX_TARGETS} numbers per Quick IVR call — use a campaign for more.`] }
    for (const t of targets) {
      if (!E164.test(t)) return { err: [400, 'invalid_number', `${t} is not a valid number. Use the country code, e.g. +14155550100.`] }
      if (dialIssue(t)) return { err: [400, 'invalid_number', dialIssue(t)] }
      if (phoneConfig.isBlockedPrefix(t)) return { err: [400, 'blocked_destination', `${t} is a blocked premium/satellite destination.`] }
      if (t === callerId || (trial && ivrOb.SYSTEM_CALLERS().includes(t))) return { err: [400, 'same_number', 'You cannot call your own caller ID.'] }
    }
    // Free trial: the system caller is picked (and logged) only once the request is valid.
    if (trial) callerId = (await ivrOb.getTrialCaller({ purpose: 'web_quick_ivr_trial', chatId, to: targets[0] })).callerId
    let audio = null, text = null, personalizeOn = false
    if (b.audioId && !trial) {
      const a = await audioLibraryService.getAudio(String(b.audioId))
      if (!a || a.chatId !== String(chatId)) return { err: [400, 'invalid_audio', 'Pick a message from your audio library.'] }
      audio = a
    } else {
      text = String(b.text || '').trim().slice(0, 1500)
      if (!text) return { err: [400, 'invalid_message', 'Pick a template, type a script or choose audio from your library.'] }
      personalizeOn = !!b.personalize && personalize.tokensIn(text).length > 0
      if (!personalizeOn) {
        const unfilled = ivrOb.validateFilled(text).unfilled || []
        if (unfilled.length) return { err: [400, 'unfilled_placeholders', `Fill in: ${unfilled.map(u => `[${u}]`).join(', ')}.`] }
      }
    }
    // Spoken scripts use the picked voice, else the account's saved default voice.
    const voiceKey = String(b.voice || (await getPrefs(chatId)).ttsVoice || '').toLowerCase()
    const voiceName = text && ttsService?.ALL_VOICES?.[voiceKey] ? voiceKey : null
    const mode = b.mode === 'otp' ? 'otp' : 'transfer'
    let menu = null, transferTo = null, otp = null, activeKeys = ['1'], transferBackups = []
    if (mode === 'otp') {
      if (!trial && !phoneConfig.canAccessFeature(caller.plan, 'otpCollection')) return { err: [403, 'plan_upgrade_required', 'OTP collection needs the Pro plan or higher on the caller number.'] }
      const length = parseInt(b.otp?.length, 10) || 6
      if (length < 4 || length > 10) return { err: [400, 'invalid_otp_length', 'Codes can be 4 to 10 digits.'] }
      const custom = !trial && phoneConfig.canAccessFeature(caller.plan, 'otpCustomMessages')
      otp = { length, confirmMsg: custom ? String(b.otp?.confirmMsg || '').trim().slice(0, 300) || null : null, rejectMsg: custom ? String(b.otp?.rejectMsg || '').trim().slice(0, 300) || null : null }
      if (String(b.transferTo || '').trim()) {
        transferTo = normPhone(b.transferTo)
        if (!E164.test(transferTo)) return { err: [400, 'invalid_transfer', 'Enter the number to connect with country code, e.g. +14155550100.'] }
        if (dialIssue(transferTo)) return { err: [400, 'invalid_transfer', dialIssue(transferTo)] }
        if (phoneConfig.isBlockedPrefix(transferTo)) return { err: [400, 'invalid_transfer', `${transferTo} is a blocked premium/satellite destination.`] }
        if (transferTo === callerId) return { err: [400, 'invalid_transfer', 'The number to connect must differ from the caller ID.'] }
      }
    } else if (b.menu && Object.keys(b.menu).length) {
      if (trial) return { err: [400, 'trial_transfer_only', 'The free call transfers on key 1.'] }
      try { menu = cleanMenu(b.menu, callerId) } catch (e) { return { err: [400, 'invalid_menu', e.message] } }
      activeKeys = Object.keys(menu)
    } else {
      transferTo = normPhone(b.transferTo)
      if (!E164.test(transferTo)) return { err: [400, 'invalid_transfer', 'Enter the transfer number with country code, e.g. +14155550100.'] }
      if (dialIssue(transferTo)) return { err: [400, 'invalid_transfer', dialIssue(transferTo)] }
      if (phoneConfig.isBlockedPrefix(transferTo)) return { err: [400, 'invalid_transfer', `${transferTo} is a blocked premium/satellite destination.`] }
      if (transferTo === callerId) return { err: [400, 'invalid_transfer', 'The transfer number must differ from the caller ID.'] }
      const bk = parseBackups(b.transferBackups, [transferTo, callerId])
      if (bk.error) return { err: [400, 'invalid_backup', bk.error] }
      transferBackups = bk.list
      if (!trial) activeKeys = [...new Set((Array.isArray(b.activeKeys) ? b.activeKeys : ['1']).map(String))].filter(k => KEYS.test(k))
      if (!activeKeys.length) activeKeys = ['1']
    }
    // Foolproof OTP: callers must press the trigger key first, so make sure the script says so (any language-agnostic hint is skipped if the user already mentions pressing a key).
    if (mode === 'otp' && !audio && !/press\s*1\b/i.test(text || '')) {
      text = `${(text || '').trim()} To continue, press 1 now.`.trim()
    }
    let rows = { noPress: null, onVoicemail: null }
    if (!trial && mode !== 'otp') { try { rows = cleanRows(b); await obActions.checkOwned(db, chatId, menu, rows.noPress, rows.onVoicemail) } catch (e) { return { err: [400, 'invalid_menu', e.message] } } }
    // Recipient emails (for "Email them" keys): number → email, typed next to each number.
    const emails = {}
    for (const [n, e] of Object.entries(b.emails && typeof b.emails === 'object' ? b.emails : {})) { const em = String(e || '').trim().slice(0, 120); if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(em)) emails[normPhone(n) || n] = em }
    const stopKey = mode === 'transfer' && !menu && !trial && /^[0-9]$/.test(String(b.stopKey ?? '')) ? String(b.stopKey) : null
    if (stopKey && activeKeys.includes(stopKey)) return { err: [400, 'invalid_stop_key', `Key ${stopKey} is already used to connect the call — pick a different stop key.`] }
    // Per-contact personalization: fill [Name]/[Code]/[Amount] and any uploaded column for each number, spoken for the call.
    let personalizeCfg = null, leadText = null, skipped = []
    if (personalizeOn && audio == null) {
      const fallback = String(b.fallback || '').trim().slice(0, 40)
      const byNum = new Map()
      for (const c of Array.isArray(b.contacts) ? b.contacts : []) {
        const n = normPhone(c.number) || String(c.number || '').trim()
        if (n && !byNum.has(n)) byNum.set(n, { number: n, name: String(c.name || '').slice(0, 60) || null, fields: Array.isArray(c.fields) ? c.fields.slice(0, 20).map(f => ({ label: String(f.label || '').slice(0, 40), value: String(f.value ?? '').slice(0, 200) })) : [] })
      }
      for (const n of targets) if (!byNum.has(n)) byNum.set(n, { number: n, name: null, fields: [] })
      leadText = {}
      const sendable = []
      for (const n of targets) {
        const r = personalize.fillPersonal(text, byNum.get(n), { speak: true, fallback })
        if (r.skip) skipped.push({ number: n, missing: r.missing })
        else { leadText[n] = r.text; sendable.push(n) }
      }
      if (!sendable.length) return { err: [400, 'all_skipped', `No one has the details your script needs (${personalize.tokensIn(text).join(', ')}). Add a fallback word, or include those columns.`] }
      targets = sendable
      personalizeCfg = { on: true, fallback, tokens: personalize.tokensIn(text) }
    }
    return {
      cfg: {
        stopKey, callerId, showAs, callerPlan: caller?.plan || null, callerProvider: caller?.provider || null, targets, mode, menu, transferTo, transferBackups, otp, activeKeys, holdMusic: !!b.holdMusic && (mode === 'otp' || !trial),
        audioId: audio?.id || null, audioUrl: audio?.audioUrl || null, text, voiceName, templateName: String(b.templateName || audio?.name || 'Custom script').slice(0, 80),
        personalize: personalizeCfg, leadText, skipped, noPress: rows.noPress, onVoicemail: rows.onVoicemail, emails,
      },
    }
  }

  const rateOf = (cfg) => +(Math.max(...cfg.targets.map(t => voiceService.getIvrCallRate(t)), cfg.transferTo ? voiceService.getIvrCallRate(cfg.transferTo) : 0) + voiceService.surchargeOfNum({ provider: cfg.callerProvider })).toFixed(4)
  const engineParams = (chatId, cfg, to, trial) => ({
    chatId, callerId: cfg.callerId, displayCallerId: cfg.showAs || null, targetNumber: to, ivrNumber: cfg.menu ? firstForward(cfg.menu) : cfg.transferTo || null, transferBackups: cfg.menu || cfg.mode === 'otp' ? [] : (cfg.transferBackups || []), menu: cfg.menu,
    audioUrl: cfg.audioUrl, greetingText: cfg.audioUrl ? null : (cfg.personalize?.on && cfg.leadText ? cfg.leadText[to] : cfg.text), voiceName: cfg.voiceName || undefined, activeKeys: cfg.activeKeys, stopKey: cfg.stopKey || null, templateName: cfg.templateName,
    holdMusic: cfg.holdMusic, provider: cfg.showAs ? 'multitel' : 'telnyx', isTrial: !!trial, ivrMode: cfg.mode === 'otp' ? 'otp_collect' : 'transfer',
    otpLength: cfg.otp?.length || 6, otpMaxAttempts: 3, otpConfirmMsg: cfg.otp?.confirmMsg || null, otpRejectMsg: cfg.otp?.rejectMsg || null,
    noPress: cfg.noPress || null, onVoicemail: cfg.onVoicemail || null, leadEmail: cfg.emails?.[to] || null,
  })
  const publicCall = (d) => ({ id: d._id, at: d.at, callerId: d.cfg.callerId, showAs: d.cfg.showAs || null, targets: d.cfg.targets, mode: d.cfg.mode, templateName: d.cfg.templateName, hasMenu: !!d.cfg.menu, transferTo: d.cfg.transferTo, results: d.results || [], dryRun: !!d.dryRun, trial: !!d.trial, scheduledFor: d.scheduledFor || null })

  // Places (or validates, in preview) the call to every target; records it for Recent / Redial.
  async function run(chatId, body, cfg, { trial = false, ip = null } = {}) {
    const rate = rateOf(cfg)
    if (!trial) {
      const bal = await w.balance(chatId)
      if (bal < Math.max(MIN_WALLET, rate)) return { status: 402, body: { error: 'insufficient_balance', message: `Quick IVR calls bill about $${rate.toFixed(2)}/min from your wallet. They need at least $${Math.max(MIN_WALLET, rate).toFixed(2)} in it; your balance is $${bal.toFixed(2)}.`, cost: Math.max(MIN_WALLET, rate) } }
    }
    const doc = { _id: uid(), chatId, at: new Date(), body: { ...body, scheduleAt: undefined }, cfg, trial, dryRun: dryRun(), ...(ip ? { ip } : {}) }
    if (!trial && dryRun()) callerIds.rememberLast(chatId, cfg.callerId, cfg.showAs)
    if (dryRun()) {
      doc.results = cfg.targets.map(to => ({ to, ok: true, preview: true, callControlId: cfg.mode === 'otp' ? otpSim.start(chatId, to, cfg) : null }))
      await history.insertOne(doc)
      const what = cfg.mode === 'otp' ? `ask for a ${cfg.otp.length}-digit code` : cfg.menu ? `route keys ${Object.keys(cfg.menu).join(', ')}` : `transfer to ${cfg.transferTo} on key ${cfg.activeKeys.join('/')}`
      return { status: 202, body: { dryRun: true, rate, count: cfg.targets.length, callId: doc._id, results: doc.results, mode: cfg.mode, ...(cfg.skipped?.length ? { skipped: cfg.skipped } : {}), message: `Preview mode: ${cfg.targets.length} call(s) validated (${what}) but not dialed.${cfg.mode === 'otp' ? ' A simulated call below lets you try Accept / Decline.' : ''}` } }
    }
    const results = []
    for (const to of cfg.targets) {
      const r = await voiceService.initiateOutboundIvrCall(engineParams(chatId, cfg, to, trial)).catch(e => ({ error: e.message }))
      results.push({ to, ok: !r?.error, error: r?.error ? strip(r.error) : null, callControlId: r?.callControlId || null, ...(r?.callerUsed ? { callerUsed: r.callerUsed } : {}), ...(r?.callerIdRejected && cfg.showAs ? { callerIdRejected: true } : {}) })
    }
    doc.results = results
    await history.insertOne(doc)
    log(`[CloudIVR-Web] quick IVR ${cfg.callerId} → ${cfg.targets.join(',')} (${cfg.mode}${cfg.menu ? '+menu' : ''}) by ${chatId}`)
    const ok = results.filter(r => r.ok).length
    if (!ok) return { status: 424, body: { error: 'call_failed', message: results[0]?.error || 'The call could not be started.', results } }
    const swapped = results.find(r => r.callerUsed)
    const cidRefused = !swapped && cfg.showAs && results.some(r => r.callerIdRejected)
    return { status: 201, body: { started: ok, results, rate, callId: doc._id, mode: cfg.mode, ...(cfg.skipped?.length ? { skipped: cfg.skipped } : {}), ...(swapped ? { callerUsed: swapped.callerUsed, notice: `Your number ${cfg.showAs || cfg.callerId} can't be shown as caller ID right now, so this call went out from ${swapped.callerUsed}.` } : {}), ...(cidRefused ? { callerUsed: cfg.callerId, notice: `${cfg.showAs} can't be shown as caller ID right now (only numbers verified with us can be shown), so this call went out from ${cfg.callerId}.` } : {}) } }
  }

  // Preview the personalized script for the first few contacts before dialing (and who would be skipped).
  router.post('/calls/quick/preview', h(async (req, res) => {
    const { cfg, err } = await buildCall(req.webChatId, req.body)
    if (err) return bad(res, ...err)
    if (!cfg.personalize?.on) return res.json({ personalized: false, samples: [], skipped: [] })
    res.json({
      personalized: true, tokens: cfg.personalize.tokens, fallback: cfg.personalize.fallback,
      samples: cfg.targets.slice(0, 5).map(to => ({ number: to, text: cfg.leadText[to] })),
      skipped: cfg.skipped, total: cfg.targets.length,
    })
  }))

  router.get('/outbound/templates', (req, res) => res.json(templates()))
  router.post('/outbound/fill', h(async (req, res) => {
    const names = (Array.isArray(req.body.names) ? req.body.names : []).slice(0, 20).map(String)
    res.json({ values: Object.fromEntries(names.map(n => [n, ivrOb.generatePlaceholderValue(n)]).filter(([, v]) => v)) })
  }))

  router.post('/calls/quick', h(async (req, res) => {
    const chatId = req.webChatId
    const { cfg, err } = await buildCall(chatId, req.body)
    if (err) return bad(res, ...err)
    if (req.body.scheduleAt) {
      if (!phoneConfig.canAccessFeature(cfg.callerPlan, 'ivrSchedule')) return bad(res, 403, 'plan_upgrade_required', `Scheduling Quick IVR calls is on ${phoneConfig.planNeed('ivrSchedule')}.`)
      const at = new Date(req.body.scheduleAt)
      if (isNaN(at.getTime()) || at.getTime() < Date.now() + 4 * 60000 || at.getTime() > Date.now() + 30 * 86400000) return bad(res, 400, 'invalid_schedule', 'Schedule between 5 minutes and 30 days from now.')
      const docs = cfg.targets.map(to => ({
        _id: uid(), chatId, web: true, scheduledAt: at, createdAt: new Date(), status: dryRun() ? 'preview' : 'pending',
        ivrObData: { ...engineParams(chatId, cfg, to, false), targetNumber: to, callerProvider: caller?.provider || 'telnyx' },
      }))
      await scheduled.insertMany(docs)
      return res.status(201).json({ scheduled: docs.length, scheduledFor: at, dryRun: dryRun(), message: dryRun() ? 'Preview mode: saved to your schedule but it will not dial.' : null })
    }
    const r = await run(chatId, req.body, cfg)
    res.status(r.status).json(r.body)
  }))

  router.get('/calls/scheduled', h(async (req, res) => {
    // Preview-mode entries never dial; once their time passes they count as done.
    await scheduled.updateMany({ chatId: req.webChatId, web: true, status: 'preview', scheduledAt: { $lt: new Date() } }, { $set: { status: 'completed', previewOnly: true } })
    const list = await scheduled.find({ chatId: req.webChatId, web: true }).sort({ scheduledAt: -1 }).limit(30).toArray()
    res.json({ calls: list.map(s => ({ id: s._id, scheduledFor: s.scheduledAt, status: s.status, to: s.ivrObData?.targetNumber, callerId: s.ivrObData?.callerId, templateName: s.ivrObData?.templateName, error: s.error ? strip(s.error) : null })) })
  }))
  router.delete('/calls/scheduled/:id', h(async (req, res) => {
    const r = await scheduled.updateOne({ _id: String(req.params.id), chatId: req.webChatId, status: { $in: ['pending', 'preview'] } }, { $set: { status: 'cancelled', cancelledAt: new Date() } })
    if (!r.modifiedCount) return bad(res, 404, 'not_found', 'That scheduled call is not waiting any more.')
    res.json({ cancelled: true })
  }))

  router.get('/calls/history', h(async (req, res) => {
    const list = await history.find({ chatId: req.webChatId }).sort({ at: -1 }).limit(20).toArray()
    res.json({ calls: list.map(publicCall) })
  }))
  router.get('/calls/recent', h(async (req, res) => {
    const list = await history.find({ chatId: req.webChatId, trial: { $ne: true } }).sort({ at: -1 }).limit(50).toArray()
    res.json({ numbers: [...new Set(list.flatMap(d => d.cfg.targets))].slice(0, 10) })
  }))
  router.post('/calls/history/:id/redial', h(async (req, res) => {
    const prev = await history.findOne({ _id: String(req.params.id), chatId: req.webChatId })
    if (!prev || prev.trial) return bad(res, 404, 'not_found', 'Call not found.')
    const { cfg, err } = await buildCall(req.webChatId, prev.body)
    if (err) return bad(res, ...err)
    if (!businessTier(cfg.callerPlan)) return bad(res, 403, 'plan_upgrade_required', 'Redial is on the Business plan.')
    const r = await run(req.webChatId, prev.body, cfg)
    res.status(r.status).json(r.body)
  }))

  // Presets: a saved call setup (everything except the numbers to call). Business plan (saved ones stay listed on Pro).
  router.get('/calls/presets', h(async (req, res) => res.json({ presets: (await getPrefs(req.webChatId)).ivrPresets || [] })))
  router.post('/calls/presets', h(async (req, res) => {
    const chatId = req.webChatId, name = String(req.body.name || '').trim().slice(0, 40)
    if (!name) return bad(res, 400, 'invalid_name', 'Name the preset.')
    const setup = { ...(req.body.setup || {}) }
    delete setup.targets; delete setup.to; delete setup.scheduleAt
    const { cfg, err } = await buildCall(chatId, { ...setup, to: '+14155550100' })
    if (err) return bad(res, ...err)
    if (!phoneConfig.canAccessFeature(cfg.callerPlan, 'ivrPresets')) return bad(res, 403, 'plan_upgrade_required', `Saving call presets is on ${phoneConfig.planNeed('ivrPresets')}.`)
    const list = ((await getPrefs(chatId)).ivrPresets || []).filter(p => p.name.toLowerCase() !== name.toLowerCase())
    if (list.length >= MAX_PRESETS) return bad(res, 400, 'too_many_presets', `Up to ${MAX_PRESETS} presets — delete one first.`)
    const preset = { id: uid(), name, setup, hasMenu: !!cfg.menu, mode: cfg.mode, menu: cfg.menu, createdAt: new Date() }
    await prefs.updateOne({ _id: chatId }, { $set: { ivrPresets: [preset, ...list], updatedAt: new Date() } }, { upsert: true })
    res.status(201).json({ preset })
  }))
  router.delete('/calls/presets/:id', h(async (req, res) => {
    const list = (await getPrefs(req.webChatId)).ivrPresets || []
    const next = list.filter(p => p.id !== String(req.params.id))
    if (next.length === list.length) return bad(res, 404, 'not_found', 'Preset not found.')
    await prefs.updateOne({ _id: req.webChatId }, { $set: { ivrPresets: next } })
    res.json({ deleted: true })
  }))

  router.get('/calls/menu-stats', h(async (req, res) => res.json(await voiceService.getOutboundMenuAnalytics(String(req.webChatId), 30))))

  // Code collection: live state of a call and the Accept / Decline / Hang up decision (bot: Confirm / Reject / Hang up).
  router.get('/calls/otp/:ccid', h(async (req, res) => {
    const st = otpState(req.webChatId, String(req.params.ccid), voiceService)
    if (!st) return bad(res, 404, 'not_found', 'That call is not available any more.')
    res.json(pubOtp(st))
  }))
  router.post('/calls/otp/:ccid', h(async (req, res) => {
    const ccid = String(req.params.ccid), action = String(req.body?.action || '')
    const message = String(req.body?.message || '').replace(/\s+/g, ' ').trim().slice(0, 300)
    if (!['accept', 'decline', 'replay', 'hangup'].includes(action)) return bad(res, 400, 'invalid_action', 'Choose accept, decline, replay or hang up.')
    if (ccid.startsWith('pv_')) return require('./ivr-connections').previewResolve(req.webChatId, ccid) ? res.json({ id: ccid, kind: 'ivr', state: { accept: 'accepted', replay: 'replayed', hangup: 'hung_up' }[action] || 'declined', preview: true }) : bad(res, 409, 'not_waiting', 'This example is no longer showing.')
    // A keypad-menu caller on hold for Accept / Decline (inbound).
    if (voiceService.pendingIvrConfirms && voiceService.pendingIvrConfirms(req.webChatId).some(o => o.id === ccid)) {
      const r = await voiceService.resolveIvrConfirm(ccid, action, req.webChatId, message)
      if (r?.error === 'no_replay') return bad(res, 400, 'no_replay', 'This key has nothing to type again — choose Accept or Decline.')
      if (r?.error) return bad(res, 409, 'not_waiting', 'This call is not waiting for your answer any more.')
      return res.json({ id: ccid, kind: 'ivr', ...r })
    }
    const st = otpState(req.webChatId, ccid, voiceService)
    if (!st) return bad(res, 404, 'not_found', 'That call is not available any more.')
    if (st.state !== 'code') return bad(res, 409, 'not_waiting', 'This call is not waiting for your answer any more.')
    if (otpSim.has(ccid)) otpSim.decide(ccid, action)
    else {
      const r = await voiceService.resolveOtp(ccid, action, message)
      if (r?.error) return bad(res, 409, 'not_waiting', 'This call is not waiting for your answer any more.')
    }
    res.json(pubOtp(otpState(req.webChatId, ccid, voiceService)))
  }))

  // Free call typing fixes: 10-digit US/CA numbers get +1, key 1 connects back to the called number when left empty.
  const nanp = (v) => { const d = String(v || '').replace(/[^\d+]/g, ''); return /^1?[2-9]\d{2}[2-9]\d{6}$/.test(d) ? `+${d.length === 10 ? '1' : ''}${d}` : v }
  const trialBody = (b = {}) => {
    const to = nanp(b.to), transferTo = nanp(b.transferTo)
    return { ...b, to, transferTo: b.mode !== 'otp' && !String(transferTo || '').trim() ? to : transferTo }
  }
  // One free Quick IVR call from our shared number for accounts without a VoIP number (the bot's "Quick IVR Call — 1 Free").
  const busyMsg = 'Your free call is still going. If nobody answered, you can try again in a few minutes.'
  router.get('/calls/trial', h(async (req, res) => res.json(await trialStatus(db, numbersApi, req.webChatId))))
  router.post('/calls/trial', h(async (req, res) => {
    const chatId = req.webChatId
    const t = await trialStatus(db, numbersApi, chatId)
    if (!t.available) return bad(res, 403, 'trial_used', 'The free Quick IVR call is for accounts without a VoIP number, once.')
    if (t.inProgress) return bad(res, 409, 'trial_in_progress', busyMsg)
    const { cfg, err } = await buildCall(chatId, trialBody(req.body), { trial: true })
    if (err) return bad(res, ...err)
    const ip = require('./auth').clientIp(req)
    const blocked = await trialGuard.trialBlock(db, { chatId, ip, numbers: [...cfg.targets, cfg.transferTo], account: req.webUser })
    if (blocked) {
      log(`[CloudIVR-Web] free call refused (${blocked}) for ${chatId} → ${cfg.targets.join(',')} from ${ip}`)
      return bad(res, 403, 'trial_used', trialGuard.MESSAGES[blocked])
    }
    const now = new Date()
    const claim = await prefs.updateOne({ _id: chatId, ivrTrialUsed: { $ne: true }, $or: [{ ivrTrialPendingAt: null }, { ivrTrialPendingAt: { $lt: new Date(now - TRIAL_HOLD_MS) } }] }, { $set: { ivrTrialPendingAt: now } }, { upsert: true }).catch(() => ({ modifiedCount: 0, upsertedCount: 0 }))
    if (!claim.modifiedCount && !claim.upsertedCount) return bad(res, 409, 'trial_in_progress', busyMsg)
    const r = await run(chatId, req.body, cfg, { trial: true, ip })
    if (r.status >= 400) await prefs.updateOne({ _id: chatId }, { $unset: { ivrTrialPendingAt: '' } })
    else if (dryRun()) await prefs.updateOne({ _id: chatId }, { $set: { ivrTrialUsed: true, ivrTrialAt: now }, $unset: { ivrTrialPendingAt: '' } })
    res.status(r.status).json({ ...r.body, trial: await trialStatus(db, numbersApi, chatId) })
  }))

  // Saved voice + speed for every new AI voice message (Business "consistent voice").
  router.get('/prefs/voice', h(async (req, res) => {
    const p = await getPrefs(req.webChatId)
    res.json({ voice: p.ttsVoice || null, speed: p.ttsSpeed || null, canSave: (await numbersApi.myNumbers(req.webChatId)).some(n => n.status === 'active' && phoneConfig.canAccessFeature(n.plan, 'consistentVoice')) })
  }))
  router.put('/prefs/voice', h(async (req, res) => {
    const nums = await numbersApi.myNumbers(req.webChatId)
    if (!nums.some(n => n.status === 'active' && phoneConfig.canAccessFeature(n.plan, 'consistentVoice'))) return bad(res, 403, 'plan_upgrade_required', `Saving a default voice is on ${phoneConfig.planNeed('consistentVoice')}.`)
    const voice = req.body.voice ? String(req.body.voice).slice(0, 40) : null
    const speed = req.body.speed ? Math.min(1.5, Math.max(0.5, Number(req.body.speed) || 1)) : null
    await prefs.updateOne({ _id: req.webChatId }, { $set: { ttsVoice: voice, ttsSpeed: speed, updatedAt: new Date() } }, { upsert: true })
    res.json({ voice, speed })
  }))
}

module.exports = { cleanRows, routes, templates, cleanMenu, firstForward, parseTargets, trialStatus, pendingOtp }
