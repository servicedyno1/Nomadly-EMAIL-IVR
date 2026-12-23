// T1 edge tests: reconnect settle delay (reconnectSettleSec) + quick reconnect check timeout (reconnectCheckMin), customer-case replay.
// Run: cd /app/js && node tests/test_bulk_phone_reconnect_settle_t1.js
process.env.BULK_ESIM_WORKER = 'false'
require('dotenv').config({ path: require('path').join(__dirname, '../../backend/.env') })
const { MongoClient } = require('mongodb')
const B = require('../bulk-esim/core')
let pass = 0, fail = 0
const ok = (c, m, x = '') => { c ? pass++ : fail++; console.log(`${c ? '✅' : '❌'} ${m}${c ? '' : ` — ${x}`}`) }
;(async () => {
  const cli = await MongoClient.connect(process.env.MONGO_URL), db = cli.db(process.env.DB_NAME), alerts = []
  await B.init({ db, log: () => {}, notifyAdmin: (x) => alerts.push(String(x)) })
  const C = (n) => db.collection(n), R = String(1000 + Math.floor(Math.random() * 8999)), DEV = `RS${R}`
  const S = `TEST_ESIM-RSS-${R}`, T = `TEST_ESIM-RST-${R}`, M = `TEST_ESIM-RSM-${R}`, WH = `rs-wh-${R}`
  const prevRoute = (await C('bsConfig').findOne({ _id: 'route' }))?.value || 'spenza'
  const keep = await C('bsEsims').find({ status: { $in: ['available', 'in_use', 'active', 'allocated'] } }).project({ _id: 1, status: 1 }).toArray()
  const ago = (ms) => new Date(Date.now() - ms)
  const pend = (id) => C('bsTests').findOne({ esimId: id, type: 'check', result: 'pending' })
  try {
    if (keep.length) await C('bsEsims').updateMany({ _id: { $in: keep.map(k => k._id) } }, { $set: { status: 'rs_parked' } })
    await B.setConfig({ birdCheckNumber: '' }, 'test') // reconnect checks here are SIM-to-SIM (Bird receiver off)
    await B.setRoute('phones'); const c = await B.cfg()
    ok(c.reconnectSettleSec === 90 && c.reconnectCheckMin === 4, 'DEFAULTS reconnectSettleSec=90, reconnectCheckMin=4', JSON.stringify([c.reconnectSettleSec, c.reconnectCheckMin]))
    await C('bsGwDevices').insertOne({ _id: DEV, name: `TEST_Pixel-${R}`, approved: true, link: 'online', lastSeen: new Date(), lines: [] })
    const line = (id, role, sub) => ({ _id: id, role, status: 'available', health: 'healthy', msisdn: `+1555${sub}${R}`, account: B.gateway.ID, iccid: `gw-${DEV}-${sub}`, replacedBy: null, stats: { submitted: 0 }, createdAt: new Date(), activationDate: new Date() })
    // Customer case shape: tester (slot 2) + service (slot 6) on the same phone.
    await C('bsEsims').insertMany([line(S, 'service', '06'), line(T, 'tester', '02')])
    await C('bsWebhooks').insertOne({ _id: WH, at: new Date() })
    process.env.BULK_ESIM_FAKE_CHECKS = 'manual'

    // phoneBack: both lines held, no check, no message queued.
    const t0 = Date.now(); await B.phoneBack({ _id: DEV })
    const [s0, t0e] = [await C('bsEsims').findOne({ _id: S }), await C('bsEsims').findOne({ _id: T })]
    ok(s0.awaitCheck === true && t0e.awaitCheck === true && +s0.awaitSince >= t0 - 1000 && +t0e.awaitSince >= t0 - 1000, 'phoneBack: both lines awaitCheck + fresh awaitSince')
    ok(!(await C('bsTests').findOne({ esimId: { $in: [S, T] } })) && !(await C('bsMessages').findOne({ esimId: { $in: [S, T] }, system: true })), 'phoneBack: no check row and no check text queued')

    // Settle boundary: 89 s → nothing; 91 s → both.
    await C('bsEsims').updateMany({ _id: { $in: [S, T] } }, { $set: { awaitSince: ago(89e3) } }); await B.awaitRetry(c)
    ok(!(await pend(S)) && !(await pend(T)), 'awaitRetry at 89 s: no check yet')
    await C('bsEsims').updateMany({ _id: { $in: [S, T] } }, { $set: { awaitSince: ago(91e3) } }); await B.awaitRetry(c)
    const ps = await pend(S), pt = await pend(T)
    ok(ps?.kind === 'reconnect' && pt?.kind === 'reconnect', 'awaitRetry at 91 s: BOTH tester and service get a reconnect check', JSON.stringify([ps?.kind, pt?.kind]))
    ok(ps?.peer === T && pt?.peer === S, 'reconnect checks pair tester ⇄ service', JSON.stringify([ps?.peer, pt?.peer]))
    await B.awaitRetry(c)
    ok((await C('bsTests').countDocuments({ esimId: { $in: [S, T] }, type: 'check' })) === 2, 'awaitRetry does not duplicate while a check is pending')

    // Flap: phone back again while a check is pending → awaitSince refreshed, still held.
    await B.phoneBack({ _id: DEV })
    ok(+(await C('bsEsims').findOne({ _id: S })).awaitSince > Date.now() - 5000, 'phoneBack again refreshes awaitSince (re-settles)')

    // Timeout boundary: 3 min → still pending; 5 min → no_delivery (tester, the 0980 case) / no_return (service with out leg).
    await C('bsEsims').updateMany({ _id: { $in: [S, T] } }, { $set: { sendMiss: 1, recvMiss: 1 } })
    await C('bsTests').updateMany({ esimId: { $in: [S, T] }, result: 'pending' }, { $set: { at: ago(3 * 60e3) } })
    await B.checkTimeouts(c)
    ok(!!(await pend(S)) && !!(await pend(T)), 'reconnect check at 3 min: still pending')
    await C('bsTests').updateOne({ esimId: T, result: 'pending' }, { $set: { at: ago(5 * 60e3) } })
    await C('bsTests').updateOne({ esimId: S, result: 'pending' }, { $set: { at: ago(5 * 60e3), 'legs.out': true } })
    alerts.length = 0; await B.checkTimeouts(c)
    const tt = await C('bsTests').findOne({ esimId: T, type: 'check' }, { sort: { at: -1 } }), st = await C('bsTests').findOne({ esimId: S, type: 'check' }, { sort: { at: -1 } })
    ok(tt.result === 'no_delivery' && st.result === 'no_return', 'reconnect check at 5 min: no_delivery / no_return', JSON.stringify([tt.result, st.result]))
    const [s1, t1] = [await C('bsEsims').findOne({ _id: S }), await C('bsEsims').findOne({ _id: T })]
    ok(s1.health === 'healthy' && t1.health === 'healthy' && !s1.suspectAt && !t1.suspectAt, 'missed reconnect: health stays healthy')
    ok(s1.sendMiss === 1 && s1.recvMiss === 1 && t1.sendMiss === 1 && t1.recvMiss === 1, 'missed reconnect: sendMiss/recvMiss not incremented', JSON.stringify([s1.sendMiss, s1.recvMiss, t1.sendMiss, t1.recvMiss]))
    ok(!alerts.some(a => a.includes('🟠')), 'missed reconnect: no suspect alert', alerts.join(' | '))
    ok(alerts.filter(a => a.includes('⚠️') && a.includes('after reconnect')).length === 2, 'missed reconnect: checkAlert "⚠️ missed · after reconnect" for both', alerts.join(' | '))
    ok(!(await C('bsTests').findOne({ esimId: { $in: [S, T] }, kind: 'recheck' })), 'missed reconnect: no suspect recheck started')
    ok(s1.awaitCheck === true && t1.awaitCheck === true, 'missed reconnect: lines still held')
    ok(!(await B.pickEsim({ cid: `Nomadly:rs${R}`, to: '+12125550130', campaignId: `cp_rs${R}` }, c)), 'still held: pickEsim returns nothing')

    // Retry → second miss → retry again: never escalates (report: endless 4-min alert loop for a truly dead line?).
    let alertsMiss = 0
    await C('bsEsims').updateMany({ _id: { $in: [S, T] } }, { $set: { awaitSince: ago(120e3) } }) // settle passed after the flap above
    for (let i = 0; i < 3; i++) {
      await B.awaitRetry(c)
      const p = await pend(T); if (!p) break
      await C('bsTests').updateMany({ esimId: { $in: [S, T] }, result: 'pending' }, { $set: { at: ago(5 * 60e3) } })
      alerts.length = 0; await B.checkTimeouts(c); alertsMiss += alerts.filter(a => a.includes('⚠️')).length
    }
    const t3 = await C('bsEsims').findOne({ _id: T })
    ok(t3.reconnectMiss >= 3 && t3.health === 'healthy', 'after 3 reconnect misses: counted, still not suspect/miss-counted', JSON.stringify({ r: t3.reconnectMiss, h: t3.health }))
    // Back-off: no new check within 15 min, then re-checked.
    await B.awaitRetry(c); ok(!(await pend(T)), 'after 3 misses the retry backs off (no check within 15 min)')
    await C('bsTests').updateMany({ esimId: { $in: [S, T] }, kind: 'reconnect' }, { $set: { at: ago(16 * 60e3) } })
    await B.awaitRetry(c); ok(!!(await pend(T)), 'after 15 min the line is re-checked')
    await C('bsTests').updateMany({ esimId: { $in: [S, T] }, result: 'pending' }, { $set: { result: 'void' } })
    await C('bsEsims').updateMany({ _id: { $in: [S, T] } }, { $set: { reconnectMiss: 0 } }); await C('bsTests').updateMany({ esimId: { $in: [S, T] }, kind: 'reconnect' }, { $set: { at: ago(20 * 60e3) } })

    // Non-reconnect checks keep old 10-min logic.
    await C('bsEsims').updateMany({ _id: { $in: [S, T] } }, { $set: { awaitCheck: null, sendMiss: 0, recvMiss: 0, health: 'healthy' } })
    await C('bsTests').updateMany({ esimId: { $in: [S, T] }, result: 'pending' }, { $set: { result: 'void' } })
    await B.startCheck(await C('bsEsims').findOne({ _id: S }), 'periodic')
    await C('bsTests').updateOne({ esimId: S, result: 'pending' }, { $set: { at: ago(5 * 60e3) } }); await B.checkTimeouts(c)
    ok((await pend(S))?.kind === 'periodic', 'periodic check at 5 min: still pending (10-min rule)')
    await C('bsTests').updateOne({ esimId: S, result: 'pending' }, { $set: { at: ago(11 * 60e3) } }); alerts.length = 0; await B.checkTimeouts(c)
    const s4 = await C('bsEsims').findOne({ _id: S })
    ok(s4.health === 'suspect' && s4.sendMiss === 1 && alerts.some(a => a.includes('🟠')) && (await pend(S))?.kind === 'recheck', 'periodic check at 11 min: suspect + sendMiss 1 + 🟠 + recheck', JSON.stringify({ h: s4.health, m: s4.sendMiss }))

    // Pass path: reconnect check passes → awaitCheck cleared, line sends.
    await C('bsTests').updateMany({ esimId: { $in: [S, T] }, result: 'pending' }, { $set: { result: 'void' } })
    await C('bsEsims').updateMany({ _id: { $in: [S, T] } }, { $set: { health: 'healthy', sendMiss: 0, awaitCheck: true, awaitSince: ago(120e3) }, $unset: { suspectAt: '' } })
    delete process.env.BULK_ESIM_FAKE_CHECKS
    await B.awaitRetry(c)
    const [s5, t5] = [await C('bsEsims').findOne({ _id: S }), await C('bsEsims').findOne({ _id: T })]
    ok(!s5.awaitCheck && !t5.awaitCheck, 'passed reconnect checks clear awaitCheck on both lines')
    const p5 = await B.pickEsim({ cid: `Nomadly:rs${R}`, to: '+12125550131', campaignId: `cp_rs${R}` }, c)
    ok(p5?._id === S && (await B.ready()).send, 'after pass: pickEsim → service line, ready().send true', p5?._id)

    // Legacy line (awaitCheck true, no awaitSince) is checked at once.
    process.env.BULK_ESIM_FAKE_CHECKS = 'manual'
    await C('bsEsims').updateOne({ _id: S }, { $set: { awaitCheck: true }, $unset: { awaitSince: '' } }); await B.awaitRetry(c)
    ok((await pend(S))?.kind === 'reconnect', 'legacy waiting line without awaitSince gets checked')

    // Monitor-fault interaction: two reconnect misses to the same monitor within 30 min.
    await C('bsTests').updateMany({ esimId: { $in: [S, T] }, result: 'pending' }, { $set: { result: 'void' } })
    await C('bsEsims').insertOne({ ...line(M, 'monitor', '09'), iccid: `gw-${DEV}-09` })
    await C('bsEsims').updateMany({ _id: { $in: [S, T] } }, { $set: { awaitCheck: true, awaitSince: ago(120e3), sendMiss: 0 } })
    await B.awaitRetry(c)
    const pm = [await pend(S), await pend(T)]
    console.log(`   info: reconnect peers with a monitor present: ${pm.map(x => x?.peer).join(',')}`)
    await C('bsTests').updateMany({ esimId: { $in: [S, T] }, result: 'pending' }, { $set: { at: ago(5 * 60e3) } })
    alerts.length = 0; await B.checkTimeouts(c)
    const [s6, t6, m6] = [await C('bsEsims').findOne({ _id: S }), await C('bsEsims').findOne({ _id: T }), await C('bsEsims').findOne({ _id: M })]
    ok(!alerts.some(a => a.includes('🩺')) && m6.status === 'available', 'two reconnect misses (one phone outage) do NOT blame/replace the monitor', JSON.stringify({ mon: m6.status, alerts }))
    ok((s6.sendMiss || 0) >= 0 && (t6.sendMiss || 0) >= 0, 'sendMiss never goes negative', JSON.stringify([s6.sendMiss, t6.sendMiss]))
  } catch (err) { fail++; console.log('❌ crashed', err.stack) } finally {
    delete process.env.BULK_ESIM_FAKE_CHECKS
    for (const k of keep) await C('bsEsims').updateOne({ _id: k._id }, { $set: { status: k.status } })
    await B.setRoute(prevRoute).catch(() => {})
    const ids = [S, T, M]
    await C('bsEsims').deleteMany({ _id: { $in: ids } }); await C('bsTests').deleteMany({ esimId: { $in: ids } })
    await C('bsMessages').deleteMany({ $or: [{ esimId: { $in: ids }, system: true }, { cid: `Nomadly:rs${R}` }] }); await C('bsGwDevices').deleteOne({ _id: DEV }); await C('bsWebhooks').deleteOne({ _id: WH })
    console.log(`\n${pass} passed, ${fail} failed`); await cli.close(); process.exit(fail ? 1 : 0)
  }
})()
