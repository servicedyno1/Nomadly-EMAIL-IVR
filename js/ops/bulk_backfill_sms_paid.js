'use strict'
// One-off / idempotent backfill: mark existing BulkSMS customers as paid single-text once their real history
// (single texts + conversation replies) already crosses the free intro, or they left a single-text star review.
// Mirrors core.singleTextMode exactly, applied retroactively so the same-number/session loophole close is not
// only forward-looking. Safe to re-run. Read-only unless --apply is passed.
//
// Usage (on the droplet, from a release dir with node_modules, env from the shared backend.env):
//   node ops/bulk_backfill_sms_paid.js --env /opt/nomadly/shared/app-wl/backend.env            # dry run
//   node ops/bulk_backfill_sms_paid.js --env /opt/nomadly/shared/app-wl/backend.env --apply     # commit
//   node ops/bulk_backfill_sms_paid.js --brand Smadav --apply                                    # one brand only
const fs = require('fs')
const { MongoClient } = require('mongodb')

const PAID_FREE_INTRO = 3
const REAL_OUT = { campaignId: null, system: { $ne: true }, test: { $ne: true }, direction: 'out', status: { $nin: ['rejected', 'cancelled', 'blocked'] } }

function arg(name) { const i = process.argv.indexOf(name); return i > -1 ? (process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : true) : null }
// Never flip the Nomadly admin (sends free) or any explicitly exempt account.

function loadEnv(file) {
  const out = {}
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/); if (!m) continue
    let v = m[2]; if (v.startsWith('"') && v.endsWith('"')) v = v.slice(1, -1); out[m[1]] = v
  }
  return out
}

;(async () => {
  const apply = !!arg('--apply')
  const brand = typeof arg('--brand') === 'string' ? arg('--brand') : null
  const envFile = typeof arg('--env') === 'string' ? arg('--env') : null
  const skip = new Set((typeof arg('--skip') === 'string' ? arg('--skip') : '').split(',').map(s => s.trim()).filter(Boolean))
  const env = envFile ? { ...process.env, ...loadEnv(envFile) } : process.env
  const uri = env.BULK_ESIM_MONGO_URL || env.MONGO_URL
  const dbName = env.BULK_ESIM_DB || env.DB_NAME
  if (!uri || !dbName) { console.error('Missing BULK_ESIM_MONGO_URL/BULK_ESIM_DB (pass --env <backend.env>).'); process.exit(1) }
  if (env.TELEGRAM_ADMIN_CHAT_ID) skip.add(`Nomadly:${env.TELEGRAM_ADMIN_CHAT_ID}`)

  const cl = new MongoClient(uri); await cl.connect()
  const db = cl.db(dbName), C = (n) => db.collection(n)
  const sameUser = (cid) => ({ $regex: `:${String(cid).split(':').pop().replace(/\D/g, '')}$` })
  const realUsed = (cid) => C('bsMessages').countDocuments({ cid, ...REAL_OUT })

  const q = { smsPaid: { $ne: true }, smsExempt: { $ne: true } }; if (brand) q.brand = brand
  const custs = await C('bsCustomers').find(q).project({ _id: 1, brand: 1 }).toArray()
  console.log(`${apply ? 'APPLY' : 'DRY RUN'} · db=${dbName}${brand ? ` · brand=${brand}` : ''} · ${custs.length} customer(s) not yet smsPaid${skip.size ? ` · skipping ${[...skip].join(', ')}` : ''}\n`)

  let flipped = 0
  const evaluated = new Set()
  for (const cu of custs) {
    if (evaluated.has(cu._id)) continue
    const ids = (await C('bsCustomers').find({ _id: sameUser(cu._id) }).project({ _id: 1 }).toArray()).map(x => x._id)
    ids.forEach(id => evaluated.add(id))
    if (ids.some(id => skip.has(id))) { console.log(`  —   ${ids.join(', ')} → skipped (admin/exempt)`); continue }
    const reviews = await C('bsReviews').find({ cid: { $in: ids }, stars: { $exists: true }, kind: { $nin: ['campaign', 'test'] } }).project({ stars: 1 }).toArray()
    const sent = (await Promise.all(ids.map(realUsed))).reduce((a, b) => a + b, 0)
    const byReview = reviews.some(r => Number(r.stars) > 0)
    const byVolume = sent >= PAID_FREE_INTRO
    if (!byReview && !byVolume) continue
    const reason = byReview ? `review ${Math.max(...reviews.map(r => Number(r.stars) || 0))}★` : `${sent} real texts out`
    console.log(`  ${byVolume && byReview ? '★+#' : byReview ? '★  ' : '#  '} ${ids.join(', ')} → paid (${reason})`)
    if (apply) {
      for (const id of ids) {
        const r = await C('bsCustomers').updateOne({ _id: id, smsPaid: { $ne: true } }, { $set: { smsPaid: true, smsPricedAt: new Date(), smsPaidBackfill: new Date() } })
        if (r.modifiedCount) flipped++
      }
    } else flipped += ids.length
  }
  console.log(`\n${apply ? 'Flipped' : 'Would flip'} ${flipped} customer record(s) to smsPaid.`)
  await cl.close()
})().catch(e => { console.error('ERR', e.stack); process.exit(1) })
