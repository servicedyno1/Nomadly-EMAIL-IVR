// ESIMPORTAR site domain (ESIMPORTAR_WEB_DOMAIN, e.g. simportar.com): that host serves only the ESIMPORTAR React site at the root.
// www → apex 301; API, static files and non-GET requests pass through. Unset env → no guard.
const fs = require('fs')
const { parseDomain } = require('./cloudivr-web/domain-guard')

const normHost = (h) => String(h || '').split(',')[0].trim().toLowerCase().split(':')[0]
const PASS_PREFIXES = ['/api/', '/static/', '/assets/']
const PASS_EXACT = new Set(['/api', '/health', '/favicon.ico', '/manifest.json'])
const STATIC_EXT = /\.(js|css|map|png|jpe?g|gif|svg|ico|webp|json|txt|woff2?|ttf|mp3|wav|webmanifest|pdf|mp4)$/i

const TITLE = 'ESIMPORTAR — Your mobile plan, as an eSIM'
const DESC = 'Everyday mobile plans with talk, text and data, plus travel eSIM data for 180+ countries. Buy online, scan a QR code and get connected in minutes. ESIMPORTAR LLC, St. Petersburg, FL.'

const esc = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')
function brandIndex(html, apex) {
  const meta = `<meta name="description" content="${esc(DESC)}" />
<link rel="icon" type="image/svg+xml" href="/esimportar/favicon.svg" /><link rel="icon" type="image/x-icon" href="/esimportar/favicon.ico" />
<link rel="apple-touch-icon" href="/esimportar/apple-touch-icon.png" /><link rel="manifest" href="/esimportar/site.webmanifest" />
<meta property="og:title" content="${esc(TITLE)}" /><meta property="og:description" content="${esc(DESC)}" />
<meta property="og:image" content="https://${apex}/esimportar/icon-512.png" />
<meta property="og:type" content="website" /><meta property="og:url" content="https://${apex}/" />
<meta name="twitter:card" content="summary" /><link rel="canonical" href="https://${apex}/" />`
  return html
    .replace(/<title>[^<]*<\/title>/, `<title>${esc(TITLE)}</title>`)
    .replace(/<meta name="theme-color"[^>]*>/, '<meta name="theme-color" content="#080c18" />')
    .replace(/<meta name="description"[^>]*>/, meta)
}

let cache = { mtime: 0, html: '' }
function branded(file, apex) {
  const mtime = fs.statSync(file).mtimeMs
  if (cache.mtime !== mtime) cache = { mtime, html: brandIndex(fs.readFileSync(file, 'utf8'), apex) }
  return cache.html
}

function createEsimportarDomainGuard({ domain = process.env.ESIMPORTAR_WEB_DOMAIN, buildIndex } = {}) {
  const apex = parseDomain(domain)
  if (!apex) return null
  const www = `www.${apex}`
  return function esimportarDomainGuard(req, res, next) {
    const host = normHost(req.headers['x-forwarded-host'] || req.headers.host)
    if (host !== apex && host !== www) return next()
    const url = req.originalUrl || req.url || '/'
    const p = req.path || url.split('?')[0] || '/'
    const isRead = req.method === 'GET' || req.method === 'HEAD'
    if (host === www) return res.redirect(isRead ? 301 : 308, `https://${apex}${url}`)
    if (isRead && p === '/robots.txt') return res.type('text/plain').send(`User-agent: *\nAllow: /\n`)
    if (PASS_EXACT.has(p) || PASS_PREFIXES.some(x => p.startsWith(x)) || STATIC_EXT.test(p) || !isRead) return next()
    if (!buildIndex || !fs.existsSync(buildIndex)) return next()
    res.set('Cache-Control', 'no-cache')
    return res.type('html').send(branded(buildIndex, apex))
  }
}

module.exports = { createEsimportarDomainGuard, brandIndex }
