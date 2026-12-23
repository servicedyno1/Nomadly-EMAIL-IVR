// Edge cases for check rounds (T1 review): concurrent guard, busy/no_peer rows, wait-until-done, report-once,
// webhook-completed round, non-round checks still alert, warmUp fresh tester → no round, DLR clears noDlr.
// Run: cd /app/js && node tests/test_bulk_check_round_edge.js
process.env.BULK_ESIM_WORKER = 'false'
require('dotenv').config({ path: require('path').join(__dirname, '../../backend/.env') })
const { MongoClient } = require('mongodb')
const B = require('../bulk-esim/core')
let pass = 0, fail = 0
const ok = (c, m, x = '') => { c ? pass++ : fail++; console.log(`${c ? '✅' : '❌'} ${m}${c ? '' : ` — ${x}`}`) }
;(async () => {
  const cli = await MongoClient.connect(process.env.MONGO_URL), db = cli.db(process.env.DB_NAME), alerts = []
  await B.init({ db, log: () => {}, notifyAdmin: (x) => alerts.push(String(x)) })
  await B.setConfig({ birdCheckNumber: '' }, 'test') // these flows test SIM-to-SIM checks (Bird receiver off)
  const C = (n) => db.collection(n), R = String(1000 + Math.floor(Math.random() * 8999))
  const c = await B.cfg(), acc = c.accounts?.[0]?.id || 'spenza1'
  const T = `TEST_RE-T-${R}`, S = `TEST_RE-S-${R}`, S2 = `TEST_RE-S2-${R}`, ids = [T, S, S2]
  const stale = new Date(Date.now() - 5 * 3600e3)
  const keep = await C('bsEsims').find({ health: { $in: ['healthy', 'unknown'] }, _id: { $nin: ids } }).project({ _id: 1, health: 1 }).toArray()
  const mons = await C('bsEsims').find({ role: 'monitor', _id: { $nin: ids } }).project({ _id: 1, role: 1 }).toArray() // a leftover monitor in the shared dev DB would be the peer
  const prevRound = await C('bsConfig').findOne({ _id: 'checkRound' })
  const rounds = () => alerts.filter(a => /Line check round/.test(a))
  const reopen = () => C('bsConfig').updateOne({ _id: 'checkRound' }, { $set: { at: new Date(Date.now() - 4 * 3600e3) } })
  const line = (id, role, num, extra = {}) => ({ _id: id, role, status: 'available', health: 'healthy', msisdn: `+1${num}557${R}`, account: acc, iccid: `re-${R}-${id}`, replacedBy: null, lastCheckOkAt: stale, stats: { submitted: 0 }, checkedSubmitted: 0, ...extra })
  try {
    if (keep.length) await C('bsEsims').updateMany({ _id: { $in: keep.map(k => k._id) } }, { $set: { health: 're_parked' } })
    if (mons.length) await C('bsEsims').updateMany({ _id: { $in: mons.map(k => k._id) } }, { $set: { role: 're_parked_monitor' } })
    await C('bsEsims').insertMany([line(T, 'tester', '615'), line(S, 'service', '629')])

    // 1) Concurrent rounds with no guard doc → exactly one starts.
    await C('bsConfig').deleteOne({ _id: 'checkRound' }); alerts.length = 0
    const res = await Promise.all([B.checkRound(c, 'scheduled'), B.checkRound(c, 'scheduled'), B.checkRound(c, 'customer')])
    const started = res.filter(Boolean)
    ok(started.length === 1, 'parallel checkRound calls → only ONE round starts', JSON.stringify(res))
    ok(rounds().length === 1, 'parallel calls → only ONE combined admin message', String(rounds().length))
    const rid = started[0]?.id
    ok((await C('bsTests').countDocuments({ round: rid })) === 2, 'round tagged tests created for both lines')

    // 2) finishRound called again after done → no repeat.
    alerts.length = 0; await B.finishRound(); await B.finishRound()
    ok(rounds().length === 0, 'finished round is reported only once')

    // 3) Busy line: a pending non-round check already running → row says already mid-check, other line in round.
    process.env.BULK_ESIM_FAKE_CHECKS = 'manual'
    await C('bsTests').insertOne({ esimId: S, peer: T, type: 'check', kind: 'spike', code: 'abcdef', legs: { out: false, back: false }, result: 'pending', at: new Date() })
    await reopen(); alerts.length = 0
    const r3 = await B.checkRound(c, 'scheduled')
    const t3 = await C('bsTests').find({ round: r3?.id }).toArray()
    ok(t3.length === 1 && t3[0].esimId === T, 'busy line is not double-checked; free line is in the round', JSON.stringify(t3.map(t => t.esimId)))
    ok(rounds().length === 0, 'round with a pending check is NOT reported yet (waits)', rounds().join('|'))
    alerts.length = 0; await B.finishRound()
    ok(rounds().length === 0, 'finishRound while still pending and <12 min → still waits')

    // 4) Return leg arrives via webhook → the round completes at once (no 12-min wait).
    const tt = t3[0]; const tl = await C('bsEsims').findOne({ _id: T }), sl = await C('bsEsims').findOne({ _id: S })
    await C('bsTests').updateOne({ _id: tt._id }, { $set: { 'legs.out': true } })
    alerts.length = 0
    await B.onWebhook('x', {}, { Message_ID: `re-wh-${R}`, From: sl.msisdn, Owner: tl.msisdn, Message_Body: `Thanks, received! ${tt.code}` })
    const done = await C('bsTests').findOne({ _id: tt._id })
    ok(done?.result === 'passed', 'webhook return leg passes the round check', done?.result)
    const wr = rounds()[0] || ''
    ok(/1\/2 passed/.test(wr) && new RegExp(`${S}.*already mid-check`).test(wr) && !alerts.some(a => /Check passed/.test(a)), 'round completes on the last reply: busy row shown, no per-check alert', alerts.join(' | '))
    await C('bsTests').deleteMany({ esimId: { $in: ids } })

    // 5) Pending still after 12 min (timeouts not yet applied) → "no answer yet" row.
    await reopen(); alerts.length = 0
    const r5 = await B.checkRound(c, 'scheduled')
    await C('bsConfig').updateOne({ _id: 'checkRound' }, { $set: { at: new Date(Date.now() - 13 * 60e3) } })
    await B.finishRound()
    ok(/no answer yet after 12 min/.test(rounds()[0] || ''), 'pending after 12 min reported as "no answer yet"', rounds().join('|'))
    await C('bsTests').deleteMany({ round: r5?.id })
    delete process.env.BULK_ESIM_FAKE_CHECKS

    // 6) Non-round check still alerts individually.
    alerts.length = 0
    await B.startCheck(await C('bsEsims').findOne({ _id: S }), 'spike')
    ok(alerts.some(a => /Check passed/.test(a) && a.includes(S)), 'non-round (spike) check still sends its own alert', alerts.join(' | '))
    await C('bsTests').deleteMany({ esimId: { $in: ids } })

    // 7) warmUp tester with a fresh tester → no round.
    await C('bsEsims').updateMany({ _id: { $in: ids } }, { $set: { lastCheckOkAt: new Date() } })
    await reopen(); alerts.length = 0
    const n7 = await B.warmUp({ roles: 'tester' })
    ok(n7 === 0 && rounds().length === 0, 'customer opens BulkSMS with a fresh tester → no round', `${n7} ${rounds().length}`)

    // 8) Lone line (no peer) → no_peer row; then dueCheck after the gap starts yet another round (spam check).
    await C('bsEsims').updateOne({ _id: S }, { $set: { health: 're_parked' } })
    await C('bsEsims').updateOne({ _id: T }, { $set: { lastCheckOkAt: stale } })
    await reopen(); alerts.length = 0
    await B.dueCheck(await C('bsEsims').findOne({ _id: T }), c)
    ok(/no other line to check against/.test(rounds()[0] || ''), 'lone line shows "no other line" in the round', rounds().join('|'))
    await reopen(); alerts.length = 0
    await B.dueCheck(await C('bsEsims').findOne({ _id: T }), c)
    console.log(`ℹ️ lone stale line, dueCheck 10+ min later → ${rounds().length} more round message(s) (repeats every health pass while unresolved)`)
    await C('bsEsims').updateOne({ _id: S }, { $set: { health: 'healthy' } })

    // 9) A delivery report clears noDlr.
    await C('bsEsims').updateOne({ _id: S }, { $set: { noDlr: true } })
    const pid = `re-pid-${R}`
    await C('bsMessages').insertOne({ _id: `re-m-${R}`, providerId: pid, esimId: S, direction: 'out', status: 'sent', to: '+12025550111', sentAt: new Date(), deliveryStatus: null, history: [] })
    await B.recordStatus(JSON.stringify({ pid, R }), { messageId: pid, status: 'delivered' })
    ok(!(await C('bsEsims').findOne({ _id: S })).noDlr, 'delivery report clears the noDlr flag')
    await C('bsMessages').deleteOne({ _id: `re-m-${R}` })
  } catch (e) { fail++; console.log('❌ crashed', e.stack) } finally {
    delete process.env.BULK_ESIM_FAKE_CHECKS
    if (keep.length) for (const k of keep) await C('bsEsims').updateOne({ _id: k._id }, { $set: { health: k.health } })
    if (mons.length) await C('bsEsims').updateMany({ _id: { $in: mons.map(k => k._id) } }, { $set: { role: 'monitor' } })
    await C('bsEsims').deleteMany({ _id: { $in: ids } }); await C('bsTests').deleteMany({ esimId: { $in: ids } })
    await C('bsMessages').deleteMany({ esimId: { $in: ids } }); await C('bsWebhooks').deleteOne({ _id: `re-wh-${R}` })
    await C('bsConfig').deleteOne({ _id: 'checkRound' }); if (prevRound) await C('bsConfig').insertOne(prevRound)
    console.log(`\n${pass} passed, ${fail} failed`); await cli.close(); process.exit(fail ? 1 : 0)
  }
})()
