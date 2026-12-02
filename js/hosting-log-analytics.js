// Visitor analytics for plan domains that are NOT on our Cloudflare (external DNS): built from the hosting
// server's daily access-log archives (~/logs/<domain>-Mon-YYYY.gz). Same shape as cf.getDetailedZoneAnalytics.
const zlib = require('zlib')
const geo = require('geoip-country')
const { classifyUA } = require('./cf-service')

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const LINE = /^(\S+) \S+ \S+ \[(\d{2})\/(\w{3})\/(\d{4}):(\d{2}):(\d{2}):(\d{2}) ([+-]\d{4})\] "(\S+) (\S+)[^"]*" (\d{3}) (\S+) "([^"]*)" "([^"]*)"/
const STATIC = /\.(css|js|mjs|map|png|jpe?g|gif|svg|webp|avif|ico|woff2?|ttf|eot|otf|mp4|webm|mp3|json|xml|txt|pdf|zip)$/i
const cache = new Map()
const TTL = 30 * 60000

function parseLine(l) {
  const m = LINE.exec(l)
  if (!m) return null
  const [, ip, d, mon, y, hh, mm, ss, tz, method, url, status, bytes, , ua] = m
  const mi = MON.indexOf(mon)
  if (mi < 0) return null
  const off = (tz[0] === '-' ? -1 : 1) * (Number(tz.slice(1, 3)) * 60 + Number(tz.slice(3)))
  const at = Date.UTC(+y, mi, +d, +hh, +mm, +ss) - off * 60000
  return { ip, at, method, path: url.split('?')[0] || '/', status: +status, bytes: bytes === '-' ? 0 : +bytes || 0, ua }
}

