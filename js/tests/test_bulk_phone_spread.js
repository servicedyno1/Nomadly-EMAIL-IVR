// Phones share the load: least busy phone first, one text at a time per phone, per-phone daily cap.
// Run: cd /app/js && node tests/test_bulk_phone_spread.js   (needs the local app on :5000)
process.env.WEB_CLOUDIVR_DRY_RUN = 'true'
process.env.BULK_ESIM_WORKER = 'false'
require('dotenv').config({ path: require('path').join(__dirname, '../../backend/.env') })
const { MongoClient } = require('mongodb')
const B = require('../bulk-esim/core')
const BASE = 'http://localhost:5000/api/bulk-gateway'
const R = String(1000 + Math.floor(Math.random() * 8999))
let pass = 0, fail = 0
const t = (ok, name, extra = '') => { ok ? pass++ : fail++; console.log(`${ok ? '✅' : '❌'} ${name}${ok ? '' : ' ' + extra}`) }
const sleep = (ms) => new Promise(r => setTimeout(r, ms))
const api = async (method, path, body, token) => { const r = await fetch(`${BASE}/${path}`, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, body: await r.json() } }
let on = true
const sent = {}
async function phone(token, dev) {
  while (on) {
    const r = await api('GET', 'jobs?wait=1', null, token).catch(() => null)
    for (const j of r?.body?.jobs || []) { await sleep(250); sent[dev] = (sent[dev] || 0) + 1; await api('POST', 'result', { id: j.id, status: 'sent' }, token) }
    if (!r?.body?.jobs?.length) await sleep(100)
  }
}
;(async () => {
  const cli = await MongoClient.connect(process.env.MONGO_URL)
  await B.init({ db: cli.db(process.env.DB_NAME), log: () => {}, notifyAdmin: () => {} }); delete process.env.BULK_ESIM_WORKER
  const C = (n) => B.db().collection(n), G = B.gateway
  const prevRoute = (await C('bsConfig').findOne({ _id: 'route' }))?.value || 'spenza'
  const prevCap = (await B.cfg()).phoneDeviceDailyLimit
  const devs = []
  let maxPerPhone = 0, watching = true
  try {
    for (const k of [1, 2]) {
      const reg = await api('POST', 'register', { hwId: `spread${R}${k}${Date.now()}`, model: 'Pixel 7' })
      const { deviceId, token } = reg.body
      await G.setDevice(deviceId, { approved: true, name: `Spread-${k}` })
      await api('POST', 'heartbeat', { lines: [{ subId: 1, slot: 0, number: `+120${k}556${R}`, carrier: 'T' }, { subId: 2, slot: 1, number: `+130${k}556${R}`, carrier: 'A' }], battery: 90, charging: true }, token)
      devs.push({ deviceId, token })
    }
    await B.setRoute('phones', 'test')
    await C('bsEsims').updateMany({ account: 'phones', status: { $ne: 'replaced' }, msisdn: { $regex: `556${R}$` } }, { $set: { status: 'available', health: 'healthy', role: 'service', check: 'passed' } })
    const lines = await C('bsEsims').find({ account: 'phones', status: 'available', msisdn: { $regex: `556${R}$` } }).toArray()
    t(lines.length === 4, '2 phones × 2 lines in the pool', lines.length)
    await B.setConfig({ phoneDeviceDailyLimit: 3 }, 'test')
    for (const d of devs) phone(d.token, d.deviceId)
    ;(async () => { while (watching) { const g = await C('bsGwJobs').aggregate([{ $match: { deviceId: { $in: devs.map(d => d.deviceId) }, status: { $in: ['queued', 'claimed'] } } }, { $group: { _id: '$deviceId', n: { $sum: 1 } } }]).toArray(); for (const x of g) maxPerPhone = Math.max(maxPerPhone, x.n); await sleep(60) } })()
    const cu = await B.customer('nomadly', 990000300 + Math.floor(Math.random() * 99), 'spread')
    for (let i = 0; i < 8; i++) await B.sendOne(cu._id, `+1404555${R.slice(0, 3)}${i}`, `Spread test ${i}`, null, { unlimited: true })
    for (const end = Date.now() + 45000; Date.now() < end;) { await B.claimWorker(); await B.tick().catch(() => {}); if ((sent[devs[0].deviceId] || 0) + (sent[devs[1].deviceId] || 0) >= 6) break; await sleep(300) }
    await sleep(800); watching = false
    const a = sent[devs[0].deviceId] || 0, b = sent[devs[1].deviceId] || 0
    t(a > 0 && b > 0, 'both phones send (load spread across phones)', `${a}/${b}`)
    t(Math.abs(a - b) <= 1, 'load balanced between the phones', `${a}/${b}`)
    t(maxPerPhone <= 1, 'never more than one text at a time per phone', maxPerPhone)
    t(a <= 3 && b <= 3, 'per-phone daily cap (3) respected', `${a}/${b}`)
    const left = await C('bsMessages').countDocuments({ cid: cu._id, status: 'queued' })
    t(left >= 2, 'texts over the phones\' cap wait in the queue', left)
    const today = await B.phoneToday(new Date().toISOString().slice(0, 10))
    t((today[devs[0].deviceId] || 0) === a, 'per-phone today count matches what it sent', `${today[devs[0].deviceId]} vs ${a}`)
  } catch (e) { fail++; console.log('❌ crashed', e.stack) } finally {
    on = false; watching = false
    await B.setConfig({ phoneDeviceDailyLimit: prevCap }, 'test-restore')
    await B.setRoute(prevRoute, 'test-restore')
    await C('bsMessages').updateMany({ body: /^Spread test/, status: 'queued' }, { $set: { status: 'expired', note: 'spread test cleanup' } })
    await C('bsEsims').updateMany({ account: 'phones', msisdn: { $regex: `556${R}$` } }, { $set: { status: 'replaced', note: 'spread test cleanup' } })
    for (const d of devs) await G.setDevice(d.deviceId, { removed: true, approved: false })
    console.log(`\n${pass} passed, ${fail} failed`); await cli.close(); process.exit(fail ? 1 : 0)
  }
})()
