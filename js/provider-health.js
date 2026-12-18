'use strict'
// Provider health + backup. Every 5 min: MultiTEL, Infobip, Bird and Spenza are checked (balance where the API has one).
// A provider that fails 2 checks in a row is "down": its stock is hidden (number-catalog) and buys go to the other one.
// Admin gets one Telegram + email alert per change (down / back up) and one low-balance alert per 12h.
// Balance under WARN → alert. Under STOP → that provider's numbers are hidden while the other number provider is healthy.
const axios = require('axios')
const LOW = { multitel: 20, infobip: 20, spenza: 25, openai: Number(process.env.OPENAI_LOW_CREDIT_USD) || 15 }
const STOP = { multitel: 10, infobip: 10, spenza: 10 }
const EUR_USD = 1.08
const state = {}
const log = (...a) => console.log('[Providers]', ...a)
// MultiTEL is no longer a number provider on this bot (NUMBER_PROVIDERS): its up/down changes are logged, not alerted.
// Names admins read in alerts: Spenza has two kinds of accounts, and this one is the eSIM sales one (BulkSMS accounts alert from bulk-esim).
const NAME = { spenza: process.env.BULK_ESIM_USE_MAIN === 'true' ? 'Spenza main account (USA eSIMs + Texting Numbers + BulkSMS eSIMs)' : 'Spenza eSIM sales account (Texting Numbers + USA eSIMs, not BulkSMS)', multitel: 'MultiTEL', infobip: 'Infobip', openai: 'OpenAI (AI receptionist + AI support)', bird: 'Bird', '2chat': '2Chat' }
const nameOf = (p) => NAME[p] || p
const quiet = (p) => (p === 'multitel' && !require('./multitel').selling()) || (p === '2chat' && !require('./twochat').selling())
let notify = () => {}
// Alert timestamps survive restarts (file), so a redeploy doesn't repeat the same low-balance alert.
const SEEN_FILE = process.env.PROVIDER_HEALTH_SEEN_FILE || require('path').join(require('os').tmpdir(), 'provider-health-alerts.json')
const seen = (() => { try { return JSON.parse(require('fs').readFileSync(SEEN_FILE, 'utf8')) } catch { return {} } })()
const once = (key, ms) => { if (Date.now() - (seen[key] || 0) < ms) return false; seen[key] = Date.now(); try { require('fs').writeFileSync(SEEN_FILE, JSON.stringify(seen)) } catch {} return true }
const st = (p) => (state[p] = state[p] || { down: false, fails: 0, balance: null, lowAlertAt: 0, checkedAt: null, reason: null })

