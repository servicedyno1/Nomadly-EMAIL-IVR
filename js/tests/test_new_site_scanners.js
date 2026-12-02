// New-site scanner burst must not show as visitors. Run: node js/tests/test_new_site_scanners.js
const hv = require('../human-visitor')
let fail = 0
const ok = (n, c) => { if (!c) fail++; console.log(`${c ? '✅' : '❌'} ${n}`) }
const C = hv.chromeNow()
const chrome = (v) => `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${v}.0.0.0 Safari/537.36`
const row = (ip, ua, asn, path = '/', status = 200) => ({ clientIP: ip, userAgent: ua, clientASNDescription: asn, clientRequestPath: path, edgeResponseStatus: status })
const k = { ip: 'clientIP', ua: 'userAgent', asn: 'clientASNDescription', path: 'clientRequestPath', status: 'edgeResponseStatus' }
const rows = [
  row('1.1.1.1', chrome(C), 'Comcast Cable Communications, LLC'),
  row('2.2.2.2', chrome(C), 'Blatant Technologies, LLC', '/'), row('2.2.2.2', chrome(C), 'Blatant Technologies, LLC', '/CLAUDE.md'),
  row('3.3.3.3', chrome(C), 'Some ISP', '/'), row('3.3.3.3', chrome(C), 'Some ISP', '/config.json'),
  row('4.4.4.4', chrome(C), 'DEDIK SERVICES LIMITED'),
  row('5.5.5.5', chrome(C), 'BL Networks'),
  row('6.6.6.6', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0.0.0 Safari/537.36', 'Turk Telekom'),
  row('7.7.7.7', chrome(C), 'China Unicom', '/', 301),
  row('8.8.8.8', chrome(C - 30), 'Some ISP'),
  row('9.9.9.9', chrome(C + 10), 'Some ISP'),
  row('10.0.0.1', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:115.0.1) Gecko/20100101 Firefox/115.0.1', 'Tele2'),
  row('10.0.0.2', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1', 'Verizon Wireless'),
  row('10.0.0.3', chrome(C - 3), 'Rica Web Services'),
]
const real = hv.realRows(rows, k).map(r => r.clientIP)
ok('real home visitors kept (desktop Chrome, iPhone Safari)', real.includes('1.1.1.1') && real.includes('10.0.0.2'))
ok('IP that probed CLAUDE.md / config.json dropped on every row', !real.includes('2.2.2.2') && !real.includes('3.3.3.3'))
ok('hosting networks dropped (DEDIK, BL Networks, Rica Web Services)', !real.includes('4.4.4.4') && !real.includes('5.5.5.5') && !real.includes('10.0.0.3'))
ok('fake browser signatures dropped (no AppleWebKit, way-old / future Chrome, odd Firefox)', !['6.6.6.6', '8.8.8.8', '9.9.9.9', '10.0.0.1'].some(x => real.includes(x)))
ok('redirect-only hits not counted', !real.includes('7.7.7.7'))
ok('exactly 2 real people', real.length === 2)
const live = '2026-12-02T12:22:47.100Z'
ok('first hour after launch not counted', hv.countFrom(live) === Date.parse(live) + 3600e3 && hv.countFrom(null) === 0)
console.log(fail ? `${fail} failed` : 'all passed'); process.exit(fail ? 1 : 0)
