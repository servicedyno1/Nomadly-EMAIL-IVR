// Managed gateway phones (device owner set once over USB, no wipe): silent updates, remote reboot. Run: node js/tests/test_bulk_phone_managed.js
require('dotenv').config({ path: '/app/backend/.env' })
process.env.BULK_ESIM_WORKER = 'false'
const { MongoClient } = require('mongodb'), B = require('../bulk-esim/core'), BOT = require('../bulk-esim/bot')
let pass = 0, fail = 0
const ok = (n, c, x = '') => { c ? pass++ : fail++; console.log(`${c ? '✅' : '❌'} ${n}${x ? ` — ${x}` : ''}`) }
;(async () => {
  const cl = await MongoClient.connect(process.env.MONGO_URL), db = cl.db(process.env.DB_NAME)
  await B.init({ db, log: () => {} })
  const G = B.gateway, H = G.http, out = [], admin = (m) => BOT.admin(process.env.TELEGRAM_ADMIN_CHAT_ID, m, async (t) => out.push(t)), ids = []
  try {
    const app = G.appInfo()
    ok('app build info present (versionCode + cert checksum)', app?.versionCode >= 3 && /^[A-Za-z0-9_-]{43}$/.test(app.certChecksum), JSON.stringify(app))
    await admin('/bulkphones setup'); const steps = out.pop()
    ok('/bulkphones setup → no-wipe steps (adb device owner)', /no wipe/.test(steps) && /dpm set-device-owner com\.nomadly\.gateway\/\.GatewayAdmin/.test(steps) && !/Erase all data/.test(steps))

    const r = (await H.register({ body: { hwId: `mng${Date.now()}`, model: 'Pixel 7' } })).body; ids.push(r.deviceId)
    const auth = { headers: { authorization: `Bearer ${r.token}` } }
    const hb = (b) => H.heartbeat({ ...auth, body: { lines: [], battery: 80, charging: true, appVersion: '1.0', ...b } })
    let x = (await hb({ versionCode: 1, managed: true })).body
    ok('not approved yet → no update offered', !x.update)
    await G.setDevice(r.deviceId, { approved: true })
    x = (await hb({ versionCode: 1, managed: true })).body
    ok('approved old version → update offered with the APK link', x.update?.versionCode === app.versionCode && /gateway\.apk$/.test(x.update.url), JSON.stringify(x.update))
    x = (await hb({ versionCode: app.versionCode, managed: true })).body
    ok('up to date → no update', !x.update)
    ok('managed flag stored', (await db.collection('bsGwDevices').findOne({ _id: r.deviceId })).managed === true)
    await admin(`/bulkphones reboot ${r.deviceId}`); ok('/bulkphones reboot queued', /restarts on its next check-in/.test(out.pop()))
    x = (await hb({ versionCode: app.versionCode, managed: true })).body; ok('next heartbeat carries reboot', x.reboot === true)
    x = (await hb({ versionCode: app.versionCode, managed: true })).body; ok('reboot sent only once', !x.reboot)
    await hb({ versionCode: app.versionCode, managed: false })
    await admin(`/bulkphones reboot ${r.deviceId}`); ok('unmanaged phone → reboot refused', /isn't a managed phone/.test(out.pop()))
    x = (await hb({ versionCode: app.versionCode, smsLimit: 30, limitControl: false })).body
    ok('heartbeat sends the admin texting limit (default 10000)', x.smsLimit === ((await B.cfg()).phoneSmsLimit || 10000), x.smsLimit)
    await admin('/bulkphones'); const st1 = out.pop(); ok('status: low limit → tap Lift in the app', /Android limit 30 — tap Lift in the app/.test(st1))
    await hb({ versionCode: app.versionCode, smsLimit: 10000, limitControl: true })
    await admin('/bulkphones'); ok('status: unlocked phone → set from bot', /Android limit 10000 \(set from bot\)/.test(out[out.length - 1]))
    await hb({ versionCode: app.versionCode, lines: [], diag: { permSms: true, permPhone: true, modems: 2, simStates: ['absent', 'absent'], activeSubs: 0, esimProfiles: 2, airplane: false, junk: 'x'.repeat(999) } })
    await admin('/bulkphones'); { const o = out.pop(); ok('no lines → plain reason from the phone (no active SIM)', /no SIM lines — no active SIM — Settings → Network &amp; internet → SIMs/.test(o), o.slice(-200)) }
    const dg = (await db.collection('bsGwDevices').findOne({ _id: r.deviceId })).diag
    ok('diag stored without unknown fields', dg.esimProfiles === 2 && !('junk' in dg))
    await hb({ versionCode: app.versionCode, lines: [], diag: { permPhone: false } }); await admin('/bulkphones'); ok('no lines + phone permission off → says so', /Phone permission is off/.test(out.pop()))
    await hb({ versionCode: app.versionCode, lines: [{ subId: 5, slot: 0, number: '+12025550111', carrier: 'T-Mobile', signal: 3 }], diag: { permPhone: true, activeSubs: 1 } })
    await admin('/bulkphones'); const st2 = out.pop(); ok('line shows signal bars', /📶▮▮▮▯/.test(st2) && !/no SIM lines/.test(st2))
    ok('device signal = best line', (await db.collection('bsGwDevices').findOne({ _id: r.deviceId })).signal === 3)
    await db.collection('bsEsims').updateMany({ iccid: new RegExp(`^gw-${r.deviceId}`) }, { $set: { status: 'replaced', note: 'test' } })
    await admin('/bulkphones'); ok('/bulkphones lists version and the setup command', /\/bulkphones setup/.test(out.pop()))
  } catch (e) { fail++; console.log('❌ crashed', e.stack) } finally {
    for (const id of ids) await db.collection('bsGwDevices').updateOne({ _id: id }, { $set: { removed: true, approved: false, note: 'test' } })
    await db.collection('bsNotify').updateMany({ type: 'admin', sent: false, text: { $in: ids.map(i => new RegExp(i)) } }, { $set: { sent: true, note: 'test' } })
    console.log(`\n${pass} passed, ${fail} failed`); await cl.close(); process.exit(fail ? 1 : 0)
  }
})()
