// Goal: campaigns are ALWAYS accepted on the phone route (a "send now" queues and sends when a line is ready, even with the
// phone offline or no line live), and the test line always heals — if the tester dies the newest working SIM becomes tester.
// Run: cd /app/js && node tests/test_bulk_always_accept.js
process.env.BULK_ESIM_WORKER = 'false'
require('dotenv').config({ path: require('path').join(__dirname, '../../backend/.env') })
const { MongoClient } = require('mongodb')
const B = require('../bulk-esim/core')
let pass = 0, fail = 0
const ok = (c, m, x = '') => { c ? pass++ : fail++; console.log(`${c ? '✅' : '❌'} ${m}${c ? '' : ` — ${x}`}`) }
;(async () => {
  const cli = await MongoClient.connect(process.env.MONGO_URL), db = cli.db(process.env.DB_NAME)
  await B.init({ db, log: () => {}, notifyAdmin: () => {} })
  const C = (n) => db.collection(n), R = String(1000 + Math.floor(Math.random() * 8999)), DEV = `AA${R}`
  const T = `TEST_ESIM-AAT-${R}`, S = `TEST_ESIM-AAS-${R}`
  const prevRoute = (await C('bsConfig').findOne({ _id: 'route' }))?.value || 'spenza'
  const keep = await C('bsEsims').find({ status: { $in: ['available', 'in_use', 'active', 'allocated'] } }).project({ _id: 1 }).toArray()
  const line = (id, role, sub, num, extra = {}) => ({ _id: id, role, status: 'available', health: 'healthy', msisdn: num, account: B.gateway.ID, iccid: `gw-${DEV}-${sub}`, replacedBy: null, sendMiss: 0, awaitCheck: null, campaignSent: 0, activationDate: new Date(Date.now() - 40 * 86400e3), createdAt: new Date(Date.now() - 40 * 86400e3), stats: {}, ...extra })
  const online = (ms = 0) => C('bsGwDevices').updateOne({ _id: DEV }, { $set: { lastSeen: new Date(Date.now() - ms) } })
  const newCamp = async (cid) => { const c = await B.createCampaign(cid, { content: [`Flash ${R} reply STOP to opt out`], contacts: Array.from({ length: 600 }, (_, i) => `+1212555${String(1000 + i).padStart(4, '0')}`), withLinks: false, optOut: true, consent: true }); return c.campaign._id }
  try {
    if (keep.length) await C('bsEsims').updateMany({ _id: { $in: keep.map(k => k._id) } }, { $set: { status: 'aa_parked' } })
    await B.setRoute('phones'); const c = await B.cfg()
    await C('bsGwDevices').insertOne({ _id: DEV, name: `TEST_Pixel-${R}`, approved: true, link: 'online', lastSeen: new Date(), lines: [{ subId: 9, number: `+1865${R}001` }, { subId: 11, number: `+1502${R}002` }] })
    await C('bsEsims').insertMany([line(T, 'tester', 9, `+1865${R}001`), line(S, 'service', 11, `+1502${R}002`)])
    const cu = await B.customer('Nomadly', `aa${R}`); const cid = cu._id
    const win = await B.sendWindow()

    // --- phone OFFLINE: no line is live, but the campaign is still accepted and queued ---
    await online(10 * 60e3) // last seen 10 min ago → offline
    ok((await B.ready()).send === false, 'no line is live while the phone is offline')
    const w1 = await B.whenOptions(cid, await newCamp(cid))
    if (win.open) {
      ok(w1.now && w1.now.price > 0 && w1.queueing === true, 'when-options still offers Send now and flags it will queue', JSON.stringify({ now: w1.now, q: w1.queueing }))
      ok(w1.off !== true && w1.lines === true, 'it does not say "no line / today is full"', JSON.stringify({ off: w1.off, lines: w1.lines }))
      const bk = await B.createBooking(cid, { campaignId: await newCamp(cid), now: true })
      ok(!bk.error && bk.booking, 'a "send now" booking is accepted with the phone offline (it queues)', JSON.stringify(bk.error || 'ok'))
      if (bk.booking) await C('bsBookings').deleteOne({ _id: bk.booking._id })
    } else {
      ok(w1.quiet === true && w1.now == null, 'quiet hours now → schedule message (not "today is full")', JSON.stringify({ q: w1.quiet, now: w1.now }))
      ok((await B.createBooking(cid, { campaignId: await newCamp(cid), now: true })).error === 'err_slot', 'send-now is held in quiet hours (compliance), scheduling still open')
    }

    // --- tester heals: the tester dies → the newest working SIM becomes the tester ---
    await online(0) // phone back online
    await C('bsEsims').updateOne({ _id: T }, { $set: { status: 'retired', health: 'sending_failure' } }) // tester dead
    const promoted = await B.reconcilePhoneTester(c)
    ok(promoted && promoted._id === S, 'the surviving working SIM is promoted to tester', JSON.stringify(promoted && promoted._id))
    ok((await C('bsEsims').findOne({ _id: S })).role === 'tester', 'that SIM now holds the tester role')
    ok((await B.ready()).test === true, 'customer test button is back on after the promotion')

    // --- newest working line is preferred as the new tester ---
    await C('bsEsims').updateOne({ _id: S }, { $set: { role: 'service' } })
    const N = `TEST_ESIM-AAN-${R}`
    await C('bsEsims').insertOne(line(N, 'service', 7, `+1702${R}003`, { createdAt: new Date(), activationDate: new Date() }))
    await C('bsGwDevices').updateOne({ _id: DEV }, { $push: { lines: { subId: 7, number: `+1702${R}003` } } })
    const p2 = await B.reconcilePhoneTester(c)
    ok(p2 && p2._id === N, 'with no tester, the NEWEST working line is chosen', JSON.stringify(p2 && p2._id))
    await C('bsEsims').deleteOne({ _id: N })
  } catch (e) { fail++; console.log('❌ crashed', e) } finally {
    await C('bsEsims').deleteMany({ _id: { $regex: `AA[TSN]-${R}$` } })
    await C('bsGwDevices').deleteOne({ _id: DEV })
    await C('bsCampaigns').deleteMany({ content: { $elemMatch: { $regex: `Flash ${R}` } } }).catch(() => {})
    if (keep.length) await C('bsEsims').updateMany({ _id: { $in: keep.map(k => k._id) }, status: 'aa_parked' }, { $set: { status: 'available' } })
    await B.setRoute(prevRoute)
    console.log(`\n${pass} passed, ${fail} failed`); await cli.close(); process.exit(fail ? 1 : 0)
  }
})().catch(e => { console.error(e); process.exit(1) })
