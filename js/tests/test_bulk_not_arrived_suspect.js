// Customer "not arrived" = carrier filtering, which a Bird/self-check CANNOT see. So: 2 complaints in 48h → line suspect + out
// of the pool; if it was the phone's test line, the role moves to a line that passed; and a passing Bird check must NOT bring a
// customer-complaint line back (only a non-customer suspicion is cleared by a pass). Run: cd /app/js && node tests/test_bulk_not_arrived_suspect.js
process.env.BULK_ESIM_WORKER = 'false'
require('dotenv').config({ path: require('path').join(__dirname, '../../backend/.env') })
process.env.BIRD_API_KEY = process.env.BIRD_API_KEY || 'bk_us1_test'
const { MongoClient } = require('mongodb')
const B = require('../bulk-esim/core'), bird = require('../bird')
let pass = 0, fail = 0
const ok = (c, m, x = '') => { c ? pass++ : fail++; console.log(`${c ? '✅' : '❌'} ${m}${c ? '' : ` — ${x}`}`) }
;(async () => {
  const cli = await MongoClient.connect(process.env.MONGO_URL), db = cli.db('test_bse_not_arrived'); await db.dropDatabase()
  const alerts = []; await B.init({ db, log: () => {}, notifyAdmin: (x) => alerts.push(String(x)) })
  const C = (n) => db.collection(n), inbox = [], SP = B.SINGLE_TEXT_PRICE
  bird.inboundSms = async () => inbox.slice()
  await B.setConfig({ birdCheckNumber: '+18882116196', twoStepChecks: false, quietStart: 0, quietEnd: 24 }, 'test')
  process.env.BULK_ESIM_FAKE_CHECKS = 'manual' // checks stay pending until we feed Bird's inbox
  await C('bsConfig').updateOne({ _id: 'route' }, { $set: { value: 'phones' } }, { upsert: true })
  const GW = B.gateway, DEV = 'GW-NA'
  const reg = await GW.http.register({ body: { hwId: `na${Date.now()}`, model: 'Pixel 7' } })
  await GW.setDevice(reg.body.deviceId, { approved: true }); const realDev = reg.body.deviceId
  const L = (sub, num) => ({ subId: sub, slot: sub - 1, number: num, carrier: 'vodafone' })
  await GW.http.heartbeat({ headers: { authorization: `Bearer ${reg.body.token}` }, body: { lines: [L(1, '+12627659843'), L(2, '+12620000002')], appVersion: '1.7', versionCode: 8 } })
  const esim = (id, sub, num, role) => ({ _id: id, role, status: 'available', health: 'healthy', msisdn: num, account: GW.ID, iccid: `gw-${realDev}-${sub}`, campaignSent: 0, stats: { submitted: 10 }, checkedSubmitted: 10, lastCheckOkAt: new Date(Date.now() - 3600e3), createdAt: new Date(Date.now() - 864e5), activationDate: new Date(Date.now() - 864e5) })
  await C('bsEsims').insertMany([esim('ESIM-BAD', 1, '+12627659843', 'tester'), esim('ESIM-OK', 2, '+12620000002', 'service')])
  // a message + review per complaint
  const mkReview = async (i, to) => { const mid = `m_na_${i}`; await C('bsMessages').insertOne({ _id: mid, cid: 'Nomadly:cust', to, direction: 'out', status: 'sent', esimId: 'ESIM-BAD', from: '+12627659843', segments: 1, test: false, createdAt: new Date() }); await C('bsReviews').insertOne({ _id: mid, cid: 'Nomadly:cust', to, seq: i, status: 'asked', at: new Date() }); return mid }
  try {
    const m1 = await mkReview(1, '+19294756822'); await B.reviewAnswer(m1, 'Nomadly:cust', 'arrived', 'n')
    ok((await C('bsEsims').findOne({ _id: 'ESIM-BAD' })).health === 'healthy', 'one complaint alone does not suspect the line')
    alerts.length = 0
    const m2 = await mkReview(2, '+15313106453'); await B.reviewAnswer(m2, 'Nomadly:cust', 'arrived', 'n')
    const bad = await C('bsEsims').findOne({ _id: 'ESIM-BAD' })
    ok(bad.health === 'suspect' && bad.suspectReason === 'customer_complaints', '2nd complaint → suspect (out of the send pool)', JSON.stringify({ h: bad.health, r: bad.suspectReason }))
    ok(bad.role !== 'tester', 'the complained-about line is no longer the test line', bad.role)
    const okLine = await C('bsEsims').findOne({ _id: 'ESIM-OK' })
    ok(okLine.role === 'tester', 'the test line moved to the line that passed its check (ESIM-OK)', okLine.role)
    ok(alerts.some(a => /2 customer "not arrived" complaints.*OUT of the send pool/.test(a) && /Test line moved to ESIM-OK/.test(a) && /will NOT rejoin on its own/.test(a)), 'admin alert names the move and that it will not self-recover', alerts.join(' | '))

    // A SIM-to-SIM double-check to a live line was started (the user's "double-check before retiring")
    const dc = await C('bsTests').findOne({ esimId: 'ESIM-BAD', kind: 'customer_peer', result: 'pending' }, { sort: { at: -1 } })
    ok(dc && dc.peer === 'ESIM-OK', 'a SIM-to-SIM double-check to a live line (ESIM-OK) was started', JSON.stringify(dc))
    ok(alerts.some(a => /SIM-to-SIM double-check \(→ ESIM-OK/.test(a)), 'admin told a double-check is running')
    // FAIL branch: it times out → the line itself is confirmed not delivering, still suspect
    await C('bsWebhooks').insertOne({ _id: 'wh_recent', at: new Date(), status: 'received' }) // normal inbound traffic exists (prod always has some)
    await C('bsTests').updateOne({ _id: dc._id }, { $set: { at: new Date(Date.now() - 6 * 60e3) } })
    alerts.length = 0; await B.checkTimeouts(await B.cfg())
    ok((await C('bsTests').findOne({ _id: dc._id })).result === 'no_delivery', 'the double-check miss is recorded')
    ok(alerts.some(a => /Double-check FAILED: ESIM-BAD.*couldn't deliver a plain SIM-to-SIM text/.test(a)), 'admin told the LINE itself is dead (not just content)', alerts.join(' | '))
    ok((await C('bsEsims').findOne({ _id: 'ESIM-BAD' })).health === 'suspect', 'still suspect after a failed double-check')
    // FAIL → the complaining customer is refunded $1 and told it's temporary congestion; then "try again" once a line is ready
    const rf = await C('bsNotify').findOne({ chatId: 'cust', type: 'refund' })
    ok(rf && rf.key === 'n_route_down' && rf.amount === SP, 'customer refunded the single SMS with a temporary-congestion message', JSON.stringify(rf && { k: rf.key, a: rf.amount }))
    const ready = await C('bsNotify').findOne({ chatId: 'cust', key: 'n_retry_ready' })
    ok(!!ready, 'customer told to try again now that a working line (ESIM-OK) is ready')
    // PASS branch: a fresh double-check that DOES round-trip → "content filtering" verdict, still out of the pool
    await B.startPeerDoubleCheck(await C('bsEsims').findOne({ _id: 'ESIM-BAD' }), 'Nomadly:cust')
    const dc2 = await C('bsTests').findOne({ esimId: 'ESIM-BAD', kind: 'customer_peer', result: 'pending' }, { sort: { at: -1 } })
    const code = dc2.code, wh = (to, from) => B.onWebhook(JSON.stringify({}), {}, { data: { direction: 'inbound', to, from, text: `check ${code}`, messageId: `w_${code}_${to}` } })
    await wh('+12620000002', '+12627659843') // peer ESIM-OK receives (leg 1)
    alerts.length = 0; await wh('+12627659843', '+12620000002') // ESIM-BAD receives the reply (leg 2 → checkPassed)
    ok((await C('bsTests').findOne({ _id: dc2._id })).result === 'passed', 'the double-check round-trip passed (line can reach a real mobile)')
    ok((await C('bsEsims').findOne({ _id: 'ESIM-BAD' })).health === 'suspect', 'a PASSED double-check still does NOT bring the line back')
    ok(alerts.some(a => /CAN deliver a plain text to a real mobile.*content/i.test(a)), 'admin told the "not arrived" is likely content filtering, not a dead line', alerts.join(' | '))
    const note = await C('bsNotify').findOne({ key: 'n_route_ok', chatId: 'cust' })
    ok(!!note, 'the customer who complained is notified the route works + to soften the wording', JSON.stringify(note))

    // A Bird check now PASSES for ESIM-BAD (its SIM can still transmit) — it must NOT come back.
    // The complaints already queued customer_report Bird checks; use the latest pending one.
    const t = await C('bsTests').findOne({ esimId: 'ESIM-BAD', receiver: 'bird', result: 'pending' }, { sort: { at: -1 } })
    ok(!!t, 'a Bird check is pending for the complained line')
    inbox.push({ id: 'na_sms', from: '+12627659843', to: '+18882116196', text: (await C('bsMessages').findOne({ _id: t.msgId })).body, at: new Date().toISOString() })
    alerts.length = 0; await B.pollBirdChecks()
    const after = await C('bsEsims').findOne({ _id: 'ESIM-BAD' })
    ok(after.health === 'suspect', 'a passing Bird check does NOT clear a customer-complaint suspicion', after.health)
    ok(alerts.some(a => /customers reported it NOT arriving.*stays OUT/.test(a)), 'admin reminded the self-check cannot see carrier filtering', alerts.join(' | '))

    // Contrast: a NON-customer suspicion (e.g. failPause) IS cleared by a passing check
    await C('bsEsims').updateOne({ _id: 'ESIM-OK' }, { $set: { health: 'suspect', suspectReason: 'send_fails', failPause: new Date() } })
    await B.startCheck(await C('bsEsims').findOne({ _id: 'ESIM-OK' }), 'recheck')
    const t2 = await C('bsTests').findOne({ esimId: 'ESIM-OK', receiver: 'bird', result: 'pending' })
    inbox.push({ id: 'ok_sms', from: '+12620000002', to: '+18882116196', text: (await C('bsMessages').findOne({ _id: t2.msgId })).body, at: new Date().toISOString() })
    await B.pollBirdChecks()
    ok((await C('bsEsims').findOne({ _id: 'ESIM-OK' })).health === 'healthy', 'a non-customer suspicion is still cleared by a passing check', 'send_fails')
  } catch (e) { fail++; console.log('❌ crashed', e) } finally {
    await db.dropDatabase(); await cli.close()
    console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0)
  }
})().catch(e => { console.error(e); process.exit(1) })
