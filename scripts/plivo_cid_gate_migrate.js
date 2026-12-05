// One-off (2026-12-05): "show the caller" on forwarded calls is now Business Plan only (Plivo / MultiTEL numbers).
// Turns it off on every other number and tells the owner (bot message, or CloudIVR web notification).
// usage (on the droplet, per brand): node scripts/plivo_cid_gate_migrate.js /opt/nomadly/shared/<app>/backend.env [--apply]
const fs = require('fs')
const [envFile, flag] = process.argv.slice(2)
for (const l of fs.readFileSync(envFile, 'utf8').split('\n')) { const m = l.match(/^([A-Z0-9_]+)=(.*)$/); if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^"|"$/g, '') }
const { MongoClient } = require('mongodb')
const { showCallerFor } = require('../js/capabilities')
const apply = flag === '--apply'
const text = (n) => `🪪 Update for ${n.join(', ')}: forwarded calls now show your business number. Showing the caller's number on forwarded calls is part of the Business Plan — upgrade this number's plan to turn it back on.`
;(async () => {
  const c = await MongoClient.connect(process.env.MONGO_URL)
  const db = c.db(process.env.DB_NAME)
  let changed = 0
  for (const d of await db.collection('phoneNumbersOf').find({ 'val.numbers.features.callForwarding.showCallerId': true }).toArray()) {
    const off = d.val.numbers.filter(x => x.features?.callForwarding?.showCallerId && showCallerFor(x) === 'upgrade').map(x => x.phoneNumber)
    if (!off.length) continue
    changed += off.length
    console.log(`${apply ? 'OFF' : 'would turn off'} ${d._id}: ${off.join(' ')}`)
    if (!apply) continue
    await db.collection('phoneNumbersOf').updateOne({ _id: d._id }, { $set: { 'val.numbers.$[n].features.callForwarding.showCallerId': false } }, { arrayFilters: [{ 'n.phoneNumber': { $in: off } }] })
    // One notice per account.
    if (Number(d._id) >= 5e15) await db.collection('webNotifications').insertOne({ chatId: String(d._id), text: text(off), kind: 'info', mediaUrl: null, meta: null, read: false, createdAt: new Date() })
    else await fetch(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN_PROD}/sendMessage`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chat_id: d._id, text: text(off) }) }).catch(e => console.log('  notify failed', e.message))
  }
  console.log(`${changed} number(s) ${apply ? 'updated' : 'to update'}`)
  await c.close()
})()
