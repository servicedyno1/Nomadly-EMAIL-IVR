// Check rounds: all lines are delivery-checked together and the admin gets ONE combined result; customer opening BulkSMS
// starts a round; lines without delivery reports get the 10-text canary.
// Run: cd /app/js && node tests/test_bulk_check_round.js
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
  const T = `ESIM-RD-T-${R}`, S = `ESIM-RD-S-${R}`, ids = [T, S]
  const stale = new Date(Date.now() - 5 * 3600e3)
  const keep = await C('bsEsims').find({ status: { $in: ['available', 'in_use', 'active'] }, health: 'healthy', _id: { $nin: ids } }).project({ _id: 1, health: 1 }).toArray()
  try {
    // Isolate: park other local lines so the round only covers ours.
    if (keep.length) await C('bsEsims').updateMany({ _id: { $in: keep.map(k => k._id) } }, { $set: { health: 'rd_parked' } })
    await C('bsEsims').insertMany([
      { _id: T, role: 'tester', status: 'available', health: 'healthy', msisdn: `+1615557${R}`, account: acc, iccid: `rd-${R}-t`, replacedBy: null, lastCheckOkAt: stale, stats: { submitted: 0 }, checkedSubmitted: 0 },
      { _id: S, role: 'service', status: 'available', health: 'healthy', msisdn: `+1202557${R}`, account: acc, iccid: `rd-${R}-s`, replacedBy: null, lastCheckOkAt: new Date(), stats: { submitted: 0 }, checkedSubmitted: 0 },
    ])
    ok(c.testEveryHours === 3, 'full rounds run every 3 hours by default', String(c.testEveryHours))

    // Scheduled: one line due → both lines checked together, one combined message, no per-check alerts.
    await C('bsConfig').deleteOne({ _id: 'checkRound' }); alerts.length = 0
    await B.dueCheck(await C('bsEsims').findOne({ _id: T }), c)
    const rd = await C('bsConfig').findOne({ _id: 'checkRound' })
    const tests = await C('bsTests').find({ round: rd?.id }).toArray()
    ok(tests.length === 2 && ids.every(i => tests.some(t => t.esimId === i)), 'a due line starts a round that checks EVERY line (fresh ones too)', JSON.stringify(tests.map(t => t.esimId)))
    const combined = alerts.filter(a => /Line check round/.test(a))
    ok(combined.length === 1 && combined[0].includes(T) && combined[0].includes(S) && /2\/2 passed/.test(combined[0]) && /every 3h/.test(combined[0]), 'admin gets ONE combined round result', alerts.join(' | '))
    ok(!alerts.some(a => /Check passed/.test(a)), 'no separate per-check messages for round checks', alerts.join(' | '))
    ok(/2\/2 lines ready to send/.test(combined[0] || ''), 'round result says how many lines are ready (for planning)', combined[0])

    // A second round right away is refused (no churn).
    alerts.length = 0
    ok(!(await B.checkRound(c, 'scheduled')), 'no second round within 10 min')

    // Customer opens BulkSMS while the test line is stale → full round (both lines).
    await C('bsConfig').updateOne({ _id: 'checkRound' }, { $set: { at: new Date(Date.now() - 4 * 3600e3) } })
    await C('bsEsims').updateOne({ _id: T }, { $set: { lastCheckOkAt: stale } }); alerts.length = 0
    await B.warmUp({ roles: 'tester' })
    const cr = alerts.find(a => /Line check round/.test(a))
    ok(cr && /customer opened BulkSMS/.test(cr) && cr.includes(S), 'customer opening BulkSMS starts a full round for all lines', alerts.join(' | '))

    // A missed check inside a round is shown in the combined result.
    process.env.BULK_ESIM_FAKE_CHECKS = 'manual'
    await C('bsConfig').updateOne({ _id: 'checkRound' }, { $set: { at: new Date(Date.now() - 4 * 3600e3) } })
    const r3 = await B.checkRound(c, 'scheduled')
    await C('bsTests').updateMany({ round: r3.id }, { $set: { at: new Date(Date.now() - 15 * 60e3) } })
    await C('bsTests').updateOne({ round: r3.id, esimId: T }, { $set: { result: 'passed', at2: new Date(Date.now() - 14 * 60e3) } })
    await C('bsWebhooks').insertOne({ _id: `rd-wh-${R}`, at: new Date() })
    await C('bsConfig').updateOne({ _id: 'checkRound' }, { $set: { at: new Date(Date.now() - 15 * 60e3) } }); alerts.length = 0
    await B.checkTimeouts(c); await B.finishRound()
    const mr = alerts.find(a => /Line check round/.test(a))
    ok(mr && /1\/2 passed/.test(mr) && new RegExp(`⚠️ ${S}.*missed`).test(mr) && /1\/2 lines ready/.test(mr), 'a missed check shows in the round result with the ready count', alerts.join(' | '))
    delete process.env.BULK_ESIM_FAKE_CHECKS
    await C('bsWebhooks').deleteOne({ _id: `rd-wh-${R}` })

    // No-delivery-report line: volume canary after 10 texts instead of 50.
    await C('bsTests').deleteMany({ esimId: { $in: ids } })
    await C('bsEsims').updateOne({ _id: S }, { $set: { health: 'healthy', noDlr: true, stats: { submitted: 12 }, checkedSubmitted: 0, lastCheckOkAt: new Date() } })
    await B.volumeChecks(c)
    ok(!!(await C('bsTests').findOne({ esimId: S, kind: 'volume' })), 'line without delivery reports is checked after 10 texts')
    await C('bsTests').deleteMany({ esimId: { $in: ids } })
    await C('bsEsims').updateOne({ _id: S }, { $unset: { noDlr: '' } })
    await B.volumeChecks(c)
    ok(!(await C('bsTests').findOne({ esimId: S, kind: 'volume' })), 'normal line still waits for 50 texts')
  } catch (e) { fail++; console.log('❌ crashed', e.stack) } finally {
    if (keep.length) for (const k of keep) await C('bsEsims').updateOne({ _id: k._id }, { $set: { health: k.health } })
    await C('bsEsims').deleteMany({ _id: { $in: ids } }); await C('bsTests').deleteMany({ esimId: { $in: ids } })
    await C('bsMessages').deleteMany({ esimId: { $in: ids }, system: true }); await C('bsConfig').deleteOne({ _id: 'checkRound' })
    console.log(`\n${pass} passed, ${fail} failed`); await cli.close(); process.exit(fail ? 1 : 0)
  }
})()
