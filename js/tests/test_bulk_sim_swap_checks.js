// Prod 2026-12-23 SIM swap: a SIM pulled from the phone must not be tested by /bulkdc; the remaining line must still get a
// SIM-to-SIM partner (a new line on its first check counts); a dead partner must not turn a healthy sender into ❌.
// Run: cd /app/js && node tests/test_bulk_sim_swap_checks.js
process.env.BULK_ESIM_WORKER = 'false'
require('dotenv').config({ path: require('path').join(__dirname, '../../backend/.env') })
process.env.BIRD_API_KEY = process.env.BIRD_API_KEY || 'bk_us1_test'
const { MongoClient } = require('mongodb')
const B = require('../bulk-esim/core'), bird = require('../bird')
let pass = 0, fail = 0
const ok = (c, m, x = '') => { c ? pass++ : fail++; console.log(`${c ? '✅' : '❌'} ${m}${c ? '' : ` — ${x}`}`) }
;(async () => {
  const cli = await MongoClient.connect(process.env.MONGO_URL), db = cli.db('test_bse_sim_swap'); await db.dropDatabase()
  await B.init({ db, log: () => {}, notifyAdmin: () => {} })
  process.env.BULK_ESIM_WORKER = ''; process.env.BULK_ESIM_FAKE_CHECKS = 'manual'
  await B.setConfig({ quietStart: 0, quietEnd: 24, newSimGraceSec: 0, birdCheckNumber: '+18882116196' }, 'test')
  await db.collection('bsConfig').updateOne({ _id: 'route' }, { $set: { value: 'phones' } }, { upsert: true })
  await db.collection('bsWebhooks').insertOne({ _id: 'seed', at: new Date() })
  const C = (n) => db.collection(n), GW = B.gateway, DEV = 'GW-SW'
  bird.inboundSms = async () => []
  // Phone now holds SIM 14 (+…0726) and the NEW SIM 16 (+…4167); SIM 15 (+…8244) was pulled out.
  await C('bsGwDevices').insertOne({ _id: DEV, approved: true, lastSeen: new Date(), lines: [{ subId: 16, slot: 0, number: '+16467094167' }, { subId: 14, slot: 1, number: '+14045380726' }] })
  const L = (id, s, n, r, st = 'available', h = 'healthy') => ({ _id: id, role: r, status: st, health: h, msisdn: n, account: GW.ID, iccid: `gw-${DEV}-${s}`, campaignSent: 0, stats: {}, createdAt: new Date(Date.now() - 864e5), activationDate: new Date(Date.now() - 864e5) })
  await C('bsEsims').insertMany([L('ESIM-93', 14, '+14045380726', 'tester'), L('ESIM-95', 15, '+14045398244', 'service', 'available', 'unknown'), L('ESIM-96', 16, '+16467094167', 'service', 'testing', 'unknown')])
  try {
    const r = await B.twoStepTest(null)
    const ids = (r.tested || []).map(x => x.id)
    ok(!ids.includes('ESIM-95'), 'pulled SIM (+…8244) is NOT tested', JSON.stringify(r))
    ok((r.simOut || []).some(x => x.id === 'ESIM-95'), 'pulled SIM is reported as out of the phone', JSON.stringify(r.simOut))
    const t93 = (r.tested || []).find(x => x.id === 'ESIM-93')
    ok(t93 && t93.step2 === 'ESIM-96', '0726 gets a SIM-to-SIM partner (the new line on its first check)', JSON.stringify(t93))
    ok(!(await C('bsTests').findOne({ peer: 'ESIM-95' })), 'pulled SIM is never used as a partner')
    // Dead partner: sender's Bird passed, SIM-to-SIM to a retired partner failed → sender stays ✅
    await C('bsEsims').updateOne({ _id: 'ESIM-96' }, { $set: { status: 'retired' } })
    await C('bsTests').insertMany([
      { esimId: 'ESIM-93', type: 'check', kind: 'admin', receiver: 'bird', pair: 'pp1', result: 'passed', at: new Date(Date.now() - 30e3), at2: new Date() },
      { esimId: 'ESIM-93', type: 'check', kind: 'admin_peer', peer: 'ESIM-96', pair: 'pp1', result: 'no_delivery', at: new Date() }])
    const bt = await C('bsTests').findOne({ pair: 'pp1', receiver: 'bird' })
    ok(await B.stepsIcon(bt) === '✅', 'dead partner does not turn the healthy sender ❌')
    ok(/inconclusive — partner ESIM-96 is down/.test(await B.stepsText(bt)), 'leg text blames the dead partner')
    // Genuine own-send failure stays ❌
    await C('bsTests').insertMany([
      { esimId: 'ESIM-93', type: 'check', kind: 'admin', receiver: 'bird', pair: 'pp2', result: 'no_delivery', at: new Date() },
      { esimId: 'ESIM-93', type: 'check', kind: 'admin_peer', peer: 'ESIM-96', pair: 'pp2', result: 'no_delivery', at: new Date() }])
    ok(await B.stepsIcon(await C('bsTests').findOne({ pair: 'pp2', receiver: 'bird' })) === '❌', 'own Bird failure is still ❌')
  } catch (e) { fail++; console.log('❌ threw', e) }
  await db.dropDatabase(); await cli.close()
  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0)
})()
