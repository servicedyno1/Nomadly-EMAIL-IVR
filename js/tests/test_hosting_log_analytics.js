// Regression: hosting-log-analytics (server access-log visitor stats for external-DNS plan domains).
// Run: cd /app/js && node tests/test_hosting_log_analytics.js
process.env.WHM_HOST = process.env.WHM_HOST || '68.183.77.106' // must be set before require (PROXY_IPS built at load)
const assert = require('assert')
const m = require('../hosting-log-analytics')

const now = Date.now()
const M = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const p = n => String(n).padStart(2, '0')
const fmt = t => { const d = new Date(t); return `${p(d.getUTCDate())}/${M[d.getUTCMonth()]}/${d.getUTCFullYear()}:${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())} +0000` }
const L = (ip, ago, path, ua, st = 200) => m.parseLine(`${ip} - - [${fmt(now - ago)}] "GET ${path} HTTP/1.1" ${st} 100 "-" "${ua}"`)
const CH = 'Mozilla/5.0 (Windows NT 10.0) Chrome/120 Safari/537'
const IP = 'Mozilla/5.0 (iPhone) Safari/604'
const e = [
  L('8.8.8.8', 3600e3, '/', CH), L('8.8.8.8', 3500e3, '/about', CH), L('8.8.8.8', 3500e3, '/app.js', CH),
  L('81.2.69.142', 7200e3, '/', IP), L('66.249.66.1', 100e3, '/', 'Googlebot/2.1'),
  L(process.env.WHM_HOST, 50e3, '/', CH), L('8.8.8.8', 20 * 86400e3, '/', CH),
]
let pass = 0, fail = 0
const t = (name, fn) => { try { fn(); pass++; console.log('✅', name) } catch (err) { fail++; console.log('❌', name, '-', err.message) } }

t('parseLine parses combined log with tz offset', () => {
  const r = m.parseLine('1.2.3.4 - - [10/Nov/2026:12:00:00 +0200] "GET /x?a=1 HTTP/1.1" 200 512 "-" "UA"')
  assert.strictEqual(r.path, '/x'); assert.strictEqual(r.bytes, 512); assert.strictEqual(new Date(r.at).toISOString(), '2026-11-10T10:00:00.000Z')
  assert.strictEqual(m.parseLine('garbage'), null)
})
const s = m.summarize(e, 7, now, 'x.com')
t('old (20d) entry excluded from 7-day window', () => assert.strictEqual(s.totals.requests, 6))
t('unique visitors = ip+ua per day, bots + static excluded', () => assert.strictEqual(s.totals.uniqueVisitors, 3))
t('pageviews exclude static and bots', () => assert.strictEqual(s.totals.pageviews, 4))
t('server own IP -> XX', () => assert.ok(s.byCountry.find(c => c.country === 'XX' && c.visitors === 1)))
t('US=1 visitor, GB=1 visitor', () => { assert.strictEqual(s.byCountry.find(c => c.country === 'US').visitors, 1); assert.strictEqual(s.byCountry.find(c => c.country === 'GB').visitors, 1) })
t('timeseries length == days', () => assert.strictEqual(s.timeseries.length, 7))
const r = m.recent(e, 'x.com')
t('recent excludes bots and static files', () => { assert.ok(!r.some(x => x.path === '/app.js')); assert.ok(!r.some(x => x.ip === '66.249.66.1')) })
t('recent: server/tunnel IP dropped, one row per person, browser detection', () => { assert.ok(!r.some(x => x.country === 'XX')); assert.strictEqual(new Set(r.map(x => x.ip)).size, r.length); assert.strictEqual(r.find(x => x.country === 'GB').browser, 'Safari') })
// UI promises "last 24 hours" — informational check (recent() currently has no time cutoff)
t('recent limited to last 24h (UI note says 24 h)', () => assert.ok(r.every(x => now - Date.parse(x.at) <= 86400e3), 'recent() returned an entry older than 24 h'))

const hv = require('../human-visitor')
t('human filter: real browsers pass', () => assert.ok(hv.isHuman({ ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1', asn: 'T-Mobile USA', path: '/' })))
t('human filter: crawler, script, headless, datacenter, wp-login rejected', () => {
  assert.ok(!hv.isHuman({ ua: 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)' }))
  assert.ok(!hv.isHuman({ ua: 'python-requests/2.31' }))
  assert.ok(!hv.isHuman({ ua: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/120.0 Safari/537.36' }))
  assert.ok(!hv.isHuman({ ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36', asn: 'DIGITALOCEAN-ASN' }))
  assert.ok(!hv.isHuman({ ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36', path: '/wp-login.php' }))
})
console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
