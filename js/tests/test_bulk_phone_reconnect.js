// Phone back online: its lines wait for a passed delivery check before sending again; texts wait meanwhile; ready() and
// pickEsim ignore waiting lines; a missed reconnect check is re-run.
// Run: cd /app/js && node tests/test_bulk_phone_reconnect.js
process.env.BULK_ESIM_WORKER = 'false'
require('dotenv').config({ path: require('path').join(__dirname, '../../backend/.env') })
const { MongoClient } = require('mongodb')
const B = require('../bulk-esim/core')
let pass = 0, fail = 0
const ok = (c, m, x = '') => { c ? pass++ : fail++; console.log(`${c ? '✅' : '❌'} ${m}${c ? '' : ` — ${x}`}`) }
;(async () => {
  const cli = await MongoClient.connect(process.env.MONGO_URL), db = cli.db(process.env.DB_NAME), alerts = []
  await B.init({ db, log: () => {}, notifyAdmin: (x) => alerts.push(String(x)) })
  const C = (n) => db.collection(n), R = String(1000 + Math.floor(Math.random() * 8999)), DEV = `RC${R}`, A = `ESIM-RCA-${R}`, T = `ESIM-RCT-${R}`
  const prevRoute = (await C('bsConfig').findOne({ _id: 'route' }))?.value || 'spenza'
  const keep = await C('bsEsims').find({ status: { $in: ['available', 'in_use', 'active', 'allocated'] } }).project({ _id: 1, status: 1 }).toArray()
  try {
    if (keep.length) await C('bsEsims').updateMany({ _id: { $in: keep.map(k => k._id) } }, { $set: { status: 'rc_parked' } })
    await B.setRoute('phones'); const c = await B.cfg()
    await C('bsGwDevices').insertOne({ _id: DEV, name: `Pixel-${R}`, approved: true, link: 'offline', lastSeen: new Date(), lines: [] })
    const line = (id, role, sub) => ({ _id: id, role, status: 'available', health: 'healthy', msisdn: `+1629${sub}${R}`, account: B.gateway.ID, iccid: `gw-${DEV}-${sub}`, replacedBy: null, stats: { submitted: 0 }, createdAt: new Date(), activationDate: new Date() })
    await C('bsEsims').insertMany([line(A, 'service', '61'), line(T, 'tester', '62')])

    // Reconnect with checks left pending (manual mode): lines wait, nothing sends, customers told it's coming back.
    process.env.BULK_ESIM_FAKE_CHECKS = 'manual'
    await B.phoneBack({ _id: DEV })
    ok((await C('bsEsims').findOne({ _id: A })).awaitCheck === true && !(await C('bsTests').findOne({ esimId: A, type: 'check', kind: 'reconnect' })), 'reconnected phone: line held, check NOT sent while the radio settles')
    await B.awaitRetry(c)
    ok(!(await C('bsTests').findOne({ esimId: A, type: 'check', kind: 'reconnect' })), 'no check within the 90 s settle time')
    await C('bsEsims').updateMany({ _id: { $in: [A, T] } }, { $set: { awaitSince: new Date(Date.now() - 2 * 60e3) } })
    await B.awaitRetry(c)
    const a = await C('bsEsims').findOne({ _id: A })
    ok(a.awaitCheck === true && !!(await C('bsTests').findOne({ esimId: A, type: 'check', kind: 'reconnect', result: 'pending' })) && !!(await C('bsTests').findOne({ esimId: T, type: 'check', kind: 'reconnect', result: 'pending' })), 'after settling, BOTH lines get their reconnect check')
    // A lost reconnect text (4 min, no arrival) → re-checked; the line is NOT marked suspect or counted as a miss.
    await C('bsTests').updateMany({ esimId: { $in: [A, T] }, result: 'pending' }, { $set: { at: new Date(Date.now() - 5 * 60e3) } })
    await C('bsWebhooks').insertOne({ _id: `rc-wh-${R}`, at: new Date() })
    await B.checkTimeouts(c); await C('bsWebhooks').deleteOne({ _id: `rc-wh-${R}` })
    const am = await C('bsEsims').findOne({ _id: A })
    ok((await C('bsTests').findOne({ esimId: A, kind: 'reconnect' }, { sort: { at: 1 } })).result === 'no_delivery' && am.health === 'healthy' && !am.sendMiss, 'missed reconnect check times out after 4 min without suspect/miss count', JSON.stringify({ h: am.health, m: am.sendMiss }))
    await B.awaitRetry(c)
    ok(!!(await C('bsTests').findOne({ esimId: A, type: 'check', kind: 'reconnect', result: 'pending' })), 'missed reconnect check is retried')
    await C('bsTests').updateMany({ esimId: { $in: [A, T] }, result: 'pending' }, { $set: { result: 'void' } })
    const p = await B.pickEsim({ cid: `Nomadly:rc${R}`, to: '+12125550120', campaignId: `cp_rc${R}` }, c)
    ok(!p, 'no campaign text is sent before the check passes', p?._id)
    const one = await B.pickEsim({ cid: `Nomadly:rc${R}`, to: '+12125550121' }, c)
    ok(!one, 'no single text is sent before the check passes', one?._id)
    const rd = await B.ready()
    ok(!rd.send && rd.comingBack, 'customers see "coming back shortly" while the check runs', JSON.stringify(rd))
    ok(!(await B.freshSenders(c)).length, 'waiting line does not count as able to send (deadlines held)')

    // Missed / voided reconnect check → re-run while still waiting.
    await C('bsTests').updateMany({ esimId: { $in: [A, T] }, result: 'pending' }, { $set: { result: 'no_return' } })
    await B.awaitRetry(c)
    ok(!!(await C('bsTests').findOne({ esimId: A, type: 'check', kind: 'reconnect', result: 'pending' })), 'a missed reconnect check is started again')

    // Check passes (return leg arrives) → line sends again.
    await C('bsTests').updateMany({ esimId: { $in: [A, T] }, result: 'pending' }, { $set: { result: 'void' } })
    delete process.env.BULK_ESIM_FAKE_CHECKS
    await B.awaitRetry(c) // dry mode: checks pass at once
    const a2 = await C('bsEsims').findOne({ _id: A })
    ok(!a2.awaitCheck && a2.lastCheckOkAt, 'passed reconnect check clears the wait', JSON.stringify({ w: a2.awaitCheck }))
    const p2 = await B.pickEsim({ cid: `Nomadly:rc${R}`, to: '+12125550122', campaignId: `cp_rc${R}` }, c)
    ok(p2 && p2._id === A, 'after the check, campaign texts go out again', p2?._id)
    ok((await B.ready()).send, 'customers can send again')

    // Offline phone → ready() off (indexed count path), and back.
    await C('bsGwDevices').updateOne({ _id: DEV }, { $set: { lastSeen: new Date(Date.now() - 10 * 60e3) } })
    ok(!(await B.ready()).send, 'phone offline → ready().send false')
    await C('bsGwDevices').updateOne({ _id: DEV }, { $set: { lastSeen: new Date() } })
    ok((await B.ready()).send, 'phone online → ready().send true')
  } catch (err) { fail++; console.log('❌ crashed', err.stack) } finally {
    delete process.env.BULK_ESIM_FAKE_CHECKS
    for (const k of keep) await C('bsEsims').updateOne({ _id: k._id }, { $set: { status: k.status } })
    await B.setRoute(prevRoute).catch(() => {})
    await C('bsEsims').deleteMany({ _id: { $in: [A, T] } }); await C('bsTests').deleteMany({ esimId: { $in: [A, T] } })
    await C('bsMessages').deleteMany({ $or: [{ esimId: { $in: [A, T] }, system: true }, { cid: `Nomadly:rc${R}` }] }); await C('bsGwDevices').deleteOne({ _id: DEV })
    console.log(`\n${pass} passed, ${fail} failed`); await cli.close(); process.exit(fail ? 1 : 0)
  }
})()