const CHECKS = {
  multitel: async () => {
    const mt = require('./multitel')
    if (!mt.enabled()) return null
    if (mt.isBlocked()) throw new Error('login refused (paused, retrying automatically)')
    const r = await mt.api('get', 'getbalance')
    if (String(r?.status?.code) !== '200') throw new Error(r?.status?.msg || 'no answer')
    // getbalance answers even when the account can't really be used; inventory needs a fully working login (a 401 here blocks + throws).
    await mt.api('get', 'inventory')
    return Number(r.response?.balance)
  },
  infobip: async () => {
    const ib = require('./infobip')
    if (!ib.enabled()) return null
    const r = await ib.http().get('/account/1/balance')
    const b = Number(r.data?.balance)
    return r.data?.currency === 'EUR' ? Math.round(b * EUR_USD * 100) / 100 : b
  },
  bird: async () => {
    if (!process.env.BIRD_API_KEY) return null
    // Bird has no balance API: an empty wallet shows up as HTTP 402 / E03000 on any request.
    try { await axios.get('https://us1.platform.bird.com/v1/esim/offers?limit=1', { headers: { Authorization: `Bearer ${process.env.BIRD_API_KEY}` }, timeout: 15000 }) } catch (e) {
      if (e.response?.status === 402 || /E03000|InsufficientBalance/i.test(JSON.stringify(e.response?.data || ''))) return 0
      throw e
    }
    return NaN
  },
  // 2Chat has no balance API; an expired plan answers HTTP 402 "Account Expired" on every call.
  '2chat': async () => {
    const tc = require('./twochat')
    if (!tc.enabled()) return null
    try { await axios.get('https://api.p.2chat.io/open/info', { headers: { 'X-User-API-Key': process.env.TWOCHAT_API_KEY }, timeout: 15000 }) } catch (e) {
      if (e.response?.status === 402) throw new Error(`account expired — renew it in the 2Chat billing portal (${e.response.data?.detail || 'HTTP 402'})`)
      throw e
    }
    return NaN
  },
  // OpenAI has no balance API: a 1-token request shows "out of credit"; the balance is estimated (/aicredit) when an admin key is set.
  openai: async () => {
    const key = process.env.OPENAI_API_KEY
    if (!key) return null
    try { await axios.post('https://api.openai.com/v1/chat/completions', { model: 'gpt-4o-mini', max_tokens: 1, messages: [{ role: 'user', content: 'ok' }] }, { headers: { Authorization: `Bearer ${key}` }, timeout: 20000 }) } catch (e) {
      const code = e.response?.data?.error?.code || e.response?.data?.error?.type
      if (/insufficient_quota|credit_balance|billing/i.test(code || '')) throw new Error(`out of credit (${code})`)
      if (e.response?.status !== 429) throw e
    }
    return openaiCredit()
  },
  spenza: async () => {
    const sp = require('./spenza')
    if (typeof sp.creditBalance !== 'function') return null
    return Number(await sp.creditBalance())
  },
}

// Remaining OpenAI credit = last top-up the admin entered (/aicredit 50) − OpenAI's own cost report since then.
async function openaiCredit() {
  const base = seen['openai-credit'], admin = process.env.OPENAI_ADMIN_KEY
  if (!base || !admin) return NaN
  let spent = 0, page = null
  for (let i = 0; i < 10; i++) {
    const r = await axios.get('https://api.openai.com/v1/organization/costs', { params: { start_time: Math.floor(base.at / 1000), bucket_width: '1d', limit: 31, ...(page ? { page } : {}) }, headers: { Authorization: `Bearer ${admin}` }, timeout: 20000 })
    for (const b of r.data?.data || []) for (const x of b.results || []) spent += Number(x.amount?.value) || 0
    if (!r.data?.has_more) break
    page = r.data.next_page
  }
  return Math.round((base.amount - spent) * 100) / 100
}
function setOpenaiCredit(amount) {
  seen['openai-credit'] = { amount: Number(amount), at: Date.now() }
  delete seen['openai-low']; delete seen['openai-stop']
  try { require('fs').writeFileSync(SEEN_FILE, JSON.stringify(seen)) } catch {}
  return check('openai').then(() => state.openai)
}
// Called by the AI receptionist / AI support the moment OpenAI refuses for credit: alert right away, not 10 min later.
function openaiRefused(err) {
  const code = err?.code || err?.error?.code || err?.type || ''
  if (!/insufficient_quota|credit_balance/i.test(`${code} ${err?.message || ''}`)) return false
  if (once(`${process.env.DB_NAME}:openai-out`, 30 * 60000)) alert(`🚨 [Providers] OpenAI is OUT OF CREDIT. AI receptionist calls hang up after 2 seconds and AI support can't answer customers. Top up at platform.openai.com/settings/organization/billing, then send /aicredit <amount>.`)
  return true
}

