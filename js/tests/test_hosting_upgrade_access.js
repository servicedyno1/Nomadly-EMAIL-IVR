// Hosting upgrade is reachable from 💳 My Plan / Billing and the plan view (weekly → monthly, Premium → Golden).
// Run: cd /app/js && node tests/test_hosting_upgrade_access.js   (needs the local app on :5000)
require('dotenv').config({ path: '/app/backend/.env' })
const axios = require('axios'), { MongoClient } = require('mongodb')
const en = require('../lang/en.js').en
const CHAT = 990000222, DOMAIN = 'upgrade-access-qa.com', sleep = (ms) => new Promise(r => setTimeout(r, ms))
let n = 0, pass = 0, fail = 0
const ok = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(`${cond ? '✅' : '❌'} ${name}${extra ? ` — ${extra}` : ''}`) }
const tg = async (text) => { await axios.post('http://localhost:5000/telegram/webhook', { update_id: Date.now() + (++n), message: { message_id: 3000 + n, from: { id: CHAT, is_bot: false, first_name: 'Qa' }, chat: { id: CHAT, type: 'private' }, date: Math.floor(Date.now() / 1000), text } }); await sleep(1500) }
;(async () => {
  const cl = await MongoClient.connect(process.env.MONGO_URL), db = cl.db(process.env.DB_NAME)
  const st = async () => (await db.collection('state').findOne({ _id: String(CHAT) })) || {}
  const setPlan = (plan) => db.collection('cpanelAccounts').updateOne({ _id: 'qa-upg-1' }, { $set: { chatId: String(CHAT), domain: DOMAIN, plan, cpUser: 'qaupg', expiryDate: new Date(Date.now() + 6 * 86400000), createdAt: new Date(), deleted: false } }, { upsert: true })
  await db.collection('state').updateOne({ _id: String(CHAT) }, { $set: { userLanguage: 'en', action: 'none' } }, { upsert: true })
  try {
    // Weekly plan: upgrade from My Plan / Billing
    await setPlan('Premium Anti-Red (1-Week)')
    await tg(en.user.billingMenu)
    ok('My Plan / Billing opens', (await st()).action === 'billingMenu', (await st()).action)
    await tg(en.t.billingUpgradeBtn(DOMAIN))
    const s1 = await st()
    ok('⬆️ Upgrade — domain opens the upgrade options', s1.action === 'confirmUpgradeHosting' && s1.selectedHostingDomain === DOMAIN, `${s1.action} ${s1.selectedHostingDomain}`)
    // Plan view → ⬆️ Upgrade Hosting
    await db.collection('state').updateOne({ _id: String(CHAT) }, { $set: { action: 'viewHostingPlan', selectedHostingDomain: DOMAIN } })
    await tg(en.user.upgradeHostingPlan)
    ok('⬆️ Upgrade Hosting from the plan view opens the options', (await st()).action === 'confirmUpgradeHosting', (await st()).action)
    // Web panel deep link /start upgrade_<base64url domain>
    await db.collection('state').updateOne({ _id: String(CHAT) }, { $set: { action: 'none' } })
    await tg(`/start upgrade_${Buffer.from(DOMAIN).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_')}`)
    ok('web panel "Upgrade" link opens the options in the bot', (await st()).action === 'confirmUpgradeHosting', (await st()).action)
    // Golden plan: no upgrade path
    await setPlan('Golden Anti-Red HostPanel (30 Days)')
    await db.collection('state').updateOne({ _id: String(CHAT) }, { $set: { action: 'none' } })
    await tg(en.user.billingMenu)
    await tg(en.t.billingUpgradeBtn(DOMAIN))
    ok('Golden plan: nothing to upgrade to (no options shown)', (await st()).action !== 'confirmUpgradeHosting', (await st()).action)
    // Lang keys in every locale
    for (const l of ['en', 'fr', 'zh', 'hi', 'fa']) { const m = require(`../lang/${l}.js`)[l]; ok(`${l}: upgrade labels present`, typeof m.t.billingUpgradeBtn === 'function' && !!m.t.planViewUpgradeHint && !!m.t.upgradeTargetGolden) }
  } finally {
    await db.collection('cpanelAccounts').updateOne({ _id: 'qa-upg-1' }, { $set: { deleted: true } })
    console.log(`\n${pass} passed, ${fail} failed`); await cl.close(); process.exit(fail ? 1 : 0)
  }
})().catch(e => { console.error(e.message); process.exit(1) })
