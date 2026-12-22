// Iter345: freshSenders (phone online + room today), holdSpent with offline/full fresh phone, spentRemind wording,
// pickEsim never uses an offline phone, ready() comingBack when the only phone is offline.
// Run: cd /app/js && node tests/test_bulk_fresh_senders_iter345.js
process.env.BULK_ESIM_WORKER = 'false'
require('dotenv').config({ path: require('path').join(__dirname, '../../backend/.env') })
const { MongoClient } = require('mongodb')
const B = require('../bulk-esim/core')
const { t } = require('../bulk-esim/i18n')
let pass = 0, fail = 0
const ok = (c, m, x = '') => { c ? pass++ : fail++; console.log(`${c ? '✅' : '❌'} ${m}${c ? '' : ` — ${x}`}`) }
;(async () => {
  const cli = await MongoClient.connect(process.env.MONGO_URL), db = cli.db(process.env.DB_NAME), alerts = []
  await B.init({ db, log: () => {}, notifyAdmin: (x) => alerts.push(String(x)) })
  const C = (n) => db.collection(n), R = String(1000 + Math.floor(Math.random() * 8999))
  const A = `ESIM-FSA-${R}`, Bx = `ESIM-FSB-${R}`, devA = `TEST_fsA${R}`, devB = `TEST_fsB${R}`, cp = `cp_fs${R}`, cid = `Nomadly:TEST_fs${R}`
  const prevRoute = (await C('bsConfig').findOne({ _id: 'route' }))?.value || 'spenza'
  const prevRemind = await C('bsConfig').findOne({ _id: 'spentRemind' }), prevHold = await C('bsConfig').findOne({ _id: 'spentHold' })
  const keep = await C('bsEsims').find({ status: { $in: ['available', 'in_use', 'active', 'allocated'] } }).project({ _id: 1, status: 1 }).toArray()
  const keepDev = await C('bsGwDevices').find({ approved: true, removed: { $ne: true } }).project({ _id: 1, lastSeen: 1 }).toArray()
  const ago = (m) => new Date(Date.now() - m * 60e3)
  const line = (id, iccid, msisdn, n, extra = {}) => C('bsEsims').insertOne({ _id: id, role: 'service', status: 'available', health: 'healthy', msisdn, account: B.gateway.ID, iccid, replacedBy: null, campaignSent: n, stats: { submitted: 0 }, createdAt: ago(60 * 24 * 60), activationDate: ago(60 * 24 * 60), ...extra })
  const dev = (id, x = {}) => C('bsGwDevices').updateOne({ _id: id }, { $set: { name: id, approved: true, paused: false, removed: false, lastSeen: new Date(), ...x } }, { upsert: true })
  const ids = async (c) => (await B.freshSenders(c)).map(e => e._id)
  const dailyIds = []
  try {
    if (keep.length) await C('bsEsims').updateMany({ _id: { $in: keep.map(k => k._id) } }, { $set: { status: 'fs_parked' } })
    await B.setRoute('phones'); await B.setConfig({ phoneLineBudget: 500, phoneLineWarnAt: 400, spentRemind: true }, 'test'); let c = await B.cfg()
    const dk = new Date(Date.now() - (c.resetHourUtc || 0) * 3600e3).toISOString().slice(0, 10)
    await dev(devA); await dev(devB)
    await line(A, `gw-${devA}-1`, `+1629355${R}`, 500, { spentAt: ago(30) })
    await line(Bx, `gw-${devB}-2`, `+1615355${R}`, 5)
    await C('bsMessages').insertOne({ _id: `m_fs${R}`, cid, to: '+12125550311', direction: 'out', status: 'queued', campaignId: cp, prepaid: true, expireAt: new Date(Date.now() + 60 * 60e3), createdAt: new Date() })

    // 1. freshSenders
    ok(JSON.stringify(await ids(c)) === JSON.stringify([Bx]), 'freshSenders: only fresh line on online phone B', JSON.stringify(await ids(c)))
    const cases = [['offline (lastSeen 4 min ago)', { lastSeen: ago(4) }], ['paused', { paused: true }], ['removed', { removed: true }], ['not approved', { approved: false }], ['never seen', { lastSeen: null }]]
    for (const [nm, x] of cases) { await dev(devB, x); ok(!(await ids(c)).length, `freshSenders: phone B ${nm} → 0`); await dev(devB) }
    await dev(devB, { lastSeen: ago(2.5) }); ok((await ids(c)).includes(Bx), 'freshSenders: lastSeen 2.5 min → still online'); await dev(devB)
    // Phone B full for today (phoneDeviceDailyLimit) via another line on the same phone
    const Bx2 = `ESIM-FSC-${R}`; await line(Bx2, `gw-${devB}-3`, `+1615356${R}`, 0, { status: 'retired' })
    await C('bsEsimDaily').updateOne({ _id: `${Bx2}:${dk}` }, { $set: { n: c.phoneDeviceDailyLimit } }, { upsert: true }); dailyIds.push(`${Bx2}:${dk}`)
    ok(!(await ids(c)).length, 'freshSenders: phone B at phoneDeviceDailyLimit → 0')
    await C('bsEsimDaily').deleteOne({ _id: `${Bx2}:${dk}` })
    // Line B full today (line cap)
    const cap = c.esimDailyLimit
    await C('bsEsimDaily').updateOne({ _id: `${Bx}:${dk}` }, { $set: { n: cap } }, { upsert: true }); dailyIds.push(`${Bx}:${dk}`)
    ok(!(await ids(c)).length, `freshSenders: line B at its daily cap (${cap}) → 0`)
    await C('bsEsimDaily').updateOne({ _id: `${Bx}:${dk}` }, { $set: { n: cap - 1 } })
    ok((await ids(c)).includes(Bx), 'freshSenders: line B one under cap → counts')
    await C('bsEsimDaily').deleteOne({ _id: `${Bx}:${dk}` })
    await C('bsEsims').updateOne({ _id: Bx }, { $set: { health: 'failing' } }); ok(!(await ids(c)).length, 'freshSenders: unhealthy line → 0'); await C('bsEsims').updateOne({ _id: Bx }, { $set: { health: 'healthy' } })
    await C('bsEsims').updateOne({ _id: Bx }, { $set: { campaignSent: 500 } }); ok(!(await ids(c)).length, 'freshSenders: used-up line → 0'); await C('bsEsims').updateOne({ _id: Bx }, { $set: { campaignSent: 5 } })

    // 2. holdSpent
    const exp = async () => +(await C('bsMessages').findOne({ _id: `m_fs${R}` })).expireAt
    await C('bsConfig').updateOne({ _id: 'spentHold' }, { $set: { at: ago(5) } }, { upsert: true })
    let e0 = await exp(); await B.holdSpent(c)
    ok(await exp() === e0 && !(await C('bsConfig').findOne({ _id: 'spentHold' }))?.at, 'holdSpent: phone B online+fresh → no shift, clock cleared')
    await dev(devB, { lastSeen: ago(10) }); await B.holdSpent(c); await C('bsConfig').updateOne({ _id: 'spentHold' }, { $set: { at: ago(5) } }); e0 = await exp(); await B.holdSpent(c)
    ok(await exp() - e0 >= 4.9 * 60e3, 'holdSpent: only fresh phone offline → deadlines shift', `${await exp() - e0}`)
    await dev(devB); await B.holdSpent(c)
    ok(!(await C('bsConfig').findOne({ _id: 'spentHold' }))?.at, 'holdSpent: phone back → hold clock cleared')
    await C('bsEsimDaily').updateOne({ _id: `${Bx2}:${dk}` }, { $set: { n: c.phoneDeviceDailyLimit } }, { upsert: true })
    await B.holdSpent(c); await C('bsConfig').updateOne({ _id: 'spentHold' }, { $set: { at: ago(3) } }); e0 = await exp(); await B.holdSpent(c)
    ok(await exp() - e0 >= 2.9 * 60e3, 'holdSpent: fresh phone full for today → deadlines shift', `${await exp() - e0}`)
    // a non-campaign / non-prepaid queued text is not shifted
    await C('bsEsimDaily').deleteOne({ _id: `${Bx2}:${dk}` }); await B.holdSpent(c)

    // 3. spentRemind wording
    await C('bsConfig').deleteOne({ _id: 'spentRemind' }); alerts.length = 0
    await B.spentRemind(c); ok(alerts.length === 1 && /1 fresh line\(s\) sending/.test(alerts[0]), 'spentRemind: fresh phone online → "1 fresh line(s) sending"', alerts.join(' | '))
    await dev(devB, { lastSeen: ago(10) }); await C('bsConfig').updateOne({ _id: 'spentRemind' }, { $set: { at: ago(11) } }); alerts.length = 0
    await B.spentRemind(c); ok(alerts.length === 1 && /no fresh line can send now \(used up, phone offline or full for today\) — campaigns are on hold/.test(alerts[0]), 'spentRemind: fresh phone offline → "on hold" wording', alerts.join(' | '))

    // 4. pickEsim never uses an offline phone
    let p = await B.pickEsim({ cid, to: '+12125550312', campaignId: cp }, c); ok(!p, 'pickEsim: campaign text with fresh phone offline → none (waits)', p?._id)
    p = await B.pickEsim({ cid, to: '+12125550316' }, c); ok(p && p._id === A, 'pickEsim: single text, phone B offline → used-up line A on online phone', p?._id)
    await dev(devA, { lastSeen: ago(10) })
    p = await B.pickEsim({ cid, to: '+12125550313' }, c); ok(!p, 'pickEsim: single text, all phones offline → none', p?._id)
    await dev(devB); p = await B.pickEsim({ cid, to: '+12125550314', campaignId: cp }, c); ok(p && p._id === Bx, 'pickEsim: phone B back → campaign goes to B', p?._id)
    p = await B.pickEsim({ cid, to: '+12125550315' }, c); ok(p && p._id === Bx, 'pickEsim: single text skips line on offline phone A', p?._id)
    await dev(devA)

    // 5. ready(): only phone offline → comingBack
    await C('bsEsims').updateOne({ _id: A }, { $set: { status: 'fs_parked' } }) // one phone, one line
    let r = await B.ready(); ok(r.send === true && !r.comingBack, 'ready: phone B online → send=true', JSON.stringify(r))
    const others = keepDev.filter(d => ![devA, devB].includes(d._id)).map(d => d._id)
    await dev(devB, { lastSeen: ago(10) })
    r = await B.ready(); ok(r.send === false && r.one === false && r.comingBack === true, 'ready: only phone offline → send=false, comingBack=true', JSON.stringify(r) + ` otherApproved=${others.length}`)
    ok(/briefly offline/.test(t('en', 'coming_soon')) && /few minutes/.test(t('en', 'coming_soon')), 'i18n coming_soon text', t('en', 'coming_soon'))
    await dev(devB); r = await B.ready(); ok(r.send === true && !r.comingBack, 'ready: phone back → send=true', JSON.stringify(r))
    await dev(devB, { paused: true }); r = await B.ready(); ok(r.send === false, 'ready: phone paused → send=false', JSON.stringify(r)); await dev(devB)
  } catch (err) { fail++; console.log('❌ crashed', err.stack) } finally {
    await B.setConfig({ spentRemind: true, phoneLineBudget: 250, phoneLineWarnAt: 200 }, 'test').catch(() => {})
    await C('bsEsims').deleteMany({ _id: { $in: [A, Bx, `ESIM-FSC-${R}`] } }); await C('bsGwDevices').deleteMany({ _id: { $in: [devA, devB] } })
    await C('bsEsimDaily').deleteMany({ _id: { $in: dailyIds } }); await C('bsMessages').deleteMany({ cid })
    for (const k of keep) await C('bsEsims').updateOne({ _id: k._id }, { $set: { status: k.status } })
    await B.setRoute(prevRoute).catch(() => {})
    if (prevHold) await C('bsConfig').replaceOne({ _id: 'spentHold' }, prevHold, { upsert: true }); else await C('bsConfig').deleteOne({ _id: 'spentHold' })
    if (prevRemind) await C('bsConfig').replaceOne({ _id: 'spentRemind' }, prevRemind, { upsert: true }); else await C('bsConfig').deleteOne({ _id: 'spentRemind' })
    console.log(`\n${pass} passed, ${fail} failed`); await cli.close(); process.exit(fail ? 1 : 0)
  }
})()
