'use strict'
// Bird's caller-ID check never reaches Plivo toll-free numbers, so Business customers on one are moved, in place and free,
// to a Plivo USA local number (menu, forwarding, voicemail, SIP login, plan, renewal stay). Old number is released on
// Plivo and dropped from Bird. Customers get a message (no provider names, no mention of verification).
// Usage (prod release dir): node js/scripts/swap-plivo-tollfree-to-local.js [--apply] [--only=<chatId>] [--no-notify] [--area=<npa>]
require('../config-setup')
const { MongoClient } = require('mongodb')
const axios = require('axios')
const pl = require('../plivo')
const bird = require('../bird')

const APPLY = process.argv.includes('--apply')
const NOTIFY = !process.argv.includes('--no-notify')
const arg = (k) => (process.argv.find(a => a.startsWith(`--${k}=`)) || '').split('=')[1] || null
const ONLY = arg('only'), AREA = arg('area')
const pretty = (p) => String(p).replace(/^\+1(\d{3})(\d{3})(\d{4})$/, '+1 $1-$2-$3')
const used = new Set()

async function pick() {
  for (const a of [AREA, null]) {
    const r = (await pl.searchNumbers('US', 'local', a, 10)).filter(x => !used.has(x.phone_number))
    if (r.length) { used.add(r[0].phone_number); return r[0].phone_number }
  }
  return null
}

async function tell(db, chatId, text) {
  if (!NOTIFY) return 'skipped'
  try {
    if (require('../cloudivr-web/notify').isWebChatId(chatId)) {
      const notify = require('../cloudivr-web/notify'); notify.setDb(db)
      await notify.push(chatId, text.replace(/<[^>]+>/g, ''), null, { kind: 'number' }); return 'in-app'
    }
    await axios.post(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN_PROD}/sendMessage`, { chat_id: chatId, text, parse_mode: 'HTML', disable_web_page_preview: true }, { timeout: 15000 })
    return 'telegram'
  } catch (e) { return `failed: ${e.response?.data?.description || e.message}` }
}

;(async () => {
  const c = await MongoClient.connect(process.env.MONGO_URL); const db = c.db(process.env.DB_NAME)
  const col = db.collection('phoneNumbersOf')
  const swaps = []
  for (const d of await col.find(ONLY ? { _id: isNaN(ONLY) ? ONLY : Number(ONLY) } : { 'val.numbers': { $elemMatch: { provider: 'plivo', type: 'toll_free', status: 'active' } } }).toArray())
    for (const n of (d.val?.numbers || []).filter(x => x.provider === 'plivo' && x.type === 'toll_free' && x.status === 'active')) swaps.push({ chatId: d._id, n, to: await pick() })
  for (const s of swaps) console.log(`${APPLY ? '→' : '[dry]'} ${s.chatId} ${s.n.phoneNumber} (${s.n.plan}) → ${s.to || 'NONE FOUND'}`)
  if (!APPLY) { await c.close(); process.exit(0) }

  for (const s of swaps) {
    if (!s.to) continue
    const bought = await pl.buyNumber(s.to)
    if (!bought) { console.log(`  ✗ ${s.n.phoneNumber}: buy failed for ${s.to}`); continue }
    const nu = bought.phone_numbers[0].phone_number, old = s.n.phoneNumber, now = new Date().toISOString()
    const set = { phoneNumber: nu, type: 'local', telnyxOrderId: bought.id, swappedFrom: old, swappedAt: now }
    const $set = Object.fromEntries(Object.entries(set).map(([k, v]) => [`val.numbers.$.${k}`, v]))
    const r = await col.updateOne({ _id: s.chatId, 'val.numbers': { $elemMatch: { phoneNumber: old, status: 'active' } } }, { $set })
    await col.updateMany({ _id: s.chatId }, { $set: { 'val.numbers.$[x].parentNumber': nu } }, { arrayFilters: [{ 'x.parentNumber': old }] })
    const camp = await db.collection('bulkCallCampaigns').updateMany({ callerId: old, status: { $nin: ['completed', 'cancelled', 'canceled', 'failed'] } }, { $set: { callerId: nu } })
    await db.collection('sipPresence').updateMany({ phoneNumber: old }, { $set: { phoneNumber: nu } })
    await db.collection('sipPreDialBlocklist').updateMany({ phoneNumber: old }, { $set: { phoneNumber: nu } })
    const cd = await db.collection('callerIdDefaults').findOne({ _id: old })
    if (cd) { await db.collection('callerIdDefaults').insertOne({ ...cd, _id: nu }).catch(() => {}); await db.collection('callerIdDefaults').updateOne({ _id: old }, { $set: { replacedBy: nu } }) }
    await pl.releaseNumber(`pl:${old}`).catch(e => console.log(`  ⚠ release ${old}: ${e.message}`))
    const bv = (await bird.listCallerIds().catch(() => [])).filter(v => pl.e164(v.phone_number) === old)
    for (const v of bv) await bird.deleteCallerId(v.id).catch(() => {})
    await db.collection('birdCallerIdVerify').updateOne({ _id: old }, { $set: { status: 'removed', removedAt: new Date() } })
    const msg = `📞 <b>Your business number has changed</b>\n\nTo give your line better calling support, we moved you to a new number at no cost:\n\n<b>${pretty(nu)}</b>\n\nEverything moved over: your menu, forwarding, voicemail, SIP / softphone login, plan and renewal date. Incoming calls work now; outgoing calls will show the new number shortly.\n\nPlease update the number anywhere you publish it.`
    const sent = await tell(db, s.chatId, msg)
    await db.collection('numberReplacements').insertOne({ chatId: s.chatId, from: old, to: nu, reason: 'plivo_tollfree_bird', notified: sent, at: new Date() })
    console.log(`  ✓ ${old} → ${nu} updated=${r.modifiedCount} campaigns=${camp.modifiedCount} birdRemoved=${bv.length} notified=${sent}`)
  }
  await c.close(); process.exit(0)
})().catch(e => { console.error('ERR', e.message); process.exit(1) })
