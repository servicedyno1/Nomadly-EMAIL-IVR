#!/usr/bin/env node
// UK / Netherlands eSIM in the bot (mock Telegram :5099): menu → pay screen → wallet pay → "within 10 minutes";
// admin alert has 📷 Send QR → admin photo → buyer gets the photo, order delivered. USA eSIM: no questions before payment.
require('dotenv').config({ path: require('path').join(__dirname, '../../backend/.env') })
const axios = require('axios')
const { MongoClient } = require('mongodb')
const WEBHOOK = 'http://localhost:5000/telegram/webhook'
const MOCK = 'http://127.0.0.1:5099'
const sleep = ms => new Promise(r => setTimeout(r, ms))
const B = '990301001', U = '990301002', ADMIN = String(process.env.TELEGRAM_ADMIN_CHAT_ID)
const ALL = [B, U]
let uid = 9_300_000 + Math.floor(Math.random() * 100000)
const results = []
const check = (name, ok, d = '') => { results.push({ name, ok: !!ok }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${!ok ? ' :: ' + String(d).slice(0, 600) : ''}`) }
const strip = s => String(s || '').replace(/<[^>]+>/g, '')
const calls = async (chat, since) => (await axios.get(`${MOCK}/_calls?${new URLSearchParams({ chat_id: chat, since: String(since) })}`)).data
const post = (u) => axios.post(WEBHOOK, u, { timeout: 15000 })
const from = (chat) => ({ id: Number(chat), is_bot: false, first_name: 'Sim', username: 'sim' + chat })
async function say(chat, text, wait = 2500, extra = {}) {
  const since = Date.now(), n = uid++
  await post({ update_id: n, message: { message_id: n, date: Math.floor(Date.now() / 1000), chat: { id: Number(chat), type: 'private' }, from: from(chat), ...(text != null ? { text } : {}), ...extra } })
  await sleep(wait)
  return calls(chat, since)
}
async function tap(chat, data, wait = 2500) {
  const since = Date.now(), n = uid++
  await post({ update_id: n, callback_query: { id: String(n), from: from(chat), data, message: { message_id: n, date: Math.floor(Date.now() / 1000), chat: { id: Number(chat), type: 'private' }, text: 'x' } } })
  await sleep(wait)
  return calls(chat, since)
}
const txt = cs => cs.filter(c => /^send/.test(c.method)).map(c => strip(c.text || c.caption)).join('\n---\n')
const btns = cs => cs.flatMap(c => c.buttons || [])

;(async () => {
  const mc = await MongoClient.connect(process.env.MONGO_URL)
  const db = mc.db(process.env.DB_NAME)
  const cleanup = async () => {
    for (const c of ['state', 'walletOf', 'nameOf', 'chatIdOf', 'userConversion']) await db.collection(c).deleteMany({ _id: { $in: ALL } })
    await db.collection('digitalOrders').deleteMany({ chatId: { $in: ALL.map(Number).concat(ALL) } })
    await db.collection('esimLines').deleteMany({ chatId: { $in: ALL } })
  }
  await cleanup()
  for (const id of ALL) {
    await db.collection('state').insertOne({ _id: id, userLanguage: 'en', action: 'none' })
    await db.collection('walletOf').insertOne({ _id: id, usdIn: 250, usdOut: 0 })
  }
  try {
    await db.collection('state').updateOne({ _id: B }, { $set: { action: 'submenu6' } })
    let cs = await say(B, '↩️ Back', 1500)
    await db.collection('state').updateOne({ _id: B }, { $set: { action: 'none' } })
    // open Digital Products the same way a user would land there
    await db.collection('state').updateOne({ _id: B }, { $set: { action: 'submenu6' } })
    cs = await say(B, '🇬🇧 UK eSIM — $100', 3000)
    check('1.UK pick → pay screen with summary', /UK eSIM — \$100/.test(txt(cs)) && /Unlimited calls, texts and data/.test(txt(cs)) && /One-time payment/.test(txt(cs)), txt(cs))
    check('1.no manual/QR-later promise before payment', !/10 minutes|manual/i.test(txt(cs)), txt(cs))
    const wb = btns(cs).find(b => /^👛 /.test(b))
    check('1.wallet button shown', !!wb, JSON.stringify(btns(cs)))
    const adminSince = Date.now()
    cs = await say(B, wb, 4000)
    check('2.paid → QR within 10 minutes', /Paid \$100\./.test(txt(cs)) && /within 10 minutes/.test(txt(cs)), txt(cs))
    const ord = await db.collection('digitalOrders').findOne({ chatId: { $in: [B, Number(B)] }, productKey: 'esim_uk' })
    check('2.order pending, wallet debited', ord?.status === 'pending' && (await db.collection('walletOf').findOne({ _id: B })).usdOut === 100, JSON.stringify(ord))
    const ac = await calls(ADMIN, adminSince)
    const qrBtn = ac.flatMap(c => c.inline || c.buttons || []).find(b => /Send QR/.test(typeof b === 'string' ? b : b.text))
    check('3.admin alert has 📷 Send QR', ac.some(c => /UK eSIM/.test(strip(c.text))) && (qrBtn || JSON.stringify(ac).includes(`aQR:${ord?.orderId}`)), JSON.stringify(ac).slice(0, 600))
    cs = await tap(ADMIN, `aQR:${ord.orderId}`)
    check('4.Send QR tap → asks for photo', /Send the QR code as a photo/.test(txt(cs)), txt(cs))
    cs = await say(ADMIN, 'hello', 2000)
    check('4.text while waiting → reminder', /as a photo/.test(txt(cs)), txt(cs))
    const buyerSince = Date.now()
    cs = await say(ADMIN, null, 3000, { photo: [{ file_id: 'QRSMALL', width: 90, height: 90 }, { file_id: 'QRBIG', width: 600, height: 600 }], caption: 'Activate before Friday' })
    check('5a.photo without number → asks for the number', /send the eSIM phone number/.test(txt(cs)) && (await db.collection('digitalOrders').findOne({ orderId: ord.orderId })).status === 'pending', txt(cs))
    cs = await say(ADMIN, 'not a number', 2000)
    check('5b.bad number → asks again', /doesn’t look like a phone number/.test(txt(cs)), txt(cs))
    cs = await say(ADMIN, '+44 7700 900123', 3500)
    check('5.number → confirmation', /QR \+ number \+447700900123 sent — order/.test(txt(cs)), txt(cs))
    const bc = await calls(B, buyerSince)
    const ph = bc.find(c => c.method === 'sendPhoto')
    check('5.buyer gets the photo + caption', ph && JSON.stringify(ph).includes('QRBIG') && /eSIM is ready/.test(strip(ph.caption || ph.text)) && /Your number: \+447700900123/.test(strip(ph.caption || ph.text)) && /Activate before Friday/.test(strip(ph.caption || ph.text)), JSON.stringify(bc).slice(0, 500))
    const o2 = await db.collection('digitalOrders').findOne({ orderId: ord.orderId })
    check('5.order delivered + qrFileId + phone', o2.status === 'delivered' && o2.qrFileId === 'QRBIG' && o2.phoneNumber === '+447700900123', JSON.stringify(o2))
    // USA eSIM: buy goes straight to payment
    await db.collection('state').updateOne({ _id: U }, { $set: { action: 'submenu6' } })
    cs = await say(U, '📱 eSIM', 3000)
    check('6.📱 eSIM → picker lists USA, UK, Netherlands', btns(cs).some(b => /^🇺🇸 USA eSIM — \$\d+\/month$/.test(b)) && btns(cs).includes('🇬🇧 UK eSIM — $100') && btns(cs).includes('🇳🇱 Netherlands eSIM — $100') && /Pick a country/.test(txt(cs)), JSON.stringify(btns(cs)) + txt(cs))
    cs = await say(U, btns(cs).find(b => /^🇺🇸 /.test(b)), 3000)
    const buy = btns(cs).find(b => /^🛒 Buy eSIM/.test(b))
    check('6b.USA → USA eSIM home', !!buy && !btns(cs).includes('🇬🇧 UK eSIM — $100'), JSON.stringify(btns(cs)))
    cs = await say(U, buy, 3000)
    check('7.USA buy → straight to payment (no ZIP/email/renew)', /Select payment method/.test(txt(cs)) && !/ZIP/.test(txt(cs)) && !/Email/.test(txt(cs)) && /Auto-renew: on/.test(txt(cs)), txt(cs))
  } catch (e) { check('crash', false, e.stack) } finally {
    await cleanup()
    const f = results.filter(r => !r.ok).length
    console.log(`\n${results.length - f} passed, ${f} failed`)
    await mc.close(); process.exit(f ? 1 : 0)
  }
})()
