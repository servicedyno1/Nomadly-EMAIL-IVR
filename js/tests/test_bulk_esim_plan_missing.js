// Spenza drops a line's plan (SUBSCRIPTION_NOT_FOUND, prod ESIM-0364/0365/0380 2026-12-15): no $10 replacement loop.
// Run: node js/tests/test_bulk_esim_plan_missing.js
require('dotenv').config({ path: require('path').join(__dirname, '../../backend/.env') })
process.env.WEB_CLOUDIVR_DRY_RUN = 'true'; process.env.BULK_ESIM_WORKER = 'false'; process.env.BULK_ESIM_FAKE_CREDIT = '200'
delete process.env.SPENZA_BULK_API_KEY; delete process.env.SPENZA_BULK_API_SECRET; delete process.env.BULK_ESIM_FAKE_ACCOUNTS
const { MongoClient } = require('mongodb'), B = require('../bulk-esim/core'), P = require('../bulk-esim/provider-spenza')
let pass = 0, fail = 0
const ok = (n, c, x = '') => { c ? pass++ : fail++; console.log(`${c ? '✅' : '❌'} ${n}${x ? ` — ${x}` : ''}`) }
;(async () => {
  const cl = await MongoClient.connect(process.env.MONGO_URL), db = cl.db(`qa_noplan_${Date.now()}`), alerts = [], E = db.collection('bsEsims')
  let buys = 0; const realProv = P.provision; P.provision = async (...a) => { buys++; return realProv(...a) }
  await B.init({ db, log: () => {}, notifyAdmin: (x) => alerts.push(x) })
  await B.setConfig({ autoProvision: true, manualApproval: false, perOrderSims: false, testerEsims: 1, monitorEsims: 0, minEsims: 0 }, 'test'); await B.bootstrap(); await B.healthCheck(); await B.healthCheck()
  const c = await B.cfg()
  ok('defaults: 48 h buying pause, 2 extra lines per order', c.planHoldHours === 48 && c.orderRebuyMax === 2)
  let T = await E.findOne({ role: 'tester' })
  ok('tester bought and healthy', T && T.status === 'available' && T.health === 'healthy', `${T?.status}/${T?.health}`)

  // 1) A healthy tester loses its plan: out of the pool, nothing bought, however many checks fail.
  buys = 0; alerts.length = 0; process.env.BULK_ESIM_FAKE_NOPLAN = T.iccid
  for (let i = 0; i < 5; i++) { await B.healthCheck(); await B.autoscale() }
  T = await E.findOne({ _id: T._id })
  ok('plan dropped → health plan_missing, line kept (not replaced/suspended)', T.health === 'plan_missing' && T.status === 'available' && !!T.planLostAt, `${T.status}/${T.health}`)
  ok('5 failed checks + 5 autoscale runs → 0 lines bought', buys === 0, `${buys} bought`)
  ok('admin told once, with the real reason', alerts.filter(a => /Spenza reports no plan on this line/.test(a)).length === 1 && alerts.some(a => /Nothing is bought/.test(a)))
  ok('not used for test sends', !(await B.dutyTester()))
  ok('check stored as plan_missing with the Spenza code', !!(await db.collection('bsTests').findOne({ esimId: T._id, result: 'plan_missing', errorCode: 'SUBSCRIPTION_NOT_FOUND' })))

  // 2) Spenza restores the plan → the same line is back, no purchase.
  process.env.BULK_ESIM_FAKE_NOPLAN = ''; await B.healthCheck()
  T = await E.findOne({ _id: T._id })
  ok('plan restored → healthy again, pause cleared', T.health === 'healthy' && T.status === 'available' && T.planLostAt === null && T.apiFails === 0 && buys === 0, `${T.status}/${T.health}`)

  // 3) Still no plan after 24 h → retired, no replacement; automatic buying stays paused inside the 48 h window.
  process.env.BULK_ESIM_FAKE_NOPLAN = T.iccid; await B.healthCheck()
  await E.updateOne({ _id: T._id }, { $set: { planLostAt: new Date(Date.now() - 25 * 3600e3) } }); alerts.length = 0
  await B.healthCheck(); await B.autoscale(); await B.autoscale()
  T = await E.findOne({ _id: T._id })
  ok('24 h without a plan → retired', T.status === 'failed' && alerts.some(a => /No replacement is bought automatically/.test(a)), T.status)
  ok('no tester rebuy while the pause is on + admin told why', buys === 0 && alerts.filter(a => /Automatic line buying is paused/.test(a)).length === 1, `${buys} bought`)
  const man = await B.provisionOne('admin', 'admin:1')
  ok('admin /bulkprovision still buys', man.ok === true && buys === 1, JSON.stringify(man))
  await E.updateOne({ _id: T._id }, { $set: { planLostAt: new Date(Date.now() - 49 * 3600e3) } }); buys = 0
  await B.autoscale()
  ok('after 48 h → automatic tester purchase resumes (1 line)', buys === 1 && (await E.countDocuments({ role: 'tester', status: { $nin: ['failed', 'replaced'] } })) === 1, `${buys} bought`)

  // 4) A brand-new line that never gets a plan (ESIM-0380): waits in testing, no replacement after 3 checks.
  const N = await E.findOne({ role: 'tester', status: { $nin: ['failed', 'replaced'] } })
  process.env.BULK_ESIM_FAKE_NOPLAN = N.iccid; buys = 0
  for (let i = 0; i < 4; i++) await B.healthCheck()
  const n2 = await E.findOne({ _id: N._id })
  ok('new line without a plan → stays, 0 bought after 4 checks', n2.health === 'plan_missing' && !['failed', 'replaced'].includes(n2.status) && buys === 0, `${n2.status}/${n2.health} ${buys}`)

  // 5) Other API errors keep the old behaviour (3 errors → replaced).
  await E.updateMany({}, { $set: { planLostAt: null } }); process.env.BULK_ESIM_FAKE_NOPLAN = ''
  await E.updateOne({ _id: N._id }, { $set: { status: 'available', health: 'healthy', apiFails: 0 } })
  process.env.BULK_ESIM_FAKE_BROKEN = N.iccid; buys = 0
  for (let i = 0; i < 3; i++) await B.healthCheck()
  process.env.BULK_ESIM_FAKE_BROKEN = ''
  ok('SIM-not-found ×3 → still replaced (unchanged)', (await E.findOne({ _id: N._id })).status === 'replaced' && buys === 1, `${(await E.findOne({ _id: N._id })).status} ${buys}`)

  // 6) Customer order line: retired after 3 checks, rebuy capped at need + 2.
  await db.collection('bsEsims').deleteMany({}); await B.setConfig({ perOrderSims: true, testerEsims: 0 }, 'test')
  const cid = (await B.customer('Nomadly', '777'))._id; await B.setEmail(cid, 'buyer@example.com')
  const bk = { _id: 'bk_noplan', cid, volume: 300, campaignId: 'cp_noplan', orderSims: 1, status: 'provisioning', startAt: new Date(), date: new Date().toISOString().slice(0, 10) }
  await db.collection('bsBookings').insertOne(bk); buys = 0; alerts.length = 0
  for (let round = 0; round < 6; round++) {
    await B.orderSweep()
    const live = await E.find({ orderBooking: bk._id, status: { $nin: ['failed', 'replaced'] } }).toArray()
    process.env.BULK_ESIM_FAKE_NOPLAN = live.map(e => e.iccid).join(',')
    for (let i = 0; i < 3; i++) await B.healthCheck()
  }
  ok('order whose lines keep losing their plan → 3 lines max (1 + 2 extra), then stop', buys === 3 && (await E.countDocuments({ orderBooking: bk._id })) === 3, `${buys} bought`)
  ok('admin told the order stopped retrying', alerts.some(a => /could not buy its eSIM/.test(a) && /replacement limit reached/.test(a)))
  delete process.env.BULK_ESIM_FAKE_NOPLAN
  await db.dropDatabase(); await cl.close()
  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0)
})().catch(e => { console.error(e); process.exit(1) })
