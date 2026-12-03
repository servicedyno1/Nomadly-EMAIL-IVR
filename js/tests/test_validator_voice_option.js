// Validate PhoneLeads → USA → paste numbers → Voice option is selectable (no "Coming Soon") → carrier step. Run: node js/tests/test_validator_voice_option.js
require('dotenv').config({ path: '/app/backend/.env' })
const axios = require('axios'), { MongoClient } = require('mongodb')
const L = require('../lang/en.js').en
const CHAT = 990000444, sleep = (ms) => new Promise(r => setTimeout(r, ms))
let n = 0, pass = 0, fail = 0
const ok = (name, c, x = '') => { c ? pass++ : fail++; console.log(`${c ? '✅' : '❌'} ${name}${x ? ` — ${x}` : ''}`) }
const tg = (text) => axios.post('http://localhost:5000/telegram/webhook', { update_id: Date.now() + (++n), message: { message_id: 3000 + n, from: { id: CHAT, is_bot: false, first_name: 'Qa' }, chat: { id: CHAT, type: 'private' }, date: Math.floor(Date.now() / 1000), text } })
;(async () => {
  const cl = await MongoClient.connect(process.env.MONGO_URL), db = cl.db(process.env.DB_NAME)
  const st = async () => (await db.collection('state').findOne({ _id: String(CHAT) })) || {}
  const until = async (want) => { for (let i = 0; i < 40; i++) { const a = String((await st()).action || '').trim(); if (a === want) return a; await sleep(400) } return String((await st()).action || '').trim() }
  await db.collection('state').updateOne({ _id: String(CHAT) }, { $set: { userLanguage: 'en', action: 'none' } }, { upsert: true })
  const voice = L.validatorSelectSmsVoice[1]
  ok('Voice label shows $40/1,000', /Voice — mobiles \+ landlines · \$40\/1,000/.test(voice), voice)
  const steps = [[L.user.phoneNumberLeads.replace('Buy Phone Leads', '') && '📱 SMS Leads', null], ['✅📲 Validate PhoneLeads', 'validatorSelectCountry'], ['USA', 'validatorPhoneNumber'], ['+12127363100\n+16502530000\n+16475213344', 'validatorSelectSmsVoice'], [voice, 'validatorSelectCarrier']]
  for (const [text, want] of steps) { await tg(text); if (!want) { await sleep(1500); continue } const a = await until(want); ok(`"${text.slice(0, 30)}" → ${want}`, a === want, a) }
  ok('voice validation remembered for checkout', (await st()).validateVoice === true)
  const fmt = require('../config').validatorSelectFormat?.[0] || 'Local Format'
  for (const [pick, names] of [['Yes', true], ['No', false]]) {
    await db.collection('state').updateOne({ _id: String(CHAT) }, { $set: { action: 'validatorSelectCarrier' } })
    await tg('Mixed Carriers'); let a = await until('validatorSelectCnam'); ok(`carrier → owner-name question (free)`, a === 'validatorSelectCnam', a)
    await tg(pick); a = await until('validatorSelectFormat'); const s1 = await st()
    ok(`names ${pick} → $40/1,000 for 3 numbers ($0.12), names=${names}`, a === 'validatorSelectFormat' && Math.abs(s1.price - 0.12) < 1e-9 && s1.cnam === names, JSON.stringify({ a, price: s1.price, cnam: s1.cnam }))
  }
  await tg(fmt); const a3 = await until('askCouponvalidatorSelectFormat'); ok('format → coupon', a3 === 'askCouponvalidatorSelectFormat', a3)
  await db.collection('state').updateOne({ _id: String(CHAT) }, { $set: { action: 'none' } })
  await cl.close(); console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0)
})().catch(e => { console.error(e.message); process.exit(1) })
