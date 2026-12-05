// Unit checks: incoming keypad menu CloudIVR (Mollie) payment link key + Emily summary lines built from patch
const assert = require('assert')
const A = require('../../js/cloudivr-web/assist.js')
const BP = require('../../js/cloudivr-web/ivr-blueprint.js')
const N = require('../../js/cloudivr-web/numbers.js')
let pass = 0, fail = 0
const t = (name, fn) => { try { fn(); pass++; console.log('PASS', name) } catch (e) { fail++; console.log('FAIL', name, '-', e.message) } }

// --- Emily clean(): incoming menu pay keys
t('clean ivr: mollie pay key keeps amount/currency', () => {
  const p = A.clean(A.SCREENS.ivr, { options: [{ digit: '1', action: 'pay', payVia: 'mollie', amount: 75, currency: 'usd', description: 'Deposit' }, { digit: '2', action: 'voicemail' }, { digit: '0', action: 'forward', forwardTo: '+14155550188' }] })
  const k = p.options[0]
  assert.strictEqual(k.payVia, 'mollie'); assert.strictEqual(k.amount, 75); assert.strictEqual(k.currency, 'USD')
  const lines = A.patchKeyLines('ivr', p, {})
  console.log('   lines:', JSON.stringify(lines))
  assert.ok(/Key 1 → texts a 75 USD CloudIVR payment link \(Deposit\), paid into your wallet/.test(lines[0]))
  assert.ok(/Key 2 → takes a voicemail/.test(lines[1]))
  assert.ok(/Key 0 → connects the caller to \+14155550188/.test(lines[2]))
})
t('clean ivr: mollie bad currency → USD default (incoming)', () => {
  const p = A.clean(A.SCREENS.ivr, { options: [{ digit: '1', action: 'pay', payVia: 'mollie', amount: 10, currency: 'JPY' }] })
  assert.strictEqual(p.options[0].currency, 'USD')
})
t('clean ivr: own link key stays own link', () => {
  const p = A.clean(A.SCREENS.ivr, { options: [{ digit: '1', action: 'pay', payVia: 'link', payUrl: 'https://pay.example.com/x' }] })
  assert.strictEqual(p.options[0].payUrl, 'https://pay.example.com/x'); assert.ok(p.options[0].payVia !== 'mollie')
  assert.ok(/texts your own payment link/.test(A.patchKeyLines('ivr', p, {})[0]))
})
t('clean ivr: pay key with amount but NO payVia (LLM omits) — summary must match how it saves', () => {
  const p = A.clean(A.SCREENS.ivr, { options: [{ digit: '1', action: 'pay', amount: 75, currency: 'USD', description: 'Deposit' }] })
  const k = p.options[0], line = A.patchKeyLines('ivr', p, {})[0]
  console.log('   key:', JSON.stringify(k), 'line:', line)
  // saved/validated as mollie (no payVia, no payUrl) → summary should not say "own payment link"
  const savesAsMollie = k.payVia === 'mollie' || (!k.payVia && !k.payUrl)
  if (savesAsMollie) assert.ok(!/own payment link/.test(line), 'summary says own link but form/save treats key as CloudIVR link')
  assert.strictEqual(k.amount, 75, 'amount dropped when payVia omitted')
})
t('summaryOf drops model key lines and uses patch lines', () => {
  const p = A.clean(A.SCREENS.ivr, { options: [{ digit: '1', action: 'pay', payVia: 'mollie', amount: 75, currency: 'USD' }] })
  const s = A.summaryOf(['Greeting set for Bella', 'Key 1 connects to +14155550188', 'Press 1 forwards the call'], p, A.patchKeyLines('ivr', p, {}))
  console.log('   summary:', JSON.stringify(s))
  assert.ok(!s.some(x => /connects|forwards/.test(x))); assert.ok(s.includes('Greeting set for Bella'))
})
t('patchKeyLines ivr submenu + after hours', () => {
  const p = A.clean(A.SCREENS.ivr, { options: [{ digit: '1', action: 'submenu', subMenu: { greeting: 'x', options: [{ digit: '1', action: 'voicemail' }, { digit: '2', action: 'hangup' }] } }], afterHours: { enabled: true, greeting: 'closed', options: [{ digit: '1', action: 'voicemail' }] } })
  const l = A.patchKeyLines('ivr', p, {}); console.log('   ', JSON.stringify(l))
  assert.ok(l.some(x => x.startsWith('Key 1 › Key 2 → hangs up'))); assert.ok(l.some(x => x.startsWith('After hours: Key 1 → takes a voicemail')))
})

