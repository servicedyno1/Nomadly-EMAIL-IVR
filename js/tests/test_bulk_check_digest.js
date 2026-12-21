// Every line (test + service) is delivery-checked before use, during sending and periodically WHILE IDLE, so no dead SIM
// waits unchecked; and the admin gets a periodic digest of the check results (passes included), not only failures.
// Run: cd /app/js && node tests/test_bulk_check_digest.js
process.env.BULK_ESIM_WORKER = 'false'
require('dotenv').config({ path: require('path').join(__dirname, '../../backend/.env') })
const { MongoClient } = require('mongodb')
const B = require('../bulk-esim/core')
let pass = 0, fail = 0
const ok = (c, m, x = '') => { c ? pass++ : fail++; console.log(`${c ? '✅' : '❌'} ${m}${c ? '' : ` — ${x}`}`) }
;(async () => {
  const cli = await MongoClient.connect(process.env.MONGO_URL), db = cli.db(process.env.DB_NAME), alerts = []
  await B.init({ db, log: () => {}, notifyAdmin: (x) => alerts.push(String(x)) }); delete process.env.BULK_ESIM_WORKER
  const C = (n) => db.collection(n)
  const R = String(5000 + Math.floor(Math.random() * 4999)), ids = [`ESIM-CD-T-${R}`, `ESIM-CD-S-${R}`]
  const prevRoute = (await C('bsConfig').findOne({ _id: 'route' }))?.value || 'spenza'
  const started = []
  try {
    const c0 = await B.cfg() // default route (spenza, simulated provider)
    const acc = c0.accounts?.[0]?.id || 'spenza1'
    const peerId = `ESIM-CD-P-${R}`
    await C('bsEsims').deleteMany({ _id: { $in: [...ids, peerId] } })
    await C('bsTests').deleteMany({ esimId: { $in: [...ids, peerId] } })
    // A healthy peer so the delivery check has a partner to text.
    await C('bsEsims').insertOne({ _id: peerId, role: 'monitor', status: 'available', health: 'healthy', msisdn: `+1305556${R}`, account: acc, iccid: `cd-${R}-p`, replacedBy: null })

    // --- dueCheck: an IDLE service line (no traffic since last pass) is now still re-checked when stale ---
    const idle = { _id: ids[1], role: 'service', status: 'available', health: 'healthy', msisdn: `+1202556${R}`, account: acc, iccid: `cd-${R}-s`, stats: { submitted: 10 }, checkedSubmitted: 10, lastCheckOkAt: new Date(Date.now() - 48 * 3600e3) }
    await C('bsEsims').insertOne({ ...idle, replacedBy: null })
    await C('bsConfig').deleteOne({ _id: 'checkRound' })
    await B.dueCheck(idle, c0)
    const idleChk = await C('bsTests').findOne({ esimId: ids[1], type: 'check', round: { $exists: true } })
    ok(!!idleChk, 'idle service line (0 traffic) is periodically delivery-checked (in a full check round)')

    await C('bsTests').deleteMany({ esimId: ids[1] })
    await B.dueCheck({ ...idle, lastCheckOkAt: new Date() }, c0)
    ok(!(await C('bsTests').findOne({ esimId: ids[1], type: 'check' })), 'a line checked recently is not re-checked yet (no churn)')

    await C('bsTests').deleteMany({ esimId: ids[1] })
    await B.dueCheck({ ...idle, stats: { submitted: 60 }, checkedSubmitted: 10, lastCheckOkAt: new Date() }, c0)
    ok(!!(await C('bsTests').findOne({ esimId: ids[1], type: 'check', kind: 'volume' })), 'a line past checkEveryTexts is checked during sending (kind=volume)')
    await C('bsEsims').deleteMany({ _id: { $in: [...ids, peerId] } }); await C('bsTests').deleteMany({ esimId: { $in: [...ids, peerId] } })

    // --- checkDigest: lists each line with pass/miss counts and tells the admin everything passed ---
    await B.setRoute('phones')
    const c = await B.cfg()
    const now = new Date()
    await C('bsEsims').deleteMany({ _id: { $in: ids } })
    await C('bsEsims').insertMany([
      { _id: ids[0], role: 'tester', status: 'available', health: 'healthy', msisdn: `+1615556${R}`, account: B.gateway.ID, iccid: `gw-cd-${R}-0`, replacedBy: null },
      { _id: ids[1], role: 'service', status: 'available', health: 'healthy', msisdn: `+1202556${R}`, account: B.gateway.ID, iccid: `gw-cd-${R}-1`, replacedBy: null },
    ])
    await C('bsTests').deleteMany({ esimId: { $in: ids } })
    await C('bsTests').insertMany([
      { esimId: ids[0], type: 'check', kind: 'periodic', result: 'passed', at: now },
      { esimId: ids[0], type: 'check', kind: 'idle', result: 'passed', at: now },
      { esimId: ids[1], type: 'check', kind: 'idle', result: 'passed', at: now },
    ])
    await C('bsConfig').deleteOne({ _id: 'checkDigest' })
    alerts.length = 0
    await B.checkDigest(c) // first run: no prior marker → fires
    const d1 = alerts.find(a => a.includes('Line check digest'))
    ok(!!d1, 'admin receives a periodic check digest')
    ok(d1 && d1.includes(ids[0]) && d1.includes(ids[1]) && /tester/.test(d1) && /service/.test(d1), 'digest lists every line with its role (test + service)', d1)
    ok(d1 && /All \d+ delivery check/.test(d1) && /passed/.test(d1), 'digest reports the passing results, not just failures', d1)
    ok((await C('bsConfig').findOne({ _id: 'checkDigest' }))?.at, 'digest marks its run time')

    alerts.length = 0
    await B.checkDigest(c) // second run immediately → not due yet
    ok(!alerts.some(a => a.includes('Line check digest')), 'digest does not repeat before checkDigestHours elapses')

    // A missed check in the window shows as a warning with the counts.
    await C('bsConfig').updateOne({ _id: 'checkDigest' }, { $set: { at: new Date(Date.now() - 48 * 3600e3) } })
    await C('bsTests').insertOne({ esimId: ids[1], type: 'check', kind: 'periodic', result: 'no_delivery', at: new Date() })
    alerts.length = 0
    await B.checkDigest(c)
    const d2 = alerts.find(a => a.includes('Line check digest'))
    ok(d2 && /missed check/.test(d2) && d2.includes('⚠️'), 'a missed check is surfaced in the digest with a warning', d2)

    // Long fleets: the digest is split so no Telegram message exceeds 4096 chars.
    const many = Array.from({ length: 60 }, (_, i) => ({ _id: `ESIM-CD-M${i}-${R}`, role: 'service', status: 'available', health: 'healthy', msisdn: `+1202557${R}`, account: B.gateway.ID, iccid: `gw-cdm-${R}-${i}`, replacedBy: null }))
    ids.push(...many.map(m => m._id)); await C('bsEsims').insertMany(many)
    await C('bsConfig').updateOne({ _id: 'checkDigest' }, { $set: { at: new Date(Date.now() - 48 * 3600e3) } })
    alerts.length = 0
    await B.checkDigest(c)
    const ds = alerts.filter(a => a.includes('Line check digest'))
    ok(ds.length > 1 && ds.every(a => a.length < 4000) && /part 1\//.test(ds[0]), 'a long digest is split into parts under the Telegram limit', ds.map(a => a.length).join(','))

    // Every check result reaches the admin as it happens (pass via simulated check, miss via timeout).
    await B.setRoute(prevRoute); const c2 = await B.cfg(), acc2 = c2.accounts?.[0]?.id || 'spenza1'
    await C('bsEsims').insertMany([
      { _id: `ESIM-CD-P-${R}`, role: 'monitor', status: 'available', health: 'healthy', msisdn: `+1305556${R}`, account: acc2, iccid: `cd-${R}-p2`, replacedBy: null },
      { _id: `ESIM-CD-X-${R}`, role: 'service', status: 'available', health: 'healthy', msisdn: `+1202558${R}`, account: acc2, iccid: `cd-${R}-x`, replacedBy: null },
    ]); ids.push(`ESIM-CD-X-${R}`)
    alerts.length = 0
    await B.startCheck(await C('bsEsims').findOne({ _id: `ESIM-CD-X-${R}` }), 'idle')
    ok(alerts.some(a => /Check passed/.test(a) && a.includes(`ESIM-CD-X-${R}`) && /idle/.test(a)), 'a passed check is sent to the admin at once', alerts.join(' | '))
    await C('bsEsims').updateOne({ _id: `ESIM-CD-X-${R}` }, { $set: { health: 'suspect' } })
    await C('bsTests').insertOne({ esimId: `ESIM-CD-X-${R}`, peer: `ESIM-CD-P-${R}`, type: 'check', kind: 'periodic', code: 'abcdef', legs: { out: true, back: false }, result: 'pending', at: new Date(Date.now() - 20 * 60e3) })
    await C('bsWebhooks').insertOne({ _id: `cd-wh-${R}`, at: new Date() })
    alerts.length = 0
    await B.checkTimeouts(c2)
    await C('bsWebhooks').deleteOne({ _id: `cd-wh-${R}` })
    ok(alerts.some(a => /Check missed/.test(a) && a.includes(`ESIM-CD-X-${R}`)), 'a missed check is sent to the admin at once', alerts.join(' | '))
  } catch (e) { fail++; console.log('❌ crashed', e.stack) } finally {
    await B.setRoute(prevRoute).catch(() => {})
    await C('bsTests').deleteMany({ code: 'abcdef', esimId: `ESIM-CD-X-${R}` })
    await C('bsEsims').deleteMany({ _id: { $in: [...ids, `ESIM-CD-P-${R}`] } })
    await C('bsTests').deleteMany({ esimId: { $in: [...ids, `ESIM-CD-P-${R}`] } })
    await C('bsConfig').deleteOne({ _id: 'checkDigest' })
    console.log(`\n${pass} passed, ${fail} failed`); await cli.close(); process.exit(fail ? 1 : 0)
  }
})()
