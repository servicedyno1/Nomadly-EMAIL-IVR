// read-only: every unfinished BulkSMS booking with its campaign + message status breakdown. ENVF + release dir.
const fs = require('fs')
for (const l of fs.readFileSync(process.env.ENVF, 'utf8').split('\n')) { const m = l.match(/^([A-Z0-9_]+)=(.*)$/); if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '') }
const { MongoClient } = require('mongodb')
;(async () => {
  const cl = await MongoClient.connect(process.env.BULK_ESIM_MONGO_URL || process.env.MONGO_URL), db = cl.db(process.env.BULK_ESIM_DB || process.env.DB_NAME), C = (n) => db.collection(n)
  const st = await C('bsBookings').aggregate([{ $group: { _id: '$status', n: { $sum: 1 } } }]).toArray(); console.log('ALL STATUSES', JSON.stringify(st))
  const bk = await C('bsBookings').find({ status: { $nin: ['completed', 'cancelled', 'failed', 'expired', 'refunded', 'draft'] } }).sort({ startAt: 1 }).toArray()
  for (const b of bk) {
    const cp = b.campaignId ? await C('bsCampaigns').findOne({ _id: b.campaignId }, { projection: { status: 1, stats: 1, startedAt: 1, scheduledAt: 1 } }) : null
    const ms = b.campaignId ? await C('bsMessages').aggregate([{ $match: { campaignId: b.campaignId, test: { $ne: true } } }, { $group: { _id: '$status', n: { $sum: 1 }, last: { $max: '$processingAt' } } }]).toArray() : []
    const ageH = b.startAt ? Math.round((Date.now() - new Date(b.startAt)) / 36e5) : null
    console.log('BOOKING', b._id, b.status, 'pay', b.paymentStatus, 'start', b.startAt, `(${ageH}h ago)`, 'vol', b.volume, 'price', b.price, 'cid', b.cid, '| CAMP', cp?._id, cp?.status, JSON.stringify(cp?.stats || {}), '| MSGS', JSON.stringify(ms))
  }
  await cl.close()
})().catch(e => { console.error('ERR', e.message); process.exit(1) })
