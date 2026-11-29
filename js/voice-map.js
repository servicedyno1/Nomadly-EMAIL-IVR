'use strict'
// Live voice map (cloudivr.net/voice, admin only): polls the SIP server's read-only status agent and turns
// consecutive snapshots into a live event log (calls start / answer / end, phones sign in / out, trunks up / down).
const https = require('https')

const URL_ = () => process.env.VOICE_AGENT_URL
const TOKEN = () => process.env.VOICE_AGENT_TOKEN
const redis = require('./redis')
const MAX_EVENTS = 500
const LIST = redis._key.gk('voicemap', 'events'), SEQ = redis._key.gk('voicemap', 'seq')
const brand = () => String(process.env.CHAT_BOT_NAME || '').replace(/["']/g, '').replace(/\s*bot$/i, '').trim() || 'Nomadly'
const events = []
let last = null, lastAt = 0, inflight = null, seq = 0

// Every bot writes to one shared Redis log (all brands, kept while nobody watches); local memory if Redis is off.
function event(kind, text, extra = {}) {
  const e = { at: Date.now(), kind, text: String(text).slice(0, 300), brand: brand(), ...extra }
  const c = redis.client()
  if (c) {
    c.incr(SEQ).then(id => c.multi().rpush(LIST, JSON.stringify({ id, ...e })).ltrim(LIST, -MAX_EVENTS, -1).exec()).catch(() => { events.push({ id: ++seq, ...e }) })
  } else events.push({ id: ++seq, ...e })
  while (events.length > MAX_EVENTS) events.shift()
}

async function list(after = 0) {
  const c = redis.client()
  let shared = []
  if (c) { try { shared = (await c.lrange(LIST, 0, -1)).map(x => { try { return JSON.parse(x) } catch (_) { return null } }).filter(Boolean) } catch (_) { shared = [] } }
  const all = shared.length ? shared : events
  return all.filter(e => e.id > after).slice(-200)
}

function fetchAgent() {
  return new Promise((resolve, reject) => {
    const u = new URL(`${URL_().replace(/\/+$/, '')}/status`)
    // The agent uses the SIP server's self-signed ARI certificate; the bearer token is the trust anchor.
    const req = https.get(u, { headers: { Authorization: `Bearer ${TOKEN()}` }, rejectUnauthorized: false, timeout: 6000 }, (res) => {
      let b = ''
      res.on('data', (c) => { b += c })
      res.on('end', () => { if (res.statusCode !== 200) return reject(new Error(`agent ${res.statusCode}`)); try { resolve(JSON.parse(b)) } catch (e) { reject(e) } })
    })
    req.on('timeout', () => req.destroy(new Error('agent timeout')))
    req.on('error', reject)
  })
}

const legOf = (name = '') => {
  const ep = (String(name).match(/^PJSIP\/([^-]+)-/) || [])[1] || ''
  if (/^(bird|multitel|multitel-out|telnyx|twilio|infobip|retell)$/i.test(ep)) return { side: 'trunk', ep }
  if (ep === 'kamailio') return { side: 'kamailio', ep }
  if (/^(Local|UnicastRTP|Snoop|Announcer)\//.test(name)) return { side: 'media', ep: name.split('/')[0] }
  return { side: 'other', ep: ep || String(name).split('/')[0] }
}

function diff(prev, cur) {
  if (!prev) { event('info', 'Live view connected to the SIP server'); return }
  const pc = new Map((prev.asterisk.channels || []).map(c => [c.id, c]))
  const cc = new Map((cur.asterisk.channels || []).map(c => [c.id, c]))
  for (const [id, c] of cc) {
    const p = pc.get(id), leg = legOf(c.name)
    if (!p) event('call-start', `${leg.side === 'trunk' ? `${leg.ep} call` : leg.side === 'kamailio' ? 'Softphone leg' : 'Call leg'} ${c.caller || '?'} → ${c.connected || c.exten || '?'} (${c.state})`, { channel: id })
    else if (p.state !== 'Up' && c.state === 'Up') event('call-answer', `Answered: ${c.caller || '?'} → ${c.connected || c.exten || '?'} on ${leg.ep || c.name}`, { channel: id })
  }
  for (const [id, p] of pc) {
    if (cc.has(id)) continue
    const secs = p.created ? Math.max(0, Math.round((Date.now() - Date.parse(p.created)) / 1000)) : null
    event('call-end', `Hung up: ${p.caller || '?'} → ${p.connected || p.exten || '?'} on ${legOf(p.name).ep || p.name}${secs != null ? ` after ${secs}s` : ''}${p.state !== 'Up' ? ' (never answered)' : ''}`, { channel: id })
  }
  const pr = new Set((prev.kamailio.registrations || []).map(r => `${r.user}|${r.received}`))
  const cr = new Set((cur.kamailio.registrations || []).map(r => `${r.user}|${r.received}`))
  for (const k of cr) if (!pr.has(k)) event('reg-on', `Softphone signed in: ${k.split('|')[0]}`)
  for (const k of pr) if (!cr.has(k)) event('reg-off', `Softphone signed out: ${k.split('|')[0]}`)
  const pe = Object.fromEntries((prev.asterisk.endpoints || []).map(e => [e.name, e.state]))
  for (const e of cur.asterisk.endpoints || []) if (pe[e.name] && pe[e.name] !== e.state) event(e.state === 'online' ? 'trunk-up' : 'trunk-down', `Trunk ${e.name} is now ${e.state}`)
  for (const [s, v] of Object.entries(cur.system.services || {})) {
    const was = prev.system.services?.[s]?.state
    if (was && was !== v.state) event(v.state === 'active' ? 'svc-up' : 'svc-down', `${s} is now ${v.state}`)
  }
}

// One shared poll for every open map (≥1.5 s apart); diffs feed the event log.
async function snapshot() {
  if (!URL_() || !TOKEN()) return { ok: false, error: 'not_configured' }
  if (last && Date.now() - lastAt < 1500) return { ok: true, ...last }
  if (!inflight) {
    inflight = fetchAgent().then((cur) => { diff(last, cur); last = cur; lastAt = Date.now(); return cur })
      .catch((e) => { if (!last || Date.now() - lastAt > 10000) event('error', `SIP server status unavailable: ${e.message}`); throw e })
      .finally(() => { inflight = null })
  }
  try { return { ok: true, ...(await inflight) } } catch (e) { return { ok: false, error: e.message, stale: last } }
}

// Watch around the clock (one slot only), so the log keeps recording when nobody has the map open.
function start() {
  if (!URL_() || !TOKEN()) return null
  const t = require('./active-slot').singletonInterval('voice-map-watch', () => snapshot().catch(() => {}), 3000)
  if (t && typeof t.unref === 'function') t.unref()
  return t
}

module.exports = { snapshot, event, events: list, start, legOf }
