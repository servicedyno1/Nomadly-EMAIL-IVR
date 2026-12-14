// one-off cleanup (explicit admin action): retire stuck ESIM-0372, clear stale pausedAt, prune old alert-only log. ENVF + release dir.
const fs = require('fs')
for (const l of fs.readFileSync(process.env.ENVF, 'utf8').split('\n')) { const m = l.match(/^([A-Z0-9_]+)=(.*)$/); if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '') }
const { MongoClient } = require('mongodb')
;(async () => {
  const cl = await MongoClient.connect(process.env.BULK_ESIM_MONGO_URL || process.env.MONGO_URL), db = cl.db(process.env.BULK_ESIM_DB || process.env.DB_NAME), C = (n) => db.collection(n)
  // 1) ESIM-0372: plan never attached (SUBSCRIPTION_NOT_FOUND x many). Retire so the order sweep rebuys for Smadav.
  const e = await C('bsEsims').findOne({ _id: 'ESIM-0372' })
  if (e && !['failed', 'replaced', 'retired', 'released', 'cancelled'].includes(e.status)) {
    await C('bsEsims').updateOne({ _id: 'ESIM-0372' }, { $set: { status: 'failed', note: 'provider never attached a working plan (SUBSCRIPTION_NOT_FOUND) — retired by admin cleanup', updatedAt: new Date() }, $push: { history: { status: 'failed', at: new Date(), by: 'admin-cleanup' } } })
    console.log('ESIM-0372 -> failed (was', e.status + ')')
  } else console.log('ESIM-0372', e ? 'already ' + e.status : 'not found')
  // 2) stale pausedAt while not paused
  const st = await C('bsConfig').findOne({ _id: 'state' })
  if (st && st.pausedAt && (!st.reasons || !st.reasons.length)) { await C('bsConfig').updateOne({ _id: 'state' }, { $unset: { pausedAt: 1 } }); console.log('cleared stale pausedAt', st.pausedAt) } else console.log('pausedAt ok', st?.pausedAt, 'reasons', st?.reasons)
  // 3) prune alert-only log older than 14 days (never needs a decision; held items kept)
  const r = await C('bsHeld').deleteMany({ status: 'alerted', createdAt: { $lt: new Date(Date.now() - 14 * 864e5) } })
  console.log('pruned old alert-only records', r.deletedCount, '| held remaining', await C('bsHeld').countDocuments({ status: 'held' }))
  // Smadav booking status
  const b = await C('bsBookings').findOne({ _id: 'bk_be53fc0e7f52' }, { projection: { status: 1, orderSims: 1 } })
  const have = await C('bsEsims').countDocuments({ orderBooking: 'bk_be53fc0e7f52', status: { $nin: ['replaced', 'failed', 'expired', 'retired', 'released', 'suspended', 'resting'] } })
  console.log('SMADAV', JSON.stringify(b), 'live lines now', have)
  await cl.close()
})().catch(e => { console.error('ERR', e.message); process.exit(1) })
