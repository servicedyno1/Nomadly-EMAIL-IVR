'use strict'
// One unique order ID for every paid order on every service: ORD-XXXX-XXXX (Crockford base32, no 0/O/1/I mix-ups).
// Registry `orderIds` (unique _id) guarantees uniqueness across all bots and the web app sharing a database.
// install(db): every charge written to `transactions` / `phoneTransactions` gets an orderId automatically.
const crypto = require('crypto')
const { Collection } = require('mongodb')

const ALPHA = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
const CHARGE_COLS = new Set(['transactions', 'phoneTransactions'])
const NOT_ORDER = /refund|reversal|bonus|reward|credit|adjust|migrate|restore|gift|admin/i
const REUSE_MS = 3 * 60000
let reg = null
let txns = null

const gen = () => { const b = crypto.randomBytes(8); let s = ''; for (let i = 0; i < 8; i++) s += ALPHA[b[i] & 31]; return `ORD-${s.slice(0, 4)}-${s.slice(4)}` }

async function mint({ service, chatId, ref = null, amount = null } = {}) {
  for (let i = 0; i < 5; i++) {
    const _id = gen()
    if (!reg) return _id
    try { await reg.insertOne({ _id, service: service || null, chatId: chatId != null ? String(chatId) : null, ref, amount, announced: false, at: new Date() }); return _id } catch (e) { if (e.code !== 11000) throw e }
  }
  throw new Error('order id: could not mint a unique id')
}

// The order the customer just paid for: reuse an ID the charge already got (same chat, last 3 min), else mint one.
async function forOrder({ service, chatId, amount = null }) {
  if (reg && chatId != null) {
    const r = await reg.findOneAndUpdate({ chatId: String(chatId), announced: false, amount: { $not: { $lt: 1 } }, at: { $gt: new Date(Date.now() - REUSE_MS) } }, { $set: { announced: true, service } }, { sort: { at: -1 }, returnDocument: 'after', includeResultMetadata: false }).catch(() => null)
    if (r?._id) return r._id
  }
  const id = await mint({ service, chatId, amount })
  if (reg) await reg.updateOne({ _id: id }, { $set: { announced: true } }).catch(() => {})
  return id
}

const isCharge = (col, d) => {
  const kind = String(col === 'phoneTransactions' ? d.action || '' : d.type || '')
  return Number(d.amount) > 0 && d.status !== 'failed' && !NOT_ORDER.test(kind)
}
// Give a charge record its order ID before it is saved (no-op for refunds, credits and existing IDs).
async function stamp(col, doc) {
  if (!doc || typeof doc !== 'object' || doc.orderId || !isCharge(col, doc)) return doc
  const ref = doc._id != null ? String(doc._id) : 'record'
  // The flow already announced this order (alert sent before the charge was saved): same ID.
  const prior = reg && doc.chatId != null && Number(doc.amount) >= 1 ? await reg.findOneAndUpdate({ chatId: String(doc.chatId), ref: null, announced: true, at: { $gt: new Date(Date.now() - REUSE_MS) } }, { $set: { ref, amount: Number(doc.amount) } }, { sort: { at: -1 }, returnDocument: 'after', includeResultMetadata: false }).catch(() => null) : null
  doc.orderId = prior?._id || await mint({ service: doc.type || doc.action || col, chatId: doc.chatId, ref, amount: Number(doc.amount) }).catch(() => gen())
  return doc
}

