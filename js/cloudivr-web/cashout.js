'use strict'
// Wallet cash-outs: only money earned from keypad payment links or credited gift cards can be cashed out, in any crypto we accept.
// Request → the amount is set aside (not spendable) → admin pays it by hand and presses Accept (wallet debited for
// good, "Cash-out" on the statement) or Reject (set-aside amount goes back to the balance).
const { ObjectId } = require('mongodb')
const { walletOps, round2 } = require('./wallet')
const { logTransaction } = require('../transaction-id.js')

const MIN_USD = 50
const FEE_PCT = 15
const net = (usd) => round2(usd * (1 - FEE_PCT / 100))
// Address shape per coin, so a payout can't go to an address of another chain.
const ADDR = [
  [/^BTC/, /^(bc1[a-z0-9]{25,62}|[13][a-km-zA-HJ-NP-Z1-9]{25,34})$/], [/^LTC/, /^(ltc1[a-z0-9]{25,62}|[LM3][a-km-zA-HJ-NP-Z1-9]{26,33})$/],
  [/^(ETH|USDT \(ERC20\)|USDC)/, /^0x[a-fA-F0-9]{40}$/], [/^(USDT \(TRC20\)|TRON|TRX)/, /^T[1-9A-HJ-NP-Za-km-z]{33}$/],
  [/^DOGE/, /^[DA9][1-9A-HJ-NP-Za-km-z]{25,34}$/], [/^BCH/, /^((bitcoincash:)?[qp][a-z0-9]{41}|[13][a-km-zA-HJ-NP-Z1-9]{25,34})$/],
]
const addrOk = (coin, a) => { const rule = ADDR.find(([c]) => c.test(coin)); return rule ? rule[1].test(a) : /^[A-Za-z0-9:._-]{20,120}$/.test(a) }
const oid = (id) => { try { return new ObjectId(String(id)) } catch { return null } }

