// read-only: BulkSMS pacing settings, next booking, line expiry, per-line peak rate. ENVF + release dir.
const fs = require('fs')
for (const l of fs.readFileSync(process.env.ENVF, 'utf8').split('\n')) { const m = l.match(/^([A-Z0-9_]+)=(.*)$/); if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '') }
const { MongoClient } = require('mongodb')
;(async () => {
  const cl = await MongoClient.connect(process.env.BULK_ESIM_MONGO_URL || process.env.MONGO_URL), db = cl.db(process.env.BULK_ESIM_DB || process.env.DB_NAME)
  const s = await db.collection('bsConfig').findOne({ _id: 'settings' })
  const pick = ['platformPerMin', 'esimPerMin', 'sharedPerMin', 'perOrderSims', 'textsPerSim', 'esimDailyLimit', 'slotUtilization', 'rateMargin', 'platformPerMinAuto', 'restDays', 'providerSmsCost']
  console.log('SETTINGS', JSON.stringify(Object.fromEntries(pick.map(k => [k, s?.values?.[k]]))))
  const b = await db.collection('bsBookings').findOne({ _id: 'bk_0d32240eb781' })
  console.log('BK', JSON.stringify({ status: b.status, startAt: b.startAt, volume: b.volume, campaignId: b.campaignId, pay: b.paymentStatus, esims: b.esimIds || b.lines || b.esims, cid: b.cid, perOrder: b.perOrder }))
  const o = await db.collection('bsBookings').findOne({ _id: 'bk_f99bb858134a' })
  console.log('OLD', JSON.stringify({ status: o.status, campaignId: o.campaignId, pay: o.paymentStatus, updatedAt: o.updatedAt }))
  const ex = await db.collection('bsEsims').find({ status: { $in: ['available', 'resting', 'in_use', 'testing', 'active'] } }).project({ role: 1, status: 1, expirationDate: 1, restUntil: 1, bookingId: 1 }).toArray()
  console.log('LINES', JSON.stringify(ex))
  for (const id of ['ESIM-0366', 'ESIM-0370']) {
    const m = await db.collection('bsMessages').find({ esimId: id, direction: 'out', createdAt: { $gte: new Date(Date.now() - 864e5) } }).project({ history: 1, submittedAt: 1, account: 1 }).toArray()
    const t = m.map(x => x.submittedAt || (x.history.find(h => h.s === 'submitted') || {}).at).filter(Boolean).map(x => +new Date(x)).sort()
    const pm = {}; for (const x of t) { const k = new Date(x).toISOString().slice(0, 16); pm[k] = (pm[k] || 0) + 1 }
    const gaps = t.slice(1).map((x, i) => (x - t[i]) / 1000).sort((a, c) => a - c)
    console.log(id, 'sent', t.length, 'peak/min', Math.max(...Object.values(pm)), 'span min', Math.round((t.at(-1) - t[0]) / 6e4), 'median gap s', gaps[Math.floor(gaps.length / 2)])
  }
  const all = await db.collection('bsMessages').find({ direction: 'out', submittedAt: { $gte: new Date(Date.now() - 864e5) } }).project({ submittedAt: 1 }).toArray()
  const pa = {}; for (const x of all) { const k = new Date(x.submittedAt).toISOString().slice(0, 16); pa[k] = (pa[k] || 0) + 1 }
  console.log('ACCOUNT submits/min top', JSON.stringify(Object.entries(pa).sort((a, b) => b[1] - a[1]).slice(0, 6)), 'n', all.length)
  await cl.close()
})().catch(e => { console.error('ERR', e.message); process.exit(1) })
