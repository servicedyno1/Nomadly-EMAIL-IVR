// Customers can always reply ($1 each) to a conversation they can see — after STOP/HELP, and on campaigns without the
// replies add-on. A recipient's STOP is recorded (stats) but never blocks texting them, in replies or later campaigns.
require('dotenv').config({ path: require('path').join(__dirname, '../../backend/.env') })
process.env.WEB_CLOUDIVR_DRY_RUN = 'true'; process.env.BULK_ESIM_WORKER = 'false'
const { MongoClient } = require('mongodb')
const B = require('../bulk-esim/core')
let pass = 0, fail = 0
const ok = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(`${cond ? '✅' : '❌'} ${name}${cond || !extra ? '' : ` — ${extra}`}`) }
;(async () => {
  const cl = await MongoClient.connect(process.env.MONGO_URL), db = cl.db('test_bse_stop_reply'); await db.dropDatabase()
  await B.init({ db, log: () => {}, notifyAdmin: () => {} })
  process.env.BULK_ESIM_WORKER = ''
  await B.setConfig({ quietStart: 0, quietEnd: 24, freeOneSends: 100, platformPerMin: 600, esimPerMin: 200 }, 'test')
  const C = (n) => db.collection(n), LINE = '+13025550190', X = '+14155550901', Y = '+14155550902'
  await C('bsEsims').insertOne({ _id: 'ESIM-R1', role: 'service', status: 'available', health: 'healthy', msisdn: LINE, activationDate: new Date(Date.now() - 60 * 86400e3), stats: {}, createdAt: new Date() })
  const A = (await B.customer('Nomadly', '311'))._id
  const S = C('bsSessions'), M = C('bsMessages'), N = C('bsNotify')
  await C('bsCampaigns').insertOne({ _id: 'cpNo', cid: A, replies: false, status: 'running', stats: {} })
  for (const [to, sid] of [[X, 'sX'], [Y, 'sY']]) {
    await M.insertOne({ _id: `out_${sid}`, cid: A, campaignId: 'cpNo', to, esimId: 'ESIM-R1', direction: 'out', status: 'sent', submittedAt: new Date(), createdAt: new Date() })
    await S.insertOne({ _id: sid, cid: A, esimId: 'ESIM-R1', to, status: 'active', lastActivityAt: new Date(), expiresAt: new Date(Date.now() + 3600e3) })
  }
  await M.insertOne({ _id: 'q_next', cid: A, campaignId: 'cpNo', to: X, esimId: null, direction: 'out', status: 'queued', body: 'next', createdAt: new Date() })

  ok('a campaign without the replies add-on can be replied to', !(await B.replyRoute(A, 'sY')).error, (await B.replyRoute(A, 'sY')).error)
  await B.onWebhook('{}', {}, { data: { direction: 'inbound', from: X, to: LINE, text: 'STOP', messageId: 'in_stop' } })
  ok('STOP is still recorded for stats', !!(await C('bsSuppression').findOne({ phone: X, reason: 'STOP' })))
  ok('STOP no longer cancels the campaign texts still queued for that number', (await M.findOne({ _id: 'q_next' })).status === 'queued')
  ok('no "you are unsubscribed" text goes out', !(await M.findOne({ to: X, cid: 'system:compliance' })))
  const rs = await B.replyRoute(A, 'sX')
  ok('after STOP the customer can still reply', !rs.error, rs.error)
  const sent = await B.sendOne(A, X, 'Sorry to bother — one question', 'sX')
  ok('the reply to a STOP number is accepted and queued', sent.ok, sent.error)
  ok('a new single text to a STOP number is not blocked', !(await B.sendOne(A, X, 'hello again')).error || (await B.sendOne(A, X, 'hello again')).error !== 'err_opted')
  await C('bsCampaigns').updateOne({ _id: 'cpNo' }, { $set: { replies: true } })
  await B.onWebhook('{}', {}, { data: { direction: 'inbound', from: X, to: LINE, text: 'stop', messageId: 'in_stop2' } })
  const notes = await N.find({ chatId: '311' }).toArray()
  const stopNote = notes.find(n => (n.args || []).some(a => /^stop$/i.test(a)))
  ok('the STOP reply notification still offers the Reply button', !!stopNote && (stopNote.key === 'n_inbound' && stopNote.canReply !== false), JSON.stringify(stopNote))
  await B.onWebhook('{}', {}, { data: { direction: 'inbound', from: Y, to: LINE, text: 'HELP', messageId: 'in_help' } })
  ok('after HELP the customer can still reply', !(await B.replyRoute(A, 'sY')).error)
  await db.dropDatabase(); await cl.close()
  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0)
})().catch(e => { console.error(e); process.exit(1) })
