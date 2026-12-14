// read-only: failed Spenza line orders + bookings waiting on lines + live credit. ENVF + release dir.
const fs = require('fs'), path = require('path')
for (const l of fs.readFileSync(process.env.ENVF, 'utf8').split('\n')) { const m = l.match(/^([A-Z0-9_]+)=(.*)$/); if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '') }
const { MongoClient } = require('mongodb')
;(async () => {
  const cl = await MongoClient.connect(process.env.BULK_ESIM_MONGO_URL || process.env.MONGO_URL), db = cl.db(process.env.BULK_ESIM_DB || process.env.DB_NAME), C = (n) => db.collection(n)
  console.log('NOW', new Date().toISOString())
  const es = await C('bsEsims').find({ createdAt: { $gte: new Date(Date.now() - 6 * 3600e3) } }).sort({ createdAt: 1 }).toArray()
  for (const e of es) console.log('ESIM', e._id, e.role, e.status, 'created', e.createdAt?.toISOString?.(), 'order', e.orderId || e.providerOrderId, 'booking', e.bookingId || e.orderFor || '', '| err', JSON.stringify(e.error || e.lastError || e.failReason || e.providerStatus || '').slice(0, 300), '| keys', Object.keys(e).join(','))
  const bk = await C('bsBookings').find({ status: { $nin: ['completed', 'cancelled', 'failed', 'expired', 'refunded'] } }).sort({ startAt: 1 }).toArray()
  for (const b of bk) { const q = b.campaignId ? await C('bsMessages').aggregate([{ $match: { campaignId: b.campaignId } }, { $group: { _id: '$status', n: { $sum: 1 } } }]).toArray() : []; console.log('BOOKING', b._id, b.status, b.cid, 'start', b.startAt?.toISOString?.(), 'vol', b.volume, 'camp', b.campaignId, JSON.stringify(q), '| esims', JSON.stringify(b.esimIds || b.lines || b.esims || null), '| note', String(b.note || b.waitReason || '').slice(0, 160)) }
  const au = await C('bsAudit').find({ at: { $gte: new Date(Date.now() - 3 * 3600e3) } }).sort({ at: -1 }).limit(25).toArray()
  for (const a of au) console.log('AUDIT', a.at.toISOString(), a.action, JSON.stringify(a.detail || a.data || a.meta || {}).slice(0, 250))
  const st = await C('bsConfig').findOne({ _id: 'state' }); console.log('STATE', JSON.stringify(st?.reasons), JSON.stringify(st?.forecast || {}).slice(0, 300))
  try { const P = require(path.join(process.cwd(), 'js/bulk-esim/provider-spenza.js')); for (const a of P.accounts()) console.log('LIVE CREDIT', a.id, JSON.stringify(await P.credit(a.id))) } catch (e) { console.log('CREDIT ERR', e.message) }
  await cl.close()
})().catch(e => { console.error('ERR', e.message); process.exit(1) })
