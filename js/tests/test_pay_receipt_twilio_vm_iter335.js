// Iteration 335 harness: keypad payment receipt (ob-actions.payReceipt + mollie settle) and Twilio voicemail-after-beep
// (dialTwilio machineDetection + /twilio/bulk-ivr AnsweredBy=machine_end_beep). All side effects are stubbed.
process.env.NODE_ENV = process.env.NODE_ENV || 'development'
const path = require('path')
const fs = require('fs')
const stub = (mod, exp) => { const p = require.resolve(path.join(__dirname, '..', mod)); require.cache[p] = { id: p, filename: p, loaded: true, exports: exp } }
const sent = { sms: [], mail: [], push: [], db: [] }
stub('spenza.js', { sendSms: async (chatId, from, to, text) => { sent.sms.push({ chatId, from, to, text }); return to === '+15550000000' ? { error: 'nope' } : { log: {} } } })
stub('cloudivr-web/notify.js', { push: async (chatId, text) => { sent.push.push(text) } })
stub('msg-watch.js', { register: () => {}, gate: async () => ({ act: 'send' }) })
const auth = require('../cloudivr-web/auth'); auth.sendMail = async (to, subject, html) => { sent.mail.push({ to, subject, html }); return true }
const mailer = require('../mailer'); mailer.sendViaBrevo = async (m) => { sent.mail.push({ to: m.to, subject: m.subject }); return {} }

const store = {}
const coll = (n) => ({
  findOne: async (q) => (n === 'webAccounts' ? { email: 'owner@biz.com', company: 'Biz Co' } : n === 'walletOf' ? { usdIn: 10, usdOut: 0 } : null),
  updateOne: async (q, u) => { sent.db.push({ n, q, u }); return { modifiedCount: 1, matchedCount: 1 } },
  insertOne: async (d) => { sent.db.push({ n, ins: d }); return { insertedId: 'x' } },
  find: () => ({ sort: () => ({ limit: () => ({ toArray: async () => [] }) }), toArray: async () => [] }),
  createIndex: async () => {},
})
const db = { collection: coll }
const sleep = (ms) => new Promise(r => setTimeout(r, ms))

