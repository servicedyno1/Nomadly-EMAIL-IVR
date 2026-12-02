// Admin business email: suggestions → confirm → buy → Resend receiving + DNS → verified notice → inbound forward. Run: node js/tests/test_biz_email.js
require('dotenv').config({ path: require('path').join(__dirname, '../../backend/.env') })
const mock = (p, exports) => { const r = require.resolve(p); require.cache[r] = { id: r, filename: r, loaded: true, exports } }
const regs = [], dns = [], api = []
mock('../domain-service', {
  checkDomainPrice: async (d) => ({ available: !d.startsWith('swiftpay.') || d === 'swiftpay.io', price: 30, originalPrice: d.endsWith('.xyz') ? 1.2 : d.endsWith('.sbs') ? 1.5 : 9, registrar: 'OpenProvider' }),
  registerDomain: async (d, r, ns) => { regs.push([d, r, ns]); return { success: true, registrar: r, cfZoneId: 'z1', nameservers: ['a.ns', 'b.ns'] } },
  postRegistrationNSUpdate: async () => ({ success: true }),
})
mock('../cf-service', { createDNSRecord: async (...a) => { dns.push(a); return { success: true } } })
mock('../active-slot', { singletonInterval: () => {} })
let status = 'pending'
mock('axios', async (cfg) => { api.push(`${cfg.method} ${cfg.url.replace('https://api.resend.com', '')}`); if (cfg.method === 'post' && cfg.url.endsWith('/domains')) return { data: { id: 'rd1', records: [{ record: 'Receiving', type: 'MX', name: '@', value: 'inbound-smtp.us-east-1.amazonaws.com', priority: 10 }, { record: 'DKIM', type: 'TXT', name: 'resend._domainkey', value: 'p=abc' }] } }; if (cfg.method === 'get') return { data: { id: 'rd1', status, capabilities: { receiving: 'enabled' } } }; return { data: {} } })
const { MongoClient } = require('mongodb')
let fail = 0
const ok = (n, c, x = '') => { if (!c) fail++; console.log(`${c ? '✅' : '❌'} ${n}${x ? ` — ${x}` : ''}`) }
;(async () => {
  const cl = await MongoClient.connect(process.env.MONGO_URL), db = cl.db(process.env.DB_NAME + '_bizemailtest'); await db.dropDatabase()
  const out = [], docs = []
  const bot = { sendMessage: async (id, t, o) => { out.push({ id, t, o }) }, sendDocument: async (id, url) => docs.push(url) }
  const B = require('../biz-email'); B.init({ db, bot, adminChatId: 'ADMIN' })
  let action = 'none'; const setAction = (v) => { action = v }
  const step = (message) => B.handle({ chatId: 'ADMIN', message, action, label: '📧 Create business email', setAction })
  ok('button starts the flow', await step('📧 Create business email') && action === 'bizEmail:local')
  ok('bad name refused', await step('hi there!') && action === 'bizEmail:local')
  await step('hello')
  ok('asks for the domain word next', action === 'bizEmail:word' && /name for the domain/.test(out[out.length - 1].t))
  ok('bad word refused', await step('swift pay!') && action === 'bizEmail:word')
  await step('swiftpay')
  ok('asks for preferred ending', action === 'bizEmail:tld' && out[out.length - 1].o.reply_markup.keyboard.some(r => r[0] === '.com'))
  await step('💸 Cheapest (any ending)')
  let btns = out[out.length - 1].o.reply_markup.keyboard.map(r => r[0])
  ok('any ending: 5 cheapest swiftpay ideas, .xyz first, taken swiftpay.* excluded', btns.length === 6 && btns[0].includes('.xyz — $1.20') && !btns.some(b => b.startsWith('🌐 swiftpay.')), btns.slice(0, 3).join(' | '))
  await step('swiftpay.io')
  btns = out[out.length - 1].o.reply_markup.keyboard.map(r => r[0])
  ok('typed full domain is checked and shown first (even if pricier)', btns[0] === '🌐 swiftpay.io — $9.00', btns.slice(0, 2).join(' | '))
  await step('swiftpay.com')
  ok('typed domain taken → says so, offers .com ideas', /swiftpay.com isn't available/.test(out[out.length - 1].t) && out[out.length - 1].o.reply_markup.keyboard.every(r => r[0] === '❌ Cancel' || r[0].includes('.com ')))
  await step('swiftpay'); await step('.xyz')
  btns = out[out.length - 1].o.reply_markup.keyboard.map(r => r[0])
  ok('preferred ending .xyz only', btns.slice(0, -1).every(b => b.includes('.xyz ')) && btns.length === 6)
  await step(btns[0])
  ok('confirm shows price + auto-renew off', action === 'bizEmail:confirm' && /auto-renew off/.test(out[out.length - 1].t))
  const dom = btns[0].match(/🌐 (\S+)/)[1]
  ok('wrong reply does not buy', await step('yes') && regs.length === 0)
  await step(`✅ Buy ${dom} ($1.20)`)
  ok('registered on Cloudflare DNS', regs.length === 1 && regs[0][0] === dom && regs[0][2] === 'cloudflare')
  ok('Resend receiving-only domain created', api.includes('post /domains') && api.includes('post /domains/rd1/verify'))
  ok('MX at the root + DKIM added in Cloudflare', dns.some(a => a[1] === 'MX' && a[2] === dom && a[6] === 10) && dns.some(a => a[1] === 'TXT' && a[2] === `resend._domainkey.${dom}`))
  ok('admin told it is being set up', /hello@/.test(out[out.length - 1].t) && /Email setup started/.test(out[out.length - 1].t))
  await B.tick(); ok('not live while pending', (await db.collection('bizEmailDomains').findOne({ _id: dom })).status === 'verifying')
  status = 'verified'; await B.tick()
  ok('live notice once verified', (await db.collection('bizEmailDomains').findOne({ _id: dom })).status === 'ready' && /is live/.test(out[out.length - 1].t))
  const n = out.length
  await B.forward({ from: 'Bob <bob@x.com>', to: [`anything@${dom}`], subject: 'Hi <there>', text: 'Hello admin' }, [{ filename: 'a.pdf', download_url: 'https://x/a.pdf' }])
  ok('any address @domain forwarded with attachment', out.length === n + 1 && /Hi &lt;there&gt;/.test(out[n].t) && /Hello admin/.test(out[n].t) && docs.length === 1)
  await B.forward({ from: 'Spenza <support@spenza.com>', to: [`info@${dom}`], subject: 'Welcome', html: '<style>p{}</style><table><tr><td><p>Verify your email.</p><a href="https://web.spenza.com/activate?token=1&amp;e=2"><span>Activate account</span></a></td></tr></table>' })
  const m = out[out.length - 1]
  ok('HTML email: clickable link + button + full email file', m.t.includes('<a href="https://web.spenza.com/activate?token=1&amp;e=2">Activate account</a>') && m.o.reply_markup.inline_keyboard[0][0].url === 'https://web.spenza.com/activate?token=1&e=2' && !m.t.includes('p{}') && docs.length === 2, m.t.slice(-160))
  const n2 = out.length
  await B.forward({ from: 'x', to: ['someone@cloudivr.net'], subject: 's', text: 't' })
  ok('other domains are not forwarded', out.length === n2)
  ok('/bizemails lists it', /hello@/.test(await B.listText()) && /live/.test(await B.listText()))
  await db.dropDatabase(); await cl.close()
  console.log(fail ? `${fail} failed` : 'all passed'); process.exit(fail ? 1 : 0)
})().catch(e => { console.log('ERR', e); process.exit(1) })
