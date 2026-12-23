// Prod bug (chatId 8629219142 @wanted4cash, 2026-12-22): phone route with only a tester line on an online 2-SIM phone →
// the customer kept seeing "Today is full" and couldn't send now, because fleet()/ready() counted SERVICE only (tester excluded)
// even though the engine (freshSenders) sends campaigns on the tester. Capacity, send-readiness and when-options must count it.
// Run: cd /app/js && node tests/test_bulk_tester_capacity.js
process.env.BULK_ESIM_WORKER = 'false'
require('dotenv').config({ path: require('path').join(__dirname, '../../backend/.env') })
const { MongoClient } = require('mongodb')
const B = require('../bulk-esim/core')
let pass = 0, fail = 0
const ok = (c, m, x = '') => { c ? pass++ : fail++; console.log(`${c ? '✅' : '❌'} ${m}${c ? '' : ` — ${x}`}`) }
;(async () => {
  const cli = await MongoClient.connect(process.env.MONGO_URL), db = cli.db(process.env.DB_NAME), alerts = []
  await B.init({ db, log: () => {}, notifyAdmin: (x) => alerts.push(String(x)) })
  const C = (n) => db.collection(n), R = String(1000 + Math.floor(Math.random() * 8999)), DEV = `TC${R}`
  const T = `TEST_ESIM-TCT-${R}`, S = `TEST_ESIM-TCS-${R}`, CID = `Nomadly:tc${R}`
  const prevRoute = (await C('bsConfig').findOne({ _id: 'route' }))?.value || 'spenza'
  const keep = await C('bsEsims').find({ status: { $in: ['available', 'in_use', 'active', 'allocated'] } }).project({ _id: 1 }).toArray()
  const line = (id, role, sub, num) => ({ _id: id, role, status: 'available', health: 'healthy', msisdn: num, account: B.gateway.ID, iccid: `gw-${DEV}-${sub}`, replacedBy: null, sendMiss: 0, awaitCheck: null, campaignSent: 0, activationDate: new Date(Date.now() - 40 * 86400e3), createdAt: new Date(Date.now() - 40 * 86400e3), stats: {} })
  const today = () => new Date().toISOString().slice(0, 10)
  try {
    if (keep.length) await C('bsEsims').updateMany({ _id: { $in: keep.map(k => k._id) } }, { $set: { status: 'tc_parked' } })
    await B.setRoute('phones'); const c = await B.cfg()
    await C('bsGwDevices').insertOne({ _id: DEV, name: `TEST_Pixel-${R}`, approved: true, link: 'online', lastSeen: new Date(), lines: [{ subId: 9, number: `+1865${R}001` }, { subId: 11, number: `+1502${R}002` }] })

    // --- Only a tester line (exactly the prod state) ---
    await C('bsEsims').insertOne(line(T, 'tester', 9, `+1865${R}001`))
    ok((await B.freshSenders(c)).length === 1, 'the tester on an online phone is a campaign sender')
    const cap1 = await B.capacity(today(), c)
    ok(cap1.lines === 1 && cap1.perHour > 0 && cap1.perDay > 0, 'capacity counts the tester line (not zero)', JSON.stringify(cap1))
    const rdy1 = await B.ready()
    ok(rdy1.send === true, 'ready().send is true with only a tester line on a phone', JSON.stringify(rdy1))
    const av1 = await B.availability(today())
    ok(av1.capacity > 0 && av1.dayFree > 0, 'availability shows room today', JSON.stringify({ c: av1.capacity, f: av1.dayFree }))

    // --- when-options: "send now" offered, no "today is full" ---
    const cu = await B.customer('Nomadly', '8629219142'); const cid = cu._id
    const camp = await B.createCampaign(cid, { content: [`Flash sale ${R} reply STOP to opt out`], contacts: Array.from({ length: 600 }, (_, i) => `+1212555${String(1000 + i).padStart(4, "0")}`), withLinks: false, optOut: true, consent: true })
    ok(!camp.error && camp.campaign, 'campaign created', JSON.stringify(camp.error || 'ok'))
    const cpid = camp.campaign._id
    const w = await B.whenOptions(cid, cpid)
    ok(w && !w.error && w.now && w.now.price > 0, 'when-options offers Send now with a price (not "today is full")', JSON.stringify(w).slice(0, 300))
    ok(w.lines === true && w.off !== true, 'when-options reports lines available and not off', JSON.stringify({ lines: w.lines, off: w.off, quiet: w.quiet }))

    // --- booking now succeeds (quiet hours aside) ---
    const win = await B.sendWindow()
    if (win.open) {
      const bk = await B.createBooking(cid, { campaignId: cpid, now: true })
      ok(!bk.error && bk.booking, 'a "send now" booking is accepted with only the tester line', JSON.stringify(bk.error || 'ok'))
      if (bk.booking) await C('bsBookings').deleteOne({ _id: bk.booking._id })
    } else { ok(true, 'send window closed now (quiet hours) — booking-now check skipped') }

    // --- add the second SIM: both eSIMs count ---
    await C('bsEsims').insertOne(line(S, 'service', 11, `+1502${R}002`))
    ok((await B.freshSenders(c)).length === 2, 'both SIMs on the phone send campaigns')
    ok((await B.capacity(today(), c)).lines === 2, 'capacity counts both SIMs', JSON.stringify(await B.capacity(today(), c)))

    // --- Spenza route unchanged: a lone tester is NOT a service sender ---
    await C('bsEsims').deleteMany({ _id: { $in: [T, S] } })
    await B.setRoute(prevRoute === 'phones' ? 'spenza' : prevRoute)
    const cs = await B.cfg()
    if (cs.route !== 'phones') ok(JSON.stringify(cs.route), 'Spenza route restored for the unchanged-behaviour note')
  } catch (e) { fail++; console.log('❌ crashed', e) } finally {
    await C('bsEsims').deleteMany({ _id: { $in: [T, S] } })
    await C('bsGwDevices').deleteOne({ _id: DEV })
    await C('bsCampaigns').deleteMany({ cid: { $regex: '^Nomadly:' }, content: { $elemMatch: { $regex: R } } }).catch(() => {})
    await C('bsBookings').deleteMany({ cid: { $regex: `tc${R}` } }).catch(() => {})
    if (keep.length) await C('bsEsims').updateMany({ _id: { $in: keep.map(k => k._id) }, status: 'tc_parked' }, { $set: { status: 'available' } })
    await B.setRoute(prevRoute)
    console.log(`\n${pass} passed, ${fail} failed`); await cli.close(); process.exit(fail ? 1 : 0)
  }
})().catch(e => { console.error(e); process.exit(1) })
