#!/usr/bin/env node
// Live QA of free/test call points. Run ON the droplet: node qa_testpoints.js <brand-app> <test> [args]
// Tests: landing <to> [showAs] | webtrial <chatId> <to> [showAs] | logs <sinceISO> <number>
'use strict'
const fs = require('fs'), crypto = require('crypto'), { execSync } = require('child_process')
const [APP, TEST, ...ARGS] = process.argv.slice(2)
const REL = execSync(`pm2 jlist`, { encoding: 'utf8', maxBuffer: 64e6 })
const procs = JSON.parse(REL).filter(p => p.name.startsWith(`${APP}-`) && p.pm2_env.status === 'online')
const CWD = procs[0].pm2_env.pm_cwd, PM2 = procs.map(p => p.name)
for (const l of fs.readFileSync(`/opt/nomadly/shared/${APP}/backend.env`, 'utf8').split('\n')) { const m = l.match(/^([A-Z0-9_]+)=(.*)$/); if (m) process.env[m[1]] = m[2].replace(/^"|"$/g, '') }
const jwt = require(`${CWD}/node_modules/jsonwebtoken`), { MongoClient } = require(`${CWD}/node_modules/mongodb`)
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex')
const secret = () => sha(`cloudivr-web:${process.env.WEB_SESSION_SECRET || process.env.SESSION_SECRET}`)
const HOST = `https://${process.env.CLOUDIVR_WEB_DOMAIN || 'cloudivr.net'}/api/cloudivr-web`
const sleep = (ms) => new Promise(r => setTimeout(r, ms))
const DEV = `qa-${crypto.randomBytes(6).toString('hex')}`
async function api(path, body, cookie) {
  const r = await fetch(`${HOST}${path}`, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', 'x-civr-device': DEV, ...(cookie ? { cookie } : {}) }, body: body ? JSON.stringify(body) : undefined })
  let j; try { j = await r.json() } catch (_) { j = null }
  return { status: r.status, body: j }
}
function logsSince(t0, re) {
  const out = []
  for (const p of PM2) {
    const txt = execSync(`pm2 logs ${p} --nostream --lines 4000 2>/dev/null || true`, { encoding: 'utf8', maxBuffer: 256e6 })
    for (const l of txt.split('\n')) { const m = l.match(/(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)/); if (m && new Date(m[1] + 'Z') >= t0 && re.test(l)) out.push(l.replace(/^.*?\|\s*/, '').slice(0, 330)) }
  }
  return [...new Set(out)]
}
const db = async () => (await MongoClient.connect(process.env.MONGO_URL)).db(process.env.DB_NAME)

async function landing(to, showAs) {
  const t0 = new Date(Date.now() - 2000), email = `qa+${Date.now()}@cloudivr-qa.invalid`
  const token = jwt.sign({ email, k: 'try' }, sha(`try:${secret()}`), { expiresIn: '20m' })
  const r = await api('/public/try/call-me', { token, to, ...(showAs ? { showAs } : {}), deviceId: DEV })
  console.log('call-me →', r.status, JSON.stringify(r.body))
  if (r.status !== 201) return
  const phases = []
  for (let i = 0; i < 70; i++) {
    const s = await api(`/public/try/calls/${r.body.id}`)
    const p = s.body?.phase; if (phases[phases.length - 1] !== p) phases.push(p)
    if (['ended', 'no_answer'].includes(p)) { console.log('final status', JSON.stringify(s.body)); break }
    await sleep(2000)
  }
  console.log('phases', phases.join(' → '))
  await sleep(3000)
  report(t0, to)
  // Keep the record, but tag it as QA so it doesn't count against the network / destination limits.
  const d = await db(); await d.collection('webTryCalls').updateOne({ _id: r.body.id }, { $set: { qa: true, ip: 'qa', deviceId: null, to: `${to}#qa`, email: `${email}#qa` } }); process.exit(0)
}

async function webtrial(chatId, to, showAs) {
  const d = await db(), acc = await d.collection('webAccounts').findOne({ _id: Number(chatId) })
  if (!acc) throw new Error('no web account ' + chatId)
  await d.collection('webPrefs').updateOne({ _id: String(chatId) }, { $unset: { ivrTrialUsed: 1, ivrTrialPendingAt: 1 } })
  await d.collection('state').deleteOne({ _id: `ivrTrialUsed_${chatId}` })
  const cookie = `civr_session=${jwt.sign({ sub: acc._id, v: acc.tokenVersion || 0 }, secret(), { expiresIn: '10m' })}`
  const t0 = new Date(Date.now() - 2000)
  const body = { to, mode: 'transfer', text: 'Hello, this is a CloudIVR free Quick IVR test call. Press 1 to be connected.', ...(showAs ? { showAs } : {}) }
  const st = await api('/calls/trial', null, cookie); console.log('trial status →', st.status, JSON.stringify(st.body).slice(0, 300))
  const r = await api('/calls/trial', body, cookie); console.log('trial call →', r.status, JSON.stringify(r.body).slice(0, 500))
  if (r.status >= 400) process.exit(0)
  await sleep(75000)
  report(t0, to)
  process.exit(0)
}

function report(t0, to) {
  const esc = to.replace('+', '\\+')
  const lines = logsSince(t0, new RegExp(`${esc}|SystemCaller|custom caller ID|can't be shown|MultiTEL|refused|CloudIVR-Web\\] free`))
  console.log('--- app log lines ---'); lines.filter(l => !/PAYLOAD DUMP: direction=outgoing/.test(l)).slice(0, 40).forEach(l => console.log(l))
  const inbound = lines.filter(l => /direction=incoming/.test(l) && l.includes(`to=${to}`)).map(l => (l.match(/from=([^,]+)/) || [])[1])
  console.log('=== CALLER ID SEEN BY RECEIVING NUMBER:', inbound.length ? [...new Set(inbound)].join(', ') : 'no inbound leg logged')
}

const PORT = () => { const p = procs[0].pm2_env.env?.PORT || procs[0].pm2_env.PORT; return p }
let upd = Math.floor(Date.now() / 1000)
async function bot(chatId, ...words) {
  const text = words.join(' ')
  const port = execSync(`ss -ltnp | grep 'pid=${procs[0].pid},' | grep -o ':[0-9]*' | head -1`, { encoding: 'utf8' }).trim().slice(1)
  const t0 = new Date(Date.now() - 1000)
  const r = await fetch(`http://127.0.0.1:${port}/telegram/webhook`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ update_id: upd++, message: { message_id: upd, from: { id: Number(chatId), is_bot: false, first_name: 'QA', language_code: 'en' }, chat: { id: Number(chatId), type: 'private', first_name: 'QA' }, date: Math.floor(Date.now() / 1000), text } }) })
  console.log('webhook', port, r.status, JSON.stringify(text))
  await sleep(Number(process.env.WAIT || 4000))
  const d = await db(), st = await d.collection('state').findOne({ _id: String(chatId) }) || await d.collection('state').findOne({ _id: Number(chatId) })
  console.log('state.action =', st?.action || st?.val?.action, '| ivrObData =', JSON.stringify(st?.ivrObData || st?.val?.ivrObData || null))
  logsSince(t0, new RegExp(`${chatId}|SystemCaller|OutboundIVR|sendMessage|chat not found`)).slice(0, 25).forEach(l => console.log(l))
  process.exit(0)
}
async function sipotp(chatId, showAs) {
  const d = await db(), o = await d.collection('testOtps').find({ chatId: { $in: [String(chatId), Number(chatId)] } }).sort({ createdAt: -1 }).limit(1).toArray()
  if (!o.length) throw new Error('no OTP for chat')
  const base = process.env.SELF_URL
  const v = await (await fetch(`${base}/phone/test/verify-otp`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ otp: o[0].otp }) })).json()
  console.log('verify-otp →', JSON.stringify({ ...v, sipPassword: v.sipPassword ? '***' : undefined }))
  fs.writeFileSync('/tmp/qa_sip.json', JSON.stringify(v))
  const opt = await (await fetch(`${base}/phone/test/caller-id-options?sipUsername=${v.sipUsername}`)).json(); console.log('caller-id-options →', JSON.stringify(opt))
  if (showAs) { const c = await fetch(`${base}/phone/test/caller-id`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sipUsername: v.sipUsername, showAs: showAs === 'none' ? '' : showAs }) }); console.log('caller-id →', c.status, await c.text()) }
  process.exit(0)
}
async function web(chatId, method, path, json, waitS) {
  const d = await db(), acc = await d.collection('webAccounts').findOne({ _id: Number(chatId) })
  const cookie = `civr_session=${jwt.sign({ sub: acc._id, v: acc.tokenVersion || 0 }, secret(), { expiresIn: '10m' })}`
  const t0 = new Date(Date.now() - 1000)
  const r = await fetch(`${HOST}${path}`, { method, headers: { 'content-type': 'application/json', cookie }, body: method === 'GET' ? undefined : (json || '{}') })
  console.log(method, path, '→', r.status, (await r.text()).slice(0, 700))
  if (waitS) { await sleep(Number(waitS) * 1000); const n = (JSON.parse(json || '{}').to) || decodeURIComponent(path.split('/')[2] || ''); report(t0, n) }
  process.exit(0)
}
async function browser(to) {
  const email = `qa+${Date.now()}@cloudivr-qa.invalid`
  const token = jwt.sign({ email, k: 'try' }, sha(`try:${secret()}`), { expiresIn: '20m' })
  const r = await api('/public/try/browser', { token, to, deviceId: DEV })
  console.log('browser →', r.status, JSON.stringify({ ...r.body, password: r.body?.password ? '***' : undefined }))
  if (r.body?.login) fs.writeFileSync('/tmp/qa_sip.json', JSON.stringify({ sipUsername: r.body.login, sipPassword: r.body.password, sipDomain: r.body.domain || process.env.SIP_DOMAIN, tryId: r.body.id }))
  const r2 = await api('/public/try/browser', { token, to, showAs: '+16465832917', deviceId: DEV }); console.log('browser+showAs →', r2.status, JSON.stringify(r2.body))
  const d = await db(); await d.collection('webTryCalls').updateOne({ _id: r.body.id }, { $set: { qa: true, ip: 'qa', deviceId: null, to: `${to}#qa`, email: `${email}#qa` } }); process.exit(0)
}
({ browser, web, bot, sipotp, landing, webtrial, logs: async (since, n) => { report(new Date(since), n); process.exit(0) } })[TEST](...ARGS).catch(e => { console.error(e); process.exit(1) })
