// dlrWatch edge cases (testing agent): ESIM-0983-like line over many runs, counts across lines, line that later starts reporting.
// Run: cd /app/js && node tests/test_bulk_dlr_watch_edge.js
process.env.BULK_ESIM_WORKER = 'false'
require('dotenv').config({ path: require('path').join(__dirname, '../../backend/.env') })
const { MongoClient } = require('mongodb')
const B = require('../bulk-esim/core')
let pass = 0, fail = 0
const ok = (c, m, x = '') => { c ? pass++ : fail++; console.log(`${c ? '✅' : '❌'} ${m}${c ? '' : ` — ${x}`}`) }
;(async () => {
  const cli = await MongoClient.connect(process.env.MONGO_URL), db = cli.db(process.env.DB_NAME), alerts = []
  await B.init({ db, log: () => {}, notifyAdmin: (x) => alerts.push(String(x)) })
  const C = (n) => db.collection(n), R = String(Math.floor(Math.random() * 1e6))
  const NO = `TEST_ESIM-0983-${R}`, Y1 = `TEST_ESIM-Y1-${R}`, Y2 = `TEST_ESIM-Y2-${R}`, NEWL = `TEST_ESIM-NEW-${R}`, ids = [NO, Y1, Y2, NEWL]
  const old = new Date(Date.now() - 20 * 60e3), msg = (esimId, extra = {}) => ({ cid: `Nomadly:dlre${R}`, esimId, to: '+12125550199', direction: 'out', status: 'sent', system: false, deliveryStatus: null, sentAt: old, createdAt: old, ...extra })
  try {
    await C('bsEsims').insertMany([{ _id: NO, msisdn: '+16295550000', lastCheckOkAt: new Date(Date.now() - 30 * 60e3) }, { _id: Y1, msisdn: '+16155550001' }, { _id: Y2, msisdn: '+16155550002' }, { _id: NEWL, msisdn: '+16155550003' }])
    await C('bsDlr').updateOne({ _id: `dlre-${R}` }, { $set: { matched: 'x', at: new Date() } }, { upsert: true })
    const hist = { status: 'delivered', deliveryStatus: 'delivered', sentAt: new Date(Date.now() - 2 * 3600e3) }
    await C('bsMessages').insertMany([...Array(5)].map(() => msg(NO)).concat([msg(Y1), msg(Y1), msg(Y1, hist), msg(Y2), msg(Y2, hist)]))
    await B.dlrWatch()
    const late = alerts.filter(a => a.includes('⏱'))
    ok(late.length === 1 && /⏱ 3 text/.test(late[0]) && late[0].includes(Y1) && late[0].includes(Y2), 'late count sums only usual lines (3)', late.join(' | '))
    ok(alerts.filter(a => a.includes(NO)).length === 1, 'ESIM-0983-like line: exactly one explanation for 5 late texts', alerts.join(' | '))
    ok(alerts.some(a => a.includes(NO) && /30m ago/.test(a) && a.includes('+16295550000')), 'explanation shows msisdn + last check time', alerts.join(' | '))
    ok(!!(await C('bsConfig').findOne({ _id: `dlr:never:${NO}` })), 'dedupe key dlr:never:<id> stored in bsConfig')
    ok((await C('bsMessages').countDocuments({ cid: `Nomadly:dlre${R}`, dlrLate: true })) === 8, 'all late texts marked dlrLate')
    // 5 more runs, new late texts each time → still no alert for NO
    alerts.length = 0
    for (let i = 0; i < 5; i++) { await C('bsMessages').insertOne(msg(NO)); await B.dlrWatch() }
    ok(!alerts.some(a => a.includes(NO)), 'no further alerts across 5 runs', alerts.join(' | '))
    // second run without new texts → no alerts at all
    alerts.length = 0; await B.dlrWatch(); ok(alerts.length === 0, 'no alerts when nothing new is late', alerts.join(' | '))
    // the line starts reporting → it's now "usual" and late texts alert again
    await C('bsMessages').insertOne(msg(NO, hist)); await C('bsMessages').insertOne(msg(NO)); alerts.length = 0
    await B.dlrWatch()
    ok(alerts.some(a => /⏱ 1 text/.test(a) && a.includes(NO)), 'line that later gets a report is back in ⏱ alerts', alerts.join(' | '))
    // brand-new line whose first report is merely late is labeled as "never reports" (behaviour note)
    alerts.length = 0; await C('bsMessages').insertOne(msg(NEWL)); await B.dlrWatch()
    console.log(`ℹ️ new line, first text late → alerts: ${alerts.join(' | ') || '(none)'}`)
  } catch (e) { fail++; console.log('❌ crashed', e.stack) } finally {
    await C('bsMessages').deleteMany({ cid: `Nomadly:dlre${R}` }); await C('bsEsims').deleteMany({ _id: { $in: ids } })
    await C('bsDlr').deleteOne({ _id: `dlre-${R}` }); await C('bsConfig').deleteMany({ _id: { $in: ids.map(i => `dlr:never:${i}`) } })
    console.log(`\n${pass} passed, ${fail} failed`); await cli.close(); process.exit(fail ? 1 : 0)
  }
})()
