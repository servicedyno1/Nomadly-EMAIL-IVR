// Bird receiver checks: each SIM texts our Bird number with a code; the code arrives on Bird → the SIM works; it doesn't arrive
// before the timeout → the SIM is bad. No partner SIM: a lone / brand-new SIM is checked at once, no one is blamed for another.
// Bird's inbox is stubbed here (no real SMS). Run: cd /app/js && node tests/test_bulk_bird_checks.js
process.env.BULK_ESIM_WORKER = 'false'
require('dotenv').config({ path: require('path').join(__dirname, '../../backend/.env') })
process.env.BIRD_API_KEY = process.env.BIRD_API_KEY || 'bk_us1_test'
const { MongoClient } = require('mongodb')
const B = require('../bulk-esim/core'), bird = require('../bird')
let pass = 0, fail = 0
const ok = (c, m, x = '') => { c ? pass++ : fail++; console.log(`${c ? '✅' : '❌'} ${m}${c ? '' : ` — ${x}`}`) }
;(async () => {
  const cli = await MongoClient.connect(process.env.MONGO_URL), db = cli.db('test_bse_bird_checks'); await db.dropDatabase()
  const alerts = []; await B.init({ db, log: () => {}, notifyAdmin: (x) => alerts.push(String(x)) })
  process.env.BULK_ESIM_WORKER = ''; process.env.BULK_ESIM_FAKE_CHECKS = 'manual'
  await B.setConfig({ quietStart: 0, quietEnd: 24, newSimGraceSec: 0, birdCheckNumber: '+18882116196' }, 'test')
  await db.collection('bsConfig').updateOne({ _id: 'route' }, { $set: { value: 'phones' } }, { upsert: true })
  await db.collection('bsWebhooks').insertOne({ at: new Date() })
  const C = (n) => db.collection(n), GW = B.gateway, DEV = 'GW-BD'
  let inbox = [], birdFails = false
  bird.inboundSms = async (to, since) => { if (birdFails) throw new Error('E500 bird down'); ok(to === '+18882116196', 'Bird is asked for texts that reached OUR Bird number'); return inbox.filter(m => new Date(m.at) >= since) }
  await C('bsGwDevices').insertOne({ _id: DEV, approved: true, lastSeen: new Date(), lines: [{ subId: 13, number: '+12620000013', carrier: 'vodafone' }] })
  const c = await B.cfg()
  ok(c.birdCheckNumber === '+18882116196', 'setting keeps the + (text settings stay text)', c.birdCheckNumber)
  try {
    // A LONE brand-new SIM (no partner anywhere): its check goes to Bird — not "unchecked", no SIM-to-SIM test
    await C('bsEsims').insertOne({ _id: 'ESIM-L', role: 'service', status: 'testing', health: 'unknown', msisdn: '+12620000013', account: GW.ID, iccid: `gw-${DEV}-13`, campaignSent: 0, stats: {}, createdAt: new Date(Date.now() - 5 * 60e3), activationDate: new Date(Date.now() - 5 * 60e3) })
    const v = await B.preUse(await C('bsEsims').findOne({ _id: 'ESIM-L' }), c)
    const t = await C('bsTests').findOne({ esimId: 'ESIM-L', type: 'check' }), m = await C('bsMessages').findOne({ esimId: 'ESIM-L', cid: 'system:health' })
    ok(v === 'pending' && t?.receiver === 'bird' && !t.peer, 'a lone new SIM gets a Bird check (no partner needed)', JSON.stringify({ v, t }))
    ok(m && m.to === '+18882116196' && m.body.includes(t.code), 'the SIM texts the code to the Bird number', JSON.stringify(m && { to: m.to, body: m.body }))
    ok(!alerts.some(a => /UNCHECKED/.test(a)), 'it is not joined unchecked')

    // Not on Bird yet → still waiting
    await B.pollBirdChecks()
    ok((await C('bsTests').findOne({ _id: t._id })).result === 'pending', 'nothing on Bird yet → still waiting')
    // The text lands on Bird → pass → joins the pool → becomes the test line (none existed)
    inbox.push({ id: 'sms_1', from: '+12620000013', to: '+18882116196', text: m.body, at: new Date().toISOString() })
    alerts.length = 0
    await B.pollBirdChecks()
    const t2 = await C('bsTests').findOne({ _id: t._id }), L = await C('bsEsims').findOne({ _id: 'ESIM-L' })
    ok(t2.result === 'passed' && t2.birdMsgId === 'sms_1', 'the code arrived on Bird → check passed', JSON.stringify(t2.result))
    ok(L.status === 'available' && L.health === 'healthy' && L.lastCheckOkAt, 'the SIM joined the pool right away')
    ok(L.role === 'tester' && alerts.some(a => /Test line moved to ESIM-L/.test(a) && /stays ON/.test(a)), 'with no working test line, the SIM that passed became the test line (admin told)', alerts.join(' | '))
    await B.pollBirdChecks()
    ok((await C('bsTests').countDocuments({ esimId: 'ESIM-L', result: 'passed' })) === 1, 'a code is only counted once')

    // Admin round with a single line: it is really checked (no "no other line", no SIM test)
    await C('bsConfig').deleteOne({ _id: 'checkRound' })
    const r = await B.checkRound(c, 'admin')
    ok(r && r.started === 1 && !Object.keys(r.skipped).length && !r.simTest.length, '/bulk with ONE line still runs a real check', JSON.stringify(r))

    // Its text never reaches Bird → after the timeout it is a miss against THAT SIM (paused)
    await C('bsTests').updateOne({ esimId: 'ESIM-L', result: 'pending' }, { $set: { at: new Date(Date.now() - 5 * 60e3) } })
    await C('bsEsims').updateOne({ _id: 'ESIM-L' }, { $set: { stats: { submitted: 0 } } })
    await B.checkTimeouts(c)
    const miss = await C('bsTests').findOne({ esimId: 'ESIM-L', round: r.id })
    ok(miss.result === 'no_delivery', 'not received on Bird in time → the SIM failed its check', miss.result)

    // SIM-to-SIM results are ignored while Bird checks are on
    ok((await B.applySelfTest({ _id: DEV }, { results: [{ fromSub: 13, toSub: 12, received: true }, { fromSub: 12, toSub: 13, received: true }] })).length === 0, 'the phone\'s SIM-to-SIM test does not count (Bird only)')

    // Bird unreachable → checks keep waiting, admin told once
    await C('bsTests').insertOne({ esimId: 'ESIM-L', receiver: 'bird', type: 'check', kind: 'periodic', code: 'aaaaaa', legs: {}, result: 'pending', at: new Date() })
    birdFails = true; alerts.length = 0
    await B.pollBirdChecks(); await B.pollBirdChecks()
    ok(alerts.filter(a => /reading the Bird number failed/.test(a)).length === 1 && (await C('bsTests').findOne({ code: 'aaaaaa' })).result === 'pending', 'Bird down → checks wait, admin alerted once', alerts.join(' | '))
  } catch (e) { fail++; console.log('❌ crashed', e) } finally {
    delete process.env.BULK_ESIM_FAKE_CHECKS
    await db.dropDatabase(); await cli.close()
    console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0)
  }
})().catch(e => { console.error(e); process.exit(1) })
