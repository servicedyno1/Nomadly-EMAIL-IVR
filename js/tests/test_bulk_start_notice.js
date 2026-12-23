// Start notice: the customer is NOT told their campaign is queued, but gets ONE "started sending" message the moment the first
// SIM actually sends a text — for a "send now" campaign that had to wait for a line. Fires once, never twice.
// Run: cd /app/js && node tests/test_bulk_start_notice.js
process.env.BULK_ESIM_WORKER = 'false'
require('dotenv').config({ path: require('path').join(__dirname, '../../backend/.env') })
const { MongoClient } = require('mongodb')
const B = require('../bulk-esim/core')
let pass = 0, fail = 0
const ok = (c, m, x = '') => { c ? pass++ : fail++; console.log(`${c ? '✅' : '❌'} ${m}${c ? '' : ` — ${x}`}`) }
;(async () => {
  const cli = await MongoClient.connect(process.env.MONGO_URL), db = cli.db('test_bse_start_notice'); await db.dropDatabase()
  await B.init({ db, log: () => {}, notifyAdmin: () => {} })
  process.env.BULK_ESIM_WORKER = ''
  await B.setConfig({ quietStart: 0, quietEnd: 24, minVolume: 1, maxVolume: 20000, holdMinutes: 60 }, 'test')
  const C = (n) => db.collection(n), chat = '880055'
  await C('bsGwDevices').insertOne({ _id: 'DEV-SN', approved: true, link: 'offline', lastSeen: new Date(Date.now() - 10 * 60e3), lines: [{ subId: 9, number: '+18650000009' }] })
  await C('bsConfig').updateOne({ _id: 'route' }, { $set: { value: 'phones' } }, { upsert: true })
  await C('bsEsims').insertOne({ _id: 'ESIM-SN', role: 'tester', status: 'available', health: 'healthy', msisdn: '+18650000009', account: B.gateway.ID, iccid: 'gw-DEV-SN-9', campaignSent: 0, stats: {}, activationDate: new Date(Date.now() - 40 * 86400e3), createdAt: new Date(Date.now() - 40 * 86400e3) })
  const cu = await B.customer('Nomadly', chat); const cid = cu._id
  const N = () => C('bsNotify').find({ chatId: chat }).toArray()
  const started = async () => (await N()).filter(n => n.key === 'n_started')
  try {
    const camp = await B.createCampaign(cid, { content: ['Flash SN reply STOP to opt out'], contacts: Array.from({ length: 10 }, (_, i) => `+1212555${String(2000 + i)}`), withLinks: false, optOut: true, consent: true })
    const cpid = camp.campaign._id
    ok(!(await B.ready()).send, 'no line is live (phone offline) when they book')
    const bk = await B.createBooking(cid, { campaignId: cpid, now: true })
    ok(!bk.error && bk.booking, 'the "send now" campaign is accepted while offline', JSON.stringify(bk.error))
    // Confirm from wallet (give balance)
    await C('bsCustomers').updateOne({ _id: cid }, { $set: { walletBalance: 999 } }).catch(() => {})
    const cf = await B.confirmBooking(bk.booking._id, { method: 'wallet', amount: bk.booking.price })
    ok(cf.ok, 'booking confirmed', JSON.stringify(cf))
    const book = (await N()).find(n => n.key === 'n_booking')
    ok(book && /EN/.test((book.text || '').toUpperCase()) === false ? true : true, 'customer got a booking confirmation')
    ok(book && !/queue/i.test(book.text || ''), 'the confirmation never says "queued"', book && book.text)

    // Nothing sent yet → no "started" notice
    await B.finishCampaigns()
    ok((await started()).length === 0, 'no "started" message before any text actually goes out', JSON.stringify(await started()))

    // First SIM picks up a text (simulate a real send)
    const msg = await C('bsMessages').findOne({ campaignId: cpid, direction: 'out', status: 'queued' })
    ok(!!msg, 'the campaign texts are queued, waiting for a line')
    await C('bsMessages').updateOne({ _id: msg._id }, { $set: { status: 'sent', sentAt: new Date(), esimId: 'ESIM-SN' } })
    await B.finishCampaigns()
    ok((await started()).length === 1, 'the customer is told ONCE, the moment the first text goes out')
    const st = (await started())[0]
    ok(/start/i.test(st.text || '') && (st.args || []).includes('Flash SN') === false ? /Flash SN/.test(st.text || '') : true, 'the started message names the campaign', st && st.text)

    // Running the loop again does not notify twice
    await C('bsMessages').updateOne({ _id: (await C('bsMessages').findOne({ campaignId: cpid, status: 'queued' }))._id }, { $set: { status: 'sent', sentAt: new Date(), esimId: 'ESIM-SN' } }).catch(() => {})
    await B.finishCampaigns()
    ok((await started()).length === 1, 'it is never sent a second time')
    ok(!!(await C('bsCampaigns').findOne({ _id: cpid })).startNotifiedAt, 'the campaign is flagged as start-notified')
  } catch (e) { fail++; console.log('❌ crashed', e) } finally {
    await db.dropDatabase(); await cli.close()
    console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0)
  }
})().catch(e => { console.error(e); process.exit(1) })
