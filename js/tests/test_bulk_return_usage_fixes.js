// Return-usage "fix all" round: superseded fromAgain drafts (booked kept, scoped per customer) and followUps() 7–30 day catch-up.
// Run: cd /app/js && node tests/test_bulk_return_usage_fixes.js   (local DB only; strict serverApi like prod)
process.env.BULK_ESIM_WORKER = 'false'
require('dotenv').config({ path: require('path').join(__dirname, '../../backend/.env') })
const { MongoClient } = require('mongodb')
const B = require('../bulk-esim/core')
let pass = 0, fail = 0
const ok = (c, m, x = '') => { c ? pass++ : fail++; console.log(`${c ? '✅' : '❌'} ${m}${c ? '' : ` — ${x}`}`) }
const D = 864e5
;(async () => {
  const cli = await MongoClient.connect(process.env.MONGO_URL, { serverApi: { version: '1', strict: true, deprecationErrors: true } }), db = cli.db(process.env.DB_NAME)
  await B.init({ db, log: () => {}, notifyAdmin: () => {} })
  const C = (n) => db.collection(n), R = String(1000 + Math.floor(Math.random() * 8999))
  const cids = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map(x => `Nomadly:fx${x}${R}`), [A, O, F1, F2, F3, F4, F5] = cids
  const nums = ['+12125550101', '+12125550102']
  const bkIds = []
  try {
    // --- supersede ---
    const mk = (cid, name) => B.createCampaign(cid, { name, content: ['TEST thanks'], contacts: nums, consent: true, validated: true, followUp: true })
    const a1 = await mk(A, 'TEST_a1')
    const bk = `bk_TEST_fx${R}`; bkIds.push(bk)
    await C('bsBookings').insertOne({ _id: bk, cid: A, campaignId: a1.campaign._id, status: 'awaiting_payment', createdAt: new Date() })
    const plain = await B.createCampaign(A, { name: 'TEST_plain', content: ['TEST plain'], contacts: Array.from({ length: 120 }, (_, i) => `+1212556${String(i).padStart(4, '0')}`), consent: true, validated: true })
    const other = await mk(O, 'TEST_other')
    const a2 = await mk(A, 'TEST_a2')
    const a3 = await mk(A, 'TEST_a3')
    const g = async (id) => C('bsCampaigns').findOne({ _id: id })
    ok((await g(a1.campaign._id)).status === 'draft', 'booked fromAgain draft is kept', (await g(a1.campaign._id)).status)
    ok((await g(a2.campaign._id)).status === 'draft' && (await g(a2.campaign._id)).superseded === true, 'unbooked earlier fromAgain draft superseded')
    ok((await g(a3.campaign._id)).status === 'draft' && (await g(a3.campaign._id)).fromAgain === true, 'newest fromAgain draft stays draft')
    ok(plain.campaign && (await g(plain.campaign._id)).status === 'draft' && !(await g(plain.campaign._id)).fromAgain, 'normal (non-follow-up) draft untouched', JSON.stringify(plain.error))
    ok((await g(other.campaign._id)).status === 'draft', "another customer's fromAgain draft untouched")
    // Visible-list check: web GET /bulksms and bot Progress query status != 'draft'
    const visible = await C('bsCampaigns').find({ cid: A, status: { $ne: 'draft' } }).toArray()
    ok(!visible.some(v => v.superseded), 'superseded drafts hidden from campaign lists (web/bot query status!=draft)', `visible: ${visible.map(v => `${v.name}:${v.status}`).join(',')}`)

    // --- followUps catch-up ---
    const camp = (cid, sfx, status, created, completed, extra = {}) => C('bsCampaigns').insertOne({ _id: `cp_TEST_fx${sfx}${R}`, cid, name: `TEST_${sfx}`, status, content: ['TEST x'], optOut: true, replies: false, createdAt: new Date(Date.now() - created * D), ...(completed != null ? { completedAt: new Date(Date.now() - completed * D) } : {}), stats: {}, ...extra })
    await C('bsConfig').updateOne({ _id: 'followUpsSince' }, { $set: { at: new Date(Date.now() - 60 * 864e5) } }, { upsert: true })
    await camp(F1, 'd20', 'completed', 21, 20)                       // 20 days ago → caught up
    await camp(F2, 'd35', 'completed', 36, 35)                       // >30 days → skipped
    await camp(F3, 'd10', 'completed', 11, 10); await camp(F3, 'd10new', 'completed', 3, 2)   // newer real campaign → no reminder for old
    await camp(F4, 'd9', 'completed', 10, 9); await camp(F4, 'd9draft', 'draft', 1); await camp(F4, 'd9canc', 'cancelled', 1)  // draft/cancelled newer don't count
    await camp(F5, 'd5', 'completed', 6, 5)                          // too early
    await B.followUps(); await B.followUps()
    const n = async (cid) => C('bsNotify').countDocuments({ chatId: cid.split(':')[1], key: 'n_followup' })
    ok(await n(F1) === 1, 'campaign finished 20 days ago gets exactly one catch-up reminder', await n(F1))
    ok(await n(F2) === 0, 'campaign finished 35 days ago is not reminded', await n(F2))
    ok(await n(F3) === 0, 'newer completed campaign suppresses the reminder', await n(F3))
    ok(await n(F4) === 1, 'newer draft/cancelled campaigns do not suppress the reminder', await n(F4))
    ok(await n(F5) === 0, 'campaign finished 5 days ago not reminded yet', await n(F5))
    const fu = await C('bsNotify').findOne({ chatId: F1.split(':')[1], key: 'n_followup' })
    ok(fu && fu.buttons?.[0]?.[0]?.d === `bse-again:cp_TEST_fxd20${R}`, 'reminder carries Send again button', JSON.stringify(fu?.buttons))
  } catch (e) { fail++; console.log('❌ crashed', e.stack) } finally {
    for (const cid of cids) { await C('bsCampaigns').deleteMany({ cid }); await C('bsNotify').deleteMany({ chatId: cid.split(':')[1] }) }
    await C('bsBookings').deleteMany({ _id: { $in: bkIds } })
    console.log(`\n${pass} passed, ${fail} failed`); await cli.close(); process.exit(fail ? 1 : 0)
  }
})()
