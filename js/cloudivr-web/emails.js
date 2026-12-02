'use strict'
// CloudIVR web emails. Every minute a scanner turns new records into emails — sign-ups (welcome), wallet top-ups,
// number purchases / renewals / upgrades, finished campaigns, voicemails and missed calls — and every 5 minutes it checks
// number renewals (3-day reminder, failed renewal, paused) and wallet levels (low / empty). Monday 08:00 UTC: weekly
// summary. Each email has one key in webEmailLog (_id), so it goes out once across restarts and app instances.
// Preview (WEB_CLOUDIVR_DRY_RUN=true) records the email + HTML instead of sending, unless WEB_EMAILS_LIVE=true.
const crypto = require('crypto')
const schedule = require('node-schedule')
const { isWebChatId } = require('./notify')
const notify = require('./notify')
const { secret, sendMail, isAdmin } = require('./auth')
const { appPathPrefix, parseDomain } = require('./domain-guard')
const { walletOps, round2 } = require('./wallet')
const { supportLink } = require('./support')
const T = require('./email-templates')
const { LIVE_MOBILE, LIVE_TEXTING } = require('./numbers')

const GROUPS = { weekly: 'weekly', daily: 'daily', campaignDone: 'campaigns', voicemail: 'voicemail', aiMessage: 'receptionist', missed: 'missed' }
const OPTIONAL = Object.values(GROUPS)
const DEFAULTS = { weekly: true, daily: false, campaigns: true, voicemail: true, receptionist: true, missed: true, marketing: false, lowBalanceAt: 10 }
const LANGS = ['en', 'fr', 'es']
const EMPTY_AT = 0.5
const TEXTING_STEPS = ['verify', 'loa', 'documents', 'admin_docs', 'review', 'active', 'rejected', 'failed']
const RANK = { ok: 0, low: 1, empty: 2 }
const DAY = 86400000
const LOOKBACK = 6 * 3600000
const PTX = { purchase: 'numberLive', purchase_sub: 'numberLive', renew: 'renewed', restore: 'renewed', auto_renew: 'renewed', upgrade: 'upgraded' }
const NOT_CALLS = new Set(['sms', 'sms_out', 'fax', 'connection_fee', 'overage_charge', 'sip_per_minute', 'twilio_bridge_per_minute', 'twilio_per_minute_overage', 'call_recording', 'ivr_transfer_leg'])
const OUT = new Set(['outbound_ivr', 'outbound_ivr_bulk', 'outbound_sip', 'outbound_call'])
const PLAN_RANK = { starter: 1, standard: 2, pro: 3, business: 4 }
const dryRun = () => process.env.WEB_CLOUDIVR_DRY_RUN === 'true'
const live = () => !dryRun() || process.env.WEB_EMAILS_LIVE === 'true'
const bad = (res, status, error, message) => res.status(status).json({ error, message })
const firstName = (s) => String(s || '').trim().split(/\s+/)[0].slice(0, 40)

function site() {
  const b = String(process.env.WEB_APP_URL || '').replace(/\/+$/, '')
  if (b) return b
  const d = parseDomain(process.env.CLOUDIVR_WEB_DOMAIN)
  return d ? `https://${d}` : ''
}
const appUrl = (path) => `${site()}${appPathPrefix(site())}${path}`
const sig = (chatId, group) => crypto.createHmac('sha256', secret()).update(`email-off:${chatId}:${group}`).digest('hex').slice(0, 32)
const offUrl = (chatId, group) => `${site()}/api/cloudivr-web/public/email/off?u=${chatId}&g=${group}&t=${sig(chatId, group)}`
const sigOk = (u, g, t) => {
  if (!/^\d{16}$/.test(u) || !OPTIONAL.includes(g)) return false
  const a = Buffer.from(String(t)), b = Buffer.from(sig(u, g))
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}

