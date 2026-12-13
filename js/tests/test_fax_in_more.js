// BulkSMS takes the fax row on the main menu; "📠 Fax Numbers" lives under ➕ More and still opens the fax menu.
require('dotenv').config({ path: '/app/backend/.env' })
const axios = require('axios'), { MongoClient } = require('mongodb'), fs = require('fs')
const CHAT = 990000121, LOG = '/var/log/supervisor/nodejs.out.log'
let pass = 0, fail = 0; const ok = (c, m) => { c ? pass++ : fail++; console.log(`${c ? '✓' : '✗'} ${m}`) }
const tg = (text) => axios.post('http://localhost:5000/telegram/webhook', { update_id: Date.now(), message: { message_id: Date.now() % 1e6, from: { id: CHAT, is_bot: false, first_name: 'Qa' }, chat: { id: CHAT, type: 'private' }, date: Math.floor(Date.now() / 1000), text } }).then(() => new Promise(r => setTimeout(r, 1500)))
const lastOut = () => fs.readFileSync(LOG, 'utf8').split('\n').filter(l => l.includes(`[tg-out] {"chat":"${CHAT}"`)).pop() || ''
;(async () => {
  const cl = await MongoClient.connect(process.env.MONGO_URL), db = cl.db(process.env.DB_NAME), F = require('../bot-fax-numbers')
  for (const lang of ['en', 'fr', 'zh', 'hi', 'fa']) {
    const t = require(`../lang/${lang}.js`)[lang], kb = JSON.stringify(t.o?.reply_markup?.keyboard || []), fax = F.T(lang).menu
    ok(kb.includes(t.user.bulkSmsNew) && !kb.includes(fax), `${lang}: main menu has BulkSMS, not ${fax}`)
    if (!['en', 'fr'].includes(lang)) continue
    await db.collection('state').updateOne({ _id: String(CHAT) }, { $set: { action: 'none', userLanguage: lang } }, { upsert: true })
    await tg(t.user.more); ok(lastOut().includes(fax), `${lang}: ${fax} is under ➕ More`)
    await tg(fax); ok(/Fax/i.test(lastOut()) && lastOut().includes(F.T(lang).buy), `${lang}: tapping it opens the fax menu`)
  }
  await db.collection('state').deleteOne({ _id: String(CHAT) }); await cl.close()
  console.log(`${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0)
})().catch(e => { console.error(e.message); process.exit(1) })
