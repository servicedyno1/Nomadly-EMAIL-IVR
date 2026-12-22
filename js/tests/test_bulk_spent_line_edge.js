// Edge cases for the phone eSIM lifetime budget (spendLine / pickEsim spentFor / spentRemind / expiry while waiting).
// Run: cd /app/js && node tests/test_bulk_spent_line_edge.js
process.env.BULK_ESIM_WORKER = 'false'
require('dotenv').config({ path: require('path').join(__dirname, '../../backend/.env') })
const { MongoClient } = require('mongodb')
const B = require('../bulk-esim/core')
let pass = 0, fail = 0
const ok = (c, m, x = '') => { c ? pass++ : fail++; console.log(`${c ? '✅' : '❌'} ${m}${c ? '' : ` — ${x}`}`) }
;(async () => {
  const cli = await MongoClient.connect(process.env.MONGO_URL), db = cli.db(process.env.DB_NAME), alerts = []
  await B.init({ db, log: () => {}, notifyAdmin: (x) => alerts.push(String(x)) })
  const C = (n) => db.collection(n), R = String(1000 + Math.floor(Math.random() * 8999))
  const SP = `ESIM-SPX-${R}`, FR = `ESIM-SPF-${R}`, TS = `ESIM-SPT-${R}`, cid = `Nomadly:TEST_spx${R}`, cp = `cp_spx${R}`
  const prevRoute = (await C('bsConfig').findOne({ _id: 'route' }))?.value || 'spenza'
  const prevRemind = await C('bsConfig').findOne({ _id: 'spentRemind' }), prevState = await C('bsConfig').findOne({ _id: 'state' }), prevLock = await C('bsLocks').findOne({ _id: 'worker' })
  const keep = await C('bsEsims').find({ status: { $in: ['available', 'in_use', 'active', 'allocated'] } }).project({ _id: 1, status: 1 }).toArray()
  const DEVS = [SP, FR, TS].map(id => `spx${R}-${id.split('-').slice(0, -1).join('-')}`)
  const line = (id, extra) => ({ _id: id, role: 'service', status: 'available', health: 'healthy', msisdn: `+1629${id.length}${R}${Math.floor(Math.random() * 90 + 10)}`, account: B.gateway.ID, iccid: `gw-spx${R}-${id}`, replacedBy: null, stats: { submitted: 0 }, createdAt: new Date(), activationDate: new Date(), ...extra })
  try {
    if (keep.length) await C('bsEsims').updateMany({ _id: { $in: keep.map(k => k._id) } }, { $set: { status: 'spx_parked' } })
    await B.setRoute('phones'); let c = await B.cfg()
    await C('bsEsims').insertMany([line(SP, { campaignSent: 500, spentAt: new Date() }), line(TS, { role: 'tester', campaignSent: 0 })])
    // Lines need an online phone doc (deviceOf(iccid) = part between 'gw-' and last '-') to count as able to send.
    await C('bsGwDevices').insertMany(DEVS.map(_id => ({ _id, name: `TEST_${_id}`, approved: true, lastSeen: new Date() })))
    await C('bsCustomers').updateOne({ _id: cid }, { $set: { status: 'active', createdAt: new Date() } }, { upsert: true })

    // 1. Phone gateway: the test line carries campaigns too (both SIMs send), so a used-up service line falls back to it.
    const p1 = await B.pickEsim({ cid, to: '+12125550201', campaignId: cp }, c)
    ok(p1 && p1._id === TS, 'campaign text: used-up service line → the test line carries the campaign (both SIMs send)', p1?._id)

    // 2. Campaign text to a number with an active session on the used-up line.
    await C('bsSessions').insertOne({ _id: `s_spx${R}`, cid, esimId: SP, to: '+12125550202', from: 'x', status: 'active', lastActivityAt: new Date(), expiresAt: new Date(Date.now() + 3600e3) })
    const p2 = await B.pickEsim({ cid, to: '+12125550202', campaignId: cp }, c)
    ok(!p2 || p2._id !== SP, 'campaign text to a number already in a session does NOT go out on the used-up eSIM', `picked ${p2?._id} (campaignSent stays >=500 and grows)`)
    // session reply (pinned) still uses it
    const p3 = await B.pickEsim({ cid, to: '+12125550202', sessionId: `s_spx${R}` }, c)
    ok(p3 && p3._id === SP, 'session reply still goes out on the used-up eSIM', p3?._id)

    // 3. Spenza route: budget ignored.
    await B.setRoute('spenza'); const cs = await B.cfg()
    ok(!(await B.spentLines(cs)).length, 'spenza route: no used-up lines reported')
    await B.setRoute('phones'); c = await B.cfg()

    // 4. Fresh line present → campaign goes to the fresh line, alert says fresh line(s) sending.
    await C('bsEsims').insertOne(line(FR, { campaignSent: 10 }))
    const p4 = await B.pickEsim({ cid, to: '+12125550203', campaignId: cp }, c)
    ok(p4 && [FR, TS].includes(p4._id) && p4._id !== SP, 'campaign text goes to a fresh line (service or test line), never the used-up one', p4?._id)
    alerts.length = 0; await C('bsConfig').updateOne({ _id: 'spentRemind' }, { $set: { at: new Date(Date.now() - 11 * 60e3) } }, { upsert: true })
    await B.spentRemind(c); ok(alerts.length === 1 && /2 fresh line\(s\) sending/.test(alerts[0]), 'reminder mentions the fresh lines (service + test line)', alerts.join(' | '))

    // 5. Concurrency: 5 parallel spendLine calls crossing the warn mark (200) → exactly one warning.
    await C('bsEsims').updateOne({ _id: FR }, { $set: { campaignSent: 197, warnedAt: null } }); alerts.length = 0
    const fr = await C('bsEsims').findOne({ _id: FR })
    await Promise.all([1, 2, 3, 4, 5].map(() => B.spendLine(fr, c)))
    ok(alerts.filter(a => a.includes('🔶')).length === 1 && (await C('bsEsims').findOne({ _id: FR })).campaignSent === 202, 'parallel spends: one 🔶 warning, counter exact', alerts.join(' | '))
    await C('bsEsims').deleteOne({ _id: FR })

    // 6. Reminder throttle doc missing (e.g. budget lowered so a line is over it without the 500 hit) → reminders never fire.
    await C('bsConfig').deleteOne({ _id: 'spentRemind' }); alerts.length = 0
    await B.spentRemind(c); ok(alerts.length === 1, 'reminder fires even when no previous reminder stamp exists', 'no reminder (updateOne without upsert on missing doc)')

    // 7. processOne: a waiting prepaid campaign text that would have passed its deadline during the wait is NOT dropped while a used-up eSIM awaits its swap.
    // Both SIMs are now used up (the test line carries campaigns too), so there is genuinely no sender and the text must wait.
    await C('bsEsims').updateOne({ _id: TS }, { $set: { campaignSent: 99999 } })
    await C('bsConfig').updateOne({ _id: 'state' }, { $unset: { outageSince: 1 }, $set: { reasons: [] } }, { upsert: true })
    await C('bsLocks').updateOne({ _id: 'worker' }, { $set: { until: new Date(0) } }, { upsert: true })
    await C('bsMessages').insertOne({ _id: `m_spx${R}`, cid, brand: 'Nomadly', to: '+12125550204', body: 'TEST_ hi', segments: 1, direction: 'out', status: 'queued', campaignId: cp, prepaid: true, attempts: 0, priority: 0, nextAt: new Date(Date.now() - 1000), expireAt: new Date(Date.now() + 30e3), history: [], createdAt: new Date() })
    // Waiting for 10 min already: the hold clock (run every minute) moves the deadline forward by the wait.
    await C('bsConfig').updateOne({ _id: 'spentHold' }, { $set: { at: new Date(Date.now() - 10 * 60e3) } }, { upsert: true }); await B.holdSpent(c)
    await B.expireStale(c)
    ok((await C('bsMessages').findOne({ _id: `m_spx${R}` })).status === 'queued', 'expireStale holds it')
    process.env.BULK_ESIM_WORKER = 'true'; await B.tick(); process.env.BULK_ESIM_WORKER = 'false'
    const after = await C('bsMessages').findOne({ _id: `m_spx${R}` })
    ok(after.status === 'queued', 'send loop (processOne) also holds it (not expired) while waiting for the swap', `status=${after.status} reason=${after.failureReason}`)

    // 8. After the swap: old line retired, waiting text resumes (its deadline was moved by the wait).
    await C('bsMessages').updateOne({ _id: `m_spx${R}` }, { $set: { status: 'queued', failureReason: null } })
    await C('bsEsims').updateOne({ _id: SP }, { $set: { status: 'retired' } }); await C('bsEsims').insertOne(line(FR, { campaignSent: 0 }))
    await B.expireStale(c)
    const sw = await C('bsMessages').findOne({ _id: `m_spx${R}` })
    ok(sw.status === 'queued', 'after the swap the waiting text is still queued (resumes on the new eSIM)', `status=${sw.status} (expireAt not shifted by the waiting time)`)
  } catch (err) { fail++; console.log('❌ crashed', err.stack) } finally {
    process.env.BULK_ESIM_WORKER = 'false'
    await C('bsEsims').deleteMany({ _id: { $in: [SP, FR, TS] } }); await C('bsGwDevices').deleteMany({ _id: { $in: DEVS } })
    for (const k of keep) await C('bsEsims').updateOne({ _id: k._id }, { $set: { status: k.status } })
    await B.setRoute(prevRoute).catch(() => {})
    await C('bsMessages').deleteMany({ cid }); await C('bsSessions').deleteMany({ cid }); await C('bsCustomers').deleteOne({ _id: cid })
    if (prevRemind) await C('bsConfig').replaceOne({ _id: 'spentRemind' }, prevRemind, { upsert: true }); else await C('bsConfig').deleteOne({ _id: 'spentRemind' })
    if (prevState) await C('bsConfig').replaceOne({ _id: 'state' }, prevState, { upsert: true })
    if (prevLock) await C('bsLocks').replaceOne({ _id: 'worker' }, prevLock, { upsert: true }); else await C('bsLocks').deleteOne({ _id: 'worker' })
    console.log(`\n${pass} passed, ${fail} failed`); await cli.close(); process.exit(fail ? 1 : 0)
  }
})()
