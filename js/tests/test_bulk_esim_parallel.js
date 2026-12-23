// Parallel send lanes + fair rotation (simulated Spenza with a slow send API). Run: node js/tests/test_bulk_esim_parallel.js
require('dotenv').config({ path: require('path').join(__dirname, '../../backend/.env') })
process.env.WEB_CLOUDIVR_DRY_RUN = 'true'; process.env.BULK_ESIM_WORKER = 'false'; process.env.BULK_ESIM_FAKE_SEND_MS = '300'
const { MongoClient } = require('mongodb')
const B = require('../bulk-esim/core'), P = require('../bulk-esim/provider-spenza')
let pass = 0, fail = 0
const ok = (n, c, x = '') => { c ? pass++ : fail++; console.log(`${c ? '✅' : '❌'} ${n}${x ? ` — ${x}` : ''}`) }
;(async () => {
  const cl = await MongoClient.connect(process.env.MONGO_URL), db = cl.db(process.env.DB_NAME)
  await B.init({ db, log: (x) => process.env.DBG && console.log(x), notifyAdmin: () => {} })
  await B.setConfig({ birdCheckNumber: '' }, 'test') // SIM-to-SIM checks (Bird receiver off)
  process.env.BULK_ESIM_WORKER = ''
  const X = B.db(), E = X.collection('bsEsims'), M = X.collection('bsMessages')
  const lines = ['ESIM-PA1', 'ESIM-PA2', 'ESIM-PB1', 'ESIM-PC1'], camps = ['cp_parA', 'cp_parB', 'cp_parC']
  const clean = async () => { await E.deleteMany({ _id: { $in: lines } }); await M.deleteMany({ campaignId: { $in: camps } }); await X.collection('bsEsimDaily').deleteMany({ _id: { $regex: '^ESIM-P' } }) }
  await clean()
  await B.setConfig({ perOrderSims: true, quietStart: 0, quietEnd: 24, esimPerMin: 4, platformPerMin: 30, rateMargin: 0, sendLanes: 6 }, 'test')
  const c = await B.cfg(), acct = c.accounts[0]?.id
  const cust = await B.customer('Nomadly', '990000901'), cid = cust._id
  const line = (id, cp, n) => ({ _id: id, role: 'service', status: 'available', health: 'healthy', msisdn: `+1302555${n}`, account: acct, orderCampaign: cp, activationDate: new Date(Date.now() - 60 * 86400e3), stats: { submitted: 0 }, createdAt: new Date() })
  await E.insertMany([line('ESIM-PA1', 'cp_parA', '7101'), line('ESIM-PA2', 'cp_parA', '7102'), line('ESIM-PB1', 'cp_parB', '7201')])
  const msg = (cp, i) => ({ _id: `m_${cp}_${i}`, cid, brand: 'Nomadly', campaignId: cp, bookingId: null, sessionId: null, esimId: null, to: `+1212556${String(1000 + i + (cp === 'cp_parB' ? 100 : cp === 'cp_parC' ? 200 : 0))}`, from: null, body: 'Hello from QA', segments: 1, direction: 'out', status: 'queued', history: [{ s: 'queued', at: new Date() }], attempts: 0, priority: 0, nextAt: new Date(Date.now() - 60000), test: false, system: false, prepaid: false, quotaDay: null, createdAt: new Date() })
  // Campaign A is queued first (older) — before the fix it took every slot and B never started.
  await M.insertMany(Array.from({ length: 20 }, (_, i) => msg('cp_parA', i)))
  await M.insertMany(Array.from({ length: 20 }, (_, i) => msg('cp_parB', i)))
  await B.claimWorker()
  const t0 = Date.now(); await B.tick(); const took = Date.now() - t0
  const sent = await M.find({ campaignId: { $in: ['cp_parA', 'cp_parB'] }, status: { $in: ['submitted', 'sent'] } }).toArray()
  const by = (k, v) => sent.filter(m => m[k] === v).length
  ok('both orders start in the same tick (fair rotation)', by('campaignId', 'cp_parA') > 0 && by('campaignId', 'cp_parB') > 0, `A=${by('campaignId', 'cp_parA')} B=${by('campaignId', 'cp_parB')}`)
  ok('each line stays within its per-minute cap (4)', ['ESIM-PA1', 'ESIM-PA2', 'ESIM-PB1'].every(l => by('esimId', l) <= 4), JSON.stringify(['ESIM-PA1', 'ESIM-PA2', 'ESIM-PB1'].map(l => by('esimId', l))))
  ok('lines are used to their cap: 4 + 4 + 4 = 12 texts', sent.length === 12, `${sent.length}`)
  ok('never two texts in flight on one line', Object.values(P.fakeSend.max).every(n => n === 1), JSON.stringify(P.fakeSend.max))
  ok('lines send in parallel (12 × 300 ms serial = 3.6 s)', took < 2500, `${took} ms`)
  ok('every text keeps to its own order’s lines', sent.every(m => (m.campaignId === 'cp_parA' ? ['ESIM-PA1', 'ESIM-PA2'] : ['ESIM-PB1']).includes(m.esimId)))
  // An order with no line (its eSIM purchase failed) must not block the others.
  await clean(); for (const k of Object.keys(P.fakeSend.max)) delete P.fakeSend.max[k]
  B.resetWindows?.()
  await E.insertMany([line('ESIM-PB1', 'cp_parB', '7201')])
  await M.insertMany(Array.from({ length: 10 }, (_, i) => msg('cp_parC', i))) // queued first, no line
  await M.insertMany(Array.from({ length: 10 }, (_, i) => msg('cp_parB', i)))
  await new Promise(r => setTimeout(r, 61000)) // let the minute windows from part 1 expire
  await B.tick()
  const b2 = await M.countDocuments({ campaignId: 'cp_parB', status: { $in: ['submitted', 'sent'] } }), c2 = await M.countDocuments({ campaignId: 'cp_parC', status: { $in: ['submitted', 'sent'] } })
  ok('an order with no line steps aside; the next order still sends', b2 === 4 && c2 === 0, `B=${b2} C=${c2}`)
  await clean()
  console.log(`\n${pass} passed, ${fail} failed`)
  await cl.close(); process.exit(fail ? 1 : 0)
})().catch(e => { console.error(e); process.exit(1) })
