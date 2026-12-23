// Admin-triggered line check (/bulkcheck): the admin can run a delivery check on every line at will — suspect lines included,
// no waiting for the normal round spacing — and gets the combined pass/miss result.
// Run: cd /app/js && node tests/test_bulk_admin_check.js
process.env.BULK_ESIM_WORKER = 'false'
require('dotenv').config({ path: require('path').join(__dirname, '../../backend/.env') })
const { MongoClient } = require('mongodb')
const B = require('../bulk-esim/core')
const bot = require('../bulk-esim/bot')
let pass = 0, fail = 0
const ok = (c, m, x = '') => { c ? pass++ : fail++; console.log(`${c ? '✅' : '❌'} ${m}${c ? '' : ` — ${x}`}`) }
;(async () => {
  const cli = await MongoClient.connect(process.env.MONGO_URL), db = cli.db(process.env.DB_NAME), alerts = []
  await B.init({ db, log: () => {}, notifyAdmin: (x) => alerts.push(String(x)) })
  await B.setConfig({ birdCheckNumber: '' }, 'test') // these flows test SIM-to-SIM checks (Bird receiver off)
  const C = (n) => db.collection(n), R = String(1000 + Math.floor(Math.random() * 8999))
  const c = await B.cfg(), acc = c.accounts?.[0]?.id || 'spenza1'
  const A = `ESIM-AC-A-${R}`, Bl = `ESIM-AC-B-${R}`, ids = [A, Bl]
  const keep = await C('bsEsims').find({ status: { $in: ['available', 'in_use', 'active'] }, health: { $in: ['healthy', 'degraded', 'suspect'] }, _id: { $nin: ids } }).project({ _id: 1, health: 1 }).toArray()
  try {
    if (keep.length) await C('bsEsims').updateMany({ _id: { $in: keep.map(k => k._id) } }, { $set: { health: 'ac_parked' } })
    await C('bsEsims').insertMany([
      { _id: A, role: 'tester', status: 'available', health: 'healthy', msisdn: `+1615558${R}`, account: acc, iccid: `ac-${R}-a`, replacedBy: null, lastCheckOkAt: new Date(), stats: { submitted: 0 }, checkedSubmitted: 0 },
      { _id: Bl, role: 'service', status: 'available', health: 'suspect', msisdn: `+1202558${R}`, account: acc, iccid: `ac-${R}-b`, replacedBy: null, lastCheckOkAt: new Date(), stats: { submitted: 0 }, checkedSubmitted: 0 },
    ])

    // 1. /bulkcheck is listed for the admin.
    ok(bot.ADMIN_COMMANDS.some(x => x.command === 'bulkcheck'), 'the bot offers /bulkcheck to the admin')

    // 2. An admin round checks every usable line, suspect ones too (a scheduled round skips suspects).
    await C('bsConfig').deleteOne({ _id: 'checkRound' }); alerts.length = 0
    const r = await B.checkRound(c, 'admin')
    ok(r && r.lines === 2 && r.started === 2, 'admin check covers every line, suspect included', JSON.stringify(r))
    const tests = await C('bsTests').find({ round: r.id }).toArray()
    ok(tests.length === 2 && ids.every(i => tests.some(t => t.esimId === i)), 'one check per line in the admin round', JSON.stringify(tests.map(t => t.esimId)))
    const combined = alerts.filter(a => /Line check round/.test(a))
    ok(combined.length === 1 && /asked by admin/.test(combined[0]), 'the combined result says the admin asked for it', alerts.join(' | '))
    ok(combined[0].includes(A) && combined[0].includes(Bl) && /2\/2 passed/.test(combined[0]), 'every line reports pass or miss', combined[0])

    // 3. The admin can run it again right away — no 10-min spacing.
    await C('bsTests').deleteMany({ esimId: { $in: ids } }); alerts.length = 0
    const again = await B.checkRound(c, 'admin')
    ok(again && again.started === 2, 'a second admin check runs immediately', JSON.stringify(again))
    ok(!(await B.checkRound(c, 'scheduled')), 'the scheduled round still respects its spacing')

    // 4. The bot command answers the admin with what was started.
    await C('bsTests').deleteMany({ esimId: { $in: ids } }); alerts.length = 0
    let said = ''
    await bot.admin('7778889990', '/bulkcheck', (m) => { said += m })
    ok(/Line check started/.test(said) && /2\/2/.test(said), '/bulkcheck tells the admin the check is running', said)
    ok((await C('bsTests').countDocuments({ esimId: { $in: ids }, type: 'check' })) === 2, '/bulkcheck really starts the checks', said)

    // 5. Suspect-only pool: the suspect line can still be checked against the other suspect line.
    await C('bsTests').deleteMany({ esimId: { $in: ids } })
    await C('bsEsims').updateMany({ _id: { $in: ids } }, { $set: { health: 'suspect' } })
    await C('bsConfig').deleteOne({ _id: 'checkRound' }); alerts.length = 0
    const sus = await B.checkRound(c, 'admin')
    ok(sus && sus.started === 2 && !Object.keys(sus.skipped || {}).length, 'with every line suspect the admin check still runs (no no_peer dead end)', JSON.stringify(sus))

    // 6. Nothing usable → the admin is told, no round is written.
    await C('bsEsims').updateMany({ _id: { $in: ids } }, { $set: { status: 'retired' } })
    await C('bsConfig').deleteOne({ _id: 'checkRound' })
    ok((await B.checkRound(c, 'admin')) === null, 'no usable line → no round')
    said = ''
    await bot.admin('7778889990', '/bulkcheck', (m) => { said += m })
    ok(/nothing can be checked/.test(said), '/bulkcheck explains when there is no line to check', said)
  } catch (e) { fail++; console.log('❌ crashed', e.stack) } finally {
    if (keep.length) for (const k of keep) await C('bsEsims').updateOne({ _id: k._id }, { $set: { health: k.health } })
    await C('bsEsims').deleteMany({ _id: { $in: ids } }); await C('bsTests').deleteMany({ esimId: { $in: ids } })
    await C('bsMessages').deleteMany({ esimId: { $in: ids }, system: true }); await C('bsConfig').deleteOne({ _id: 'checkRound' })
    console.log(`\n${pass} passed, ${fail} failed`); await cli.close(); process.exit(fail ? 1 : 0)
  }
})()
