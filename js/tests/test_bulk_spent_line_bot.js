// Bot side of the phone eSIM budget: /bulk shows "campaigns N/500" + "🛑 replace"; /bulkremind on|off toggles reminders.
// Run: cd /app/js && node tests/test_bulk_spent_line_bot.js
require('dotenv').config({ path: '/app/backend/.env' })
process.env.BULK_ESIM_WORKER = 'false'
const { MongoClient } = require('mongodb'), B = require('../bulk-esim/core'), BOT = require('../bulk-esim/bot')
let pass = 0, fail = 0
const ok = (n, c, x = '') => { c ? pass++ : fail++; console.log(`${c ? '✅' : '❌'} ${n}${c ? '' : ` — ${x}`}`) }
;(async () => {
  const cl = await MongoClient.connect(process.env.MONGO_URL), db = cl.db(process.env.DB_NAME), C = (n) => db.collection(n)
  await B.init({ db, log: () => {}, notifyAdmin: () => {} })
  await B.setConfig({ birdCheckNumber: '' }, 'test') // SIM-to-SIM checks (Bird receiver off)
  const out = [], admin = (m) => BOT.admin('ADMIN', m, async (t) => out.push(t)), R = String(1000 + Math.floor(Math.random() * 8999))
  const prevRoute = (await C('bsConfig').findOne({ _id: 'route' }))?.value || 'spenza', prevRemind = (await B.cfg()).spentRemind
  const ids = [`ESIM-BA-${R}`, `ESIM-BB-${R}`, `ESIM-BT-${R}`]
  try {
    await B.setRoute('phones')
    const base = { status: 'available', health: 'healthy', account: 'phones', replacedBy: null, stats: { submitted: 0, sent: 0 }, createdAt: new Date(), activationDate: new Date() }
    await C('bsEsims').insertMany([{ ...base, _id: ids[0], role: 'service', msisdn: `+1629111${R}`, iccid: `gw-ba${R}-1`, campaignSent: 500 }, { ...base, _id: ids[1], role: 'service', msisdn: `+1629222${R}`, iccid: `gw-ba${R}-2`, campaignSent: 123 }, { ...base, _id: ids[2], role: 'tester', msisdn: `+1629333${R}`, iccid: `gw-ba${R}-3`, campaignSent: 0 }])
    await admin('/bulk'); const o = out.pop() || ''
    const row = (id) => (o.split('\n').find(l => l.startsWith(id)) || '')
    ok('/bulk: used-up line shows campaigns 500/500 🛑 replace', /campaigns 500\/500 🛑 replace/.test(row(ids[0])), row(ids[0]))
    ok('/bulk: fresh line shows campaigns 123/500 (no replace)', /campaigns 123\/500/.test(row(ids[1])) && !/replace/.test(row(ids[1])), row(ids[1]))
    ok('/bulk: tester line has no campaigns counter', !/campaigns/.test(row(ids[2])) && row(ids[2]).includes('🧪'), row(ids[2]))
    await admin('/bulkremind off'); ok('/bulkremind off → spentRemind false', (await B.cfg()).spentRemind === false && /Done/.test(out.pop() || ''))
    await admin('/bulkremind on'); ok('/bulkremind on → spentRemind true', (await B.cfg()).spentRemind === true)
    await admin('/bulkremind maybe'); ok('/bulkremind bad arg → usage', /Use \/bulkremind off/.test(out.pop() || ''))
  } catch (e) { fail++; console.log('❌ crashed', e.stack) } finally {
    await C('bsEsims').deleteMany({ _id: { $in: ids } })
    await B.setConfig({ spentRemind: prevRemind }, 'test').catch(() => {}); await B.setRoute(prevRoute).catch(() => {})
    console.log(`\n${pass} passed, ${fail} failed`); await cl.close(); process.exit(fail ? 1 : 0)
  }
})()
