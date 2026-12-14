// read-only: per-collection activity in the last 48h across the main + bulkesim DBs. ENVF + release dir.
const fs = require('fs')
for (const l of fs.readFileSync(process.env.ENVF, 'utf8').split('\n')) { const m = l.match(/^([A-Z0-9_]+)=(.*)$/); if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '') }
const { MongoClient, ObjectId } = require('mongodb')
const since = new Date(Date.now() - 48 * 3600e3), oidSince = ObjectId.createFromTime(Math.floor(since / 1000))
const FIELDS = ['createdAt', 'created_at', 'at', 'timestamp', 'date', 'time', 'updatedAt', 'ts']
async function scan(db, label) {
  const out = []
  for (const { name } of await db.listCollections().toArray()) {
    const C = db.collection(name)
    const sample = await C.findOne({}, { sort: { _id: -1 } }).catch(() => null); if (!sample) continue
    const f = FIELDS.find(k => sample[k] instanceof Date || (typeof sample[k] === 'string' && /^\d{4}-\d\d-\d\dT/.test(sample[k])) || (typeof sample[k] === 'number' && sample[k] > 1.6e12))
    let n = 0
    if (f) { const v = sample[f]; const q = v instanceof Date ? since : typeof v === 'number' ? +since : since.toISOString(); n = await C.countDocuments({ [f]: { $gte: q } }).catch(() => 0) }
    else if (sample._id instanceof ObjectId) n = await C.countDocuments({ _id: { $gte: oidSince } }).catch(() => 0)
    if (n) out.push([name, n, f || '_id'])
  }
  out.sort((a, b) => b[1] - a[1]); console.log(`== ${label}`); for (const [n, c, f] of out) console.log(`  ${String(c).padStart(6)}  ${n}  (${f})`)
}
;(async () => {
  const cl = await MongoClient.connect(process.env.MONGO_URL); await scan(cl.db(process.env.DB_NAME), `main DB ${process.env.DB_NAME}`)
  const bu = process.env.BULK_ESIM_MONGO_URL ? await MongoClient.connect(process.env.BULK_ESIM_MONGO_URL) : cl; await scan(bu.db(process.env.BULK_ESIM_DB || 'bulkesim'), 'bulkesim DB')
  await cl.close(); if (bu !== cl) await bu.close()
})().catch(e => { console.error('ERR', e.message); process.exit(1) })
