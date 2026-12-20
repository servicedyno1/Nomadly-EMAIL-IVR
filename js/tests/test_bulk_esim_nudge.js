// Reply/single-text nudge: the moment a free-intro customer uses their last free text, the receipt warns that the
// next single text will be $1 — so the first charge is never a surprise. The 4th text is then charged with no nudge.
require('dotenv').config({ path: '/app/backend/.env' })
const { MongoClient } = require('mongodb')
const { makeSim, strip } = require('../../scripts/lib/tg_sim')
const { btn } = require('../bulk-esim/i18n')
const CHAT = '990000388', L = btn('en')
let pass = 0, fail = 0; const ok = (c, m, x = '') => { c ? pass++ : fail++; console.log(`${c ? '✓' : '✗'} ${m}${x ? ` — ${x}` : ''}`) }
;(async () => {
  const cl = await MongoClient.connect(process.env.MONGO_URL), db = cl.db(process.env.DB_NAME)
  const bdb = cl.db(process.env.BULK_ESIM_DB || process.env.DB_NAME), M = bdb.collection('bsMessages'), W = db.collection('walletOf')
  const cid = `Nomadly:${CHAT}`
  await M.deleteMany({ cid }); await bdb.collection('bsReviews').deleteMany({ cid })
  const E = bdb.collection('bsEsims'), seeded = !(await E.findOne({ role: 'tester', status: 'available', health: 'healthy' }))
  if (seeded) await E.insertOne({ _id: 'ESIM-QA-NUDGE', role: 'tester', status: 'available', health: 'healthy', msisdn: '+15550001399', account: null, stats: {}, createdAt: new Date() })
  const prevFree = (await bdb.collection('bsConfig').findOne({ _id: 'settings' }))?.values?.freeOneSends
  await bdb.collection('bsConfig').updateOne({ _id: 'settings' }, { $set: { 'values.freeOneSends': 100 } }, { upsert: true }) // lim>0 → skip the free-abuse guard so the intro (3) is the only gate
  await db.collection('state').replaceOne({ _id: CHAT }, { _id: CHAT, action: 'bse-home', userLanguage: 'en', history: [] }, { upsert: true })
  await bdb.collection('bsCustomers').updateOne({ _id: cid }, { $set: { status: 'active' }, $unset: { smsPaid: '', smsPricedAt: '', smsExempt: '' }, $setOnInsert: { brand: 'Nomadly', chatId: CHAT, createdAt: new Date() } }, { upsert: true })
  await W.replaceOne({ _id: CHAT }, { _id: CHAT, usdIn: 25, usdOut: 0 }, { upsert: true })
  const sim = makeSim(CHAT), say = async (v) => { const r = await sim.step({ kind: 'text', v }); return { out: r.msgs.map(m => strip(m.text)).join('\n'), inline: r.msgs.flatMap(m => m.inline || []).map(b => ({ callback_data: b.d, text: b.t })) } }
  const one = async (to, text) => { await say(L.one); await say(to); await say(L.one_opt_no); return say(text) }
  const bal = async () => { const w = await W.findOne({ _id: CHAT }); return (w.usdIn || 0) - (w.usdOut || 0) }

  const a = await one('+14155550201', 'free one')
  ok(!/last free text|costs \$1/.test(a.out), 'text 1 (free): no nudge yet')
  const b = await one('+14155550202', 'free two')
  ok(!/last free text/.test(b.out), 'text 2 (free): still no nudge')
  const c = await one('+14155550203', 'free three')
  ok(/last free text/.test(c.out) && /\$1/.test(c.out) && /\$20/.test(c.out), 'text 3 (last free): nudge warns the next one is $1 + keep $20', c.out.slice(-140))
  ok(await bal() === 25, 'no money taken for the 3 free texts')
  ok((await bdb.collection('bsCustomers').findOne({ _id: cid })).smsPaid === true, 'customer is now marked paid after the last free text')

  const d = await one('+14155550204', 'paid four')
  ok(/\$1 charged/.test(d.out), 'text 4: actually charged $1', d.out.slice(-80))
  ok(!/last free text/.test(d.out), 'text 4: no duplicate nudge')
  ok(await bal() === 24, 'wallet debited $1 on the 4th')

  // Each SMS record is stamped with what it cost, so the logs show free-intro vs paid at a glance.
  const msgs = await M.find({ cid }).sort({ createdAt: 1 }).toArray()
  const frees = msgs.filter(m => m.charge?.kind === 'free_intro')
  const paids = msgs.filter(m => m.charge?.kind === 'paid')
  ok(frees.length === 3 && frees.every(m => m.charge.amount === 0), 'first 3 texts stamped charge {kind:free_intro, amount:0}', JSON.stringify(frees.map(m => m.charge)))
  ok(paids.length === 1 && paids[0].charge.amount === 1, '4th text stamped charge {kind:paid, amount:1}', JSON.stringify(paids.map(m => m.charge)))
  ok(msgs.every(m => m.charge), 'every single-text record carries a charge stamp')

  await bdb.collection('bsCustomers').deleteOne({ _id: cid }); await M.deleteMany({ cid }); await bdb.collection('bsReviews').deleteMany({ cid }); if (seeded) await E.deleteOne({ _id: 'ESIM-QA-NUDGE' })
  if (prevFree === undefined) await bdb.collection('bsConfig').updateOne({ _id: 'settings' }, { $unset: { 'values.freeOneSends': '' } }); else await bdb.collection('bsConfig').updateOne({ _id: 'settings' }, { $set: { 'values.freeOneSends': prevFree } })
  await db.collection('state').deleteOne({ _id: CHAT }); await W.deleteOne({ _id: CHAT }); await cl.close()
  console.log(`${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0)
})().catch(e => { console.error(e.message); process.exit(1) })
