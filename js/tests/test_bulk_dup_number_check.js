// Regression (prod 2026-12-23): a number with an OLD replaced record + the live record. A SIM-to-SIM check text from the live line
// must match its test (was matched against the replaced record → "health_noise" → a false FAIL). Run: node tests/test_bulk_dup_number_check.js
process.env.BULK_ESIM_WORKER = 'false'
require('dotenv').config({ path: require('path').join(__dirname, '../../backend/.env') })
process.env.BULK_ESIM_FAKE_CHECKS = 'manual'
const { MongoClient } = require('mongodb'); const B = require('../bulk-esim/core')
let pass = 0, fail = 0
const ok = (c, m, x = '') => { c ? pass++ : fail++; console.log(`${c ? '✅' : '❌'} ${m}${c ? '' : ` — ${x}`}`) }
;(async () => {
  const cli = await MongoClient.connect(process.env.MONGO_URL), db = cli.db('test_bse_dup_number'); await db.dropDatabase()
  const alerts = []; await B.init({ db, log: () => {}, notifyAdmin: (x) => alerts.push(String(x)) })
  const C = (n) => db.collection(n), GW = B.gateway
  await B.setConfig({ birdCheckNumber: '', newSimGraceSec: 0 }, 'test')
  await C('bsConfig').updateOne({ _id: 'route' }, { $set: { value: 'phones' } }, { upsert: true })
  const reg = await GW.http.register({ body: { hwId: `dup${Date.now()}`, model: 'Pixel 7' } }), DEV = reg.body.deviceId
  await GW.setDevice(DEV, { approved: true })
  await GW.http.heartbeat({ headers: { authorization: `Bearer ${reg.body.token}` }, body: { lines: [{ subId: 11, slot: 0, number: '+15020009518' }, { subId: 13, slot: 1, number: '+12620009843' }], appVersion: '1.7', versionCode: 8 } })
  const e = (id, s, n, r, st = 'available') => ({ _id: id, role: r, status: st, health: 'healthy', msisdn: n, account: GW.ID, iccid: `gw-${DEV}-${s}`, campaignSent: 0, stats: {}, createdAt: new Date(Date.now() - 864e5), activationDate: new Date(Date.now() - 864e5) })
  // the OLD replaced record for +15020009518 is inserted FIRST (findOne without a filter would pick it)
  await C('bsEsims').insertMany([e('ESIM-0987', 11, '+15020009518', 'service', 'replaced'), e('ESIM-0988', 11, '+15020009518', 'tester'), e('ESIM-0990', 13, '+12620009843', 'service')])
  try {
    const r = await B.twoStepTest('ESIM-0988')
    const t = await C('bsTests').findOne({ esimId: 'ESIM-0988', kind: 'admin_peer', result: 'pending' })
    ok(r.ok && t && t.peer === 'ESIM-0990', '2-step test on the live line → SIM-to-SIM test to ESIM-0990', JSON.stringify(r))
    const wh = (from, to, text, id) => B.onWebhook(JSON.stringify({}), {}, { data: { direction: 'inbound', from, to, text, messageId: id } })
    await wh('+15020009518', '+12620009843', `miss you! call me when free ${t.code}`, 'w1') // leg 1: ESIM-0990 receives 0988's text
    const t1 = await C('bsTests').findOne({ _id: t._id })
    ok(t1.legs?.out === true, 'leg 1 matched the LIVE record (not the replaced one)', JSON.stringify(t1.legs))
    const wh1 = await C('bsWebhooks').findOne({ _id: { $regex: 'w1' } }) || await C('bsWebhooks').findOne({}, { sort: { at: -1 } })
    ok(wh1?.status === 'health_test', 'webhook recorded as a check (not "health_noise")', wh1?.status)
    const reply = await C('bsMessages').findOne({ cid: 'system:health', to: '+15020009518' }, { sort: { createdAt: -1 } })
    ok(reply && reply.esimId === 'ESIM-0990', 'the reply is sent from the receiving live line ESIM-0990', JSON.stringify(reply && { e: reply.esimId }))
    alerts.length = 0
    await C('bsTests').deleteMany({ esimId: 'ESIM-0988', kind: 'admin', result: 'pending' }) // Bird off: step 1 is a 2nd SIM-to-SIM; only the reply leg is under test here
    await wh('+12620009843', '+15020009518', `aw thanks 🙂 ${t.code}`, 'w2') // leg 2: 0988 receives the reply → passed
    ok((await C('bsTests').findOne({ _id: t._id })).result === 'passed', 'round-trip passed')
    ok(alerts.some(a => /\/bulkdc result/.test(a) && /✅ <b>ESIM-0988 [^\n]*WORKING[\s\S]*SIM-to-SIM → ESIM-0990 \+12620009843 ✅ \d+s/.test(a)), 'admin alert says who received it + timing', alerts.join(' | '))
  } catch (err) { fail++; console.log('❌ crashed', err) } finally {
    await db.dropDatabase(); await cli.close(); console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0)
  }
})()
