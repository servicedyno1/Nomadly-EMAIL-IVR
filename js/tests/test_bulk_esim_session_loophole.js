// Loophole close: conversation replies (sessionId set) count toward leaving the single-text free intro, so a customer
// can't keep sending for free by routing everything through same-number conversations.
require('dotenv').config({ path: '/app/backend/.env' })
const { MongoClient } = require('mongodb')
const B = require('../bulk-esim/core')
let pass = 0, fail = 0; const ok = (c, m, x = '') => { c ? pass++ : fail++; console.log(`${c ? 'PASS' : 'FAIL'} ${m}${x ? ` — ${x}` : ''}`) }
;(async () => {
  const cl = await MongoClient.connect(process.env.MONGO_URL)
  const bdb = cl.db(process.env.BULK_ESIM_DB || process.env.DB_NAME)
  B.init({ db: bdb, log: () => {}, notifyAdmin: () => {} })
  const C = (n) => bdb.collection(n)
  const base = `Nomadly:9900088`
  const reset = async (cid) => { await C('bsCustomers').updateOne({ _id: cid }, { $set: { status: 'active', brand: 'Nomadly' }, $unset: { smsPaid: '', smsExempt: '', smsPricedAt: '' } }, { upsert: true }); await C('bsMessages').deleteMany({ cid }); await C('bsReviews').deleteMany({ cid }) }
  // one = fresh single text (no session), sess = conversation reply (sessionId set)
  const put = async (cid, n, sessionId) => { for (let i = 0; i < n; i++) await C('bsMessages').insertOne({ _id: `m_${cid}_${sessionId || 'one'}_${i}_${Date.now()}_${Math.random()}`, cid, to: `+1415555${1000 + i}`, direction: 'out', status: 'sent', sessionId: sessionId || null, createdAt: new Date() }) }

  // 1) 1 single text + 2 conversation replies = 3 real texts out → next single text is paid.
  let cid = `${base}1`; await reset(cid)
  await put(cid, 1); await put(cid, 2, 's_conv1')
  const m = await B.singleTextMode(cid)
  ok(m.paid === true && m.price === 1, 'single text + 2 same-number replies → paid (loophole closed)', `paid=${m.paid}`)

  // 2) 1 single text + 1 reply = 2 real texts → still inside the free intro.
  cid = `${base}2`; await reset(cid)
  await put(cid, 1); await put(cid, 1, 's_conv2')
  const m2 = await B.singleTextMode(cid)
  ok(m2.paid === false && m2.freeLeft === 1, 'only 2 real texts so far → still free, 1 left', `paid=${m2.paid} freeLeft=${m2.freeLeft}`)

  // 3) 3 replies in one conversation (sessionId set) also trips the flip.
  cid = `${base}3`; await reset(cid)
  await put(cid, 3, 's_conv3')
  ok((await B.singleTextMode(cid)).paid === true, '3 conversation replies alone → paid')

  // 4) An exempt account (e.g. admin) never pays no matter how much it sends.
  cid = `${base}4`; await reset(cid); await C('bsCustomers').updateOne({ _id: cid }, { $set: { smsExempt: true } })
  await put(cid, 5); await put(cid, 5, 's_conv4')
  const m4 = await B.singleTextMode(cid)
  ok(m4.paid === false && m4.freeLeft === Infinity, 'exempt account stays free after 10 texts', `paid=${m4.paid} freeLeft=${m4.freeLeft}`)

  for (const s of [1, 2, 3, 4]) { await C('bsCustomers').deleteOne({ _id: `${base}${s}` }); await C('bsMessages').deleteMany({ cid: `${base}${s}` }); await C('bsReviews').deleteMany({ cid: `${base}${s}` }) }
  await cl.close()
  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0)
})().catch(e => { console.error(e); process.exit(1) })
