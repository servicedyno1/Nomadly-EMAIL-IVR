'use strict'
// "Is this a real person?" for the visitor lists: browser user agent, not a crawler/script/headless tool,
// not from a cloud/hosting network (scanners and bots live there), and not a bot-only path.
const BOT_UA = /bot\b|bot\/|crawl|spider|slurp|scan|probe|fetch|monitor|uptime|check|preview|curl|wget|python|httpx|aiohttp|requests|go-http|okhttp|java\/|libwww|perl|ruby|php\/|node-fetch|axios|undici|headless|phantom|puppeteer|playwright|selenium|lighthouse|pingdom|gtmetrix|semrush|ahrefs|mj12|dotbot|petal|bytespider|gptbot|claude|anthropic|perplexity|facebookexternalhit|whatsapp|telegrambot|discord|slack|skype|embedly|nmap|masscan|zgrab|nuclei|sqlmap|nikto|wpscan|censys|shodan|expanse|leakix|netcraft|virustotal|urlscan/i
const BROWSER_UA = /^Mozilla\/5\.0 \(/
const BROWSER_TOKEN = /(Chrome|CriOS|Firefox|FxiOS|Safari|Edg|OPR|SamsungBrowser)\//
const DATACENTER = /amazon|aws|google cloud|google llc|microsoft|azure|digitalocean|ovh|hetzner|linode|akamai|vultr|contabo|leaseweb|choopa|oracle|alibaba|tencent|huawei cloud|scaleway|m247|datacamp|hostinger|ionos|godaddy|cloudflare|fastly|psychz|colocrossing|quadranet|hostroyale|serverius|kamatera|upcloud|netcup|hostwinds|interserver|liquid web|rackspace|softlayer|ibm|selectel|timeweb|aeza|stark industries|pq hosting|frantech|buyvm|clouvider|g-core|gcore|hivelocity|zenlayer|cogent|tzulo|dedipath|sharktech|ponynet|dedik|bl networks|blatant|rica web|web services|egihosting|virtual systems|ipxo|host|server|data ?cent|vps|cloud/i
// Paths only scanners ask for (secrets, AI/agent files, app config) — an IP that asks for one is a bot on every row.
const PROBE_PATH = /(\/\.[^/]|\.env|\.git|\.(md|sql|bak|ini|log|ya?ml)$|config\.(js|json)$|\/api\/config|env\.js$|wp-login|xmlrpc|phpmyadmin|cgi-bin)/i
const NOISE_PATH = /(^\/\/|^\/cdn-cgi\/|\/\.[^/]|wp-content\/themes|xmlrpc\.php|wp-login\.php|wp-admin|wp-cron\.php|wp-json|wp-includes|wp-content\/plugins|wlwmanifest|setup-config\.php|\.(sql|bak|zip|tar|gz|ini|log|yml|yaml)$|favicon\.ico|robots\.txt|sitemap[^/]*\.xml|\.env|\.git|ads\.txt|security\.txt|\.well-known|phpmyadmin|cgi-bin|\.aspx?$|\/admin\b|\/login\.php)/i

// Chrome ships every 4 weeks (131 on 2024-11-12): versions far behind or ahead of today are faked by scripts.
const chromeNow = () => 131 + Math.floor((Date.now() - Date.parse('2024-11-12')) / (28 * 864e5))
// New sites get a burst of scanners (they watch new SSL certificates) — visits in the first hour after launch aren't counted.
const QUIET_MS = 3600e3
const countFrom = (liveSince) => { const t = Date.parse(liveSince || ''); return Number.isFinite(t) ? t + QUIET_MS : 0 }

function isHuman({ ua, asn, path } = {}) {
  const u = String(ua || '')
  if (!BROWSER_UA.test(u) || !BROWSER_TOKEN.test(u) || BOT_UA.test(u)) return false
  if (/Chrome\//.test(u) && !/AppleWebKit\//.test(u)) return false
  const chrome = +(u.match(/(?:Chrome|CriOS)\/(\d+)/) || [])[1], ff = +(u.match(/Firefox\/(\d+)/) || [])[1]
  const now = chromeNow()
  if (chrome && (chrome < now - 24 || chrome > now + 2)) return false
  if (ff && (ff < 115 || /rv:\d+\.\d+\.\d/.test(u))) return false
  if (asn && DATACENTER.test(String(asn))) return false
  if (path && NOISE_PATH.test(String(path))) return false
  return true
}

// Real people: human rows, 2xx pages only, minus every IP that also probed for scanner paths.
function realRows(rows, { ip = 'ip', ua = 'ua', asn = 'asn', path = 'path', status = 'status' } = {}) {
  const probers = new Set(rows.filter(r => PROBE_PATH.test(String(r[path] || ''))).map(r => r[ip]))
  return rows.filter(r => !probers.has(r[ip]) && (r[status] == null || (r[status] >= 200 && r[status] < 300)) && isHuman({ ua: r[ua], asn: r[asn], path: r[path] }))
}

// Keep each person once (latest visit), newest first.
function uniqueLatest(rows, limit = 30) {
  const seen = new Set(), out = []
  for (const r of [...rows].sort((a, b) => Date.parse(b.at) - Date.parse(a.at))) {
    const k = r.ip || `${r.at}`
    if (seen.has(k)) continue
    seen.add(k); out.push(r)
    if (out.length >= limit) break
  }
  return out
}

module.exports = { isHuman, countFrom, chromeNow, realRows, uniqueLatest, PROBE_PATH, BOT_UA, DATACENTER }
