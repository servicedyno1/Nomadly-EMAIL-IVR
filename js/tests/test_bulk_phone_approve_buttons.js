// New-phone alert carries [Approve] / [Remove]; one tap approves or removes the phone. Run: node js/tests/test_bulk_phone_approve_buttons.js (needs :5000)
require('dotenv').config({ path: '/app/backend/.env' })
process.env.BULK_ESIM_WORKER = 'false'; delete process.env.WEB_CLOUDIVR_DRY_RUN // live alert path (bsNotify with buttons)
const { MongoClient } = require('mongodb'), B = require('../bulk-esim/core'), BOT = require('../bulk-esim/bot')
const BASE = 'http://localhost:5000/api/bulk-gateway'
let pass = 0, fail = 0
const ok = (n, c, x = '') => { c ? pass++ : fail++; console.log(`${c ? '✅' : '❌'} ${n}${x ? ` — ${x}` : ''}`) }
const sleep = (ms) => new Promise(r => setTimeout(r, ms))
const reg = async (hwId) => (await B.gateway.http.register({ body: { hwId, model: 'Pixel 7' } })).body
;(async () => {
  const cl = await MongoClient.connect(process.env.MONGO_URL), db = cl.db(process.env.DB_NAME)
  await B.init({ db, log: () => {} })
  const ADMIN = process.env.TELEGRAM_ADMIN_CHAT_ID, ids = []
  const edits = [], answers = [], fake = { editMessageText: async (t, o) => edits.push({ t, o }), answerCallbackQuery: async (_id, o) => answers.push(o?.text) }
  const tap = (data, chat = ADMIN) => BOT.onPhoneAction({ id: 'q', data, message: { chat: { id: chat }, message_id: 1 } }, fake)
  try {
    const t0 = new Date(), HW = `btn${Date.now()}`, r = await reg(HW); ids.push(r.deviceId); await sleep(300)
    const n = await db.collection('bsNotify').findOne({ type: 'admin', at: { $gte: t0 }, text: new RegExp(r.deviceId) })
    if (n) await db.collection('bsNotify').updateOne({ _id: n._id }, { $set: { sent: true, note: 'test' } })
    const row = n?.reply_markup?.inline_keyboard?.[0] || []
    ok('new-phone alert has Approve + Remove buttons', row.length === 2 && row[0].callback_data === `gwd:a:${r.deviceId}` && row[1].callback_data === `gwd:r:${r.deviceId}`, JSON.stringify(row))
    ok('callback data fits Telegram (≤64 bytes)', row.every(b => Buffer.byteLength(b.callback_data) <= 64))
    await tap(`gwd:a:${r.deviceId}`, '12345')
    ok('non-admin tap refused', answers.pop() === 'Admin only.' && !(await db.collection('bsGwDevices').findOne({ _id: r.deviceId })).approved)
    await tap(`gwd:a:${r.deviceId}`)
    const d1 = await db.collection('bsGwDevices').findOne({ _id: r.deviceId }), e1 = edits.pop()
    ok('Approve tap approves the phone', d1.approved === true && /approvedBy|admin:/.test(d1.approvedBy || ''), d1.approvedBy)
    const kb1 = e1.o.reply_markup.inline_keyboard, names = kb1[0].map(b => b.text.replace('🏷 ', ''))
    ok('after approving: 3 name buttons (Pixel-N, free ones) + Remove', /approved/.test(e1.t) && names.length === 3 && names.every(n => /^Pixel-\d+$/.test(n)) && kb1[1][0].callback_data === `gwd:r:${r.deviceId}`, names.join(','))
    const used = (await db.collection('bsGwDevices').find({ removed: { $ne: true }, _id: { $ne: r.deviceId } }).toArray()).map(x => x.name)
    ok('suggested names are not used by another phone', names.every(n => !used.includes(n)))
    ok('name callback fits Telegram (≤64 bytes)', kb1[0].every(b => Buffer.byteLength(b.callback_data) <= 64))
    await tap(kb1[0][0].callback_data)
    const dn = await db.collection('bsGwDevices').findOne({ _id: r.deviceId }), en = edits.pop()
    ok('tapping a name renames the phone, Remove left', dn.name === names[0] && new RegExp(names[0]).test(en.t) && en.o.reply_markup.inline_keyboard[0][0].callback_data === `gwd:r:${r.deviceId}`, dn.name)
    await tap(`gwd:a:${r.deviceId}`); ok('second Approve tap → already approved', /already approved/.test(edits.pop().t))
    const hw = (await db.collection('bsGwDevices').findOne({ _id: r.deviceId })).hwHash
    const again = (await B.gateway.http.register({ body: { hwId: HW, model: 'Pixel 7' } })).body
    ok('re-install on the approved phone keeps approval (no Approve tap)', again.deviceId === r.deviceId && again.approved === true && (await db.collection('bsGwDevices').findOne({ _id: r.deviceId })).approved === true && !!hw)
    await tap(`gwd:r:${r.deviceId}`)
    const d2 = await db.collection('bsGwDevices').findOne({ _id: r.deviceId }), e2 = edits.pop()
    ok('Remove tap removes it, no buttons left', d2.removed === true && d2.approved === false && /removed/.test(e2.t) && !e2.o.reply_markup)
    const back = (await B.gateway.http.register({ body: { hwId: HW, model: 'Pixel 7' } })).body
    ok('removed phone re-installing must be approved again', back.approved === false)
    await db.collection('bsGwDevices').updateOne({ _id: r.deviceId }, { $set: { removed: true, approved: false } })
    await tap(`gwd:a:${r.deviceId}`); ok('Approve on a removed phone does not bring it back', /was removed/.test(edits.pop().t) && !(await db.collection('bsGwDevices').findOne({ _id: r.deviceId })).approved)
    await tap('gwd:a:GW-NOPE-000000'); ok('unknown phone → not found', /not found/.test(edits.pop().t))
  } catch (e) { fail++; console.log('❌ crashed', e.stack) } finally {
    for (const id of ids) await db.collection('bsGwDevices').updateOne({ _id: id }, { $set: { removed: true, approved: false, note: 'test' } })
    await db.collection('bsNotify').updateMany({ type: 'admin', text: { $in: ids.map(i => new RegExp(i)) }, sent: false }, { $set: { sent: true, note: 'test' } })
    console.log(`\n${pass} passed, ${fail} failed`); await cl.close(); process.exit(fail ? 1 : 0)
  }
})()
