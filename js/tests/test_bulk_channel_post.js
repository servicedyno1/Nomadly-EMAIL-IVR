// Campaign-completion channel post: records on success, never double-posts, and THROWS on a send failure so the
// notice dispatcher can retry + alert (instead of silently dropping it). Run: cd /app/js && node tests/test_bulk_channel_post.js
require('dotenv').config({ path: require('path').join(__dirname, '../../backend/.env') })
const { MongoClient } = require('mongodb')
const RP = require('../bulk-esim/review-post')
const B = require('../bulk-esim/core')
let pass = 0, fail = 0
const ok = (c, m, x = '') => { c ? pass++ : fail++; console.log(`${c ? '✅' : '❌'} ${m}${c ? '' : ` — ${x}`}`) }
;(async () => {
  const cli = await MongoClient.connect(process.env.MONGO_URL), db = cli.db(process.env.DB_NAME)
  await B.init({ db, log: () => {}, notifyAdmin: () => {} })
  const R = String(Date.now()), CAMP = `cp_test_chan_${R}`
  const okBot = { sent: [], sendMessage(chat, text, opts) { this.sent.push({ chat, text }); return Promise.resolve({ message_id: 999 }) } }
  const badBot = { sendMessage() { return Promise.reject(new Error('Bad Request: chat not found')) } }
  const s = { id: CAMP, sent: 120, total: 125, replies: 4, minutes: 18 }
  try {
    // bot.js must still load with the new dispatcher branch
    require('../bulk-esim/bot.js'); ok(true, 'bot.js loads with the new channel retry/alert branch')

    // the post text is built and contains the real stats, no banned words
    const text = RP.campaignText(s)
    ok(/120 texts sent/.test(text) && /125/.test(text), 'campaign post shows the real sent/total counts')
    ok(/4 replies/.test(text), 'campaign post shows replies')
    ok(!/\be-?sim|\bsim\b|spenza|twilio/i.test(text), 'post never mentions eSIM/SIM/providers')

    // success path: posts once and records in reviewPosts
    const r1 = await RP.postCampaign(okBot, db, s)
    ok(!!r1 && okBot.sent.length === 1, 'postCampaign sends to the channel on success')
    ok(!!(await db.collection('reviewPosts').findOne({ campaignId: CAMP, kind: 'campaign_done' })), 'success is recorded in reviewPosts (so the admin can see it landed)')

    // dedup: a second attempt for the same campaign does NOT post again
    okBot.sent.length = 0
    const r2 = await RP.postCampaign(okBot, db, s)
    ok(r2 === null && okBot.sent.length === 0, 'already-posted campaign is not posted twice')

    // failure path: a send error THROWS (so the dispatcher retries) and nothing is recorded
    const CAMP2 = `${CAMP}_b`
    let threw = false
    try { await RP.postCampaign(badBot, db, { ...s, id: CAMP2 }) } catch (e) { threw = true; ok(/chat not found/.test(e.message), 'send failure surfaces the real Telegram error') }
    ok(threw, 'postCampaign THROWS on a send failure (not swallowed)')
    ok(!(await db.collection('reviewPosts').findOne({ campaignId: CAMP2 })), 'a failed post records nothing (safe to retry without double-posting)')

    // guards: no post when counts are empty
    ok((await RP.postCampaign(okBot, db, { id: `${CAMP}_z`, sent: 0, total: 0 })) === null, 'no channel post when nothing was sent')
  } catch (e) { fail++; console.log('❌ threw —', e.stack || e) } finally {
    await db.collection('reviewPosts').deleteMany({ campaignId: { $regex: `^${CAMP}` } })
    console.log(`\n${pass} passed, ${fail} failed`); await cli.close(); process.exit(fail ? 1 : 0)
  }
})()