function createCashouts({ db, h, adminRequire, coins = [], notifyAdmin, log = console.log }) {
  const col = db.collection('webCashouts'), walletOf = db.collection('walletOf'), w = walletOps(db)
  // One open request per account at a time (stops two tabs setting aside the same earnings twice).
  col.createIndex({ chatId: 1 }, { unique: true, partialFilterExpression: { status: 'pending' }, name: 'one_pending_cashout' }).catch(() => {})
  const coinList = () => (Array.isArray(coins) ? coins : []).map(String)

  async function summary(chatId) {
    const id = String(chatId)
    const [earnedAgg] = await db.collection('webDeposits').aggregate([{ $match: { chatId: id, molliePaid: true, $or: [{ kind: 'ivrpay' }, { kind: 'giftcard', giftStatus: 'credited' }] } }, { $group: { _id: null, usd: { $sum: '$amountUsd' } } }]).toArray()
    const used = await col.aggregate([{ $match: { chatId: id, status: { $in: ['pending', 'paid'] } } }, { $group: { _id: '$status', usd: { $sum: '$amountUsd' } } }]).toArray()
    const by = Object.fromEntries(used.map(u => [u._id, u.usd]))
    const earned = round2(earnedAgg?.usd || 0), paid = round2(by.paid || 0), pending = round2(by.pending || 0)
    const balance = await w.balance(id)
    const available = Math.max(0, round2(Math.min(earned - paid - pending, balance)))
    return { earned, paid, pending, balance: round2(balance), available, minUsd: MIN_USD, feePct: FEE_PCT, coins: coinList() }
  }
  const pub = (c) => ({ id: String(c._id), amountUsd: c.amountUsd, feeUsd: c.feeUsd, netUsd: c.netUsd, coin: c.coin, address: c.address, status: c.status, createdAt: c.createdAt, decidedAt: c.decidedAt || null, reference: c.status === 'paid' ? c.reference || null : null, note: c.status === 'rejected' ? c.userNote || null : null })

  async function release(c) {
    await walletOf.updateOne({ _id: c.chatId }, { $inc: { usdOut: -c.amountUsd, usdCashoutHold: -c.amountUsd } })
  }
  const tell = (chatId, text) => require('./notify').push(String(chatId), text, null, { kind: 'payment' }).catch(() => {})

  function routes(router) {
    router.get('/cashouts', h(async (req, res) => {
      const items = await col.find({ chatId: String(req.webChatId) }).sort({ createdAt: -1 }).limit(50).toArray()
      res.json({ ...(await summary(req.webChatId)), items: items.map(pub) })
    }))
    router.post('/cashouts', h(async (req, res) => {
      const chatId = String(req.webChatId), b = req.body || {}
      const amountUsd = round2(Number(b.amountUsd))
      const coin = String(b.coin || ''), address = String(b.address || '').trim()
      const bad = (m) => res.status(400).json({ error: 'cashout', message: m })
      if (!coinList().includes(coin)) return bad('Pick one of the listed coins.')
      if (!addrOk(coin, address)) return bad(`That is not a ${coin} address. Copy your ${coin} receiving address again from your crypto wallet.`)
      if (!(amountUsd >= MIN_USD)) return bad(`The minimum cash-out is $${MIN_USD}.`)
      const s = await summary(chatId)
      if (amountUsd > s.available) return bad(`You can cash out up to $${s.available.toFixed(2)} right now (keypad payment and gift card credit still in your wallet).`)
      const set = await walletOf.updateOne({ _id: chatId, $expr: { $gte: [{ $subtract: [{ $ifNull: ['$usdIn', 0] }, { $ifNull: ['$usdOut', 0] }] }, amountUsd] } }, { $inc: { usdOut: amountUsd, usdCashoutHold: amountUsd } })
      if (set.modifiedCount !== 1) return bad('Your wallet no longer has that much. Try a smaller amount.')
      const doc = { chatId, amountUsd, feePct: FEE_PCT, feeUsd: round2(amountUsd - net(amountUsd)), netUsd: net(amountUsd), coin, address, status: 'pending', createdAt: new Date() }
      try { doc._id = (await col.insertOne(doc)).insertedId } catch (e) {
        await walletOf.updateOne({ _id: chatId }, { $inc: { usdOut: -amountUsd, usdCashoutHold: -amountUsd } })
        return res.status(409).json({ error: 'cashout_open', message: 'You already have a cash-out waiting. Wait for it or cancel it first.' })
      }
      log(`[Cashout] ${chatId} asked for $${amountUsd} in ${coin}`)
      notifyAdmin?.(`💸 <b>Cash-out request</b>\n👤 Web account ${chatId}\n💵 $${amountUsd.toFixed(2)} (pays ${doc.netUsd.toFixed(2)} after ${FEE_PCT}% fee)\n🪙 ${coin}\n📬 <code>${address}</code>\nComplete it in the admin dashboard → Cash-outs.`)
      res.json({ ...(await summary(chatId)), item: pub(doc) })
    }))
    router.post('/cashouts/:id/cancel', h(async (req, res) => {
      const c = await col.findOneAndUpdate({ _id: oid(req.params.id), chatId: String(req.webChatId), status: 'pending' }, { $set: { status: 'cancelled', decidedAt: new Date() } }, { returnDocument: 'before' })
      const doc = c?.value !== undefined ? c.value : c
      if (!doc) return res.status(404).json({ error: 'not_found', message: 'This cash-out was already handled.' })
      await release(doc)
      res.json(await summary(req.webChatId))
    }))
  }

  function adminRoutes(router) {
    const log1 = (req, action, target, reason, details) => db.collection('adminAudit').insertOne({ at: new Date(), admin: req.admin.email, ip: req.admin.ip, action, target: String(target || ''), reason: reason || null, details: details || null }).catch(() => {})
    router.get('/admin/cashouts', adminRequire, h(async (req, res) => {
      const status = ['pending', 'paid', 'rejected', 'cancelled'].includes(req.query.status) ? req.query.status : 'pending'
      const items = await col.find({ status }).sort({ createdAt: status === 'pending' ? 1 : -1 }).limit(200).toArray()
      const accts = await db.collection('webAccounts').find({ _id: { $in: items.map(i => Number(i.chatId)) } }, { projection: { email: 1, name: 1 } }).toArray()
      const who = Object.fromEntries(accts.map(a => [String(a._id), a]))
      const counts = Object.fromEntries((await col.aggregate([{ $group: { _id: '$status', n: { $sum: 1 } } }]).toArray()).map(x => [x._id, x.n]))
      res.json({ status, counts, items: items.map(c => ({ ...pub(c), chatId: c.chatId, email: who[c.chatId]?.email || null, name: who[c.chatId]?.name || null, decidedBy: c.decidedBy || null, adminReason: c.adminReason || null, reference: c.reference || null })) })
    }))
    router.post('/admin/cashouts/:id/accept', adminRequire, h(async (req, res) => {
      const reference = String(req.body?.reference || '').trim().slice(0, 200), reason = String(req.body?.reason || '').trim().slice(0, 300)
      if (reference.length < 6) return res.status(400).json({ error: 'reference', message: 'Paste the transaction hash / reference of the payment you sent.' })
      const r = await col.findOneAndUpdate({ _id: oid(req.params.id), status: 'pending' }, { $set: { status: 'paid', reference, adminReason: reason || null, decidedBy: req.admin.email, decidedAt: new Date() } }, { returnDocument: 'after' })
      const c = r?.value !== undefined ? r.value : r
      if (!c) return res.status(409).json({ error: 'handled', message: 'This cash-out was already handled.' })
      // The amount was set aside at request time; Accept turns it into the final debit (once, guarded by the status flip).
      await walletOf.updateOne({ _id: c.chatId }, { $inc: { usdCashoutHold: -c.amountUsd } })
      await logTransaction(db, { chatId: c.chatId, type: 'cashout', amount: c.amountUsd, currency: 'USD', status: 'completed', metadata: { coin: c.coin, address: c.address, netUsd: c.netUsd, feeUsd: c.feeUsd, reference, cashoutId: String(c._id), via: 'web' } }).catch(() => {})
      log1(req, 'cashout_accept', c.chatId, reason || 'paid', { id: String(c._id), amountUsd: c.amountUsd, coin: c.coin, reference })
      tell(c.chatId, `💸 Your cash-out was sent: $${c.netUsd.toFixed(2)} in ${c.coin} to ${c.address.slice(0, 6)}…${c.address.slice(-4)}. Reference: ${reference}. $${c.amountUsd.toFixed(2)} was taken from your wallet (${c.feePct}% fee included).`)
      res.json({ ok: true, item: pub(c) })
    }))
    router.post('/admin/cashouts/:id/reject', adminRequire, h(async (req, res) => {
      const reason = String(req.body?.reason || '').trim().slice(0, 300)
      if (reason.length < 3) return res.status(400).json({ error: 'reason', message: 'Say why (the user sees this).' })
      const r = await col.findOneAndUpdate({ _id: oid(req.params.id), status: 'pending' }, { $set: { status: 'rejected', userNote: reason, adminReason: reason, decidedBy: req.admin.email, decidedAt: new Date() } }, { returnDocument: 'after' })
      const c = r?.value !== undefined ? r.value : r
      if (!c) return res.status(409).json({ error: 'handled', message: 'This cash-out was already handled.' })
      await release(c)
      log1(req, 'cashout_reject', c.chatId, reason, { id: String(c._id), amountUsd: c.amountUsd })
      tell(c.chatId, `Your cash-out of $${c.amountUsd.toFixed(2)} was not approved: ${reason}. The amount is back in your wallet.`)
      res.json({ ok: true, item: pub(c) })
    }))
  }
  return { routes, adminRoutes, summary }
}

module.exports = { createCashouts, MIN_USD, FEE_PCT }
