'use strict'
// Plivo: USA numbers for Business plan buyers. Incoming only (calls to these numbers arrive at Plivo, which asks our
// /plivo/answer webhook what to do); outgoing calls from them go through Bird. Plivo forwards calls showing the real caller.
const axios = require('axios')
const log = (...a) => console.log('[Plivo]', ...a)
const enabled = () => !!(process.env.PLIVO_AUTH_ID && process.env.PLIVO_AUTH_TOKEN)
// PLIVO_BUSINESS_NUMBERS=true: Business plan USA purchases are bought on Plivo.
const selling = () => enabled() && String(process.env.PLIVO_BUSINESS_NUMBERS || '').toLowerCase() === 'true'
const http = () => axios.create({ baseURL: `https://api.plivo.com/v1/Account/${process.env.PLIVO_AUTH_ID}`, auth: { username: process.env.PLIVO_AUTH_ID, password: process.env.PLIVO_AUTH_TOKEN }, timeout: 30000 })
const errOf = (e) => String(e.response?.data?.error || e.response?.data?.message || e.message)
const e164 = (n) => `+${String(n || '').replace(/[^\d]/g, '')}`
const digits = (n) => String(n || '').replace(/[^\d]/g, '')
// Plivo sells only Business-plan USA local numbers (Bird's caller-ID check never reaches Plivo toll-free numbers); toll-free stays on Retell.
const sellsType = (cc, type) => cc === 'US' && type === 'local'
const isPl = (id) => String(id || '').startsWith('pl:')
const selfUrl = () => String(process.env.SELF_URL_PROD || process.env.SELF_URL || '').replace(/\/$/, '')

// One Plivo application per brand (its webhooks point at this server).
let appId = null
async function ensureApp() {
  if (appId) return appId
  const name = `cloudivr-${new URL(selfUrl()).hostname.replace(/[^a-z0-9]+/gi, '-')}`.slice(0, 60)
  const cfg = { answer_url: `${selfUrl()}/plivo/answer`, answer_method: 'POST', hangup_url: `${selfUrl()}/plivo/hangup`, hangup_method: 'POST', fallback_answer_url: `${selfUrl()}/plivo/fallback`, fallback_method: 'POST' }
  const found = ((await http().get('/Application/', { params: { limit: 20 } })).data.objects || []).find(a => a.app_name === name)
  if (found) { appId = found.app_id; if (found.answer_url !== cfg.answer_url) await http().post(`/Application/${appId}/`, cfg); return appId }
  appId = (await http().post('/Application/', { app_name: name, ...cfg })).data.app_id
  log(`created application ${name} (${appId})`)
  return appId
}

const searched = new Set()
const isPlSearched = (n) => searched.has(e164(n))
async function searchNumbers(cc, type = 'local', areaCode = null, limit = 5) {
  if (!enabled() || !sellsType(cc, type)) return []
  const params = { country_iso: cc, type: type === 'toll_free' ? 'tollfree' : 'local', services: 'voice', limit, ...(areaCode ? { pattern: `${cc === 'US' || cc === 'CA' ? '1' : ''}${areaCode}` } : {}) }
  const objs = (await http().get('/PhoneNumber/', { params }).catch(e => { log(`search ${cc} ${type} ${areaCode || ''}: ${errOf(e)}`); return { data: {} } })).data.objects || []
  return objs.filter(o => o.voice_enabled).slice(0, limit).map(o => {
    const phone = e164(o.number); searched.add(phone)
    return { phone_number: phone, region_information: [{ region_name: o.region || o.city || '', region_type: 'state' }], cost_information: { monthly_cost: o.monthly_rental_rate, upfront_cost: o.setup_rate }, _capabilities: { voice: true, sms: false, mms: false, fax: false }, _provider: 'plivo' }
  })
}

// Buy → { id: 'pl:+1…', _provider: 'plivo' } | null. Linked straight to this brand's application.
async function buyNumber(phoneNumber) {
  if (!enabled()) return null
  try {
    const r = (await http().post(`/PhoneNumber/${digits(phoneNumber)}/`, { app_id: await ensureApp() })).data
    if (!/fulfilled|success/i.test(`${r.status} ${r.numbers?.[0]?.status}`)) throw new Error(JSON.stringify(r).slice(0, 200))
    searched.delete(e164(phoneNumber))
    log(`bought ${phoneNumber}`)
    require('../callengine').setDidApps([e164(phoneNumber)]).catch?.(() => {})
    return { id: `pl:${e164(phoneNumber)}`, status: 'success', requirements_met: true, phone_numbers: [{ id: `pl:${e164(phoneNumber)}`, phone_number: e164(phoneNumber), status: 'success' }], _provider: 'plivo' }
  } catch (e) {
    log(`buy ${phoneNumber}: ${errOf(e)}`)
    if (/insufficient|credit|balance/i.test(errOf(e))) require('../provider-health').alert?.(`🚨 [Providers] Plivo couldn't buy ${phoneNumber}: ${errOf(e)}. Top up the Plivo account.`)
    return null
  }
}

// A Business plan purchase: same area code as the number picked, else any number in that country/type.
async function buySimilar(picked, { countryCode = 'US', numberType = 'local', areaCode = null } = {}) {
  const npa = /^\+1\d{10}$/.test(e164(picked)) ? e164(picked).slice(2, 5) : areaCode
  const hits = [...(numberType === 'local' && npa ? await searchNumbers(countryCode, numberType, npa, 3) : []), ...await searchNumbers(countryCode, numberType, null, 3)]
  for (const h of hits) { const r = await buyNumber(h.phone_number); if (r) return { ...r, _retriedNumber: h.phone_number } }
  return null
}

async function releaseNumber(id) {
  const n = digits(String(id || '').replace(/^pl:/, ''))
  await http().delete(`/Number/${n}/`).catch(e => { if (e.response?.status !== 404) throw e })
  log(`released +${n}`)
}

const callRecord = async (uuid) => (await http().get(`/Call/${uuid}/`)).data
const balance = async () => Number((await http().get('/')).data.cash_credits)

// X-Plivo-Signature-V3 (as Plivo's SDK): POST → `${path}?${sorted query}.${sorted k+v params}.${nonce}`, HMAC-SHA256 base64.
function validSignature(req, url) {
  const crypto = require('crypto')
  const sig = req.get('X-Plivo-Signature-V3'), nonce = req.get('X-Plivo-Signature-V3-Nonce')
  if (!sig || !nonce) return false
  const u = new URL(url), params = req.body || {}
  const query = [...u.searchParams.entries()].sort(([a, x], [b, y]) => a.localeCompare(b) || x.localeCompare(y)).map(([k, v]) => `${k}=${v}`).join('&')
  const body = Object.keys(params).sort().map(k => `${k}${params[k]}`).join('')
  const base = `${u.origin}${u.pathname}${query || body ? '?' : ''}${query}${query && body ? '.' : ''}${body}`
  const mac = crypto.createHmac('sha256', process.env.PLIVO_AUTH_TOKEN).update(`${base}.${nonce}`).digest('base64')
  return String(sig).split(',').some(s => s.trim() === mac)
}

module.exports = { callRecord, enabled, selling, sellsType, isPl, isPlSearched, searchNumbers, buyNumber, buySimilar, releaseNumber, ensureApp, balance, validSignature, e164 }
