// Iter345 probe: only phone offline, NO used-up line → do queued prepaid campaign texts expire (deadline not held)?
// Run: cd /app/js && node tests/test_bulk_offline_expiry_probe_iter345.js
process.env.BULK_ESIM_WORKER = 'false'
require('dotenv').config({ path: require('path').join(__dirname, '../../backend/.env') })
const { MongoClient } = require('mongodb')
const B = require('../bulk-esim/core')
;(async () => {
  const cli = await MongoClient.connect(process.env.MONGO_URL), db = cli.db(process.env.DB_NAME)
  await B.init({ db, log: () => {}, notifyAdmin: () => {} })
  const C = (n) => db.collection(n), R = String(1000 + Math.floor(Math.random() * 8999))
  const L = `ESIM-OXP-${R}`, dv = `TEST_ox${R}`, cid = `Nomadly:TEST_ox${R}`, cp = `cp_ox${R}`, mid = `m_ox${R}`
  const prevRoute = (await C('bsConfig').findOne({ _id: 'route' }))?.value || 'spenza', prevState = await C('bsConfig').findOne({ _id: 'state' })
  const keep = await C('bsEsims').find({ status: { $in: ['available', 'in_use', 'active', 'allocated'] } }).project({ _id: 1, status: 1 }).toArray()
  try {
    if (keep.length) await C('bsEsims').updateMany({ _id: { $in: keep.map(k => k._id) } }, { $set: { status: 'ox_parked' } })
    await B.setRoute('phones'); const c = await B.cfg()
    await C('bsGwDevices').insertOne({ _id: dv, name: dv, approved: true, lastSeen: new Date(Date.now() - 30 * 60e3) })
    await C('bsEsims').insertOne({ _id: L, role: 'service', status: 'available', health: 'healthy', msisdn: `+1629777${R}`, account: B.gateway.ID, iccid: `gw-${dv}-1`, campaignSent: 3, stats: { submitted: 0 }, createdAt: new Date(), activationDate: new Date() })
    await C('bsMessages').insertOne({ _id: mid, cid, to: '+12125550399', body: 'TEST_', segments: 1, direction: 'out', status: 'queued', campaignId: cp, prepaid: true, attempts: 0, nextAt: new Date(), expireAt: new Date(Date.now() + 30e3), history: [], createdAt: new Date() })
    await C('bsConfig').updateOne({ _id: 'state' }, { $unset: { outageSince: 1 } }) // isolate from a leftover outage clock (restored in finally)
    const st = await B.state(); console.log('state.reasons', JSON.stringify(st.reasons), 'ready', JSON.stringify(await B.ready()))
    await C('bsConfig').updateOne({ _id: 'spentHold' }, { $set: { at: new Date(Date.now() - 10 * 60e3) } }, { upsert: true }); await B.holdSpent(c) // phone offline for 10 min: hold clock ran
    await B.expireStale(c)
    const m = await C('bsMessages').findOne({ _id: mid })
    console.log(`PROBE result: status=${m.status} reason=${m.reason || m.error || ''} expireAt=${m.expireAt?.toISOString()}`)
  } catch (err) { console.log('crashed', err.stack) } finally {
    await C('bsEsims').deleteOne({ _id: L }); await C('bsGwDevices').deleteOne({ _id: dv }); await C('bsMessages').deleteMany({ cid })
    await C('bsCampaigns').deleteMany({ _id: cp }).catch(() => {})
    for (const k of keep) await C('bsEsims').updateOne({ _id: k._id }, { $set: { status: k.status } })
    await B.setRoute(prevRoute).catch(() => {})
    if (prevState) await C('bsConfig').replaceOne({ _id: 'state' }, prevState, { upsert: true })
    await cli.close(); process.exit(0)
  }
})()
