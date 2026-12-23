// Phone gateway end-to-end against a simulated Android phone (same HTTP API the Nomadly SMS app uses).
// Run: cd /app/js && node tests/test_bulk_phone_gateway.js   (needs the local app on :5000)
process.env.WEB_CLOUDIVR_DRY_RUN = 'true'
process.env.BULK_ESIM_WORKER = 'false'
process.env.BULK_ESIM_FAKE_CHECKS = 'manual'
process.env.BULK_GW_QUEUE_MS = '2500'
process.env.BULK_GW_SEND_MS = '8000'
require('dotenv').config({ path: require('path').join(__dirname, '../../backend/.env') })
const { MongoClient } = require('mongodb')
const B = require('../bulk-esim/core')
const BASE = 'http://localhost:5000/api/bulk-gateway'
const R = String(1000 + Math.floor(Math.random() * 8999)), A = `+1202555${R}`, Bn = `+1203555${R}`, CUST = `+1204555${R}`, CUST2 = `+1205555${R}`
let pass = 0, fail = 0
const t = (ok, name, extra = '') => { ok ? pass++ : fail++; console.log(`${ok ? '✅' : '❌'} ${name}${ok ? '' : ' ' + extra}`) }
const sleep = (ms) => new Promise(r => setTimeout(r, ms))
const api = async (method, path, body, token) => { const r = await fetch(`${BASE}/${path}`, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, body: await r.json() } }

// Simulated phone: pulls texts, "sends" them, reports delivery; a text to one of its own lines arrives as an inbound reply.
let phoneOn = true, failNext = null
const lines = [{ subId: 1, slot: 0, number: A, carrier: 'T-Mobile' }, { subId: 2, slot: 1, number: Bn, carrier: 'AT&T' }]
async function phone(token, log) {
  while (phoneOn) {
    const r = await api('GET', 'jobs?wait=1', null, token).catch(() => null)
    for (const j of r?.body?.jobs || []) try {
      log.push(j)
      if (failNext && j.to === failNext.to) { await api('POST', 'result', { id: j.id, status: 'failed', code: failNext.code }, token); failNext = null; continue }
      await api('POST', 'result', { id: j.id, status: 'sent' }, token)
      await api('POST', 'delivery', { id: j.id, status: 'delivered' }, token)
      const own = lines.find(l => l.number === j.to), from = lines.find(l => l.subId === j.subId)
      if (own) await api('POST', 'inbound', { subId: own.subId, from: from.number, text: j.text, id: `in-${j.id}` }, token)
    } catch (e) { console.log('PHONE ERR', e.message) }
    if (!r?.body?.jobs?.length) await sleep(200)
  }
}

