// Lone phone line (its partner SIM is resting/retired): /bulk and /bulkcheck ask the phone for its two-way SIM test, and a pass
// puts the suspect line back to sending (production 2026-12-22: ESIM-0985 alone → round closed "0/1", no text sent).
// Run: cd /app/js && node tests/test_bulk_lone_line_simtest.js
process.env.BULK_ESIM_WORKER = 'false'
require('dotenv').config({ path: require('path').join(__dirname, '../../backend/.env') })
const { MongoClient } = require('mongodb')
const B = require('../bulk-esim/core')
const bot = require('../bulk-esim/bot')
let pass = 0, fail = 0
const ok = (c, m, x = '') => { c ? pass++ : fail++; console.log(`${c ? '✅' : '❌'} ${m}${c ? '' : ` — ${x}`}`) }
;(async () => {
  const cli = await MongoClient.connect(process.env.MONGO_URL), db = cli.db(process.env.DB_NAME), alerts = []
  await B.init({ db, log: () => {}, notifyAdmin: (x) => alerts.push(String(x)) })
  await B.setConfig({ birdCheckNumber: '' }, 'test') // these flows test SIM-to-SIM checks (Bird receiver off)
  const C = (n) => db.collection(n), R = String(1000 + Math.floor(Math.random() * 8999))
  const route = (await B.cfg()).route
  const DEV = `GW-LONE-${R}`, A = `ESIM-LN-A-${R}`, Z = `ESIM-LN-Z-${R}`, ids = [A, Z], nA = `+1865559${R}`, nZ = `+1502559${R}`
  const keep = await C('bsEsims').find({ status: { $in: ['available', 'in_use', 'active'] }, health: { $in: ['healthy', 'degraded', 'suspect'] }, _id: { $nin: ids } }).project({ _id: 1, health: 1 }).toArray()
  const res = (aOk, zOk) => ({ at: new Date(), error: null, results: [
    { from: nZ, to: nA, fromSub: 11, fromSlot: 0, toSub: 9, send: 'ok', received: zOk, secs: 4 },
    { from: nA, to: nZ, fromSub: 9, fromSlot: 1, toSub: 11, send: 'ok', received: aOk, secs: 5 }] })
  try {
    if (keep.length) await C('bsEsims').updateMany({ _id: { $in: keep.map(k => k._id) } }, { $set: { health: 'ln_parked' } })
    await B.setRoute('phones', 'test')
    await C('bsGwDevices').insertOne({ _id: DEV, approved: true, lastSeen: new Date(), lines: [{ subId: 11, slot: 0, number: nZ }, { subId: 9, slot: 1, number: nA }] })
    await C('bsEsims').insertMany([
      { _id: A, role: 'tester', status: 'available', health: 'suspect', msisdn: nA, account: 'phones', iccid: `gw-${DEV}-9`, replacedBy: null, stats: { submitted: 0 }, createdAt: new Date() },
      { _id: Z, role: 'service', status: 'replaced', health: 'sending_failure', msisdn: nZ, account: 'phones', iccid: `gw-${DEV}-11`, replacedBy: null, stats: { submitted: 0 }, createdAt: new Date(), updatedAt: new Date() },
    ])
    await C('bsConfig').deleteOne({ _id: 'checkRound' }); alerts.length = 0
    const said = []
    await bot.admin('7778889990', '/bulk', (m) => { said.push(String(m)) })
    ok(/phone SIM test requested on/.test(said[1] || '') && said[1].includes(DEV), '/bulk with a lone line asks the phone for its SIM test', said[1])
    ok(!!(await C('bsGwDevices').findOne({ _id: DEV })).selfTestReq, 'the phone gets the SIM-test request on its next check-in')
    const digest = alerts.find(a => /Line check round/.test(a)) || ''
    ok(/SIM test runs instead/.test(digest), 'the round result says the SIM test replaces the partner check', digest)

    // Failed SIM test (A's text never arrived) → A stays out.
    let got = await B.applySelfTest({ _id: DEV }, res(false, true))
    ok(!got.length && (await C('bsEsims').findOne({ _id: A })).health === 'suspect', 'a failed SIM test keeps the line out of sending', JSON.stringify(got))

    // Passed both ways → A back to healthy, recorded as a passed check; the resting line Z stays out.
    alerts.length = 0
    got = await B.applySelfTest({ _id: DEV }, res(true, true))
    const a = await C('bsEsims').findOne({ _id: A }), z = await C('bsEsims').findOne({ _id: Z })
    ok(got.length === 1 && got[0] === A && a.health === 'healthy' && a.lastCheckOkAt, 'a passed SIM test puts the suspect line back to sending', JSON.stringify({ got, h: a.health }))
    ok(z.status === 'replaced', 'the resting partner line stays out', z.status)
    ok(!!(await C('bsTests').findOne({ esimId: A, type: 'check', kind: 'sim_test', result: 'passed' })), 'the pass is recorded as a delivery check')
    ok(alerts.some(x => x.includes(A) && /SIM test passed — back to sending/.test(x)), 'the admin is told the line is back', alerts.join(' | '))

    // A new (testing) line on the phone joins the pool on a passed SIM test.
    await C('bsEsims').updateOne({ _id: A }, { $set: { status: 'testing', health: 'unknown' } })
    await B.applySelfTest({ _id: DEV }, res(true, true))
    ok((await C('bsEsims').findOne({ _id: A })).status === 'available', 'a new line joins the pool on a passed SIM test')
  } catch (e) { fail++; console.log('❌ crashed', e) } finally {
    await C('bsTests').deleteMany({ esimId: { $in: ids } })
    await C('bsEsims').deleteMany({ _id: { $in: ids } })
    await C('bsGwDevices').deleteMany({ _id: DEV })
    await C('bsGwJobs').deleteMany({ deviceId: DEV })
    await C('bsConfig').deleteOne({ _id: 'checkRound' })
    if (keep.length) for (const k of keep) await C('bsEsims').updateOne({ _id: k._id }, { $set: { health: k.health } })
    await B.setRoute(route || 'spenza', 'test')
    console.log(`\n${pass} passed, ${fail} failed`); await cli.close(); process.exit(fail ? 1 : 0)
  }
})()
