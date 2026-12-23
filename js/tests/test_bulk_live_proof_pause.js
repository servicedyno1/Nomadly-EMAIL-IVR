// Service line that is actively delivering is NOT paused on a missed loopback check (liveProofMin); when it truly fails and no
// fresh line can send, campaigns go on hold with a reminder. On a phone the test line carries campaigns too (both SIMs send).
// Run: cd /app/js && node tests/test_bulk_live_proof_pause.js
process.env.BULK_ESIM_WORKER = 'false'
require('dotenv').config({ path: require('path').join(__dirname, '../../backend/.env') })
const { MongoClient } = require('mongodb')
const B = require('../bulk-esim/core')
let pass = 0, fail = 0
const ok = (c, m, x = '') => { c ? pass++ : fail++; console.log(`${c ? '✅' : '❌'} ${m}${c ? '' : ` — ${x}`}`) }
;(async () => {
  const cli = await MongoClient.connect(process.env.MONGO_URL), db = cli.db(process.env.DB_NAME), alerts = []
  await B.init({ db, log: () => {}, notifyAdmin: (x) => alerts.push(String(x)) })
  const C = (n) => db.collection(n), R = String(1000 + Math.floor(Math.random() * 8999)), DEV = `LP${R}`
  const S = `TEST_ESIM-LPS-${R}`, T = `TEST_ESIM-LPT-${R}`, WH = `lp-wh-${R}`, CID = `Nomadly:lp${R}`, CP = `cp_lp${R}`
  const ago = (ms) => new Date(Date.now() - ms)
  const keep = await C('bsEsims').find({ status: { $in: ['available', 'in_use', 'active', 'allocated'] } }).project({ _id: 1 }).toArray()
  const prevRoute = (await C('bsConfig').findOne({ _id: 'route' }))?.value || 'spenza'
  const recentAlert = (re) => alerts.some(a => re.test(a))
  try {
    if (keep.length) await C('bsEsims').updateMany({ _id: { $in: keep.map(k => k._id) } }, { $set: { status: 'lp_parked' } })
    await B.setRoute('phones'); const c = await B.cfg()
    ok((c.liveProofMin ?? null) === 8, 'DEFAULTS liveProofMin = 8', String(c.liveProofMin))
    await C('bsGwDevices').insertOne({ _id: DEV, name: `TEST_Pixel-${R}`, approved: true, link: 'online', lastSeen: new Date(), lines: [] })
    const line = (id, role, sub) => ({ _id: id, role, status: 'available', health: 'healthy', msisdn: `+1555${sub}${R}`, account: B.gateway.ID, iccid: `gw-${DEV}-${sub}`, replacedBy: null, sendMiss: 0, recvMiss: 0, campaignSent: 10, stats: { submitted: 10, sent: 10 }, createdAt: ago(5 * 86400e3), activationDate: ago(5 * 86400e3) })
    await C('bsEsims').insertMany([line(S, 'service', '06'), line(T, 'tester', '02')])
    await C('bsWebhooks').insertOne({ _id: WH, at: new Date() })

    // --- recentlyLive helper: only a REAL received reply counts; outbound sends do NOT ---
    ok((await B.recentlyLive(await C('bsEsims').findOne({ _id: S }), c)) === false, 'recentlyLive false with no recent traffic')
    await C('bsMessages').insertOne({ _id: `m_out_${R}`, cid: CID, campaignId: CP, esimId: S, direction: 'out', status: 'sent', sentAt: ago(2 * 60e3) })
    ok((await B.recentlyLive(await C('bsEsims').findOne({ _id: S }), c)) === false, 'recentlyLive stays FALSE on outbound sends alone (sending out is not proof of life)')
    await C('bsMessages').deleteOne({ _id: `m_out_${R}` })
    await C('bsMessages').insertOne({ _id: `m_in_${R}`, cid: CID, campaignId: CP, esimId: S, direction: 'in', status: 'kept', createdAt: ago(1 * 60e3) })
    ok((await B.recentlyLive(await C('bsEsims').findOne({ _id: S }), c)) === true, 'recentlyLive true only after a recent real reply in')

    // --- missed loopback check while actively delivering → NOT paused, miss rolled back, re-check started ---
    process.env.BULK_ESIM_FAKE_CHECKS = 'manual'
    const mkCheck = async (legsOut) => {
      await C('bsTests').deleteMany({ esimId: S, type: 'check' })
      await C('bsEsims').updateOne({ _id: S }, { $set: { health: 'healthy', sendMiss: 0 }, $unset: { suspectAt: '' } })
      await C('bsTests').insertOne({ _id: `t_${R}_${Date.now()}`, esimId: S, peer: T, type: 'check', kind: 'volume', result: 'pending', legs: { out: legsOut, back: false }, at: ago(11 * 60e3) })
    }
    alerts.length = 0; await mkCheck(false); await B.checkTimeouts(c)
    const sLive = await C('bsEsims').findOne({ _id: S })
    ok(sLive.health === 'healthy' && !sLive.suspectAt, 'actively-delivering line stays healthy on a missed check')
    ok((sLive.sendMiss || 0) === 0, 'the false miss is rolled back (sendMiss stays 0)', String(sLive.sendMiss))
    ok(!!(await C('bsTests').findOne({ esimId: S, kind: 'recheck' })), 'a quiet re-check is started')
    ok(recentAlert(/a real reply came in just now/), 'admin told the line is still receiving (kept sending, not paused)')
    ok(!recentAlert(/paused from sending/), 'no scary "paused from sending" alert while delivering')

    // --- same miss with NO recent traffic → suspected + paused + re-check (the genuine-death path) ---
    await C('bsMessages').deleteMany({ esimId: S })
    alerts.length = 0; await mkCheck(false); await B.checkTimeouts(c)
    const sDead = await C('bsEsims').findOne({ _id: S })
    ok(sDead.health === 'suspect' && !!sDead.suspectAt, 'with no live traffic the line IS suspected/paused')
    ok(recentAlert(/a check text didn't arrive/), 'admin gets the pause alert when there is no live traffic')

    // --- confirmed failure (sendMiss>=2) + no fresh sender (both SIMs down) → campaigns on hold reminder ---
    await C('bsEsims').updateOne({ _id: S }, { $set: { health: 'sending_failure', status: 'suspended', sendMiss: 2 } })
    await C('bsEsims').updateOne({ _id: T }, { $set: { health: 'sending_failure', status: 'suspended' } })
    await C('bsMessages').insertOne({ _id: `m_wait_${R}`, cid: CID, campaignId: CP, direction: 'out', status: 'queued', test: false })
    ok((await B.freshSenders(c)).length === 0, 'no fresh line can send after both SIMs fail')
    alerts.length = 0; await B.noSenderRemind(c)
    ok(recentAlert(/Campaign sending on hold/), 'campaigns-on-hold alert fires with a waiting campaign + no sender')
    ok(recentAlert(/swap in a new eSIM/i), 'alert tells admin to add/swap a new eSIM')
    // reminder is rate-limited (no duplicate within spentRemindMin)
    alerts.length = 0; await B.noSenderRemind(c)
    ok(!recentAlert(/Campaign sending on hold/), 'reminder is rate-limited (no immediate duplicate)')

    await B.holdSpent(c) // the worker runs holdSpent every minute too: the hold is stamped
    // --- the test line carries campaigns too: with the service line still down, a healthy tester sends the campaign (both SIMs send) ---
    await C('bsEsims').updateOne({ _id: T }, { $set: { status: 'available', health: 'healthy' } })
    const picked = await B.pickEsim({ cid: CID, campaignId: CP, to: `+1999${R}`, body: 'x' }, c)
    ok(picked && picked._id === T, 'the test line carries the campaign when the service line is down (both SIMs send)', JSON.stringify(picked && { id: picked._id, role: picked.role }))

    // --- hold clears once a fresh service line is back ---
    await C('bsEsims').updateOne({ _id: S }, { $set: { status: 'available', health: 'healthy', sendMiss: 0, campaignSent: 10 }, $unset: { suspectAt: '' } })
    ok((await B.freshSenders(c)).length >= 1, 'service line back as a fresh sender')
    alerts.length = 0; await B.holdSpent(c); await B.noSenderRemind(c)
    ok(!recentAlert(/Campaign sending on hold/), 'no hold reminder once a fresh line can send')
    ok(recentAlert(/sending resumed/i), 'admin gets a "sending resumed — N texts still to go" alert when the hold clears')
    ok(!(await C('bsConfig').findOne({ _id: 'noSenderRemind', at: { $ne: null } })), 'hold reminder stamp cleared when sending resumes')
  } catch (e) { fail++; console.log('❌ threw —', e.stack || e) } finally {
    await C('bsEsims').deleteMany({ _id: { $in: [S, T] } })
    await C('bsTests').deleteMany({ esimId: { $in: [S, T] } })
    await C('bsMessages').deleteMany({ cid: CID })
    await C('bsGwDevices').deleteOne({ _id: DEV }); await C('bsWebhooks').deleteOne({ _id: WH })
    await C('bsConfig').deleteOne({ _id: 'noSenderRemind' })
    if (keep.length) await C('bsEsims').updateMany({ _id: { $in: keep.map(k => k._id) } }, { $set: { status: 'available' } })
    await B.setRoute(prevRoute); delete process.env.BULK_ESIM_FAKE_CHECKS
    console.log(`\n${pass} passed, ${fail} failed`); await cli.close(); process.exit(fail ? 1 : 0)
  }
})()
