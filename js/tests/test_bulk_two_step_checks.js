// 2-step line checks (prod 2026-12-23 ask): with Bird on, EVERY check point sends step 1 = a text to Bird and step 2 = a SIM-to-SIM
// text to another of our lines. A line passes only when both arrived; each line gets ONE result naming each step.
// /bulkdc no longer skips step 1 when a routine check is waiting. Run: cd /app/js && node tests/test_bulk_two_step_checks.js
process.env.BULK_ESIM_WORKER = 'false'
require('dotenv').config({ path: require('path').join(__dirname, '../../backend/.env') })
process.env.BIRD_API_KEY = process.env.BIRD_API_KEY || 'bk_us1_test'
const { MongoClient } = require('mongodb')
const B = require('../bulk-esim/core'), bird = require('../bird')
let pass = 0, fail = 0
const ok = (c, m, x = '') => { c ? pass++ : fail++; console.log(`${c ? '✅' : '❌'} ${m}${c ? '' : ` — ${x}`}`) }
;(async () => {
  const cli = await MongoClient.connect(process.env.MONGO_URL), db = cli.db('test_bse_two_step'); await db.dropDatabase()
  const alerts = []; await B.init({ db, log: () => {}, notifyAdmin: (x) => alerts.push(String(x)) })
  process.env.BULK_ESIM_WORKER = ''; process.env.BULK_ESIM_FAKE_CHECKS = 'manual'
  await B.setConfig({ quietStart: 0, quietEnd: 24, newSimGraceSec: 0, birdCheckNumber: '+18882116196' }, 'test')
  await db.collection('bsConfig').updateOne({ _id: 'route' }, { $set: { value: 'phones' } }, { upsert: true })
  await db.collection('bsWebhooks').insertOne({ _id: 'seed', at: new Date() })
  const C = (n) => db.collection(n), GW = B.gateway, DEV = 'GW-TS'
  const inbox = []; bird.inboundSms = async (to, since) => inbox.filter(m => new Date(m.at) >= since)
  await C('bsGwDevices').insertOne({ _id: DEV, approved: true, lastSeen: new Date(), lines: [{ subId: 11, slot: 0, number: '+15020009518', carrier: 'vodafone' }, { subId: 13, slot: 1, number: '+12620009843', carrier: 'vodafone' }] })
  const L = (id, s, n, r) => ({ _id: id, role: r, status: 'available', health: 'healthy', msisdn: n, account: GW.ID, iccid: `gw-${DEV}-${s}`, campaignSent: 0, stats: {}, createdAt: new Date(Date.now() - 864e5), activationDate: new Date(Date.now() - 864e5) })
  await C('bsEsims').insertMany([L('ESIM-A', 11, '+15020009518', 'tester'), L('ESIM-B', 13, '+12620009843', 'service')])
  const wh = (from, to, text, id) => B.onWebhook(JSON.stringify({}), {}, { data: { direction: 'inbound', from, to, text, messageId: id } })
  const birdArrives = (t) => inbox.push({ id: `sms_${t.code}`, from: '+15020009518', to: '+18882116196', text: `hey ${t.code}`, at: new Date().toISOString() })
  try {
    // 1) A routine check (re-check) on ESIM-A → Bird step + SIM-to-SIM step, linked
    const r = await B.startCheck(await C('bsEsims').findOne({ _id: 'ESIM-A' }), 'recheck')
    const tb = await C('bsTests').findOne({ esimId: 'ESIM-A', receiver: 'bird', result: 'pending' }), ts = await C('bsTests').findOne({ esimId: 'ESIM-A', peer: 'ESIM-B', result: 'pending' })
    ok(r === 'pending' && tb && ts && tb.pair && tb.pair === ts.pair, 'routine check = Bird step + SIM-to-SIM step, linked', JSON.stringify({ r, tb: !!tb, ts: !!ts }))
    // 2) Bird arrives first → NOT passed yet (half), no "passed" alert
    alerts.length = 0; birdArrives(tb); await B.pollBirdChecks()
    ok((await C('bsTests').findOne({ _id: tb._id })).result === 'half', 'Bird arrived alone → waits for the SIM-to-SIM step')
    ok(!alerts.some(a => /✅/.test(a)), 'no pass alert after only one step', alerts.join(' | '))
    // 3) SIM-to-SIM out + reply → both passed, ONE alert naming both steps
    await wh('+15020009518', '+12620009843', `lol ok ${ts.code}`, 'w1'); await wh('+12620009843', '+15020009518', `haha ${ts.code}`, 'w2')
    const [b2, s2] = await Promise.all([C('bsTests').findOne({ _id: tb._id }), C('bsTests').findOne({ _id: ts._id })])
    ok(b2.result === 'passed' && s2.result === 'passed', 'both steps arrived → both passed', `${b2.result} ${s2.result}`)
    const a1 = alerts.filter(a => /2-step/.test(a))
    ok(a1.length === 1 && /✅ ESIM-A .*2-step: Bird ✅ \d+s · SIM-to-SIM → ESIM-B \+12620009843 ✅/.test(a1[0]), 'ONE alert: Bird ✅ · SIM-to-SIM → ESIM-B ✅', alerts.join(' | '))

    // 4) Bird passes, SIM-to-SIM never arrives → the line is NOT passed; the miss names the SIM-to-SIM step
    await B.startCheck(await C('bsEsims').findOne({ _id: 'ESIM-A' }), 'recheck')
    const tb3 = await C('bsTests').findOne({ esimId: 'ESIM-A', receiver: 'bird', result: 'pending' }), ts3 = await C('bsTests').findOne({ esimId: 'ESIM-A', peer: 'ESIM-B', result: 'pending' })
    birdArrives(tb3); await B.pollBirdChecks()
    alerts.length = 0
    await C('bsTests').updateOne({ _id: ts3._id }, { $set: { at: new Date(Date.now() - 10 * 60e3) } })
    await B.checkTimeouts(await B.cfg())
    ok((await C('bsTests').findOne({ _id: ts3._id })).result === 'no_delivery' && (await C('bsTests').findOne({ _id: tb3._id })).result === 'half', 'Bird ✅ but SIM-to-SIM missed → not passed')
    ok(alerts.some(a => /ESIM-A .*Bird ✅.*SIM-to-SIM → ESIM-B .*❌ text never arrived/.test(a)), 'the miss alert says Bird ✅ and SIM-to-SIM ❌', alerts.join(' | '))
    await C('bsTests').updateMany({ result: 'pending' }, { $set: { result: 'void_test' } })
    await C('bsEsims').updateMany({}, { $set: { health: 'healthy', sendMiss: 0, recvMiss: 0 } })

    // 5) Both steps miss → ONE miss counted, not two
    await B.startCheck(await C('bsEsims').findOne({ _id: 'ESIM-B' }), 'recheck')
    const before = (await C('bsEsims').findOne({ _id: 'ESIM-B' })).sendMiss || 0
    await C('bsTests').updateMany({ esimId: 'ESIM-B', result: 'pending' }, { $set: { at: new Date(Date.now() - 10 * 60e3) } })
    await B.checkTimeouts(await B.cfg())
    const after = (await C('bsEsims').findOne({ _id: 'ESIM-B' })).sendMiss || 0
    ok(after - before === 1, 'both steps missed → counted as ONE miss', `${before}→${after}`)
    ok((await C('bsTests').countDocuments({ esimId: 'ESIM-B', dupMiss: true })) === 1, 'the second step is marked as the same miss')
    await C('bsTests').updateMany({ result: 'pending' }, { $set: { result: 'void_test' } })
    await C('bsEsims').updateMany({}, { $set: { health: 'healthy', sendMiss: 0, recvMiss: 0 } })

    // 6) Step 1 passed, step 2 voided (partner gone) → step 1 alone decides, the line is not stuck
    await B.startCheck(await C('bsEsims').findOne({ _id: 'ESIM-A' }), 'recheck')
    const tb6 = await C('bsTests').findOne({ esimId: 'ESIM-A', receiver: 'bird', result: 'pending' }), ts6 = await C('bsTests').findOne({ esimId: 'ESIM-A', peer: 'ESIM-B', result: 'pending' })
    birdArrives(tb6); await B.pollBirdChecks()
    await C('bsTests').updateOne({ _id: ts6._id }, { $set: { result: 'void_peer_removed', voided: true } })
    await B.checkTimeouts(await B.cfg())
    ok((await C('bsTests').findOne({ _id: tb6._id })).result === 'passed', 'SIM-to-SIM voided → Bird pass counts (no stuck line)')

    // 6b) SIM-to-SIM arrived first (half), Bird never arrives → Bird times out as a miss (prod 2026-12-23 ESIM-0993 stuck pending)
    await C('bsTests').updateMany({ result: 'pending' }, { $set: { result: 'void_test' } })
    await C('bsEsims').updateMany({}, { $set: { health: 'healthy', sendMiss: 0, recvMiss: 0 } })
    await B.startCheck(await C('bsEsims').findOne({ _id: 'ESIM-A' }), 'recheck')
    const tb7 = await C('bsTests').findOne({ esimId: 'ESIM-A', receiver: 'bird', result: 'pending' }), ts7 = await C('bsTests').findOne({ esimId: 'ESIM-A', peer: 'ESIM-B', result: 'pending' })
    await wh('+15020009518', '+12620009843', `ok ${ts7.code}`, 'w7a'); await wh('+12620009843', '+15020009518', `k ${ts7.code}`, 'w7b')
    ok((await C('bsTests').findOne({ _id: ts7._id })).result === 'half', 'SIM-to-SIM arrived first → half')
    await C('bsTests').updateOne({ _id: tb7._id }, { $set: { at: new Date(Date.now() - 10 * 60e3) } })
    await B.checkTimeouts(await B.cfg())
    ok((await C('bsTests').findOne({ _id: tb7._id })).result === 'no_delivery', 'overdue Bird step → no_delivery (not stuck pending)', (await C('bsTests').findOne({ _id: tb7._id })).result)
    await C('bsTests').updateMany({ result: 'pending' }, { $set: { result: 'void_test' } })
    await C('bsEsims').updateMany({}, { $set: { health: 'healthy', sendMiss: 0, recvMiss: 0 } })

    // 7) /bulkdc while a routine check is waiting → the waiting check is dropped and BOTH steps run
    await B.startCheck(await C('bsEsims').findOne({ _id: 'ESIM-B' }), 'volume')
    const dc = await B.twoStepTest('ESIM-B')
    const nb = await C('bsTests').findOne({ esimId: 'ESIM-B', kind: 'admin', result: 'pending' }), np = await C('bsTests').findOne({ esimId: 'ESIM-B', kind: 'admin_peer', result: 'pending' })
    ok(dc.ok && dc.tested[0].step1 === 'pending' && nb?.receiver === 'bird' && np?.peer === 'ESIM-A' && nb.pair === np.pair, '/bulkdc runs step 1 (Bird) + step 2 even with a routine check waiting', JSON.stringify(dc))
    ok((await C('bsTests').countDocuments({ esimId: 'ESIM-B', kind: 'volume', result: 'void_admin_restart' })) >= 1, 'the old waiting check was dropped')
    // 8) /bulkdc when the other line is suspect: step 2 still runs (diagnostic) instead of "no second line"
    await C('bsTests').updateMany({ result: 'pending' }, { $set: { result: 'void_test' } })
    await C('bsEsims').updateOne({ _id: 'ESIM-A' }, { $set: { health: 'suspect' } })
    const dc2 = await B.twoStepTest('ESIM-B')
    ok(dc2.tested[0].step2 === 'ESIM-A', '/bulkdc step 2 uses a suspect partner when no healthy one exists', JSON.stringify(dc2.tested))
  } catch (err) { fail++; console.log('❌ crashed', err) } finally {
    await db.dropDatabase(); await cli.close(); console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0)
  }
})()
