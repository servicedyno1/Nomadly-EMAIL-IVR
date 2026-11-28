// Restart recovery: email validation resumes/refunds, travel eSIM finishes or refunds interrupted orders.
// Run: cd /tmp && node /app/js/tests/test_restart_recovery.js
require('dotenv').config({ path: '/app/backend/.env' })
process.env.REDIS_ENABLED = 'false'
const { MongoClient } = require('mongodb')
let pass = 0, fail = 0
const ok = (n, c, x = '') => { c ? pass++ : fail++; console.log(`${c ? '✅' : '❌'} ${n}${x ? ` — ${x}` : ''}`) }
const wait = (ms) => new Promise(r => setTimeout(r, ms))

// email validation engine stub
const evPath = require.resolve('/app/js/email-validation.js')
let failEngine = false
require.cache[evPath] = { id: evPath, filename: evPath, loaded: true, exports: {
  parseEmailList: (t) => String(t).split(/\s+/).filter(Boolean),
  validateEmailBatch: async (emails) => { if (failEngine) throw new Error('engine down'); return emails.map(e => ({ email: e, status: 'valid', score: 90, reason: 'ok' })) },
} }
// Bird API stub for travel eSIM
const birdCalls = []
let birdOrderFails = false
const axPath = require.resolve('axios', { paths: ['/app/js/cloudivr-web'] })
require.cache[axPath] = { id: axPath, filename: axPath, loaded: true, exports: async (cfg) => {
  birdCalls.push(`${cfg.method} ${cfg.url.replace(/^.*\/esim/, '')}${cfg.headers?.['Idempotency-Key'] ? ` key=${cfg.headers['Idempotency-Key']}` : ''}`)
  if (cfg.url.endsWith('/checkout')) return { data: { one_time: { offer_revision: 1, price: { amount: '2', currency_code: 'USD' } } } }
  if (cfg.method === 'post' && cfg.url.endsWith('/orders')) { if (birdOrderFails) throw Object.assign(new Error('x'), { response: { data: { error: { message: 'offer gone' } } } }); return { data: { id: 'ord_1' } } }
  if (cfg.url.endsWith('/orders/ord_1')) return { data: { status: 'completed', esim_id: 'es_1', package_id: 'p' } }
  if (cfg.url.endsWith('/credentials')) return { data: { qr_code_url: 'q', activation_code: 'LPA', smdp_address: 's' } }
  return { data: {} }
} }

