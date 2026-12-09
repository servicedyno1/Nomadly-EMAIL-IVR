'use strict'
// Move one Voodoo Land Bot customer (numbers + plan + wallet + verified caller IDs) to NomadlyBot, with a new
// NomadlyBot SIP login. Run on the droplet from app-main's release dir:
//   VOODOO_ENV=/opt/nomadly/shared/app-voodoo/backend.env MAIN_ENV=/opt/nomadly/shared/app-main/backend.env \
//   node js/ops/move_voodoo_user_to_nomadly_2026-12.js <chatId> [--apply] [--no-notify]
const fs = require('fs')
const parseEnv = (p) => Object.fromEntries(fs.readFileSync(p, 'utf8').split('\n').map(l => l.match(/^([A-Z0-9_]+)=(.*)$/)).filter(Boolean).map(([, k, v]) => [k, v.replace(/^"(.*)"$/, '$1')]))
const V = parseEnv(process.env.VOODOO_ENV), M = parseEnv(process.env.MAIN_ENV)
Object.assign(process.env, M)
const { MongoClient } = require('mongodb')
const axios = require('axios')
const { shortUser, shortPass } = require('../sip-logins')

const ID = String(process.argv[2] || ''), APPLY = process.argv.includes('--apply'), NOTIFY = !process.argv.includes('--no-notify'), EXTRAS_ONLY = process.argv.includes('--extras-only')
// Audio links point at the Voodoo site; after the move they're served from NomadlyBot's own site (ivrAudioStore copied).
const FROM_A = `${String(V.SELF_URL).replace(/\/+$/, '')}/assets/`, TO_A = `${String(M.SELF_URL).replace(/\/+$/, '')}/assets/`
const reUrl = (o) => typeof o === 'string' ? o.split(FROM_A).join(TO_A) : Array.isArray(o) ? o.map(reUrl) : o && o.constructor === Object ? Object.fromEntries(Object.entries(o).map(([k, v]) => [k, reUrl(v)])) : o
// Menus, AI agents, audio and AI-call history: copied (Voodoo copies stay, harmless once the number is gone).
async function extras(vdb, mdb) {
  const out = {}
  for (const [col, q] of [['aiAgents', { chatId: ID }], ['ivrAudioFiles', { chatId: ID }], ['ivrAudioStore', { $or: [{ chatId: ID }, { filename: { $regex: `^${ID}_` } }] }], ['aiCalls', { chatId: ID }]]) {
    let n = 0
    for (const d of await vdb.collection(col).find(q).toArray()) { const r = await mdb.collection(col).updateOne({ _id: d._id }, { $setOnInsert: col === 'ivrAudioStore' ? d : reUrl(d) }, { upsert: true }); n += r.upsertedCount }
    out[col] = n
  }
  const names = (await vdb.collection('ivrAudioFiles').find({ chatId: ID }).toArray()).flatMap(f => [f.filename, String(f.audioUrl || '').split('/').pop()]).filter(Boolean)
  for (const d of await vdb.collection('ivrAudioStore').find({ filename: { $in: names } }).toArray()) await mdb.collection('ivrAudioStore').updateOne({ _id: d._id }, { $setOnInsert: d }, { upsert: true })
  return out
}
const fmt = (p) => String(p).replace(/^\+1(\d{3})(\d{3})(\d{4})$/, '+1 ($1) $2-$3')

