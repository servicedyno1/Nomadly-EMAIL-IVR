// Phone eSIM lifetime budget: warn at 200, used up at 250 (campaigns stop on it, singles still go), reminders every
// 10 min until muted, queued campaign texts don't expire while waiting for the swap.
// Run: cd /app/js && node tests/test_bulk_spent_line.js
process.env.BULK_ESIM_WORKER = 'false'
require('dotenv').config({ path: require('path').join(__dirname, '../../backend/.env') })
const { MongoClient } = require('mongodb')
const B = require('../bulk-esim/core')
let pass = 0, fail = 0
const ok = (c, m, x = '') => { c ? pass++ : fail++; console.log(`${c ? '✅' : '❌'} ${m}${c ? '' : ` — ${x}`}`) }
;(async () => {
  const cli = await MongoClient.connect(process.env.MONGO_URL), db = cli.db(process.env.DB_NAME), alerts = []
  await B.init({ db, log: () => {}, notifyAdmin: (x) => alerts.push(String(x)) })
  const C = (n) => db.collection(n), R = String(1000 + Math.floor(Math.random() * 8999)), L = `ESIM-SP-${R}`, cp = `cp_sp${R}`
  const prevRoute = (await C('bsConfig').findOne({ _id: 'route' }))?.value || 'spenza'
  const prevRemind = await C('bsConfig').findOne({ _id: 'spentRemind' })
  const keep = await C('bsEsims').find({ account: B.gateway.ID, status: { $in: ['available', 'in_use', 'active', 'allocated'] } }).project({ _id: 1, status: 1 }).toArray()
  try {
    if (keep.length) await C('bsEsims').updateMany({ _id: { $in: keep.map(k => k._id) } }, { $set: { status: 'sp_parked' } })
    await B.setRoute('phones'); const c = await B.cfg()
    const devs = ['sp', `phone2${R}`]
    await C('bsGwDevices').insertMany(devs.map(d => ({ _id: d, name: d === 'sp' ? 'sp' : `Phone2-${R}`, approved: true, lastSeen: new Date(), lines: [] }))).catch(() => {})
    ok(c.phoneLineBudget === 250 && c.phoneLineWarnAt === 200 && c.spentRemindMin === 10, 'defaults: budget 250, warn 200, remind every 10 min')
    await C('bsEsims').insertOne({ _id: L, role: 'service', status: 'available', health: 'healthy', msisdn: `+1629243${R}`, account: B.gateway.ID, iccid: `gw-sp-${R}`, replacedBy: null, campaignSent: 198, stats: { submitted: 0 }, createdAt: new Date(), activationDate: new Date() })
    const e = await C('bsEsims').findOne({ _id: L })
    alerts.length = 0
    await B.spendLine(e, c); ok(!alerts.length, 'no alert at 199')
    await B.spendLine(e, c); ok(alerts.length === 1 && /200\/250/.test(alerts[0]) && alerts[0].includes(L), 'early warning at 200', alerts.join(' | '))
    await B.spendLine(e, c); ok(alerts.length === 1, 'warning sent only once')
    await C('bsEsims').updateOne({ _id: L }, { $set: { campaignSent: 249 } }); alerts.length = 0
    await C('bsMessages').insertOne({ _id: `m_sp${R}`, cid: `Nomadly:sp${R}`, to: '+12125550111', direction: 'out', status: 'queued', campaignId: cp, prepaid: true, expireAt: new Date(Date.now() - 60e3), createdAt: new Date() })
    await B.spendLine(e, c)
    const used = await C('bsEsims').findOne({ _id: L })
    ok(used.campaignSent === 250 && used.spentAt, 'used up at 250 (spentAt stamped)')
    ok(alerts.length === 1 && /Replace eSIM/.test(alerts[0]) && /1 campaign text\(s\) waiting/.test(alerts[0]) && /campaigns are on hold/.test(alerts[0]), 'admin alerted at 500 with the waiting count', alerts.join(' | '))

    // Campaign texts skip the used-up line; single texts still use it.
    const camp = await B.pickEsim({ cid: `Nomadly:sp${R}`, to: '+12125550112', campaignId: cp }, c)
    ok(!camp || camp._id !== L, 'campaign text does not go out on the used-up eSIM', camp?._id)
    const one = await B.pickEsim({ cid: `Nomadly:sp${R}`, to: '+12125550113' }, c)
    ok(one && one._id === L, 'single text still goes out on it', one?._id)

    // Queued campaign texts don't expire while waiting for the swap.
    await C('bsConfig').updateOne({ _id: 'spentHold' }, { $set: { at: new Date(Date.now() - 5 * 60e3) } }, { upsert: true })
    await B.holdSpent(c); await B.expireStale(c)
    const held = await C('bsMessages').findOne({ _id: `m_sp${R}` })
    ok(held.status === 'queued' && held.expireAt > new Date(), 'waiting campaign text deadline moves forward by the wait (not expired)', JSON.stringify(held))
    // Session to a used-up line: a campaign text waits instead of going out on it.
    await C('bsSessions').insertOne({ _id: `s_sp${R}`, cid: `Nomadly:sp${R}`, to: '+12125550114', esimId: L, status: 'active', lastActivityAt: new Date() })
    const sx = await B.pickEsim({ cid: `Nomadly:sp${R}`, to: '+12125550114', campaignId: cp }, c)
    ok(!sx || sx._id !== L, 'campaign text to a session on the used-up eSIM is not sent on it', sx?._id)
    await C('bsSessions').deleteOne({ _id: `s_sp${R}` })

    // Reminders: throttled to every 10 min, stop when muted.
    alerts.length = 0; await B.spentRemind(c); ok(!alerts.length, 'no reminder within 10 min of the last one')
    await C('bsConfig').updateOne({ _id: 'spentRemind' }, { $set: { at: new Date(Date.now() - 11 * 60e3) } })
    await B.spentRemind(c); ok(alerts.length === 1 && /⏰ Replace eSIM/.test(alerts[0]) && /bulkremind off/.test(alerts[0]), 'reminder after 10 min', alerts.join(' | '))
    await B.setConfig({ spentRemind: false }, 'test'); await C('bsConfig').updateOne({ _id: 'spentRemind' }, { $set: { at: new Date(Date.now() - 11 * 60e3) } }); alerts.length = 0
    await B.spentRemind(await B.cfg()); ok(!alerts.length, '/bulkremind off stops the reminders')
    await B.setConfig({ spentRemind: true }, 'test')

    // More phones: a fresh line on a second phone takes the campaign texts; nothing is held; the reminder says so.
    const F = `ESIM-SPF-${R}`
    await C('bsEsims').insertOne({ _id: F, role: 'service', status: 'available', health: 'healthy', msisdn: `+1615239${R}`, account: B.gateway.ID, iccid: `gw-phone2${R}-3`, replacedBy: null, campaignSent: 10, stats: { submitted: 0 }, createdAt: new Date(), activationDate: new Date() })
    const p2 = await B.pickEsim({ cid: `Nomadly:sp${R}`, to: '+12125550115', campaignId: cp }, c)
    ok(p2 && p2._id === F, 'campaign text goes to the fresh line on the second phone', p2?._id)
    await C('bsConfig').updateOne({ _id: 'spentHold' }, { $set: { at: new Date(Date.now() - 5 * 60e3) } }, { upsert: true })
    const before = (await C('bsMessages').findOne({ _id: `m_sp${R}` })).expireAt; await B.holdSpent(c)
    ok(+(await C('bsMessages').findOne({ _id: `m_sp${R}` })).expireAt === +before, 'deadlines are not held while another phone can send')
    await C('bsConfig').updateOne({ _id: 'spentRemind' }, { $set: { at: new Date(Date.now() - 11 * 60e3) } }); alerts.length = 0
    await B.spentRemind(c); ok(alerts.length === 1 && /1 fresh line\(s\) sending/.test(alerts[0]) && /on phone sp/.test(alerts[0]), 'reminder names the phone and counts fresh lines on other phones', alerts.join(' | '))

    // Lowered limit: a line already over it gets the 🛑 alert on the next minute pass (even without a reminder stamp).
    await C('bsEsims').updateOne({ _id: F }, { $set: { campaignSent: 230 } }); await C('bsConfig').deleteOne({ _id: 'spentRemind' }); alerts.length = 0
    await B.setConfig({ phoneLineBudget: 200 }, 'test'); await B.spentRemind(await B.cfg())
    ok(alerts.length === 1 && /🛑 Replace eSIM/.test(alerts[0]) && alerts[0].includes(F) && (await C('bsEsims').findOne({ _id: F })).spentAt, 'lowering the limit below a line\'s count alerts at once', alerts.join(' | '))
    await B.setConfig({ phoneLineBudget: 250 }, 'test')

    // Same phone slot, new number (new eSIM): the count starts again.
    await B.syncAccount([{ iccid: `gw-phone2${R}-3`, phoneNumber: `+1615777${R}`, status: 'ACTIVE' }, { iccid: `gw-sp-${R}`, phoneNumber: `+1629243${R}`, status: 'ACTIVE' }], B.gateway.ID, await B.cfg())
    const nw = await C('bsEsims').findOne({ _id: F })
    ok(nw.msisdn === `+1615777${R}` && nw.campaignSent === 0 && !nw.spentAt, 'new number in the same slot resets the count to 0', JSON.stringify({ m: nw.msisdn, n: nw.campaignSent, s: nw.spentAt }))
    // Phone offline / full for today: its line no longer counts as able to send → texts are held, reminder says on hold.
    await C('bsEsims').updateOne({ _id: F }, { $set: { campaignSent: 10 } })
    ok((await B.freshSenders(c)).some(x => x._id === F), 'fresh line on an online phone counts')
    await C('bsGwDevices').updateOne({ _id: `phone2${R}` }, { $set: { lastSeen: new Date(Date.now() - 10 * 60e3) } })
    ok(!(await B.freshSenders(c)).length, 'phone offline → its line does not count as able to send')
    const off = await B.pickEsim({ cid: `Nomadly:sp${R}`, to: '+12125550116', campaignId: cp }, c)
    ok(!off || off._id !== F, 'no campaign text is handed to the offline phone', off?._id)
    await C('bsConfig').updateOne({ _id: 'spentHold' }, { $set: { at: new Date(Date.now() - 5 * 60e3) } }, { upsert: true })
    const b2 = (await C('bsMessages').findOne({ _id: `m_sp${R}` })).expireAt; await B.holdSpent(c)
    ok(+(await C('bsMessages').findOne({ _id: `m_sp${R}` })).expireAt > +b2, 'deadlines are held while the only fresh phone is offline')
    await C('bsGwDevices').updateOne({ _id: `phone2${R}` }, { $set: { lastSeen: new Date() } })
    const dk = new Date(Date.now() - (c.resetHourUtc || 0) * 3600e3).toISOString().slice(0, 10)
    await C('bsEsimDaily').insertOne({ _id: `${F}:${dk}`, esimId: F, day: dk, n: 500 })
    ok(!(await B.freshSenders(c)).some(x => x._id === F), 'line full for today does not count as able to send')
    await C('bsEsimDaily').deleteMany({ esimId: F })
    await C('bsEsims').deleteOne({ _id: F })

    // Customer view: the only phone offline → "coming back" message, not "sending".
    await C('bsEsims').updateOne({ _id: L }, { $set: { status: 'available' } })
    await C('bsGwDevices').updateOne({ _id: 'sp' }, { $set: { lastSeen: new Date(Date.now() - 10 * 60e3) } })
    const rd = await B.ready()
    ok(!rd.send && rd.comingBack, 'phone offline / no internet → customers are told it is coming back shortly', JSON.stringify(rd))
    await C('bsGwDevices').updateOne({ _id: 'sp' }, { $set: { lastSeen: new Date() } })
    await C('bsEsims').updateOne({ _id: L }, { $set: { campaignSent: 10, spentAt: null } }) // under budget again (the online/offline variable is what's under test here)
    ok((await B.ready()).send, 'phone back online → sending is offered again')

    // Swapped out (retired) → no more reminders, texts can expire again.
    await C('bsEsims').updateOne({ _id: L }, { $set: { status: 'replaced' } }); await C('bsConfig').updateOne({ _id: 'spentRemind' }, { $set: { at: new Date(Date.now() - 11 * 60e3) } }); alerts.length = 0
    await B.spentRemind(await B.cfg()); ok(!alerts.length, 'no reminder once the eSIM is swapped out')
  } catch (err) { fail++; console.log('❌ crashed', err.stack) } finally {
    await B.setConfig({ spentRemind: true, phoneLineBudget: 250 }, 'test').catch(() => {}); await C('bsEsims').deleteMany({ _id: `ESIM-SPF-${R}` })
    for (const k of keep) await C('bsEsims').updateOne({ _id: k._id }, { $set: { status: k.status } })
    await B.setRoute(prevRoute).catch(() => {})
    await C('bsEsims').deleteMany({ _id: L }); await C('bsGwDevices').deleteMany({ _id: { $in: ['sp', `phone2${R}`] } }); await C('bsMessages').deleteMany({ cid: `Nomadly:sp${R}` })
    await C('bsConfig').deleteOne({ _id: 'spentHold' }); if (prevRemind) await C('bsConfig').replaceOne({ _id: 'spentRemind' }, prevRemind); else await C('bsConfig').deleteOne({ _id: 'spentRemind' })
    console.log(`\n${pass} passed, ${fail} failed`); await cli.close(); process.exit(fail ? 1 : 0)
  }
})()
