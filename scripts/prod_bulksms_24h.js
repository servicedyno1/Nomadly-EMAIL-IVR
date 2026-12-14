// read-only: BulkSMS + single-SMS last 24h, send pace, rate-limit hits, testing, lines, live balance, upcoming bookings. Run in a release dir with ENVF.
const fs = require('fs'), path = require('path')
for (const l of fs.readFileSync(process.env.ENVF, 'utf8').split('\n')) { const m = l.match(/^([A-Z0-9_]+)=(.*)$/); if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '') }
const { MongoClient } = require('mongodb')
const J = (x) => JSON.stringify(x)
;(async () => {
  const cl = await MongoClient.connect(process.env.BULK_ESIM_MONGO_URL || process.env.MONGO_URL), db = cl.db(process.env.BULK_ESIM_DB || process.env.DB_NAME)
  const since = new Date(Date.now() - 24 * 3600e3), C = (n) => db.collection(n)
  const msgs = await C('bsMessages').find({ createdAt: { $gte: since } }).toArray()
  const kind = (m) => m.direction === 'in' ? 'inbound' : m.test ? 'test' : m.system ? 'system' : m.campaignId ? 'campaign' : m.sessionId ? 'single' : 'other'
  const g = {}; for (const m of msgs) { const k = `${kind(m)}/${m.status}`; g[k] = (g[k] || 0) + 1 }
  console.log('MSGS 24h', msgs.length, J(g))
  const errs = {}; for (const m of msgs.filter(m => m.status === 'failed' || m.error || m.lastError)) { const k = String(m.error?.kind || m.errKind || m.error || m.lastError || '?').slice(0, 90); errs[k] = (errs[k] || 0) + 1 }
  console.log('ERRORS', J(errs))
  const out = msgs.filter(m => m.direction === 'out' && m.status !== 'queued')
  const sentAt = (m) => { const h = (m.history || []).find(x => x.s === 'sent'); return h ? new Date(h.at) : m.sentAt ? new Date(m.sentAt) : null }
  const byMin = {}, byHour = {}, byLine = {}
  for (const m of out) { const t = sentAt(m); if (!t) continue; const mk = t.toISOString().slice(0, 16), hk = t.toISOString().slice(0, 13); byMin[mk] = (byMin[mk] || 0) + 1; byHour[hk] = (byHour[hk] || 0) + 1; byLine[m.esimId || '?'] = (byLine[m.esimId || '?'] || 0) + 1 }
  const mins = Object.entries(byMin).sort((a, b) => b[1] - a[1])
  console.log('PEAK per-minute', J(mins.slice(0, 8)), 'active minutes', mins.length)
  console.log('BY HOUR', J(Object.entries(byHour).sort()))
  console.log('BY LINE', J(byLine))
  console.log('ATTEMPTS>1', out.filter(m => (m.attempts || 0) > 1).length, 'max attempts', Math.max(0, ...msgs.map(m => m.attempts || 0)))
  const camps = await C('bsCampaigns').find({ $or: [{ createdAt: { $gte: since } }, { updatedAt: { $gte: since } }] }).toArray()
  for (const c of camps) console.log('CAMPAIGN', c._id, c.status, c.cid, J(c.stats || {}).slice(0, 300))
  const sess = new Set(msgs.filter(m => kind(m) === 'single').map(m => m.sessionId)); console.log('SINGLE sessions', sess.size)
  const tests = await C('bsTests').find({ $or: [{ createdAt: { $gte: since } }, { at: { $gte: since } }] }).sort({ _id: -1 }).toArray()
  const tg = {}; for (const t of tests) { const k = `${t.kind || t.type || '-'}/${t.status || t.result || '-'}`; tg[k] = (tg[k] || 0) + 1 }
  console.log('TESTS 24h', tests.length, J(tg)); for (const t of tests.slice(0, 4)) console.log('  ', J(t).slice(0, 300))
  const lastTest = await C('bsTests').find({}).sort({ _id: -1 }).limit(1).toArray(); console.log('LAST TEST', J(lastTest[0] || null).slice(0, 300))
  for (const e of await C('bsEsims').find({ status: { $nin: ['cancelled', 'retired', 'failed'] } }).toArray()) console.log('ESIM', e._id, e.role, e.status, e.health, e.msisdn, e.account, 'lastTest', e.lastTestAt || e.health_at || '', 'sendMiss', e.sendMiss || 0, 'recvMiss', e.recvMiss || 0, 'expires', e.endDate || e.renewAt || '')
  const st = await C('bsConfig').findOne({ _id: 'state' }); console.log('STATE', J({ reasons: st?.reasons, credit: st?.credit, creditAt: st?.creditAt, forecast: st?.forecast }).slice(0, 900))
  const accts = await C('bsAccounts').find({}).toArray(); for (const a of accts) console.log('ACCOUNT', a._id, J({ perMin: a.perMin, limitPerMin: a.limitPerMin, credit: a.credit, creditAt: a.creditAt, suspended: a.suspended, low: a.low }))
  const audit = await C('bsAudit').find({ at: { $gte: since } }).toArray(); const ag = {}; for (const x of audit) ag[x.action] = (ag[x.action] || 0) + 1; console.log('AUDIT 24h', J(ag))
  const bk = await C('bsBookings').find({ status: { $nin: ['done', 'completed', 'cancelled', 'refunded', 'failed'] } }).sort({ startAt: 1 }).toArray()
  for (const b of bk) console.log('BOOKING', b._id, b.status, 'start', b.startAt, 'vol', b.volume ?? b.parts ?? b.count, 'price', b.price ?? b.amount, 'contacts', b.contacts?.length ?? b.recipients ?? '', 'esims', J(b.esimIds || b.lines || []))
  try { const P = require(path.join(process.cwd(), 'js/bulk-esim/provider-spenza.js')); for (const a of P.accounts()) { console.log('LIVE CREDIT', a.id, await P.credit(a.id)); try { console.log('RATE', a.id, J(P.smsRate(a.id))) } catch {} } } catch (e) { console.log('LIVE CREDIT ERR', e.message) }
  await cl.close()
})().catch(e => { console.error('ERR', e.message); process.exit(1) })