const device = ua => (/ipad|tablet/i.test(ua) ? 'tablet' : /mobi|iphone|android/i.test(ua) ? 'mobile' : 'desktop')
const browser = ua => (/edg\//i.test(ua) ? 'Edge' : /opr\/|opera/i.test(ua) ? 'Opera' : /firefox\//i.test(ua) ? 'Firefox' : /chrome\/|crios/i.test(ua) ? 'Chrome' : /safari\//i.test(ua) ? 'Safari' : 'Other')
// Requests relayed by the server's own Cloudflare tunnel carry the server IP, not the visitor's — no country for those.
const PROXY_IPS = new Set(['127.0.0.1', '::1', process.env.WHM_HOST].filter(Boolean))
let country = ip => (PROXY_IPS.has(ip) ? 'XX' : geo.lookup(ip)?.country || 'XX')
const isPage = r => r.method === 'GET' && r.status < 400 && !STATIC.test(r.path)

// Lines of every archive for this exact domain covering the window (this month + previous when needed).
async function loadEntries({ proxy, cpUser, cpPass, host, domain, days }) {
  if (host && /^[\d.:a-f]+$/i.test(host)) PROXY_IPS.add(host)
  const key = `${cpUser}|${domain}`
  const hit = cache.get(key)
  if (hit && Date.now() - hit.at < TTL) return hit
  const ls = await proxy.uapi(cpUser, cpPass, 'Fileman', 'list_files', { dir: 'logs' }, 'GET', host)
  const files = (ls?.data || ls?.result?.data || []).map(f => f.file).filter(Boolean)
  const want = new Set()
  for (const back of [0, 1]) {
    const dt = new Date(); dt.setUTCDate(1); dt.setUTCMonth(dt.getUTCMonth() - back)
    const tag = `${MON[dt.getUTCMonth()]}-${dt.getUTCFullYear()}.gz`
    for (const f of files) if (f === `${domain}-${tag}` || f === `${domain}-ssl_log-${tag}` || f === `www.${domain}-${tag}`) want.add(f)
  }
  const entries = []
  let newest = 0
  for (const f of want) {
    try {
      const buf = await proxy.downloadFile(cpUser, cpPass, `logs/${f}`, host)
      for (const l of zlib.gunzipSync(buf).toString('utf8').split('\n')) {
        const r = parseLine(l)
        if (r) { entries.push(r); if (r.at > newest) newest = r.at }
      }
    } catch (_) { /* one unreadable archive should not hide the rest */ }
  }
  const out = { at: Date.now(), entries, newest, found: want.size }
  cache.set(key, out)
  return out
}

function summarize(entries, days, newest, domain) {
  const since = Date.now() - days * 86400000
  const rows = entries.filter(r => r.at >= since)
  const daysMap = {}, cc = {}, status = {}, dev = {}, paths = {}, uas = {}, hosts = {}
  const seen = new Set(), seenCc = {}
  let bytes = 0, pv = 0, bot = 0, human = 0
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(Date.now() - i * 86400000).toISOString().slice(0, 10)
    daysMap[d] = { date: d, requests: 0, uniqueVisitors: 0, bandwidth: 0, threats: 0, pageviews: 0, _v: new Set() }
  }
  for (const r of rows) {
    const d = new Date(r.at).toISOString().slice(0, 10)
    const day = daysMap[d]
    const c = country(r.ip)
    bytes += r.bytes
    status[r.status] = (status[r.status] || 0) + 1
    cc[c] = cc[c] || { requests: 0, threats: 0 }
    cc[c].requests++
    if (day) { day.requests++; day.bandwidth += r.bytes }
    const type = classifyUA(r.ua)
    type === 'bot' ? bot++ : human++
    uas[r.ua || '(empty)'] = uas[r.ua || '(empty)'] || { requests: 0, type }
    uas[r.ua || '(empty)'].requests++
    if (type === 'bot') continue
    dev[device(r.ua)] = (dev[device(r.ua)] || 0) + 1
    if (!isPage(r)) continue
    pv++
    if (day) day.pageviews++
    paths[r.path] = paths[r.path] || { requests: 0, statuses: {} }
    paths[r.path].requests++
    paths[r.path].statuses[r.status] = (paths[r.path].statuses[r.status] || 0) + 1
    const vk = `${d}|${r.ip}|${r.ua}`
    if (!seen.has(vk)) { seen.add(vk); seenCc[c] = (seenCc[c] || 0) + 1; if (day) day._v.add(vk) }
  }
  hosts[domain] = rows.length
  const timeseries = Object.values(daysMap).map(({ _v, ...d }) => ({ ...d, uniqueVisitors: _v.size }))
  for (const c of Object.keys(seenCc)) cc[c] = cc[c] || { requests: 0, threats: 0 }
  return {
    success: true, days, source: 'server_logs', logsUpdatedAt: newest ? new Date(newest).toISOString() : null,
    totals: { requests: rows.length, uniqueVisitors: seen.size, realVisitors: seen.size, bandwidth: bytes, threats: 0, pageviews: pv },
    trafficQuality: { estimatedHuman: human, estimatedBot: bot, botPercentage: rows.length ? Math.round((bot / rows.length) * 100) : 0 },
    timeseries,
    byHost: Object.entries(hosts).map(([host, requests]) => ({ host, requests })),
    byCountry: Object.entries(cc).map(([country, d]) => ({ country, requests: d.requests, threats: 0, visitors: seenCc[country] || 0 })).sort((a, b) => b.visitors - a.visitors || b.requests - a.requests),
    byStatus: Object.entries(status).map(([s, requests]) => ({ status: +s, requests })).sort((a, b) => b.requests - a.requests),
    byDevice: Object.entries(dev).map(([device, requests]) => ({ device, requests })).sort((a, b) => b.requests - a.requests),
    topPaths: Object.entries(paths).map(([path, d]) => ({ path, ...d })).sort((a, b) => b.requests - a.requests).slice(0, 20),
    topUserAgents: Object.entries(uas).map(([userAgent, d]) => ({ userAgent, ...d })).sort((a, b) => b.requests - a.requests).slice(0, 20),
  }
}

// Last 24 h of what the logs hold (the archive refreshes about daily, so this ends at its last update).
function recent(entries, domain, limit = 30) {
  const newest = entries.reduce((m, r) => Math.max(m, r.at), 0)
  const hv = require('./human-visitor')
  const day = entries.filter(r => r.at >= newest - 86400000 && !PROXY_IPS.has(r.ip))
  const rows = hv.realRows(day, { status: '_none' }).filter(r => classifyUA(r.ua) !== 'bot' && isPage(r))
    .map(r => ({ at: new Date(r.at).toISOString(), ip: r.ip, country: country(r.ip), device: device(r.ua), path: r.path, host: domain, browser: browser(r.ua) }))
  return hv.uniqueLatest(rows, limit)
}

async function getLogAnalytics(opts) {
  const days = Math.min(Math.max(Number(opts.days) || 7, 1), 60)
  const { entries, newest, found } = await loadEntries(opts)
  if (!found) return { success: false, error: 'no_logs_yet', source: 'server_logs', domain: opts.domain }
  return summarize(entries, days, newest, opts.domain)
}

async function getLogRecentVisitors(opts) {
  const { entries, found } = await loadEntries(opts)
  return found ? recent(entries, opts.domain) : []
}

module.exports = { getLogAnalytics, getLogRecentVisitors, parseLine, summarize, recent }
