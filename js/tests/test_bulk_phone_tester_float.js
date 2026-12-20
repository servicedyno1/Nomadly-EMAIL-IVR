// Phones: test role floats to a healthy line when the test line stops passing checks; returns when a line passes again.
// No healthy line at all → ready().comingBack (customers see "coming back soon"); a line returning resumes by itself.
// Run: cd /app/js && node tests/test_bulk_phone_tester_float.js
process.env.WEB_CLOUDIVR_DRY_RUN = 'true'; process.env.BULK_ESIM_WORKER = 'false'; process.env.BULK_ESIM_FAKE_CHECKS = 'manual'
require('dotenv').config({ path: require('path').join(__dirname, '../../backend/.env') })
const { MongoClient } = require('mongodb')
const B = require('../bulk-esim/core')
let pass = 0, fail = 0
const t = (ok, name, extra = '') => { ok ? pass++ : fail++; console.log(`${ok ? '✅' : '❌'} ${name}${ok ? '' : ' ' + extra}`) }
const R = String(1000 + Math.floor(Math.random() * 8999)), A = `+1202556${R}`, Bn = `+1203556${R}`
;(async () => {
  const cli = await MongoClient.connect(process.env.MONGO_URL), db = cli.db(process.env.DB_NAME), alerts = []
  await B.init({ db, log: () => {}, notifyAdmin: (x) => alerts.push(x) }); delete process.env.BULK_ESIM_WORKER
  const C = (n) => db.collection(n), G = B.gateway, E = C('bsEsims')
  const prevRoute = (await C('bsConfig').findOne({ _id: 'route' }))?.value || 'spenza'
  // Park any other phone lines / devices so only this test's lines count.
  const others = (await E.find({ account: { $in: [G.ID, null] } }).project({ _id: 1, status: 1 }).toArray())
  await E.updateMany({ _id: { $in: others.map(x => x._id) } }, { $set: { status: 'parked_test' } })
  const otherDevs = (await C('bsGwDevices').find({ approved: true }).project({ _id: 1 }).toArray()).map(x => x._id)
  await C('bsGwDevices').updateMany({ _id: { $in: otherDevs } }, { $set: { approved: false } })
  let dev
  try {
    await B.setRoute('phones')
    const reg = await G.http.register({ body: { hwId: `floattest${R}${Date.now()}`, model: 'Pixel 7' } }); dev = reg.body.deviceId
    await G.setDevice(dev, { approved: true })
    await G.http.heartbeat({ headers: { authorization: `Bearer ${reg.body.token}` }, body: { lines: [{ subId: 3, slot: 0, number: A, carrier: 'KPN' }, { subId: 2, slot: 1, number: Bn, carrier: 'vodafone NL' }], appVersion: '1.7', versionCode: 8 } })
    await B.syncInventory(G.ID)
    const line = (num) => E.findOne({ msisdn: num, iccid: new RegExp(`^gw-${dev}-`) })
    const a = await line(A), b = await line(Bn)
    t(!!a && !!b, 'both phone lines synced')
    await E.updateOne({ _id: a._id }, { $set: { role: 'tester', status: 'available', health: 'healthy' } })
    await E.updateOne({ _id: b._id }, { $set: { role: 'service', status: 'available', health: 'healthy' } })
    t((await B.reconcilePhoneTester(await B.cfg())) === null, 'healthy test line → nothing moves')

    // Test line stops passing checks → role moves to the other healthy line.
    await E.updateOne({ _id: a._id }, { $set: { health: 'sending_failure' } })
    let n = alerts.length
    const moved = await B.reconcilePhoneTester(await B.cfg())
    t(moved && moved._id === b._id && (await line(Bn)).role === 'tester' && (await line(A)).role === 'service', 'test line failed → test role moved to the next healthy line', JSON.stringify({ a: (await line(A)).role, b: (await line(Bn)).role }))
    t(/Test line moved to/.test(alerts.slice(n).join('\n')), 'admin told the test line moved')
    let r = await B.ready()
    t(r.test === true && r.one === true && !r.comingBack, 'testing + single texts stay ON on the new test line', JSON.stringify(r))

    // Every line down → no test line, customers told it is coming back.
    await E.updateOne({ _id: b._id }, { $set: { health: 'sending_failure' } })
    t((await B.reconcilePhoneTester(await B.cfg())) === null, 'no healthy line left → nothing to move to')
    r = await B.ready()
    t(r.one === false && r.test === false && r.comingBack === true, 'no lines delivering → buttons show "coming back soon"', JSON.stringify(r))

    // The old line passes its checks again → becomes the test line automatically, sending resumes by itself.
    await E.updateOne({ _id: a._id }, { $set: { health: 'healthy', status: 'available' } })
    const back = await B.reconcilePhoneTester(await B.cfg())
    t(back && back._id === a._id && (await line(A)).role === 'tester' && (await line(Bn)).role === 'service', 'returning line becomes the test line again', JSON.stringify({ a: (await line(A)).role, b: (await line(Bn)).role }))
    r = await B.ready()
    t(r.one === true && r.test === true && !r.comingBack, 'line returned → buttons work again, no "coming back" message', JSON.stringify(r))

    // Phone not approved/removed → it is a real "off", not a brief outage.
    await E.updateOne({ _id: a._id }, { $set: { health: 'sending_failure' } })
    await G.setDevice(dev, { approved: false })
    r = await B.ready()
    t(r.one === false && !r.comingBack, 'no approved phone at all → plain "off", not "coming back"', JSON.stringify(r))
  } catch (e) { fail++; console.log('❌ crashed', e.stack) } finally {
    await B.setRoute(prevRoute).catch(() => {})
    for (const o of others) await E.updateOne({ _id: o._id }, { $set: { status: o.status } })
    await C('bsGwDevices').updateMany({ _id: { $in: otherDevs } }, { $set: { approved: true } })
    if (dev) { await C('bsGwDevices').deleteOne({ _id: dev }); const ids = (await E.find({ iccid: new RegExp(`^gw-${dev}-`) }).toArray()).map(x => x._id); await E.deleteMany({ _id: { $in: ids } }); await C('bsTests').deleteMany({ esimId: { $in: ids } }) }
    console.log(`\n${pass} passed, ${fail} failed`); await cli.close(); process.exit(fail ? 1 : 0)
  }
})()
