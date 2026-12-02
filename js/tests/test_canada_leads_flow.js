// Buy Leads menu → 🇨🇦 Canada Leads → province → area code → carrier → amount → format → coupon → checkout. Run: node js/tests/test_canada_leads_flow.js
require('dotenv').config({ path: '/app/backend/.env' })
const axios = require('axios'), { MongoClient } = require('mongodb')
const en = require('../lang/en.js'), user = en.en?.user || en.user || {}
const CHAT = 990000333, sleep = (ms) => new Promise(r => setTimeout(r, ms))
let n = 0, pass = 0, fail = 0
const ok = (name, c, x = '') => { c ? pass++ : fail++; console.log(`${c ? '✅' : '❌'} ${name}${x ? ` — ${x}` : ''}`) }
const tg = (text) => axios.post('http://localhost:5000/telegram/webhook', { update_id: Date.now() + (++n), message: { message_id: 2000 + n, from: { id: CHAT, is_bot: false, first_name: 'Qa' }, chat: { id: CHAT, type: 'private' }, date: Math.floor(Date.now() / 1000), text } })
;(async () => {
  const cl = await MongoClient.connect(process.env.MONGO_URL), db = cl.db(process.env.DB_NAME)
  const st = async () => (await db.collection('state').findOne({ _id: String(CHAT) })) || {}
  const until = async (want) => { for (let i = 0; i < 40; i++) { const a = (await st()).action; if (a === want) return a; await sleep(400) } return (await st()).action }
  await db.collection('state').updateOne({ _id: String(CHAT) }, { $set: { userLanguage: 'en', action: 'none' } }, { upsert: true })
  const fmt = require('../config').buyLeadsSelectFormat?.[0] || 'Local Format'
  const steps = [
    [user.phoneNumberLeads || '🎯 Premium Targeted Leads', 'targetSelectTarget'],
    ['🇨🇦 Canada Leads', 'buyLeadsSelectArea'],
    ['Back', 'targetSelectTarget'],
    ['🇨🇦 Canada Leads', 'buyLeadsSelectArea'],
    ['Ontario', 'buyLeadsSelectAreaCode'],
    ['Mixed Area Codes', 'buyLeadsSelectCarrier'],
    ['Bell', 'buyLeadsSelectAmount'],
    ['1000', 'buyLeadsSelectFormat'],
  ]
  for (const [text, want] of steps) { await tg(text); const a = await until(want); ok(`"${text}" → ${want}`, a === want, a) }
  const s = await st()
  ok('order is Canada / Ontario / Bell / 1000, no US bank target, no names', s.country === 'Canada' && s.area === 'Ontario' && s.carrier === 'Bell' && s.amount === 1000 && !s.targetName && s.cnam === false, JSON.stringify({ c: s.country, a: s.area, cr: s.carrier, n: s.amount, t: s.targetName, cnam: s.cnam }))
  ok('price = normal lead rate', Math.abs(s.price - 1000 * Number(process.env.RATE_LEAD)) < 0.001, `${s.price}`)
  await tg(fmt); const a1 = await until('askCouponbuyLeadsSelectFormat'); ok(`format → coupon step`, a1 === 'askCouponbuyLeadsSelectFormat', a1)
  await tg('Skip'); const a2 = await until('leads-pay'); ok('skip coupon → checkout', a2 === 'leads-pay', a2)
  const v = require('../validatePhoneAlcazar')
  const r = await v('Bell', '16475213344'), r2 = await v('Telus', '16475213344')
  ok('carrier filter: Bell mobile kept for Bell, dropped for Telus', !!r && !r2, JSON.stringify(r))
  await db.collection('state').deleteOne({ _id: String(CHAT) }); await cl.close()
  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0)
})().catch(e => { console.error(e.message); process.exit(1) })
