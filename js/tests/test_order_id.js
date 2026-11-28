// Order IDs: every paid charge gets one unique ORD-XXXX-XXXX; flows and the receipt sweep share it.
// Run: cd /tmp && node /app/js/tests/test_order_id.js
require('dotenv').config({ path: '/app/backend/.env' })
process.env.REDIS_ENABLED = 'false'
const { MongoClient } = require('mongodb')
let pass = 0, fail = 0
const ok = (n, c, x = '') => { c ? pass++ : fail++; console.log(`${c ? '✅' : '❌'} ${n}${x ? ` — ${x}` : ''}`) }

;(async () => {
  const cl = await MongoClient.connect(process.env.MONGO_URL), db = cl.db(`${process.env.DB_NAME}_order_id_test`)
  await db.dropDatabase()
  const O = require('/app/js/order-id.js')
  const bot = [], web = [], admin = []
  O.install(db)
  const deps = { sendBot: async (id, oid) => { bot.push({ id, oid }) }, sendWeb: async (id, t) => { web.push({ id, t }) }, admin: (t) => admin.push(t) }
  const T = db.collection('transactions'), P = db.collection('phoneTransactions'), R = db.collection('orderIds')
  const FMT = /^ORD-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/

  await T.insertOne({ _id: 'tx1', chatId: '5000000000000213', type: 'travel-esim', amount: 6, status: 'completed', createdAt: new Date() })
  const t1 = await T.findOne({ _id: 'tx1' })
  ok('web charge saved with an order ID', FMT.test(t1.orderId || ''), t1.orderId)
  await T.insertOne({ _id: 'tx2', chatId: '5000000000000213', type: 'travel-esim-refund', amount: -6, status: 'completed' })
  await T.insertOne({ _id: 'tx3', chatId: '77', type: 'esim-refund', amount: 5 })
  ok('refunds get no order ID', !(await T.findOne({ _id: 'tx2' })).orderId && !(await T.findOne({ _id: 'tx3' })).orderId)
  await P.insertOne({ chatId: '88', action: 'purchase', amount: 25, phoneNumber: '+15550001' })
  const p1 = await P.findOne({ chatId: '88' })
  ok('phone purchase record gets an order ID', FMT.test(p1.orderId || ''))
  const { logTransaction } = require('/app/js/transaction-id.js')
  const lid = await logTransaction(db, { chatId: '99', type: 'bulksms-payment', amount: 50, currency: 'USD', status: 'completed' })
  ok('logTransaction charges (BulkSMS) get an order ID', FMT.test((await T.findOne({ _id: lid })).orderId || ''))
  await logTransaction(db, { chatId: '99', type: 'bulksms-payment', amount: 0.1, currency: 'USD', status: 'completed' })

  // bot flow: charge saved, then the purchase alert → same ID, announced
  const f = await O.forOrder({ service: 'cloud-ivr-number', chatId: '88' })
  ok('purchase alert reuses the ID the charge got', f === p1.orderId, `${f} vs ${p1.orderId}`)
  // bot flow: alert first, charge saved after → same ID
  const f2 = await O.forOrder({ service: 'domain', chatId: '55' })
  await T.insertOne({ _id: 'tx5', chatId: '55', type: 'domain', amount: 12, status: 'completed' })
  ok('charge saved after the alert takes the alert’s ID', (await T.findOne({ _id: 'tx5' })).orderId === f2)
  const f3 = await O.forOrder({ service: 'vps', chatId: '66' })
  ok('alert with no charge record mints its own ID', FMT.test(f3) && f3 !== f2)

  // receipt sweep: only unannounced orders ≥ $1 older than 90 s
  await R.updateMany({}, { $set: { at: new Date(Date.now() - 120000) } })
  await O.sweep(deps)
  ok('web customer gets the receipt with the ID', web.length === 1 && web[0].id === '5000000000000213' && web[0].t.includes(t1.orderId) && /Travel eSIM \$6\.00/.test(web[0].t), JSON.stringify(web))
  ok('BulkSMS bot customer gets the receipt (unannounced order)', bot.some(b => b.id === '99'))
  ok('announced orders and sub-$1 usage are not re-sent', !bot.some(b => b.id === '88' || b.id === '55' || b.id === '66') && bot.filter(b => b.id === '99').length === 1)
  ok('admin sees each swept order ID once', admin.length === 2 && admin.some(a => a.includes(t1.orderId)) && admin.some(a => /CloudIVR web/.test(a)))
  await O.sweep(deps)
  ok('second sweep sends nothing', web.length === 1 && admin.length === 2)

  const ids = new Set(); for (let i = 0; i < 2000; i++) ids.add(await O.mint({ service: 'x', chatId: '1' }))
  ok('2,000 minted IDs are all unique and registered', ids.size === 2000 && (await R.countDocuments({ service: 'x' })) === 2000)
  ok('receipt text in the bot languages', ['en', 'fr', 'zh', 'hi'].every(l => O.receipt(l, 'ORD-AAAA-BBBB').includes('ORD-AAAA-BBBB')) && /Order ID/.test(O.receipt('xx', 'ORD-A')))

  await db.dropDatabase(); await cl.close()
  console.log(`\n${pass} passed, ${fail} failed`)
  process.exit(fail ? 1 : 0)
})().catch(e => { console.error(e); process.exit(1) })