;(async () => {
  const cli = await MongoClient.connect(process.env.MONGO_URL), db = cli.db(process.env.DB_NAME)
  await B.init({ db, log: () => {}, notifyAdmin: () => {} }); delete process.env.BULK_ESIM_WORKER
  await B.setConfig({ birdCheckNumber: '' }, 'test') // these flows test SIM-to-SIM checks (Bird receiver off)
  const graceWas = (await B.cfg()).newSimGraceSec; await B.setConfig({ newSimGraceSec: 0 }, 'test') // these flows check a new SIM instantly
  const C = (n) => B.db().collection(n)
  await B.claimWorker()
  const prevRoute = (await C('bsConfig').findOne({ _id: 'route' }))?.value || 'spenza'
  const G = B.gateway, phonesLog = []
  try {
    // 1. No login: the phone registers itself with its fixed ID and waits for admin approval
    const hw = `hw${R}${Date.now()}`
    t((await api('POST', 'register', {})).status === 400, 'register without a device id refused')
    const reg = await api('POST', 'register', { hwId: hw, model: 'Pixel 7a' })
    const { token, deviceId } = reg.body
    t(reg.status === 200 && token && /^GW-PIXEL7A-[0-9A-Z]{6}$/.test(deviceId), 'phone registers itself, fixed ID from the phone', JSON.stringify(reg.body))
    const again = await api('POST', 'register', { hwId: hw, model: 'Pixel 7a' })
    t(again.body.deviceId === deviceId, 'same phone → same ID after reinstall')
    t((await api('POST', 'heartbeat', {}, token)).status === 401, 'old token stops working after a reinstall')
    const tok = again.body.token
    t((await api('POST', 'heartbeat', {}, 'nope')).status === 401, 'unknown token refused')
    const pend = await api('GET', 'jobs?wait=0', null, tok)
    t(pend.body.pending === true, 'unapproved phone gets no texts')
    await G.setDevice(deviceId, { approved: true }); await G.setDevice(deviceId, { name: 'Pixel-1' })
    t((await G.status()).some(d => d.id === deviceId && d.approved && d.name === 'Pixel-1'), 'admin approves and names the phone')

    // 2. Heartbeat reports both eSIM lines
    const hb = await api('POST', 'heartbeat', { lines, battery: 88, charging: true, appVersion: 'test', smsLimit: 10000 }, tok)
    t(hb.status === 200 && hb.body.name === 'Pixel-1' && hb.body.approved, 'heartbeat accepted, phone learns its name')

    // 3. Admin switches BulkSMS to the phones
    await B.setRoute('phones', 'test')
    const c = await B.cfg()
    t(c.route === 'phones' && c.accounts.length === 1 && c.accounts[0].id === 'phones', 'route = phones, only the phone account sends')
    t(c.esimDailyLimit === 500 && c.autoProvision === false && c.perOrderSims === false, 'phones: 500/line/day, nothing bought, shared pool', JSON.stringify({ d: c.esimDailyLimit, a: c.autoProvision, p: c.perOrderSims }))
    t(c.accounts[0].perMin === 2 * c.phonePerMin, 'phone account rate = online lines × per-line rate', c.accounts[0].perMin)
    const esims = await C('bsEsims').find({ account: 'phones', status: { $ne: 'replaced' } }).toArray()
    t(esims.length === 2 && esims.some(e => e.msisdn === A) && esims.some(e => e.msisdn === Bn), 'both phone numbers added as lines', JSON.stringify(esims.map(e => [e.msisdn, e.status])))
    t(esims.some(e => e.role === 'tester'), 'one phone line becomes the test line', JSON.stringify(esims.map(e => e.role)))
    const pro = await B.provisionOne ? await B.provisionOne('test', 'service') : { error: 'Phone gateway' }
    t(/Phone gateway/.test(pro?.error || ''), 'buying a line is blocked while on phones', JSON.stringify(pro))

    // 4. Delivery checks run through the phone (text out on one line, back in on the other)
    phone(tok, phonesLog)
    let ok = false
    for (let i = 0; i < 40 && !ok; i++) {
      await B.claimWorker(); await B.healthCheck().catch(e => console.log('hc', e.message)); for (let k = 0; k < 3; k++) await B.tick().catch(e => console.log('tick', e.message))
      ok = (await C('bsEsims').countDocuments({ account: 'phones', status: { $in: ['available', 'active', 'in_use'] } })) === 2
      if (!ok) await sleep(700)
    }
    const st = await C('bsEsims').find({ account: 'phones', status: { $ne: 'replaced' } }).toArray()
    t(ok, 'both phone lines pass their delivery checks and join the pool', JSON.stringify(st.map(e => [e._id, e.status, e.health])))
    t(phonesLog.some(j => j.to === A || j.to === Bn), 'check texts went through the phone')

    // 5. A customer text goes out from a phone line
    const ch = 990000000 + Math.floor(Math.random() * 1000)
    const cu = await B.customer('nomadly', ch, 'gwtest')
    const r1 = await B.sendOne(cu._id, CUST, 'Hello from the phone gateway test', null, { unlimited: true })
    t(!r1.error, 'one-off text accepted', JSON.stringify(r1))
    let m = null
    for (const end = Date.now() + 90000; Date.now() < end;) { await B.claimWorker(); await B.tick().catch(() => {}); m = await C('bsMessages').findOne({ cid: cu._id, to: CUST }); if (m?.status === 'delivered') break; await sleep(500) }
    t(m && [A, Bn].includes(m.from), 'text sent from a phone number', JSON.stringify(m && { s: m.status, f: m.from, e: m.error }))
    t(m?.status === 'delivered', 'delivery report from the phone marks it delivered', m?.status)
    const job = await C('bsGwJobs').findOne({ _id: String(m?._id) })
    t(job?.status === 'sent' && job.to === CUST, 'gateway job recorded as sent', JSON.stringify(job))

    // 6. Customer replies and opts out through the phone
    const sub = lines.find(l => l.number === m.from).subId
    await api('POST', 'inbound', { subId: sub, from: CUST, text: 'Thanks got it', id: `r-${ch}` }, tok)
    await sleep(500)
    t(!!(await C('bsMessages').findOne({ to: m.from, from: CUST, direction: 'in' }) || await C('bsInbound').findOne({ from: CUST })), 'reply received through the phone')
    await api('POST', 'inbound', { subId: sub, from: CUST, text: 'STOP', id: `s-${ch}` }, tok)
    await sleep(800)
    t(!!(await C('bsSuppression').findOne({ phone: CUST })), 'STOP through the phone opts the number out')

    // 7. Android rate error → retried, never lost
    failNext = { to: CUST2, code: 5 }
    const r2 = await B.sendOne(cu._id, CUST2, 'Second test text', null, { unlimited: true })
    let m2 = null
    for (const end = Date.now() + 90000; Date.now() < end;) { await B.claimWorker(); await B.tick().catch(() => {}); m2 = await C('bsMessages').findOne({ cid: cu._id, to: CUST2 }); if (m2?.status === 'delivered') break; await sleep(500) }
    const j2 = await C('bsGwJobs').findOne({ _id: String(m2?._id) })
    t(!r2.error && failNext === null && m2?.status === 'delivered' && j2?.tries >= 1, 'Android limit error → same text retried once and delivered', JSON.stringify(m2 && { s: m2.status, tries: j2?.tries, e: m2.lastError }))

    // 8. Phone stops picking up → text goes back to the queue, not lost; phone offline → its lines sit out
    phoneOn = false; await sleep(1500)
    const e1 = await C('bsEsims').findOne({ account: 'phones', msisdn: A })
    const x = await G.sendSms({ from: A, to: CUST, text: 'x', key: `nopick-${ch}` }).then(() => 'sent', e => e.kind)
    t(x === 'temporary', 'phone not pulling → send gives up and requeues', x)
    t((await C('bsGwJobs').findOne({ _id: `nopick-${ch}` }))?.status === 'cancelled', 'unpicked job cancelled so it can never send late')
    await C('bsGwDevices').updateOne({ _id: deviceId }, { $set: { lastSeen: new Date(Date.now() - 10 * 60000) } })
    const off = await G.sendSms({ from: A, to: CUST, text: 'x', key: `off-${ch}` }).then(() => 'sent', e => e.kind)
    t(off === 'temporary', 'offline phone → temporary failure', off)
    t((await G.getSim(e1.iccid)).status === 'INACTIVE', 'offline phone line reported inactive to the health check')
    await B.healthCheck().catch(() => {})
    const e1b = await C('bsEsims').findOne({ _id: e1._id })
    t(!['healthy', 'degraded'].includes(e1b.health) || e1b.status !== 'available', 'offline phone line leaves the sending pool', JSON.stringify([e1b.status, e1b.health]))

    // 8b. Connection alerts: lost connection / none connected / back again
    const al = [], seenK = new Set(), once = async (k) => (seenK.has(k) ? false : (seenK.add(k), true))
    await C('bsGwDevices').updateOne({ _id: deviceId }, { $set: { link: 'online' } })
    await G.watch(x => al.push(x), once)
    t(al.some(x => /lost connection/.test(x)) && al.some(x => /no phone connected/.test(x)), 'alerts: phone lost connection + no phone connected', JSON.stringify(al))
    al.length = 0; await G.watch(x => al.push(x), once)
    t(!al.some(x => /lost connection/.test(x)), 'lost-connection alert not repeated')
    await api('POST', 'heartbeat', { lines: [...lines, { subId: 3, slot: 2, number: '', carrier: 'X' }], battery: 12, charging: false }, tok)
    al.length = 0; await G.watch(x => al.push(x), once)
    t(al.some(x => /connected again/.test(x)) && al.some(x => /no number/.test(x)) && al.some(x => /battery 12%/.test(x)), 'alerts: back online, SIM without number, low battery', JSON.stringify(al))
    await api('POST', 'heartbeat', { lines, battery: 88, charging: true }, tok)

    // 9. Admin status + pause, and switching back
    const s = await G.status()
    t(s.some(d => d.id === deviceId && d.lines.length === 2 && d.lines.some(l => l.today >= 1)), 'admin status lists the phone, its lines and today\'s texts')
    t((await G.setDevice(deviceId, { paused: true })).ok && (await api('GET', 'jobs?wait=0', null, tok)).body.paused === true, 'paused phone gets no texts')
    await B.setRoute('spenza', 'test')
    t((await B.cfg()).accounts.every(a => a.id !== 'phones'), 'switching back to Spenza takes the phones out')
  } catch (e) { fail++; console.log('❌ crashed', e.stack) } finally {
    phoneOn = false
    await B.setRoute(prevRoute, 'test-restore')
    const ids = (await C('bsEsims').find({ account: 'phones' }).toArray()).map(e => e._id)
    await C('bsEsims').updateMany({ _id: { $in: ids } }, { $set: { status: 'replaced', note: 'gateway test cleanup' } })
    await C('bsMessages').updateMany({ esimId: { $in: ids }, status: 'queued' }, { $set: { status: 'expired', note: 'gateway test cleanup' } })
    await C('bsGwDevices').updateMany({ model: 'Pixel 7a', name: 'Pixel-1' }, { $set: { removed: true, approved: false } })
    await B.setConfig({ newSimGraceSec: graceWas ?? 75 }, 'test')
    console.log(`\n${pass} passed, ${fail} failed`); await cli.close(); process.exit(fail ? 1 : 0)
  }
})()