async function check(p) {
  const s = st(p)
  try {
    const bal = await CHECKS[p]()
    if (bal === null) return
    s.fails = 0; s.checkedAt = new Date(); s.reason = null; s.oks = (s.oks || 0) + 1
    if (Number.isFinite(bal)) s.balance = bal
    // Back up only after 2 good checks in a row (one lucky answer between refusals is not a recovery).
    if (s.down && s.oks >= 2) { s.down = false; if (quiet(p)) log(`${p} answers again (not selling here — no alert)`); else if (once(`${process.env.DB_NAME}:${p}-up`, 30 * 60000)) alert(`✅ [Providers] ${nameOf(p)} is back up${Number.isFinite(bal) ? ` — balance $${bal.toFixed(2)}` : ''}.${p === 'openai' ? ' AI receptionist and AI support work again.' : ' Its numbers are on sale again.'}`) }
    if (p === 'bird' && bal === 0 && once('bird-empty', 12 * 3600000)) { s.lowAlertAt = Date.now(); alert(`🚨 [Providers] Bird wallet is empty (HTTP 402). Calls, lookups and eSIMs will fail — top up Bird now.`) }
    // Separate throttles: "low" (under WARN) and "numbers hidden" (under STOP) each alert at most once per 12h.
    const stop = Number.isFinite(bal) && STOP[p] != null && bal < STOP[p]
    if (Number.isFinite(bal) && LOW[p] != null && bal < LOW[p] && once(`${p}-${stop ? 'stop' : 'low'}`, 12 * 3600000)) {
      s.lowAlertAt = Date.now()
      if (p === 'openai') alert(`⚠️ [Providers] OpenAI credit is low: about $${bal.toFixed(2)} left (alert below $${LOW[p]}). When it runs out, AI receptionist calls hang up and AI support stops answering. Top up at platform.openai.com/settings/organization/billing, then send /aicredit <new balance>.`)
      else alert(`⚠️ [Providers] ${nameOf(p)} balance is low: $${bal.toFixed(2)} (alert below $${LOW[p]}). Orders keep going — if the provider refuses one for low balance it waits and completes automatically after the top-up. Top it up so orders, calls and texts keep working.`)
    }
  } catch (e) {
    s.fails++; s.oks = 0; s.checkedAt = new Date(); s.reason = e.response?.data?.error?.code ? `${e.response.data.error.code}: ${e.response.data.error.message || ''}`.trim() : e.response?.status ? `HTTP ${e.response.status}` : e.message
    if (!s.down && s.fails >= 2) { s.down = true; if (quiet(p)) log(`${p} not answering (${s.reason}) — not selling here, no alert`); else if (p === 'openai') { if (/credit/i.test(s.reason)) openaiRefused({ code: 'insufficient_quota' }); else if (once(`${process.env.DB_NAME}:openai-down`, 30 * 60000)) alert(`🚨 [Providers] OpenAI is not answering (${s.reason}). AI receptionist and AI support may fail.`) } else if (once(`${process.env.DB_NAME}:${p}-down`, 30 * 60000)) alert(/SUSPEND/i.test(s.reason) ? `🚫 [Providers] ${nameOf(p)} is SUSPENDED by the provider (${s.reason}).${p === 'spenza' ? ' New Texting Number and USA eSIM orders will fail and be refunded. BulkSMS accounts are checked separately.' : ''} Contact the provider's support.` : `🚨 [Providers] ${nameOf(p)} is DOWN (${s.reason}). Its stock is hidden and new orders go to the backup provider.`) }
  }
}

// Telegram admin + email, for balance and up/down changes.
function alert(text) {
  try { notify(text) } catch (_) {}
  require('./admin-mail').adminMail(`CloudIVR provider alert: ${String(text).replace(/^\W+\[Providers\]\s*/, '').slice(0, 70)}`, `<p>${String(text).replace(/</g, '&lt;')}</p>`)
}

// Bird extras: spend estimate vs the last top-up (80% alert, once a day) and Bird's own daily calling limit.
const BIRD_DAILY_WARN = 5
async function birdExtras() {
  if (!process.env.BIRD_API_KEY) return
  const t = await require('./bird-spend').check().catch(() => null)
  if (t) alert(t)
  try {
    const r = await require('./bird').http().get('/voice/settings')
    const left = Number(r.data?.daily_spend_limit?.remaining?.amount)
    if (!Number.isFinite(left)) return
    st('bird').dailyLeft = left
    if (left < BIRD_DAILY_WARN && once('bird-daily', 6 * 3600000)) alert(`⚠️ [Providers] Bird daily calling limit almost used: $${left.toFixed(2)} left today. Bird refuses calls at $0 — raise the daily limit in Bird.`)
  } catch (_) { /* no voice settings → nothing to report */ }
}