// --- Quick / campaign menus
for (const sc of ['quick', 'campaign']) {
  t(`${sc}: menu mode lines incl. pay, stop, noPress, onVoicemail`, () => {
    const p = A.clean(A.SCREENS[sc], { mode: 'menu', menu: [{ digit: '1', action: 'pay', amount: 49, currency: 'EUR', description: 'Invoice' }, { digit: '2', action: 'forward', forwardTo: '+14155550188' }, { digit: '9', action: 'stop' }], stopKey: '9', noPress: { action: 'hangup' }, onVoicemail: { action: 'message', message: 'hi' } })
    const l = A.patchKeyLines(sc, p, {}); console.log('   patch:', JSON.stringify({ menu: p.menu, stopKey: p.stopKey, noPress: p.noPress, onVoicemail: p.onVoicemail })); console.log('   lines:', JSON.stringify(l))
    assert.ok(/Key 1 → texts a 49 EUR CloudIVR payment link/.test(l[0]))
    assert.ok(l.some(x => /^Key 2 → connects them to \+14155550188/.test(x)))
    assert.ok(l.some(x => /^Key 9 → puts them on your do-not-call list/.test(x)))
    assert.strictEqual(l.filter(x => /^Key 9/.test(x)).length, 1, 'stop key line duplicated')
    if (p.noPress) assert.ok(l.some(x => x.startsWith('Pressed nothing → hangs up')))
    if (p.onVoicemail) assert.ok(l.some(x => x.startsWith('Voicemail answers →')))
  })
  t(`${sc}: transfer mode + stop key`, () => {
    const p = A.clean(A.SCREENS[sc], { mode: 'transfer', activeKeys: ['1'], transferTo: '+14155550188', stopKey: '9' })
    const l = A.patchKeyLines(sc, p, {}); console.log('   ', JSON.stringify(p), JSON.stringify(l))
    assert.ok(l.some(x => /^Key 1 → connects them/.test(x))); assert.ok(l.some(x => /^Key 9 → puts them/.test(x)))
  })
}

// --- Blueprint validate / readiness
const ctx = { textingNumbers: [{ id: 'mn_ab01' }] }
t('blueprint: mollie key w/ amount ready, no own-page error', () => {
  const ivr = { greeting: 'Press 1 to pay', options: [{ digit: '1', action: 'pay', payVia: 'mollie', amount: 75, currency: 'USD', smsFrom: 'mn_ab01' }] }
  const v = BP.validate(ivr, ctx); console.log('   ', JSON.stringify(v.issues))
  assert.ok(!v.issues.some(i => /own payment page/.test(i.message))); assert.ok(!v.issues.some(i => /amount/.test(i.message)))
  const s = JSON.stringify(BP.simulate ? BP.simulate(ivr, ctx) : {}) + JSON.stringify(BP.blueprint(ivr, ctx))
  assert.ok(/CloudIVR payment link for 75 USD \(paid into your wallet\)/.test(s) || /CloudIVR link · 75 USD → wallet/.test(s), 'outcome text missing')
  console.log('   has outcome text:', /texts a CloudIVR payment link for 75 USD \(paid into your wallet\)/.test(s))
})
t('blueprint: mollie key no amount → amount error', () => {
  const v = BP.validate({ greeting: 'x', options: [{ digit: '1', action: 'pay', payVia: 'mollie', smsFrom: 'mn_ab01' }] }, ctx)
  assert.ok(v.issues.some(i => i.message === 'Enter the amount for the payment link (1 to 5,000).'))
})
t('blueprint: no payVia & no payUrl treated as mollie', () => {
  const v = BP.validate({ greeting: 'x', options: [{ digit: '1', action: 'pay', smsFrom: 'mn_ab01' }] }, ctx)
  assert.ok(v.issues.some(i => /amount for the payment link/.test(i.message))); assert.ok(!v.issues.some(i => /own payment page/.test(i.message)))
})
t('blueprint: own link w/o url still errors own page', () => {
  const v = BP.validate({ greeting: 'x', options: [{ digit: '1', action: 'pay', payVia: 'link', smsFrom: 'mn_ab01' }] }, ctx)
  assert.ok(v.issues.some(i => /own payment page/.test(i.message)))
})

// --- numbers.js validateIvr (save)
const save = (opts) => N.validateIvr({ enabled: true, greeting: 'Press 1', options: opts }, 'business', () => true, {})
const opt1 = (o) => { const r = save({ 1: { action: 'pay', smsFrom: 'mn_ab01', ...o } }); return (r.options || r)['1'] || r }
t('save: mollie 75 USD', () => { const k = opt1({ payVia: 'mollie', amount: 75, currency: 'USD', description: 'Deposit' }); console.log('   ', JSON.stringify(k)); assert.strictEqual(k.payVia, 'mollie'); assert.strictEqual(k.amount, 75) })
t('save: amount 0 rejected', () => assert.throws(() => opt1({ payVia: 'mollie', amount: 0 }), /Key 1: enter an amount between 1 and 5,000\./))
t('save: amount 5001 rejected', () => assert.throws(() => opt1({ payVia: 'mollie', amount: 5001 }), /between 1 and 5,000/))
t('save: amount 5000 ok', () => assert.strictEqual(opt1({ payVia: 'mollie', amount: 5000, currency: 'EUR' }).amount, 5000))
t('save: bad currency rejected', () => assert.throws(() => opt1({ payVia: 'mollie', amount: 5, currency: 'JPY' }), /pick a currency/))
t('save: no payVia no payUrl → mollie', () => assert.strictEqual(opt1({ amount: 20 }).payVia, 'mollie'))
t('save: own link still works', () => { const k = opt1({ payUrl: 'https://pay.example.com/a' }); assert.strictEqual(k.payUrl, 'https://pay.example.com/a'); assert.ok(!k.payVia) })
t('save: missing smsFrom error', () => assert.throws(() => save({ 1: { action: 'pay', payVia: 'mollie', amount: 5 } }), /pick the number the payment link is texted from/))

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
