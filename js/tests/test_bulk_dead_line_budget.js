// Prod 2026-12-23 asks: (1) a phone eSIM that dies after phoneLineCloseAt (140) campaign texts has its 250 marked complete, the
// admin is told to put a new eSIM in and where the waiting texts continue (other phone) or that they are on hold;
// (2) /bulkdc re-tests suspected / suspended lines still in a phone and a pass brings them back into the pool.
// Run: cd /app/js && node tests/test_bulk_dead_line_budget.js
process.env.BULK_ESIM_WORKER = 'false'
require('dotenv').config({ path: require('path').join(__dirname, '../../backend/.env') })
process.env.BIRD_API_KEY = process.env.BIRD_API_KEY || 'bk_us1_test'
const { MongoClient } = require('mongodb')
const B = require('../bulk-esim/core')
let pass = 0, fail = 0
const ok = (c, m, x = '') => { c ? pass++ : fail++; console.log(`${c ? '✅' : '❌'} ${m}${c ? '' : ` — ${x}`}`) }
;(async () => {
  const cli = await MongoClient.connect(process.env.MONGO_URL), db = cli.db('test_bse_dead_budget'); await db.dropDatabase()
  const alerts = []; await B.init({ db, log: () => {}, notifyAdmin: (x) => alerts.push(String(x)) })
  process.env.BULK_ESIM_WORKER = ''; process.env.BULK_ESIM_FAKE_CHECKS = 'manual'
  await B.setConfig({ quietStart: 0, quietEnd: 24, newSimGraceSec: 0, birdCheckNumber: '+18882116196' }, 'test')
  await db.collection('bsConfig').updateOne({ _id: 'route' }, { $set: { value: 'phones' } }, { upsert: true })
  await db.collection('bsWebhooks').insertOne({ _id: 'seed', at: new Date() })
  const C = (n) => db.collection(n), GW = B.gateway
  const flush = async () => { await new Promise(r => setTimeout(r, 300)); const n = await C('bsNotify').find({}).toArray(); alerts.push(...n.map(x => x.text)); await C('bsNotify').deleteMany({}) }
  for (const d of ['GW-P1', 'GW-P2']) await C('bsGwDevices').insertOne({ _id: d, approved: true, lastSeen: new Date(), lines: [] })
  await C('bsGwDevices').updateOne({ _id: 'GW-P1' }, { $set: { lines: [{ subId: 1, slot: 0, number: '+15550000001' }, { subId: 3, slot: 1, number: '+15550000003' }] } })
  await C('bsGwDevices').updateOne({ _id: 'GW-P2' }, { $set: { lines: [{ subId: 2, slot: 0, number: '+15550000002' }] } })
  const L = (id, dev, s, n, sent, st = 'available', h = 'healthy', extra = {}) => ({ _id: id, role: 'service', status: st, health: h, msisdn: n, account: GW.ID, iccid: `gw-${dev}-${s}`, campaignSent: sent, stats: {}, createdAt: new Date(Date.now() - 864e5), activationDate: new Date(Date.now() - 864e5), ...extra })
  await C('bsEsims').insertMany([L('ESIM-1', 'GW-P1', 1, '+15550000001', 150), L('ESIM-2', 'GW-P2', 2, '+15550000002', 10)])
  await C('bsMessages').insertMany([1, 2, 3].map(i => ({ _id: `m${i}`, direction: 'out', status: 'queued', campaignId: 'cp1', to: `+1777000000${i}`, body: 'hi', segments: 1, createdAt: new Date() })))
  try {
    // 1) died at 150/250 with another phone live → 250 marked complete, texts continue on ESIM-2
    alerts.length = 0
    const r = await B.replaceEsim('ESIM-1', 'sending failure', 'system'); await flush()
    const e1 = await C('bsEsims').findOne({ _id: 'ESIM-1' })
    ok(r.ok && r.closed && e1.campaignSent === 250 && e1.spentAt && e1.budgetClosed?.sent === 150, '150/250 then died → budget marked complete (250), real count kept', JSON.stringify({ r, cs: e1.campaignSent, bc: e1.budgetClosed }))
    const a1 = alerts.find(a => /🏁/.test(a)) || ''
    ok(/died after 150\/250/.test(a1) && /marked complete/.test(a1), 'admin told: died after 150/250, marked complete', alerts.join(' | '))
    ok(/3 waiting campaign text\(s\) continue on ESIM-2/.test(a1), 'admin told the texts continue on the other phone line', a1)
    ok(/Put a new eSIM in a phone/.test(a1), 'admin asked for a new eSIM', a1)
    ok(!alerts.some(a => /ordering a replacement failed|\/bulkprovision/.test(a)), 'no confusing "ordering failed / bulkprovision" alert for a phone line', alerts.join(' | '))
    // 2) died under 140 with no other line → not closed, on hold
    await C('bsEsims').insertOne(L('ESIM-3', 'GW-P1', 3, '+15550000003', 100))
    await C('bsEsims').updateOne({ _id: 'ESIM-2' }, { $set: { status: 'retired' } })
    alerts.length = 0
    const r3 = await B.replaceEsim('ESIM-3', 'sending failure', 'system'); await flush()
    const e3 = await C('bsEsims').findOne({ _id: 'ESIM-3' }), a3 = alerts.find(a => /ESIM-3/.test(a) && /is out/.test(a)) || ''
    ok(!r3.closed && e3.campaignSent === 100 && !e3.budgetClosed, 'died at 100/250 → budget NOT closed', JSON.stringify({ r3, cs: e3.campaignSent }))
    ok(/⏸ No other line can send/.test(a3) && /on hold/.test(a3) && /comes back after a delivery check/.test(a3), 'no other line → admin told campaigns are on hold', alerts.join(' | '))
    // 3) /bulkdc: a suspended line (SIM still in the phone) and a customer-suspected line are re-tested and rejoin on pass
    await C('bsEsims').deleteMany({}); await C('bsTests').deleteMany({})
    await C('bsEsims').insertMany([L('ESIM-S', 'GW-P1', 1, '+15550000001', 20, 'suspended', 'sending_failure', { sendMiss: 2 }), L('ESIM-Q', 'GW-P2', 2, '+15550000002', 30, 'available', 'suspect', { suspectReason: 'customer_complaints', suspectAt: new Date() }), L('ESIM-X', 'GW-P1', 9, '+15550000009', 0, 'suspended', 'sending_failure')])
    process.env.BULK_ESIM_FAKE_CHECKS = '' // checks pass instantly
    alerts.length = 0
    const dc = await B.twoStepTest(null); await flush()
    const ids = (dc.tested || []).map(x => x.id)
    ok(ids.includes('ESIM-S') && ids.includes('ESIM-Q'), '/bulkdc re-tests the suspended and the suspect line', JSON.stringify(dc))
    ok(!ids.includes('ESIM-X') && (dc.simOut || []).some(x => x.id === 'ESIM-X'), 'a suspended line whose SIM is not in a phone is not tested', JSON.stringify(dc.simOut))
    const [s, q] = await Promise.all([C('bsEsims').findOne({ _id: 'ESIM-S' }), C('bsEsims').findOne({ _id: 'ESIM-Q' })])
    ok(s.status === 'available' && s.health === 'healthy' && !s.sendMiss, 'suspended line passed → back in the pool', JSON.stringify({ st: s.status, h: s.health }))
    ok(q.status === 'available' && q.health === 'healthy' && !q.suspectReason, 'customer-suspected line passed /bulkdc → back to sending', JSON.stringify({ st: q.status, h: q.health, r: q.suspectReason }))
    ok(alerts.some(a => /ESIM-S .*passed its \/bulkdc 2-step test and is back in the pool/.test(a)), 'admin told the line is back in the pool', alerts.join(' | '))
  } catch (e) { fail++; console.log('❌ threw', e) }
  await db.dropDatabase(); await cli.close()
  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0)
})()
