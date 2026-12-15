'use strict'
// Per-order eSIMs: a paid order gets ceil(volume / textsPerSim) lines registered at Spenza to the customer's verified email.
// After the order its lines rest `restDays` (reply window); a rested line may serve another order only if it is still live,
// clean (failures/STOPs under limits), passes a fresh test text and has `reuseMinPlanDays` of paid plan left. Rested lines
// nobody takes are cancelled before their plan renews. Lines that fail mid-order are replaced for the same order.
function createOrders(h) {
  const { C, P, DAY, HOUR } = h
  // textsPerSim per eSIM, plus up to simOverflowPct extra so a small remainder rides on the same eSIMs (520 → 1, 800 → 2).
  const needOf = (b, c) => Math.max(1, Math.ceil((b.volume || 0) / Math.ceil(c.textsPerSim * (1 + c.simOverflowPct / 100))))
  const dueForLines = (b, c) => new Date(b.startAt).getTime() - Date.now() <= c.allocAheadHours * HOUR
  const isFunds = (r) => r.kind === 'credit' // only a real Spenza credit refusal waits for a top-up — never our internal forecast/ceiling math
  const LIVE = { $nin: [...h.GONE, 'suspended', 'resting'] }

  async function verifiedEmail(cid) {
    const cu = await C('bsCustomers').findOne({ _id: cid }, { projection: { email: 1, emailVerifiedAt: 1, firstName: 1, lastName: 1, username: 1 } })
    return cu?.email && cu.emailVerifiedAt ? cu : null
  }
  const setEmail = (cid, email) => C('bsCustomers').updateOne({ _id: cid }, { $set: { email: String(email).trim().toLowerCase(), emailVerifiedAt: new Date() } }, { upsert: true })

  const cleanRecord = (e, c) => {
    const lo = e.lastOrder || {}, total = (lo.sent || 0) + (lo.failed || 0)
    if (lo.flagged) return false
    if (total >= 20 && lo.failed / total * 100 > c.reuseMaxFailPct) return false
    return !(lo.sent && (lo.stops || 0) / lo.sent * 100 > c.reuseMaxStopPct)
  }
  // Plan end from Spenza (cached 6 h on the line).
  async function planEnd(e, force = false) {
    if (!force && e.planCheckedAt && Date.now() - new Date(e.planCheckedAt).getTime() < 6 * HOUR) return e.expirationDate ? new Date(e.expirationDate) : null
    const sub = await P.subscription(e.iccid, e.account).catch(() => null)
    const end = sub?.endDate && !isNaN(Date.parse(sub.endDate)) ? new Date(sub.endDate) : (e.expirationDate ? new Date(e.expirationDate) : null)
    await C('bsEsims').updateOne({ _id: e._id }, { $set: { planCheckedAt: new Date(), ...(end ? { expirationDate: end } : {}) } })
    return end
  }
  async function reusable(e, c) {
    if (!e.iccid || !e.msisdn || (e.restUntil && new Date(e.restUntil) > new Date()) || !cleanRecord(e, c)) return false
    const sim = await P.getSim(e.iccid, e.account).catch(() => null)
    if (!sim || String(sim.status || '').toUpperCase() !== 'ACTIVE') return false
    const sv = await P.serviceState(e.iccid, e.account).catch(() => null); if (sv && sv.sms === false) return false
    const end = await planEnd(e, true)
    return !!end && end.getTime() - Date.now() >= c.reuseMinPlanDays * DAY
  }

  // Gives the booking its lines: rested lines first, then new ones (Idempotency-Key per booking + sequence: retries never double-buy).
  async function allocate(b, c) {
    const cu = await verifiedEmail(b.cid); if (!cu) return { error: 'no verified email' }
    if (!(await h.lock('provision', 600000))) return { need: needOf(b, c), missing: needOf(b, c), error: 'busy' }
    try {
      const need = needOf(b, c), have = await C('bsEsims').countDocuments({ orderBooking: b._id, status: LIVE })
      const d = { orderCampaign: b.campaignId, orderBooking: b._id, orderEmail: cu.email, orderName: [cu.firstName, cu.lastName].filter(Boolean).join(' ') || cu.username || 'Customer' }
      let left = need - have, reused = 0, bought = 0, error = null
      // reuseResting off (default): every order gets fresh lines; rested lines are only kept for replies, then cancelled.
      for (const e of !c.reuseResting ? [] : await C('bsEsims').find({ status: 'resting', orderCampaign: null, role: { $in: ['service', null] } }).sort({ restUntil: 1 }).limit(50).toArray()) {
        if (left <= 0) break
        if (!(await reusable(e, c))) continue
        try { await P.assign(e.iccid, d.orderEmail, d.orderName, e.account) } catch (x) { h.log(`[BulkESIM] reuse ${e._id}: assign to new owner failed — ${x.message}`); continue }
        if (!(await C('bsEsims').updateOne({ _id: e._id, status: 'resting', orderCampaign: null }, { $set: { ...d, dedicatedAt: new Date(), restUntil: null }, $inc: { reuses: 1 } })).modifiedCount) continue
        await C('bsTests').updateMany({ esimId: e._id, kind: 'pre_use' }, { $set: { kind: 'pre_use_prev' } }) // a fresh test text before it sends
        await h.setEsim(e._id, 'testing', { note: `reused for ${b._id}` }); reused++; left--
      }
      // Resting lines that come back before this order's send start: wait for them instead of buying new $10 lines.
      let waiting = 0
      if (c.reuseResting && left > 0 && b.startAt) {
        const returning = await C('bsEsims').find({
          status: 'resting', orderCampaign: null, role: { $in: ['service', null] },
          restUntil: { $ne: null, $lte: new Date(b.startAt) },
          iccid: { $ne: null }, msisdn: { $ne: null }
        }).limit(left + 20).toArray()
        const willReturn = returning.filter(e => cleanRecord(e, c)).length
        if (willReturn > 0) {
          waiting = Math.min(left, willReturn)
          left -= waiting
          h.alert(`⏳ Order ${b._id}: ${waiting} resting line(s) come back before the send starts (${new Date(b.startAt).toISOString().slice(0, 16)} UTC) — waiting for them instead of buying new ones.`)
        }
      }
      let funds = false
      while (left > 0) {
        if (bought) await new Promise(r => setTimeout(r, process.env.WEB_CLOUDIVR_DRY_RUN === 'true' ? 0 : 8000)) // see BUY_GAP_MS
        const seq = await C('bsEsims').countDocuments({ orderBooking: b._id })
        const paid = await C('bsEsims').countDocuments({ orderBooking: b._id, iccid: { $ne: null } }) // lines Spenza really delivered (failed transactions are not billed)
        if (paid >= need + c.orderRebuyMax) { error = `replacement limit reached: ${paid} eSIMs already bought for an order that needs ${need}`; break } // lines keep dying → stop paying for more
        const r = await h.provisionOne(`order ${b._id}`, 'system', 'service', null, { dedicate: d, key: `${b._id}-n${seq + 1}` })
        if (!r.ok) { error = r.error || 'purchase failed'; funds = isFunds(r); break }
        bought++; left--
      }
      if (reused || bought || waiting) h.audit('order_lines', { bookingId: b._id, need, reused, bought, waiting, missing: left })
      await outcome(b, c, { need, missing: left, funds, error })
      return { need, reused, bought, waiting, missing: left, error, funds }
    } finally { await h.unlock('provision') }
  }

  // Order finished or cancelled: its lines rest (replies still reach the customer), with the record that decides reuse.
  async function rest(campaignId, c) {
    for (const e of await C('bsEsims').find({ orderCampaign: campaignId }).toArray()) {
      const [sent, failed] = await Promise.all([
        C('bsMessages').countDocuments({ esimId: e._id, campaignId, status: { $in: ['sent', 'delivered'] } }),
        C('bsMessages').countDocuments({ esimId: e._id, campaignId, status: 'failed' }),
      ])
      const stops = e.msisdn ? await C('bsSuppression').countDocuments({ line: e.msisdn, campaignId }).catch(() => 0) : 0
      const flagged = !['ok', 'unknown', null, undefined].includes(e.health) && /suspend|restrict|spam|flag/i.test(String(e.health))
      const set = { orderCampaign: null, prevCampaign: campaignId, lastOrder: { campaignId, sent, failed, stops, flagged, at: new Date() }, restUntil: new Date(Date.now() + c.restDays * DAY) }
      if ([...h.GONE, 'suspended'].includes(e.status)) await C('bsEsims').updateOne({ _id: e._id }, { $set: set })
      else await h.setEsim(e._id, 'resting', set)
    }
  }

  // Tracks why an order is short of lines: Spenza balance (waits for the top-up, told once) or a real error (stops after allocMaxFails).
  async function outcome(b, c, { need, missing, funds, error }) {
    const cur = await C('bsBookings').findOne({ _id: b._id }, { projection: { waitingFunds: 1, allocFails: 1 } }) || {}
    if (!missing) {
      if (cur.waitingFunds) { await C('bsBookings').updateOne({ _id: b._id }, { $unset: { waitingFunds: 1 } }); h.alert(`✅ Order ${b._id}: Spenza topped up — all ${need} eSIM(s) bought, sending starts after their test text.`) }
      if (cur.allocFails) await C('bsBookings').updateOne({ _id: b._id }, { $unset: { allocFails: 1 } })
      return
    }
    if (funds) {
      if (cur.waitingFunds) return
      await C('bsBookings').updateOne({ _id: b._id }, { $set: { waitingFunds: { since: new Date(), missing } } })
      const cost = await h.planCost().catch(() => null)
      h.alert(`💳 <b>Order waiting for a Spenza top-up</b>\n🆔 ${b._id} · ${b.volume} SMS · ${await h.userTag(b.cid)}\nNeeds ${missing} more eSIM(s)${cost ? ` (≈ $${Math.round(missing * cost * 100) / 100})` : ''} on the main Spenza account. Top up at web.spenza.com — the eSIMs are bought and the order starts automatically. Unsent texts are refunded if it can't start within 48 h.`)
      await h.notify(b.cid, 'campaign', 'n_order_wait', [b.volume], { bookingId: b._id })
      return
    }
    const n = (cur.allocFails || 0) + 1
    await C('bsBookings').updateOne({ _id: b._id }, { $set: { allocFails: n, allocError: error } })
    if (n === c.allocMaxFails) h.alert(`⚠️ Order ${b._id}: could not buy its eSIM(s) ${n} times (${h.esc(error || 'unknown error')}). Retries stop; unsent texts are refunded at the 48 h deadline. Fix the cause, then /bulkset or re-run the sweep.`)
  }

  async function cancelLine(e, why) {
    try { if (e.iccid) await P.cancelSubscription(e.iccid, e.account) } catch (x) { h.log(`[BulkESIM] cancel ${e._id}: ${x.message}`); return false }
    await h.setEsim(e._id, 'released', { cancelledAt: new Date(), releaseReason: why })
    h.audit('order_line_released', { esimId: e._id, why }); return true
  }

  async function sweep(c) {
    if (!c.perOrderSims) return
    // Email not confirmed: nudge the customer until verified; refund to wallet at emailRefundHours. Reminders get more frequent, and an
    // urgent one fires when the start is close (lines are bought allocAheadHours before start, so a late email would delay sending).
    for (const b of await C('bsBookings').find({ status: 'awaiting_email' }).toArray()) {
      const now = Date.now(), age = now - new Date(b.awaitingEmailAt || b.updatedAt).getTime(), leftH = Math.max(1, Math.ceil((c.emailRefundHours * HOUR - age) / HOUR))
      if (age >= c.emailRefundHours * HOUR) {
        const r = await h.cancelBooking(b._id, { by: 'system' }).catch((x) => ({ error: x.message }))
        if (!r?.error) { await h.notify(b.cid, 'campaign', 'n_email_expired', [b.volume]); h.alert(`📧 Booking ${b._id}: email never confirmed — cancelled, $${b.price} back to wallet.`) }
        continue
      }
      const done = b.emailReminders || [], startIn = b.startAt ? new Date(b.startAt).getTime() - now : Infinity
      // Urgent: the campaign start is close (within 8 h) and we still have no email → tell the customer once, so sending isn't delayed.
      if (startIn > 0 && startIn <= 8 * HOUR && !done.includes('urgent')) {
        await C('bsBookings').updateOne({ _id: b._id }, { $addToSet: { emailReminders: 'urgent' } })
        await h.notify(b.cid, 'email_needed', 'n_email_urgent', [b.volume, Math.max(1, Math.ceil(startIn / HOUR))], { bookingId: b._id }); continue
      }
      for (const [hrs, flag] of [[1, 'r1'], [3, 'r3'], [6, 'r6'], [12, 'r12'], [18, 'r18']]) {
        if (age < hrs * HOUR || done.includes(flag)) continue
        await C('bsBookings').updateOne({ _id: b._id }, { $addToSet: { emailReminders: flag } })
        await h.notify(b.cid, 'email_needed', 'n_email_reminder', [b.volume, leftH], { bookingId: b._id }); break
      }
    }
    // Orders short of lines (bought late, failed or suspended mid-order) get replacements; a booking starts once a line is ready.
    for (const b of await C('bsBookings').find({ status: { $in: ['provisioning', 'scheduled', 'processing'] }, orderSims: { $gt: 0 } }).toArray()) {
      const open = await C('bsMessages').countDocuments({ bookingId: b._id, status: 'queued' }, { limit: 1 })
      const have = await C('bsEsims').countDocuments({ orderBooking: b._id, status: LIVE })
      if ((open || b.status === 'provisioning') && have < b.orderSims && dueForLines(b, c) && (b.allocFails || 0) < c.allocMaxFails) await allocate(b, c)
      if (b.status === 'provisioning' && await C('bsEsims').countDocuments({ orderBooking: b._id, status: { $in: h.USABLE } }, { limit: 1 })) await h.setBooking(b._id, 'scheduled')
    }
    // Idle rested lines: bad ones cancelled now, the rest before their plan renews.
    for (const e of await C('bsEsims').find({ status: 'resting', orderCampaign: null }).limit(100).toArray()) {
      if (!e.iccid) { await h.setEsim(e._id, 'released', { releaseReason: 'never arrived' }); continue }
      if (!cleanRecord(e, c)) { await cancelLine(e, 'record too poor to reuse'); continue }
      const end = await planEnd(e)
      if (end && end.getTime() - Date.now() < c.reuseMinPlanDays * DAY) await cancelLine(e, `no order before renewal ${end.toISOString().slice(0, 10)}`)
    }
  }

  return { needOf, dueForLines, verifiedEmail, setEmail, allocate, rest, sweep, reusable, cleanRecord }
}

module.exports = { createOrders }
