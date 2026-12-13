require('dotenv').config({ path: '/app/backend/.env' })
process.env.WEB_CLOUDIVR_DRY_RUN = 'true'; process.env.BULK_ESIM_WORKER = 'false'; process.env.BULK_ESIM_FAKE_CREDIT = '500'
// Per-order eSIMs: email gate → lines per order (500 texts/eSIM) → rest 2 days → reuse rules → cancel before renewal; 24 h refund.
const crypto = require('crypto'), axios = require('axios'), { MongoClient } = require('mongodb'), B = require('../bulk-esim/core'), BOT = require('../bulk-esim/bot')
const CHAT = 990000777
let pass = 0, fail = 0
const ok = (n, c, x = '') => { c ? pass++ : fail++; console.log(`${c ? '✅' : '❌'} ${n}${x ? ` — ${x}` : ''}`) }
const tg = (text) => axios.post('http://localhost:5000/telegram/webhook', { update_id: Date.now() + Math.floor(Math.random() * 1000), message: { message_id: Date.now() % 1e6, from: { id: CHAT, is_bot: false, first_name: 'Qa' }, chat: { id: CHAT, type: 'private' }, date: Math.floor(Date.now() / 1000), text } }).then(() => new Promise(r => setTimeout(r, 1800)))
;(async () => {
  const cl = await MongoClient.connect(process.env.MONGO_URL), db = cl.db(process.env.DB_NAME); const alerts = []; await B.init({ db, log: () => {}, notifyAdmin: (t) => alerts.push(String(t)) })
  const X = B.db(), E = X.collection('bsEsims')
  await B.setConfig({ perOrderSims: true, textsPerSim: 500, monitorEsims: 0, testerEsims: 0, allocAheadHours: 100, minCredit: 0 }, 'test')
  const cid = B.cidOf(BOT.brand(), CHAT)
  const clean = async () => { for (const c of ['bsBookings', 'bsCampaigns', 'bsMessages', 'bsPayments', 'bsDaily']) await X.collection(c).deleteMany({ cid }); await X.collection('bsNotify').deleteMany({ chatId: String(CHAT) }); await X.collection('bsCustomers').deleteOne({ _id: cid }); await X.collection('bsEmailCodes').deleteOne({ _id: cid }); await E.deleteMany({ 'orderEmail': 'qa.perorder@example.org' }); await E.deleteMany({ _id: /^QAPO-/ }) }
  await clean(); await B.customer(BOT.brand(), String(CHAT))
  const book = async (n) => {
    const cr = await B.createCampaign(cid, { name: 'PO', content: 'Hello from QA', consent: true, contacts: Array.from({ length: n }, (_, i) => `+1212555${String(1000 + i).slice(-4)}`) })
    const date = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10), { slots } = await B.availability(date), hour = slots.find(x => x.free >= n)?.hour
    const br = await B.createBooking(cid, { date, hour, volume: n, campaignId: cr.campaign._id }); if (!br.booking) throw new Error(JSON.stringify(br)); return br.booking
  }
  // 1) paid without a verified email → waits, customer asked
  const b1 = await book(1000)
  const r1 = await B.confirmBooking(b1._id, { method: 'crypto', amount: b1.price })
  const s1 = await X.collection('bsBookings').findOne({ _id: b1._id })
  ok('paid booking waits for the email (awaiting_email)', r1.needEmail && s1.status === 'awaiting_email', `${JSON.stringify(r1)} ${s1.status}`)
  ok('no texts queued and no eSIM bought before the email', !(await X.collection('bsMessages').countDocuments({ bookingId: b1._id })) && !(await E.countDocuments({ orderBooking: b1._id })))
  ok('customer told to send their email', !!(await X.collection('bsNotify').findOne({ chatId: String(CHAT), key: 'n_email_needed' })))
  // 2) bot: email → code → verified → booking launches with ceil(1000/500)=2 dedicated eSIMs under that email
  await db.collection('state').updateOne({ _id: String(CHAT) }, { $set: { action: 'bse-email', userLanguage: 'en' } }, { upsert: true })
  await tg('not-an-email'); ok('bad email keeps asking', (await db.collection('state').findOne({ _id: String(CHAT) })).action === 'bse-email')
  await tg('someone@lespedia.com'); ok('throwaway email refused', !(await X.collection('bsEmailCodes').findOne({ _id: cid })))
  const code = '482913'
  await X.collection('bsEmailCodes').updateOne({ _id: cid }, { $set: { email: 'qa.perorder@example.org', hash: crypto.createHash('sha256').update(`${cid}:${code}`).digest('hex'), sentAt: new Date(Date.now() - 120000), expiresAt: new Date(Date.now() + 600000), tries: 0 } }, { upsert: true })
  await db.collection('state').updateOne({ _id: String(CHAT) }, { $set: { action: 'bse-email-code' } })
  await tg('111111'); ok('wrong code refused', (await X.collection('bsEmailCodes').findOne({ _id: cid }))?.tries === 1)
  await tg(code); await new Promise(r => setTimeout(r, 2500))
  const cu = await X.collection('bsCustomers').findOne({ _id: cid })
  ok('right code verifies the email', cu?.email === 'qa.perorder@example.org' && !!cu.emailVerifiedAt)
  const s2 = await X.collection('bsBookings').findOne({ _id: b1._id }), lines = await E.find({ orderBooking: b1._id }).toArray()
  ok('booking launched after verification', ['scheduled', 'provisioning'].includes(s2.status) && s2.orderSims === 2, `${s2.status} sims=${s2.orderSims}`)
  ok('2 eSIMs bought for 1,000 texts, registered to the customer email', lines.length === 2 && lines.every(e => e.orderEmail === 'qa.perorder@example.org' && e.orderCampaign === b1.campaignId), `${lines.length}`)
  ok('customer sees the normal booking confirmation (no "preparing")', !!(await X.collection('bsNotify').findOne({ chatId: String(CHAT), key: 'n_booking', bookingId: b1._id })) && !(await X.collection('bsNotify').findOne({ chatId: String(CHAT), key: 'n_booking_prep' })))
  const tester = await B.addEsim({ role: 'tester', iccid: `89QAPOT${Date.now()}`, msisdn: `+1555999${String(Date.now()).slice(-4)}` }, 'available')
  await E.updateOne({ _id: tester._id }, { $set: { health: 'healthy', orderEmail: 'qa.perorder@example.org' } })
  const fresh = await E.findOne({ orderBooking: b1._id }); await E.updateOne({ _id: fresh._id }, { $set: { msisdn: '+15550001234', status: 'testing' } })
  await B.preUse({ ...fresh, msisdn: '+15550001234' }, await B.cfg())
  const chk = await X.collection('bsTests').findOne({ esimId: fresh._id, kind: 'pre_use' }, { sort: { at: -1 } })
  ok('new order eSIM is checked against the customer test line', (await E.findOne({ _id: chk?.peer }))?.role === 'tester', `${chk?.peer}`)
  await X.collection('bsTests').deleteMany({ esimId: fresh._id }); await X.collection('bsMessages').deleteMany({ cid: 'system:health', esimId: fresh._id }); await E.deleteOne({ _id: tester._id })
  ok('texts queued for the campaign', (await X.collection('bsMessages').countDocuments({ bookingId: b1._id, status: 'queued' })) === 1000)
  const rd = await B.ready(); ok('per-order mode: sending shows as active even with no spare sending line', rd.send === true && !rd.paused, JSON.stringify(rd))
  const nO = (v) => Math.max(1, Math.ceil(v / Math.ceil(500 * 1.2)))
  ok('20% allowance: 520 → 1 eSIM, 600 → 1, 601 → 2, 800 → 2, 1,150 → 2, 1,300 → 3', [520, 600, 601, 800, 1150, 1300].map(nO).join() === '1,1,2,2,2,3' && (await B.cfg()).simOverflowPct === 20)
  // 3) retry is idempotent: allocate again buys nothing
  await B.orderSweep(); ok('sweep does not double-buy', (await E.countDocuments({ orderBooking: b1._id })) === 2)
  // 4) order done → lines rest 2 days with their record
  await E.updateMany({ orderBooking: b1._id }, { $set: { iccid: null } })
  for (const [i, e] of lines.entries()) await E.updateOne({ _id: e._id }, { $set: { status: 'available', health: 'ok', iccid: `89QAPO${i}${Date.now()}`, msisdn: `+1555000${i}${String(Date.now()).slice(-3)}` } })
  await B.restOrder(b1.campaignId)
  const rested = await E.find({ prevCampaign: b1.campaignId }).toArray()
  ok('finished order → its lines rest ~2 days, no longer tied to the order', rested.length === 2 && rested.every(e => e.status === 'resting' && !e.orderCampaign && Math.abs(new Date(e.restUntil) - Date.now() - 2 * 86400000) < 60000))
  // 5) a new order inside the rest window buys new lines; after the rest it reuses the rested ones
  await X.collection('bsBookings').updateOne({ _id: b1._id }, { $set: { status: 'completed' } })
  const b2 = await book(500); await B.confirmBooking(b2._id, { method: 'wallet', amount: b2.price })
  const l2 = await E.find({ orderBooking: b2._id }).toArray()
  ok('rested lines are not reused before 2 days (new line bought)', l2.length === 1 && !rested.some(e => e._id === l2[0]._id))
  await B.cancelBooking(b2._id, { by: 'admin' })
  await E.updateMany({ prevCampaign: b1.campaignId }, { $set: { restUntil: new Date(Date.now() - 1000) } })
  await E.updateOne({ _id: rested[1]._id }, { $set: { 'lastOrder.sent': 100, 'lastOrder.stops': 10 } }) // 10% STOP → not reusable
  const b3 = await book(500); await B.confirmBooking(b3._id, { method: 'wallet', amount: b3.price })
  const l3 = await E.find({ orderBooking: b3._id }).toArray()
  ok('after the rest a clean line is reused for the next order (fresh test, status testing)', l3.length === 1 && l3[0]._id === rested[0]._id && l3[0].status === 'testing' && l3[0].reuses === 1, l3.map(e => `${e._id}:${e.status}`).join(','))
  ok('a line with too many STOP replies is not reused', !l3.some(e => e._id === rested[1]._id))
  // 6) sweep: poor record cancelled; renewal close → cancelled at period end
  await B.orderSweep()
  ok('poor-record rested line is cancelled (released)', (await E.findOne({ _id: rested[1]._id })).status === 'released')
  await B.cancelBooking(b3._id, { by: 'admin' })
  await E.updateOne({ _id: rested[0]._id }, { $set: { status: 'resting', planCheckedAt: new Date(), expirationDate: new Date(Date.now() + 2 * 86400000), restUntil: new Date(Date.now() - 1000), lastOrder: { sent: 10, failed: 0, stops: 0 } } })
  await B.orderSweep()
  ok('unused rested line with < 3 days of plan left is cancelled before renewal', (await E.findOne({ _id: rested[0]._id })).status === 'released')
  // 7) Spenza balance too low: order waits, admin + customer told once; top-up → eSIMs bought, order goes on
  await X.collection('bsCustomers').updateOne({ _id: cid }, { $set: { emailVerifiedAt: new Date() } })
  process.env.BULK_ESIM_FAKE_PROVISION_FAIL = 'credit'; alerts.length = 0
  const b5 = await book(1000); await B.confirmBooking(b5._id, { method: 'wallet', amount: b5.price })
  const s5 = await X.collection('bsBookings').findOne({ _id: b5._id })
  ok('low Spenza balance → order waits (provisioning, waitingFunds)', s5.status === 'provisioning' && s5.waitingFunds?.missing === 2, `${s5.status} ${JSON.stringify(s5.waitingFunds)}`)
  ok('admin told to top up Spenza for this order', alerts.some(a => /Order waiting for a Spenza top-up/.test(a) && a.includes(b5._id)))
  ok('customer told it takes a little longer (refund rule)', !!(await X.collection('bsNotify').findOne({ chatId: String(CHAT), key: 'n_order_wait', bookingId: b5._id })))
  await B.orderSweep(); await B.orderSweep()
  ok('retries do not repeat the alert or the customer notice', alerts.filter(a => /Order waiting for a Spenza top-up/.test(a)).length === 1 && (await X.collection('bsNotify').countDocuments({ key: 'n_order_wait', bookingId: b5._id })) === 1)
  delete process.env.BULK_ESIM_FAKE_PROVISION_FAIL; process.env.BULK_ESIM_FAKE_CREDIT = '900'
  await B.creditWatch(); await new Promise(r => setTimeout(r, 500))
  const s5b = await X.collection('bsBookings').findOne({ _id: b5._id }), live5 = await E.countDocuments({ orderBooking: b5._id, status: { $nin: ['failed', 'released', 'retired', 'replaced', 'expired'] } })
  ok('top-up → missing eSIMs bought automatically, wait cleared', live5 === 2 && !s5b.waitingFunds, `live=${live5} ${JSON.stringify(s5b.waitingFunds)}`)
  ok('admin told the order is going again', alerts.some(a => a.includes(b5._id) && /topped up — all 2 eSIM/.test(a)))
  await B.cancelBooking(b5._id, { by: 'admin' }); process.env.BULK_ESIM_FAKE_CREDIT = '500'
  // 8) a booking days ahead: eSIMs are bought only allocAheadHours before the start
  await B.setConfig({ allocAheadHours: 6 }, 'test')
  const b6 = await book(500); await B.confirmBooking(b6._id, { method: 'wallet', amount: b6.price })
  ok('booking 2 days ahead buys nothing yet', !(await E.countDocuments({ orderBooking: b6._id })) && (await X.collection('bsBookings').findOne({ _id: b6._id })).orderSims === 1)
  await X.collection('bsBookings').updateOne({ _id: b6._id }, { $set: { startAt: new Date(Date.now() + 3600e3) } }); await B.orderSweep()
  ok('…and buys its eSIM once the start is near', (await E.countDocuments({ orderBooking: b6._id })) === 1)
  await B.cancelBooking(b6._id, { by: 'admin' }); await B.setConfig({ allocAheadHours: 100 }, 'test')
  // 10) two test lines take turns: duty line sends tests/singles/checks; the other is renumbered daily and takes over
  await E.updateMany({ role: 'tester' }, { $set: { role: 'tester_off' } }); await X.collection('bsConfig').deleteMany({ _id: { $in: ['testerDuty', `tester-renumber:${new Date().toISOString().slice(0, 10)}`] } })
  await X.collection('bsConfig').deleteMany({ _id: /^once:tester-renumber/ })
  const mk = async (k) => { const t = await B.addEsim({ role: 'tester', iccid: `89QAPO${k}${Date.now()}`, msisdn: `+1555888${k}${String(Date.now()).slice(-3)}` }, 'available'); await E.updateOne({ _id: t._id }, { $set: { health: 'healthy', orderEmail: 'qa.perorder@example.org' } }); return t._id }
  const tA = await mk(1), tB = await mk(2)
  ok('per-order mode keeps two test lines', (await B.cfg()).testerEsims === 2)
  const d1 = await B.dutyTester(); ok('one test line is on duty', [tA, tB].includes(d1?._id), d1?._id)
  const standby = d1._id === tA ? tB : tA
  const rn = await B.dailyTesterRenumber()
  const duty = await X.collection('bsConfig').findOne({ _id: 'testerDuty' })
  ok('daily renumber changes the standby line, not the duty line', (await E.findOne({ _id: standby })).status === 'replaced' && (await E.findOne({ _id: d1._id })).status === 'available' && duty?.next === rn?.newEsimId, `${JSON.stringify(rn)} ${JSON.stringify(duty)}`)
  ok('duty stays until the new number passes its check', (await B.dutyTester())._id === d1._id)
  await E.updateOne({ _id: rn.newEsimId }, { $set: { status: 'available', health: 'healthy', msisdn: '+15558889999' } })
  ok('…then the renumbered line takes over (old duty line becomes standby)', (await B.dutyTester())._id === rn.newEsimId)
  await E.updateOne({ _id: rn.newEsimId }, { $set: { health: 'suspended' } })
  ok('a sick duty line hands over to the other test line at once', (await B.dutyTester())._id === d1._id)
  for (const id of [tA, tB, rn.newEsimId]) await E.deleteOne({ _id: id })
  await E.updateMany({ role: 'tester_off' }, { $set: { role: 'tester' } }); await X.collection('bsConfig').deleteOne({ _id: 'testerDuty' })
  // 9) never confirmed: reminder at 1 h, refund at 24 h
  await X.collection('bsCustomers').updateOne({ _id: cid }, { $unset: { emailVerifiedAt: 1 } })
  const b4 = await book(500); await B.confirmBooking(b4._id, { method: 'wallet', amount: b4.price })
  await X.collection('bsBookings').updateOne({ _id: b4._id }, { $set: { awaitingEmailAt: new Date(Date.now() - 2 * 3600e3) } }); await B.orderSweep()
  ok('reminder after 1 hour', !!(await X.collection('bsNotify').findOne({ chatId: String(CHAT), key: 'n_email_reminder', bookingId: b4._id })))
  await X.collection('bsBookings').updateOne({ _id: b4._id }, { $set: { awaitingEmailAt: new Date(Date.now() - 25 * 3600e3) } }); await B.orderSweep()
  const s4 = await X.collection('bsBookings').findOne({ _id: b4._id }), rf = await X.collection('bsNotify').findOne({ chatId: String(CHAT), type: 'refund', bookingId: b4._id })
  ok('not confirmed in 24 h → refunded to wallet', s4.status === 'refunded' && rf?.amount === b4.price, `${s4.status} ${rf?.amount}`)
  // 10) start within 8 h with email unconfirmed → urgent nudge (prevents a late-email delay)
  await X.collection('bsCustomers').updateOne({ _id: cid }, { $unset: { emailVerifiedAt: 1 } })
  const bu = await book(500); await B.confirmBooking(bu._id, { method: 'wallet', amount: bu.price })
  await X.collection('bsBookings').updateOne({ _id: bu._id }, { $set: { startAt: new Date(Date.now() + 3 * 3600e3) } }); await B.orderSweep()
  ok('urgent reminder when start is within 8 h', !!(await X.collection('bsNotify').findOne({ chatId: String(CHAT), key: 'n_email_urgent', bookingId: bu._id })))
  await clean(); await db.collection('state').deleteOne({ _id: String(CHAT) })
  await B.db().collection('bsConfig').updateOne({ _id: 'settings' }, { $unset: { 'values.perOrderSims': 1 } }) // back to the default (on with BULK_ESIM_USE_MAIN)
  console.log(`\n${pass} passed, ${fail} failed`); await cl.close(); process.exit(fail ? 1 : 0)
})().catch(e => { console.error(e); process.exit(1) })
