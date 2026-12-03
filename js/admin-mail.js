'use strict'
// Admin alert email (Bird failures, provider balance/health). Sender: CLOUDIVR_MAIL_SENDER, else MAIL_SENDER.
// Anti-flood: the same kind of alert (subject without numbers) is emailed at most once per 12 h, and at most
// 25 alert emails go out per day. Skipped ones are counted and mentioned in the next email of that kind.
// Telegram admin alerts are unchanged, so nothing is lost.
const fs = require('fs')
const to = () => process.env.BIRD_ALERT_EMAIL || 'moxxcompany@gmail.com'
const WINDOW_MS = Number(process.env.ADMIN_MAIL_WINDOW_MS) || 12 * 3600000
const DAILY_CAP = Number(process.env.ADMIN_MAIL_DAILY_CAP) || 25
const FILE = process.env.ADMIN_MAIL_STATE_FILE || require('path').join(require('os').tmpdir(), `admin-mail-${process.env.DB_NAME || 'app'}.json`)

let st = { kinds: {}, day: '', sent: 0 }
try { st = { ...st, ...JSON.parse(fs.readFileSync(FILE, 'utf8')) } } catch { /* first run */ }
const save = () => { try { fs.writeFileSync(FILE, JSON.stringify(st)) } catch { /* tmp not writable: memory only */ } }
// "CloudIVR provider alert: ✅ 2Chat answers again" and "... 2Chat not answering (timeout 12s)" are two kinds;
// amounts, dates and counts don't make a new kind.
const kindOf = (subject) => String(subject).toLowerCase().replace(/\(.*?\)/g, '').replace(/[$€£]?\d[\d.,:/-]*/g, '#').replace(/\s+/g, ' ').trim().slice(0, 120)

function gate(subject, now = Date.now()) {
  const day = new Date(now).toISOString().slice(0, 10)
  if (st.day !== day) { st.day = day; st.sent = 0 }
  const k = kindOf(subject), cur = st.kinds[k] || { at: 0, skipped: 0 }
  if (now - cur.at < WINDOW_MS || st.sent >= DAILY_CAP) { cur.skipped += 1; st.kinds[k] = cur; save(); return null }
  const skipped = cur.skipped
  st.kinds[k] = { at: now, skipped: 0 }
  st.sent += 1
  for (const [key, v] of Object.entries(st.kinds)) if (now - v.at > 7 * 86400000) delete st.kinds[key]
  save()
  return { skipped, since: cur.at }
}

function adminMail(subject, html) {
  const address = process.env.CLOUDIVR_MAIL_SENDER || process.env.MAIL_SENDER
  if (!address) { console.log(`[AdminMail] no sender configured (CLOUDIVR_MAIL_SENDER / MAIL_SENDER) — skipped "${subject}"`); return Promise.resolve(false) }
  const g = gate(subject)
  if (!g) { console.log(`[AdminMail] "${subject}" not emailed (same alert emailed recently or daily cap) — still sent on Telegram`); return Promise.resolve(false) }
  const more = g.skipped ? `<p><i>${g.skipped} more alert${g.skipped > 1 ? 's' : ''} like this since ${new Date(g.since).toISOString().slice(0, 16).replace('T', ' ')} UTC were not emailed (see Telegram for each one).</i></p>` : ''
  return require('./mailer').send({ from: { name: process.env.MAIL_SENDER_NAME || 'CloudIVR', email: address }, to: to(), subject, html: `${html}${more}<p>Time: ${new Date().toISOString()}</p>` })
    .then(() => true, e => { console.log(`[AdminMail] "${subject}" failed: ${e.message}`); return false })
}

// Alerts to the CloudIVR admin address (CIVR_ADMIN_EMAIL): 2Chat, pending orders, failover, wallet audit. Same anti-flood gate.
function civrAdminMail(subject, html) {
  const addr = process.env.CIVR_ADMIN_EMAIL
  if (!addr) return Promise.resolve(false)
  const g = gate(`civr|${subject}`)
  if (!g) { console.log(`[AdminMail] "${subject}" not emailed to CIVR admin (sent recently or daily cap) — still on Telegram`); return Promise.resolve(false) }
  const more = g.skipped ? `<p><i>${g.skipped} more alert${g.skipped > 1 ? 's' : ''} like this since ${new Date(g.since).toISOString().slice(0, 16).replace('T', ' ')} UTC were not emailed (see Telegram).</i></p>` : ''
  return require('./cloudivr-web/auth').sendMail(addr, subject, `${html}${more}`).then(() => true, () => false)
}

module.exports = { adminMail, civrAdminMail, _gate: gate, _kindOf: kindOf, _reset: () => { st = { kinds: {}, day: '', sent: 0 } } }
