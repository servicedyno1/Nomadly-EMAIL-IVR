'use strict'
// Business buyers see Plivo numbers (caller's number forwarded) next to normal ones; other plans never do.
const fs = require('fs'), path = require('path')
let pass = 0, fail = 0
const ok = (c, m) => { if (c) { pass++; console.log('✅', m) } else { fail++; console.log('❌', m) } }
const plPath = require.resolve('../plivo')
require.cache[plPath] = { id: plPath, filename: plPath, loaded: true, exports: {
  selling: () => true, sellsType: (cc, t) => cc === 'US' && t === 'local', isPlSearched: () => false,
  searchNumbers: async (cc, t, a) => [{ phone_number: `+1${a || '253'}5550001`, _provider: 'plivo' }],
} }
const src = fs.readFileSync(path.join(__dirname, '../_index.js'), 'utf8')
const fn = src.slice(src.indexOf('async function cpForBusiness'), src.indexOf('function numLine'))
const numLineSrc = src.slice(src.indexOf('function numLine'), src.indexOf('const webAccess'))
// eslint-disable-next-line no-new-func
const { cpForBusiness, numLine } = new Function('require', 'phoneConfig', `${fn}\n${numLineSrc}\nreturn { cpForBusiness, numLine }`)((m) => require(m === './plivo' ? '../plivo' : m), { botNeedsAddress: () => false })

;(async () => {
  const rt = [{ phone_number: '+12125550002', _provider: 'retell' }]
  const biz = await cpForBusiness(rt, { cpCountryCode: 'US', cpNumberType: 'local' }, 'business', '212')
  ok(biz.length === 2 && biz[0]._provider === 'plivo' && biz[0]._callerIdForward === true && biz[1]._callerIdForward === false, 'Business local: Plivo first + forward flags')
  ok(/Shows the caller/.test(numLine(biz[0], 0, 'US', 'local')) && /not shown/.test(numLine(biz[1], 1, 'US', 'local')), 'bot lines carry the caller-ID label')
  const tf = await cpForBusiness(rt, { cpCountryCode: 'US', cpNumberType: 'toll_free' }, 'business', null)
  ok(tf.length === 1 && tf[0]._callerIdForward === false, 'Business toll-free: Retell only, labelled not shown')
  const pro = await cpForBusiness(rt, { cpCountryCode: 'US', cpNumberType: 'local' }, 'pro', null)
  ok(pro === rt && !/caller/.test(numLine(pro[0], 0, 'US', 'local')), 'Pro: Retell only, no label')
  const ca = await cpForBusiness(rt, { cpCountryCode: 'CA', cpNumberType: 'local' }, 'business', null)
  ok(ca === rt, 'Business outside USA: unchanged')
  const web = fs.readFileSync(path.join(__dirname, '../cloudivr-web/numbers.js'), 'utf8')
  ok(/hit\?\.provider === 'plivo' && planKey !== 'business'/.test(web), 'web refuses a Plivo number on a non-Business plan')
  ok(/provider: hit\.provider \}/.test(web) && /provider: picked\.hit\.provider \}/.test(web), 'web purchase + replace pass the picked provider')
  ok(!/business buy failed/.test(src) && /ctx\.provider === 'plivo' \|\| pl\.isPlSearched/.test(src), 'checkout buys exactly the picked number (no hidden Plivo swap)')
  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0)
})()
