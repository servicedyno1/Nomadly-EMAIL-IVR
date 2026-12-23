// SIM added/removed on a gateway phone: admin alert, removed line retired + test role handed on, two new lines check each other.
// Run: cd /app/js && node tests/test_bulk_phone_sim_change.js
process.env.WEB_CLOUDIVR_DRY_RUN = 'true'; process.env.BULK_ESIM_WORKER = 'false'; process.env.BULK_ESIM_FAKE_CHECKS = 'manual'
require('dotenv').config({ path: require('path').join(__dirname, '../../backend/.env') })
const { MongoClient } = require('mongodb')
const B = require('../bulk-esim/core')
let pass = 0, fail = 0
const t = (ok, name, extra = '') => { ok ? pass++ : fail++; console.log(`${ok ? '✅' : '❌'} ${name}${ok ? '' : ' ' + extra}`) }
const R = String(1000 + Math.floor(Math.random() * 8999)), A = `+1202555${R}`, Bn = `+1203555${R}`, Cn = `+1302555${R}`
;(async () => {
  const cli = await MongoClient.connect(process.env.MONGO_URL), db = cli.db(process.env.DB_NAME), alerts = []
  await B.init({ db, log: () => {}, notifyAdmin: (x) => alerts.push(x) }); delete process.env.BULK_ESIM_WORKER
  await B.setConfig({ birdCheckNumber: '' }, 'test') // these flows test SIM-to-SIM checks (Bird receiver off)
  const graceWas = (await B.cfg()).newSimGraceSec; await B.setConfig({ newSimGraceSec: 0 }, 'test') // these flows check a new SIM instantly
  const C = (n) => db.collection(n), G = B.gateway, since = (n) => alerts.slice(n).join('\n')
  const prevRoute = (await C('bsConfig').findOne({ _id: 'route' }))?.value || 'spenza'
  const hb = (tok, lines) => G.http.heartbeat({ headers: { authorization: `Bearer ${tok}` }, body: { lines, appVersion: '1.7', versionCode: 8 } })
  let dev
  try {
    await B.setRoute('phones')
    const reg = await G.http.register({ body: { hwId: `simchg${R}${Date.now()}`, model: 'Pixel 7' } }); dev = reg.body.deviceId
    await G.setDevice(dev, { approved: true })
    const L1 = { subId: 3, slot: 0, number: A, carrier: 'vodafone NL' }, L2 = { subId: 2, slot: 1, number: Bn, carrier: 'vodafone NL Wi-Fi Calling' }, L3 = { subId: 4, slot: 0, number: Cn, carrier: 'US Mobile Wi-Fi Calling' }
    let n = alerts.length
    await hb(reg.body.token, [L1, L2]); await B.syncInventory(G.ID)
    t(!/SIM change/.test(since(n)), 'first report of a phone: no SIM-change alert', since(n))
    const E = C('bsEsims'), line = (num) => E.findOne({ msisdn: num, iccid: new RegExp(`^gw-${dev}-`) })
    await E.updateOne({ _id: (await line(A))._id }, { $set: { role: 'tester', status: 'available', health: 'healthy' } })
    await E.updateOne({ _id: (await line(Bn))._id }, { $set: { role: 'service', status: 'testing', health: 'healthy' } })

    // SIM 1 swapped for a new eSIM
    n = alerts.length
    const r1 = await hb(reg.body.token, [L3, L2])
    const a = since(n)
    t(r1.body.selfTest === true && /two-way SIM test/.test(a), 'SIM added → phone told to run the two-way SIM test now', JSON.stringify(r1.body))
    t(/SIM change/.test(a) && a.includes(`➕ Added: SIM 1 ${Cn} — US Mobile Wi-Fi Calling`) && a.includes(`➖ Removed: SIM 1 ${A} — vodafone NL`), 'alert names added + removed SIM with slot, number and carrier', a)
    n = alerts.length; const r2 = await hb(reg.body.token, [L3, L2])
    t(!/SIM change/.test(since(n)) && !r2.body.selfTest, 'same SIMs again: no repeat alert, no new SIM test')
    n = alerts.length; await hb(reg.body.token, []); await hb(reg.body.token, [L3, L2])
    t(!/SIM change/.test(since(n)), 'empty report (reboot) then same SIMs: no alert', since(n))

    await B.checkNewLines()
    const nw = await line(Cn)
    t(nw && nw.status === 'testing', 'new SIM becomes a line under test right away (no wait for the 5-min sync)')
    t(!!(await C('bsTests').findOne({ esimId: nw._id, type: 'check', kind: 'pre_use', result: 'pending' })), 'its delivery check starts immediately', JSON.stringify(await C('bsTests').find({ esimId: nw._id }).toArray()))
    t((await line(A)).status === 'available' && (await line(A)).simGoneAt, 'removed SIM: first sync only marks it missing')
    await E.updateOne({ msisdn: A, iccid: new RegExp(`^gw-${dev}-`) }, { $set: { simGoneAt: new Date(Date.now() - 6 * 60000) } })
    n = alerts.length; await B.syncInventory(G.ID)
    const old = await line(A), b2 = await line(Bn), c3 = await line(Cn)
    t(old.status === 'retired' && old.role === 'service' && old.wasTester, 'still missing on the next sync → retired', JSON.stringify({ s: old.status, r: old.role }))
    t([b2, c3].filter(x => x.role === 'tester').length === 1, 'test role handed to a remaining line', JSON.stringify([b2.role, c3.role]))
    t(/no longer in the phone — line retired/.test(since(n)) && /is now the test line/.test(since(n)), 'admin told: retired + new test line', since(n))

    // Two lines under test check each other instead of joining unchecked
    await E.updateMany({ _id: { $in: [b2._id, c3._id] } }, { $set: { status: 'testing', health: 'healthy' } })
    const r = await B.preUse({ ...c3, status: 'testing' }, await B.cfg())
    const test = await C('bsTests').findOne({ esimId: c3._id, kind: 'pre_use', result: 'pending' })
    t(r === 'pending' && test && test.peer === b2._id, 'only other line still under test → real check against it, not "unchecked"', JSON.stringify({ r, peer: test?.peer }))
    t((await line(Cn)).status === 'testing', 'line stays out of the pool until the check passes')

    // Test line replaced by the health check (SIM gone → check fails) also hands its role on
    const tl = [b2, c3].find(x => x.role === 'tester'), other = [b2, c3].find(x => x.role !== 'tester')
    await E.updateOne({ _id: other._id }, { $set: { status: 'available', health: 'healthy' } })
    n = alerts.length; await B.replaceEsim(tl._id, 'test', 'test')
    t((await E.findOne({ _id: other._id })).role === 'tester' && /is now the test line/.test(since(n)), 'replaced phone test line → remaining line becomes the test line', since(n))
    await E.updateOne({ _id: tl._id }, { $set: { status: 'testing' } })

    // SIM put back → line returns for a new check
    const la0 = await line(A)
    await C('bsTests').insertOne({ esimId: la0._id, type: 'check', kind: 'pre_use', result: 'passed', at: new Date(Date.now() - 3600e3) })
    await E.updateOne({ _id: la0._id }, { $set: { health: 'technically_failed' } })
    await E.updateMany({ msisdn: Bn, iccid: new RegExp(`^gw-${dev}-`) }, { $set: { status: 'available', health: 'healthy' } })
    n = alerts.length; await hb(reg.body.token, [L1, L2]); await B.checkNewLines()
    t((await line(A)).status === 'testing' && /SIM is in the phone again/.test(since(n)), 'SIM put back → line re-checked before use', since(n))
    t(!!(await C('bsTests').findOne({ esimId: la0._id, kind: 'pre_use', result: 'pending' })) && !(await C('bsTests').findOne({ esimId: la0._id, kind: 'pre_use', result: 'passed' })), 'returned line gets a fresh check at once — old pass and old "technically failed" are not reused', JSON.stringify(await C('bsTests').find({ esimId: la0._id }).toArray()))
    // Line replaced because its SIM was missing → SIM back: new check at once (no 2-day rest)
    const la = await line(A); await E.updateOne({ _id: la._id }, { $set: { status: 'replaced', note: 'auto: technically failed', updatedAt: new Date() } })
    n = alerts.length; await hb(reg.body.token, [L3, L2]); await hb(reg.body.token, [L1, L2]); await B.checkNewLines()
    const back = await E.findOne({ msisdn: A, iccid: new RegExp(`^gw-${dev}-`), status: { $ne: 'replaced' } })
    t(back && back.status === 'testing' && /starting it now/.test(since(n)), 'SIM back after "technically failed" replace → new line under test immediately, no rest', JSON.stringify(back))
    await E.updateOne({ _id: back._id }, { $set: { status: 'replaced', note: 'auto: undelivered', updatedAt: new Date() } })
    await hb(reg.body.token, [L3, L2]); await hb(reg.body.token, [L1, L2]); await B.checkNewLines()
    const again = await E.findOne({ msisdn: A, iccid: new RegExp(`^gw-${dev}-`), status: { $ne: 'replaced' } })
    t(again && again.status === 'testing', 'phone line replaced for a delivery problem comes back at once for a new check (phones never rest)', JSON.stringify(again))
    const budget = (await B.cfg()).phoneLineBudget
    await E.updateOne({ _id: back._id }, { $set: { campaignSent: 100 } })
    await E.updateOne({ _id: again._id }, { $set: { status: 'replaced', note: 'auto: undelivered', updatedAt: new Date() } })
    await hb(reg.body.token, [L3, L2]); await hb(reg.body.token, [L1, L2]); await B.checkNewLines()
    const third = await E.findOne({ msisdn: A, iccid: new RegExp(`^gw-${dev}-`), status: { $ne: 'replaced' } })
    t(third && third.campaignSent === 100, 'a returning SIM keeps its campaign count (same eSIM, not a fresh 250)', JSON.stringify(third))
    await E.updateOne({ _id: third._id }, { $set: { status: 'replaced', note: 'used up', campaignSent: budget - 100, updatedAt: new Date() } })
    await hb(reg.body.token, [L3, L2]); await hb(reg.body.token, [L1, L2]); await B.checkNewLines()
    t(!(await E.findOne({ msisdn: A, iccid: new RegExp(`^gw-${dev}-`), status: { $ne: 'replaced' } })), `a SIM that already sent its ${budget} stays retired when put back`)
  } catch (e) { fail++; console.log('❌ crashed', e.stack) } finally {
    await B.setRoute(prevRoute).catch(() => {})
    if (dev) { await C('bsGwDevices').deleteOne({ _id: dev }); const ids = (await C('bsEsims').find({ iccid: new RegExp(`^gw-${dev}-`) }).toArray()).map(x => x._id); await C('bsEsims').deleteMany({ _id: { $in: ids } }); await C('bsTests').deleteMany({ esimId: { $in: ids } }); await C('bsMessages').deleteMany({ esimId: { $in: ids } }) }
    await B.setConfig({ newSimGraceSec: graceWas ?? 75 }, 'test')
    console.log(`\n${pass} passed, ${fail} failed`); await cli.close(); process.exit(fail ? 1 : 0)
  }
})()