;(async () => {
  let pass = 0, fail = 0
  const ok = (c, m) => { if (c) { pass++; console.log('✅', m) } else { fail++; console.log('❌', m) } }
  const ob = require('../ob-actions')

  // --- payReceipt ---
  const dep = { chatId: '77', ref: 'ivp_test1', kind: 'ivrpay', payer: 'Jane +14155550100', campaignId: 'c1', phone: '+14155550100', smsFrom: 'mn_1', leadIndex: 0, description: 'Deposit', amountUsd: 27.1, currency: 'EUR', amountCharged: '25.00' }
  const r1 = await ob.payReceipt(dep, { method: 'applepay', details: {} }, db)
  const sms = sent.sms[0]
  ok(sms && sms.from === 'mn_1' && sms.to === '+14155550100', 'receipt texted to dep.phone from dep.smsFrom')
  ok(sms && sms.text.startsWith('Payment received: 25.00 EUR for Deposit') && sms.text.includes('Biz Co') && sms.text.includes('ivp_test1'), `receipt text: ${sms?.text}`)
  ok(r1.sms === true, 'payReceipt returns sms:true')
  const m = sent.mail.find(x => x.to === 'owner@biz.com')
  ok(m && m.subject === 'Payment received: 25.00 EUR' && /\$27\.10 was added/.test(m.html) && /texted them a receipt/.test(m.html), 'owner emailed with amount, USD credit, receipt note')
  const push = sent.db.find(d => d.n === 'bulkCallCampaigns' && d.u.$push?.['leads.0.actions'])
  ok(push && push.q.id === 'c1' && push.u.$push['leads.0.actions'].type === 'Payment' && push.u.$push['leads.0.actions'].ok, 'Payment action pushed to lead 0 (index 0 handled)')

  sent.sms.length = 0; sent.mail.length = 0; sent.db.length = 0
  const r2 = await ob.payReceipt({ ...dep, phone: '+15550000000' }, { method: 'ideal' }, db)
  ok(r2.sms === false && /could not text them/.test(sent.mail[0]?.html || ''), 'failed receipt text → owner told')
  sent.sms.length = 0; sent.mail.length = 0; sent.db.length = 0
  const r3 = await ob.payReceipt({ ...dep, phone: null, campaignId: null, leadIndex: null }, { method: 'ideal' }, db)
  ok(r3.sms === null && sent.sms.length === 0 && sent.mail.length === 1 && !sent.db.some(d => d.n === 'bulkCallCampaigns'), 'no phone / no campaign → just the owner email')

  // --- mollie settle → payReceipt only for ivrpay ---
  const mol = require('../cloudivr-web/mollie')
  const pushes = []
  const api = mol.createMollie(db, { log: () => {}, push: async (c, t) => { pushes.push(t) }, notifyAdmin: () => {}, getCardCheck: () => null })
  sent.sms.length = 0; sent.mail.length = 0; sent.db.length = 0
  const s1 = await api.settle({ ...dep, _id: 'd1' }, { status: 'paid', id: 'tr_1', method: 'applepay', amount: { currency: 'EUR', value: '25.00' } })
  await sleep(50)
  ok(sent.sms.some(x => x.text.startsWith('Payment received: 25.00 EUR')), 'settle(ivrpay) texts the receipt')
  ok(pushes.some(t => /keypad payment link/.test(t)), 'settle(ivrpay) pushes owner notice')
  sent.sms.length = 0; sent.mail.length = 0
  await api.settle({ ...dep, _id: 'd2', kind: undefined, ref: 'dep_x' }, { status: 'paid', id: 'tr_2', method: 'creditcard', amount: { currency: 'EUR', value: '25.00' } })
  await sleep(50)
  ok(sent.sms.length === 0, 'settle(normal top-up) does NOT text a receipt')
  sent.sms.length = 0
  await api.settle({ ...dep, _id: 'd3' }, { status: 'open', id: 'tr_3', amount: { currency: 'EUR', value: '25.00' } })
  await api.settle({ ...dep, _id: 'd4' }, { status: 'paid', id: 'tr_4', amount: { currency: 'EUR', value: '24.00' } })
  await sleep(50)
  ok(sent.sms.length === 0, 'open / amount-mismatch payment → no receipt')

  // ivrPayLink stores phone/smsFrom/leadIndex/description on the deposit (source check — needs live Mollie to call)
  const msrc = fs.readFileSync(path.join(__dirname, '../cloudivr-web/mollie.js'), 'utf8')
  ok(/kind: 'ivrpay'[^\n]*phone: phone \|\| null, smsFrom: smsFrom \|\| null, leadIndex:[^\n]*description: description \|\| null/.test(msrc), 'ivrPayLink deposit stores phone/smsFrom/leadIndex/description')
  const osrc = fs.readFileSync(path.join(__dirname, '../ob-actions.js'), 'utf8')
  ok(/ivrPayLink\(\{[^}]*phone: s\.targetNumber, smsFrom: o\.smsFrom, leadIndex: s\.leadIndex/.test(osrc), 'sendText passes phone/smsFrom/leadIndex to ivrPayLink')

  // --- dialTwilio machineDetection ---
  const bsrc = fs.readFileSync(path.join(__dirname, '../bulk-call-service.js'), 'utf8')
  const fn = bsrc.slice(bsrc.indexOf('function dialTwilio('), bsrc.indexOf('// Telnyx Call Control: reuses'))
  const tw = { calls: [], makeOutboundCall: async (...a) => { tw.calls.push(a); return { callSid: 'CA1' } } }
  const dialTwilio = new Function('_twilioService', `${fn}; return dialTwilio`)(tw)
  const lead = { index: 2, number: '+14155550100' }
  await dialTwilio({ id: 'c1', callerId: '+13341112222', onVoicemail: { action: 'message', message: 'Hi' } }, lead, 'https://x')
  await dialTwilio({ id: 'c1', callerId: '+13341112222', voicemailAudioUrl: 'https://a/vm.mp3' }, lead, 'https://x')
  await dialTwilio({ id: 'c1', callerId: '+13341112222' }, lead, 'https://x')
  ok(tw.calls[0][5].machineDetection === 'DetectMessageEnd', 'onVoicemail → machineDetection DetectMessageEnd')
  ok(tw.calls[1][5].machineDetection === 'DetectMessageEnd', 'voicemailAudioUrl → machineDetection DetectMessageEnd')
  ok(!('machineDetection' in tw.calls[2][5]), 'no voicemail choice → no machine detection')

  // --- /twilio/bulk-ivr with AnsweredBy ---
  const bcs = require('../bulk-call-service')
  const camps = {
    cvm: { id: 'cvm', chatId: '77', status: 'running', callerId: '+13341112222', audioUrl: 'https://a/main.mp3', onVoicemail: { action: 'sms', smsFrom: 'mn_1', smsText: 'Sorry we missed you [name]', message: 'Hi, call us back.' }, leads: [{ number: '+14155550100', name: 'Jane' }] },
    caud: { id: 'caud', chatId: '77', status: 'running', callerId: '+13341112222', audioUrl: 'https://a/main.mp3', voicemailAudioUrl: 'https://a/vm.mp3', leads: [{ number: '+14155550100' }] },
  }
  bcs._setForTest({ findOne: async (q) => camps[q.id] || null, updateOne: async () => ({}) }, null)
  const routes = {}
  const fakeApp = { post: (p, f) => { routes[p] = f }, get: (p, f) => { routes['GET ' + p] = f } }
  bcs.registerRoutes(fakeApp)
  const call = (q, body) => new Promise(res => { const r = { type: () => r, send: (x) => res(String(x)), sendStatus: (c) => res(`STATUS ${c}`), status: () => r }; routes['/twilio/bulk-ivr']({ query: q, body }, r) })
  sent.sms.length = 0
  const x1 = await call({ campaignId: 'cvm', leadIndex: '0' }, { AnsweredBy: 'machine_end_beep' })
  await sleep(80)
  ok(/<Say voice="Polly.Joanna">Hi, call us back.<\/Say><Hangup\/>/.test(x1) && !/<Gather/.test(x1), `machine_end_beep → says onVoicemail.message then hangs up: ${x1}`)
  ok(sent.sms.some(s => s.to === '+14155550100' && s.text === 'Sorry we missed you Jane'), 'voicemail side action (sms) ran')
  const x2 = await call({ campaignId: 'caud', leadIndex: '0' }, { AnsweredBy: 'machine_end_silence' })
  ok(/<Play>[^<]*audio-proxy\?url=https%3A%2F%2Fa%2Fvm.mp3<\/Play><Hangup\/>/.test(x2), 'voicemailAudioUrl → plays voicemail audio then hangs up')
  const x3 = await call({ campaignId: 'cvm', leadIndex: '0' }, { AnsweredBy: 'human' })
  ok(/<Gather/.test(x3) && /main.mp3/.test(x3), 'human → normal menu')
  const x4 = await call({ campaignId: 'cvm', leadIndex: '0' }, {})
  ok(/<Gather/.test(x4), 'no AnsweredBy → normal menu')

  console.log(`\n${pass} passed, ${fail} failed`)
  process.exit(fail ? 1 : 0)
})().catch(e => { console.error(e); process.exit(1) })
