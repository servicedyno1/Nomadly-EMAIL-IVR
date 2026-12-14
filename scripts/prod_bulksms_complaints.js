// read-only: why customer BulkSMS orders didn't start — recent bookings (all statuses), payments, drafts, campaigns, support complaints. ENVF + release dir.
const fs = require('fs')
for (const l of fs.readFileSync(process.env.ENVF, 'utf8').split('\n')) { const m = l.match(/^([A-Z0-9_]+)=(.*)$/); if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '') }
const { MongoClient } = require('mongodb')
const J = (x, n = 400) => JSON.stringify(x).slice(0, n)
;(async () => {
  const bcl = await MongoClient.connect(process.env.BULK_ESIM_MONGO_URL || process.env.MONGO_URL), bdb = bcl.db(process.env.BULK_ESIM_DB || process.env.DB_NAME), C = (n) => bdb.collection(n)
  const since = new Date(Date.now() - 3 * 864e5)
  console.log('NOW', new Date().toISOString())
  for (const b of await C('bsBookings').find({ $or: [{ createdAt: { $gte: since } }, { startAt: { $gte: since } }, { updatedAt: { $gte: since } }] }).sort({ createdAt: 1 }).toArray())
    console.log('BK', b._id, b.status, 'pay', b.paymentStatus, 'created', b.createdAt?.toISOString?.(), 'start', b.startAt?.toISOString?.(), 'vol', b.volume, 'cid', b.cid, 'camp', b.campaignId, 'note', b.note || '', 'hist', J((b.history || []).slice(-3), 300))
  for (const cp of await C('bsCampaigns').find({ createdAt: { $gte: since } }).toArray()) console.log('CP', cp._id, cp.status, cp.cid, 'booking', cp.bookingId, 'created', cp.createdAt?.toISOString?.(), 'sched', cp.scheduledAt || cp.startAt || '', 'stats', J(cp.stats, 200))
  const cols = (await bdb.listCollections().toArray()).map(c => c.name).filter(n => n.startsWith('bs')); console.log('COLS', cols.join(','))
  for (const n of ['bsPayments', 'bsDrafts', 'bsFreeTests', 'bsUploads']) if (cols.includes(n)) { const d = await C(n).find({ $or: [{ createdAt: { $gte: since } }, { at: { $gte: since } }] }).sort({ _id: -1 }).limit(15).toArray(); console.log(n, d.length); for (const x of d) console.log('  ', J(x, 330)) }
  const nt = await C('bsNotify').find({ at: { $gte: since } }).toArray().catch(() => []); const ng = {}; for (const x of nt) ng[x.key || x.kind] = (ng[x.key || x.kind] || 0) + 1; console.log('NOTIFY 3d', J(ng, 900))
  const au = await C('bsAudit').find({ at: { $gte: since } }).toArray(); const ag = {}; for (const x of au) ag[x.action] = (ag[x.action] || 0) + 1; console.log('AUDIT 3d', J(ag, 900))
  await bcl.close()
  const cl = await MongoClient.connect(process.env.MONGO_URL), db = cl.db(process.env.DB_NAME)
  const names = (await db.listCollections().toArray()).map(c => c.name).filter(n => /support|aiChat|chatLog|ticket/i.test(n)); console.log('SUPPORT COLS', names.join(','))
  const rx = /(bulk|sms|campaign|order|start|sent|send|deliver|schedul|not (start|sent|receiv)|nothing|refund|stuck|pending)/i
  for (const n of names) {
    const docs = await db.collection(n).find({ $or: [{ createdAt: { $gte: since } }, { updatedAt: { $gte: since } }, { timestamp: { $gte: since } }, { at: { $gte: since } }] }).limit(400).toArray().catch(() => [])
    for (const d of docs) { const s = JSON.stringify(d); if (/bulk ?sms|campaign|didn.?t start|not start|hasn.?t start|no.*sent|not.*sent/i.test(s)) console.log('SUP', n, d.chatId || d.userId || d._id, J(s.match(/.{0,160}(bulk ?sms|campaign|start|sent).{0,200}/i)?.[0] || s, 380)) }
  }
  await cl.close()
})().catch(e => { console.error('ERR', e.message); process.exit(1) })
