// Admin /bulkforce: a phone eSIM that missed its delivery check keeps sending the rest of its campaign budget (missed checks no
// longer pause it), stops on its own at the budget (forceBudget cleared, used-up), and the override can be cancelled.
// Run: cd /app/js && node tests/test_bulk_force_budget.js
process.env.WEB_CLOUDIVR_DRY_RUN = 'true'; process.env.BULK_ESIM_WORKER = 'false'
require('dotenv').config({ path: require('path').join(__dirname, '../../backend/.env') })
const { MongoClient } = require('mongodb')
const B = require('../bulk-esim/core')
let pass = 0, fail = 0
const ok = (c, m, x = '') => { c ? pass++ : fail++; console.log(`${c ? '✅' : '❌'} ${m}${c ? '' : ` — ${x}`}`) }
;(async () => {
  const cli = await MongoClient.connect(process.env.MONGO_URL), db = cli.db(process.env.DB_NAME), alerts = []
  await B.init({ db, log: () => {}, notifyAdmin: (x) => alerts.push(String(x)) })
  const C = (n) => db.collection(n), R = String(1000 + Math.floor(Math.random() * 8999))
  const A = `ESIM-FB-${R}`, P2 = `ESIM-FBP-${R}`, devA = `fb${R}-ESIM-FB`, devP = `fb${R}-ESIM-FBP`, cid = `Nomadly:TEST_fb${R}`, cp = `cp_fb${R}`
  const prevRoute = (await C('bsConfig').findOne({ _id: 'route' }))?.value || 'spenza'
  const keep = await C('bsEsims').find({ status: { $in: ['available', 'in_use', 'active', 'allocated'] } }).project({ _id: 1, status: 1 }).toArray()
  try {
    if (keep.length) await C('bsEsims').updateMany({ _id: { $in: keep.map(k => k._id) } }, { $set: { status: 'fb_parked' } })
    await B.setRoute('phones'); await B.setConfig({ phoneLineBudget: 250, phoneLineWarnAt: 200 }, 'test'); const c = await B.cfg()
    // Two phone lines so a re-check has a peer; A is the line under test, P2 its peer.
    const line = (id, iccid, n, extra = {}) => C('bsEsims').insertOne({ _id: id, role: 'service', status: 'available', health: 'healthy', msisdn: `+1629${id.length}${R}${Math.floor(Math.random() * 90 + 10)}`, account: B.gateway.ID, iccid, replacedBy: null, campaignSent: n, stats: { submitted: 0 }, createdAt: new Date(), activationDate: new Date(), ...extra })
    await line(A, `gw-${devA}-1`, 100)
    await line(P2, `gw-${devP}-2`, 5)
    await C('bsGwDevices').insertMany([devA, devP].map(_id => ({ _id, name: `TEST_${_id}`, approved: true, paused: false, removed: false, lastSeen: new Date() })))
    await C('bsWebhooks').insertOne({ _id: `wh_fb${R}`, eventType: 'incoming-sms', at: new Date(), status: 'received' })

    // 1. A missed check normally suspects the line (paused from sending).
    await C('bsTests').insertOne({ _id: `t1_${R}`, esimId: A, peer: P2, type: 'check', kind: 'periodic', code: `aa${R}`.slice(0, 6), legs: { out: false, back: false }, result: 'pending', at: new Date(Date.now() - 11 * 60e3) })
    await B.checkTimeouts(c)
    ok((await C('bsEsims').findOne({ _id: A })).health === 'suspect', 'missed check → line suspect (paused) by default', (await C('bsEsims').findOne({ _id: A })).health)

    // 2. /bulkforce turns the override on: health back to healthy, correct remaining budget.
    const f = await B.forceToBudget(A, true)
    ok(f.ok && f.left === 150, 'forceToBudget: on → left = budget − campaignSent (250 − 100)', JSON.stringify(f))
    const ea = await C('bsEsims').findOne({ _id: A })
    ok(ea.forceBudget === true && ea.health === 'healthy' && !ea.suspectAt, 'forceToBudget: flag set, health healthy, suspect cleared', JSON.stringify({ forceBudget: ea.forceBudget, health: ea.health }))

    // 3. A forced line is a campaign sender again (freshSenders).
    ok((await B.freshSenders(c)).some(e => e._id === A), 'forced line counts as a fresh campaign sender', JSON.stringify((await B.freshSenders(c)).map(e => e._id)))

    // 4. Another missed check does NOT pause a forced line (miss rolled back, stays healthy).
    await C('bsEsims').updateOne({ _id: A }, { $set: { sendMiss: 0 } })
    await C('bsTests').insertOne({ _id: `t2_${R}`, esimId: A, peer: P2, type: 'check', kind: 'periodic', code: `bb${R}`.slice(0, 6), legs: { out: false, back: false }, result: 'pending', at: new Date(Date.now() - 11 * 60e3) })
    await B.checkTimeouts(c)
    const eb = await C('bsEsims').findOne({ _id: A })
    ok(eb.health === 'healthy' && (eb.sendMiss || 0) === 0, 'forced line: missed check does NOT pause it (miss rolled back)', JSON.stringify({ health: eb.health, sendMiss: eb.sendMiss }))

    // 5. Reaching the budget clears the override and marks it used-up.
    await C('bsEsims').updateOne({ _id: A }, { $set: { campaignSent: 249 } })
    const cur = await C('bsEsims').findOne({ _id: A }); await B.spendLine(cur, c) // → 250
    const ec = await C('bsEsims').findOne({ _id: A })
    ok((ec.campaignSent || 0) >= 250 && !ec.forceBudget && ec.spentAt, 'at budget: forceBudget cleared, used-up stamped', JSON.stringify({ campaignSent: ec.campaignSent, forceBudget: ec.forceBudget, spentAt: !!ec.spentAt }))
    ok(!(await B.freshSenders(c)).some(e => e._id === A), 'used-up forced line no longer a fresh sender', JSON.stringify((await B.freshSenders(c)).map(e => e._id)))

    // 6. Forcing a line already at budget is refused.
    const g = await B.forceToBudget(A, true); ok(!!g.error, 'forceToBudget: refused once the budget is already spent', JSON.stringify(g))

    // 7. Cancelling the override.
    await C('bsEsims').updateOne({ _id: P2 }, { $set: { forceBudget: true } })
    const h = await B.forceToBudget(P2, false)
    ok(h.ok && h.off && !(await C('bsEsims').findOne({ _id: P2 })).forceBudget, 'forceToBudget: off → flag removed', JSON.stringify(h))
  } catch (err) { fail++; console.log('❌ crashed', err.stack) } finally {
    await B.setConfig({ phoneLineBudget: 250, phoneLineWarnAt: 200 }, 'test').catch(() => {})
    await C('bsEsims').deleteMany({ _id: { $in: [A, P2] } }); await C('bsGwDevices').deleteMany({ _id: { $in: [devA, devP] } })
    await C('bsTests').deleteMany({ esimId: { $in: [A, P2] } }); await C('bsWebhooks').deleteOne({ _id: `wh_fb${R}` })
    await C('bsMessages').deleteMany({ cid }); await C('bsMessages').deleteMany({ esimId: { $in: [A, P2] } })
    for (const k of keep) await C('bsEsims').updateOne({ _id: k._id }, { $set: { status: k.status } })
    await B.setRoute(prevRoute).catch(() => {})
    console.log(`\n${pass} passed, ${fail} failed`); await cli.close(); process.exit(fail ? 1 : 0)
  }
})()
