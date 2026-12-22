// /bulkcampaigns <id> gives a single-campaign completion + anomaly verdict: sent/failed/rejected/stuck, booking refund,
// recent incidents. Run: cd /app/js && node tests/test_bulk_campaign_report.js
require('dotenv').config({ path: require('path').join(__dirname, '../../backend/.env') })
const { MongoClient } = require('mongodb')
const B = require('../bulk-esim/core'), bot = require('../bulk-esim/bot')
let pass = 0, fail = 0
const ok = (c, m, x = '') => { c ? pass++ : fail++; console.log(`${c ? '✅' : '❌'} ${m}${c ? '' : ` — ${x}`}`) }
;(async () => {
  const cli = await MongoClient.connect(process.env.MONGO_URL), db = cli.db(process.env.DB_NAME)
  await B.init({ db, log: () => {}, notifyAdmin: () => {} })
  const C = (n) => db.collection(n), R = String(1000 + Math.floor(Math.random() * 8999))
  const CP = `cp_rep${R}`, BK = `bk_rep${R}`, CID = `Nomadly:rep${R}`, started = new Date(Date.now() - 3600e3)
  let out = ''
  const say = (t) => { out += String(t) + '\n'; return true }
  const mk = (s, n, dir = 'out', seg = 1) => Array.from({ length: n }, (_, i) => ({ _id: `m_${R}_${dir}_${s}_${i}`, campaignId: CP, cid: CID, direction: dir, status: s, segments: seg, test: false, createdAt: started }))
  try {
    await C('bsCampaigns').insertOne({ _id: CP, name: 'Chase Zelle TEST', cid: CID, status: 'completed', bookingId: BK, startedAt: started, completedAt: new Date(), stats: { skipped: 2, throttled: 1 } })
    await C('bsBookings').insertOne({ _id: BK, campaignId: CP, cid: CID, paymentStatus: 'paid', price: 55.32, volume: 278, unitPrice: 0.2, refundedUnsent: 1.6, refundedParts: 8 })
    await C('bsMessages').insertMany([...mk('sent', 6), ...mk('delivered', 4), ...mk('failed', 3), ...mk('rejected', 1), ...mk('queued', 2), ...mk('received', 5, 'in')])
    await C('bsReputation').insertMany([{ _id: `rp1_${R}`, campaignId: CP, deliveryStatus: 'failed', providerKind: 'rate', incidentType: 'rate_limited' }, { _id: `rp2_${R}`, campaignId: CP, deliveryStatus: 'failed', providerKind: 'unknown', incidentType: 'invalid_recipient' }])
    await C('bsIncidents').insertMany([{ _id: `in1_${R}`, type: 'campaigns_on_hold', at: new Date(Date.now() - 1800e3) }, { _id: `in2_${R}`, type: 'line_joined', esimId: 'ESIM-0986', at: new Date(Date.now() - 1200e3) }, { _id: `in3_${R}`, type: 'sim_removed_retired', esimId: 'ESIM-0982', at: new Date(Date.now() - 600e3) }])

    out = ''; await bot.admin(process.env.TELEGRAM_ADMIN_CHAT_ID || '1', `/bulkcampaigns ${CP}`, say)
    ok(/Chase Zelle TEST/.test(out), 'shows the campaign name', out.slice(0, 80))
    ok(/Status: <b>completed<\/b>/.test(out), 'shows completed status', out.slice(0, 120))
    ok(/10\/16 sent/.test(out), 'sent/total correct (6+4 of 16)', (out.match(/\d+\/\d+ sent/) || [])[0])
    ok(/2 still queued/.test(out), 'flags the 2 stuck queued messages', (out.match(/\d+ still queued/) || [])[0])
    ok(/Anomalies/.test(out) && /still queued/.test(out) && /rejected\/expired/.test(out) && /failed/.test(out), 'lists anomalies (stuck + rejected + failed)')
    ok(/\$1\.6 refunded/.test(out), 'shows the unsent refund')
    ok(/campaigns_on_hold/.test(out) && /sim_removed_retired/.test(out), 'lists recent incidents')

    // A clean campaign → "No anomalies"
    const CP2 = `cp_ok${R}`
    await C('bsCampaigns').insertOne({ _id: CP2, name: 'Clean TEST', cid: CID, status: 'completed', startedAt: started, completedAt: new Date() })
    await C('bsMessages').insertMany(mk('delivered', 5).map((m, i) => ({ ...m, _id: `mok_${R}_${i}`, campaignId: CP2 })))
    out = ''; await bot.admin('1', `/bulkcampaigns ${CP2}`, say)
    ok(/No anomalies/.test(out), 'clean campaign → No anomalies verdict', out.slice(0, 120))

    // Unknown id
    out = ''; await bot.admin('1', `/bulkcampaigns cp_nope${R}`, say)
    ok(/No campaign matches/.test(out), 'unknown id → clear message')
  } catch (e) { fail++; console.log('❌ threw —', e.stack || e) } finally {
    await C('bsCampaigns').deleteMany({ _id: { $in: [CP, `cp_ok${R}`] } }); await C('bsBookings').deleteOne({ _id: BK })
    await C('bsMessages').deleteMany({ campaignId: { $in: [CP, `cp_ok${R}`] } }); await C('bsReputation').deleteMany({ campaignId: CP })
    await C('bsIncidents').deleteMany({ _id: { $in: [`in1_${R}`, `in2_${R}`, `in3_${R}`] } })
    console.log(`\n${pass} passed, ${fail} failed`); await cli.close(); process.exit(fail ? 1 : 0)
  }
})()
