// Idle lines are checked before use (not on a timer), the test line keeps its regular checks; admin hears every campaign stage
// (progress, stall, resumed after a hold); a SIM the phone reports with no active line behind it is picked up on the heartbeat.
// Run: cd /app/js && node tests/test_bulk_idle_and_alerts.js
process.env.BULK_ESIM_WORKER = 'false'
require('dotenv').config({ path: require('path').join(__dirname, '../../backend/.env') })
process.env.BIRD_API_KEY = process.env.BIRD_API_KEY || 'bk_us1_test'
const { MongoClient } = require('mongodb')
const B = require('../bulk-esim/core'), bird = require('../bird')
let pass = 0, fail = 0
const ok = (c, m, x = '') => { c ? pass++ : fail++; console.log(`${c ? '✅' : '❌'} ${m}${c ? '' : ` — ${x}`}`) }
;(async () => {
  const cli = await MongoClient.connect(process.env.MONGO_URL), db = cli.db('test_bse_idle_alerts'); await db.dropDatabase()
  const alerts = []; await B.init({ db, log: () => {}, notifyAdmin: (x) => alerts.push(String(x)) })
  process.env.BULK_ESIM_WORKER = ''; process.env.BULK_ESIM_FAKE_CHECKS = 'manual'
  await B.setConfig({ quietStart: 0, quietEnd: 24, newSimGraceSec: 0, birdCheckNumber: '+18882116196', twoStepChecks: false }, 'test')
  await db.collection('bsConfig').updateOne({ _id: 'route' }, { $set: { value: 'phones' } }, { upsert: true })
  const C = (n) => db.collection(n), GW = B.gateway, H = 3600e3
  bird.inboundSms = async () => []
  const reg = await GW.http.register({ body: { hwId: `idle${Date.now()}`, model: 'Pixel 7' } }), DEV = reg.body.deviceId, tok = reg.body.token
  await GW.setDevice(DEV, { approved: true })
  const hb = (lines) => GW.http.heartbeat({ headers: { authorization: `Bearer ${tok}` }, body: { lines, appVersion: '1.7', versionCode: 8 } })
  const L1 = { subId: 1, slot: 0, number: '+12620000001', carrier: 'vodafone' }, L2 = { subId: 2, slot: 1, number: '+12620000002', carrier: 'vodafone' }
  await hb([L1, L2])
  const line = (id, sub, num, role, x = {}) => ({ _id: id, role, status: 'available', health: 'healthy', msisdn: num, account: GW.ID, iccid: `gw-${DEV}-${sub}`, campaignSent: 0, stats: { submitted: 0 }, checkedSubmitted: 0, createdAt: new Date(Date.now() - 24 * H), activationDate: new Date(Date.now() - 24 * H), lastCheckOkAt: new Date(Date.now() - 4 * H), ...x })
  await C('bsEsims').insertMany([line('ESIM-T', 1, L1.number, 'tester'), line('ESIM-S', 2, L2.number, 'service')])
  const c = await B.cfg()
  try {
    // 1) Scheduled round: the test line is checked, the idle service line is NOT (checked before its next use instead)
    alerts.length = 0
    await B.dueCheck(await C('bsEsims').findOne({ _id: 'ESIM-S' }), c)
    ok(!(await C('bsTests').countDocuments({ esimId: 'ESIM-S' })), 'an idle passed service line is not re-tested on the timer')
    await B.dueCheck(await C('bsEsims').findOne({ _id: 'ESIM-T' }), c)
    const r = await C('bsConfig').findOne({ _id: 'checkRound' })
    ok(r && r.ids.includes('ESIM-T') && !r.ids.includes('ESIM-S') && r.idle === 1, 'the test line still gets its regular check; the idle line is left out of the round', JSON.stringify(r))
    // 2) A campaign text: the idle line (last pass 4 h ago) sits out and is checked first; the tester sends meanwhile
    await C('bsTests').updateMany({}, { $set: { result: 'void_test' } })
    const m = { cid: 'Nomadly:c1', to: '+12125550101', campaignId: 'cp1' }
    const p1 = await B.pickEsim(m, c), t1 = await C('bsTests').findOne({ esimId: 'ESIM-S', kind: 'before_use', result: 'pending' })
    ok(p1?._id === 'ESIM-T' && t1?.receiver === 'bird', 'idle line is checked via Bird right before use; the test line carries the text meanwhile', JSON.stringify({ p: p1?._id, t1 }))
    await B.pickEsim({ ...m, to: '+12125550102' }, c)
    ok((await C('bsTests').countDocuments({ esimId: 'ESIM-S', kind: 'before_use' })) === 1, 'only one before-use check per line at a time')
    // check passes → it sends again
    await C('bsTests').updateOne({ _id: t1._id }, { $set: { result: 'passed', at2: new Date(), 'legs.out': true } })
    await C('bsEsims').updateOne({ _id: 'ESIM-S' }, { $set: { lastCheckOkAt: new Date() } })
    await C('bsEsims').updateOne({ _id: 'ESIM-T' }, { $set: { 'stats.submitted': 5 } })
    const p2 = await B.pickEsim({ ...m, to: '+12125550103' }, c)
    ok(p2?._id === 'ESIM-S', 'after passing, the line takes campaign texts', p2?._id)
    // a single (non-campaign) text never waits for a before-use check
    await C('bsEsims').updateOne({ _id: 'ESIM-S' }, { $set: { lastCheckOkAt: new Date(Date.now() - 4 * H) }, $unset: { useCheckAt: '' } })
    await B.pickEsim({ cid: 'Nomadly:c1', to: '+12125550104' }, c)
    ok(!(await C('bsTests').findOne({ esimId: 'ESIM-S', kind: 'before_use', result: 'pending' })), 'single texts do not trigger before-use checks')

    // 3) Admin progress + stall + completion path
    await C('bsCampaigns').insertOne({ _id: 'cpA', cid: 'Nomadly:c1', name: 'Promo A', status: 'running', startedAt: new Date(Date.now() - 60 * 60e3), startNotifiedAt: new Date(), total: 4, stats: { queued: 4 } })
    const msg = (i, st, x = {}) => ({ _id: `mA${i}`, cid: 'Nomadly:c1', campaignId: 'cpA', to: `+1212555020${i}`, direction: 'out', status: st, test: false, createdAt: new Date(), nextAt: new Date(Date.now() - 60e3), ...x })
    await C('bsMessages').insertMany([msg(1, 'sent', { submittedAt: new Date(Date.now() - 50 * 60e3) }), msg(2, 'sent', { submittedAt: new Date(Date.now() - 40 * 60e3) }), msg(3, 'queued'), msg(4, 'queued')])
    alerts.length = 0; await B.finishCampaigns()
    ok(alerts.some(a => /📈 “Promo A” \[cpA\] 50% — 2\/4 sent/.test(a) && /line\(s\) sending/.test(a)), 'admin gets the progress milestone with the lines sending', alerts.join(' | '))
    ok(alerts.some(a => /⚠️ “Promo A” \[cpA\] has sent nothing for 40 min — 2 text\(s\) due now/.test(a)), 'admin told when a campaign stalls while lines look ready', alerts.join(' | '))
    alerts.length = 0; await B.finishCampaigns()
    ok(!alerts.some(a => /has sent nothing/.test(a)), 'stall alert only once')
    await C('bsMessages').updateOne({ _id: 'mA3' }, { $set: { status: 'sent', submittedAt: new Date() } })
    alerts.length = 0; await B.finishCampaigns()
    ok(alerts.some(a => /▶️ “Promo A” \[cpA\] is sending again/.test(a)), 'admin told when it moves again', alerts.join(' | '))
    // quiet hours / scheduled later → not a stall
    await C('bsCampaigns').updateOne({ _id: 'cpA' }, { $unset: { stallAt: '' } })
    await C('bsMessages').updateOne({ _id: 'mA3' }, { $set: { submittedAt: new Date(Date.now() - 40 * 60e3) } })
    await C('bsMessages').updateOne({ _id: 'mA4' }, { $set: { nextAt: new Date(Date.now() + H) } })
    alerts.length = 0; await B.finishCampaigns()
    ok(!alerts.some(a => /has sent nothing/.test(a)), 'texts waiting on purpose (quiet hours, schedule) are not a stall', alerts.join(' | '))

    // 4) Every line used up → on hold; the swapped-in line joins → "sending resumed" (was missing for used-up holds)
    await C('bsEsims').updateMany({}, { $set: { campaignSent: 250, spentAt: new Date() } })
    await C('bsMessages').updateOne({ _id: 'mA4' }, { $set: { nextAt: new Date() } })
    await B.holdSpent(c)
    ok(!!(await C('bsConfig').findOne({ _id: 'spentHold' }))?.at, 'all eSIMs used up → campaigns on hold')
    await C('bsEsims').updateOne({ _id: 'ESIM-S' }, { $set: { campaignSent: 0, spentAt: null, msisdn: '+12620000009' } })
    alerts.length = 0; await B.holdSpent(c)
    ok(alerts.some(a => /▶️ BulkSMS sending resumed after .* on hold — 1 line\(s\) sending \(ESIM-S \+12620000009\)\. 1 campaign text\(s\) still to go/.test(a)), 'admin told sending resumed after the eSIM swap', alerts.join(' | '))
    alerts.length = 0; await B.noSenderRemind(c)
    ok(!alerts.some(a => /sending resumed/.test(a)), 'no duplicate "resumed" alert')

    // 5) Instant pickup: phone reports a SIM whose old record failed → picked up on the heartbeat, Bird check starts now
    await C('bsEsims').insertOne(line('ESIM-F', 3, '+15020009518', 'service', { status: 'failed', note: 'pre-use check failed twice' }))
    const L3 = { subId: 3, slot: 1, number: '+15020009518', carrier: 'vodafone' }
    await C('bsGwDevices').updateOne({ _id: DEV }, { $set: { lines: [L1, L3], lastLines: [L1, L3] } }) // SIM change already "seen" (missed)
    alerts.length = 0; await hb([L1, L3]); for (let i = 0; i < 30 && (await C('bsEsims').findOne({ _id: 'ESIM-F' })).status !== 'testing'; i++) await new Promise(r => setTimeout(r, 100)); await new Promise(r => setTimeout(r, 300))
    const F = await C('bsEsims').findOne({ _id: 'ESIM-F' })
    ok(F.status === 'testing' && await C('bsTests').findOne({ esimId: 'ESIM-F', receiver: 'bird', result: 'pending' }), 'a SIM with no active line behind it is picked up on the next heartbeat and Bird-checked', F.status)
    const n0 = (await C('bsTests').countDocuments({ esimId: 'ESIM-F' })); await hb([L1, L3]); await B.checkNewLines()
    ok((await C('bsTests').countDocuments({ esimId: 'ESIM-F' })) === n0, 'no extra check while one is waiting')
    ok(!alerts.some(a => /two-way SIM test/.test(a)), 'no SIM-to-SIM wording in Bird mode', alerts.join(' | '))
  } catch (e) { fail++; console.log('❌ crashed', e) } finally {
    delete process.env.BULK_ESIM_FAKE_CHECKS
    await db.dropDatabase(); await cli.close()
    console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0)
  }
})().catch(e => { console.error(e); process.exit(1) })