function createEmails(db, { log = console.log } = {}) {
  const accounts = db.collection('webAccounts'), prefs = db.collection('webPrefs'), sent = db.collection('webEmailLog'), meta = db.collection('webEmailState')
  sent.createIndex({ chatId: 1, at: -1 }).catch(() => {})
  sent.createIndex({ at: 1 }, { expireAfterSeconds: 180 * 86400 }).catch(() => {})
  const w = walletOps(db)

  async function profile(chatId) {
    const [acc, p] = await Promise.all([accounts.findOne({ _id: Number(chatId) }), prefs.findOne({ _id: String(chatId) })])
    return { acc, lang: LANGS.includes(p?.lang) ? p.lang : 'en', email: { ...DEFAULTS, ...(p?.emailPrefs || {}) } }
  }

  function build(type, data, pr) {
    const chatId = String(pr.acc._id), group = GROUPS[type]
    return T.render(type, data, { lang: pr.lang, name: firstName(pr.acc.name), email: pr.acc.email, base: site(), app: appUrl, group, offUrl: group ? offUrl(chatId, group) : null, supportUrl: supportLink() || null })
  }

  // Sends one email for `key` (never twice). `force` = a test email (ignores the on/off switches). → true when sent/recorded.
  async function send(chatId, type, data, key, { force = false, email = null } = {}) {
    let pr = await profile(chatId)
    if (!pr.acc && email) pr = { acc: { _id: chatId, email, name: '' }, lang: 'en', email: { ...DEFAULTS } } // landing test-call visitor without an account
    if (!pr.acc?.email || pr.acc.disabled) return false
    const group = GROUPS[type]
    if (!force && group && pr.email[group] === false) { await sent.insertOne({ _id: key, chatId: String(chatId), type, at: new Date(), ok: 'off' }).catch(() => {}); return false }
    if (!force && type === 'voicemail' && String(data.forwardedTo || '').toLowerCase() === pr.acc.email.toLowerCase()) return false // already gets the MP3 email
    try { await sent.insertOne({ _id: key, chatId: String(chatId), type, at: new Date() }) } catch (e) { if (e.code === 11000) return false; throw e }
    const { subject, html } = build(type, data, pr)
    let ok = 'preview'
    if (live()) {
      const extra = group ? { headers: { 'List-Unsubscribe': `<${offUrl(String(chatId), group)}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } } : undefined
      ok = await sendMail(pr.acc.email, subject, html, undefined, extra).catch(e => { log(`[CloudIVR-Email] ${type} → ${chatId} failed: ${e.message}`); return false })
    }
    await sent.updateOne({ _id: key }, { $set: { to: pr.acc.email, subject, lang: pr.lang, ok, ...(live() ? {} : { html }) } })
    return true
  }

  // Web accounts' numbers: byChat chatId → { createdAt, numbers, mobile }, byPhone phone → { chatId, num }.
  // `mobile` = USA mobile numbers (two-way SMS lines): counted in weekly and wallet emails; their renewal reminders come from Spenza.
  async function webNumbers() {
    const accs = await accounts.find({ disabled: { $ne: true } }, { projection: { _id: 1, createdAt: 1 } }).toArray()
    const ids = accs.map(a => String(a._id))
    const [docs, lines, texting] = await Promise.all([
      db.collection('phoneNumbersOf').find({ _id: { $in: ids } }).toArray(),
      db.collection('esimLines').find({ chatId: { $in: ids }, kind: 'mobile', status: { $in: LIVE_MOBILE } }).toArray(),
      db.collection('hostedSms').find({ chatId: { $in: ids }, status: { $in: LIVE_TEXTING } }).toArray(),
    ])
    const created = new Map(accs.map(a => [String(a._id), a.createdAt]))
    const byChat = new Map(), byPhone = new Map()
    const entry = (id) => { if (!byChat.has(id)) byChat.set(id, { createdAt: created.get(id), numbers: [], mobile: [] }); return byChat.get(id) }
    for (const d of docs) {
      const numbers = (d.val?.numbers || []).filter(n => n.status !== 'released')
      entry(String(d._id)).numbers = numbers
      for (const n of numbers) byPhone.set(n.phoneNumber, { chatId: String(d._id), num: n })
    }
    for (const d of lines) entry(String(d.chatId)).mobile.push({ phoneNumber: d.phoneNumber || null, plan: 'mobile', planPrice: Number(d.price) || 0, status: d.status, expiresAt: d.expiresAt || null, autoRenew: d.autoRenew !== false, mobile: true })
    // Landline to Texting numbers ride in `mobile` too (platform numbers; their billing notices come from hosted-sms).
    for (const d of texting) entry(String(d.chatId)).mobile.push({ phoneNumber: d.phoneNumber, plan: 'texting', planPrice: require('../hosted-sms.js').pub(d).monthly, status: d.status, expiresAt: d.planNumber ? null : d.nextBillAt || null, autoRenew: true, texting: true })
    return { byChat, byPhone }
  }

  let since = null
  async function cursor() {
    if (!since) {
      const r = await meta.findOneAndUpdate({ _id: 'scanner' }, { $setOnInsert: { since: new Date() } }, { upsert: true, returnDocument: 'after' })
      since = new Date((r && r.value !== undefined ? r.value : r).since)
    }
    return new Date(Math.max(since.getTime(), Date.now() - LOOKBACK))
  }

  function ptxData(t, nums) {
    const n = nums.byPhone.get(t.phoneNumber)?.num || {}
    const phone = t.phoneNumber, plan = n.plan || t.plan
    if (t.action === 'upgrade') return async () => ({ phone, from: t.oldPlan, to: t.newPlan, fromName: T.planName(t.oldPlan), toName: T.planName(t.newPlan), amount: Number(t.amount) || 0 })
    if (PTX[t.action] === 'numberLive') return async () => ({ phone, plan, planName: T.planName(plan), country: n.countryName || null, expiresAt: n.expiresAt || null, price: Number(n.planPrice ?? t.amount) || 0 })
    return async () => ({ phone, plan, planName: T.planName(plan), amount: Number(t.amount) || 0, expiresAt: n.expiresAt || null, balance: await w.balance(t.chatId), restore: t.action === 'restore' })
  }

  async function campaignData(id) {
    const c = await db.collection('bulkCallCampaigns').findOne({ id })
    const s = c.stats || {}
    return {
      id, name: c.name || c.agentName || c.audioName || 'Campaign', callerId: c.callerId, cancelled: c.status === 'cancelled', mode: c.mode,
      duration: c.startedAt && c.completedAt ? Math.round((new Date(c.completedAt) - new Date(c.startedAt)) / 1000) : 0,
      stats: s, rate: s.total ? Math.round(((s.answered || 0) / s.total) * 100) : 0, notDialed: (c.leads || []).filter(l => l.notCalled).length,
      engagement: await engagementOf(c),
    }
  }
  async function engagementOf(c) {
    try {
      const agg = await db.collection('phoneLogs').aggregate([{ $match: { campaignId: c.id, type: 'BulkIVR' } }, { $group: { _id: null, amt: { $sum: '$charge' } } }]).toArray()
      return require('../bulk-engagement').engagementOf(c, agg[0] ? +agg[0].amt : null)
    } catch (_) { return null }
  }

  // New records since the last look → jobs { chatId, type, key, data() } (missed calls: { items } grouped per number).
  async function events(from, nums) {
    const iso = from.toISOString(), jobs = []
    for (const a of await accounts.find({ createdAt: { $gte: from } }, { projection: { _id: 1 } }).toArray()) {
      jobs.push({ chatId: String(a._id), type: 'welcome', key: `welcome:${a._id}`, data: async () => ({}) })
    }
    for (const t of await db.collection('transactions').find({ type: 'wallet-topup', createdAt: { $gte: from } }, { projection: { chatId: 1, amount: 1 } }).toArray()) {
      if (isWebChatId(t.chatId)) jobs.push({ chatId: String(t.chatId), type: 'topup', key: `topup:${t._id}`, data: async () => ({ amount: Number(t.amount) || 0, balance: await w.balance(t.chatId) }) })
    }
    for (const t of await db.collection('phoneTransactions').find({ timestamp: { $gte: iso }, action: { $in: Object.keys(PTX) } }).toArray()) {
      if (isWebChatId(t.chatId)) jobs.push({ chatId: String(t.chatId), type: PTX[t.action], key: `ptx:${t._id}`, data: ptxData(t, nums) })
    }
    const camps = await db.collection('bulkCallCampaigns').find({ completedAt: { $gte: from }, status: { $in: ['completed', 'cancelled'] }, startedAt: { $ne: null }, reportPending: { $ne: true } }, { projection: { id: 1, chatId: 1 } }).toArray()
    for (const c of camps) if (isWebChatId(c.chatId)) jobs.push({ chatId: String(c.chatId), type: 'campaignDone', key: `campaign:${c.id}`, data: () => campaignData(c.id) })
    // Free-call nudge: signed up 24 h ago, still hasn't made the free Quick IVR call and has no calling number.
    const dayAgo = new Date(Date.now() - DAY), scanned = new Date(from.getTime() - DAY)
    for (const a of await accounts.find({ createdAt: { $gte: scanned, $lt: dayAgo }, disabled: { $ne: true } }, { projection: { _id: 1 } }).toArray()) {
      const id = String(a._id)
      const [st, tried, hasNum] = await Promise.all([db.collection('state').findOne({ _id: `ivrTrialUsed_${id}`, val: true }), db.collection('webQuickCalls').findOne({ chatId: id, trial: true }), nums.byChat.get(id)?.numbers?.length])
      if (!st && !tried && !hasNum) jobs.push({ chatId: id, type: 'tryNudge', key: `trynudge:${id}`, data: async () => ({}) })
    }
    // Welcome back (once): signed up 2+ days ago and never came back after the first hour.
    for (const a of await accounts.find({ createdAt: { $lt: new Date(Date.now() - 2 * DAY) }, disabled: { $ne: true }, $expr: { $lt: [{ $ifNull: ['$lastLoginAt', '$createdAt'] }, { $add: ['$createdAt', 3600e3] }] } }, { projection: { _id: 1 } }).toArray()) {
      const id = String(a._id)
      if (nums.byChat.get(id)?.numbers?.length) continue
      jobs.push({ chatId: id, type: 'welcomeBack', key: `welcomeback:${id}`, data: async () => ({ tried: !!(await db.collection('webQuickCalls').findOne({ chatId: id, trial: true })) }) })
    }
    // Follow-up ~3 minutes after a free call (Quick IVR trial, or the landing-page test call matched to its email).
    const lag = 3 * 60000, fromLag = new Date(from.getTime() - lag), toLag = new Date(Date.now() - lag)
    for (const q of await db.collection('webQuickCalls').find({ trial: true, at: { $gte: fromLag, $lt: toLag } }, { projection: { chatId: 1 } }).toArray()) {
      jobs.push({ chatId: String(q.chatId), type: 'tryFollowup', key: `tryfollow:${q.chatId}`, data: async () => ({ kind: 'quick' }) })
    }
    for (const t of await db.collection('webTryCalls').find({ createdAt: { $gte: fromLag, $lt: toLag } }, { projection: { email: 1, triedEmail: 1, noAnswer: 1 } }).toArray()) {
      const email = String(t.triedEmail || t.email || '').split('#')[0].toLowerCase()
      if (!email) continue
      const acc = await accounts.findOne({ email }, { projection: { _id: 1 } })
      jobs.push({ chatId: acc ? String(acc._id) : `try:${t._id}`, type: 'tryFollowup', key: `tryfollow:${email}`, email: acc ? null : email, data: async () => ({ kind: 'landing', noAnswer: !!t.noAnswer }) })
    }
    const logs = await db.collection('phoneLogs').find({ timestamp: { $gte: iso }, type: { $in: ['voicemail', 'missed'] } }, { projection: { phoneNumber: 1, from: 1, type: 1, duration: 1, transcript: 1, timestamp: 1 } }).toArray()
    const missed = new Map()
    for (const l of logs) {
      const own = nums.byPhone.get(l.phoneNumber)
      if (!own) continue
      if (l.type === 'voicemail') {
        jobs.push({ chatId: own.chatId, type: 'voicemail', key: `vm:${l._id}`, data: async () => ({ from: l.from, to: l.phoneNumber, duration: l.duration || 0, transcript: l.transcript || null, forwardedTo: own.num.features?.voicemail?.forwardToEmail || null }) })
      } else {
        if (!missed.has(l.phoneNumber)) missed.set(l.phoneNumber, { chatId: own.chatId, type: 'missed', items: [] })
        missed.get(l.phoneNumber).items.push({ key: `missed:${l._id}`, from: l.from, at: l.timestamp })
      }
    }
    for (const [to, j] of missed) jobs.push({ ...j, data: async (items) => ({ to, calls: items.map(i => ({ from: i.from, at: i.at })) }) })
    // AI receptionist: a caller left a message or booked a visit.
    const aiq = { direction: 'inbound', endedAt: { $gte: from }, $or: [{ message: { $ne: null } }, { booking: { $ne: null } }] }
    for (const c of await db.collection('aiCalls').find(aiq, { projection: { id: 1, chatId: 1, agentName: 1, number: 1, other: 1, message: 1, booking: 1, summary: 1 } }).toArray()) {
      if (isWebChatId(c.chatId)) jobs.push({ chatId: String(c.chatId), type: 'aiMessage', key: `aimsg:${c.id}`, data: async () => ({ agent: c.agentName, from: c.other, to: c.number, message: c.message || null, booking: c.booking ? { day: c.booking.day, time: c.booking.time } : null, summary: c.summary || null }) })
    }
    return jobs
  }

  const nextRenewal = (list) => {
    const n = list.filter(x => x.status === 'active' && new Date(x.expiresAt) > new Date()).sort((a, b) => String(a.expiresAt).localeCompare(String(b.expiresAt)))[0]
    return n ? { phone: n.phoneNumber, expiresAt: n.expiresAt, price: Number(n.planPrice) || 0 } : null
  }

  // Abandoned web deposits: one reminder ~1 h after, one ~24 h after; stops once paid, cancelled or paid another way.
  async function depositNudges() {
    const now = Date.now(), jobs = []
    const deps = await db.collection('webDeposits').find({ createdAt: { $gte: new Date(now - 48 * 3600e3), $lt: new Date(now - 3600e3) } }).toArray()
    for (const d of deps) {
      if (!isWebChatId(d.chatId)) continue
      const paid = await db.collection('transactions').findOne({ chatId: String(d.chatId), type: 'wallet-topup', $or: [{ 'metadata.ref': d.ref }, { createdAt: { $gte: d.createdAt } }] })
      if (paid) continue
      let link = '/app/wallet', order = null
      if (d.forNumber) {
        order = await db.collection('webNumberOrders').findOne({ chatId: d.chatId, phoneNumber: d.forNumber }, { sort: { createdAt: -1 } })
        if (!order || !['awaiting_payment', 'underpaid'].includes(order.status)) continue
        link = `/app/orders/${encodeURIComponent(order._id)}`
      }
      const stage = now - d.createdAt.getTime() >= DAY ? '24h' : '1h'
      const key = `depnudge:${d.ref}:${stage}`
      jobs.push({ chatId: String(d.chatId), type: 'depositNudge', key, data: async () => {
        if (!(await db.collection('webNotifications').findOne({ chatId: String(d.chatId), 'meta.nudge': key }))) {
          await notify.push(d.chatId, `💳 Your $${d.amountUsd} ${d.coin || 'crypto'} deposit is still waiting${d.forNumber ? ` — it finishes your ${d.forNumber} order` : ''}. Tap to finish paying.`, null, { kind: 'wallet', meta: { link, nudge: key } }).catch(() => {})
        }
        return { amount: d.amountUsd, coin: d.coin || 'crypto', phone: d.forNumber || null, link, stage }
      } })
    }
    return jobs
  }

  // Renewal reminders, failed renewals and paused numbers.
  function numberStates(nums) {
    const now = Date.now(), jobs = []
    for (const [chatId, { numbers }] of nums.byChat) {
      for (const n of numbers) {
        const phone = n.phoneNumber, planName = T.planName(n.plan), price = Number(n.planPrice) || 0
        if (n.status === 'suspended' && n._holdUntil && new Date(n._holdUntil).getTime() - now > 5 * DAY) {
          jobs.push({ chatId, type: 'suspended', key: `suspended:${phone}:${n._holdUntil}`, data: async () => ({ phone, planName, holdUntil: n._holdUntil }) })
        }
        if (n.status !== 'active' || !(price > 0)) continue
        const exp = new Date(n.expiresAt).getTime()
        if (n._graceUntil && new Date(n._graceUntil).getTime() > now) {
          jobs.push({ chatId, type: 'renewFailed', key: `grace:${phone}:${n._graceUntil}`, data: async () => { const balance = await w.balance(chatId); return { phone, price, balance, shortfall: round2(Math.max(0, price - balance)), graceUntil: n._graceUntil } } })
        } else if (exp > now && exp - now <= 3 * DAY) {
          const soon = async () => { const balance = await w.balance(chatId); return { phone, planName, price, expiresAt: n.expiresAt, autoRenew: !!n.autoRenew, balance, shortfall: round2(Math.max(0, price - balance)) } }
          // Lines that renew get one email only when the wallet is short (walletShort below); these are lines that END.
          if (n.autoRenew) continue
          if (exp - now > DAY) jobs.push({ chatId, type: 'renewSoon', key: `renewsoon:${phone}:${n.expiresAt}`, data: soon })
          else jobs.push({ chatId, type: 'renewSoon', key: `renewsoon1:${phone}:${n.expiresAt}`, data: soon })
        }
      }
    }
    return jobs
  }

  // Wallet too low for charges due in the next 3 days (plans, extras, Texting Numbers, eSIMs, fax): 3 days and 1 day before.
  async function walletShort(nums) {
    const cal = require('../renewal-calendar'), jobs = []
    for (const [chatId] of nums.byChat) {
      const s = cal.shortSoon(await cal.forAccount(db, chatId, { days: 4 }))
      if (s) jobs.push({ chatId, type: 'renewSoon', key: `walletshort:${chatId}:${s.date.slice(0, 10)}:${s.stage}`, data: async () => ({ phone: s.first.phone || s.first.title, planName: s.count > 1 ? `${s.count} renewals` : s.first.title, price: s.due, expiresAt: s.date, autoRenew: true, balance: s.balance, shortfall: s.shortBy }) })
    }
    return jobs
  }

  // A phone app still uses a SIP login that was replaced: one email per old login (Inbox notice comes from the sweep).
  async function sipOldLogins() {
    return (await require('../sip-old-login-sweep').candidates(db)).filter(c => isWebChatId(c.chatId))
      .map(c => ({ chatId: c.chatId, type: 'sipOldLogin', key: `sipold:${c.old}`, data: async () => ({ phone: c.phone, old: c.old, current: c.current, lastAt: c.lastAt }) }))
  }

  // Low / empty wallet: one email each time the balance drops a level (ok → low → empty); topping up resets it.
  async function walletLevels(nums) {
    const jobs = []
    for (const [chatId, { createdAt, numbers: voip, mobile }] of nums.byChat) {
      const numbers = [...voip, ...mobile]
      if (!numbers.some(n => n.status === 'active')) continue
      const p = await prefs.findOne({ _id: chatId }, { projection: { emailPrefs: 1, emailState: 1 } })
      const at = Number(p?.emailPrefs?.lowBalanceAt ?? DEFAULTS.lowBalanceAt)
      const balance = await w.balance(chatId)
      const level = balance < EMPTY_AT ? 'empty' : balance < at ? 'low' : 'ok'
      const stored = p?.emailState?.wallet
      if (stored === level) continue
      let r
      try { r = await prefs.updateOne({ _id: chatId, 'emailState.wallet': stored ?? null }, { $set: { 'emailState.wallet': level } }, { upsert: true }) } catch (_) { continue } // another instance got there first
      if (!(r.modifiedCount || r.upsertedCount)) continue
      // First look at an account from before these emails existed: only remember the level.
      const prev = stored ?? (createdAt && createdAt >= since ? 'ok' : null)
      if (!prev || RANK[level] <= RANK[prev]) continue
      jobs.push({ chatId, type: level === 'empty' ? 'walletEmpty' : 'lowBalance', key: `wallet:${chatId}:${level}:${Date.now()}`, data: async () => ({ balance, threshold: at, next: nextRenewal(numbers) }) })
    }
    return jobs
  }

  // Landline to Texting setup steps: one email each time a setup moves to a new step (doc.emailedStatus = last step emailed).
  // Changes older than LOOKBACK (deploy day, old records) are only marked, never emailed.
  async function textingSteps() {
    const hs = db.collection('hostedSms'), jobs = []
    for (const d of await hs.find({ status: { $in: TEXTING_STEPS }, $expr: { $ne: ['$emailedStatus', '$status'] } }).limit(200).toArray()) {
      const r = await hs.updateOne({ _id: d._id, status: d.status, emailedStatus: d.emailedStatus ?? null }, { $set: { emailedStatus: d.status } })
      if (!r.modifiedCount || !isWebChatId(d.chatId) || new Date(d.updatedAt).getTime() < Date.now() - LOOKBACK) continue
      const p = require('../hosted-sms.js').pub(d), step = ['rejected', 'failed'].includes(d.status) ? 'failed' : d.status
      jobs.push({ chatId: String(d.chatId), type: 'textingStep', key: `texting:${d._id}:${d.status}:${new Date(d.updatedAt).getTime()}`,
        data: async () => ({ id: String(d._id), step, phone: d.phoneNumber, expectedBy: p.expectedBy, monthly: p.monthly, nextBillAt: d.planNumber ? null : d.nextBillAt || null, note: d.note || null, refund: step === 'failed' ? Number(d.paid) || 0 : 0 }) })
    }
    return jobs
  }

  async function run(jobs) {
    if (!jobs.length) return 0
    const keys = jobs.flatMap(j => (j.items ? j.items.map(i => i.key) : [j.key]))
    const done = new Set((await sent.find({ _id: { $in: keys } }, { projection: { _id: 1 } }).toArray()).map(d => d._id))
    let n = 0
    for (const j of jobs) {
      try {
        if (j.items) {
          const items = j.items.filter(i => !done.has(i.key))
          if (!items.length) continue
          if (items.length > 1) await sent.insertMany(items.slice(1).map(i => ({ _id: i.key, chatId: j.chatId, type: 'missed-grouped', at: new Date() })), { ordered: false }).catch(() => {})
          if (await send(j.chatId, j.type, await j.data(items), items[0].key)) n++
        } else if (!done.has(j.key) && await send(j.chatId, j.type, await j.data(), j.key, { email: j.email || null })) n++
      } catch (e) { log(`[CloudIVR-Email] ${j.type} for ${j.chatId} failed: ${e.message}`) }
    }
    return n
  }

  let ticks = 0, busy = false
  async function tick() {
    if (busy) return 0
    busy = true
    try {
      const from = await cursor()
      const nums = await webNumbers()
      const jobs = await events(from, nums)
      jobs.push(...(await textingSteps()))
      if (ticks++ % 5 === 0) jobs.push(...numberStates(nums), ...(await walletShort(nums)), ...(await walletLevels(nums)), ...(await depositNudges()), ...(await sipOldLogins()))
      return await run(jobs)
    } catch (e) { log(`[CloudIVR-Email] scan failed: ${e.message}`); return 0 } finally { busy = false }
  }

  async function weeklyFor(chatId, numbers, now = new Date(), days = 7) {
    const start = new Date(now.getTime() - days * DAY), phones = numbers.map(n => n.phoneNumber).filter(Boolean)
    // Calling numbers log timestamp as ISO text, USA mobile numbers as a Date: match both.
    const [logs, camps, balance] = await Promise.all([
      phones.length ? db.collection('phoneLogs').find({ phoneNumber: { $in: phones }, $or: [{ timestamp: { $gte: start.toISOString(), $lt: now.toISOString() } }, { timestamp: { $gte: start, $lt: now } }] }, { projection: { phoneNumber: 1, type: 1, duration: 1 } }).toArray() : [],
      db.collection('bulkCallCampaigns').find({ chatId: String(chatId), completedAt: { $gte: start, $lt: now } }, { projection: { stats: 1 } }).toArray(),
      w.balance(chatId),
    ])
    const s = { callsIn: 0, missed: 0, voicemails: 0, smsIn: 0, smsOut: 0, outgoing: 0 }, per = {}
    let secs = 0
    for (const l of logs) {
      if (l.type === 'sms') s.smsIn++
      else if (l.type === 'sms_out') s.smsOut++
      else if (OUT.has(l.type)) { s.outgoing++; secs += l.duration || 0 }
      else if (!NOT_CALLS.has(l.type)) {
        s.callsIn++; secs += l.duration || 0; per[l.phoneNumber] = (per[l.phoneNumber] || 0) + 1
        if (l.type === 'missed') s.missed++
        if (l.type === 'voicemail') s.voicemails++
      }
    }
    const top = Object.entries(per).sort((a, b) => b[1] - a[1])[0]
    const soon = now.getTime() + 7 * DAY
    const renewals = numbers.filter(n => n.status === 'active' && new Date(n.expiresAt).getTime() <= soon && new Date(n.expiresAt).getTime() > now.getTime())
      .sort((a, b) => String(a.expiresAt).localeCompare(String(b.expiresAt))).map(n => ({ phone: n.phoneNumber, expiresAt: n.expiresAt, price: Number(n.planPrice) || 0 }))
    const due = renewals.reduce((a, r) => a + r.price, 0)
    const campaigns = camps.length, campaignCalls = camps.reduce((a, c) => a + (c.stats?.total || 0), 0), campaignAnswered = camps.reduce((a, c) => a + (c.stats?.answered || 0), 0)
    const plan = numbers.map(n => n.plan).sort((a, b) => (PLAN_RANK[b] || 0) - (PLAN_RANK[a] || 0))[0] || 'starter'
    return {
      ...s, start, end: now, minutes: Math.round(secs / 60), campaigns, campaignCalls, campaignAnswered, balance, renewals,
      shortfall: round2(Math.max(0, due - balance)), busiest: top && top[1] >= 2 ? { phone: top[0], n: top[1] } : null, plan,
      quiet: s.callsIn + s.outgoing + s.smsIn + s.smsOut + campaigns === 0,
    }
  }

  async function runWeekly(now = new Date()) {
    const nums = await webNumbers(), day = now.toISOString().slice(0, 10)
    let n = 0
    for (const [chatId, { numbers, mobile }] of nums.byChat) {
      const mine = [...numbers, ...mobile].filter(x => x.status === 'active' || x.status === 'suspended')
      if (!mine.length) continue
      try { if (await send(chatId, 'weekly', await weeklyFor(chatId, mine, now), `weekly:${chatId}:${day}`)) n++ } catch (e) { log(`[CloudIVR-Email] weekly for ${chatId} failed: ${e.message}`) }
    }
    log(`[CloudIVR-Email] weekly summaries sent: ${n}`)
    return n
  }

  // Opt-in daily activity email (Settings → Email notifications); quiet days send nothing.
  async function runDaily(now = new Date()) {
    const nums = await webNumbers(), day = now.toISOString().slice(0, 10)
    let n = 0
    for (const [chatId, { numbers, mobile }] of nums.byChat) {
      const mine = [...numbers, ...mobile].filter(x => x.status === 'active' || x.status === 'suspended')
      if (!mine.length) continue
      const p = await prefs.findOne({ _id: String(chatId) }, { projection: { 'emailPrefs.daily': 1 } })
      if (p?.emailPrefs?.daily !== true) continue
      try { const d = await weeklyFor(chatId, mine, now, 1); if (!d.quiet && await send(chatId, 'daily', d, `daily:${chatId}:${day}`)) n++ } catch (e) { log(`[CloudIVR-Email] daily for ${chatId} failed: ${e.message}`) }
    }
    log(`[CloudIVR-Email] daily activity emails sent: ${n}`)
    return n
  }

  // Example data for previews and test emails: the account's own number and wallet where it has them.
  async function sample(type, chatId) {
    const list = ((await db.collection('phoneNumbersOf').findOne({ _id: String(chatId) }))?.val?.numbers || []).filter(n => n.status !== 'released')
    const n = list.find(x => x.status === 'active') || { phoneNumber: '+14155550182', plan: 'pro', planPrice: 75, countryName: 'United States', status: 'active', autoRenew: true, expiresAt: new Date(Date.now() + 30 * DAY).toISOString() }
    const balance = await w.balance(chatId), phone = n.phoneNumber, plan = n.plan, planName = T.planName(plan), price = Number(n.planPrice) || 0
    const at = (ms) => new Date(Date.now() + ms).toISOString()
    switch (type) {
      case 'numberLive': return { phone, plan, planName, country: n.countryName, expiresAt: n.expiresAt, price }
      case 'renewed': return { phone, plan, planName, amount: price, expiresAt: n.expiresAt, balance }
      case 'upgraded': return { phone, from: 'pro', to: 'business', fromName: 'Pro', toName: 'Business', amount: 45 }
      case 'renewSoon': return { phone, planName, price, expiresAt: at(3 * DAY), autoRenew: !!n.autoRenew, balance, shortfall: round2(Math.max(0, price - balance)) }
      case 'sipOldLogin': return { phone, old: 'cvoldlogin', current: n.telnyxSipUsername || n.sipUsername || 'cvk3x9p2qa', lastAt: at(-2 * DAY) }
      case 'renewFailed': return { phone, price, balance: round2(price / 3), shortfall: round2(price - price / 3), graceUntil: at(DAY) }
      case 'suspended': return { phone, planName, holdUntil: at(7 * DAY) }
      case 'topup': return { amount: 50, balance: Math.max(balance, 50) }
      case 'lowBalance': return { balance: 6.4, threshold: (await profile(chatId)).email.lowBalanceAt, next: { phone, expiresAt: n.expiresAt, price } }
      case 'walletEmpty': return { balance: 0.12 }
      case 'depositNudge': return { amount: 50, coin: 'USDT', phone: null, link: '/app/wallet', stage: 1 }
      case 'campaignDone': return { id: 'sample', name: 'Spring offer', callerId: phone, cancelled: false, mode: 'transfer', duration: 1460, rate: 47, notDialed: 0, stats: { total: 250, answered: 118, keyPressed: 64, transferred: 21, noAnswer: 96, hungUp: 12, voicemail: 9, voicemailLeft: 7, busy: 6, failed: 9 }, engagement: { called: 250, total: 250, reached: 118, listened: 71, voicemails: 7, hot: 64, people: 125, listenPct: 60, unanswered: 102, spent: 37.5, perPerson: 0.3, perHot: 0.59, bestHour: { hour: 11, reached: 34 }, bestArea: { area: '415', pct: 58 } } }
      case 'voicemail': return { from: '+14155550122', to: phone, duration: 38, transcript: 'Hi, it’s Dana from Lakeside Realty — calling about the listing on Elm Street. Call me back when you get a minute.' }
      case 'aiMessage': return { agent: 'Ava', from: '+14155550122', to: phone, message: { name: 'Dana', callback: '+14155550122', text: 'Can someone call me back about a cleaning next week? Mornings are best.' }, booking: null, summary: null }
      case 'missed': return { to: phone, calls: [{ from: '+14155550122', at: at(-20 * 60000) }, { from: '+447700900123', at: at(-5 * 60000) }] }
      case 'weekly': return weeklyFor(chatId, list.length ? list : [n])
      case 'daily': return weeklyFor(chatId, list.length ? list : [n], new Date(), 1)
      case 'textingStep': return { id: 'sample', step: 'review', phone: '+12125550123', expectedBy: at(3 * DAY), monthly: 50, nextBillAt: at(30 * DAY), note: null, refund: 0 }
      default: return {}
    }
  }

  function publicRoutes(router, { h }) {
    const page = (req, res, state) => {
      const u = String(req.query.u || ''), g = String(req.query.g || '')
      return prefs.findOne({ _id: u }).then(p => res.status(state === 'bad' ? 400 : 200).type('html').send(T.offPage(LANGS.includes(p?.lang) ? p.lang : 'en', g, state, { base: site(), app: appUrl, action: `?${new URLSearchParams({ u, g, t: String(req.query.t || '') })}` })))
    }
    // GET asks first (link scanners must not unsubscribe anyone); POST (button / one-click header) turns it off.
    router.get('/public/email/off', h(async (req, res) => page(req, res, sigOk(String(req.query.u || ''), String(req.query.g || ''), req.query.t || '') ? 'ask' : 'bad')))
    router.post('/public/email/off', h(async (req, res) => {
      const u = String(req.query.u || ''), g = String(req.query.g || '')
      if (!sigOk(u, g, req.query.t || '')) return page(req, res, 'bad')
      await prefs.updateOne({ _id: u }, { $set: { [`emailPrefs.${g}`]: false, updatedAt: new Date() } }, { upsert: true })
      return page(req, res, 'done')
    }))
  }

  function routes(router, { h }) {
    router.get('/prefs/email', h(async (req, res) => {
      const pr = await profile(req.webChatId)
      res.json({ prefs: pr.email, lang: pr.lang, email: pr.acc?.email || null, live: live(), types: T.TYPES })
    }))
    router.put('/prefs/email', h(async (req, res) => {
      const b = req.body || {}, set = {}
      for (const k of [...OPTIONAL, 'marketing']) {
        if (!(k in b)) continue
        if (typeof b[k] !== 'boolean') return bad(res, 400, 'invalid_value', 'Turn it on or off.')
        set[`emailPrefs.${k}`] = b[k]
      }
      if ('lowBalanceAt' in b) {
        const v = Number(b.lowBalanceAt)
        if (!Number.isFinite(v) || v < 1 || v > 1000) return bad(res, 400, 'invalid_amount', 'Pick an alert amount between $1 and $1,000.')
        set['emailPrefs.lowBalanceAt'] = round2(v)
        set['emailState.wallet'] = null // re-check the level against the new amount
      }
      if (!Object.keys(set).length) return bad(res, 400, 'nothing_to_save', 'Nothing to save.')
      if ('marketing' in b) await accounts.updateOne({ _id: Number(req.webChatId) }, { $set: { marketingOptIn: b.marketing, [b.marketing ? 'marketingOptInAt' : 'marketingOptOutAt']: new Date() } })
      await prefs.updateOne({ _id: req.webChatId }, { $set: { ...set, updatedAt: new Date() } }, { upsert: true })
      res.json({ prefs: (await profile(req.webChatId)).email })
    }))
    router.get('/emails/preview/:type', h(async (req, res) => {
      const type = String(req.params.type)
      if (!T.TYPES.includes(type)) return bad(res, 404, 'not_found', 'There is no email with that name.')
      const pr = await profile(req.webChatId)
      if (LANGS.includes(req.query.lang)) pr.lang = req.query.lang
      const { subject, html } = build(type, await sample(type, req.webChatId), pr)
      res.type('html').send(html.replace(/<title>[^<]*<\/title>/, `<title>${subject.replace(/[<&]/g, '')}</title>`))
    }))
    router.post('/emails/test', h(async (req, res) => {
      const type = String(req.body?.type || '')
      if (!T.TYPES.includes(type)) return bad(res, 400, 'invalid_type', 'Pick one of the emails in the list.')
      const recent = await sent.countDocuments({ chatId: req.webChatId, _id: { $regex: '^test:' }, at: { $gte: new Date(Date.now() - 3600000) } })
      if (recent >= 10) return bad(res, 429, 'too_many', 'That’s 10 test emails this hour — try again later.')
      const key = `test:${req.webChatId}:${type}:${Date.now()}`
      await send(req.webChatId, type, await sample(type, req.webChatId), key, { force: true })
      const row = await sent.findOne({ _id: key }, { projection: { to: 1, subject: 1, ok: 1 } })
      res.json({ sent: row?.ok === true, preview: row?.ok === 'preview', to: row?.to || null, subject: row?.subject || null })
    }))
    router.get('/emails/log', h(async (req, res) => {
      const rows = await sent.find({ chatId: req.webChatId, type: { $ne: 'missed-grouped' }, ok: { $ne: 'off' } }, { projection: { html: 0 } }).sort({ at: -1 }).limit(20).toArray()
      res.json({ emails: rows.map(r => ({ id: r._id, type: r.type, subject: r.subject || null, at: r.at, status: r.ok === true ? 'sent' : r.ok === 'preview' ? 'preview' : 'failed', test: String(r._id).startsWith('test:') })) })
    }))
    router.post('/admin/emails/weekly', h(async (req, res) => {
      if (!isAdmin(req.webUser)) return bad(res, 403, 'forbidden', 'Admins only.')
      runWeekly().catch(e => log(`[CloudIVR-Email] weekly run failed: ${e.message}`))
      res.status(202).json({ started: true })
    }))
  }

  let started = false
  function start() {
    if (started) return
    started = true
    const t = setInterval(tick, 60000)
    if (t.unref) t.unref()
    setTimeout(tick, 15000).unref?.()
    schedule.scheduleJob({ rule: '0 8 * * 1', tz: 'Etc/UTC' }, () => runWeekly().catch(e => log(`[CloudIVR-Email] weekly run failed: ${e.message}`)))
    schedule.scheduleJob({ rule: '0 18 * * *', tz: 'Etc/UTC' }, () => runDaily().catch(e => log(`[CloudIVR-Email] daily run failed: ${e.message}`)))
    log('[CloudIVR-Email] scanner on (every minute) · weekly summary Mondays 08:00 UTC · opt-in daily activity 18:00 UTC')
  }

  return { send, tick, runWeekly, runDaily, weeklyFor, webNumbers, textingSteps, sample, render: build, routes, publicRoutes, start }
}

module.exports = { createEmails, DEFAULTS, GROUPS, appUrl }