const WEB = /^5000000000\d{3,}$/
const NAMES = { 'bulksms-payment': 'BulkSMS', 'business-email': 'Business email', 'business-email-renewal': 'Business email monthly', 'esim-purchase': 'USA eSIM', 'esim-renewal': 'eSIM renewal', 'travel-esim': 'Travel eSIM', 'esim-intl': 'UK / Netherlands eSIM', 'fax-number': 'Fax number', 'fax-number-renewal': 'Fax number renewal', purchase: 'Phone number', purchase_sub: 'Extra phone number', renew: 'Phone number renewal', auto_renew: 'Phone number renewal', upgrade: 'Plan upgrade', 'wallet-topup': 'Wallet top-up', 'lead-check': 'Lead check', leads: 'Lead list', 'hosted-sms-setup': 'Business texting setup', 'hosted-sms-renewal': 'Business texting monthly', 'mobile-number-purchase': 'USA texting number' }
const label = (s) => NAMES[s] || String(s || 'order').replace(/[-_]+/g, ' ').replace(/^./, c => c.toUpperCase())
// A charge already refunded within the 90 s (e.g. the provider rejected the order) gets no receipt.
async function refunded(o) {
  const t = txns && await txns.findOne({ orderId: o._id }, { projection: { chatId: 1, metadata: 1 } }).catch(() => null)
  const line = t?.metadata?.lineId
  return !!(line && await txns.findOne({ chatId: t.chatId, type: /refund/, 'metadata.lineId': line }, { projection: { _id: 1 } }).catch(() => null))
}
// Orders no flow announced itself (90 s after the charge): the customer still gets the receipt and the admin the ID. Usage charges under $1 stay silent.
async function sweep({ sendBot, sendWeb, admin }) {
  if (!reg) return
  const now = Date.now()
  for (const o of await reg.find({ announced: false, amount: { $gte: 1 }, at: { $lt: new Date(now - 90000), $gt: new Date(now - 86400000) } }).limit(50).toArray()) {
    const r = await reg.updateOne({ _id: o._id, announced: false }, { $set: { announced: true } })
    if (!r.modifiedCount || o.chatId == null) continue
    if (await refunded(o)) continue
    const web = WEB.test(o.chatId)
    if (web) await sendWeb?.(o.chatId, `🧾 Receipt — ${label(o.service)} $${Number(o.amount).toFixed(2)} · Order ID ${o._id}. Quote it to support for anything about this order.`)?.catch?.(() => {})
    else await sendBot?.(o.chatId, o._id)?.catch?.(() => {})
    admin?.(`🧾 Order <code>${o._id}</code> · ${label(o.service)} · $${Number(o.amount).toFixed(2)} · ${web ? 'CloudIVR web ' : ''}${o.chatId}`)
  }
}

function install(db, deps = null) {
  reg = db.collection('orderIds')
  txns = db.collection('transactions')
  reg.createIndex({ chatId: 1, at: -1 }).catch(() => {})
  reg.createIndex({ announced: 1, at: 1 }).catch(() => {})
  if (deps) require('./active-slot').singletonInterval('order-id-receipts', () => sweep(deps).catch(e => console.log(`[OrderId] sweep: ${e.message}`)), 60000)
  if (Collection.prototype._orderIdHooked) return
  const orig = Collection.prototype.insertOne
  Collection.prototype.insertOne = async function (doc, ...rest) {
    if (CHARGE_COLS.has(this.collectionName)) await stamp(this.collectionName, doc)
    return orig.call(this, doc, ...rest)
  }
  Collection.prototype._orderIdHooked = true
}


const RECEIPT = {
  en: (id) => `🧾 Order ID: <code>${id}</code>\nKeep it — quote it to support for anything about this order.`,
  fr: (id) => `🧾 N° de commande : <code>${id}</code>\nConservez-le — donnez-le au support pour toute question sur cette commande.`,
  zh: (id) => `🧾 订单号：<code>${id}</code>\n请保存 — 咨询此订单时请向客服提供。`,
  hi: (id) => `🧾 ऑर्डर ID: <code>${id}</code>\nइसे संभाल कर रखें — इस ऑर्डर के बारे में सपोर्ट को यही बताएं।`,
}
const receipt = (lang, id) => (RECEIPT[lang] || RECEIPT.en)(id)

module.exports = { mint, forOrder, install, stamp, sweep, receipt, gen, isCharge }
