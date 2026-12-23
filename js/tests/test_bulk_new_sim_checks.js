// New eSIM checks: (1) not fired before the SIM has registered / settled, nothing counted; (2) a proven line is never blamed
// when its partner is a brand-new unproven SIM; (3) /bulk admin round includes new SIMs, restarts busy checks at once;
// (4) phone checks time out in ~4 min, not 10. Prod 2026-12-23: ESIM-0990 checked 1 s after insert → failed; ESIM-0989 blamed.
// Run: cd /app/js && node tests/test_bulk_new_sim_checks.js
process.env.BULK_ESIM_WORKER = 'false'
require('dotenv').config({ path: require('path').join(__dirname, '../../backend/.env') })
const { MongoClient } = require('mongodb')
const B = require('../bulk-esim/core')
let pass = 0, fail = 0
const ok = (c, m, x = '') => { c ? pass++ : fail++; console.log(`${c ? '✅' : '❌'} ${m}${c ? '' : ` — ${x}`}`) }
;(async () => {
  const cli = await MongoClient.connect(process.env.MONGO_URL), db = cli.db('test_bse_new_sim'); await db.dropDatabase()
  const alerts = []; await B.init({ db, log: () => {}, notifyAdmin: (x) => alerts.push(String(x)) })
  process.env.BULK_ESIM_WORKER = ''; process.env.BULK_ESIM_FAKE_CHECKS = 'manual'
  await B.setConfig({ quietStart: 0, quietEnd: 24 }, 'test')
  await db.collection('bsConfig').updateOne({ _id: 'route' }, { $set: { value: 'phones' } }, { upsert: true })
  const C = (n) => db.collection(n), GW = B.gateway, DEV = 'GW-NS'
  const L = (sub, number, carrier) => ({ subId: sub, slot: sub - 12, number, carrier, signal: 3 })
  await C('bsGwDevices').insertOne({ _id: DEV, approved: true, lastSeen: new Date(), lines: [L(12, '+18170000012', 'Orange'), L(13, '+12620000013', 'No service')] })
  const old = new Date(Date.now() - 40 * 86400e3)
  await C('bsEsims').insertMany([
    { _id: 'ESIM-P', role: 'tester', status: 'available', health: 'healthy', msisdn: '+18170000012', account: GW.ID, iccid: `gw-${DEV}-12`, lastCheckOkAt: new Date(), campaignSent: 0, stats: {}, createdAt: old, activationDate: old },
    { _id: 'ESIM-N', role: 'service', status: 'testing', health: 'unknown', msisdn: '+12620000013', account: GW.ID, iccid: `gw-${DEV}-13`, campaignSent: 0, stats: {}, createdAt: new Date(), activationDate: new Date() },
  ])
  await C('bsWebhooks').insertOne({ at: new Date() }) // inbound texts are flowing
  const c = await B.cfg(), tests = (q = {}) => C('bsTests').find({ type: 'check', ...q }).toArray()
  try {
    ok(GW.registered({ number: '+1', carrier: 'Orange' }) && !GW.registered({ number: '+1', carrier: 'No service' }) && !GW.registered({ number: '', carrier: 'Orange' }), 'registered(): needs a number on a real network')
    // (1) not on the network yet → wait, nothing sent or counted
    ok(await B.preUse(await C('bsEsims').findOne({ _id: 'ESIM-N' }), c) === 'wait' && !(await tests({ esimId: 'ESIM-N' })).length, 'new SIM with "No service": no check yet, nothing counted')
    await C('bsGwDevices').updateOne({ _id: DEV }, { $set: { 'lines.1.carrier': 'vodafone ES' } })
    ok(await B.preUse(await C('bsEsims').findOne({ _id: 'ESIM-N' }), c) === 'wait', 'registered but appeared seconds ago: still waits for it to settle')
    await C('bsEsims').updateOne({ _id: 'ESIM-N' }, { $set: { createdAt: new Date(Date.now() - 2 * 60e3), activationDate: new Date(Date.now() - 2 * 60e3) } })
    const pu = await B.preUse(await C('bsEsims').findOne({ _id: 'ESIM-N' }), c)
    ok(pu === 'pending' && (await tests({ esimId: 'ESIM-N', kind: 'pre_use' })).length === 1, 'registered and settled: its first check is sent')

    // (2) proven line checked against the unproven new SIM: a miss is voided, the proven line stays healthy
    await C('bsTests').insertOne({ esimId: 'ESIM-P', peer: 'ESIM-N', type: 'check', kind: 'volume', code: 'abc123', legs: { out: false, back: false }, result: 'pending', at: new Date(Date.now() - 5 * 60e3) })
    await C('bsTests').updateOne({ esimId: 'ESIM-N', kind: 'pre_use' }, { $set: { at: new Date(Date.now() - 1 * 60e3) } }) // not timed out yet
    await B.checkTimeouts(c)
    const pt = await C('bsTests').findOne({ esimId: 'ESIM-P', kind: 'volume' }), p = await C('bsEsims').findOne({ _id: 'ESIM-P' })
    ok(pt.result === 'void_peer_unproven' && !p.sendMiss && p.health === 'healthy', 'proven line NOT blamed when the new partner SIM missed', JSON.stringify({ r: pt.result, m: p.sendMiss, h: p.health }))
    ok(!alerts.some(a => /ESIM-P/.test(a) && /paused/.test(a)), 'no "paused" alert for the proven test line')

    // (4) phone checks time out after ~4 min (not 10)
    ok((await C('bsTests').findOne({ esimId: 'ESIM-N', kind: 'pre_use' })).result === 'pending', 'a 1-minute-old check is still waiting')
    await C('bsTests').updateOne({ esimId: 'ESIM-N', kind: 'pre_use' }, { $set: { at: new Date(Date.now() - 5 * 60e3) } })
    await B.checkTimeouts(c)
    ok((await C('bsTests').findOne({ esimId: 'ESIM-N', kind: 'pre_use' })).result === 'no_delivery', 'on phones a miss is called after ~4 min, not 10')

    // (3) /bulk admin round: includes the new SIM (as its pre-use check) and restarts a busy check immediately
    await C('bsTests').insertOne({ esimId: 'ESIM-P', peer: 'ESIM-N', type: 'check', kind: 'periodic', code: 'def456', legs: {}, result: 'pending', at: new Date() })
    await C('bsConfig').deleteOne({ _id: 'checkRound' })
    const r = await B.checkRound(c, 'admin')
    ok(r && r.lines === 2, 'admin round includes the new SIM under test', JSON.stringify(r))
    ok(!Object.values(r.skipped).includes('busy') && (await C('bsTests').findOne({ code: 'def456' })).result === 'void_admin_restart', 'a check already waiting is restarted, not skipped as busy', JSON.stringify(r.skipped))
    ok(!!(await C('bsTests').findOne({ esimId: 'ESIM-N', kind: 'pre_use', round: r.id })), 'the new SIM gets a pre-use check in the round (a pass joins it to the pool)')
    // registering SIM in an admin round is labelled, not failed
    await C('bsGwDevices').updateOne({ _id: DEV }, { $set: { 'lines.1.carrier': 'No service' } })
    await C('bsTests').updateMany({ result: 'pending' }, { $set: { result: 'void_test' } }); await C('bsConfig').deleteOne({ _id: 'checkRound' }); alerts.length = 0
    const r2 = await B.checkRound(c, 'admin')
    ok(r2.skipped['ESIM-N'] === 'registering', 'a SIM still registering is skipped as "registering", no miss counted', JSON.stringify(r2.skipped))
  } catch (e) { fail++; console.log('❌ crashed', e) } finally {
    delete process.env.BULK_ESIM_FAKE_CHECKS
    await db.dropDatabase(); await cli.close()
    console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0)
  }
})().catch(e => { console.error(e); process.exit(1) })
