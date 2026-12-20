// Travel eSIM waiting on Bird funds: admin alerted once, customer sees "taking longer", completes after top-up.
// Run: cd /app/js && node tests/test_travel_esim_awaiting_funds.js
require('dotenv').config({ path: '/app/backend/.env' })
const { MongoClient } = require('mongodb')
let mode = 'waiting'
const fake = async ({ url }) => {
  if (url.includes('/orders/')) return { data: mode === 'waiting' ? { id: 'eor_t', status: 'charging', awaiting_funds: true, created_at: new Date().toISOString(), funding: { amount_due: { amount: '15' }, lapses_at: new Date(Date.now() + 86400000).toISOString() }, price: { amount: '15' } } : { id: 'eor_t', status: 'completed', awaiting_funds: false, esim_id: 'esm_t', package_id: 'epk_t' } }
  if (url.includes('/credentials')) return { data: { activation_code: 'LPA:1$x$y', qr_code_url: null } }
  return { data: {} }
}
require.cache[require.resolve('axios')] = { id: 'axios', filename: 'axios', loaded: true, exports: Object.assign(fake, { get: fake, post: fake }) }
const { createTravelEsim } = require('../cloudivr-web/travel-esim')
let pass = 0, fail = 0
const t = (c, n, x = '') => { c ? pass++ : fail++; console.log(`${c ? '✅' : '❌'} ${n}${c ? '' : ' ' + x}`) }
;(async () => {
  const cl = await MongoClient.connect(process.env.MONGO_URL), db = cl.db(process.env.DB_NAME), col = db.collection('travelEsims')
  const id = `tes_qa_${Date.now()}`, alerts = [], pushes = []
  await col.insertOne({ _id: id, chatId: 5000000000099999, name: 'Netherlands 20 GB / 30 days', price: 45, status: 'processing', orderId: 'eor_t', createdAt: new Date(Date.now() - 3 * 60000) })
  const T = createTravelEsim({ db, h: (f) => f, walletOps: () => ({ credit: async () => {} }), notify: { push: async (...a) => pushes.push(a) }, notifyAdmin: (m) => alerts.push(m), log: () => {} })
  try {
    await T._sweep(); await T._sweep()
    const d = await col.findOne({ _id: id })
    t(alerts.length === 1 && /waiting for funds: Bird needs \$15/.test(alerts[0]), 'admin alerted once that the Bird wallet is short', JSON.stringify(alerts))
    t(d.status === 'processing' && d.delayed === true && !!d.lapseAt, 'order marked "taking longer" with the lapse time', JSON.stringify(d))
    mode = 'done'; await T._sweep()
    const d2 = await col.findOne({ _id: id })
    t(d2.status === 'active' && d2.install?.activationCode === 'LPA:1$x$y' && pushes.some(p => /ready/.test(p[1])), 'after top-up: active, install code saved, customer told it is ready', JSON.stringify(d2.status))
  } finally {
    await col.updateOne({ _id: id }, { $set: { dryRun: true, note: 'qa test' } })
    console.log(`\n${pass} passed, ${fail} failed`); await cl.close(); process.exit(fail ? 1 : 0)
  }
})()
