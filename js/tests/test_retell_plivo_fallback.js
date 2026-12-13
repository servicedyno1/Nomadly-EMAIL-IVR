// USA local search: when Retell lists nothing (unpaid / outage) Plivo numbers are offered for every plan; CA / toll-free stay on Retell.
require('dotenv').config({ path: '/app/backend/.env' })
const rt = require('../retell'), pl = require('../plivo')
let pass = 0, fail = 0; const ok = (c, m) => { c ? pass++ : fail++; console.log(`${c ? '✓' : '✗'} ${m}`) }
const plHit = (area) => [{ phone_number: `+1${area || '415'}5550100`, _provider: 'plivo' }]
let rtList = [], plCalls = []
rt.selling = () => true; rt.searchNumbers = async () => rtList
pl.enabled = () => true; pl.searchNumbers = async (cc, type, area) => { plCalls.push([cc, type, area]); return cc === 'US' && type === 'local' && area !== '999' ? plHit(area) : [] }
const w = require('../telnyx-service.js')
;(async () => {
  rtList = [{ phone_number: '+12125550111', _provider: 'retell' }]
  ok((await w.searchNumbers('US', 'local', null, 3))[0]._provider === 'retell' && !plCalls.length, 'Retell has numbers → Retell results, Plivo not asked')
  rtList = []
  ok((await w.searchNumbers('US', 'local', null, 3))[0]?._provider === 'plivo', 'Retell empty → Plivo USA local numbers')
  const a = await w.searchNumbers('US', 'local', '212', 3); ok(a[0]?.phone_number === '+12125550100' && !a[0]._areaFallback, 'area code kept on Plivo')
  const b = await w.searchNumbers('US', 'local', '999', 3); ok(b[0]?._provider === 'plivo' && b[0]._areaFallback === true, 'area with no Plivo hit → other areas, flagged')
  plCalls = []; const c = await w.searchNumbers('CA', 'local', null, 3); ok(!c.length, 'Canada: no Plivo backup')
  const t = await w.searchNumbers('US', 'toll_free', null, 3); ok(!t.length, 'toll-free: no Plivo backup')
  console.log(`${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0)
})().catch(e => { console.error(e); process.exit(1) })
