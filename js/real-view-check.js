'use strict'
/* global process */
// Real-view checker (js/real-view-check.js)
// -----------------------------------------------------------------------------
// The Safe Browsing monitor only ever asks Google about a domain's HOMEPAGE
// (http(s)://domain/). Our anti-red cloak keeps that homepage clean for Google's
// crawler, so the monitor reports "clear" — even when a real visitor is shown a
// page (or sent to a link / form target) that Chrome warns about. That blind spot
// is how a flagged site slips past us (partytimeinvite.com, 2026-12-04).
//
// This checker opens the domain in a REAL headless browser, follows what a visitor
// actually reaches, and submits those real URLs — the landing page, every on-page
// link host and every form `action` target — to Safe Browsing. So we catch flags
// on the real pages/links, not just the bare homepage, and alert.
//
// Known limits (said plainly, not hidden):
//  • From our datacenter IP the cloak may serve the browser the scanner decoy; we
//    detect that ("probe_cloaked": we landed off the customer's domain) and report
//    it instead of pretending we saw the real page.
//  • Chrome's on-device phishing model (the client-side red) has no server API;
//    nothing here can read it. For a genuine false positive the real remedy is a
//    Google review request on that domain. This checker widens LIST coverage and
//    flags cloak/redirect anomalies; it is not a copy of Chrome's verdict.
const fs = require('fs')
const sbService = require('./safe-browsing-service')

const DECOY_HOSTS = ['wikipedia.org', 'iana.org', 'example.com', 'example.org', 'example.net', 'iana.com']
const DESKTOP_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36'
const hostOf = (u) => { try { return new URL(u).hostname.replace(/^www\./, '').toLowerCase() } catch { return null } }
const baseDomain = (h) => (h || '').split('.').slice(-2).join('.')
const isDecoy = (h) => !!h && DECOY_HOSTS.some(d => h === d || h.endsWith('.' + d))

function chromePath() {
  return process.env.CHROME_PATH || ['/opt/nomadly/chrome/headless-shell', '/root/bin/chromium', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find(p => fs.existsSync(p))
}

// Open domain as a human-like browser; return what a visitor actually reaches.
async function render(domain, { timeout = 30000 } = {}) {
  const puppeteer = require('puppeteer-core')
  const exe = chromePath()
  const ws = exe ? null : process.env.BROWSER_WS_ENDPOINT
  if (!exe && !ws) return { error: 'no_browser' }
  const br = ws
    ? await puppeteer.connect({ browserWSEndpoint: ws, protocolTimeout: timeout })
    : await puppeteer.launch({ executablePath: exe, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage', '--lang=en-US'] })
  try {
    const page = await br.newPage()
    await page.setUserAgent(DESKTOP_UA)
    await page.setExtraHTTPHeaders({ 'Accept-Language': 'en-US,en;q=0.9' })
    // Look like a real browser, not headless (navigator.webdriver = false, has languages/plugins).
    await page.evaluateOnNewDocument(() => {
      Object.defineProperty(navigator, 'webdriver', { get: () => false })
      Object.defineProperty(navigator, 'languages', { get: () => ['en-US', 'en'] })
      Object.defineProperty(navigator, 'plugins', { get: () => [1, 2, 3] })
    })
    await page.setViewport({ width: 1280, height: 800 })
    let status = null
    page.on('response', r => { if (r.url().replace(/\/$/, '') === `https://${domain}` || r.url().replace(/\/$/, '') === `http://${domain}`) status = r.status() })
    await page.goto(`https://${domain}/`, { waitUntil: 'networkidle2', timeout }).catch(() => {})
    await new Promise(r => setTimeout(r, 3000))
    const finalUrl = page.url()
    const title = await page.title().catch(() => '')
    const body = (await page.evaluate(() => document.body ? document.body.innerText.slice(0, 2000) : '').catch(() => '')) || ''
    const links = await page.evaluate(() => Array.from(document.querySelectorAll('a[href]')).map(a => a.href).slice(0, 200)).catch(() => [])
    const forms = await page.evaluate(() => Array.from(document.querySelectorAll('form[action]')).map(f => f.action)).catch(() => [])
    const shot = await page.screenshot({ type: 'jpeg', quality: 55 }).catch(() => null)
    return { finalUrl, status, title, body, links, forms, screenshot: shot }
  } finally { ws ? await br.disconnect().catch(() => {}) : await br.close().catch(() => {}) }
}

// Full real-view check for one domain. Returns a verdict object (never throws).
async function checkDomain(domain, { sb = sbService, timeout = 30000 } = {}) {
  const d = String(domain || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '')
  if (!d) return { domain, error: 'bad_domain' }
  let r
  try { r = await render(d, { timeout }) } catch (e) { return { domain: d, error: e.message } }
  if (r.error) return { domain: d, error: r.error }

  const finalHost = hostOf(r.finalUrl)
  const probeCloaked = isDecoy(finalHost) || (finalHost && baseDomain(finalHost) !== baseDomain(d))
  // Our own anti-red interstitial/placeholder — means the probe did not get past cloaking to the
  // real page (expected from our datacenter IP). The result below is "clear as far as we can see".
  const reachedChallenge = /^(Security Check|Professional Business Solutions)$/i.test((r.title || '').trim())
  const sawRealContent = !probeCloaked && !reachedChallenge
  // Real URLs a visitor touches: landing + form targets + link hosts on the customer's own domain.
  const sameSite = (u) => { const h = hostOf(u); return h && baseDomain(h) === baseDomain(d) }
  const urls = [`https://${d}/`, r.finalUrl, ...r.forms, ...r.links.filter(sameSite)].filter(u => /^https?:\/\//i.test(u))
  const offDomainFormHosts = [...new Set(r.forms.map(hostOf).filter(h => h && baseDomain(h) !== baseDomain(d)))]

  const gsb = await sb.checkUrls(urls).catch(e => ({ safe: null, threats: [], error: e.message }))
  return {
    domain: d,
    finalUrl: r.finalUrl,
    finalHost,
    httpStatus: r.status,
    title: r.title,
    probeCloaked,                 // our probe was shown the decoy / sent off-domain (likely our IP is cloaked)
    reachedChallenge,             // landed on our own Security Check / placeholder, not the real page
    sawRealContent,               // true only when we actually rendered the customer's real page
    offDomainFormHosts,           // forms posting to another domain (a classic deceptive signal if unexpected)
    checkedUrlCount: new Set(urls).size,
    gsbSafe: gsb.safe,
    threats: gsb.threats || [],
    gsbError: gsb.error || null,
    screenshot: r.screenshot,     // Buffer (jpeg) — caller may store/forward; not persisted here
    flagged: gsb.safe === false && (gsb.threats || []).length > 0,
    at: new Date(),
  }
}

module.exports = { checkDomain, render, isDecoy }
