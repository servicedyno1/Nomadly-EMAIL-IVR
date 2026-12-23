// Blocked phone line: pauses after 5 failures in a row, its texts move to the other line, retries avoid the failed line,
// 3 "no service" errors pause too, re-checks are scheduled. Run: cd /app/js && node tests/test_bulk_phone_line_pause.js (needs :5000)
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
const bySub = {}
async function phone(token, failSub) {
  while (on) {
    const r = await api('GET', 'jobs?wait=1', null, token).catch(() => null)
    for (const j of r?.body?.jobs || []) {
      await sleep(80); bySub[j.subId] = (bySub[j.subId] || 0) + 1
      if (j.subId === failSub) await api('POST', 'result', { id: j.id, status: 'failed', code: 1, error: 'RESULT_ERROR_GENERIC_FAILURE' }, token)
      else await api('POST', 'result', { id: j.id, status: 'sent' }, token)
    }
    if (!r?.body?.jobs?.length) await sleep(80)
  }
}
;(async () => {
  const cli = await MongoClient.connect(process.env.MONGO_URL)
  const alerts = []
  await B.init({ db: cli.db(process.env.DB_NAME), log: () => {}, notifyAdmin: (m) => alerts.push(m) }); delete process.env.BULK_ESIM_WORKER
  await B.setConfig({ birdCheckNumber: '' }, 'test') // these flows test SIM-to-SIM checks (Bird receiver off)
  const C = (n) => B.db().collection(n), G = B.gateway
  const prevRoute = (await C('bsConfig').findOne({ _id: 'route' }))?.value || 'spenza'
  let deviceId
  try {
    const reg = await api('POST', 'register', { hwId: `pause${R}${Date.now()}`, model: 'Pixel 7' }); deviceId = reg.body.deviceId
    await G.setDevice(deviceId, { approved: true, name: `Pause-${R}` })
    const BAD = `+1205777${R}`, GOOD = `+1305777${R}`
    await api('POST', 'heartbeat', { lines: [{ subId: 1, slot: 0, number: BAD, carrier: 'T' }, { subId: 2, slot: 1, number: GOOD, carrier: 'A' }], battery: 90, charging: true }, reg.body.token)
    await B.setRoute('phones', 'test')
    await C('bsEsims').updateMany({ account: 'phones', msisdn: { $in: [BAD, GOOD] } }, { $set: { status: 'available', health: 'healthy', role: 'service', check: 'passed', failRun: 0, noSvcRun: 0 }, $unset: { failPause: '' } })
    const bad = await C('bsEsims').findOne({ msisdn: BAD, account: 'phones', status: 'available' }), good = await C('bsEsims').findOne({ msisdn: GOOD, account: 'phones', status: 'available' })
    t(bad && good, 'phone with a blocked line (SIM 1) and a working line (SIM 2)')
    // make the blocked line the least used so it is picked first
    await C('bsEsims').updateOne({ _id: bad._id }, { $set: { 'stats.submitted': 0 } }); await C('bsEsims').updateOne({ _id: good._id }, { $set: { 'stats.submitted': 999999 } })
    phone(reg.body.token, 1)
    const cu = await B.customer('nomadly', 990000400 + Math.floor(Math.random() * 99), 'pause')
    const N = 8
    for (let i = 0; i < N; i++) await B.sendOne(cu._id, `+1404666${R.slice(0, 3)}${i}`, `Pause test ${i}`, null, { unlimited: true })
    const mine = { cid: cu._id, body: /^Pause test/ }
    for (const end = Date.now() + 120000; Date.now() < end;) {
      await C('bsMessages').updateMany({ ...mine, status: 'queued' }, { $set: { nextAt: new Date() } }) // skip retry back-off in the test
      await B.claimWorker(); await B.tick().catch(() => {})
      if (await C('bsMessages').countDocuments({ ...mine, status: { $in: ['sent', 'delivered'] } }) >= N) break
      await sleep(300)
    }
    const b2 = await C('bsEsims').findOne({ _id: bad._id })
    t(!!b2.failPause && b2.health === 'suspect', 'blocked line paused (health suspect + failPause)', JSON.stringify({ h: b2.health, fp: b2.failPause, run: b2.failRun }))
    t(/5 failed texts in a row/.test(b2.failPause?.why || ''), 'reason: 5 failed texts in a row', b2.failPause?.why)
    t((bySub[1] || 0) <= 5, 'blocked line got no texts after it paused (≤5 tries)', bySub[1])
    const sent = await C('bsMessages').find(mine).toArray()
    t(sent.every(m => ['sent', 'delivered'].includes(m.status)), 'every text still went out (on the working line)', sent.map(m => m.status).join(','))
    t(sent.every(m => String(m.esimId) === String(good._id)), 'final sends all from the working line')
    const retried = sent.filter(m => (m.avoid || []).includes(bad._id))
    t(retried.length >= 1 && retried.every(m => String(m.esimId) !== String(bad._id)), 'retried texts remember and avoid the failed line', retried.length)
    t(alerts.some(a => /paused: 5 failed texts in a row/.test(a)), 'admin alerted once with the reason')
    t(alerts.filter(a => /paused:/.test(a) && a.includes(bad._id)).length === 1, 'only one pause alert')
    const g2 = await C('bsEsims').findOne({ _id: good._id })
    t(!g2.failPause && (g2.failRun || 0) === 0, 'working line untouched')
    // re-check scheduling
    await C('bsEsims').updateOne({ _id: bad._id }, { $set: { 'failPause.recheckAt': new Date(Date.now() - 1000) } })
    await B.recheckPaused(await B.cfg())
    const b3 = await C('bsEsims').findOne({ _id: bad._id })
    t(b3.failPause.rechecks === 1 && new Date(b3.failPause.recheckAt) > new Date(Date.now() + 25 * 60000) && !!b3.failPause.lastCheck, 're-check started and next one scheduled in 30 min', JSON.stringify(b3.failPause))
    // "no service" ×3 pauses the good line
    for (let i = 0; i < 2; i++) await B.lineFailed(g2, { kind: 'temporary', status: 4, message: 'RESULT_ERROR_NO_SERVICE' }, await B.cfg())
    t(!(await C('bsEsims').findOne({ _id: good._id })).failPause, '2 "no service" → not paused yet')
    await B.lineFailed(g2, { kind: 'temporary', status: 4, message: 'RESULT_ERROR_NO_SERVICE' }, await B.cfg())
    t(/3 "no service" errors in a row/.test((await C('bsEsims').findOne({ _id: good._id })).failPause?.why || ''), '3rd "no service" → paused')
    await B.lineFailed(g2, { kind: 'temporary', status: 503, message: 'Phone offline' }, await B.cfg())
    const g3 = await C('bsEsims').findOne({ _id: good._id })
    t(g3.failRun === 3, 'phone offline errors are not counted against the line', g3.failRun)
    // carrier drops texts the phone "sent": 5 failed delivery reports in a row pause the line
    const DL = `+1505777${R}`
    await api('POST', 'heartbeat', { lines: [{ subId: 1, slot: 0, number: BAD, carrier: 'T' }, { subId: 2, slot: 1, number: GOOD, carrier: 'A' }, { subId: 3, slot: 2, number: DL, carrier: 'V' }], battery: 90, charging: true }, reg.body.token)
    await B.syncInventory(G.ID)
    await C('bsEsims').updateMany({ account: 'phones', msisdn: DL }, { $set: { status: 'available', health: 'healthy', role: 'service', undeliveredStreak: 0, undeliveredTo: [] }, $unset: { failPause: '' } })
    const dl = await C('bsEsims').findOne({ account: 'phones', msisdn: DL, status: 'available' })
    for (let i = 0; i < 5; i++) {
      const id = `m_dl${R}${i}${Date.now()}`
      await C('bsMessages').insertOne({ _id: id, cid: cu._id, direction: 'out', status: 'sent', esimId: dl._id, to: `+1404777${R.slice(0, 3)}${i}`, body: 'Pause test dlr', providerId: id, sentAt: new Date(), createdAt: new Date() })
      await B.recordStatus(JSON.stringify({ id }), { messageId: id, status: 'failed', error: 'carrier' })
      if (i === 3) t(!(await C('bsEsims').findOne({ _id: dl._id })).failPause, '4 undelivered → not paused yet')
    }
    const d5 = await C('bsEsims').findOne({ _id: dl._id })
    t(/5 texts in a row not delivered/.test(d5.failPause?.why || '') && d5.health === 'suspect', '5 undelivered in a row → line paused (no number swap on phones)', JSON.stringify(d5.failPause))
  } catch (e) { fail++; console.log('❌ crashed', e.stack) } finally {
    on = false
    await B.setRoute(prevRoute, 'test-restore')
    await C('bsMessages').updateMany({ body: /^Pause test/, status: { $in: ['queued', 'processing'] } }, { $set: { status: 'expired', note: 'test cleanup' } })
    await C('bsEsims').updateMany({ account: 'phones', msisdn: { $regex: `777${R}$` } }, { $set: { status: 'replaced', note: 'test cleanup' } })
    if (deviceId) await G.setDevice(deviceId, { removed: true, approved: false })
    console.log(`\n${pass} passed, ${fail} failed`); await cli.close(); process.exit(fail ? 1 : 0)
  }
})()
