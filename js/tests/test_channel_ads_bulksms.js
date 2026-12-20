// BulkSMS featured on the Telegram channels: @Hostbay every slot, @CloudIVRNet its 16:00 slot, off when BulkSMS is closed
// or BULK_ESIM_PROMO=false; a claim left behind by a deploy mid-post is taken over so the slot still goes out.
// Run: cd /app/js && node tests/test_channel_ads_bulksms.js   (dry run: no Telegram, renders stubbed)
process.env.CHANNEL_ADS_DRY_RUN = 'true'
require('dotenv').config({ path: require('path').join(__dirname, '../../backend/.env') })
delete process.env.APP_OPEN_API_KEY; delete process.env.OPEN_API_KEY // captions use the built-in fallback
const fs = require('fs'), os = require('os'), path = require('path')
const { MongoClient } = require('mongodb')
const core = require('../bulk-esim/core')
let isClosed = false
core.closed = async () => isClosed
core.closedCached = () => isClosed
const studio = require('../channel-ads-studio')
studio.make = async (o) => { const f = path.join(os.tmpdir(), `ca-test-${Date.now()}-${Math.random()}.jpg`); fs.writeFileSync(f, 'x'); return { type: 'photo', file: f, v: { layout: o.kind === 'art' ? 'art' : 'shot', theme: 't', font: 'f' }, live: false, thumb: Buffer.from('x') } }
const ads = require('../channel-ads')
let pass = 0, fail = 0
const ok = (c, m, x = '') => { c ? pass++ : fail++; console.log(`${c ? '✅' : '❌'} ${m}${c ? '' : ` — ${x}`}`) }
;(async () => {
  const cli = await MongoClient.connect(process.env.MONGO_URL), db = cli.db(process.env.DB_NAME), col = db.collection('channelAdPosts')
  await ads.init({ db, bot: { token: 'x' }, logger: () => {} })
  const mine = []
  try {
    ok(ads.smsSlot('@Hostbay', '10:00') && ads.smsSlot('@Hostbay', '16:00'), '@Hostbay: both daily slots are BulkSMS while featured')
    ok(ads.smsSlot('@CloudIVRNet', '16:00') && !ads.smsSlot('@CloudIVRNet', '10:00'), '@CloudIVRNet: BulkSMS in the 16:00 slot only')
    process.env.BULK_ESIM_PROMO = 'false'
    ok(!ads.smsSlot('@Hostbay', '10:00'), 'BULK_ESIM_PROMO=false → no featured BulkSMS slot')
    delete process.env.BULK_ESIM_PROMO
    isClosed = true
    ok(!ads.smsSlot('@Hostbay', '10:00') && !ads.smsSlot('@CloudIVRNet', '16:00'), 'BulkSMS closed → channels go back to the normal rotation')
    const pc = await ads.plan('@Hostbay', 'nomadly', { sms: true })
    ok(!/sms/i.test(pc.screen.id), 'closed: even a forced SMS plan does not pick an SMS creative', pc.screen.id)
    isClosed = false

    const ph = await ads.plan('@Hostbay', 'nomadly', { sms: true })
    ok(ph.screen.id === 'nm-sms' && ['botclip', 'art'].includes(ph.kind), '@Hostbay featured slot → BulkSMS bot creative (bot clip or artwork)', JSON.stringify({ id: ph.screen.id, kind: ph.kind }))
    const pw = await ads.plan('@CloudIVRNet', 'cloudivr', { sms: true })
    ok(pw.screen.id === 'bulk-sms' && pw.screen.path === '/app/bulk-sms', '@CloudIVRNet featured slot → web BulkSMS page creative', pw.screen.id)
    ok(/\/app\/bulk-sms\?utm_source=telegram/.test(ads.ctaUrl('@CloudIVRNet', pw.screen, 'cloudivr')), 'CloudIVR BulkSMS ad links straight to the web BulkSMS page')
    ok(/start=open_bulksms/.test(ads.ctaUrl('@Hostbay', ph.screen, 'nomadly')), 'Hostbay BulkSMS ad opens the BulkSMS menu in the bot')
    const normal = await ads.plan('@CloudIVRNet', 'cloudivr')
    ok(!!normal.screen, 'non-featured slot still plans a normal post')

    // postNow on a featured slot posts BulkSMS (dry run → simulated) and skips the picture-book poster.
    const k1 = `test-ca:${Date.now()}:a`; mine.push(k1)
    const r1 = await ads.postNow('@Hostbay', k1, { brand: 'nomadly', sms: true })
    ok(r1.simulated && r1.topicId === 'nm-sms', 'featured @Hostbay post goes out as BulkSMS', JSON.stringify(r1))

    // Stale claim (deploy killed the process mid-post) is taken over by tick() and the slot goes out.
    const now = new Date(), hm = `${String(now.getUTCHours()).padStart(2, '0')}:${String(now.getUTCMinutes()).padStart(2, '0')}`
    process.env.CHANNEL_ADS_TARGETS = `@Hostbay=${hm}/nomadly`
    const key = `@Hostbay:${now.toISOString().slice(0, 10)}T${hm}`; mine.push(key)
    const prev = await col.findOne({ _id: key })
    if (!prev) {
      await col.insertOne({ _id: key, chat: '@Hostbay', brand: 'nomadly', at: new Date(Date.now() - 30 * 60e3), status: 'claimed' })
      await ads.tick()
      const d = await col.findOne({ _id: key })
      ok(d.status === 'simulated' && d.topicId === 'nm-sms' && d.reclaimedFrom, 'stale claim from a mid-post restart → slot retried and posted (BulkSMS)', JSON.stringify({ s: d.status, t: d.topicId }))
      const fresh = `@Hostbay:${now.toISOString().slice(0, 10)}T${hm}`
      await col.updateOne({ _id: fresh }, { $set: { status: 'claimed', at: new Date() }, $unset: { reclaimedFrom: '' } })
      await ads.tick()
      ok((await col.findOne({ _id: fresh })).status === 'claimed', 'a fresh claim (post in progress) is left alone — no double post')
    } else ok(true, '(slot key already used this minute — stale-claim check skipped)')
  } catch (e) { fail++; console.log('❌ crashed', e.stack) } finally {
    delete process.env.CHANNEL_ADS_TARGETS
    await col.deleteMany({ _id: { $in: mine } })
    console.log(`\n${pass} passed, ${fail} failed`); await cli.close(); process.exit(fail ? 1 : 0)
  }
})()
