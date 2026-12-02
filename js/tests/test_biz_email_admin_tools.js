// /bizemails 🔍 Check + 🛑 Turn off buttons. Run: node js/tests/test_biz_email_admin_tools.js
require('dotenv').config({ path: require('path').join(__dirname, '../../backend/.env') })
const mock = (p, exports) => { const r = require.resolve(p); require.cache[r] = { id: r, filename: r, loaded: true, exports } }
mock('../active-slot', { singletonInterval: () => {} })
const api = []
let dnsStatus = 3, rsStatus = 'pending'
const ax = async (cfg) => {
  api.push(`${cfg.method} ${cfg.url.replace('https://api.resend.com', '')}`)
  if (cfg.url.includes('gone')) throw Object.assign(new Error('404'), { response: { status: 404 } })
  if (cfg.method === 'get' && cfg.url.endsWith('/domains')) return { data: { data: [1, 2, 3] } }
  if (cfg.method === 'get') return { data: { status: rsStatus, records: [{ record: 'Receiving', status: rsStatus }, { record: 'DKIM', status: rsStatus }] } }
  return { data: {} }
}
ax.get = async (u, { params }) => ({ data: params.type === 'NS' ? { Status: dnsStatus } : { Status: dnsStatus, Answer: dnsStatus ? [] : [{ data: '10 receive.forge.rmta.net.' }] } })
mock('axios', ax)
const { MongoClient } = require('mongodb')
let fail = 0
const ok = (n, c, x = '') => { if (!c) fail++; console.log(`${c ? '✅' : '❌'} ${n}${x ? ` — ${x}` : ''}`) }
;(async () => {
  const cl = await MongoClient.connect(process.env.MONGO_URL), db = cl.db(process.env.DB_NAME + '_bizemailtools'); await db.dropDatabase()
  const out = [], acks = []
  let cb
  const bot = { on: (e, f) => { if (e === 'callback_query') cb = f }, sendMessage: async (id, t, o) => { out.push({ id, t, o }) }, answerCallbackQuery: async (id, o) => acks.push(o?.text) }
  const B = require('../biz-email'); B.init({ db, bot, adminChatId: 'ADMIN' })
  const c = db.collection('bizEmailDomains'), now = new Date()
  await c.insertMany([
    { _id: 'slow.xyz', local: 'hi', status: 'verifying', resendId: 'r1', createdAt: now },
    { _id: 'old.click', local: 'info', status: 'ready', resendId: 'gone', createdAt: now },
    { _id: 'cust.shop', local: 'hello', kind: 'customer', chatId: '555', status: 'ready', resendId: 'r3', createdAt: now },
    { _id: 'dead.top', local: 'x', status: 'stopped', createdAt: now },
  ])
  const press = async (data, from = 'ADMIN') => { out.length = 0; await cb({ id: 'q', data, from: { id: from } }); await new Promise(r => setTimeout(r, 50)) }
  await B.handle({ chatId: 'ADMIN', message: '/bizemails', action: 'none', setAction: () => {} })
  const kbRows = out[0].o.reply_markup.inline_keyboard
  ok('list has check + turn-off buttons for active domains only', kbRows.length === 3 && kbRows[0][0].callback_data.startsWith('bem:c:') && kbRows.every(r => r[1].callback_data.startsWith('bem:x:')))
  ok('stopped domain shown as off', /dead\.top<\/b> — 🛑 off/.test(out[0].t))
  await press('bem:c:slow.xyz', '999'); ok('non-admin refused', acks.pop() === '⛔ Admin only.' && !out.length)
  await press('bem:c:slow.xyz'); ok('check: waiting on registry', /Registry has published it — not yet/.test(out[0].t) && /domain registry/.test(out[0].t), out[0]?.t)
  ok('check re-asks Resend to verify', api.includes('post /domains/r1/verify'))
  dnsStatus = 0; rsStatus = 'verified'
  await press('bem:c:slow.xyz'); ok('check: live once verified', /🎉 Live/.test(out[0].t) && (await c.findOne({ _id: 'slow.xyz' })).status === 'ready')
  await press('bem:c:old.click'); ok('check: Resend-deleted domain flagged', /Missing from Resend/.test(out[0].t))
  await press('bem:x:old.click'); ok('turn off asks to confirm', /Turn off email/.test(out[0].t) && out[0].o.reply_markup.inline_keyboard[0][0].callback_data === 'bem:y:old.click')
  await press('bem:n:old.click'); ok('keep leaves it on', (await c.findOne({ _id: 'old.click' })).status === 'ready')
  await press('bem:y:old.click'); ok('turn off works even if already gone from Resend', (await c.findOne({ _id: 'old.click' })).status === 'stopped' && /is off\. Resend now uses 3 of 10/.test(out[0].t), out[0]?.t)
  await press('bem:x:cust.shop'); ok('customer mailbox warning', /paid mailbox/.test(out[0].t))
  await press('bem:y:cust.shop'); ok('customer turned off, Resend delete called, customer told', api.includes('delete /domains/r3') && out.some(m => m.id === '555' && /turned off/.test(m.t)))
  await press('bem:y:cust.shop'); ok('second tap does nothing', acks.pop() === 'Already off' && !out.length)
  await db.dropDatabase(); await cl.close()
  console.log(fail ? `${fail} failed` : 'all passed'); process.exit(fail ? 1 : 0)
})().catch(e => { console.error(e); process.exit(1) })
