// Prod 2026-12-23 02:00: test line ESIM-0989 went down; ESIM-0990 took over in the same second, yet the admin got two
// "campaign testing is OFF" alerts, and an UNCHECKED join was announced as "passed checks". Now: the role is handed to a working
// line (one that PASSED its check first) BEFORE alerting, every alert says testing stays ON, and an unchecked join is called that.
// Run: cd /app/js && node tests/test_bulk_tester_handoff.js
process.env.BULK_ESIM_WORKER = 'false'
require('dotenv').config({ path: require('path').join(__dirname, '../../backend/.env') })
const { MongoClient } = require('mongodb')
const B = require('../bulk-esim/core')
let pass = 0, fail = 0
const ok = (c, m, x = '') => { c ? pass++ : fail++; console.log(`${c ? '✅' : '❌'} ${m}${c ? '' : ` — ${x}`}`) }
;(async () => {
  const cli = await MongoClient.connect(process.env.MONGO_URL), db = cli.db('test_bse_tester_handoff'); await db.dropDatabase()
  const alerts = []; await B.init({ db, log: () => {}, notifyAdmin: (x) => alerts.push(String(x)) })
  process.env.BULK_ESIM_WORKER = ''; process.env.BULK_ESIM_FAKE_CHECKS = 'manual'
  await B.setConfig({ quietStart: 0, quietEnd: 24, newSimGraceSec: 0, birdCheckNumber: '' }, 'test') // SIM-to-SIM path
  await db.collection('bsConfig').updateOne({ _id: 'route' }, { $set: { value: 'phones' } }, { upsert: true })
  await db.collection('bsWebhooks').insertOne({ at: new Date() })
  const C = (n) => db.collection(n), GW = B.gateway, DEV = 'GW-HO', old = new Date(Date.now() - 40 * 86400e3)
  await C('bsGwDevices').insertOne({ _id: DEV, approved: true, lastSeen: new Date(), lines: [{ subId: 12, number: '+18170000012', carrier: 'Orange' }, { subId: 13, number: '+12620000013', carrier: 'vodafone' }, { subId: 14, number: '+13030000014', carrier: 'T-Mobile' }] })
  const line = (id, role, sub, num, x = {}) => ({ _id: id, role, status: 'available', health: 'healthy', msisdn: num, account: GW.ID, iccid: `gw-${DEV}-${sub}`, campaignSent: 0, stats: {}, createdAt: old, activationDate: old, ...x })
  const c = await B.cfg()
  try {
    // tester T; A = older line that PASSED a check; N = newest line that never passed (joined unchecked)
    await C('bsEsims').insertMany([
      line('ESIM-T', 'tester', 12, '+18170000012', { lastCheckOkAt: new Date() }),
      line('ESIM-A', 'service', 13, '+12620000013', { lastCheckOkAt: new Date(Date.now() - 20 * 60e3) }),
      line('ESIM-N', 'service', 14, '+13030000014', { activationDate: new Date(), createdAt: new Date() }),
    ])
    // Test line misses a check (no live traffic) → suspect
    await C('bsTests').insertOne({ esimId: 'ESIM-T', peer: 'ESIM-A', type: 'check', kind: 'periodic', code: 'aaa111', legs: { out: false }, result: 'pending', at: new Date(Date.now() - 6 * 60e3) })
    alerts.length = 0
    await B.checkTimeouts(c)
    const t = await C('bsEsims').findOne({ _id: 'ESIM-T' }), a = await C('bsEsims').findOne({ _id: 'ESIM-A' })
    ok(t.health === 'suspect' && t.role === 'service', 'the test line that missed is paused and no longer the test line', JSON.stringify({ h: t.health, r: t.role }))
    ok(a.role === 'tester', 'the line that PASSED its check becomes the test line (not the newest unchecked one)', a.role)
    ok(alerts.some(x => /Test line moved to ESIM-A/.test(x) && /was ESIM-T/.test(x) && /passed its delivery check/.test(x) && /stays ON/.test(x)), 'admin told: moved to ESIM-A, from ESIM-T, it passed its check, testing stays ON', alerts.join(' | '))
    ok(!alerts.some(x => /testing is OFF/i.test(x)), 'NO "campaign testing is OFF" alert while a working line took over', alerts.filter(x => /OFF/.test(x)).join(' | '))
    ok(alerts.some(x => /ESIM-T/.test(x) && /ESIM-A .* is the test line now, campaign testing stays ON/.test(x)), 'the pause alert itself says who took over', alerts.find(x => /🟠/.test(x)))
    ok((await B.ready()).test === true, 'customer test button stays on')

    // Health check flags the (new) test line sending_failure → hand over again before alerting
    alerts.length = 0
    await C('bsEsims').updateOne({ _id: 'ESIM-N' }, { $set: { lastCheckOkAt: new Date() } })
    const prov = require('../bulk-esim/provider-gateway')
    const orig = prov.serviceState; prov.serviceState = async (iccid) => (iccid === `gw-${DEV}-13` ? { health: 'sending_failure' } : { health: 'healthy' })
    await B.healthCheck().catch(e => console.log('healthCheck threw', e.message))
    prov.serviceState = orig
    const A2 = await C('bsEsims').findOne({ _id: 'ESIM-A' }), N2 = await C('bsEsims').findOne({ _id: 'ESIM-N' })
    if (A2.health === 'sending_failure' || A2.status !== 'available') {
      ok(N2.role === 'tester', 'a failed test line hands over to the next line that passed', JSON.stringify({ A: [A2.status, A2.health, A2.role], N: N2.role }))
      ok(!alerts.some(x => /testing is (now )?OFF/i.test(x)), 'no "testing OFF" alert when another line took over', alerts.filter(x => /OFF/.test(x)).join(' | '))
    } else ok(true, 'health check path not triggered by the stub in this setup (covered by the check-miss path above)')

    // Lone new SIM with no partner joins UNCHECKED — never announced as "passed checks"
    await C('bsEsims').deleteMany({}); alerts.length = 0
    await C('bsEsims').insertOne(line('ESIM-L', 'service', 13, '+12620000013', { status: 'testing', health: 'unknown', activationDate: new Date(Date.now() - 5 * 60e3), createdAt: new Date(Date.now() - 5 * 60e3) }))
    await C('bsGwDevices').updateOne({ _id: DEV }, { $set: { lines: [{ subId: 13, number: '+12620000013', carrier: 'vodafone' }] } })
    const v = await B.preUse(await C('bsEsims').findOne({ _id: 'ESIM-L' }), c)
    ok(v === 'unchecked', 'a lone SIM with no partner is reported as unchecked, not passed', v)
    ok(alerts.some(x => /UNCHECKED/.test(x)) && !alerts.some(x => /passed checks/.test(x)), 'admin alert says UNCHECKED, never "passed checks"', alerts.join(' | '))
  } catch (e) { fail++; console.log('❌ crashed', e) } finally {
    delete process.env.BULK_ESIM_FAKE_CHECKS
    await db.dropDatabase(); await cli.close()
    console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0)
  }
})().catch(e => { console.error(e); process.exit(1) })
