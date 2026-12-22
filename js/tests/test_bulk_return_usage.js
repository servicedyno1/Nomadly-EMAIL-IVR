// Return usage: first campaign reply free (sample), the rest held; unlock delivers them; finish sends locked-replies + next steps
// with buttons; send again / text repliers build a new campaign (no minimum for repliers); 7-day follow-up once.
// Run: cd /app/js && node tests/test_bulk_return_usage.js
process.env.BULK_ESIM_WORKER = 'false'
require('dotenv').config({ path: require('path').join(__dirname, '../../backend/.env') })
const { MongoClient } = require('mongodb')
const B = require('../bulk-esim/core')
let pass = 0, fail = 0
const ok = (c, m, x = '') => { c ? pass++ : fail++; console.log(`${c ? '✅' : '❌'} ${m}${c ? '' : ` — ${x}`}`) }
;(async () => {
  const cli = await MongoClient.connect(process.env.MONGO_URL, { serverApi: { version: '1', strict: true, deprecationErrors: true } }), db = cli.db(process.env.DB_NAME)
  await B.init({ db, log: () => {}, notifyAdmin: () => {} })
  const C = (n) => db.collection(n), R = String(1000 + Math.floor(Math.random() * 8999)), cid = `Nomadly:ru${R}`, cp = `cp_ru${R}`, E1 = `ESIM-RU-${R}`
  const nums = Array.from({ length: 6 }, (_, i) => `+1212555${R.slice(0, 2)}${String(i).padStart(2, '0')}`)
  try {
    await C('bsEsims').insertOne({ _id: E1, role: 'service', status: 'available', health: 'healthy', msisdn: `+1629555${R}`, account: 'spenza1', iccid: `ru-${R}`, stats: {}, createdAt: new Date() })
    await C('bsCampaigns').insertOne({ _id: cp, cid, name: 'Promo', status: 'completed', content: ['Hi there, our sale is on'], optOut: true, replies: false, createdAt: new Date(Date.now() - 8 * 864e5), completedAt: new Date(Date.now() - 7.5 * 864e5), stats: {} })
    await C('bsMessages').insertMany(nums.map((to, i) => ({ _id: `m_ru${R}${i}`, cid, campaignId: cp, esimId: E1, to, from: `+1629555${R}`, direction: 'out', status: 'sent', submittedAt: new Date(), sentAt: new Date(), body: 'Hi there' })))
    await C('bsSessions').insertMany(nums.map((to, i) => ({ _id: `s_ru${R}${i}`, cid, to, esimId: E1, status: 'active', lastActivityAt: new Date(), expiresAt: new Date(Date.now() + 864e5) })))
    const fn = (from, text, i) => B.onWebhook('x', {}, { Message_ID: `ru-${R}-${i}`, From: from, Owner: `+1629555${R}`, Message_Body: text }, { verified: true })
    await fn(nums[0], 'Interested!', 0); await fn(nums[1], 'How much?', 1); await fn(nums[2], 'STOP', 2)
    const ins = await C('bsMessages').find({ campaignId: cp, direction: 'in' }).sort({ createdAt: 1 }).toArray()
    ok(ins.length === 3, 'three replies recorded', ins.length)
    ok(ins[0]?.status === 'received' && ins[0]?.sample, 'first reply shown free as a sample', JSON.stringify(ins[0]))
    ok(ins[1]?.status === 'kept', 'second reply held until unlocked', ins[1]?.status)
    const sn = await C('bsNotify').findOne({ chatId: `ru${R}`, key: 'n_inbound_sample' })
    ok(sn && sn.buttons?.[0]?.[0]?.d === `bse-unlock:${cp}`, 'sample notice carries the unlock button', JSON.stringify(sn?.buttons))
    await B.nextSteps(await C('bsCampaigns').findOne({ _id: cp }))
    const lk = await C('bsNotify').findOne({ chatId: `ru${R}`, key: 'n_replies_locked' }), nx = await C('bsNotify').findOne({ chatId: `ru${R}`, key: 'n_next' })
    ok(lk && lk.args[0] === (await B.keptOf(cp)), 'finish: locked-replies notice with count', JSON.stringify(lk?.args))
    ok(nx && nx.buttons.flat().some(b => b.d === `bse-again:${cp}`) && nx.buttons.flat().some(b => b.d === `bse-fu:${cp}` && b.a[0] === 2), 'finish: Send again + Text the 2 who replied (STOP excluded)', JSON.stringify(nx?.buttons))
    const q = await B.unlockQuote(cid, cp); ok(q.ok && q.fee === 20, 'unlock quote $20', JSON.stringify(q))
    const u = await B.unlockReplies(cid, cp); ok(u.ok && u.n >= 1, 'unlock delivers held replies', JSON.stringify(u))
    ok(!(await C('bsMessages').countDocuments({ campaignId: cp, status: 'kept' })), 'no replies left held')
    ok((await B.unlockReplies(cid, cp)).error === 'err_unlock_done', 'second unlock refused (no double charge)')
    const a = await B.againFrom(cid, cp, 'again'); ok(a.ok && a.contacts.length === 6 && a.content[0].includes('sale'), 'send again: same text, same numbers (STOP never blocks)', JSON.stringify({ n: a.contacts?.length }))
    const f = await B.againFrom(cid, cp, 'repliers'); ok(f.ok && f.contacts.length === 2 && f.followUp, 'text repliers: only the 2 who replied', JSON.stringify({ n: f.contacts?.length }))
    const cr = await B.createCampaign(cid, { name: 'fu', content: ['Thanks for replying'], contacts: f.contacts, consent: true, validated: true, followUp: true })
    ok(cr.campaign && cr.campaign.volume >= 2, 'follow-up campaign below the minimum is allowed', JSON.stringify(cr.error || cr.campaign?.volume))
    const cr2 = await B.createCampaign(cid, { name: 'x', content: ['Hello'], contacts: f.contacts, consent: true, validated: true })
    ok(cr2.error === 'err_few', 'normal campaign still needs the minimum', cr2.error)
    const cr3 = await B.createCampaign(cid, { name: 'fu2', content: ['Thanks again'], contacts: f.contacts, consent: true, validated: true, followUp: true })
    const old = await C('bsCampaigns').findOne({ _id: cr.campaign._id })
    ok(old.status === 'draft' && old.superseded && cr3.campaign?.fromAgain, 'a new Send again replaces the earlier unbooked draft', old.status)
    await C('bsCampaigns').deleteMany({ _id: { $in: [cr.campaign._id, cr3.campaign._id] } })
    await C('bsCampaigns').updateOne({ _id: cp }, { $set: { completedAt: new Date(Date.now() - 12 * 864e5) } }) // worker was down: still caught up
    await C('bsCampaigns').insertOne({ _id: `${cp}x`, cid, name: 'Cancelled one', status: 'cancelled', createdAt: new Date(), content: ['x'] })
    const prevSince = await C('bsConfig').findOne({ _id: 'followUpsSince' }); await C('bsConfig').updateOne({ _id: 'followUpsSince' }, { $set: { at: new Date(Date.now() - 40 * 864e5) } }, { upsert: true })
    await B.followUps(); await B.followUps()
    if (prevSince) await C('bsConfig').replaceOne({ _id: 'followUpsSince' }, prevSince); else await C('bsConfig').deleteOne({ _id: 'followUpsSince' })
    ok((await C('bsNotify').countDocuments({ chatId: `ru${R}`, key: 'n_followup' })) === 1, '7-day follow-up sent exactly once')
  } catch (e) { fail++; console.log('❌ crashed', e.stack) } finally {
    await C('bsMessages').deleteMany({ cid }); await C('bsSessions').deleteMany({ cid }); await C('bsCampaigns').deleteMany({ cid }); await C('bsNotify').deleteMany({ chatId: `ru${R}` })
    await C('bsEsims').deleteOne({ _id: E1 }); await C('bsSuppression').deleteMany({ by: cid })
    console.log(`\n${pass} passed, ${fail} failed`); await cli.close(); process.exit(fail ? 1 : 0)
  }
})()
