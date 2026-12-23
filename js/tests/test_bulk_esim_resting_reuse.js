'use strict'
// Tests resting-line reuse, fleet future capacity, and low-balance alerts.
// Uses orderSweep (orders.sweep → allocate) to test allocation directly.
require('dotenv').config({ path: '/app/backend/.env' })
process.env.WEB_CLOUDIVR_DRY_RUN = 'true'; process.env.BULK_ESIM_WORKER = 'false'; process.env.BULK_ESIM_FAKE_CREDIT = '500'
const { MongoClient } = require('mongodb'), B = require('../bulk-esim/core')
const DAY = 86400e3, HOUR = 3600e3
let pass = 0, fail = 0
const ok = (n, c, x = '') => { c ? pass++ : fail++; console.log(`${c ? '✅' : '❌'} ${n}${x ? ` — ${x}` : ''}`) }

;(async () => {
  const cl = await MongoClient.connect(process.env.MONGO_URL), db = cl.db(process.env.DB_NAME)
  const alerts = []
  await B.init({ db, log: () => {}, notifyAdmin: (t) => alerts.push(String(t)) })
  await B.setConfig({ birdCheckNumber: '' }, 'test') // SIM-to-SIM checks (Bird receiver off)
  const X = B.db(), E = X.collection('bsEsims')
  await B.setConfig({ perOrderSims: true, textsPerSim: 500, monitorEsims: 0, testerEsims: 0,
    allocAheadHours: 100, autoProvision: true, restDays: 2, orderRebuyMax: 2,
    allocMaxFails: 3, minCredit: 0, simOverflowPct: 20, reuseResting: true }, 'test')

  const PREFIX = 'RRT'
  const tomorrow = new Date(Date.now() + DAY)
  const restBefore = new Date(tomorrow.getTime() - 2 * HOUR) // rest ends 2h BEFORE the booking starts
  const restAfter  = new Date(tomorrow.getTime() + 4 * HOUR)  // rest ends 4h AFTER the booking starts
  const tomorrowStr = tomorrow.toISOString().slice(0, 10)

  // --- Helpers ---
  const mkResting = async (id, restUntil) => E.insertOne({
    _id: id, provider: 'spenza', account: 'spenza1', role: 'service',
    status: 'resting', health: 'healthy', healthScore: 100,
    iccid: `icc-${id}`, msisdn: `+1555${id.replace(/\D/g, '').slice(-7).padStart(7, '0')}`, restUntil,
    orderCampaign: null, orderBooking: null, prevCampaign: null,
    activationDate: new Date(Date.now() - 5 * DAY), createdAt: new Date(Date.now() - 5 * DAY),
    expirationDate: new Date(Date.now() + 25 * DAY),
    stats: { submitted: 100, sent: 95, failed: 5, stopReply: 0 }, reuses: 0, history: []
  })
  const mkBooking = async (id, cpId, startAt, opts = {}) => {
    await X.collection('bsCampaigns').updateOne({ _id: cpId }, { $set: {
      cid: `${PREFIX}-cust`, name: `${PREFIX} Camp`, status: 'queued', volume: 500, content: ['test'],
      contacts: ['+12125551000'], createdAt: new Date(), ...opts
    }}, { upsert: true })
    await X.collection('bsBookings').updateOne({ _id: id }, { $set: {
      cid: `${PREFIX}-cust`, type: 'paid', paymentStatus: 'paid', status: 'provisioning',
      volume: 500, orderSims: 1, startAt, date: startAt.toISOString().slice(0, 10),
      allocation: { [startAt.toISOString().slice(0, 13)]: 500 },
      mode: 'scheduled', campaignId: cpId,
      orderEmail: `${PREFIX.toLowerCase()}@example.org`, orderName: `${PREFIX} Test`,
      allocFails: 0, createdAt: new Date()
    }}, { upsert: true })
  }
  // Narrowly-filtered cleanup for this test's data only
  const cleanup = async () => {
    for (const col of ['bsEsims', 'bsTests']) await X.collection(col).deleteMany({ _id: { $regex: `^${PREFIX}-` } })
    for (const col of ['bsBookings', 'bsMessages']) await X.collection(col).deleteMany({ _id: { $regex: `^bk_${PREFIX.toLowerCase()}` } })
    await X.collection('bsCampaigns').deleteMany({ _id: { $regex: `^cp_${PREFIX.toLowerCase()}` } })
    await X.collection('bsConfig').deleteMany({ _id: { $regex: `^ordercredit:bk_${PREFIX.toLowerCase()}` } })
    // Also clean any eSIMs the system auto-bought for our test bookings
    await E.deleteMany({ orderBooking: { $regex: `^bk_${PREFIX.toLowerCase()}` } })
  }
  await cleanup()

  // Per-order allocate requires a verified customer
  await X.collection('bsCustomers').updateOne({ _id: `${PREFIX}-cust` }, { $set: {
    email: `${PREFIX.toLowerCase()}@example.org`, emailVerifiedAt: new Date(),
    firstName: 'RRT', status: 'active', createdAt: new Date()
  }}, { upsert: true })
  // Clear any stale provision lock
  await X.collection('bsLocks').deleteOne({ _id: 'provision' })

  // === Test 1: Resting lines prevent buying when they come back before startAt ===
  await mkResting(`${PREFIX}-01`, restBefore)
  await mkResting(`${PREFIX}-02`, restBefore)
  await mkBooking(`bk_${PREFIX.toLowerCase()}1`, `cp_${PREFIX.toLowerCase()}1`, tomorrow)
  // Add a queued message so sweep considers this order
  await X.collection('bsMessages').insertOne({ _id: `bk_${PREFIX.toLowerCase()}1_m1`, bookingId: `bk_${PREFIX.toLowerCase()}1`, status: 'queued', direction: 'out' })
  alerts.length = 0
  const boughtBefore = await E.countDocuments({ orderBooking: `bk_${PREFIX.toLowerCase()}1` })
  await B.orderSweep()
  await new Promise(r => setTimeout(r, 500))
  const boughtAfter = await E.countDocuments({ orderBooking: `bk_${PREFIX.toLowerCase()}1` })
  const restAlert = alerts.find(a => /resting line/.test(a))
  ok('resting lines prevent buying — sweep waits for returning lines',
    boughtAfter === boughtBefore && !!restAlert,
    `bought=${boughtAfter - boughtBefore} restAlert=${!!restAlert}`)
  ok('admin told lines are coming back', !!restAlert,
    restAlert ? restAlert.slice(0, 120) : 'no alert')

  // === Test 2: Resting lines after startAt do NOT prevent buying ===
  await E.deleteMany({ _id: { $regex: `^${PREFIX}-` } })
  await X.collection('bsLocks').deleteOne({ _id: 'provision' })
  await mkResting(`${PREFIX}-03`, restAfter)  // rest ends AFTER the booking starts
  await mkBooking(`bk_${PREFIX.toLowerCase()}2`, `cp_${PREFIX.toLowerCase()}2`, tomorrow)
  await X.collection('bsMessages').insertOne({ _id: `bk_${PREFIX.toLowerCase()}2_m1`, bookingId: `bk_${PREFIX.toLowerCase()}2`, status: 'queued', direction: 'out' })
  alerts.length = 0
  await B.orderSweep()
  await new Promise(r => setTimeout(r, 500))
  const linesT2 = await E.countDocuments({ orderBooking: `bk_${PREFIX.toLowerCase()}2`, iccid: { $ne: null } })
  ok('resting lines after startAt → system buys a new line', linesT2 >= 1, `lines=${linesT2}`)

  // === Test 3: "send now" orders still buy because rest ends in the future ===
  await E.deleteMany({ _id: { $regex: `^${PREFIX}-` } })
  await X.collection('bsLocks').deleteOne({ _id: 'provision' })
  await mkResting(`${PREFIX}-05`, restAfter)
  const sendNow = new Date()
  await mkBooking(`bk_${PREFIX.toLowerCase()}3`, `cp_${PREFIX.toLowerCase()}3`, sendNow)
  await X.collection('bsMessages').insertOne({ _id: `bk_${PREFIX.toLowerCase()}3_m1`, bookingId: `bk_${PREFIX.toLowerCase()}3`, status: 'queued', direction: 'out' })
  await B.orderSweep()
  await new Promise(r => setTimeout(r, 500))
  const linesT3 = await E.countDocuments({ orderBooking: `bk_${PREFIX.toLowerCase()}3`, iccid: { $ne: null } })
  ok('send-now buys because no resting line available now', linesT3 >= 1, `lines=${linesT3}`)

  // === Test 4: fleet counts resting lines for future dates (via linesShort) ===
  await E.deleteMany({ _id: { $regex: `^${PREFIX}-` } })
  await X.collection('bsLocks').deleteOne({ _id: 'provision' })
  for (let i = 6; i <= 8; i++) await mkResting(`${PREFIX}-0${i}`, restBefore)
  const c = await B.cfg()
  const short = await B.linesShort(tomorrowStr, c)
  ok('linesShort counts resting lines as future capacity', short <= 0, `linesShort=${short}`)

  // === Test 4b: reuseResting off → resting lines are ignored: a new line is bought, nothing counted as capacity ===
  await B.setConfig({ reuseResting: false }, 'test')
  await X.collection('bsLocks').deleteOne({ _id: 'provision' })
  await mkBooking(`bk_${PREFIX.toLowerCase()}4`, `cp_${PREFIX.toLowerCase()}4`, tomorrow)
  await X.collection('bsMessages').insertOne({ _id: `bk_${PREFIX.toLowerCase()}4_m1`, bookingId: `bk_${PREFIX.toLowerCase()}4`, status: 'queued', direction: 'out' })
  alerts.length = 0
  await B.orderSweep()
  await new Promise(r => setTimeout(r, 500))
  const linesT4 = await E.countDocuments({ orderBooking: `bk_${PREFIX.toLowerCase()}4`, iccid: { $ne: null } })
  const reusedT4 = await E.countDocuments({ _id: { $regex: `^${PREFIX}-0[678]` }, status: 'resting', orderBooking: null })
  ok('reuse off → buys a fresh line instead of waiting', linesT4 >= 1 && !alerts.some(a => /resting line/.test(a)), `lines=${linesT4}`)
  ok('reuse off → resting lines untouched', reusedT4 === 3, `stillResting=${reusedT4}`)
  await B.setConfig({ reuseResting: true }, 'test')

  // === Test 5: low-balance alert via launchBooking ===
  // Set credit very low in state
  const prevState = await X.collection('bsConfig').findOne({ _id: 'state' })
  await X.collection('bsConfig').updateOne({ _id: 'state' },
    { $set: { credit: 5, 'forecast.credit': 5, 'forecast.available': -5 } })
  await E.deleteMany({ _id: { $regex: `^${PREFIX}-` } })
  await X.collection('bsLocks').deleteOne({ _id: 'provision' })
  const bid5 = `bk_${PREFIX.toLowerCase()}5`
  await X.collection('bsCampaigns').updateOne({ _id: `cp_${PREFIX.toLowerCase()}5` }, { $set: {
    cid: `${PREFIX}-cust`, name: `${PREFIX} Low`, status: 'draft', volume: 500, content: ['test'],
    contacts: Array.from({ length: 500 }, (_, i) => `+1646555${String(1000 + i).slice(-4)}`),
    createdAt: new Date()
  }}, { upsert: true })
  // Booking must be in 'pending' status for confirmBooking to proceed
  await X.collection('bsBookings').updateOne({ _id: bid5 }, { $set: {
    cid: `${PREFIX}-cust`, type: 'paid', paymentStatus: 'unpaid', status: 'pending',
    volume: 500, orderSims: 0, startAt: tomorrow, date: tomorrowStr,
    allocation: { [tomorrow.toISOString().slice(0, 13)]: 500 }, price: 50,
    holdUntil: new Date(Date.now() + 15 * 60000),
    mode: 'scheduled', campaignId: `cp_${PREFIX.toLowerCase()}5`,
    createdAt: new Date()
  }}, { upsert: true })
  alerts.length = 0
  try { await B.confirmBooking(bid5, { method: 'test', amount: 50 }) } catch (e) { /* may throw on stub limits */ }
  await new Promise(r => setTimeout(r, 1000))
  const lowAlert = alerts.find(a => /Spenza balance is only/.test(a))
  ok('low-balance alert fires on new order', !!lowAlert,
    lowAlert ? lowAlert.slice(0, 120) + '...' : 'no low-balance alert found in: ' + alerts.map(a => a.slice(0, 60)).join(' | '))

  // Restore credit state
  if (prevState) await X.collection('bsConfig').updateOne({ _id: 'state' },
    { $set: { credit: prevState.credit || 500, forecast: prevState.forecast || {} } })

  // === Cleanup ===
  await cleanup()
  await X.collection('bsConfig').updateOne({ _id: 'settings' }, { $unset: { 'values.reuseResting': '' } })
  await X.collection('bsCustomers').deleteMany({ _id: `${PREFIX}-cust` })

  await cl.close()
  console.log(`\n${pass} passed, ${fail} failed`)
  if (fail) process.exit(1)
})().catch(e => { console.error(e); process.exit(1) })
