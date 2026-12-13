// read-only: how the in-bot promos and channel ads have performed lately
const { MongoClient } = require('mongodb')
;(async () => {
  const cl = await MongoClient.connect(process.env.MONGO_URL), db = cl.db(process.env.DB_NAME)
  const days = Number(process.argv[2] || 30), since = new Date(Date.now() - days * 864e5)
  const rows = await db.collection('promoStats').find({ sentAt: { $gte: since } }).toArray()
  console.log('blasts', rows.length, 'since', since.toISOString().slice(0, 10), 'last', rows.map(r => r.sentAt).sort().pop())
  if (rows[0]) console.log('fields', Object.keys(rows[rows.length - 1]).join(','))
  const agg = (keyFn) => {
    const m = {}
    for (const r of rows) {
      const k = keyFn(r); const a = m[k] || (m[k] = { blasts: 0, sent: 0, ret: 0, taps: 0, starts: 0, fail: 0, ai: 0, banner: 0 })
      a.blasts++; a.sent += r.success || 0; a.ret += r.liftReturnedUsers || 0; a.taps += r.liftHubTapCount || 0; a.starts += r.liftStartCount || 0; a.fail += r.failed || 0
      a.ai += r.aiUsed ? 1 : 0; a.banner += r.banner || r.hasBanner ? 1 : 0
    }
    return Object.entries(m).sort((a, b) => b[1].sent - a[1].sent).map(([k, a]) => `  ${k.padEnd(28)} blasts=${a.blasts} sent=${a.sent} returned=${a.ret} (${a.sent ? (a.ret / a.sent * 100).toFixed(2) : 0}%) taps=${a.taps} starts=${a.starts} failed=${a.fail}`).join('\n')
  }
  console.log('\nTOTAL\n' + agg(() => 'all'))
  console.log('\nBY THEME\n' + agg(r => r.theme || (r.themes ? 'mixed' : '?')))
  console.log('\nBY LANG/SLOT\n' + agg(r => `${r.lang}/${r.slot}`))
  console.log('\nBY WEEK\n' + agg(r => new Date(r.sentAt).toISOString().slice(0, 10).replace(/-\d\d$/, m => '-w' + Math.ceil(Number(m.slice(1)) / 7))))
  const last = rows.sort((a, b) => new Date(b.sentAt) - new Date(a.sentAt)).slice(0, 3)
  for (const r of last) { const c = { ...r }; delete c.liftUserIds; console.log('\nSAMPLE', JSON.stringify(c).slice(0, 1500)) }
  const names = (await db.listCollections().toArray()).map(c => c.name).filter(n => /promo|optout|channelAd|adClick|track/i.test(n))
  console.log('\ncollections', names.join(','))
  for (const n of names) console.log(' ', n, await db.collection(n).estimatedDocumentCount())
  const ch = await db.collection('channelAdPosts').find({}).sort({ _id: -1 }).limit(400).toArray()
  const chRecent = ch.filter(p => new Date(p.at || p.postedAt || p.createdAt || p._id.getTimestamp?.() || 0) >= since)
  console.log('\nchannel posts in window', chRecent.length, 'sample', JSON.stringify(ch[0] || {}).slice(0, 900))
  const kinds = {}; for (const p of chRecent) { const k = `${p.chat || p.target || ''}|${p.brand || ''}|${p.kind || p.format || ''}|${p.topic || p.type || ''}`; kinds[k] = (kinds[k] || 0) + 1 }
  console.log(Object.entries(kinds).sort((a, b) => b[1] - a[1]).slice(0, 40).map(([k, v]) => `  ${v}× ${k}`).join('\n'))
  await cl.close()
})().catch(e => { console.error(e.message); process.exit(1) })
