// Bot side of "return usage": notice buttons rendered as inline keyboard, bse-unlock (wallet debit / low balance / no double charge),
// bse-again / bse-fu open the wizard, home "Repeat last campaign" only after a completed campaign. Does NOT wipe collections.
// Run: cd /app/js && node tests/test_bulk_return_usage_bot.js
process.env.BULK_ESIM_WORKER = 'false'; process.env.CHAT_BOT_BRAND = 'Nomadly'
require('dotenv').config({ path: require('path').join(__dirname, '../../backend/.env') })
const { MongoClient } = require('mongodb')
const B = require('../bulk-esim/core'), bot = require('../bulk-esim/bot'), { btn, t } = require('../bulk-esim/i18n')
let pass = 0, fail = 0
const ok = (c, m, x = '') => { c ? pass++ : fail++; console.log(`${c ? '✅' : '❌'} ${m}${c ? '' : ` — ${x}`}`) }
;(async () => {
  const cli = await MongoClient.connect(process.env.MONGO_URL, { serverApi: { version: '1', strict: true, deprecationErrors: true } }), db = cli.db(process.env.DB_NAME), C = (n) => db.collection(n)
  await bot.init({ db, log: () => {}, notifyAdmin: () => {} })
  // set NDB without starting the shared notice queue loops
  const si = global.setInterval, st0 = global.setTimeout; const loops = []
  global.setInterval = (f) => { loops.push(f); return { unref() {} } }; global.setTimeout = (f, ms) => (ms >= 60000 ? { unref() {} } : st0(f, ms))
  const sent = [], fakeBot = { sendMessage: async (chatId, text, o) => { sent.push({ chatId, text, o }); return { message_id: sent.length } } }
  bot.startNotices(fakeBot, db); global.setInterval = si; global.setTimeout = st0
  const R = String(100000 + Math.floor(Math.random() * 899999)), USER = Number(`77${R}`), cid = B.cidOf('Nomadly', USER), cp = `cp_rub${R}`, E1 = `ESIM-RUB-${R}`
  const nums = Array.from({ length: 120 }, (_, i) => `+1212556${R.slice(0, 1)}${String(i).padStart(3, '0')}`)
  const st = { action: 'none', userLanguage: 'en' }, out = []
  const send = async (id, text, o) => { out.push({ id, text, o }); return { message_id: out.length } }
  const ctx = { set: async (_s, _c, k, v) => { st[k] = v }, state: {}, saveInfo: async (k, v) => { st[k] = v }, send, lang: 'en' }
  const tap = (data) => bot.onCallback({ data, message: { chat: { id: USER }, message_id: 1, text: 'q' } }, ctx)
  const say = (message) => bot.handle({ chatId: USER, msg: { chat: { id: USER } }, message, info: { ...st }, ...ctx, goto: {}, bot: {} })
  const wasClosed = await B.campaignsClosed()
  try {
    if (wasClosed) await B.setCampaignsClosed(false)
    await say('/esimsms')
    const kb0 = JSON.stringify(out[out.length - 1]?.o?.reply_markup?.keyboard || [])
    ok(!kb0.includes(t('en', 'repeat_btn')), 'home: no Repeat button before a completed campaign', kb0.slice(0, 200))
    ok(/Two-way/.test(out[out.length - 1]?.text || ''), 'home text has Two-way line')
    await C('bsEsims').insertOne({ _id: E1, role: 'service', status: 'available', health: 'healthy', msisdn: `+1629556${R.slice(0, 4)}`, account: 'spenza1', iccid: `rub-${R}`, stats: {}, createdAt: new Date() })
    await C('bsCampaigns').insertOne({ _id: cp, cid, name: 'TEST_Promo', status: 'completed', content: ['TEST sale is on today'], optOut: true, replies: false, createdAt: new Date(Date.now() - 864e5), completedAt: new Date(), stats: {} })
    await C('bsMessages').insertMany(nums.map((to, i) => ({ _id: `m_rub${R}${i}`, cid, campaignId: cp, esimId: E1, to, from: `+1629556${R.slice(0, 4)}`, direction: 'out', status: 'sent', submittedAt: new Date(), sentAt: new Date(), body: 'TEST' })))
    await C('bsSessions').insertMany(nums.map((to, i) => ({ _id: `s_rub${R}${i}`, cid, to, esimId: E1, status: 'active', lastActivityAt: new Date(), expiresAt: new Date(Date.now() + 864e5) })))
    for (const [i, txt] of [[0, 'Yes'], [1, 'Price?'], [2, 'Info']]) await B.onWebhook('x', {}, { Message_ID: `rub-${R}-${i}`, From: nums[i], Owner: `+1629556${R.slice(0, 4)}`, Message_Body: txt }, { verified: true })
    await B.nextSteps(await C('bsCampaigns').findOne({ _id: cp }))
    // render queued notices through the bot loop
    sent.length = 0; for (let k = 0; k < 3; k++) for (const f of loops) await f()
    const mine = sent.filter(s => String(s.chatId) === String(USER))
    const smp = mine.find(s => /bse-unlock:/.test(JSON.stringify(s.o?.reply_markup || {})))
    ok(!!smp, 'notice with unlock button rendered as inline keyboard', JSON.stringify(mine.map(m => m.text.slice(0, 40))))
    const nx = mine.find(s => /bse-again:/.test(JSON.stringify(s.o?.reply_markup || {})))
    ok(nx && /bse-fu:/.test(JSON.stringify(nx.o.reply_markup)) && nx.o.reply_markup.inline_keyboard.flat().some(b => b.text.includes('3')), 'n_next: Send again + Text the 3 who replied buttons', JSON.stringify(nx?.o))
    // low balance
    await C('walletOf').updateOne({ _id: String(USER) }, { $set: { usdIn: 5, usdOut: 0 } }, { upsert: true })
    out.length = 0; await tap(`bse-unlock:${cp}`)
    ok(out.some(m => m.text === t('en', 'err_unlock_low', 20, 5)), 'unlock with $5 → low-balance message', out.map(m => m.text).join('|'))
    ok((await C('bsCampaigns').findOne({ _id: cp })).replies !== true, 'campaign still locked after low balance')
    await C('walletOf').updateOne({ _id: String(USER) }, { $set: { usdIn: 50, usdOut: 0 } })
    await tap(`bse-unlock:${cp}`)
    const w1 = await C('walletOf').findOne({ _id: String(USER) })
    ok(w1.usdIn - w1.usdOut === 30, 'unlock debits $20 from wallet', JSON.stringify(w1))
    ok((await C('bsMessages').countDocuments({ campaignId: cp, status: 'kept' })) === 0, 'held replies delivered')
    out.length = 0; await tap(`bse-unlock:${cp}`)
    const w2 = await C('walletOf').findOne({ _id: String(USER) })
    ok(w2.usdIn - w2.usdOut === 30 && out.some(m => m.text === t('en', 'err_unlock_done')), 'second unlock: no charge, already-unlocked message', JSON.stringify(w2) + out.map(m => m.text).join('|'))
    // home now shows Repeat
    out.length = 0; st.action = 'none'; await say('/esimsms')
    ok(JSON.stringify(out[out.length - 1]?.o?.reply_markup?.keyboard || []).includes(t('en', 'repeat_btn')), 'home: Repeat last campaign shown after a completed campaign')
    // send again
    out.length = 0; await tap(`bse-again:${cp}`)
    const nc = await C('bsCampaigns').findOne({ cid, _id: { $ne: cp } }, { sort: { createdAt: -1 } })
    ok(st.action === 'bse-test' || (nc && nc.content?.[0]?.includes('sale')), 'Send again → new campaign with same text, at test step', `${st.action} ${out.map(m => m.text.slice(0, 80)).join('|')}`)
    if (nc) await C('bsCampaigns').deleteOne({ _id: nc._id })
    // text repliers
    out.length = 0; st.action = 'none'; await tap(`bse-fu:${cp}`)
    ok(st.action === 'bse-content' && out.some(m => m.text === t('en', 'fu_content_q', 3)), 'Text who replied → asks message for 3', `${st.action} ${out.map(m => m.text.slice(0, 80)).join('|')}`)
    const d = await C('bsDrafts').findOne({ _id: cid }).catch(() => null)
    ok(!d || (d.followUp === true && d.contacts.length === 3), 'draft marked followUp with 3 contacts', JSON.stringify(d && { f: d.followUp, n: d.contacts?.length }))
    // follow-up text → campaign below minimum is allowed
    out.length = 0; await say('TEST thanks for replying, here is 10% off')
    for (let k = 0; k < 3 && st.action !== 'bse-test'; k++) { const last = out[out.length - 1]; const first = last?.o?.reply_markup?.keyboard?.[0]?.[0]; if (!first) break; await say(typeof first === 'string' ? first : first.text) }
    const fc = await C('bsCampaigns').findOne({ cid, _id: { $ne: cp } }, { sort: { createdAt: -1 } })
    ok(fc && fc.volume === 3, 'follow-up campaign to the 3 repliers created (no minimum)', `${st.action} ${JSON.stringify(fc && { v: fc.volume })} ${out.map(m => m.text.slice(0, 70)).join('|')}`)
    if (fc) await C('bsCampaigns').deleteOne({ _id: fc._id })
    // Repeat label from home
    out.length = 0; st.action = 'bse-home'; await say(t('en', 'repeat_btn'))
    const nc2 = await C('bsCampaigns').findOne({ cid, _id: { $ne: cp } }, { sort: { createdAt: -1 } })
    ok(nc2 && nc2.content?.[0]?.includes('sale') && nc2.volume === 120, 'Repeat last campaign → new campaign, 120 numbers, same text', JSON.stringify(nc2 && { v: nc2.volume }) + out.map(m => m.text.slice(0, 80)).join('|'))
  } catch (e) { fail++; console.log('❌ crashed', e.stack) } finally {
    if (wasClosed) await B.setCampaignsClosed(true)
    await C('bsMessages').deleteMany({ cid }); await C('bsSessions').deleteMany({ cid }); await C('bsCampaigns').deleteMany({ cid }); await C('bsNotify').deleteMany({ chatId: { $in: [USER, String(USER)] } })
    await C('bsEsims').deleteOne({ _id: E1 }); await C('walletOf').deleteOne({ _id: String(USER) }); await C('state').deleteOne({ _id: String(USER) }).catch(() => {})
    for (const c of ['bsDrafts', 'bsCustomers']) await C(c).deleteMany({ _id: cid }).catch(() => {})
    await C('transactions').deleteMany({ chatId: { $in: [USER, String(USER)] } }).catch(() => {})
    console.log(`\n${pass} passed, ${fail} failed`); await cli.close(); process.exit(fail ? 1 : 0)
  }
})()