;(async () => {
  if (!/^\d+$/.test(ID)) throw new Error('chatId required')
  const vc = await MongoClient.connect(V.MONGO_URL), mc = await MongoClient.connect(M.MONGO_URL)
  const vdb = vc.db(V.DB_NAME), mdb = mc.db(M.DB_NAME)
  const vdoc = await vdb.collection('phoneNumbersOf').findOne({ _id: ID })
  const live = (vdoc?.val?.numbers || []).filter(n => n.status === 'active')
  const vw = await vdb.collection('walletOf').findOne({ _id: ID }) || {}
  const bal = Math.max(0, Math.round(((vw.usdIn || 0) - (vw.usdOut || 0)) * 100) / 100)
  const cids = await vdb.collection('webCallerIds').find({ chatId: ID }).toArray()
  const mdoc = await mdb.collection('phoneNumbersOf').findOne({ _id: ID })
  const clash = live.filter(n => (mdoc?.val?.numbers || []).some(x => x.phoneNumber === n.phoneNumber))
  const domain = M.SIP_DOMAIN
  const moved = live.map(n => { const u = shortUser(), p = shortPass(); const { connectionId, messagingProfileId, ...clean } = reUrl(n); return { ...clean, sipUsername: u, sipPassword: p, telnyxSipUsername: u, telnyxSipPassword: p, telnyxCredentialId: `kam:${u}`, sipDomain: domain, movedFrom: { brand: 'voodoo', bot: V.BOT_USERNAME, sipUsername: n.sipUsername, at: new Date().toISOString() } } })
  console.log(`${APPLY ? '→' : '[dry]'} ${ID}: ${live.map(n => `${n.phoneNumber} ${n.plan} → ${String(n.expiresAt).slice(0, 10)} autoRenew=${n.autoRenew}`).join(', ') || 'no active numbers'} | wallet $${bal} | caller IDs ${cids.map(c => c._id).join(', ') || '-'} | SIP ${domain}${clash.length ? ` | CLASH ${clash.map(n => n.phoneNumber)}` : ''}`)
  if (EXTRAS_ONLY && APPLY) { console.log('  extras', JSON.stringify(await extras(vdb, mdb))); await vc.close(); await mc.close(); process.exit(0) }
  if (!APPLY || clash.length) { await vc.close(); await mc.close(); process.exit(clash.length ? 1 : 0) }

  const now = new Date(), stamp = now.toISOString()
  if (moved.length) {
    await mdb.collection('phoneNumbersOf').updateOne({ _id: ID }, { $push: { 'val.numbers': { $each: moved } } }, { upsert: true })
    await vdb.collection('phoneNumbersOf').updateOne({ _id: ID }, { $pull: { 'val.numbers': { phoneNumber: { $in: live.map(n => n.phoneNumber) }, status: 'active' } } })
    await vdb.collection('numberTransfersOut').insertOne({ chatId: ID, to: 'nomadly', numbers: live, at: now })
  }
  if (bal > 0) {
    await vdb.collection('walletOf').updateOne({ _id: ID }, { $inc: { usdOut: bal } })
    await mdb.collection('walletOf').updateOne({ _id: ID }, { $inc: { usdIn: bal } }, { upsert: true })
    const tx = (dir) => ({ _id: `TXN-${stamp.slice(0, 10).replace(/-/g, '')}-${dir}-${ID}`, chatId: ID, type: `account-transfer-${dir}`, amount: bal, currency: 'USD', status: 'completed', metadata: { from: 'voodoo', to: 'nomadly' }, createdAt: stamp, updatedAt: stamp })
    await vdb.collection('transactions').insertOne(tx('out')).catch(() => {})
    await mdb.collection('transactions').insertOne(tx('in')).catch(() => {})
  }
  for (const c of cids) {
    await mdb.collection('webCallerIds').updateOne({ _id: c._id }, { $setOnInsert: { ...c, movedFrom: 'voodoo' } }, { upsert: true })
    await vdb.collection('webCallerIds').updateOne({ _id: c._id }, { $set: { status: 'moved_to_nomadly', movedAt: now } })
  }
  for (const n of moved) {
    const bv = await vdb.collection('birdCallerIdVerify').findOne({ _id: n.phoneNumber })
    if (bv) await mdb.collection('birdCallerIdVerify').updateOne({ _id: n.phoneNumber }, { $setOnInsert: bv }, { upsert: true })
  }
  const ex = await extras(vdb, mdb)
  const ce = require('../callengine')
  const did = ce.enabled() ? await ce.setDidApps(moved.map(n => n.phoneNumber)).catch(e => `err ${e.message}`) : 'engine off'
  // Reroute Infobip landing numbers from source brand's callsConfigurationId to target (Nomadly)
  const ib = require('../infobip')
  let landingRouted = 0
  if (ib.enabled()) {
    for (const n of moved) {
      if (!n.landingNumber) continue
      try {
        const nums = (await ib.http().get('/numbers/1/numbers', { params: { limit: 1000 } })).data?.numbers || []
        const hit = nums.find(x => ('+' + String(x.number).replace(/\D/g, '')) === n.landingNumber)
        if (!hit) { console.log(`  ⚠ landing ${n.landingNumber}: not found on Infobip`); continue }
        await ib.http().delete(`/numbers/2/numbers/${hit.numberKey}/voice`).catch(() => {})
        await ib.http().post(`/numbers/2/numbers/${hit.numberKey}/voice`, { action: { type: 'FORWARD_TO_SUBSCRIPTION', callsConfigurationId: ib.configId() } })
        landingRouted++
        console.log(`  ✓ landing ${n.landingNumber} rerouted to ${ib.configId()}`)
      } catch (e) { console.log(`  ⚠ landing ${n.landingNumber}: ${e.response?.data?.requestError?.serviceException?.text || e.message}`) }
    }
  }
  const mw = await mdb.collection('walletOf').findOne({ _id: ID })
  const newBal = ((mw.usdIn || 0) - (mw.usdOut || 0)).toFixed(2)
  console.log(`  ✓ moved ${moved.length} number(s), $${bal} → NomadlyBot wallet $${newBal}, ${cids.length} caller ID(s), DID map ${did} (app ${ce.app()}), landing rerouted ${landingRouted}, copied ${JSON.stringify(ex)}`)

  if (NOTIFY && moved.length) {
    const lines = moved.map(n => `📞 <b>${fmt(n.phoneNumber)}</b> · ${n.plan[0].toUpperCase() + n.plan.slice(1)} plan · renews ${new Date(n.expiresAt).toISOString().slice(0, 10)}${n.autoRenew === false ? ' (auto-renew off)' : ''}

🌐 SIP server / domain: <code>${domain}</code>
👤 Username: <code>${n.sipUsername}</code>
🔑 Password: <code>${n.sipPassword}</code>
📡 Port: <code>5060</code> (UDP/TCP) · <code>5061</code> (TLS)
🎵 Codecs: G.711μ, G.711a, Opus`).join('\n\n')
    const text = `✅ <b>Your account has moved to NomadlyBot</b>

Your number, plan and wallet are now here. Nothing was lost and your renewal date stays the same.

${lines}

💰 Wallet: <b>$${newBal}</b>${cids.length ? `\n🪪 Caller IDs kept: ${cids.map(c => fmt(c._id)).join(', ')}` : ''}

⚠️ <b>Update your softphone / dialer now</b> with the new server, username and password above. Your old Voodoo login no longer works.

Manage everything here from 📞 Cloud IVR. Questions? Message @onarrival1.`
    const r = await axios.post(`https://api.telegram.org/bot${M.TELEGRAM_BOT_TOKEN_PROD}/sendMessage`, { chat_id: ID, text, parse_mode: 'HTML', disable_web_page_preview: true }, { timeout: 15000 }).catch(e => ({ data: e.response?.data }))
    console.log(`  notified via NomadlyBot: ${r.data?.ok ? `msg ${r.data.result.message_id}` : r.data?.description}`)
  }
  await vc.close(); await mc.close(); process.exit(0)
})().catch(e => { console.error('ERR', e.message); process.exit(1) })
