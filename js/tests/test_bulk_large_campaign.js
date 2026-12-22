// Large campaign (1000+) on the phone gateway: at start the admin is warned it exceeds the eSIMs' budget capacity and how many
// swaps it needs; the queue holds when all SIMs are used up and resumes after a swap. Run: cd /app/js && node tests/test_bulk_large_campaign.js
process.env.BULK_ESIM_WORKER = 'false'
require('dotenv').config({ path: require('path').join(__dirname, '../../backend/.env') })
const { MongoClient } = require('mongodb')
const B = require('../bulk-esim/core')
let pass = 0, fail = 0
const ok = (c, m, x = '') => { c ? pass++ : fail++; console.log(`${c ? '✅' : '❌'} ${m}${c ? '' : ` — ${x}`}`) }
;(async () => {
  const cli = await MongoClient.connect(process.env.MONGO_URL), db = cli.db(process.env.DB_NAME), alerts = []
  await B.init({ db, log: () => {}, notifyAdmin: (x) => alerts.push(String(x)) })
  const C = (n) => db.collection(n), R = String(1000 + Math.floor(Math.random() * 8999))
  const CP = `cp_big${R}`, BK = `bk_big${R}`, CID = `Nomadly:big${R}`, S1 = `ESIM-BIG1-${R}`, S2 = `ESIM-BIG2-${R}`, dev = `big${R}-ESIM-BIG1`
  const prevRoute = (await C('bsConfig').findOne({ _id: 'route' }))?.value || 'spenza'
  const keep = await C('bsEsims').find({ account: B.gateway.ID, status: { $in: ['available', 'in_use', 'active', 'allocated'] } }).project({ _id: 1 }).toArray()
  const freshIds = async () => (await B.freshSenders(await B.cfg())).map(e => e._id).filter(id => [S1, S2].includes(id))
  try {
    if (keep.length) await C('bsEsims').updateMany({ _id: { $in: keep.map(k => k._id) } }, { $set: { status: 'big_parked' } })
    await B.setRoute('phones'); await B.setConfig({ phoneLineBudget: 250, phoneLineWarnAt: 200, spentRemind: true }, 'test'); const c = await B.cfg()
    const line = (id, iccid, n) => C('bsEsims').insertOne({ _id: id, role: 'service', status: 'available', health: 'healthy', msisdn: `+1650${id.length}${R}${Math.floor(Math.random() * 90 + 10)}`, account: B.gateway.ID, iccid, replacedBy: null, campaignSent: n, stats: { submitted: 0 }, createdAt: new Date(), activationDate: new Date() })
    await line(S1, `gw-${dev}-1`, 0); await line(S2, `gw-${dev}-2`, 0) // capacity = 500
    await C('bsGwDevices').insertOne({ _id: dev, name: `TEST_${dev}`, approved: true, paused: false, removed: false, lastSeen: new Date() })
    await C('bsBookings').insertOne({ _id: BK, campaignId: CP, cid: CID, status: 'processing', paymentStatus: 'paid', price: 200, volume: 1000 })
    await C('bsCampaigns').insertOne({ _id: CP, name: 'Big Blast TEST', cid: CID, status: 'scheduled', bookingId: BK, total: 1000, stats: { queued: 1000 } })
    // a couple already sent (so it flips to running) + some still queued (open>0)
    await C('bsMessages').insertMany([...Array.from({ length: 2 }, (_, i) => ({ _id: `mb_s${R}_${i}`, campaignId: CP, cid: CID, direction: 'out', status: 'sent', test: false, createdAt: new Date() })), ...Array.from({ length: 3 }, (_, i) => ({ _id: `mb_q${R}_${i}`, campaignId: CP, cid: CID, direction: 'out', status: 'queued', test: false, prepaid: true, expireAt: new Date(Date.now() + 36e5), createdAt: new Date() }))])

    // 1. Start → heads-up: 1000 SMS vs 500 capacity → ~2 swaps.
    alerts.length = 0; await B.finishCampaigns()
    const head = alerts.find(a => a.includes(CP) && /Heads-up/.test(a)) || ''
    ok(/1000 SMS/.test(head) && /send 500/.test(head) && /about 2 fresh eSIM swap/.test(head), 'start: heads-up warns 1000 > 500 capacity, ~2 swaps', head || alerts.join(' | '))
    ok((await C('bsCampaigns').findOne({ _id: CP })).status === 'running', 'campaign is running')

    // 2. Both SIMs used up (500 sent) → queue held, spentRemind says on hold.
    await C('bsEsims').updateOne({ _id: S1 }, { $set: { campaignSent: 250 } }); await C('bsEsims').updateOne({ _id: S2 }, { $set: { campaignSent: 250 } })
    ok((await freshIds()).length === 0, 'both SIMs at 250 → no fresh sender')
    await C('bsConfig').deleteOne({ _id: 'spentRemind' }); alerts.length = 0
    await B.spentRemind(c)
    const rem = alerts.find(a => /Replace eSIM/.test(a)) || ''
    ok(rem.includes(S1) && rem.includes(S2) && /campaigns are on hold/.test(rem), 'used-up: both SIMs named, campaigns on hold', rem || alerts.join(' | '))

    // 3. Held queued text does not expire while waiting for the swap.
    await C('bsConfig').updateOne({ _id: 'spentHold' }, { $set: { at: new Date(Date.now() - 5 * 60e3) } }, { upsert: true })
    const before = (await C('bsMessages').findOne({ _id: `mb_q${R}_0` })).expireAt; await B.holdSpent(c)
    ok(+(await C('bsMessages').findOne({ _id: `mb_q${R}_0` })).expireAt > +before, 'waiting texts deadline is pushed (not expired) during the swap wait')

    // 4. Swap one SIM for a fresh eSIM (fresh 250) → it sends again; reminder shows sending resumed.
    await C('bsEsims').updateOne({ _id: S1 }, { $set: { campaignSent: 0, spentAt: null, warnedAt: null } })
    ok((await freshIds()).includes(S1), 'swapped-in fresh SIM is a sender again')
    await C('bsConfig').updateOne({ _id: 'spentRemind' }, { $set: { at: new Date(Date.now() - 11 * 60e3) } }); alerts.length = 0
    await B.spentRemind(c)
    ok(alerts.some(a => /1 fresh line\(s\) sending/.test(a)), 'after swap: reminder shows a fresh line sending (queue resumes)', alerts.join(' | '))
  } catch (e) { fail++; console.log('❌ threw —', e.stack || e) } finally {
    await B.setConfig({ spentRemind: true, phoneLineBudget: 250, phoneLineWarnAt: 200 }, 'test').catch(() => {})
    await C('bsEsims').deleteMany({ _id: { $in: [S1, S2] } }); await C('bsGwDevices').deleteOne({ _id: dev })
    await C('bsCampaigns').deleteOne({ _id: CP }); await C('bsBookings').deleteOne({ _id: BK }); await C('bsMessages').deleteMany({ campaignId: CP })
    await C('bsConfig').deleteOne({ _id: 'spentHold' }); await C('bsConfig').deleteOne({ _id: 'spentRemind' })
    if (keep.length) await C('bsEsims').updateMany({ _id: { $in: keep.map(k => k._id) } }, { $set: { status: 'available' } })
    await B.setRoute(prevRoute).catch(() => {})
    console.log(`\n${pass} passed, ${fail} failed`); await cli.close(); process.exit(fail ? 1 : 0)
  }
})()
