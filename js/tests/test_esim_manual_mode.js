'use strict'
// Spenza suspended → manual mode: USA eSIM sold from the saved plan, admin gets 📷 Send QR, QR hand-delivered; Texting Numbers off; no renewals.
require('dotenv').config({ path: '/app/backend/.env' })
process.env.TELEGRAM_ADMIN_CHAT_ID = process.env.TELEGRAM_ADMIN_CHAT_ID || '999000111'
const { MongoClient } = require('mongodb')
let pass = 0, fail = 0
const ok = (n, c, x = '') => { c ? pass++ : fail++; console.log(`${c ? '✅' : '❌'} ${n}${x ? ` — ${x}` : ''}`) }

;(async () => {
  const cl = await MongoClient.connect(process.env.MONGO_URL), db = cl.db(process.env.DB_NAME)
  const sent = [], photos = [], web = []
  const ES = require('../spenza')
  ES.init({ db, log: () => {}, tell: async (id, text) => { web.push({ id, text }) } })
  ES.setBot({ sendMessage: async (id, text, o) => { sent.push({ id: String(id), text, o }) }, sendPhoto: async (id, f, o) => { photos.push({ id: String(id), f, o }) }, getFileLink: async () => 'http://127.0.0.1:1/x' }, null)
  const BOT = '7000111222', webId = String(5e15 + 4242)
  await db.collection('spenzaConfig').updateOne({ _id: 'manual' }, { $set: { on: true } }, { upsert: true })
  await db.collection('esimPlans').updateOne({ _id: 'SPENZA_001' }, { $set: { enabled: true, price: 50, label: 'US Starter eSIM' } }, { upsert: true })
  const w = require('../cloudivr-web/wallet').walletOps(db)
  for (const id of [BOT, webId]) { await db.collection('esimLines').deleteMany({ chatId: String(id) }); await w.credit(id, 200) }
  await new Promise(r => setTimeout(r, 16000)) // manual flag cache

  ok('manual flag on', await ES.manual())
  const plans = await ES.forSale(); ok('plan sold from saved config', plans.length === 1 && plans[0].price === 50 && plans[0].simId === 'manual')
  ok('Texting Number unavailable', (await ES.mobileOffer()).available === false)
  ok('Texting Number purchase refused', !!(await ES.buyMobile(webId, { zipcode: '10001' })).error)

  const b0 = await w.balance(BOT)
  const r = await ES.buy(BOT, { planId: 'SPENZA_001', imei: '356938035643809', zipcode: '10001', email: 'buyer@example.org', source: 'telegram', lang: 'en' })
  const line = await db.collection('esimLines').findOne({ _id: r.item?.id })
  ok('bot order accepted, wallet charged $50', !r.error && b0 - await w.balance(BOT) === 50, r.error || '')
  ok('line waits for the admin (manual, provisioning)', line?.manual === true && line.status === 'provisioning')
  const alertMsg = sent.find(m => m.id === process.env.TELEGRAM_ADMIN_CHAT_ID && /USA eSIM order/.test(m.text))
  ok('admin alert with 📷 Send QR button', alertMsg?.o?.reply_markup?.inline_keyboard?.[0]?.[0]?.callback_data === `aQR:${line._id}`)
  ok('manualStatus shows pending', (await ES.manualStatus(line._id))?.status === 'pending')

  const d = await require('../esim-intl').deliverQr(db, line._id, 'FILE123', '', '+12125550123')
  const after = await db.collection('esimLines').findOne({ _id: line._id })
  ok('admin QR delivered → line active with number', d.ok && after.status === 'active' && after.phoneNumber === '+12125550123' && after.qrFileId === 'FILE123')
  ok('bot buyer got the QR photo', photos.some(p => p.id === BOT && p.f === 'FILE123'))
  ok('second delivery refused', !!(await require('../esim-intl').deliverQr(db, line._id, 'FILE9', '', null)).error)

  const rw = await ES.buy(webId, { planId: 'SPENZA_001', zipcode: '', email: 'web@example.org', source: 'web' })
  ok('web order waits for IMEI', rw.awaitingImei === true, rw.error || '')
  const rs = await ES.submitImei(webId, rw.item.id, '356938035643809')
  ok('web IMEI → manual order + admin alert', rs.manual === true && sent.some(m => m.o?.reply_markup?.inline_keyboard?.[0]?.[0]?.callback_data === `aQR:${rw.item.id}`))
  ok('web buyer told within 10 minutes', web.some(x => x.id === String(webId) && /10 minutes/.test(x.text)))

  // renewals paused: a line due for billing is not charged
  await db.collection('esimLines').updateOne({ _id: line._id }, { $set: { nextBillAt: new Date(Date.now() - 1000), expiresAt: new Date(Date.now() + 5 * 86400000), autoRenew: true } })
  const b1 = await w.balance(BOT); await ES.tick()
  ok('no renewal charge in manual mode', await w.balance(BOT) === b1)
  ok('manual renew refused', !!(await ES.renew(BOT, line._id)).error)

  await db.collection('esimLines').deleteMany({ chatId: { $in: [BOT, String(webId)] } })
  await db.collection('spenzaConfig').deleteOne({ _id: 'manual' })
  console.log(`\n${pass} passed, ${fail} failed`)
  await cl.close(); process.exit(fail ? 1 : 0)
})().catch(e => { console.error(e); process.exit(1) })
