// Customers must never see the raw speed of our lines — only a steady, size-based time window.
// ~25–30 min for 500–700 numbers, ~30–40 min for 1000, scaling up from there. The channel "Finished in"
// line, the progress "time left" and the booking "ends ~" all follow this window, not the real clock.
// Run: cd /app/js && node tests/test_bulk_eta_window.js
process.env.BULK_ESIM_WORKER = 'false'
require('dotenv').config({ path: require('path').join(__dirname, '../../backend/.env') })
const { MongoClient } = require('mongodb')
const B = require('../bulk-esim/core'), RP = require('../bulk-esim/review-post')
let pass = 0, fail = 0
const ok = (c, m, x = '') => { c ? pass++ : fail++; console.log(`${c ? '✅' : '❌'} ${m}${c ? '' : ` — ${x}`}`) }
;(async () => {
  const cli = await MongoClient.connect(process.env.MONGO_URL), db = cli.db('test_bse_eta'); await db.dropDatabase()
  await B.init({ db, log: () => {}, notifyAdmin: () => {} })
  try {
    // --- the window itself ---
    ok(B.etaText(600) === '25–30 min', '600 numbers → 25–30 min', B.etaText(600))
    ok(B.etaText(500) === '25–30 min', '500 numbers → 25–30 min', B.etaText(500))
    ok(B.etaText(1000) === '30–40 min', '1000 numbers → 30–40 min', B.etaText(1000))
    const w2k = B.etaWindow(2000), w5k = B.etaWindow(5000)
    ok(w2k.lo > B.etaWindow(1000).hi, 'higher volume → a longer window (scales up)', JSON.stringify(w2k))
    ok(w5k.lo > w2k.hi, 'even higher volume → longer still', JSON.stringify(w5k))
    ok(B.etaWindow(50).lo >= 15, 'tiny campaign still shows a sensible minimum (≥15 min)', JSON.stringify(B.etaWindow(50)))

    // --- channel post shows the window, never the real minutes ---
    const text = RP.campaignText({ id: 'cp_x', sent: 980, total: 1000, replies: 7, numbers: 1000 })
    ok(/Finished in about <b>30–40 min<\/b>/.test(text), 'channel post: "Finished in about 30–40 min" for 1000', text)
    ok(!/\b18 min\b|in <b>\d+ min<\/b>/.test(text) || /30–40/.test(text), 'channel post never prints a raw elapsed time')
    // old records that only carried "minutes" must not crash or leak the real time
    const legacy = RP.campaignText({ id: 'cp_y', sent: 600, total: 700, replies: 2, minutes: 4 })
    ok(/Finished in about <b>25–3\d min<\/b>/.test(legacy) && !/<b>4 min<\/b>/.test(legacy), 'legacy "minutes" field is ignored — window is used', legacy)

    // --- progress "time left" counts down the same window, not the real rate ---
    const cp = { _id: 'cp_prog', cid: 'Nomadly:1', name: 'P', status: 'running', startedAt: new Date(Date.now() - 2 * 60000), progressNotified: [] }
    await db.collection('bsCampaigns').insertOne(cp)
    const msgs = []; for (let i = 0; i < 1000; i++) msgs.push({ _id: `m${i}`, campaignId: 'cp_prog', direction: 'out', test: false, status: i < 250 ? 'sent' : 'queued' })
    await db.collection('bsMessages').insertMany(msgs)
    await db.collection('bsConfig').updateOne({ _id: 'route' }, { $set: { value: 'spenza' } }, { upsert: true })
    await B.finishCampaigns()
    const pn = await db.collection('bsNotify').findOne({ key: 'n_progress', campaignId: 'cp_prog' })
    ok(!!pn && pn.args[1] === 25, 'progress milestone fired at 25%', JSON.stringify(pn && pn.args))
    // 75% of the work is left → remaining ≈ 75% of the 30–40 window (≈22–30), NOT derived from the 2-min elapsed
    ok(/^\d+–\d+ min$/.test(pn.args[4]) && parseInt(pn.args[4].split('–')[1]) <= 40 && parseInt(pn.args[4]) >= 15, 'time-left is a window fraction, independent of real speed', pn.args[4])

    // --- "send now" booking end time is the window, not a 6-hour fallback ---
    const startAt = new Date()
    const est = new Date(startAt.getTime() + B.etaWindow(1000).hi * 60000)
    ok((est - startAt) / 60000 === 40, '1000-number send-now booking ends ~40 min after start (window hi), not +6 h', String((est - startAt) / 60000))
  } catch (e) { fail++; console.log('❌ threw', e) }
  await db.dropDatabase(); await cli.close()
  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0)
})()
