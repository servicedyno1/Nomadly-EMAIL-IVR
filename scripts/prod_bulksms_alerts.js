// read-only: stored alert / pending state for BulkSMS (what admin screens and sweeps act on). ENVF + release dir.
const fs = require('fs')
for (const l of fs.readFileSync(process.env.ENVF, 'utf8').split('\n')) { const m = l.match(/^([A-Z0-9_]+)=(.*)$/); if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '') }
const { MongoClient } = require('mongodb')
;(async () => {
  const cl = await MongoClient.connect(process.env.BULK_ESIM_MONGO_URL || process.env.MONGO_URL), db = cl.db(process.env.BULK_ESIM_DB || process.env.DB_NAME), C = (n) => db.collection(n)
  console.log('NOW', new Date().toISOString())
  const cols = (await db.listCollections().toArray()).map(x => x.name).filter(n => n.startsWith('bs')).sort(); console.log('COLS', cols.join(','))
  const st = await C('bsConfig').findOne({ _id: 'state' }); console.log('STATE', JSON.stringify({ reasons: st?.reasons, pausedAt: st?.pausedAt, alerts: st?.alerts, low: st?.low, warn: st?.warn }).slice(0, 500))
  console.log('STATE keys', Object.keys(st || {}).join(','))
  console.log('LINEQUEUE', JSON.stringify(await C('bsLineQueue').find({ status: { $ne: 'done' } }).toArray()).slice(0, 800))
  console.log('HELD by status', JSON.stringify(await C('bsHeld').aggregate([{ $group: { _id: '$status', n: { $sum: 1 }, oldest: { $min: '$createdAt' } } }]).toArray()))
  console.log('INCIDENTS 48h', JSON.stringify(await C('bsIncidents').aggregate([{ $match: { at: { $gte: new Date(Date.now() - 48 * 3600e3) } } }, { $group: { _id: '$type', n: { $sum: 1 }, last: { $max: '$at' } } }]).toArray()))
  console.log('INCIDENT fields', JSON.stringify(await C('bsIncidents').findOne({}, { sort: { at: -1 } })).slice(0, 300))
  console.log('BOOKING flags', JSON.stringify(await C('bsBookings').find({ $or: [{ waitingFunds: { $exists: true } }, { allocFails: { $gt: 0 } }, { allocError: { $exists: true } }] }).project({ status: 1, waitingFunds: 1, allocFails: 1, allocError: 1 }).toArray()))
  console.log('ESIMS flagged', JSON.stringify(await C('bsEsims').find({ status: { $nin: ['released', 'retired', 'replaced', 'expired', 'cancelled'] }, $or: [{ health: { $nin: ['healthy', null] } }, { status: { $in: ['failed', 'suspended', 'testing', 'provisioning'] } }] }).project({ status: 1, health: 1, role: 1, orderBooking: 1, note: 1, replacedBy: 1, createdAt: 1 }).toArray()).slice(0, 2500))
  console.log('ALERT-ONCE keys', JSON.stringify(await C('bsOnce').find({ at: { $gte: new Date(Date.now() - 48 * 3600e3) } }).limit(30).toArray().catch(() => [])).slice(0, 600))
  await cl.close()
})().catch(e => { console.error('ERR', e.message); process.exit(1) })