// Background jobs stuck or silent (Redis heartbeats): one alert per job per 6 h; a job silent for 2 days is forgotten (removed code).
async function stuckJobs() {
  const R = require('./redis')
  for (const j of await require('./active-slot').stuckJobs()) {
    if (Date.now() - (j.end || j.start) > 2 * 86400000) { await R.dropJob(j.label); continue }
    if (await R.once(`alert:job:${j.label}`, 6 * 3600000)) alert(`⚠️ [Jobs] "${j.label}" looks stuck — ${j.why} (runs every ${Math.round(j.every / 60000) || '<1'} min).${j.err ? `\nLast error: ${j.err}` : ''}`)
  }
}
const tick = () => Promise.all([...Object.keys(CHECKS).map(check), birdExtras(), stuckJobs().catch(() => {}), require('./infobip').checkTrunk().catch(() => {})])
const hardDown = (p) => !!state[p]?.down || (p === 'multitel' && require('./multitel').isBlocked())
const isLow = (p) => STOP[p] != null && Number.isFinite(state[p]?.balance) && state[p].balance < STOP[p]
// Low balance hides a number provider only while the other one can still sell (never hide both).
// Low balance never hides numbers: paid orders wait in pending-orders until the top-up.
const isDown = (p) => hardDown(p)
const snapshot = () => Object.fromEntries(Object.keys(CHECKS).map(p => [p, { ...st(p) }]))
function start(notifyAdmin) {
  if (notifyAdmin) notify = notifyAdmin
  tick().catch(() => {})
  require('./active-slot').singletonInterval('provider-health', () => tick().catch(() => {}), 5 * 60000)
}

// Buy a searched number on its provider. Never paused ahead of time: we try, and only if the provider says our balance
// is too low does the paid order wait in pending-orders (bought in order as soon as the balance is back).
// If the number itself is gone, another one from the same provider. No cross-provider fallback (Infobip not in use).
async function buyWithBackup(primary, phoneNumber, retry) {
  const P = primary === 'infobip' ? require('./infobip') : require('./multitel')
  const noFunds = (n) => primary === 'multitel' && P.wasNoFunds?.(n)
  let r = await P.buyNumber(phoneNumber).catch(() => null)
  if (r) return r
  if (noFunds(phoneNumber)) { notify(`⏳ [Providers] ${primary} balance too low to buy ${phoneNumber} — the order waits and goes through as soon as you top up.`); return require('./pending-orders').pendingResult(primary, phoneNumber) }
  if (!retry) return null
  const cc = String(retry.countryCode || 'US').toUpperCase(), type = retry.numberType || 'local'
  const fresh = (await P.searchNumbers(cc, type, retry.areaCode || null, 3).catch(() => [])).filter(n => n.phone_number !== phoneNumber)
  if (fresh[0]) {
    r = await P.buyNumber(fresh[0].phone_number).catch(() => null)
    if (r) { r._retriedNumber = r._retriedNumber || fresh[0].phone_number; return r }
    if (noFunds(fresh[0].phone_number)) return require('./pending-orders').pendingResult(primary, fresh[0].phone_number)
  }
  notify(`🚨 [Providers] ${primary} couldn't sell ${phoneNumber} (${cc}/${type}) or a similar number. The customer is refunded.`)
  return null
}

// A provider refused a buy because the account holds its maximum of numbers: one alert per 6 h.
function numbersFull(p, count, phone) {
  if (once(`${p}-numbers-full`, 6 * 3600000)) alert(`🚨 [Providers] ${p} refused to sell ${phone}: the account is at its maximum of phone numbers (${count} held). The customer was refunded and ${p} numbers are hidden from search for 2 hours. Ask ${p} support to raise the number limit, or release unused numbers.`)
}

module.exports = { openaiRefused, setOpenaiCredit, openaiCredit, notifyAdmin: (t) => { try { notify(t) } catch (_) {} }, start, tick, isDown, isLow, snapshot, buyWithBackup, alert, numbersFull, LOW, STOP, _check: check, _setNotify: (fn) => { notify = fn } }
