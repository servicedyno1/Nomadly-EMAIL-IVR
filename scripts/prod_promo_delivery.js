// read-only: promo delivery failures, mutes, and what featured sends looked like
const { MongoClient } = require('mongodb')
;(async () => {
  const cl = await MongoClient.connect(process.env.MONGO_URL), db = cl.db(process.env.DB_NAME)
  const since = new Date(Date.now() - 30 * 864e5)
  const rows = await db.collection('promoStats').find({ sentAt: { $gte: since } }, { projection: { liftUserIds: 0 } }).toArray()
  let tried = 0, ok = 0, err = 0, cad = 0, cap = 0, wall = 0, elig = 0; const reasons = {}, perUser = {}, eb = {}
  for (const r of rows) {
    tried += r.total || 0; ok += r.success || 0; err += r.errors || 0; cad += r.cadenceSkipped || 0; elig += r.eligible || 0
    cap += r.diet?.cap || 0; wall += r.diet?.balanceWall || 0
    for (const [k, v] of Object.entries(r.reasons || {})) reasons[k] = (reasons[k] || 0) + v
    for (const [k, v] of Object.entries(r.themes || {})) perUser[k] = (perUser[k] || 0) + v
    for (const [k, v] of Object.entries(r.errorBreakdown || {})) eb[k] = (eb[k] || 0) + v
  }
  console.log('30d tried', tried, 'delivered', ok, 'errors', err, `(${(err / tried * 100).toFixed(1)}%)`, 'errorKinds', JSON.stringify(eb))
  console.log('why this ad was chosen', JSON.stringify(reasons))
  console.log('ads per user-theme', JSON.stringify(perUser))
  const byDay = {}
  for (const r of rows) { const d = new Date(r.sentAt).toISOString().slice(5, 10); const a = byDay[d] || (byDay[d] = { n: 0, bulk: 0, ret: 0 }); a.n += r.success || 0; a.ret += r.liftReturnedUsers || 0; a.bulk += r.reasons?.featured || 0 }
  console.log('by day (delivered / featured-bulksms tried / returned):\n' + Object.entries(byDay).sort().map(([d, a]) => `  ${d} ${a.n} / ${a.bulk} / ${a.ret}`).join('\n'))
  const oo = await db.collection('promoOptOut').aggregate([{ $group: { _id: { optedOut: '$optedOut', reason: '$reason' }, n: { $sum: 1 }, recent: { $sum: { $cond: [{ $gte: ['$updatedAt', since] }, 1, 0] } } } }, { $sort: { n: -1 } }]).toArray()
  console.log('promoOptOut (total / changed in 30d):\n' + oo.map(o => `  optedOut=${o._id.optedOut} reason=${o._id.reason} ${o.n} / ${o.recent}`).join('\n'))
  const pr = await db.collection('promoResponses').find({}).sort({ _id: -1 }).limit(1).toArray()
  console.log('promoResponses sample', JSON.stringify(pr[0] || {}).slice(0, 400))
  const prAgg = await db.collection('promoResponses').aggregate([{ $group: { _id: { k: '$kind', t: '$theme', a: '$action' }, n: { $sum: 1 } } }, { $sort: { n: -1 } }, { $limit: 15 }]).toArray()
  console.log(prAgg.map(o => `  ${JSON.stringify(o._id)} ${o.n}`).join('\n'))
  await cl.close()
})().catch(e => { console.error(e.message); process.exit(1) })
