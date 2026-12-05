// node js/tests/test_plivo_voice.js — Plivo incoming-call routing (answer / hand-back / forward / backups / voicemail).
process.env.SELF_URL = 'https://x.test'; process.env.PLIVO_AUTH_ID = 'MA'; process.env.PLIVO_AUTH_TOKEN = 'tok'
const assert = require('assert')
const V = require('../plivo/voice')
const store = { phoneNumbersOf: [], plivoCalls: [], birdCallerIdVerify: [] }
const match = (d, q) => Object.entries(q).every(([k, v]) => {
  if (k === 'val.numbers.phoneNumber') return d.val?.numbers?.some(n => n.phoneNumber === v)
  const x = k.split('.').reduce((o, p) => o?.[p], d)
  if (v && typeof v === 'object' && !(v instanceof Date)) return ('$ne' in v ? x !== v.$ne : true) && ('$gt' in v ? x > v.$gt : true)
  return v === null ? x == null : x === v
})
const col = (name) => ({
  findOne: async (q) => store[name].filter(d => match(d, q)).slice(-1)[0] || null,
  insertOne: async (d) => store[name].push(d),
  updateOne: async (q, u) => { const d = store[name].find(x => match(x, q)); if (!d) return; for (const [k, v] of Object.entries(u.$set || {})) { const ps = k.split('.'); let o = d; while (ps.length > 1) { const p = ps.shift(); o = o[p] = o[p] || {} } o[ps[0]] = v } for (const [k, v] of Object.entries(u.$push || {})) (d[k] = d[k] || []).push(v) },
  createIndex: async () => {},
})
let wallet = 10
V.init({ db: { collection: col }, voice: { walletBalanceUsd: async () => wallet, billCallMinutesUnified: async () => {} }, bot: null })
const call = async (fn, body, query = {}) => { let out = ''; await fn({ body, query }, { type() { return this }, send: (x) => { out = x } }); return out }
const DID = '+15102017854', FROM = '+12678718206'
const num = (fwd, plan = 'business') => { store.phoneNumbersOf = [{ _id: 7, val: { numbers: [{ phoneNumber: DID, provider: 'plivo', plan, status: 'active', features: { callForwarding: fwd } }] } }] }

;(async () => {
  num({ enabled: true, mode: 'always', forwardTo: '+14155550100', backups: ['+14155550101'], showCallerId: true })
  let x = await call(V.answer, { To: DID.slice(1), From: FROM.slice(1), CallUUID: 'u1' })
  assert(/<Dial timeout="25"/.test(x) && !/callerId=/.test(x) && /14155550100/.test(x)); console.log('✅ forward-always on Business shows the caller (no callerId)')
  x = await call(V.action, { CallUUID: 'u1', DialStatus: 'no-answer', DialBLegUUID: 'b1' }, { stage: 'fwd', i: '0' })
  assert(/14155550101/.test(x)); console.log('✅ no answer → next backup')
  x = await call(V.action, { CallUUID: 'u1', DialStatus: 'busy', DialBLegUUID: 'b2' }, { stage: 'fwd', i: '1' })
  assert(/<Record/.test(x)); console.log('✅ all backups fail → voicemail')

  num({ enabled: true, mode: 'always', forwardTo: '+14155550100', showCallerId: true }, 'pro')
  x = await call(V.answer, { To: DID.slice(1), From: FROM.slice(1), CallUUID: 'u2' })
  assert(/callerId="15102017854"/.test(x)); console.log('✅ not Business → forwards showing the business number')

  num({ enabled: true, mode: 'no_answer', forwardTo: '+14155550100', showCallerId: true })
  x = await call(V.answer, { To: DID.slice(1), From: FROM.slice(1), CallUUID: 'u3' })
  assert(/<User>sip:15102017854@/.test(x)); console.log('✅ forward-on-no-answer → our SIP server first')
  assert(await V.handBack(DID, FROM, ['+14155550100'], 20))
  x = await call(V.action, { CallUUID: 'u3' }, { stage: 'engine' })
  assert(/14155550100/.test(x) && /timeout="20"/.test(x) && !/callerId=/.test(x)); console.log('✅ engine hand-back → Plivo forwards with the caller')
  x = await call(V.action, { CallUUID: 'u3' }, { stage: 'engine' })
  assert(/<Hangup/.test(x)); console.log('✅ hand-back used once')

  wallet = 0
  num({ enabled: true, mode: 'always', forwardTo: '+14155550100', showCallerId: true })
  x = await call(V.answer, { To: DID.slice(1), From: FROM.slice(1), CallUUID: 'u4' })
  assert(/<User>/.test(x)); console.log('✅ empty wallet → no direct forward (our server handles it)')
  wallet = 10
  store.birdCallerIdVerify = [{ _id: DID, status: 'calling', expiresAt: new Date(Date.now() + 60000) }]
  x = await call(V.answer, { To: DID.slice(1), From: '13075001983', CallUUID: 'u5' })
  assert(/<User>/.test(x)); console.log('✅ Bird verification call goes to our server, not forwarded')
  x = await call(V.answer, { To: '19995550000', From: FROM.slice(1), CallUUID: 'u6' })
  assert(/<Hangup/.test(x)); console.log('✅ unknown number rejected')
  console.log('all passed')
})().catch(e => { console.error('FAIL', e); process.exit(1) })
