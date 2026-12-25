// Prod 2026-12-25 ask: a dead number can still RECEIVE SMS (only its sending is dead). So a two-way (SIM-to-SIM) check must
// still run with ONE active line, using the dead-but-present line as the RECEIVER: the active line's text reaching it proves the
// active line can send → PASS. The missing reply is NOT held against the active line, and the dead line stays out of the send pool.
// Run: cd /app/js && node tests/test_bulk_recv_only_peer.js
process.env.BULK_ESIM_WORKER = 'false'
require('dotenv').config({ path: require('path').join(__dirname, '../../backend/.env') })
process.env.BIRD_API_KEY = process.env.BIRD_API_KEY || 'bk_us1_test'
const { MongoClient } = require('mongodb')
const B = require('../bulk-esim/core'), bird = require('../bird')
let pass = 0, fail = 0
const ok = (c, m, x = '') => { c ? pass++ : fail++; console.log(`${c ? '✅' : '❌'} ${m}${c ? '' : ` — ${x}`}`) }
;(async () => {
  const cli = await MongoClient.connect(process.env.MONGO_URL), db = cli.db('test_bse_recv_only'); await db.dropDatabase()
  const alerts = []; await B.init({ db, log: () => {}, notifyAdmin: (x) => alerts.push(String(x)) })
  process.env.BULK_ESIM_WORKER = ''; process.env.BULK_ESIM_FAKE_CHECKS = 'manual'
  await B.setConfig({ quietStart: 0, quietEnd: 24, newSimGraceSec: 0, birdCheckNumber: '+18882116196' }, 'test')
  await db.collection('bsConfig').updateOne({ _id: 'route' }, { $set: { value: 'phones' } }, { upsert: true })
  await db.collection('bsWebhooks').insertOne({ _id: 'seed', at: new Date() })
  const C = (n) => db.collection(n), GW = B.gateway, DEV = 'GW-RO'
  const inbox = []; bird.inboundSms = async (to, since) => inbox.filter(m => new Date(m.at) >= since)
  // One phone, two SIMs: slot0 = ACTIVE line, slot1 = DEAD line (SIM still in the phone & registered → it can still receive).
  await C('bsGwDevices').insertOne({ _id: DEV, approved: true, lastSeen: new Date(), lines: [{ subId: 1, slot: 0, number: '+15550000001', carrier: 'vodafone' }, { subId: 2, slot: 1, number: '+15550000002', carrier: 'vodafone' }] })
  const L = (id, s, n, extra) => ({ _id: id, role: 'service', status: 'available', health: 'healthy', msisdn: n, account: GW.ID, iccid: `gw-${DEV}-${s}`, campaignSent: 0, stats: {}, createdAt: new Date(Date.now() - 864e5), activationDate: new Date(Date.now() - 864e5), ...extra })
  await C('bsEsims').insertOne(L('ESIM-ACT', 1, '+15550000001'))
  await C('bsEsims').insertOne(L('ESIM-DEAD', 2, '+15550000002', { status: 'failed', health: 'technically_failed', note: 'pre-use check failed twice' }))
  const wh = (from, to, text, id) => B.onWebhook(JSON.stringify({}), {}, { data: { direction: 'inbound', from, to, text, messageId: id } })
  const birdArrives = (code, from) => inbox.push({ id: `sms_${code}`, from, to: '+18882116196', text: `hey ${code}`, at: new Date().toISOString() })
  try {
    // 1) Check the active line — only companion is dead → the dead line is chosen as a RECEIVE-ONLY partner.
    const r = await B.startCheck(await C('bsEsims').findOne({ _id: 'ESIM-ACT' }), 'recheck')
    const tb = await C('bsTests').findOne({ esimId: 'ESIM-ACT', receiver: 'bird', result: 'pending' })
    const ts = await C('bsTests').findOne({ esimId: 'ESIM-ACT', peer: 'ESIM-DEAD', result: 'pending' })
    ok(r === 'pending' && tb && ts, 'two-way check still runs with 1 active line (dead line used as partner)', JSON.stringify({ r, tb: !!tb, ts: !!ts }))
    ok(ts && ts.recvOnly === true, 'the SIM-to-SIM step is tagged receive-only (no reply expected)', JSON.stringify({ recvOnly: ts && ts.recvOnly }))

    // 2) Bird arrives (active line can send to Bird) + active line's text REACHES the dead line (dead line receives it).
    birdArrives(tb.code, '+15550000001'); await B.pollBirdChecks()
    await wh('+15550000001', '+15550000002', `lol ok ${ts.code}`, 'w1') // ACTIVE → DEAD; the dead line receives it
    const s2 = await C('bsTests').findOne({ _id: ts._id }), b2 = await C('bsTests').findOne({ _id: tb._id })
    ok(s2.result === 'passed' && !!s2.soloPass, 'arrival at the dead line PASSES the active line on the out leg alone', `${s2.result} solo=${s2.soloPass}`)
    ok(b2.result === 'passed', 'with Bird also in, the active line fully passes', b2.result)

    // 3) No reply ever comes from the dead line (it can\u2019t send) — the active line is NOT penalised for it.
    const act = await C('bsEsims').findOne({ _id: 'ESIM-ACT' })
    ok(act.health === 'healthy' && (act.sendMiss || 0) === 0 && (act.recvMiss || 0) === 0, 'active line stays healthy with no miss counted', JSON.stringify({ h: act.health, s: act.sendMiss, rc: act.recvMiss }))

    // 4) The dead line stays dead for sending — receiving a test text must NOT rejoin it to the pool.
    const dead = await C('bsEsims').findOne({ _id: 'ESIM-DEAD' })
    ok(dead.status === 'failed', 'dead line stays out of the sending pool (reused only to receive)', dead.status)

    // 5) Safety net: if the out leg arrives but the check only resolves at timeout, it still PASSES (not "reply never came back").
    await C('bsEsims').updateMany({}, { $set: { health: 'healthy', sendMiss: 0, recvMiss: 0 } })
    await C('bsTests').updateMany({ result: 'pending' }, { $set: { result: 'void_test' } })
    await B.startCheck(await C('bsEsims').findOne({ _id: 'ESIM-ACT' }), 'recheck')
    const ts5 = await C('bsTests').findOne({ esimId: 'ESIM-ACT', peer: 'ESIM-DEAD', result: 'pending' })
    await C('bsTests').updateOne({ _id: ts5._id }, { $set: { 'legs.out': true, at: new Date(Date.now() - 11 * 60e3) } }) // arrived, then went overdue
    await B.checkTimeouts(await B.cfg())
    // 'half' = this step passed, waiting for the Bird sibling; 'passed' = both in. Either way it is NOT a "reply never came back" miss.
    ok(['passed', 'half'].includes((await C('bsTests').findOne({ _id: ts5._id })).result), 'timeout with out-leg present → PASS for a receive-only check (never no_return)', (await C('bsTests').findOne({ _id: ts5._id })).result)

    // 6) But a receive-only check whose text NEVER arrived is still a real failure for the active line (it genuinely couldn\u2019t send).
    await C('bsEsims').updateMany({}, { $set: { health: 'healthy', sendMiss: 0, recvMiss: 0 } })
    await C('bsTests').updateMany({ result: 'pending' }, { $set: { result: 'void_test' } })
    await B.startCheck(await C('bsEsims').findOne({ _id: 'ESIM-ACT' }), 'recheck')
    const ts6 = await C('bsTests').findOne({ esimId: 'ESIM-ACT', peer: 'ESIM-DEAD', result: 'pending' })
    await C('bsTests').updateOne({ _id: ts6._id }, { $set: { at: new Date(Date.now() - 11 * 60e3) } }) // never arrived at the dead line
    await B.checkTimeouts(await B.cfg())
    ok((await C('bsTests').findOne({ _id: ts6._id })).result === 'no_delivery', 'no arrival at all → real no_delivery (active line really couldn\u2019t send)', (await C('bsTests').findOne({ _id: ts6._id })).result)
  } catch (e) { fail++; console.log('❌ threw', e) }
  await db.dropDatabase(); await cli.close()
  console.log(`\n${pass} passed, ${fail} failed`)
  process.exit(fail ? 1 : 0)
})()