;(async () => {
  const cl = await MongoClient.connect(process.env.MONGO_URL), db = cl.db(`${process.env.DB_NAME}_restart_recovery`)
  await db.dropDatabase()
  const sent = [], refunds = []
  const bot = { sendMessage: async (id, t) => { sent.push({ id, t }); return {} }, sendDocument: async (id, b, o) => { sent.push({ id, doc: o.caption }); return {} } }
  const EV = require('/app/js/email-validation-service.js')
  EV.initEmailValidationService(db, bot, { refund: async (chatId, amount) => { refunds.push({ chatId, amount }) } })
  const J = db.collection('emailValidationJobs')
  const old = new Date(Date.now() - 10 * 60000)

  // 1. Job cut off by a restart → resumed from saved list and delivered
  await J.insertOne({ jobId: 'j1', chatId: 11, totalEmails: 2, price: 5, paymentMethod: 'wallet_usd', emails: ['a@x.com', 'b@x.com'], status: 'processing', createdAt: old, updatedAt: old })
  // 2. Old job without a saved list → failed + refunded once
  await J.insertOne({ jobId: 'j2', chatId: 22, totalEmails: 2, price: 3, paymentMethod: 'wallet_usd', status: 'processing', createdAt: old, updatedAt: old })
  // 3. Live job (fresh heartbeat) → untouched
  await J.insertOne({ jobId: 'j3', chatId: 33, totalEmails: 1, price: 1, paymentMethod: 'wallet_usd', emails: ['c@x.com'], status: 'processing', createdAt: new Date(), updatedAt: new Date() })
  // run the resume sweep directly (the interval is 5 min)
  const resume = require('/app/js/email-validation-service.js')
  await resume._resumeStuckJobs()
  await wait(1500)
  const j1 = await J.findOne({ jobId: 'j1' }), j2 = await J.findOne({ jobId: 'j2' }), j3 = await J.findOne({ jobId: 'j3' })
  ok('interrupted job resumes and completes', j1.status === 'completed' && j1.resumes === 1, j1.status)
  ok('customer told it resumed, then gets files', sent.some(m => m.id === 11 && /resumed/.test(m.t || '')) && sent.some(m => m.id === 11 && m.doc))
  ok('job without saved list fails and is refunded', j2.status === 'failed' && refunds.filter(r => r.chatId === 22).length === 1 && j2.refunded === true)
  ok('live job is left alone', j3.status === 'processing' && !j3.resumes)
  await J.updateOne({ jobId: 'j2' }, { $set: { status: 'processing', updatedAt: old } })
  await resume._resumeStuckJobs(); await wait(300)
  ok('refund never paid twice', refunds.filter(r => r.chatId === 22).length === 1)

  // 4. Engine failure on a paid job → refunded (message promised it)
  failEngine = true
  await EV.processValidationJob(44, ['d@x.com'], 2, 'wallet_usd', 'en')
  ok('failed paid job refunds the wallet', refunds.some(r => r.chatId === 44 && r.amount === 2))
  await EV.processValidationJob(55, ['e@x.com'], 0, 'free_trial', 'en')
  ok('free trial failure: nothing to refund', !refunds.some(r => r.chatId === 55))
  const h = await EV.getJobHistory(44)
  ok('history never returns the email list', h.length === 1 && h[0].emails === undefined)
  failEngine = false

  // Travel eSIM
  const T = db.collection('travelEsims')
  const W = db.collection('walletOf')
  const credits = []
  const walletOps = () => ({ credit: async (id, amt) => { credits.push({ id, amt }) }, debit: async () => true })
  const pushes = []
  const { createTravelEsim } = require('/app/js/cloudivr-web/travel-esim.js')
  const mod = createTravelEsim({ db, h: (f) => f, walletOps, notify: { push: async (id, t) => { pushes.push({ id, t }) } }, notifyAdmin: () => {}, log: () => {} })
  const tOld = new Date(Date.now() - 10 * 60000)
  await T.insertMany([
    { _id: 'tes_a', chatId: 'w1', offerId: 'off1', name: 'Plan A', price: 6, idemKey: 'cloudivr-tes_a', status: 'processing', createdAt: tOld },
    { _id: 'tes_b', chatId: 'w2', offerId: 'off1', name: 'Plan B', price: 6, idemKey: 'cloudivr-tes_b', status: 'processing', orderId: 'ord_1', createdAt: tOld },
    { _id: 'tes_c', chatId: 'w3', offerId: 'off1', name: 'Plan C', price: 6, idemKey: 'cloudivr-tes_c', status: 'processing', createdAt: new Date(Date.now() - 2 * 60000) },
  ])
  await mod._sweep()
  const a = await T.findOne({ _id: 'tes_a' }), b = await T.findOne({ _id: 'tes_b' }), c = await T.findOne({ _id: 'tes_c' })
  ok('paid order with no Bird order is replayed with the same key', a.orderId === 'ord_1' && birdCalls.some(x => /post \/orders key=cloudivr-tes_a/.test(x)))
  ok('slow Bird order is finished in the background', b.status === 'active' && b.install?.activationCode === 'LPA' && pushes.some(p => p.id === 'w2' && /ready/.test(p.t)))
  ok('order younger than 5 min is not replayed yet', !c.orderId && c.status === 'processing')
  birdOrderFails = true
  await T.updateOne({ _id: 'tes_c' }, { $set: { createdAt: tOld } })
  await mod._sweep()
  const c2 = await T.findOne({ _id: 'tes_c' })
  ok('unrecoverable interrupted order is refunded once', c2.status === 'failed' && credits.filter(x => x.id === 'w3').length === 1 && pushes.some(p => p.id === 'w3' && /refunded/.test(p.t)))
  await mod._sweep()
  ok('no second refund', credits.filter(x => x.id === 'w3').length === 1)

  await db.dropDatabase(); await cl.close()
  console.log(`\n${pass} passed, ${fail} failed`)
  process.exit(fail ? 1 : 0)
})().catch(e => { console.error(e); process.exit(1) })
