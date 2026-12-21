// dlrWatch: a line whose carrier never returns delivery reports gets ONE explanation, not an alert per text;
// lines that normally get reports still alert when a report is late.
// Run: cd /app/js && node tests/test_bulk_dlr_watch.js
process.env.BULK_ESIM_WORKER = 'false'
require('dotenv').config({ path: require('path').join(__dirname, '../../backend/.env') })
const { MongoClient } = require('mongodb')
const B = require('../bulk-esim/core')
let pass = 0, fail = 0
const ok = (c, m, x = '') => { c ? pass++ : fail++; console.log(`${c ? '✅' : '❌'} ${m}${c ? '' : ` — ${x}`}`) }
;(async () => {
  const cli = await MongoClient.connect(process.env.MONGO_URL), db = cli.db(process.env.DB_NAME), alerts = []
  await B.init({ db, log: () => {}, notifyAdmin: (x) => alerts.push(String(x)) })
  const C = (n) => db.collection(n), R = String(Math.floor(Math.random() * 1e6)), NO = `ESIM-DLRN-${R}`, YES = `ESIM-DLRY-${R}`, ids = [NO, YES]
  const old = new Date(Date.now() - 20 * 60e3), msg = (esimId, extra = {}) => ({ cid: `Nomadly:dlr${R}`, esimId, to: '+12125550100', direction: 'out', status: 'sent', system: false, deliveryStatus: null, sentAt: old, createdAt: old, ...extra })
  try {
    await C('bsEsims').insertMany([{ _id: NO, msisdn: '+16292430000', lastCheckOkAt: new Date() }, { _id: YES, msisdn: '+16152390000' }])
    await C('bsDlr').updateOne({ _id: `dlr-${R}` }, { $set: { matched: 'x', at: new Date() } }, { upsert: true })
    await C('bsMessages').insertMany([msg(NO), msg(NO), msg(NO), msg(NO), msg(NO), msg(YES), msg(YES, { status: 'delivered', deliveryStatus: 'delivered', sentAt: new Date(Date.now() - 3 * 3600e3) })])
    await B.dlrWatch()
    ok(alerts.filter(a => a.includes(NO) && /does not send delivery reports/.test(a)).length === 1, 'never-reporting line gets one explanation', alerts.join(' | '))
    ok(!alerts.some(a => /⏱/.test(a) && a.includes(NO)), 'never-reporting line is not in the late-report alert', alerts.join(' | '))
    ok(alerts.some(a => /⏱ 1 text/.test(a) && a.includes(YES)), 'line that normally gets reports still alerts', alerts.join(' | '))
    alerts.length = 0
    await C('bsMessages').insertOne(msg(NO))
    await B.dlrWatch()
    ok(!alerts.some(a => a.includes(NO)), 'no repeat alerts for the never-reporting line', alerts.join(' | '))
  } catch (e) { fail++; console.log('❌ crashed', e.stack) } finally {
    await C('bsMessages').deleteMany({ cid: `Nomadly:dlr${R}` }); await C('bsEsims').deleteMany({ _id: { $in: ids } })
    await C('bsDlr').deleteOne({ _id: `dlr-${R}` }); await C('bsConfig').deleteMany({ _id: { $in: ids.map(i => `dlr:never:${i}`) } })
    console.log(`\n${pass} passed, ${fail} failed`); await cli.close(); process.exit(fail ? 1 : 0)
  }
})()
