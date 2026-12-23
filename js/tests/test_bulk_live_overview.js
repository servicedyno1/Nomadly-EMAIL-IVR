// /bulk is live: shows each phone line's real online state and fires a real delivery check round every time.
// Run: cd /app/js && node tests/test_bulk_live_overview.js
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
  const c = await B.cfg(), route = c.route
  const DEV = `LV${R}`, DEV2 = `LVOFF${R}`, A = `ESIM-LV-A-${R}`, Bl = `ESIM-LV-B-${R}`, Z = `ESIM-LV-Z-${R}`, ids = [A, Bl, Z]
  const keep = await C('bsEsims').find({ status: { $in: ['available', 'in_use', 'active'] }, health: { $in: ['healthy', 'degraded', 'suspect'] }, _id: { $nin: ids } }).project({ _id: 1, health: 1 }).toArray()
  try {
    if (keep.length) await C('bsEsims').updateMany({ _id: { $in: keep.map(k => k._id) } }, { $set: { health: 'lv_parked' } })
    await B.setRoute('phones', 'test')
    await C('bsGwDevices').insertMany([
      { _id: DEV, approved: true, lastSeen: new Date(), lines: [{ subId: 1, number: `+1615559${R}` }, { subId: 2, number: `+1202559${R}` }] },
      { _id: DEV2, approved: true, lastSeen: new Date(Date.now() - 3600000), lines: [{ subId: 1, number: `+1303559${R}` }] },
    ])
    await C('bsEsims').insertMany([
      { _id: A, role: 'tester', status: 'available', health: 'healthy', msisdn: `+1615559${R}`, account: 'phones', iccid: `gw-${DEV}-1`, replacedBy: null, stats: { submitted: 0 }, createdAt: new Date() },
      { _id: Bl, role: 'service', status: 'available', health: 'suspect', msisdn: `+1202559${R}`, account: 'phones', iccid: `gw-${DEV}-2`, replacedBy: null, stats: { submitted: 0 }, createdAt: new Date() },
      { _id: Z, role: 'service', status: 'retired', health: 'dead', msisdn: `+1303559${R}`, account: 'phones', iccid: `gw-${DEV2}-1`, replacedBy: null, stats: { submitted: 0 }, createdAt: new Date() },
    ])
    await C('bsConfig').deleteOne({ _id: 'checkRound' }); alerts.length = 0
    const said = []
    await bot.admin('7778889990', '/bulk', (m) => { said.push(String(m)) })
    ok(said.length === 2, '/bulk answers with the overview and a live-check note', JSON.stringify(said.map(s => s.slice(0, 40))))
    const ov = said[0] || ''
    ok(new RegExp(`${A}.*🟢 phone online`).test(ov) && new RegExp(`${Bl}.*🟢 phone online`).test(ov), 'lines on a phone that checked in just now show online', ov.slice(-400))
    ok(/Live check fired/.test(said[1] || '') && /2\/2/.test(said[1] || ''), 'the live check covers both usable lines', said[1])
    ok((await C('bsTests').countDocuments({ esimId: { $in: [A, Bl] }, type: 'check' })) >= 2, '/bulk really sends a check text per line')
    ok(alerts.some(a => /Line check round · asked by admin/.test(a)), 'the pass/miss result arrives as a follow-up', alerts.join(' | ').slice(0, 300))
    // Offline phone shows offline (make A's phone stale).
    await C('bsGwDevices').updateOne({ _id: DEV }, { $set: { lastSeen: new Date(Date.now() - 3600000) } })
    await C('bsTests').deleteMany({ esimId: { $in: ids } })
    const said2 = []
    await bot.admin('7778889990', '/bulk', (m) => { said2.push(String(m)) })
    ok(new RegExp(`${A}.*🔴 phone offline`).test(said2[0] || ''), 'a phone that stopped checking in shows offline right away', (said2[0] || '').slice(-400))
    ok(said2[0].length < 4096, 'overview stays under the Telegram limit', said2[0].length)
  } catch (e) { fail++; console.log('❌ crashed', e) } finally {
    await C('bsTests').deleteMany({ esimId: { $in: ids } })
    await C('bsEsims').deleteMany({ _id: { $in: ids } })
    await C('bsGwDevices').deleteMany({ _id: { $in: [DEV, DEV2] } })
    await C('bsGwJobs').deleteMany({ deviceId: { $in: [DEV, DEV2] } })
    await C('bsConfig').deleteOne({ _id: 'checkRound' })
    if (keep.length) for (const k of keep) await C('bsEsims').updateOne({ _id: k._id }, { $set: { health: k.health } })
    await B.setRoute(route || 'spenza', 'test')
    console.log(`\n${pass} passed, ${fail} failed`); await cli.close(); process.exit(fail ? 1 : 0)
  }
})()
