'use strict'
// "Is this a real person?" for the visitor lists: browser user agent, not a crawler/script/headless tool,
// not from a cloud/hosting network (scanners and bots live there), and not a bot-only path.
const BOT_UA = /bot\b|bot\/|crawl|spider|slurp|scan|probe|fetch|monitor|uptime|check|preview|curl|wget|python|httpx|aiohttp|requests|go-http|okhttp|java\/|libwww|perl|ruby|php\/|node-fetch|axios|undici|headless|phantom|puppeteer|playwright|selenium|lighthouse|pingdom|gtmetrix|semrush|ahrefs|mj12|dotbot|petal|bytespider|gptbot|claude|anthropic|perplexity|facebookexternalhit|whatsapp|telegrambot|discord|slack|skype|embedly|nmap|masscan|zgrab|nuclei|sqlmap|nikto|wpscan|censys|shodan|expanse|leakix|netcraft|virustotal|urlscan/i
const BROWSER_UA = /^Mozilla\/5\.0 \(/
const BROWSER_TOKEN = /(Chrome|CriOS|Firefox|FxiOS|Safari|Edg|OPR|SamsungBrowser)\//
const DATACENTER = /amazon|aws|google cloud|google llc|microsoft|azure|digitalocean|ovh|hetzner|linode|akamai|vultr|contabo|leaseweb|choopa|oracle|alibaba|tencent|huawei cloud|scaleway|m247|datacamp|hostinger|ionos|godaddy|cloudflare|fastly|psychz|colocrossing|quadranet|hostroyale|serverius|kamatera|upcloud|netcup|hostwinds|interserver|liquid web|rackspace|softlayer|ibm|selectel|timeweb|aeza|stark industries|pq hosting|frantech|buyvm|clouvider|g-core|gcore|hivelocity|zenlayer|cogent|tzulo|dedipath|sharktech|ponynet|hosting|server|data ?cent|vps|cloud/i
const NOISE_PATH = /(^\/\/|^\/cdn-cgi\/|\/\.[^/]|wp-content\/themes|xmlrpc\.php|wp-login\.php|wp-admin|wp-cron\.php|wp-json|wp-includes|wp-content\/plugins|wlwmanifest|setup-config\.php|\.(sql|bak|zip|tar|gz|ini|log|yml|yaml)$|favicon\.ico|robots\.txt|sitemap[^/]*\.xml|\.env|\.git|ads\.txt|security\.txt|\.well-known|phpmyadmin|cgi-bin|\.aspx?$|\/admin\b|\/login\.php)/i

function isHuman({ ua, asn, path } = {}) {
  const u = String(ua || '')
  if (!BROWSER_UA.test(u) || !BROWSER_TOKEN.test(u) || BOT_UA.test(u)) return false
  if (asn && DATACENTER.test(String(asn))) return false
  if (path && NOISE_PATH.test(String(path))) return false
  return true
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

module.exports = { isHuman, uniqueLatest, BOT_UA, DATACENTER }
