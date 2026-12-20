// Managed (QR-provisioned) gateway phones: setup QR, silent updates, remote reboot. Run: node js/tests/test_bulk_phone_managed.js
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
    const p = JSON.parse(G.provisioningPayload({ ssid: 'Office', password: 'pw 123' }))
    ok('QR payload: device admin component, APK link, checksum, Wi-Fi', p['android.app.extra.PROVISIONING_DEVICE_ADMIN_COMPONENT_NAME'] === 'com.nomadly.gateway/.GatewayAdmin' && /\/sms-app\/gateway\.apk$/.test(p['android.app.extra.PROVISIONING_DEVICE_ADMIN_PACKAGE_DOWNLOAD_LOCATION']) && p['android.app.extra.PROVISIONING_DEVICE_ADMIN_SIGNATURE_CHECKSUM'] === app.certChecksum && p['android.app.extra.PROVISIONING_WIFI_SSID'] === 'Office' && p['android.app.extra.PROVISIONING_WIFI_PASSWORD'] === 'pw 123')
    ok('QR payload without Wi-Fi has no Wi-Fi keys', !Object.keys(JSON.parse(G.provisioningPayload())).some(k => /WIFI/.test(k)))
    const png = await require('qrcode').toBuffer(G.provisioningPayload(), { width: 720 })
    ok('QR image renders (PNG)', png.slice(1, 4).toString() === 'PNG' && png.length > 2000, png.length)
    await admin('/bulkphones setup'); const steps = out.pop()
    ok('/bulkphones setup → steps incl. keep eSIMs + 6 taps', /Erase downloaded SIMs/.test(steps) && /6 times/.test(steps) && /Approve/.test(steps))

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
    await admin('/bulkphones'); ok('/bulkphones lists version and the setup command', /\/bulkphones setup/.test(out.pop()))
  } catch (e) { fail++; console.log('❌ crashed', e.stack) } finally {
    for (const id of ids) await db.collection('bsGwDevices').updateOne({ _id: id }, { $set: { removed: true, approved: false, note: 'test' } })
    await db.collection('bsNotify').updateMany({ type: 'admin', sent: false, text: { $in: ids.map(i => new RegExp(i)) } }, { $set: { sent: true, note: 'test' } })
    console.log(`\n${pass} passed, ${fail} failed`); await cl.close(); process.exit(fail ? 1 : 0)
  }
})()
