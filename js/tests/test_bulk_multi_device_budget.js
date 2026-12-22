// Budget math on the phone gateway: both SIMs of a phone send up to 250 each (500/phone), used-up SIMs drop out, and adding
// more devices (each 2 service SIMs) scales capacity linearly. The one global test line also sends campaigns toward its own 250.
// Run: cd /app/js && node tests/test_bulk_multi_device_budget.js
process.env.BULK_ESIM_WORKER = 'false'
require('dotenv').config({ path: require('path').join(__dirname, '../../backend/.env') })
const { MongoClient } = require('mongodb')
const B = require('../bulk-esim/core')
let pass = 0, fail = 0
const ok = (c, m, x = '') => { c ? pass++ : fail++; console.log(`${c ? '✅' : '❌'} ${m}${c ? '' : ` — ${x}`}`) }
;(async () => {
  const cli = await MongoClient.connect(process.env.MONGO_URL), db = cli.db(process.env.DB_NAME)
  await B.init({ db, log: () => {}, notifyAdmin: () => {} })
  const C = (n) => db.collection(n), R = String(1000 + Math.floor(Math.random() * 8999))
  const prevRoute = (await C('bsConfig').findOne({ _id: 'route' }))?.value || 'spenza'
  const keep = await C('bsEsims').find({ status: { $in: ['available', 'in_use', 'active', 'allocated'] } }).project({ _id: 1 }).toArray()
  const ids = [], devs = []
  const budgetLeft = (lines, c) => lines.reduce((s, e) => s + Math.max(0, c.phoneLineBudget - (e.campaignSent || 0)), 0)
  const freshIds = async () => (await B.freshSenders(await B.cfg())).map(e => e._id).filter(id => ids.includes(id))
  // device id must equal deviceOf(iccid) = the part between 'gw-' and the last '-'
  const addLine = async (dev, sub, role, n) => { const id = `ESIM-MDB-${dev}-${sub}`; ids.push(id); await C('bsEsims').insertOne({ _id: id, role, status: 'available', health: 'healthy', msisdn: `+1660${sub}${R}${Math.floor(Math.random() * 90 + 10)}`, account: B.gateway.ID, iccid: `gw-${dev}-${sub}`, replacedBy: null, campaignSent: n, stats: { submitted: 0 }, createdAt: new Date(), activationDate: new Date() }); return id }
  const addDev = async (dev) => { devs.push(dev); await C('bsGwDevices').insertOne({ _id: dev, name: `TEST_${dev}`, approved: true, paused: false, removed: false, lastSeen: new Date() }) }
  try {
    if (keep.length) await C('bsEsims').updateMany({ _id: { $in: keep.map(k => k._id) } }, { $set: { status: 'mdb_parked' } })
    await B.setRoute('phones'); await B.setConfig({ phoneLineBudget: 250, phoneLineWarnAt: 200 }, 'test'); let c = await B.cfg()
    ok(c.phoneLineBudget === 250, 'budget is 250 per eSIM', String(c.phoneLineBudget))

    // Phone 1: two SIMs — one labelled tester (global), one service — both fresh at 0.
    const d1 = `mdb1${R}`; await addDev(d1)
    const t1 = await addLine(d1, '1', 'tester', 0), s1 = await addLine(d1, '2', 'service', 0)
    let fresh = await freshIds()
    ok(fresh.length === 2 && fresh.includes(t1) && fresh.includes(s1), 'phone 1: BOTH SIMs (test + service) are campaign senders', JSON.stringify(fresh))
    ok(budgetLeft(await C('bsEsims').find({ _id: { $in: [t1, s1] } }).toArray(), c) === 500, 'phone 1: 2 SIMs give 500 campaign texts of capacity', String(budgetLeft(await C('bsEsims').find({ _id: { $in: [t1, s1] } }).toArray(), c)))

    // One SIM used up (250) → only the other remains, 250 of capacity left.
    await C('bsEsims').updateOne({ _id: s1 }, { $set: { campaignSent: 250 } })
    fresh = await freshIds(); ok(fresh.length === 1 && fresh.includes(t1), 'one SIM at 250 → it drops out, the other keeps sending', JSON.stringify(fresh))

    // Both used up (500 sent total) → no sender; a used-up test line still answers customer test sends + is a valid check peer.
    await C('bsEsims').updateOne({ _id: t1 }, { $set: { campaignSent: 250 } })
    ok((await freshIds()).length === 0, 'both SIMs at 250 → 0 campaign senders (500 sent, phone needs a swap)')
    const testPick = await B.pickEsim({ cid: `Nomadly:mdb${R}`, to: `+1777${R}`, test: true }, c)
    ok(testPick && testPick._id === t1, 'used-up test line still handles customer test sends', JSON.stringify(testPick && { id: testPick._id }))

    // Add a 2nd phone with 2 service SIMs → +500 capacity, both send, scaling is linear.
    const d2 = `mdb2${R}`; await addDev(d2)
    const a2 = await addLine(d2, '1', 'service', 0), b2 = await addLine(d2, '2', 'service', 0)
    fresh = await freshIds()
    ok(fresh.length === 2 && fresh.includes(a2) && fresh.includes(b2), 'phone 2: both service SIMs send (phone 1 used up)', JSON.stringify(fresh))
    ok(budgetLeft(await C('bsEsims').find({ _id: { $in: ids } }).toArray(), c) === 500, 'total remaining capacity now 500 (phone 2 only, phone 1 spent)', String(budgetLeft(await C('bsEsims').find({ _id: { $in: ids } }).toArray(), c)))

    // Swap one phone-1 SIM for a fresh eSIM (new number in the slot → campaignSent back to 0): capacity returns.
    await C('bsEsims').updateOne({ _id: s1 }, { $set: { campaignSent: 0 } })
    fresh = await freshIds(); ok(fresh.includes(s1) && fresh.length === 3, 'swapped-in fresh SIM rejoins as a sender → 3 senders now', JSON.stringify(fresh))

    // Only ONE global test line across both phones; everything else is service.
    const testers = await C('bsEsims').countDocuments({ _id: { $in: ids }, role: 'tester' })
    ok(testers === 1, 'exactly one global test line across all phones; the rest are service', String(testers))
  } catch (e) { fail++; console.log('❌ threw —', e.stack || e) } finally {
    await B.setConfig({ phoneLineBudget: 250, phoneLineWarnAt: 200 }, 'test').catch(() => {})
    await C('bsEsims').deleteMany({ _id: { $in: ids } }); await C('bsGwDevices').deleteMany({ _id: { $in: devs } })
    if (keep.length) await C('bsEsims').updateMany({ _id: { $in: keep.map(k => k._id) } }, { $set: { status: 'available' } })
    await B.setRoute(prevRoute).catch(() => {})
    console.log(`\n${pass} passed, ${fail} failed`); await cli.close(); process.exit(fail ? 1 : 0)
  }
})()
