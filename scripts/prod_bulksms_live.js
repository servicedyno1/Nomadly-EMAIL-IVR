// read-only: ongoing BulkSMS campaign progress, pace, lines, live Spenza balance vs remaining cost. ENVF + release dir.
const fs = require('fs'), path = require('path')
for (const l of fs.readFileSync(process.env.ENVF, 'utf8').split('\n')) { const m = l.match(/^([A-Z0-9_]+)=(.*)$/); if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '') }
const { MongoClient } = require('mongodb')
;(async () => {
  const cl = await MongoClient.connect(process.env.BULK_ESIM_MONGO_URL || process.env.MONGO_URL), db = cl.db(process.env.BULK_ESIM_DB || process.env.DB_NAME), C = (n) => db.collection(n)
  console.log('NOW', new Date().toISOString())
  console.log('BOOKINGS open', JSON.stringify(await C('bsBookings').find({ status: { $nin: ['completed', 'cancelled', 'failed', 'expired', 'refunded'] } }).project({ status: 1, startAt: 1, volume: 1, campaignId: 1, cid: 1 }).toArray()))
  const cps = await C('bsCampaigns').find({ $or: [{ status: { $in: ['scheduled', 'running'] } }, { completedAt: { $gte: new Date(Date.now() - 6 * 3600e3) } }] }).toArray()
  for (const cp of cps) {
    const g = await C('bsMessages').aggregate([{ $match: { campaignId: cp._id } }, { $group: { _id: '$status', n: { $sum: 1 } } }]).toArray()
    const sub = await C('bsMessages').find({ campaignId: cp._id, submittedAt: { $ne: null } }).project({ submittedAt: 1, esimId: 1 }).toArray()
    const t = sub.map(x => +new Date(x.submittedAt)).sort(), pm = {}, pl = {}, plm = {}
    for (const x of sub) { const k = new Date(x.submittedAt).toISOString().slice(0, 16); pm[k] = (pm[k] || 0) + 1; pl[x.esimId] = (pl[x.esimId] || 0) + 1; const lk = x.esimId + k; plm[lk] = (plm[lk] || 0) + 1 }
    const last5 = sub.filter(x => +new Date(x.submittedAt) > Date.now() - 5 * 60e3).length
    console.log('CAMPAIGN', cp._id, cp.status, cp.cid, 'started', cp.startedAt, 'completed', cp.completedAt || '-', '| msgs', JSON.stringify(g))
    console.log('  pace: peak/min account', Math.max(0, ...Object.values(pm)), '| peak/min per line', Math.max(0, ...Object.values(plm)), '| last 5 min', last5, '| span min', t.length ? Math.round((t.at(-1) - t[0]) / 6e4) : 0, '| by line', JSON.stringify(pl))
    const errs = await C('bsMessages').aggregate([{ $match: { campaignId: cp._id, status: { $in: ['failed', 'undelivered'] } } }, { $group: { _id: { $ifNull: ['$error.kind', '$error'] }, n: { $sum: 1 } } }]).toArray()
    if (errs.length) console.log('  errors', JSON.stringify(errs).slice(0, 400))
  }
  const st = await C('bsConfig').findOne({ _id: 'state' }); console.log('STATE reasons', JSON.stringify(st?.reasons), 'cached credit', st?.credit, 'forecast', JSON.stringify(st?.forecast || {}).slice(0, 400))
  console.log('LOCK', JSON.stringify(await C('bsLocks').findOne({ _id: 'worker' })))
  const queued = await C('bsMessages').countDocuments({ status: { $in: ['queued', 'processing'] }, direction: 'out' })
  try { const P = require(path.join(process.cwd(), 'js/bulk-esim/provider-spenza.js')); for (const a of P.accounts()) { const bal = await P.credit(a.id); console.log('LIVE CREDIT', a.id, JSON.stringify(bal), '| texts still to send', queued, '→ cost ~$' + (queued * 0.01).toFixed(2)) } } catch (e) { console.log('LIVE CREDIT ERR', e.message) }
  await cl.close()
})().catch(e => { console.error('ERR', e.message); process.exit(1) })
