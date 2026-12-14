// read-only: per-campaign / per-line sends in the last N minutes + queue + open bookings. ENVF + release dir. MIN env (default 2).
const fs = require('fs')
for (const l of fs.readFileSync(process.env.ENVF, 'utf8').split('\n')) { const m = l.match(/^([A-Z0-9_]+)=(.*)$/); if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '') }
const { MongoClient } = require('mongodb')
;(async () => {
  const cl = await MongoClient.connect(process.env.BULK_ESIM_MONGO_URL || process.env.MONGO_URL), db = cl.db(process.env.BULK_ESIM_DB || process.env.DB_NAME), C = (n) => db.collection(n)
  const mins = Number(process.env.MIN || 2), since = new Date(Date.now() - mins * 60e3)
  console.log('NOW', new Date().toISOString(), `window ${mins} min`)
  const s = await C('bsMessages').aggregate([{ $match: { direction: 'out', submittedAt: { $gte: since } } }, { $group: { _id: { c: '$campaignId', e: '$esimId' }, n: { $sum: 1 } } }, { $sort: { '_id.c': 1 } }]).toArray()
  const tot = s.reduce((a, x) => a + x.n, 0); console.log('SENT', tot, `(${(tot / mins).toFixed(1)}/min)`, JSON.stringify(s.map(x => `${x._id.c || 'single'}@${x._id.e}:${x.n}`)))
  const ms = await C('bsMessages').find({ direction: 'out', submittedAt: { $gte: since } }).project({ submittedAt: 1, esimId: 1 }).toArray()
  const pm = {}; for (const m of ms) { const k = `${m.esimId}|${new Date(m.submittedAt).toISOString().slice(0, 16)}`; pm[k] = (pm[k] || 0) + 1 }
  console.log('PEAK per line per minute', Math.max(0, ...Object.values(pm)))
  const q = await C('bsMessages').aggregate([{ $match: { direction: 'out', status: { $in: ['queued', 'processing', 'submitted'] } } }, { $group: { _id: { c: '$campaignId', s: '$status' }, n: { $sum: 1 } } }]).toArray()
  console.log('QUEUE', JSON.stringify(q.map(x => `${x._id.c || 'single'}/${x._id.s}:${x.n}`)))
  for (const b of await C('bsBookings').find({ status: { $nin: ['completed', 'cancelled', 'failed', 'expired', 'refunded', 'awaiting_payment'] } }).toArray()) {
    const st = await C('bsMessages').aggregate([{ $match: { campaignId: b.campaignId } }, { $group: { _id: '$status', n: { $sum: 1 } } }]).toArray()
    const ln = await C('bsEsims').find({ orderBooking: b._id }).project({ status: 1, health: 1 }).toArray()
    console.log('BOOKING', b._id, b.status, b.cid, 'vol', b.volume, JSON.stringify(st), 'lines', JSON.stringify(ln.map(e => `${e._id}:${e.status}/${e.health}`)), 'allocFails', b.allocFails || 0)
  }
  await cl.close()
})().catch(e => { console.error('ERR', e.message); process.exit(1) })
