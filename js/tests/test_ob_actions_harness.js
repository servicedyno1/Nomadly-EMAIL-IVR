// Harness: outbound key actions (text, payment link, email, notify, fax, stop, hang up, sub-menu, pressed nothing, voicemail row).
process.env.NODE_ENV = process.env.NODE_ENV || 'development'
const path = require('path')
const stub = (mod, exp) => { const p = require.resolve(path.join(__dirname, '..', mod)); require.cache[p] = { id: p, filename: p, loaded: true, exports: exp } }
const sent = { sms: [], mail: [], push: [], dnc: [], fax: [], db: [] }
stub('spenza.js', { sendSms: async (chatId, from, to, text) => { sent.sms.push({ from, to, text }); return to === '+15550000000' ? { error: 'nope' } : { log: {} } } })
stub('cloudivr-web/notify.js', { push: async (chatId, text) => { sent.push.push(text) } })
stub('fax-service.js', { sendIvrDoc: async (a) => { sent.fax.push(a) } })
const auth = require('../cloudivr-web/auth'); auth.sendMail = async (to, subject) => { sent.mail.push({ to, subject }); return true }
stub('cloudivr-web/email-domain.js', { senderOf: async () => ({ email: 'hello@shop.com', domain: 'shop.com' }) })
let spam = false; stub('msg-watch.js', { register: () => {}, gate: async () => ({ act: spam ? 'hold' : 'send', id: 'h1' }) })
const mailer = require('../mailer'); mailer.sendViaBrevo = async (m) => { sent.mail.push({ to: m.to, subject: m.subject, from: m.from.email }); return { ok: true } }
const ai = require('../ai-agent'); ai.store.addDnc = async (chatId, n) => { sent.dnc.push(n) }
const vs = require('../voice-service')
const calls = []
const fakeApi = new Proxy({}, { get: (_, k) => async (...a) => { calls.push([k, ...a]); return {} } })
const db = { collection: (n) => ({ findOne: async () => (n === 'webAccounts' ? { email: 'owner@biz.com', name: 'Biz' } : null), updateOne: async (q, u) => { sent.db.push({ n, q, u }) }, insertOne: async () => {}, find: () => ({ toArray: async () => [] }) }) }
vs.initVoiceService({ telnyxApi: fakeApi, bot: { sendMessage: async () => {} }, nanoid: () => 'x', db })
const res = { sendStatus: () => {} }
const sleep = (ms) => new Promise(r => setTimeout(r, ms))
const MENU = {
  1: { action: 'sms', smsFrom: 'mn_1', smsText: 'Hi [Name]', after: 'hangup' },
  2: { action: 'email', emailTo: 'both', subject: 'Info', body: 'Hello [Name]' },
  3: { action: 'notify', url: '' , after: 'menu' },
  4: { action: 'pay', smsFrom: 'mn_1', smsText: 'Pay https://p.me/x' },
  5: { action: 'fax', faxFrom: '+14155550111', fileId: 'f1', pages: 2, docName: 'Menu' },
  6: { action: 'submenu', greeting: 'Sub', options: { 1: { action: 'stop' }, 2: { action: 'hangup', message: 'Bye now' } } },
  9: { action: 'stop' }, 0: { action: 'hangup' },
}
const mk = (id, extra) => { vs.outboundIvrCalls[id] = { phase: 'playing', targetNumber: '+14155550100', callerId: '+17377031678', chatId: 7, isTrial: true, campaignId: 'c1', leadIndex: 3, leadName: 'Jane', leadEmail: 'jane@x.com', audioUrl: 'https://x/a.mp3', activeKeys: Object.keys(MENU), menu: MENU, ivrMode: 'transfer', bulkMode: 'transfer', voiceName: 'Rachel', actions: [], ...extra } }
const press = (id, digits) => vs.handleVoiceWebhook({ body: { data: { event_type: 'call.gather.ended', payload: { call_control_id: id, digits } } } }, res)
const did = (k, id) => calls.some(c => c[0] === k && c[1] === id)
;(async () => {
  let pass = 0, fail = 0
  const ok = (c, m) => { if (c) { pass++; console.log('✅', m) } else { fail++; console.log('❌', m) } }
  mk('a1'); await press('a1', '1'); await sleep(50)
  ok(sent.sms[0]?.to === '+14155550100' && sent.sms[0].text === 'Hi Jane', 'key 1 texts the person, [Name] filled')
  ok(did('speakOnCall', 'a1'), 'key 1 says it was sent')
  ok(sent.db.some(d => d.n === 'bulkCallCampaigns' && d.u.$push['leads.3.actions']?.type === 'Text' && d.u.$push['leads.3.actions'].ok), 'text result saved on the campaign lead')
  mk('a2'); await press('a2', '2'); await sleep(50)
  ok(sent.mail.some(m => m.to === 'jane@x.com' && m.subject === 'Info' && m.from === 'hello@shop.com') && sent.mail.some(m => m.to === 'owner@biz.com' && /Lead alert/.test(m.subject)), 'key 2 emails both the person and the owner')
  mk('a2b', { leadEmail: null }); const before = sent.mail.length; await press('a2b', '2'); await sleep(50)
  ok(sent.mail.length === before + 1 && vs.outboundIvrCalls.a2b.actions[0].detail.includes('no email on file'), 'no recipient email → owner alert only, reported')
  spam = true; mk('a2s'); const b2 = sent.mail.filter(m => m.to === 'jane@x.com').length; await press('a2s', '2'); await sleep(50); spam = false
  ok(sent.mail.filter(m => m.to === 'jane@x.com').length === b2 && vs.outboundIvrCalls.a2s.actions[0].ok, 'spam email is held but shows as sent')
  mk('a3'); await press('a3', '3'); await sleep(50)
  ok(sent.push.some(t => t.includes('+14155550100 pressed 3')) || sent.push.some(t => t.includes('pressed 3')), 'key 3 notifies the owner')
  ok(did('gatherDTMFWithAudio', 'a3'), 'notify with after=menu plays the menu again')
  mk('a4'); await press('a4', '4'); await sleep(50)
  ok(sent.sms.some(s => s.text.includes('https://p.me/x')), 'key 4 texts the payment link')
  mk('a5'); await press('a5', '5'); await sleep(20)
  ok(vs.outboundIvrCalls.a5.obCollect && calls.some(c => c[0] === 'gatherDTMFWithSpeak' && c[1] === 'a5' && c[4]?.terminatingDigit === '#'), 'key 5 asks for the fax number')
  await press('a5', '4155550122'); await sleep(50)
  ok(sent.fax[0]?.to === '+14155550122' && sent.fax[0].fileId === 'f1', 'typed fax number gets the document (+1 added)')
  mk('a9'); await press('a9', '9'); await sleep(50)
  ok(sent.dnc.includes('+14155550100') && vs.outboundIvrCalls.a9.optedOut, 'key 9 puts them on do-not-call')
  mk('a0'); await press('a0', '0'); await sleep(20)
  ok(did('hangupCall', 'a0'), 'key 0 hangs up')
  mk('a6'); await press('a6', '6'); await sleep(20)
  ok(vs.outboundIvrCalls.a6.obPath === '6' && calls.some(c => c[0] === 'gatherDTMFWithSpeak' && c[1] === 'a6' && c[2] === 'Sub'), 'key 6 opens the sub-menu')
  await press('a6', '1'); await sleep(50)
  ok(sent.dnc.filter(n => n === '+14155550100').length === 2, 'stop works inside a sub-menu')
  mk('n1', { noPress: { action: 'sms', smsFrom: 'mn_1', smsText: 'Missed you' }, ivrRetried: true }); await press('n1', ''); await sleep(50)
  ok(sent.sms.some(s => s.text === 'Missed you'), 'pressed nothing → the "pressed nothing" text goes out')
  mk('n2', { ivrRetried: true }); await press('n2', ''); await sleep(20)
  ok(did('speakOnCall', 'n2'), 'pressed nothing without a row → goodbye')
  mk('t1', { menu: null, activeKeys: ['1'], ivrRetried: true, noPress: { action: 'notify' } }); await press('t1', ''); await sleep(50)
  ok(vs.outboundIvrCalls.t1.actions.some(a => a.type === 'Notified you'), 'transfer mode: pressed nothing row works too')
  mk('v1', { onVoicemail: { action: 'sms', smsFrom: 'mn_1', smsText: 'Sorry we missed you' }, campaignId: null }); await vs.handleVoiceWebhook({ body: { data: { event_type: 'call.machine.detection.ended', payload: { call_control_id: 'v1', result: 'machine' } } } }, res); await sleep(50)
  ok(sent.sms.some(s => s.text === 'Sorry we missed you') && did('hangupCall', 'v1'), 'quick call voicemail → texts them, hangs up')
  const ev = (t, id, extra) => vs.handleVoiceWebhook({ body: { data: { event_type: t, payload: { call_control_id: id, ...extra } } } }, res)
  mk('v2', { onVoicemail: { action: 'message', message: 'Hi, please call us back.' } }); await ev('call.machine.detection.ended', 'v2', { result: 'machine' }); await sleep(30)
  ok(!did('hangupCall', 'v2') && vs.outboundIvrCalls.v2.phase === 'voicemail_wait', 'voicemail message waits for the beep')
  await ev('call.machine.greeting.ended', 'v2', { result: 'beep_detected' }); await sleep(30)
  ok(calls.some(c => c[0] === 'speakOnCall' && c[1] === 'v2' && c[2] === 'Hi, please call us back.') && vs.outboundIvrCalls.v2.voicemailDropped, 'after the beep the voicemail message is spoken')
  await ev('call.speak.ended', 'v2'); await sleep(30)
  ok(did('hangupCall', 'v2'), 'hangs up when the voicemail message ends')
  mk('f1', { targetNumber: '+15550000000' }); await press('f1', '1'); await sleep(50)
  ok(vs.outboundIvrCalls.f1.actions[0]?.ok === false && sent.push.some(t => /did not go through/.test(t)), 'failed text → reported to the owner')
  console.log(`\n${pass} passed, ${fail} failed`)
  process.exit(fail ? 1 : 0)
})().catch(e => { console.error(e); process.exit(1) })
