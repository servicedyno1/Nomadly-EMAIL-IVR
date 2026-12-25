// Prod 2026-12-25: a conclusively-failed phone eSIM (SIM sat in the phone, never delivered) was revived on EVERY sync —
// test → fail → retire → "♻️ is back" → test → fail → … forever (seen as ESIM-1002 +19176652078 looping every ~5 min).
// Fix: a failed gateway line gets at most REVIVE_MAX automatic second chances; after that it stays failed until an admin
// /bulkdc retests it. A genuine SIM removal→return (status 'retired') still gets a fresh start (reviveTries reset).
// Run: cd /app/js && node tests/test_bulk_dead_line_revive_cap.js
process.env.BULK_ESIM_WORKER = 'false'
require('dotenv').config({ path: require('path').join(__dirname, '../../backend/.env') })
process.env.BIRD_API_KEY = process.env.BIRD_API_KEY || 'bk_us1_test'
const { MongoClient } = require('mongodb')
const B = require('../bulk-esim/core')
let pass = 0, fail = 0
const ok = (c, m, x = '') => { c ? pass++ : fail++; console.log(`${c ? '✅' : '❌'} ${m}${c ? '' : ` — ${x}`}`) }
;(async () => {
  const cli = await MongoClient.connect(process.env.MONGO_URL), db = cli.db('test_bse_revive_cap'); await db.dropDatabase()
  const alerts = []; await B.init({ db, log: () => {}, notifyAdmin: (x) => alerts.push(String(x)) })
  process.env.BULK_ESIM_WORKER = ''; process.env.BULK_ESIM_FAKE_CHECKS = 'manual'
  await B.setConfig({ quietStart: 0, quietEnd: 24, newSimGraceSec: 0, birdCheckNumber: '+18882116196' }, 'test')
  await db.collection('bsConfig').updateOne({ _id: 'route' }, { $set: { value: 'phones' } }, { upsert: true })
  await db.collection('bsWebhooks').insertOne({ _id: 'seed', at: new Date() })
  const C = (n) => db.collection(n), GW = B.gateway
  await C('bsGwDevices').insertOne({ _id: 'GW-P1', approved: true, lastSeen: new Date(), lines: [{ subId: 1, slot: 0, number: '+15550000001' }] })
  const failedLine = () => ({ _id: 'ESIM-D', role: 'service', status: 'failed', health: 'unknown', msisdn: '+15550000001', account: GW.ID, iccid: 'gw-GW-P1-1', campaignSent: 0, stats: {}, note: 'pre-use check failed twice', createdAt: new Date(Date.now() - 864e5), activationDate: new Date(Date.now() - 864e5) })
  try {
    await C('bsEsims').insertOne(failedLine())
    // 1) First sync: a failed line still in the phone gets ONE automatic second chance.
    alerts.length = 0
    await B.syncInventory(GW.ID)
    let e = await C('bsEsims').findOne({ _id: 'ESIM-D' })
    ok(e.status === 'testing' && e.reviveTries === 1, 'first sync revives the failed line once (reviveTries=1)', JSON.stringify({ st: e.status, rt: e.reviveTries }))
    ok(alerts.some(a => /♻️ ESIM-D .*is back/.test(a)), 'admin told it is back for a re-check', alerts.join(' | '))

    // 2) It fails again → back to 'failed'. The next sync must NOT revive it (cap reached) — no loop.
    await C('bsEsims').updateOne({ _id: 'ESIM-D' }, { $set: { status: 'failed', health: 'unknown', note: 'pre-use check failed twice' } })
    alerts.length = 0
    await B.syncInventory(GW.ID)
    e = await C('bsEsims').findOne({ _id: 'ESIM-D' })
    ok(e.status === 'failed', 'second sync does NOT revive the conclusively-dead line', JSON.stringify({ st: e.status, rt: e.reviveTries }))
    ok(!alerts.some(a => /♻️ ESIM-D/.test(a)), 'no repeated "is back" spam once the line is conclusively dead', alerts.join(' | '))

    // 3) Many more syncs stay quiet — the loop is gone.
    alerts.length = 0
    for (let i = 0; i < 5; i++) { await C('bsEsims').updateOne({ _id: 'ESIM-D' }, { $set: { status: 'failed' } }); await B.syncInventory(GW.ID) }
    e = await C('bsEsims').findOne({ _id: 'ESIM-D' })
    ok(e.status === 'failed' && !alerts.some(a => /♻️ ESIM-D/.test(a)), 'repeated syncs never re-revive a capped dead line', JSON.stringify({ st: e.status, alerts: alerts.length }))

    // 4) A genuine SIM removal→return (status 'retired') still gets a fresh start (reviveTries reset to 0).
    await C('bsEsims').updateOne({ _id: 'ESIM-D' }, { $set: { status: 'retired', note: 'SIM removed from the phone' } })
    alerts.length = 0
    await B.syncInventory(GW.ID)
    e = await C('bsEsims').findOne({ _id: 'ESIM-D' })
    ok(e.status === 'testing' && e.reviveTries === 0, 'a genuinely re-inserted (retired→back) SIM resets the revive counter', JSON.stringify({ st: e.status, rt: e.reviveTries }))
  } catch (e) { fail++; console.log('❌ threw', e) }
  await db.dropDatabase(); await cli.close()
  console.log(`\n${pass} passed, ${fail} failed`)
  process.exit(fail ? 1 : 0)
})()
