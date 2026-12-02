// Customer business email: buy (new / own domain), monthly billing, send with inline images, mini-app API auth. Run: node js/tests/test_biz_mail.js
require('dotenv').config({ path: require('path').join(__dirname, '../../backend/.env') })
const crypto = require('crypto')
const mock = (p, exports) => { const r = require.resolve(p); require.cache[r] = { id: r, filename: r, loaded: true, exports } }
const regs = [], sent = []
let resendDomains = 3
mock('../domain-service', {
  checkDomainPrice: async (d) => ({ available: true, price: d.endsWith('.com') ? 30 : 25, originalPrice: 2, registrar: 'OpenProvider' }),
  registerDomain: async (d, r) => { regs.push(d); return { success: true, registrar: r, cfZoneId: 'z1', nameservers: [] } },
  postRegistrationNSUpdate: async () => ({}), ensureCloudflare: async (d) => (d === 'nocf.com' ? { error: 'x' } : { success: true, cfZoneId: 'z2' }),
})
mock('../cf-service', { createDNSRecord: async () => ({ success: true }) })
mock('../active-slot', { singletonInterval: () => {} })
mock('axios', async (cfg) => {
  const u = cfg.url.replace('https://api.resend.com', '')
  if (cfg.method === 'get' && u === '/domains') return { data: { data: Array(resendDomains).fill({}) } }
  if (cfg.method === 'post' && u === '/domains') return { data: { id: 'rd' + Math.random(), records: [] } }
  if (cfg.method === 'post' && u === '/emails') { sent.push(cfg.data); return { data: { id: 'em1' } } }
  return { data: {} }
})
const { MongoClient } = require('mongodb')
let fail = 0
const ok = (n, c, x = '') => { if (!c) fail++; console.log(`${c ? '✅' : '❌'} ${n}${x ? ` — ${x}` : ''}`) }
;(async () => {
  const cl = await MongoClient.connect(process.env.MONGO_URL), db = cl.db(process.env.DB_NAME + '_bizmailtest'); await db.dropDatabase()
  const out = [], wallet = { 7: 100 }, owned = { 7: ['mine.com', 'nocf.com'] }
  const bot = { token: '123:ABC', sendMessage: async (id, t, o) => out.push({ id, t, o }), sendDocument: async () => {} }
  require('../biz-email').init({ db, bot, adminChatId: 'ADMIN' })
  const M = require('../biz-mail')
  M.init({ db, bot, adminChatId: 'ADMIN', selfUrl: 'https://x.test', deduct: async (c, a) => (wallet[c] >= a ? (wallet[c] -= a, { success: true }) : { success: false }), refund: async (c, a) => { wallet[c] += a }, ownDomains: async (c) => owned[c] || [], onBought: async (c, d) => owned[c].push(d) })
  let action = 'none'; const step = (message) => M.handleUser({ chatId: 7, message, action, label: '📧 Business Email', setAction: (v) => { action = v } })
  const last = () => out[out.length - 1]
  await step('📧 Business Email'); ok('menu shows $20/month', /\$20\.00\/month/.test(last().t) && action === 'bizMail:menu')
  await step('🆕 New domain + email'); await step('hello'); await step('swiftpay'); await step('.com')
  const btn = last().o.reply_markup.keyboard[0][0]; ok('customer sees normal sell price ($30), not cost', btn.includes('$30.00'), btn)
  await step(btn); ok('confirm = domain + first month', last().o.reply_markup.keyboard[0][0] === '✅ Pay $50.00')
  await step('✅ Pay $50.00')
  const b = await db.collection('bizEmailDomains').findOne({ _id: regs[0] })
  ok('bought: wallet charged $50, registered, saved as customer box', wallet[7] === 50 && b?.kind === 'customer' && b.chatId === '7' && b.status === 'verifying' && owned[7].includes(regs[0]), `${wallet[7]} ${b?.status}`)
  action = 'none'; await step('📧 Business Email'); await step('🌐 Use a domain I own')
  ok('own domains listed (bought one excluded)', last().o.reply_markup.keyboard.map(r => r[0]).join() === '🌐 mine.com,🌐 nocf.com,❌ Cancel')
  await step('🌐 nocf.com'); await step('info'); await step('✅ Pay $20.00')
  ok('domain not on our DNS → refused, not charged', /isn't on our DNS/.test(last().t) && wallet[7] === 50)
  action = 'none'; await step('📧 Business Email'); await step('🌐 Use a domain I own'); await step('🌐 mine.com'); await step('info')
  ok('own domain confirm warns about existing mail', /already receives email/.test(last().t)); await step('✅ Pay $20.00')
  ok('own domain: $20 charged, box created', wallet[7] === 30 && (await db.collection('bizEmailDomains').findOne({ _id: 'mine.com' }))?.status === 'verifying')
  resendDomains = 10; action = 'none'; await step('📧 Business Email'); await step('🆕 New domain + email'); await step('hi'); await step('acme.com'); await step(last().o.reply_markup.keyboard[0][0]); await step(last().o.reply_markup.keyboard[0][0])
  ok('Resend full → refused, not charged, admin told', /full right now/.test(last().t) && wallet[7] === 30 && out.some(o => o.id === 'ADMIN' && /slots are full/.test(o.t)))
  resendDomains = 3
  await db.collection('bizEmailDomains').updateOne({ _id: 'mine.com' }, { $set: { status: 'ready' } })
  const box = await db.collection('bizEmailDomains').findOne({ _id: 'mine.com' })
  const m = await M.send(box, { to: 'a@b.com', subject: 'Hi', html: '<p>Hello <img src="data:image/png;base64,AAAA"></p>', fromName: 'Jane', attachments: [{ filename: 'x.pdf', content: 'QUJD' }] })
  ok('send: from name+address, cid inline image, attachment, saved in Sent', sent[0].from === 'Jane <info@mine.com>' && /cid:img1/.test(sent[0].html) && sent[0].attachments.length === 2 && m.folder === 'sent')
  await M.store(box, { from: 'a@b.com', to: ['info@mine.com'], subject: 'Re: Hi', text: 'thanks', headers: { 'Message-ID': '<m1@b>' } })
  const inbox = await db.collection('bizMail').findOne({ folder: 'inbox' })
  await M.send(box, { to: 'a@b.com', subject: 'Re: Re: Hi', html: 'ok', replyTo: inbox._id })
  ok('reply threads with In-Reply-To', sent[1].headers['In-Reply-To'] === '<m1@b>')
  let r = 0; try { await M.send(box, { to: 'not-an-email', html: 'x' }) } catch (e) { r = e.status } ok('bad address rejected', r === 400)
  // billing
  const past = new Date(Date.now() - 1000)
  await db.collection('bizEmailDomains').updateOne({ _id: 'mine.com' }, { $set: { 'billing.nextChargeAt': past } }); wallet[7] = 5
  await M.bill(); ok('short wallet → paused', (await db.collection('bizEmailDomains').findOne({ _id: 'mine.com' })).status === 'paused')
  wallet[7] = 25; await M.bill(); const after = await db.collection('bizEmailDomains').findOne({ _id: 'mine.com' })
  ok('topped up → charged $20, active again, next month set', after.status === 'ready' && wallet[7] === 5 && new Date(after.billing.nextChargeAt) > new Date())
  await db.collection('bizEmailDomains').updateOne({ _id: 'mine.com' }, { $set: { 'billing.nextChargeAt': past, status: 'paused', pausedAt: new Date(Date.now() - 8 * 864e5) } }); wallet[7] = 0
  const tx = await db.collection('transactions').find({ chatId: '7' }).sort({ createdAt: 1 }).toArray()
  ok('sales records: domain $30 + email $20 (new), email $20 (own), monthly $20', JSON.stringify(tx.map(t => `${t.type}:${t.amount}`)) === JSON.stringify(['domain:30', 'business-email:20', 'business-email:20', 'business-email-renewal:20']), tx.map(t => `${t.type}:${t.amount}`).join(' '))
  await M.bill(); ok('7 days unpaid → stopped', (await db.collection('bizEmailDomains').findOne({ _id: 'mine.com' })).status === 'stopped')
  // mini app auth
  const user = JSON.stringify({ id: 7 }), auth = String(Math.floor(Date.now() / 1000))
  const check = [['auth_date', auth], ['user', user]].map(([k, v]) => `${k}=${v}`).join('\n')
  const secret = crypto.createHmac('sha256', 'WebAppData').update('123:ABC').digest(), hash = crypto.createHmac('sha256', secret).update(check).digest('hex')
  const good = new URLSearchParams({ auth_date: auth, user, hash }).toString()
  ok('valid Telegram initData accepted', M.tgUser(good)?.id === 7)
  ok('tampered initData rejected', !M.tgUser(good.replace('%3A7', '%3A8')))
  const app = require('express')(); app.use(require('express').json()); app.use('/mail', M.router())
  const srv = app.listen(0); const port = srv.address().port
  const get = (p, h) => fetch(`http://127.0.0.1:${port}/mail${p}`, { headers: h }).then(async x => [x.status, await x.json().catch(() => null)])
  ok('API without Telegram auth → 401', (await get('/api/boxes'))[0] === 401)
  const [st, js] = await get('/api/boxes', { 'X-Tg-Init': good }); ok('API boxes for the user', st === 200 && js.boxes.some(x => x.domain === regs[0]), JSON.stringify(js).slice(0, 120))
  const [s2] = await get(`/api/messages?box=mine.com`, { 'X-Tg-Init': good }); ok('stopped mailbox not readable', s2 === 404)
  ok('mini app page served', (await fetch(`http://127.0.0.1:${port}/mail/app`)).status === 200)
  srv.close(); await db.dropDatabase(); await cl.close()
  console.log(fail ? `${fail} failed` : 'all passed'); process.exit(fail ? 1 : 0)
})().catch(e => { console.log('ERR', e); process.exit(1) })
