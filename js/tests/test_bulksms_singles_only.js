// Single texts only (/bulkon singles): single texts + tests open, campaigns/bookings closed on bot, web, API and the Android app.
// Run: node js/tests/test_bulksms_singles_only.js   (needs the local app on :5000)
require('dotenv').config({ path: '/app/backend/.env' })
process.env.BULK_ESIM_WORKER = 'false'
const axios = require('axios'), { MongoClient } = require('mongodb'), B = require('../bulk-esim/core'), BOT = require('../bulk-esim/bot'), L = require('../bulk-esim/i18n').btn('en')
let pass = 0, fail = 0
const ok = (n, c, x = '') => { c ? pass++ : fail++; console.log(`${c ? '✅' : '❌'} ${n}${x ? ` — ${x}` : ''}`) }
;(async () => {
  const cl = await MongoClient.connect(process.env.MONGO_URL), db = cl.db(process.env.DB_NAME)
  await B.init({ db, log: () => {} })
  const st = await B.state(), wasClosed = st.reasons?.includes('closed'), wasCamp = !!st.campaignsClosed
  let lastOpts = null
  const out = [], send = async (_id, t, o) => { out.push(t); lastOpts = o }, admin = (m) => BOT.admin('ADMIN', m, async (t) => out.push(t))
  let action = 'bse-home'
  const ctx = (message, a = action) => ({ chatId: 990000223, msg: { from: { id: 990000223 } }, message, info: { action: a, userLanguage: 'en' }, set: async (_s, _c, k, v) => { if (k === 'action') action = v }, state: null, send, saveInfo: async () => {}, goto: {} })
  const express = require('express'), h = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(e => res.status(500).json({ message: e.message }))
  const mod = require('../cloudivr-web/bulksms').createBulkSms({ db, h, walletOps: require('../cloudivr-web/wallet').walletOps, log: () => {} })
  const app = express(), r = express.Router(); app.use(express.json()); r.use((req, _res, next) => { req.webChatId = '5000000000000997'; next() }); mod.routes(r); app.use('/api', r)
  const srv = app.listen(0), base = `http://127.0.0.1:${srv.address().port}/api`, V = { validateStatus: () => true }
  try {
    await admin('/bulkon singles')
    ok('/bulkon singles → open + campaigns closed', !(await B.closed()) && await B.campaignsClosed() && /Single texts only/.test(out.pop()))
    await admin('/bulk'); ok('/bulk shows the mode', /single texts only/.test(out.pop()))
    const cid = B.cidOf('Nomadly', 990000223)
    ok('engine: new campaign refused', (await B.createCampaign(cid, { name: 'x', content: ['hello there'], contacts: ['+12125550100'], consent: true })).error === 'campaigns_closed')
    ok('engine: new booking refused', (await B.createBooking(cid, { now: true, campaignId: 'nope' })).error === 'campaigns_closed')
    ok('engine: sending not paused (single texts flow)', (await B.ready()).paused !== true)
    ok('bot: BulkSMS home opens with the notice', await BOT.handle(ctx(L.home, 'none')) && /coming back soon/.test(out.pop() || ''))
    action = 'bse-home'
    ok('bot: New campaign → coming soon, stays home', await BOT.handle(ctx(L.newc)) && /coming back soon/.test(out.pop() || '') && action === 'bse-home')
    ok('bot: the notice carries a 🔔 Notify me button', lastOpts?.reply_markup?.inline_keyboard?.[0]?.[0]?.callback_data === 'bse-wl')
    await db.collection('bsWaitlist').deleteMany({ _id: { $in: [cid, 'CloudIVR:5000000000000997'] } })
    const cb = () => BOT.onCallback({ id: 'q', data: 'bse-wl', message: { chat: { id: 990000223 }, message_id: 1 } }, { send, lang: 'en' })
    await cb(); ok('bot: Notify me → on the waitlist', /message you here as soon as/.test(out.pop()) && await B.onWaitlist(cid))
    await cb(); ok('bot: second tap → already on the list', /already on the list/.test(out.pop()))
    action = 'bse-home'
    ok('bot: Send one SMS still opens', await BOT.handle(ctx(L.one)) && !/coming back soon|temporarily unavailable/.test(out.pop() || ''))
    const page = await axios.get(base + '/bulksms', V)
    ok('web: page opens with campaignsClosed flag', page.status === 200 && page.data.campaignsClosed === true, page.status)
    const nc = await axios.post(base + '/bulksms/campaigns', { name: 'x' }, V), ct = await axios.post(base + '/bulksms/contacts', { text: '+12125550100' }, V)
    ok('web: campaign steps refused (503 campaigns_closed)', nc.status === 503 && nc.data.error === 'campaigns_closed' && ct.status === 503 && /Single text/.test(nc.data.message), `${nc.status} ${ct.status}`)
    const one = await axios.post(base + '/bulksms/send-one', { to: '+12125550100', text: 'hi' }, V)
    ok('web: single text not blocked by the mode', one.data?.error !== 'campaigns_closed' && one.data?.error !== 'closed', JSON.stringify(one.data).slice(0, 120))
    const wl = await axios.post(base + '/bulksms/waitlist', {}, V), pg2 = await axios.get(base + '/bulksms', V)
    ok('web: Notify me → on the waitlist (page says so)', wl.data.ok === true && pg2.data.waitlisted === true, JSON.stringify(wl.data))
    await admin('/bulkon singles'); ok('admin sees the waitlist count', /waiting now/.test(out.pop()))
    const t0 = new Date()
    const api = await mod.apiCampaign('5000000000000997', { consent: true, numbers: ['+12125550100'], text: 'hi' })
    ok('CRM API: campaign refused', api.status === 503 && api.body.error === 'campaigns_closed')
    ok('Android app: campaigns paused', (await axios.get('http://localhost:5000/sms-app/config')).data.maintenance === true)
    await admin('/bulkon')
    const said = out.pop()
    ok('/bulkon → campaigns open again', !(await B.campaignsClosed()) && /campaigns \+ single texts/.test(said))
    ok('/bulkon tells the waitlist (admin sees the count)', /waiting customer\(s\) told/.test(said), said)
    const ns = await db.collection('bsNotify').find({ key: 'campaigns_open', at: { $gte: t0 } }).toArray()
    ok('each waiting customer gets one "campaigns open" message (bot + web)', ns.some(n => n.chatId === '990000223') && ns.some(n => n.chatId === '5000000000000997'), ns.map(n => n.chatId).join(','))
    ok('waitlist cleared after telling', !(await B.onWaitlist(cid)))
    await db.collection('bsNotify').updateMany({ key: 'campaigns_open', chatId: { $in: ['990000223', '5000000000000997'] } }, { $set: { sent: true, note: 'test' } })
    ok('web: flag off', (await axios.get(base + '/bulksms', V)).data.campaignsClosed === false)
    ok('engine: campaigns no longer refused for the mode', (await B.createCampaign(cid, { name: 'x', content: ['hello there'], contacts: [], consent: true })).error !== 'campaigns_closed')
  } catch (e) { fail++; console.log('❌ crashed', e.stack) } finally {
    srv.close(); await B.setCampaignsClosed(wasCamp, 'test-restore'); if (wasClosed) await B.pause('closed', 'restore'); else await B.resume('closed')
    console.log(`\n${pass} passed, ${fail} failed`); await cl.close(); process.exit(fail ? 1 : 0)
  }
})()
