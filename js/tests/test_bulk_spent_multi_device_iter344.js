// Iter344: phone eSIM budget with more phones, number-change reset, lowered limit, reminder throttle w/o doc, /bulkhelp.
// Run: cd /app/js && node tests/test_bulk_spent_multi_device_iter344.js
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
  const A = `ESIM-MDA-${R}`, Bx = `ESIM-MDB-${R}`, T = `ESIM-MDT-${R}`, devA = `devA${R}`, devB = `devB${R}`, cp = `cp_md${R}`, cid = `Nomadly:md${R}`
  const prevRoute = (await C('bsConfig').findOne({ _id: 'route' }))?.value || 'spenza'
  const prevRemind = await C('bsConfig').findOne({ _id: 'spentRemind' }), prevHold = await C('bsConfig').findOne({ _id: 'spentHold' })
  const keep = await C('bsEsims').find({ account: B.gateway.ID, status: { $in: ['available', 'in_use', 'active', 'allocated'] } }).project({ _id: 1, status: 1 }).toArray()
  const line = (id, iccid, msisdn, n, extra = {}) => C('bsEsims').insertOne({ _id: id, role: 'service', status: 'available', health: 'healthy', msisdn, account: B.gateway.ID, iccid, replacedBy: null, campaignSent: n, stats: { submitted: 0 }, createdAt: new Date(), activationDate: new Date(), ...extra })
  const ago = (m) => new Date(Date.now() - m * 60e3)
  try {
    if (keep.length) await C('bsEsims').updateMany({ _id: { $in: keep.map(k => k._id) } }, { $set: { status: 'md_parked' } })
    await B.setRoute('phones'); await B.setConfig({ phoneLineBudget: 500, phoneLineWarnAt: 400, spentRemind: true }, 'test'); let c = await B.cfg()
    await C('bsGwDevices').insertMany([{ _id: devA, name: `TEST_PhoneA${R}`, approved: true, lastSeen: new Date() }, { _id: devB, name: `TEST_PhoneB${R}`, approved: true, lastSeen: new Date() }])
    await line(A, `gw-${devA}-1`, `+1629244${R}`, 500, { spentAt: ago(30), warnedAt: ago(60) })
    await line(Bx, `gw-${devB}-2`, `+1615240${R}`, 5)
    await C('bsMessages').insertOne({ _id: `m_md${R}`, cid, to: '+12125550211', direction: 'out', status: 'queued', campaignId: cp, prepaid: true, expireAt: new Date(Date.now() + 60 * 60e3), createdAt: new Date() })

    // 1. Multi-device routing + hold
    const p = await B.pickEsim({ cid, to: '+12125550212', campaignId: cp }, c)
    ok(p && p._id === Bx, 'campaign text goes to fresh line on phone B', p?._id)
    const s1 = await B.pickEsim({ cid, to: '+12125550213' }, c)
    ok(s1 && [A, Bx].includes(s1._id), 'single text may still use either line', s1?._id)
    await C('bsConfig').updateOne({ _id: 'spentHold' }, { $set: { at: ago(5) } }, { upsert: true })
    const exp0 = (await C('bsMessages').findOne({ _id: `m_md${R}` })).expireAt; await B.holdSpent(c)
    ok(+(await C('bsMessages').findOne({ _id: `m_md${R}` })).expireAt === +exp0, 'holdSpent does not shift deadlines while phone B is fresh')
    ok(!(await C('bsConfig').findOne({ _id: 'spentHold' }))?.at, 'hold clock cleared while a fresh line exists')
    // Fresh line unhealthy → hold resumes
    await C('bsEsims').updateOne({ _id: Bx }, { $set: { health: 'failing' } })
    await B.holdSpent(c); await C('bsConfig').updateOne({ _id: 'spentHold' }, { $set: { at: ago(5) } }); await B.holdSpent(c)
    const exp1 = (await C('bsMessages').findOne({ _id: `m_md${R}` })).expireAt
    ok(exp1 - exp0 >= 4.9 * 60e3, 'unhealthy fresh line does not count → deadlines shift', `${exp1 - exp0}`)
    await C('bsEsims').updateOne({ _id: Bx }, { $set: { health: 'healthy' } }); await C('bsConfig').deleteOne({ _id: 'spentHold' })

    // 2. Reminder wording + throttle with missing doc
    await C('bsConfig').deleteOne({ _id: 'spentRemind' }); alerts.length = 0
    await B.spentRemind(c)
    ok(alerts.length === 1 && /⏰ Replace eSIM/.test(alerts[0]) && alerts[0].includes(`on phone TEST_PhoneA${R}`) && /1 fresh line\(s\) sending/.test(alerts[0]), 'reminder w/o bsConfig doc: sent, names phone A, 1 fresh line', alerts.join(' | '))
    ok(!!(await C('bsConfig').findOne({ _id: 'spentRemind' }))?.at, 'reminder doc upserted with at')
    alerts.length = 0; await B.spentRemind(c); await Promise.all([B.spentRemind(c), B.spentRemind(c)])
    ok(!alerts.length, 'throttled: no repeat within 10 min (incl. concurrent calls)', alerts.join(' | '))
    await C('bsConfig').updateOne({ _id: 'spentRemind' }, { $set: { at: ago(11) } }); alerts.length = 0
    await Promise.all([B.spentRemind(c), B.spentRemind(c), B.spentRemind(c)])
    ok(alerts.length === 1, 'after 10 min exactly one reminder even with concurrent passes', `${alerts.length}`)
    await C('bsGwDevices').deleteOne({ _id: devA }); await C('bsConfig').updateOne({ _id: 'spentRemind' }, { $set: { at: ago(11) } }); alerts.length = 0
    await B.spentRemind(c); ok(alerts.length === 1 && alerts[0].includes(`on phone ${devA}`), 'unnamed phone falls back to device id', alerts.join(' | '))
    await C('bsGwDevices').insertOne({ _id: devA, name: `TEST_PhoneA${R}`, approved: true, lastSeen: new Date() })
    await B.setConfig({ spentRemind: false }, 'test'); c = await B.cfg(); await C('bsConfig').deleteOne({ _id: 'spentRemind' }); alerts.length = 0
    await B.spentRemind(c); ok(!alerts.length, '/bulkremind off: no reminder even with doc missing')
    await B.setConfig({ spentRemind: true }, 'test'); c = await B.cfg()

    // 3. Warning once (>=), per eSIM
    await C('bsEsims').updateOne({ _id: Bx }, { $set: { campaignSent: 398 } }); alerts.length = 0
    let eb = await C('bsEsims').findOne({ _id: Bx }); await B.spendLine(eb, c); ok(!alerts.length, 'no warn at 399')
    await B.setConfig({ phoneLineWarnAt: 350 }, 'test'); c = await B.cfg()
    await B.spendLine(eb, c); ok(alerts.length === 1 && /🔶/.test(alerts[0]) && /400\/500/.test(alerts[0]) && alerts[0].includes(`on phone TEST_PhoneB${R}`), 'lowered warnAt: warn via >= crossing (names phone B)', alerts.join(' | '))
    await B.spendLine(eb, c); await B.spendLine(eb, c); ok(alerts.length === 1, 'warn only once per eSIM')
    await B.setConfig({ phoneLineWarnAt: 400 }, 'test'); c = await B.cfg()

    // 4. Lowered limit below count, spentRemind doc missing, minute loop pass
    await C('bsConfig').deleteOne({ _id: 'spentRemind' }); alerts.length = 0
    await B.setConfig({ phoneLineBudget: 300 }, 'test'); c = await B.cfg()
    await B.spentRemind(c)
    const lb = await C('bsEsims').findOne({ _id: Bx })
    ok(alerts.length === 1 && /🛑 Replace eSIM/.test(alerts[0]) && alerts[0].includes(Bx) && lb.spentAt, 'lowered limit → 🛑 at once, spentAt stamped', alerts.join(' | '))
    ok(/no fresh line can send now \(used up, phone offline or full for today\) — campaigns are on hold/.test(alerts[0] || ''), 'both phones used up → "on hold" wording', alerts[0])
    alerts.length = 0; await B.spentRemind(c); ok(!alerts.length, 'next pass is throttled (no duplicate 🛑)', alerts.join(' | '))
    await B.setConfig({ spentRemind: false }, 'test'); await C('bsEsims').updateOne({ _id: Bx }, { $set: { spentAt: null } }); alerts.length = 0
    await B.spentRemind(await B.cfg()); ok(alerts.length === 1 && /🛑/.test(alerts[0]), 'lowered limit still alerts once with reminders off', alerts.join(' | '))
    await B.setConfig({ spentRemind: true, phoneLineBudget: 500 }, 'test'); c = await B.cfg()
    // Limit raised back, then reached again: should alert 🛑 again?
    await C('bsEsims').updateOne({ _id: Bx }, { $set: { campaignSent: 499 } }); await C('bsConfig').updateOne({ _id: 'spentRemind' }, { $set: { at: new Date() } }, { upsert: true }); alerts.length = 0
    await B.holdSpent(c) // minute loop clears the stale mark once the limit is raised
    eb = await C('bsEsims').findOne({ _id: Bx }); await B.spendLine(eb, c)
    ok(alerts.some(a => /🛑/.test(a) && a.includes(Bx)), 'limit raised then reached again → 🛑 alert again (stale spentAt)', `alerts=${alerts.length} spentAt=${eb.spentAt}`)

    // 5. syncAccount number change
    await C('bsEsims').updateOne({ _id: Bx }, { $set: { campaignSent: 450, warnedAt: new Date(), spentAt: new Date() } }); alerts.length = 0
    const sims = (bNum, aNum) => [{ iccid: `gw-${devA}-1`, phoneNumber: aNum, status: 'ACTIVE' }, { iccid: `gw-${devB}-2`, phoneNumber: bNum, status: 'ACTIVE' }]
    await B.syncAccount(sims(`+1615240${R}`, `+1629244${R}`), B.gateway.ID, c)
    let rb = await C('bsEsims').findOne({ _id: Bx }), ra = await C('bsEsims').findOne({ _id: A })
    ok(rb.campaignSent === 450 && ra.campaignSent === 500 && !alerts.some(a => /🔢/.test(a)), 'same number → count kept, no 🔢 alert')
    await B.syncAccount(sims(`+1615888${R}`, `+1629244${R}`), B.gateway.ID, c)
    rb = await C('bsEsims').findOne({ _id: Bx }); ra = await C('bsEsims').findOne({ _id: A })
    ok(rb.msisdn === `+1615888${R}` && rb.campaignSent === 0 && rb.spentAt === null && rb.warnedAt === null && rb.prevMsisdn === `+1615240${R}`, 'new number in phone B slot → reset 0, spentAt/warnedAt null', JSON.stringify({ m: rb.msisdn, n: rb.campaignSent, s: rb.spentAt, w: rb.warnedAt }))
    ok(ra.campaignSent === 500, 'phone A line untouched')
    ok(alerts.some(a => /🔢/.test(a) && /starts again at 0\/500/.test(a) && a.includes(Bx)), '🔢 alert says count restarts', alerts.join(' | '))
    // Tester line wording: the test line sends campaigns too now, so a new number resets its budget just like a service line.
    await line(T, `gw-${devB}-9`, `+1615241${R}`, 7, { role: 'tester' }); alerts.length = 0
    await B.syncAccount([...sims(`+1615888${R}`, `+1629244${R}`), { iccid: `gw-${devB}-9`, phoneNumber: `+1615999${R}`, status: 'ACTIVE' }], B.gateway.ID, c)
    const tA = alerts.find(a => a.includes(T)) || ''
    ok(/\(test line\)/.test(tA) && /starts again at 0\/500/.test(tA), 'tester number change: "(test line)" and budget reset wording', tA)
    // Fresh B after reset → campaigns go to B again
    const p3 = await B.pickEsim({ cid, to: '+12125550219', campaignId: cp }, c)
    ok(p3 && p3._id === Bx, 'after reset, phone B takes campaign texts again', p3?._id)
  } catch (err) { fail++; console.log('❌ crashed', err.stack) } finally {
    await B.setConfig({ spentRemind: true, phoneLineBudget: 250, phoneLineWarnAt: 200 }, 'test').catch(() => {})
    await C('bsEsims').deleteMany({ _id: { $in: [A, Bx, T] } }); await C('bsGwDevices').deleteMany({ _id: { $in: [devA, devB] } })
    await C('bsMessages').deleteMany({ cid })
    for (const k of keep) await C('bsEsims').updateOne({ _id: k._id }, { $set: { status: k.status } })
    await B.setRoute(prevRoute).catch(() => {})
    if (prevHold) await C('bsConfig').replaceOne({ _id: 'spentHold' }, prevHold, { upsert: true }); else await C('bsConfig').deleteOne({ _id: 'spentHold' })
    if (prevRemind) await C('bsConfig').replaceOne({ _id: 'spentRemind' }, prevRemind, { upsert: true }); else await C('bsConfig').deleteOne({ _id: 'spentRemind' })
    console.log(`\n${pass} passed, ${fail} failed`); await cli.close(); process.exit(fail ? 1 : 0)
  }
})()
