// BulkSMS off switch (/bulkoff · /bulkon) on bot + CloudIVR web + Android app, and business email sales records. Run: node js/tests/test_bulksms_off_and_bizmail_sales.js
require('dotenv').config({ path: '/app/backend/.env' })
process.env.BULK_ESIM_WORKER = 'false'
const axios = require('axios'), { MongoClient } = require('mongodb'), B = require('../bulk-esim/core'), BOT = require('../bulk-esim/bot'), L = require('../bulk-esim/i18n').btn('en')
const sleep = (ms) => new Promise(r => setTimeout(r, ms))
let pass = 0, fail = 0
const ok = (n, c, x = '') => { c ? pass++ : fail++; console.log(`${c ? '✅' : '❌'} ${n}${x ? ` — ${x}` : ''}`) }
;(async () => {
  const cl = await MongoClient.connect(process.env.MONGO_URL), db = cl.db(process.env.DB_NAME)
  await B.init({ db, log: () => {} })
  const was = (await B.state()).reasons || []
  const out = [], send = async (id, t) => { out.push(t) }, admin = (m) => BOT.admin('ADMIN', m, async (t) => out.push(t))
  let action = 'bse-home'
  const ctx = (message) => ({ chatId: 990000222, msg: { from: { id: 990000222 } }, message, info: { action, userLanguage: 'en' }, set: async (_s, _c, k, v) => { if (k === 'action') action = v }, state: null, send, saveInfo: async () => {}, goto: () => {}, bot: null })

  await admin('/bulkoff Spenza account suspended')
  ok('/bulkoff switches it off', await B.closed() && /OFF everywhere/.test(out.pop()))
  ok('bot: BulkSMS button → unavailable message', await BOT.handle({ ...ctx(L.home), info: { action: 'none', userLanguage: 'en' } }) && /temporarily unavailable/.test(out.pop()))
  ok('bot: mid-flow step → unavailable, flow left', await BOT.handle(ctx('hello')) && action === 'none' && /temporarily unavailable/.test(out.pop()))
  ok('bot: no "send to these numbers" offer after validation', (await BOT.offerSend({ chatId: 990000222, numbers: ['+12125550100'], send })) === false)
  ok('bot (fr): translated', await BOT.handle({ ...ctx(L.home), info: { action: 'none', userLanguage: 'fr' } }) && /temporairement indisponibles/.test(out.pop()))
  ok('sending paused (engine state)', (await B.ready()).paused === true)
  const cat = (await axios.get('http://localhost:5000/cloudivr-web/public/catalog')).data
  ok('web: catalog says Bulk SMS off (hides promos)', cat.bulkSms === false)
  const express = require('express'), h = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(e => res.status(500).json({ message: e.message }))
  const mod = require('../cloudivr-web/bulksms').createBulkSms({ db, h, walletOps: require('../cloudivr-web/wallet').walletOps, log: () => {} })
  const app = express(), r = express.Router(); r.use((req, _res, next) => { req.webChatId = '5000000000000998'; next() }); mod.routes(r); app.use('/api', r)
  const srv = app.listen(0), base = `http://127.0.0.1:${srv.address().port}/api`
  const web = await axios.get(base + '/bulksms', { validateStatus: () => true }), webPost = await axios.post(base + '/bulksms/send-one', { to: '+12125550100', text: 'hi' }, { validateStatus: () => true })
  ok('web (signed in): Bulk SMS page + sending refused with the unavailable message', web.status === 503 && web.data.error === 'closed' && /temporarily unavailable/.test(web.data.message) && webPost.status === 503, `${web.status} ${JSON.stringify(web.data).slice(0, 90)}`)
  const appCfg = (await axios.get('http://localhost:5000/sms-app/config')).data
  ok('Android app: maintenance screen', appCfg.maintenance === true && /temporarily unavailable/.test(appCfg.maintenanceMessage))
  const camps = (await axios.get('http://localhost:5000/sms-app/campaigns/990000222')).data
  ok('Android app: no campaigns handed out', Array.isArray(camps.campaigns) && !camps.campaigns.length && camps.maintenance === true)
  const mk = await axios.post('http://localhost:5000/sms-app/campaigns', { chatId: '990000222', name: 'x', content: 'y', contacts: ['+12125550100'] }, { validateStatus: () => true })
  ok('Android app: new campaign refused', mk.status === 503)

  await admin('/bulkon')
  ok('/bulkon switches it back on', !(await B.closed()) && /back on/.test(out.pop()))
  ok('bot: BulkSMS opens again', await BOT.handle({ ...ctx(L.home), info: { action: 'none', userLanguage: 'en' } }) && !/temporarily unavailable/.test(out.pop() || ''))
  ok('web: catalog back on', (await axios.get('http://localhost:5000/cloudivr-web/public/catalog')).data.bulkSms === true)
  ok('web: page opens again', (await axios.get(base + '/bulksms', { validateStatus: () => true })).status !== 503); srv.close()
  ok('Android app: maintenance off', (await axios.get('http://localhost:5000/sms-app/config')).data.maintenance === false)
  for (const r of was) if (r !== 'closed') await B.pause(r)

  // Sales dashboard classifies business email sales
  const { normalizeTxn } = require('../routes/sales.js')
  const n1 = normalizeTxn({ _id: 't1', chatId: '1', type: 'business-email', amount: 20, currency: 'USD', status: 'completed', createdAt: new Date(), metadata: { domain: 'x.shop', address: 'hi@x.shop' } })
  const n2 = normalizeTxn({ _id: 't2', chatId: '1', type: 'business-email-renewal', amount: 20, currency: 'USD', status: 'completed', createdAt: new Date(), metadata: { domain: 'x.shop', address: 'hi@x.shop' } })
  ok('sales: business email + monthly counted as "Business Email" sales', n1.group === 'sale' && n1.category === 'Business Email' && n2.group === 'sale' && n2.category === 'Business Email' && n1.product === 'hi@x.shop', JSON.stringify({ g: n1.group, c: n1.category, p: n1.product }))
  await cl.close(); console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0)
})().catch(e => { console.error(e); process.exit(1) })
