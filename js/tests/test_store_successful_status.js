// Regression (prod 2026-12-23, @rosski66 $30 USDT-ERC20): DynoPay's status API returns 'successful' for a settled payment.
// It was not in PAID → webhook HELD (gateway-unknown:successful) and the 10-min sweep skipped it forever. Run: node tests/test_store_successful_status.js
const V = require('../store-payment-verify')
let pass = 0, fail = 0
const ok = (c, m) => { c ? pass++ : fail++; console.log(`${c ? '✅' : '❌'} ${m}`) }
ok(V.isPaidStatus('successful'), "'successful' counts as paid (sweep will credit it)")
ok(V.isPaidStatus('SUCCESSFUL') && V.isPaidStatus('payment.successful'), 'case / prefix tolerant')
const d = V.classifyStoreWebhook({ event: 'payment.settled', gatewayReached: true, gatewayStatus: 'successful', signatureValid: false })
ok(d.action === 'fulfill' && d.reason === 'gateway-confirmed:successful', `unsigned settled webhook + gateway 'successful' → fulfill (${d.action} ${d.reason})`)
const f = V.classifyStoreWebhook({ event: 'payment.settled', gatewayReached: true, gatewayStatus: 'pending', signatureValid: false })
ok(f.action === 'hold', 'forged webhook still held when the gateway says pending')
ok(!V.isPaidStatus('unsuccessful') && !V.isPaidStatus('pending'), "'unsuccessful' / 'pending' are not paid")
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0)
