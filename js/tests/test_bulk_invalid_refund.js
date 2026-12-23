// Refund rule for invalid numbers: paid validation → the customer's bad numbers (landline/VoIP/non-existent) are refunded;
// no paid validation → invalid numbers are never sent but are NOT refunded (the customer keeps their cost), while our own
// failures (service down, expired, opt-out) are still refunded. Run: cd /app/js && node tests/test_bulk_invalid_refund.js
process.env.BULK_ESIM_WORKER = 'false'
require('dotenv').config({ path: require('path').join(__dirname, '../../backend/.env') })
const { MongoClient } = require('mongodb')
const B = require('../bulk-esim/core')
let pass = 0, fail = 0
const ok = (c, m, x = '') => { c ? pass++ : fail++; console.log(`${c ? '✅' : '❌'} ${m}${c ? '' : ` — ${x}`}`) }
;(async () => {
  const cli = await MongoClient.connect(process.env.MONGO_URL), db = cli.db('test_bse_invalid_refund'); await db.dropDatabase()
  const alerts = []
  await B.init({ db, log: () => {}, notifyAdmin: (x) => alerts.push(String(x)) })
  const C = (n) => db.collection(n)
  const refundNotes = () => C('bsNotify').find({ key: 'n_refund_unsent' }).toArray()
  const mk = async (sfx, { valFee = 0, validatedAt = null } = {}) => {
    const cpId = `cp_${sfx}`, bkId = `bk_${sfx}`, cid = `Nomadly:${sfx}`
    await C('bsCampaigns').insertOne({ _id: cpId, cid, name: `C-${sfx}`, status: 'running', bookingId: bkId, content: ['hi {1}'], volume: 10, parts: 10, valFee, validatedAt, startedAt: new Date() })
    await C('bsBookings').insertOne({ _id: bkId, cid, campaignId: cpId, paymentStatus: 'paid', price: 1.0, volume: 10, unitPrice: 0.1, replyFee: 0, refundedUnsent: null })
    return { cpId, bkId, cid }
  }
  const msg = (cpId, cid, i, status, extra = {}) => ({ _id: `m_${cpId}_${i}`, cid, campaignId: cpId, to: `+1212555${String(1000 + i)}`, direction: 'out', status, test: false, segments: 1, createdAt: new Date(), ...extra })
  try {
    // --- No paid validation: 2 invalid-number failures (HTTP 400) + 1 service failure + 1 expired + 6 sent ---
    const A = await mk('noval')
    const rows = []
    for (let i = 0; i < 6; i++) rows.push(msg(A.cpId, A.cid, i, 'sent'))
    rows.push(msg(A.cpId, A.cid, 6, 'failed', { failureStatus: 400, failureKind: 'permanent', failureReason: 'invalid recipient' }))
    rows.push(msg(A.cpId, A.cid, 7, 'failed', { failureStatus: 400, failureKind: 'permanent', failureReason: 'not a valid number' }))
    rows.push(msg(A.cpId, A.cid, 8, 'failed', { failureStatus: 503, failureKind: 'temporary', failureReason: 'service_unavailable' }))
    rows.push(msg(A.cpId, A.cid, 9, 'expired', { failureReason: 'too_late' }))
    await C('bsMessages').insertMany(rows)
    alerts.length = 0; await C('bsNotify').deleteMany({})
    const amt = await B.refundUnsent(await C('bsCampaigns').findOne({ _id: A.cpId }))
    const bk = await C('bsBookings').findOne({ _id: A.bkId })
    ok(bk.refundedParts === 2, 'no paid validation: only the 2 OUR-side failures (service + expired) are refunded', `parts=${bk.refundedParts}`)
    ok(Math.abs(amt - 0.2) < 1e-9, 'refund amount covers only the refundable parts', String(amt))
    ok(bk.badNumbersNotRefunded === 2, 'the 2 invalid-number failures are recorded as not refunded', String(bk.badNumbersNotRefunded))
    ok(alerts.some(a => /2 text\(s\) failed on invalid numbers .*NOT refunded \(no paid validation\)/.test(a)), 'admin told invalid numbers were not refunded', alerts.join(' | '))
    ok((await refundNotes()).every(n => n.args[1] === 2), 'customer refund note matches the reduced parts')

    // --- Paid validation (valFee charged): the same invalid-number failures ARE refunded ---
    const Bc = await mk('paid', { valFee: 3.5, validatedAt: new Date() })
    const r2 = []
    for (let i = 0; i < 6; i++) r2.push(msg(Bc.cpId, Bc.cid, i, 'sent'))
    r2.push(msg(Bc.cpId, Bc.cid, 6, 'failed', { failureStatus: 400, failureReason: 'invalid recipient' }))
    r2.push(msg(Bc.cpId, Bc.cid, 7, 'failed', { failureStatus: 400, failureReason: 'invalid recipient' }))
    r2.push(msg(Bc.cpId, Bc.cid, 8, 'failed', { failureStatus: 503, failureReason: 'service_unavailable' }))
    await C('bsMessages').insertMany(r2)
    alerts.length = 0
    await B.refundUnsent(await C('bsCampaigns').findOne({ _id: Bc.cpId }))
    const bk2 = await C('bsBookings').findOne({ _id: Bc.bkId })
    ok(bk2.refundedParts === 3, 'paid validation: all 3 failures (incl. invalid numbers) are refunded', `parts=${bk2.refundedParts}`)
    ok(!bk2.badNumbersNotRefunded, 'nothing withheld when validation was paid for')
    ok(!alerts.some(a => /NOT refunded/.test(a)), 'no "not refunded" note for a paid-validation campaign')

    // --- No paid validation, only our-side failures: full refund, no withholding note ---
    const Cc = await mk('clean')
    await C('bsMessages').insertMany([msg(Cc.cpId, Cc.cid, 0, 'sent'), msg(Cc.cpId, Cc.cid, 1, 'failed', { failureStatus: 503, failureReason: 'service_unavailable' })])
    alerts.length = 0
    await B.refundUnsent(await C('bsCampaigns').findOne({ _id: Cc.cpId }))
    const bk3 = await C('bsBookings').findOne({ _id: Cc.bkId })
    ok(bk3.refundedParts === 1 && !bk3.badNumbersNotRefunded && !alerts.some(a => /NOT refunded/.test(a)), 'our-side failure is refunded with no invalid-number note', JSON.stringify({ p: bk3.refundedParts, b: bk3.badNumbersNotRefunded }))
  } catch (e) { fail++; console.log('❌ crashed', e) } finally {
    await db.dropDatabase(); await cli.close()
    console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0)
  }
})().catch(e => { console.error(e); process.exit(1) })
