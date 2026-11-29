'use strict'
// Bird-only outbound: every failure alerts the admin by email and on the admin bot (same problem at most once per 10 min).
const log = (...a) => console.log('[BirdAlert]', ...a)
let telegram = () => {}
const setTelegram = (fn) => { if (typeof fn === 'function') telegram = fn }
const last = new Map()

// Bird turning one call away (e.g. cause 21/38) is retried by itself, and one number that keeps refusing is failed on its own.
// Only alert when 3+ DIFFERENT numbers are refused within 5 minutes (a real Bird problem). Everything else alerts straight away.
const refusals = []
function birdAlert(key, text) {
  try { require('./voice-map').event('fail', `Bird: ${text}`) } catch (_) {}
  if (/refused the call/i.test(String(text))) {
    const now = Date.now()
    refusals.push({ at: now, to: (String(text).match(/→\s*(\+?\d+)/) || [])[1] || `?${now}` })
    while (refusals.length && now - refusals[0].at > 5 * 60000) refusals.shift()
    const numbers = new Set(refusals.map(r => r.to)).size
    if (numbers < 3) { log(`${text} (retried automatically — alert only if it keeps happening)`); return }
    key = 'bird-refusals'
    text = `Bird refused calls to ${numbers} different numbers in the last 5 minutes (${refusals.length} attempts). Latest: ${text}`
  }
  if (Date.now() - (last.get(key) || 0) < 10 * 60000) return
  last.set(key, Date.now())
  log(text)
  try { telegram(`🚨 [Bird outbound] ${text}`) } catch (_) {}
  require('./admin-mail').adminMail('CloudIVR: outbound call failed on Bird', `<p><b>An outbound call could not go through Bird.</b></p><p>${String(text).replace(/</g, '&lt;')}</p>`)
}

module.exports = { birdAlert, setTelegram }
