// MultiTEL "back up" alerts: only after 2 full good checks, never when MultiTEL isn't sold, no duplicates across bots.
process.env.PROVIDER_HEALTH_SEEN_FILE = require('path').join(require('os').tmpdir(), `ph-test-${Date.now()}.json`)
const mt = require('../multitel')
let pass = 0, fail = 0; const ok = (c, m) => { c ? pass++ : fail++; console.log(`${c ? '✅' : '❌'} ${m}`) }
let inv = 'ok'
mt.enabled = () => true; mt.isBlocked = () => false
mt.api = async (m, path) => { if (path === 'getbalance') return { status: { code: 200 }, response: { balance: '81.05' } }; if (inv === '401') throw new Error('MultiTEL auth refused (401)'); return { status: { code: 404 } } }
const alerts = []
require('../admin-mail').adminMail = () => {}
const ph = require('../provider-health')
;(async () => {
  const run = async () => { await ph._check('multitel') }
  ph._setNotify((t) => alerts.push(t))
  process.env.NUMBER_PROVIDERS = 'multitel,retell'
  inv = '401'; await run(); await run()
  ok(alerts.length === 1 && /DOWN/.test(alerts[0]), 'selling bot: DOWN after 2 refusals')
  inv = 'ok'; await run()
  ok(alerts.length === 1, 'one good answer is not "back up"')
  inv = '401'; await run(); inv = 'ok'; await run()
  ok(alerts.length === 1, 'balance works but inventory refused in between → still no "back up"')
  await run()
  ok(alerts.length === 2 && /back up/.test(alerts[1]), '2 good checks in a row → one "back up"')
  process.env.NUMBER_PROVIDERS = 'retell,infobip,2chat'
  inv = '401'; await run(); await run(); inv = 'ok'; await run(); await run()
  ok(alerts.length === 2, 'not selling MultiTEL → no down/up alerts at all')
  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0)
})()
