// Weekly Telegram visitor report for hosting customers: visitors + top countries per domain on the plan (Cloudflare, last 7 days).
const cf = require('./cf-service')

const WEEK = 7 * 24 * 3600000
const L = {
  en: { title: '📊 <b>Your weekly visitor report</b>', sub: 'Last 7 days · real visitors', visitors: 'visitors', none: 'No visitors yet', top: 'Top countries', more: 'See daily charts, last visitors and more in your HostPanel → Analytics.', off: 'stop these reports' },
  fr: { title: '📊 <b>Votre rapport hebdomadaire de visiteurs</b>', sub: '7 derniers jours · vrais visiteurs', visitors: 'visiteurs', none: 'Pas encore de visiteurs', top: 'Principaux pays', more: 'Graphiques, derniers visiteurs et plus dans HostPanel → Analytics.', off: 'arrêter ces rapports' },
  zh: { title: '📊 <b>每周访客报告</b>', sub: '最近 7 天 · 真实访客', visitors: '位访客', none: '暂无访客', top: '主要国家', more: '在 HostPanel → Analytics 查看每日图表、最近访客等。', off: '停止接收这些报告' },
  hi: { title: '📊 <b>आपकी साप्ताहिक विज़िटर रिपोर्ट</b>', sub: 'पिछले 7 दिन · असली विज़िटर', visitors: 'विज़िटर', none: 'अभी कोई विज़िटर नहीं', top: 'शीर्ष देश', more: 'HostPanel → Analytics में दैनिक चार्ट, पिछले विज़िटर और बहुत कुछ देखें।', off: 'ये रिपोर्ट बंद करें' },
  fa: { title: '📊 <b>گزارش هفتگی بازدیدکنندگان</b>', sub: '۷ روز گذشته · بازدیدکنندگان واقعی', visitors: 'بازدیدکننده', none: 'هنوز بازدیدکننده‌ای نیست', top: 'کشورهای برتر', more: 'نمودارها و آخرین بازدیدکنندگان در HostPanel → Analytics.', off: 'توقف این گزارش‌ها' },
}
const flag = cc => (/^[A-Z]{2}$/.test(cc || '') && !['XX', 'T1'].includes(cc) ? String.fromCodePoint(...[...cc].map(ch => 127397 + ch.charCodeAt(0))) : '🌐')
const cname = (cc, lang) => { if (!cc || cc === 'XX') return '??'; try { return new Intl.DisplayNames([lang, 'en'], { type: 'region' }).of(cc) || cc } catch (_) { return cc } }
const fmt = n => Number(n || 0).toLocaleString('en-US')
const esc = s => String(s).replace(/[<>&]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]))

async function domainStats(domain, plan) {
  const zone = await cf.getZoneByName(domain).catch(() => null)
  let a = null
  if (zone) a = await cf.getDetailedZoneAnalytics(zone.id, 7).catch(() => null)
  else if (plan?.cpPass_encrypted) {
    try {
      const cpPass = require('./cpanel-auth').decrypt({ encrypted: plan.cpPass_encrypted, iv: plan.cpPass_iv, tag: plan.cpPass_tag })
      a = await require('./hosting-log-analytics').getLogAnalytics({ proxy: require('./cpanel-proxy'), cpUser: plan._id, cpPass, host: plan.whmHost || null, domain, days: 7 })
    } catch (_) { a = null }
  }
  if (!a?.success) return null
  const total = a.totals?.realVisitors ?? a.totals?.uniqueVisitors ?? 0
  const vs = (a.byCountry || []).map(c => ({ cc: c.country, v: c.visitors ?? c.requests ?? 0 })).filter(c => c.v > 0)
  const sum = vs.reduce((s, c) => s + c.v, 0) || 1
  return { domain, total, top: vs.slice(0, 5).map(c => ({ ...c, pct: Math.round((c.v / sum) * 1000) / 10 })) }
}

function render(stats, lang, panelUrl) {
  const t = L[lang] || L.en
  const blocks = stats.map(s => {
    const head = `🌐 <b>${esc(s.domain)}</b> — ${s.total ? `${fmt(s.total)} ${t.visitors}` : t.none}`
    if (!s.total || !s.top.length) return head
    return `${head}\n${s.top.map(c => `   ${flag(c.cc)} ${cname(c.cc, lang)}  ${c.pct}%`).join('\n')}`
  })
  return [t.title, `<i>${t.sub}</i>`, '', blocks.join('\n\n'), '', t.more + (panelUrl ? `\n${panelUrl}` : ''), `\n<i>/visitorreport_off — ${t.off}</i>`].join('\n').trim()
}

// One pass: every live plan whose last report is ≥7 days old (or never) and not opted out gets one message.
async function runOnce({ db, send, resolveLang, panelUrl, log = console.log, now = Date.now() }) {
  const col = db.collection('cpanelAccounts')
  const due = await col.find({
    deleted: { $ne: true }, suspended: { $ne: true }, chatId: { $exists: true, $nin: [null, ''] },
    visitorReportOff: { $ne: true },
    $or: [{ visitorReportAt: { $exists: false } }, { visitorReportAt: { $lt: new Date(now - WEEK + 3600000) } }],
  }, { projection: { chatId: 1, domain: 1, addonDomains: 1, cpPass_encrypted: 1, cpPass_iv: 1, cpPass_tag: 1, whmHost: 1 } }).limit(200).toArray()
  let sent = 0
  for (const p of due) {
    if (!/^-?\d+$/.test(String(p.chatId))) { await col.updateOne({ _id: p._id }, { $set: { visitorReportAt: new Date(now) } }); continue }
    const domains = [...new Set([p.domain, ...(p.addonDomains || []).map(x => (typeof x === 'string' ? x : x?.domain))].filter(Boolean).map(d => String(d).toLowerCase()))].slice(0, 10)
    const stats = []
    for (const d of domains) { const s = await domainStats(d, p); if (s) stats.push(s) }
    await col.updateOne({ _id: p._id }, { $set: { visitorReportAt: new Date(now) } })
    if (!stats.length) continue
    try { await send(String(p.chatId), render(stats, (await resolveLang?.(String(p.chatId))) || 'en', panelUrl)); sent++ } catch (e) { log(`[VisitorReport] send ${p.chatId} failed: ${e.message}`) }
  }
  if (due.length) log(`[VisitorReport] checked ${due.length} plan(s), sent ${sent}`)
  return { checked: due.length, sent }
}

function start(opts) {
  if (process.env.HOSTING_VISITOR_REPORT_ENABLED === 'false') return null
  let running = false
  const t = require('./active-slot').singletonInterval('hosting-visitor-report', async () => {
    const db = opts.getDb()
    if (running || !db) return
    running = true
    try { await runOnce({ ...opts, db }) } catch (e) { opts.log?.(`[VisitorReport] error: ${e.message}`) } finally { running = false }
  }, 60 * 60000)
  if (t && typeof t.unref === 'function') t.unref()
  return t
}

module.exports = { runOnce, render, start }
