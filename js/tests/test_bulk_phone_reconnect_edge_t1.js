// T1 edge tests for phone reconnect wait (iter346): watch() transitions, no_peer, session/test pinning, offline peer,
// awaitRetry offline skip, holdSpent, ready() regex escaping.
// Run: cd /app/js && node tests/test_bulk_phone_reconnect_edge_t1.js
process.env.BULK_ESIM_WORKER = 'false'
require('dotenv').config({ path: require('path').join(__dirname, '../../backend/.env') })
const { MongoClient } = require('mongodb')
const B = require('../bulk-esim/core')
let pass = 0, fail = 0
const ok = (c, m, x = '') => { c ? pass++ : fail++; console.log(`${c ? '✅' : '❌'} ${m}${c ? '' : ` — ${x}`}`) }
;(async () => {
  const cli = await MongoClient.connect(process.env.MONGO_URL), db = cli.db(process.env.DB_NAME), alerts = []
  await B.init({ db, log: () => {}, notifyAdmin: (x) => alerts.push(String(x)) })
  const C = (n) => db.collection(n), R = String(1000 + Math.floor(Math.random() * 8999))
  const D1 = `TEST_E1.${R}+`, D2 = `TEST_E2${R}`, A = `ESIM-T1A-${R}`, T = `ESIM-T1T-${R}`, X = `ESIM-T1X-${R}`, SS = `TEST_ss${R}`, CID = `Nomadly:t1${R}`
  const ids = [A, T, X]
  const prevRoute = (await C('bsConfig').findOne({ _id: 'route' }))?.value || 'spenza'
  const prevHold = await C('bsConfig').findOne({ _id: 'spentHold' })
  const keep = await C('bsEsims').find({ status: { $in: ['available', 'in_use', 'active', 'allocated'] } }).project({ _id: 1, status: 1 }).toArray()
  try {
    if (keep.length) await C('bsEsims').updateMany({ _id: { $in: keep.map(k => k._id) } }, { $set: { status: 't1_parked' } })
    await B.setRoute('phones'); const c = await B.cfg()
    const line = (id, role, dev, sub) => ({ _id: id, role, status: 'available', health: 'healthy', msisdn: `+1629${sub}${R}`, account: B.gateway.ID, iccid: `gw-${dev}-${sub}`, replacedBy: null, stats: { submitted: 0 }, createdAt: new Date(), activationDate: new Date() })

    // 1. watch(): offline→online calls onBack, alert mentions the delivery check; online→online and first-seen do not.
    await C('bsGwDevices').insertMany([{ _id: D1, name: `T1-${R}`, approved: true, link: 'offline', lastSeen: new Date(), lines: [{ subId: 1, slot: 0, number: '+1' }] },
      { _id: D2, name: `T1b-${R}`, approved: true, lastSeen: new Date(), lines: [] }])
    const backs = [], once = async () => false
    await B.gateway.watch((m) => alerts.push(String(m)), once, async (d) => backs.push(d._id))
    ok(backs.includes(D1), 'watch: offline→online calls onBack', JSON.stringify(backs))
    ok(!backs.includes(D2), 'watch: first-seen phone (no link yet) does not call onBack')
    ok(alerts.some(a => a.includes(`T1-${R}`) && /delivery check first/.test(a)), 'watch: admin alert says lines get a delivery check first')
    backs.length = 0; await B.gateway.watch(() => {}, once, async (d) => backs.push(d._id))
    ok(!backs.includes(D1), 'watch: online→online does not call onBack again')
    await C('bsGwDevices').updateOne({ _id: D1 }, { $set: { link: 'paused' } }); backs.length = 0
    await B.gateway.watch(() => {}, once, async (d) => backs.push(d._id))
    ok(backs.includes(D1), 'watch: paused→online also triggers the reconnect check')

    // 2. phoneBack with no peer → wait cleared (nothing to check against)
    await C('bsEsims').insertOne(line(A, 'service', D1, '71'))
    process.env.BULK_ESIM_FAKE_CHECKS = 'manual'
    await B.phoneBack({ _id: D1 }); await C('bsEsims').updateMany({ awaitCheck: true }, { $set: { awaitSince: new Date(Date.now() - 2 * 60e3) } }); await B.awaitRetry(await B.cfg()) // after the settle time
    const a0 = await C('bsEsims').findOne({ _id: A })
    ok(!a0.awaitCheck, 'phoneBack: only line, no peer → awaitCheck cleared', JSON.stringify({ w: a0.awaitCheck }))

    // 3. Peer selection: line X on offline phone D2 is a candidate partner?
    await C('bsEsims').insertOne(line(X, 'service', D2, '73'))
    await C('bsGwDevices').updateOne({ _id: D2 }, { $set: { lastSeen: new Date(Date.now() - 60 * 60e3) } })
    await B.phoneBack({ _id: D1 }); await C('bsEsims').updateMany({ awaitCheck: true }, { $set: { awaitSince: new Date(Date.now() - 2 * 60e3) } }); await B.awaitRetry(await B.cfg()) // after the settle time
    const chk = await C('bsTests').findOne({ esimId: A, type: 'check', kind: 'reconnect', result: 'pending' })
    ok((!chk || chk.peer !== X) && !(await C('bsEsims').findOne({ _id: A })).awaitCheck, 'reconnect check does not use a line on an OFFLINE phone as its partner', `peer=${chk?.peer}`)
    await C('bsTests').updateMany({ esimId: A, result: 'pending' }, { $set: { result: 'void' } })

    // 4. awaitRetry skips a waiting line whose phone is offline
    await C('bsEsims').updateOne({ _id: X }, { $set: { awaitCheck: true } })
    const before = await C('bsTests').countDocuments({ esimId: X })
    await B.awaitRetry(c)
    ok((await C('bsTests').countDocuments({ esimId: X })) === before, 'awaitRetry: no check for a waiting line on an offline phone')
    await C('bsEsims').updateOne({ _id: X }, { $set: { status: 't1_off' } })

    // 5. Awaiting lines vs session / test / reply pinning
    await C('bsEsims').insertOne(line(T, 'tester', D1, '72'))
    await C('bsEsims').updateMany({ _id: { $in: [A, T] } }, { $set: { awaitCheck: true } })
    await C('bsSessions').insertOne({ _id: SS, cid: CID, to: '+12125550130', esimId: A, status: 'active', lastActivityAt: new Date() })
    const s1 = await B.pickEsim({ cid: CID, to: '+12125550130' }, c)
    ok(!s1, 'active session on awaiting line: text waits (not moved, not sent)', s1?._id)
    const s2 = await B.pickEsim({ cid: CID, to: '+12125550130', sessionId: SS }, c)
    ok(!s2, 'customer reply pinned to session (m.sessionId) waits while line awaits check', `picked ${s2?._id}`)
    const t1 = await B.pickEsim({ cid: CID, to: '+12125550131', test: true }, c)
    ok(!t1, 'customer test text (m.test) does not go out on an awaiting tester line', `picked ${t1?._id}`)
    const rd = await B.ready()
    ok(!rd.send && !rd.test && rd.comingBack, 'ready: awaiting → send=false, test=false, comingBack=true', JSON.stringify(rd))
    ok(!(await B.freshSenders(c)).length, 'freshSenders excludes awaiting lines')

    // 6. holdSpent holds deadlines while only awaiting lines exist
    await C('bsConfig').deleteOne({ _id: 'spentHold' })
    await B.holdSpent(c)
    ok(!!(await C('bsConfig').findOne({ _id: 'spentHold' }))?.at, 'holdSpent: hold started while lines await their check')

    // 7. Pass → ready true (regex with special chars in device id)
    await C('bsEsims').updateMany({ _id: { $in: [A, T] } }, { $set: { awaitCheck: null } })
    const rd2 = await B.ready()
    ok(rd2.send && !rd2.comingBack, 'ready: passed + device id with regex chars → send=true', JSON.stringify(rd2))
    await B.holdSpent(c)
    ok(!(await C('bsConfig').findOne({ _id: 'spentHold' }))?.at, 'holdSpent: hold released once a line passed')
  } catch (err) { fail++; console.log('❌ crashed', err.stack) } finally {
    delete process.env.BULK_ESIM_FAKE_CHECKS
    for (const k of keep) await C('bsEsims').updateOne({ _id: k._id }, { $set: { status: k.status } })
    await B.setRoute(prevRoute).catch(() => {})
    if (prevHold) await C('bsConfig').replaceOne({ _id: 'spentHold' }, prevHold, { upsert: true }); else await C('bsConfig').deleteOne({ _id: 'spentHold' })
    await C('bsEsims').deleteMany({ _id: { $in: ids } }); await C('bsTests').deleteMany({ esimId: { $in: ids } }); await C('bsSessions').deleteOne({ _id: SS })
    await C('bsMessages').deleteMany({ $or: [{ esimId: { $in: ids }, system: true }, { cid: CID }] }); await C('bsGwDevices').deleteMany({ _id: { $in: [D1, D2] } })
    console.log(`\n${pass} passed, ${fail} failed`); await cli.close(); process.exit(fail ? 1 : 0)
  }
})()
