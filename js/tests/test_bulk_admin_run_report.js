// Prod 2026-12-23 18:48–18:58: admin swapped SIMs and ran /bulkdc. Results came as scattered single alerts, late ones about SIMs
// already taken out, and a SIM showing "Emergency calls only" (+…9843) was never tested and nothing said why.
// Now: ONE /bulkdc report with a verdict per line; a no-service SIM is named (not tested); a pulled SIM's late result is dropped.
// Run: cd /app/js && node tests/test_bulk_admin_run_report.js
process.env.BULK_ESIM_WORKER = 'false'
require('dotenv').config({ path: require('path').join(__dirname, '../../backend/.env') })
process.env.BIRD_API_KEY = process.env.BIRD_API_KEY || 'bk_us1_test'
const { MongoClient } = require('mongodb')
const B = require('../bulk-esim/core'), bird = require('../bird')
let pass = 0, fail = 0
const ok = (c, m, x = '') => { c ? pass++ : fail++; console.log(`${c ? '✅' : '❌'} ${m}${c ? '' : ` — ${x}`}`) }
const sleep = (ms) => new Promise(r => setTimeout(r, ms))
;(async () => {
  const cli = await MongoClient.connect(process.env.MONGO_URL), db = cli.db('test_bse_admin_run'); await db.dropDatabase()
  const sent = []
  await B.init({ db, log: () => {}, notifyAdmin: (m) => sent.push(m) })
  process.env.BULK_ESIM_WORKER = ''; process.env.BULK_ESIM_FAKE_CHECKS = 'manual'
  await B.setConfig({ quietStart: 0, quietEnd: 24, newSimGraceSec: 0, birdCheckNumber: '+18882116196' }, 'test')
  await db.collection('bsConfig').updateOne({ _id: 'route' }, { $set: { value: 'phones' } }, { upsert: true })
  await db.collection('bsWebhooks').insertOne({ _id: 'seed', at: new Date() })
  const C = (n) => db.collection(n), GW = B.gateway, DEV = 'GW-RUN'
  const alerts = async () => { await sleep(100); return [...sent] }
  let inbox = []; bird.inboundSms = async () => inbox
  const dev = (lines) => C('bsGwDevices').updateOne({ _id: DEV }, { $set: { name: 'Pixel-1', approved: true, lastSeen: new Date(), lines } }, { upsert: true })
  const L = (id, s, n, r, st = 'available', h = 'healthy') => ({ _id: id, role: r, status: st, health: h, msisdn: n, account: GW.ID, iccid: `gw-${DEV}-${s}`, campaignSent: 0, stats: {}, createdAt: new Date(Date.now() - 864e5), activationDate: new Date(Date.now() - 864e5), updatedAt: new Date() })
  const old = (min) => new Date(Date.now() - min * 60e3)
  try {
    // --- 1. Phone: +…4167 on a network, +…9843 "Emergency calls only". 8244 was pulled out.
    await dev([{ subId: 16, slot: 0, number: '+16467094167', carrier: 'vodafone ES Wi-Fi Calling' }, { subId: 13, slot: 1, number: '+12627659843', carrier: 'Emergency calls only' }])
    await C('bsEsims').insertMany([L('ESIM-96', 16, '+16467094167', 'tester'), L('ESIM-90', 13, '+12627659843', 'service', 'testing', 'unknown'), L('ESIM-95', 15, '+14045398244', 'service', 'available', 'unknown')])
    const r = await B.twoStepTest(null)
    ok(r.ok && r.tested.length === 1 && r.tested[0].id === 'ESIM-96', 'only the line with service is tested', JSON.stringify(r.tested))
    ok((r.noService || []).some(x => x.id === 'ESIM-90' && /Emergency/.test(x.carrier)), 'no-service SIM (+…9843) is named with the phone\'s wording', JSON.stringify(r.noService))
    ok((r.simOut || []).some(x => x.id === 'ESIM-95'), 'pulled SIM is listed as not in the phone')
    ok(!(await C('bsTests').findOne({ $or: [{ esimId: 'ESIM-90' }, { peer: 'ESIM-90' }, { peer: 'ESIM-95' }] })), 'no-service / pulled SIMs are neither tested nor used as partner')
    ok((r.phones || []).some(p => /9843 \(Emergency calls only ⚠️ no service\)/.test(p)), 'reply shows what the phone holds now', JSON.stringify(r.phones))
    const bt = await C('bsTests').findOne({ esimId: 'ESIM-96', receiver: 'bird' })
    ok(bt && bt.run && bt.result === 'pending', 'test carries the run id')
    inbox = [{ id: 'b1', from: '+16467094167', text: `omg yes finally!! ${bt.code}` }]; await B.pollBirdChecks()
    let al = await alerts(), rep = al.filter(a => /\/bulkdc result/.test(a))
    ok(rep.length === 1, 'ONE combined /bulkdc report', al.join(' || '))
    ok(/✅ <b>ESIM-96 \+16467094167<\/b> \(tester\) — WORKING — in the pool/.test(rep[0] || ''), 'working line gets a clear verdict', rep[0])
    ok(/📵 <b>ESIM-90 \+12627659843<\/b> — NO SERVICE \(phone shows “Emergency calls only”\)/.test(rep[0] || ''), 'report names the no-service SIM and why it was not tested', rep[0])
    ok(/Can send now:<\/b> ESIM-96/.test(rep[0] || '') && /Replace:<\/b> ESIM-90/.test(rep[0] || ''), 'report ends with the decision: who can send, what to replace', rep[0])
    ok(al.filter(a => /ESIM-96/.test(a)).length === 1, 'no separate single-line alerts for the run', al.join(' || '))
    await B.pollBirdChecks(); await B.checkTimeouts(await B.cfg())
    ok((await alerts()).filter(a => /\/bulkdc result/.test(a)).length === 1, 'report is not sent twice')

    // --- 2. No-service SIM waiting for its first check → admin is told once, not left waiting
    sent.length = 0
    const e90 = await C('bsEsims').findOne({ _id: 'ESIM-90' })
    ok(await B.preUse(e90, await B.cfg()) === 'wait' && await B.preUse(e90, await B.cfg()) === 'wait', 'no-service SIM is not tested (waits)')
    al = await alerts()
    ok(al.filter(a => /📵 ESIM-90 \+12627659843.*NO mobile service.*Emergency calls only/.test(a)).length === 1, 'admin is told ONCE that it has no service and no result will come', al.join(' || '))

    // --- 3. SIM pulled while its check is waiting → voided, no late "failed" alert about it
    sent.length = 0; await C('bsTests').deleteMany({})
    await C('bsEsims').updateOne({ _id: 'ESIM-95' }, { $set: { health: 'healthy' } })
    await C('bsTests').insertMany([
      { esimId: 'ESIM-95', type: 'check', kind: 'admin', receiver: 'bird', to: '+18882116196', pair: 'p95', legs: { out: false }, result: 'pending', at: old(6) },
      { esimId: 'ESIM-95', type: 'check', kind: 'admin_peer', peer: 'ESIM-96', pair: 'p95', legs: { out: false, back: false }, result: 'pending', at: old(6) }])
    await B.checkTimeouts(await B.cfg())
    const v = await C('bsTests').find({ esimId: 'ESIM-95' }).toArray(), e95 = await C('bsEsims').findOne({ _id: 'ESIM-95' })
    ok(v.every(t => t.result === 'void_sim_out'), 'pending checks of a pulled SIM are voided', JSON.stringify(v.map(t => t.result)))
    ok(!(e95.sendMiss > 0) && e95.health === 'healthy', 'no miss counted against the pulled SIM')
    ok(!(await alerts()).some(a => /ESIM-95/.test(a)), 'no alert about a SIM that is no longer in the phone', (await alerts()).join(' || '))

    // --- 4. Two lines in the phone, one dead: one report, healthy line ✅, dead line ❌ replace, within the short admin timeout
    sent.length = 0; await C('bsTests').deleteMany({})
    await dev([{ subId: 16, slot: 0, number: '+16467094167', carrier: 'vodafone' }, { subId: 14, slot: 1, number: '+14045380726', carrier: 'Orange' }])
    await C('bsEsims').insertOne(L('ESIM-93', 14, '+14045380726', 'service'))
    const r2 = await B.twoStepTest(null)
    ok(r2.tested.map(x => x.id).sort().join() === 'ESIM-93,ESIM-96', 'both in-phone lines with service are tested', JSON.stringify(r2.tested))
    const b96 = await C('bsTests').findOne({ esimId: 'ESIM-96', receiver: 'bird', result: 'pending' })
    inbox = [{ id: 'b2', from: '+16467094167', text: `hey you around later? ${b96.code}` }]; await B.pollBirdChecks()
    ok(!(await alerts()).some(a => /\/bulkdc result/.test(a)), 'report waits while tests are still out')
    await C('bsTests').updateMany({ run: r2.tested.length ? b96.run : null }, { $set: { at: old(3) } }) // 3 min later (admin timeout = 2 min)
    await B.checkTimeouts(await B.cfg())
    al = await alerts(); rep = al.filter(a => /\/bulkdc result/.test(a))
    ok(rep.length === 1, 'report arrives after the short admin timeout (2 min), not 4+', al.join(' || '))
    ok(/✅ <b>ESIM-96[^\n]*WORKING[^\n]*\n[^\n]*inconclusive — partner ESIM-93 is down/.test(rep[0] || ''), 'healthy line stays ✅ — its partner is the dead one', rep[0])
    ok(/❌ <b>ESIM-93 \+14045380726<\/b> \(service\) — NOT SENDING — out of the pool\. Replace this eSIM\./.test(rep[0] || ''), 'dead line: NOT SENDING, replace', rep[0])
    ok(/Can send now:<\/b> ESIM-96 \+16467094167/.test(rep[0] || '') && /Replace:<\/b> ESIM-93/.test(rep[0] || ''), 'decision line is right', rep[0])
    ok(al.filter(a => /ESIM-93/.test(a) && !/\/bulkdc result/.test(a) && /2-step|🟠/.test(a)).length === 0, 'no extra single alerts for the dead line', al.join(' || '))
    ok((await C('bsEsims').findOne({ _id: 'ESIM-93' })).health === 'suspect', 'dead line is out of the sending pool')
  } catch (e) { fail++; console.log('❌ threw', e) }
  await db.dropDatabase(); await cli.close()
  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0)
})()
