// Plan picker before plans + 🤖 Ecsow / auto-dialer guide. Run: node js/tests/test_plan_picker_dialer_guide.js
require('dotenv').config({ path: '/app/backend/.env' })
const axios = require('axios'), { MongoClient } = require('mongodb')
const pp = require('../plan-picker'), dg = require('../dialer-guide'), pc = require('../phone-config')
const CHAT = 990000555, sleep = (ms) => new Promise(r => setTimeout(r, ms))
let n = 0, pass = 0, fail = 0
const ok = (name, c, x = '') => { c ? pass++ : fail++; console.log(`${c ? '✅' : '❌'} ${name}${x ? ` — ${x}` : ''}`) }
const tg = (text) => axios.post('http://localhost:5000/telegram/webhook', { update_id: Date.now() + (++n), message: { message_id: 4000 + n, from: { id: CHAT, is_bot: false, first_name: 'Qa' }, chat: { id: CHAT, type: 'private' }, date: Math.floor(Date.now() / 1000), text } })
;(async () => {
  // unit: cheapest plan per need
  const b = pc.getBtn('en'), cheap = (f) => pc.PLAN_ORDER.find(k => pc.isPlanAvailable(k) && pc.canAccessFeature(k, f))
  const soft = pp.recommend(pc, 'soft', 'en'), dial = pp.recommend(pc, 'dial', 'en'), fwd = pp.recommend(pc, 'fwd', 'en')
  ok('softphone → cheapest plan with SIP', soft.buttons[0] === b[{ starter: 'starterPlan', standard: 'standardPlan', pro: 'proPlan', business: 'businessPlan' }[cheap('sipCredentials')]], soft.buttons.join(' | '))
  ok('auto-dialer → own-dialer plan + built-in Bulk IVR plan', dial.buttons.length === 2 && /Ecsow/.test(dial.text) && /Bulk IVR/.test(dial.text), dial.buttons.join(' | '))
  ok('forwarding → cheapest plan with forwarding', fwd.buttons.length === 1, fwd.buttons.join(' | '))
  ok('5 languages', ['fr', 'zh', 'hi', 'fa'].every(l => pp.kindOf(pp.row(l)[1]) === 'dial' && pp.recommend(pc, 'dial', l)?.text && dg.isBtn(dg.T(l).btn)))
  const g = dg.text('en', { domain: 'sip.example.com', user: 'u123', password: 'p456', phone: '+1 (555) 000-1111' })
  ok('dialer guide: copy-ready server/user/auth/password + Ecsow steps', /<code>sip\.example\.com<\/code>/.test(g) && (g.match(/<code>u123<\/code>/g) || []).length === 2 && /<code>p456<\/code>/.test(g) && /SIP Account/.test(g))

  // bot flow through the local webhook
  const cl = await MongoClient.connect(process.env.MONGO_URL), db = cl.db(process.env.DB_NAME)
  const st = async () => (await db.collection('state').findOne({ _id: String(CHAT) })) || {}
  await db.collection('state').updateOne({ _id: String(CHAT) }, { $set: { userLanguage: 'en', action: 'none' } }, { upsert: true })
  const until = async (want) => { for (let i = 0; i < 30; i++) { const a = (await st()).action; if (a === want) return a; await sleep(400) } return (await st()).action }
  await tg('📞 Cloud IVR + SIP'); await sleep(1500)
  await tg(b.getPlan || '🛒 Get a Plan'); let a = await until('cpSelectPlan'); ok('Get a Plan → plan list (with picker)', a === 'cpSelectPlan', a)
  await tg(pp.T('en').dial); await sleep(1500); a = (await st()).action; ok('tap 🤖 Auto-dialer → stays on plan list', a === 'cpSelectPlan', a)
  await tg(dial.buttons[0]); a = await until('cpSelectCountry'); ok('tap recommended plan → country step', a === 'cpSelectCountry', a)
  ok('recommended plan saved', (await st()).cpPlanKey === cheap('sipCredentials'), (await st()).cpPlanKey)
  await db.collection('state').updateOne({ _id: String(CHAT) }, { $set: { action: 'none' } })
  await cl.close(); console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0)
})().catch(e => { console.error(e.message); process.exit(1) })
