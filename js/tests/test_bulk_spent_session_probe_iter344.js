// Iter344 probe: a campaign text to a contact with an open session on a used-up line, while phone B is fresh.
// Run: cd /app/js && node tests/test_bulk_spent_session_probe_iter344.js
process.env.BULK_ESIM_WORKER = 'false'
require('dotenv').config({ path: require('path').join(__dirname, '../../backend/.env') })
const { MongoClient } = require('mongodb')
const B = require('../bulk-esim/core'), BOT = require('../bulk-esim/bot')
let pass = 0, fail = 0
const ok = (c, m, x = '') => { c ? pass++ : fail++; console.log(`${c ? '✅' : '❌'} ${m}${c ? '' : ` — ${x}`}`) }
;(async () => {
  const cli = await MongoClient.connect(process.env.MONGO_URL), db = cli.db(process.env.DB_NAME), alerts = []
  await B.init({ db, log: () => {}, notifyAdmin: (x) => alerts.push(String(x)) })
  const C = (n) => db.collection(n), R = String(1000 + Math.floor(Math.random() * 8999))
  const A = `ESIM-SPA-${R}`, Bx = `ESIM-SPB-${R}`, cp = `cp_ps${R}`, cid = `Nomadly:ps${R}`, to = '+12125550311'
  const prevRoute = (await C('bsConfig').findOne({ _id: 'route' }))?.value || 'spenza', prevHold = await C('bsConfig').findOne({ _id: 'spentHold' })
  const keep = await C('bsEsims').find({ account: B.gateway.ID, status: { $in: ['available', 'in_use', 'active', 'allocated'] } }).project({ _id: 1, status: 1 }).toArray()
  try {
    ok(BOT.ADMIN_COMMANDS.some(c => (c.command || c[0]) === 'bulkremind'), '/bulkhelp ADMIN_COMMANDS lists bulkremind')
    if (keep.length) await C('bsEsims').updateMany({ _id: { $in: keep.map(k => k._id) } }, { $set: { status: 'ps_parked' } })
    await B.setRoute('phones'); const c = await B.cfg()
    const base = { role: 'service', status: 'available', health: 'healthy', account: B.gateway.ID, replacedBy: null, stats: { submitted: 0 }, createdAt: new Date(), activationDate: new Date() }
    await C('bsEsims').insertMany([{ _id: A, ...base, iccid: `gw-psA${R}-1`, msisdn: `+1629245${R}`, campaignSent: 500, spentAt: new Date() }, { _id: Bx, ...base, iccid: `gw-psB${R}-1`, msisdn: `+1615242${R}`, campaignSent: 3 }])
    await C('bsSessions').insertOne({ _id: `s_ps${R}`, cid, to, esimId: A, status: 'active', lastActivityAt: new Date() })
    await C('bsMessages').insertOne({ _id: `m_ps${R}`, cid, to, direction: 'out', status: 'queued', campaignId: cp, prepaid: true, expireAt: new Date(Date.now() - 60e3), createdAt: new Date(Date.now() - 3600e3) })
    const p = await B.pickEsim({ cid, to, campaignId: cp }, c)
    console.log('pick for session-on-spent contact:', p?._id || null)
    await C('bsConfig').updateOne({ _id: 'spentHold' }, { $set: { at: new Date(Date.now() - 5 * 60e3) } }, { upsert: true })
    await B.holdSpent(c); await B.expireStale(c)
    const m = await C('bsMessages').findOne({ _id: `m_ps${R}` })
    ok(p?._id === Bx || m.status === 'queued', 'contact with session on used-up line A is either sent from phone B or kept waiting (not expired)', `pick=${p?._id || null} status=${m.status}`)
  } catch (err) { fail++; console.log('❌ crashed', err.stack) } finally {
    await C('bsEsims').deleteMany({ _id: { $in: [A, Bx] } }); await C('bsSessions').deleteMany({ _id: `s_ps${R}` }); await C('bsMessages').deleteMany({ cid })
    for (const k of keep) await C('bsEsims').updateOne({ _id: k._id }, { $set: { status: k.status } })
    await B.setRoute(prevRoute).catch(() => {})
    if (prevHold) await C('bsConfig').replaceOne({ _id: 'spentHold' }, prevHold, { upsert: true }); else await C('bsConfig').deleteOne({ _id: 'spentHold' })
    console.log(`\n${pass} passed, ${fail} failed`); await cli.close(); process.exit(fail ? 1 : 0)
  }
})()
