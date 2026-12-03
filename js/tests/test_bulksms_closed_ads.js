// BulkSMS closed (/bulkoff) → no BulkSMS promos, channel ads or review/campaign channel posts.
const core = require('../bulk-esim/core')
let pass = 0, fail = 0
const ok = (c, m) => { c ? pass++ : fail++; console.log(`${c ? '✅' : '❌'} ${m}`) }
;(async () => {
  let isClosed = true
  core.closed = async () => isClosed
  core.closedCached = () => isClosed
  const pc = require('../promo-copy')
  ok(!pc.themeEnabled('bulksms_esim', {}), 'BulkSMS promo theme off while closed')
  ok(!pc.enabledThemes({}).includes('bulksms_esim'), 'not in enabled themes while closed')
  const rp = require('../bulk-esim/review-post')
  let sent = 0
  const bot = { sendMessage: async () => { sent++; return { message_id: 1 } } }
  const db = { collection: () => ({ findOne: async () => null, find: () => ({ sort: () => ({ limit: () => ({ toArray: async () => [] }) }) }), insertOne: async () => {} }) }
  ok(await rp.post(bot, db, { _id: 'r1', stars: 5, arrived: true, to: '+12025550123', kind: 'single' }) === null, 'review post skipped while closed')
  ok(await rp.postCampaign(bot, db, { id: 'c1', sent: 90, total: 100, replies: 3 }) === null, 'campaign post skipped while closed')
  ok(sent === 0, 'nothing sent to channel')
  isClosed = false
  ok(pc.themeEnabled('bulksms_esim', {}), 'promo theme back on when reopened')
  console.log(`${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0)
})()
