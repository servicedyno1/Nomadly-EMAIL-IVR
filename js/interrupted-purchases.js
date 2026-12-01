'use strict'
// Wallet checkouts interrupted by a restart (deploy/reload) between the wallet charge and the delivery.
// Every 1-tap wallet checkout is bracketed by begin()/end(); a marker still "running" after its process is gone
// means the handler died mid-way. Cloud Phone orders are finished automatically (charge returned, the same tap
// replayed through the normal flow, the user told); any other product goes to the admin.
const crypto = require('crypto')

const BOOT = crypto.randomBytes(6).toString('hex')
const STALE_MS = 15 * 60000
// Long enough that the other blue/green slot has surely finished (or died) before we touch its order.
const GRACE_MS = 5 * 60000
let D = null
const col = () => D.db.collection('interruptedPurchases')
const usdOut = async (chatId) => Number((await D.walletOf.findOne({ _id: String(chatId) }))?.usdOut || 0)
const MSG = {
  en: '⏳ Your purchase was interrupted by a short maintenance restart. We’re finishing it now — no need to pay again.',
  fr: '⏳ Votre achat a été interrompu par un court redémarrage de maintenance. Nous le finalisons maintenant — inutile de payer à nouveau.',
  zh: '⏳ 您的购买因短暂的维护重启而中断。我们正在为您完成 — 无需再次付款。',
  hi: '⏳ आपकी खरीद एक छोटे रखरखाव रीस्टार्ट से रुक गई थी। हम इसे अभी पूरा कर रहे हैं — दोबारा भुगतान की ज़रूरत नहीं।',
}
const REVIEW = {
  en: '⏳ Your purchase was interrupted by a short maintenance restart. Our team has been alerted and will confirm it shortly.',
  fr: '⏳ Votre achat a été interrompu par un court redémarrage de maintenance. Notre équipe a été alertée et vous confirmera sous peu.',
  zh: '⏳ 您的购买因短暂的维护重启而中断。我们的团队已收到通知，将很快为您确认。',
  hi: '⏳ आपकी खरीद एक छोटे रखरखाव रीस्टार्ट से रुक गई थी। हमारी टीम को सूचित कर दिया गया है और वह जल्द पुष्टि करेगी।',
}

function init(deps) {
  D = deps
  const run = () => recover().catch(e => D.log(`[InterruptedPurchase] ${e.message}`))
  setTimeout(run, 20000).unref?.()
  setInterval(run, 2 * 60000).unref?.()
}

// These flows persist and resume their own work after a restart (leadJobs), so a marker would only raise a false alarm.
const SELF_RESUMING = new Set(['buyLeadsSelectFormat'])

async function begin({ chatId, key, message, info }) {
  if (!D || SELF_RESUMING.has(key)) return null
  try {
    const { _id, ...snapshot } = info || {}
    const _idm = crypto.randomUUID()
    await col().insertOne({ _id: _idm, chatId: String(chatId), key, message, snapshot, usdOutBefore: await usdOut(chatId), boot: BOOT, status: 'running', startedAt: new Date() })
    return _idm
  } catch (e) { D.log(`[InterruptedPurchase] begin failed: ${e.message}`); return null }
}
async function end(id) { if (id && D) await col().updateOne({ _id: id }, { $set: { status: 'done', endedAt: new Date() } }).catch(() => {}) }

const lang = (m) => (MSG[m.snapshot?.userLanguage] ? m.snapshot.userLanguage : 'en')
async function phoneDelivered(m) {
  const nums = (await D.db.collection('phoneNumbersOf').findOne({ _id: m.chatId }))?.val?.numbers || []
  if (nums.some(n => n.phoneNumber === m.snapshot?.cpSelectedNumber && n.status !== 'released')) return true
  return !!(await D.db.collection('phoneTransactions').findOne({ chatId: { $in: [m.chatId, Number(m.chatId)] }, timestamp: { $gte: m.startedAt } }))
}

async function resumePhone(m, charged) {
  if (await phoneDelivered(m)) return 'delivered_already'
  await D.atomicIncrement(D.walletOf, m.chatId, 'usdIn', charged)
  await D.state.updateOne({ _id: m.chatId }, { $set: { ...m.snapshot, action: 'phone-pay', processingPayment: false } })
  await D.send(m.chatId, MSG[lang(m)])
  D.bot.processUpdate({ update_id: Date.now(), message: { message_id: Date.now() % 1e9, date: Math.floor(Date.now() / 1000), text: m.message, from: { id: Number(m.chatId), is_bot: false, first_name: 'User' }, chat: { id: Number(m.chatId), type: 'private' } } })
  return 'resumed'
}

async function recover() {
  const now = Date.now()
  const stuck = await col().find({ status: 'running', startedAt: { $lt: new Date(now - GRACE_MS) }, $or: [{ boot: { $ne: BOOT } }, { startedAt: { $lt: new Date(now - STALE_MS) } }] }).toArray()
  for (const s of stuck) {
    const m = await col().findOneAndUpdate({ _id: s._id, status: 'running' }, { $set: { status: 'recovering', recoverBoot: BOOT } }, { returnDocument: 'after', includeResultMetadata: false })
    if (!m) continue
    const charged = Math.round(((await usdOut(m.chatId)) - Number(m.usdOutBefore || 0)) * 100) / 100
    const price = Number(m.snapshot?.cpPrice || m.snapshot?.price || 0)
    let outcome = 'not_charged'
    try {
      if (charged > 0.009) outcome = m.key === 'phone-pay' && price > 0 && Math.abs(charged - price) < 0.01 ? await resumePhone(m, charged) : 'needs_review'
      if (outcome === 'needs_review') await D.send(m.chatId, REVIEW[lang(m)])
    } catch (e) { outcome = `error: ${e.message}` }
    await col().updateOne({ _id: m._id }, { $set: { status: outcome === 'resumed' || outcome === 'not_charged' || outcome === 'delivered_already' ? outcome : 'needs_review', outcome, charged, recoveredAt: new Date() } })
    D.log(`[InterruptedPurchase] ${m.key} chat ${m.chatId} charged $${charged} → ${outcome}`)
    if (charged > 0.009) D.notifyAdmin(`⚠️ <b>Interrupted wallet purchase</b>\nUser: <code>${m.chatId}</code>\nOrder: ${m.key} · charged $${charged}\nOutcome: <b>${outcome}</b>${outcome === 'resumed' ? ' (charge returned, order re-run automatically)' : ' — please check this order'}`)
  }
}

module.exports = { init, begin, end, recover, BOOT }
