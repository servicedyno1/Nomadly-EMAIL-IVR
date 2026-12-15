// Every BulkSMS admin command in the Telegram "/" menu is valid for Telegram and answers. Run: node js/tests/test_bulk_esim_admin_menu.js
require('dotenv').config({ path: require('path').join(__dirname, '../../backend/.env') })
process.env.WEB_CLOUDIVR_DRY_RUN = 'true'; process.env.BULK_ESIM_WORKER = 'false'; process.env.BULK_ESIM_FAKE_CREDIT = '200'; process.env.SELF_URL = process.env.SELF_URL || 'https://example.test'
delete process.env.SPENZA_BULK_API_KEY; delete process.env.SPENZA_BULK_API_SECRET; delete process.env.BULK_ESIM_FAKE_ACCOUNTS
const { MongoClient } = require('mongodb'), BOT = require('../bulk-esim/bot'), B = require('../bulk-esim/core'), fs = require('fs'), path = require('path')
let pass = 0, fail = 0
const ok = (n, c, x = '') => { c ? pass++ : fail++; console.log(`${c ? '✅' : '❌'} ${n}${x ? ` — ${x}` : ''}`) }
;(async () => {
  const cl = await MongoClient.connect(process.env.MONGO_URL), db = cl.db(`qa_menu_${Date.now()}`), E = db.collection('bsEsims')
  await BOT.init({ db, log: () => {}, notifyAdmin: () => {} })
  await B.setConfig({ autoProvision: true, manualApproval: false, perOrderSims: false, testerEsims: 1, monitorEsims: 0 }, 'test'); await B.bootstrap(); await B.healthCheck(); await B.healthCheck()
  const M = BOT.ADMIN_COMMANDS, src = fs.readFileSync(path.join(__dirname, '../bulk-esim/bot.js'), 'utf8'), idx = fs.readFileSync(path.join(__dirname, '../_index.js'), 'utf8')
  ok('menu entries are valid for Telegram (name a-z0-9_, ≤32; description ≤256)', M.every(c => /^[a-z0-9_]{1,32}$/.test(c.command) && c.description.length >= 1 && c.description.length <= 256) && new Set(M.map(c => c.command)).size === M.length)
  ok('menu is registered for the admin chat in _index.js', /\.\.\.bulkEsimBot\.ADMIN_COMMANDS,/.test(idx))
  const adminBlock = idx.slice(idx.indexOf('// Admin-only commands visible only to the admin')), n = (adminBlock.slice(0, adminBlock.indexOf('scope:')).match(/\{ command: '/g) || []).length + M.length
  ok('admin menu stays under Telegram\'s 100-command limit', n <= 100, `${n} commands`)
  const run = async (m) => { const said = []; let handled, err = null; try { handled = await BOT.admin('1', m, (t) => { said.push(t); return true }) } catch (e) { err = e } return { said: said.join('\n'), handled, err } }
  const safe = M.map(c => c.command).filter(c => !['bulkprovision', 'bulkoff', 'bulkpause'].includes(c))
  for (const c of safe) { const r = await run(`/${c}`); ok(`/${c} answers`, !r.err && r.handled !== false && r.said.length > 0 && r.said.length <= 4096, r.err ? r.err.message : r.said.split('\n')[0].slice(0, 70)) }
  ok('every menu command has a handler', M.every(c => src.includes(`case '/${c.command}':`)))
  for (const c of ['bulkreplace', 'bulkcancel', 'bulklimit', 'bulksuspend', 'bulkrestore']) ok(`/${c} tapped without details → usage, nothing done`, /^Usage: /.test((await run(`/${c}`)).said))
  await db.collection('bsBookings').insertOne({ _id: 'bk_keepme', cid: 'Nomadly:1', status: 'scheduled', volume: 500 }); await run('/bulkcancel')
  ok('bare /bulkcancel never cancels a booking', (await db.collection('bsBookings').findOne({ _id: 'bk_keepme' })).status === 'scheduled')

  let r = await run('/bulkoff'); ok('/bulkoff closes BulkSMS', /OFF everywhere/.test(r.said) && await B.closed())
  r = await run('/bulkon'); ok('/bulkon reopens', !(await B.closed()))
  r = await run('/bulkpause'); const paused = (await B.state()).reasons || []; r = await run('/bulkresume')
  ok('/bulkpause pauses, /bulkresume resumes', paused.includes('admin') && !((await B.state()).reasons || []).includes('admin'), paused.join())

  const before = await E.countDocuments({ role: 'service' }); r = await run('/bulkprovision')
  ok('/bulkprovision buys 1 service line', /Done \(ESIM-/.test(r.said) && (await E.countDocuments({ role: 'service' })) === before + 1, r.said)
  const T = await E.findOne({ role: 'tester' })
  process.env.BULK_ESIM_FAKE_NOPLAN = T.iccid; await B.healthCheck()
  r = await run('/bulkcredit'); ok('/bulkcredit shows balance, recent orders and the buying pause', /\$200/.test(r.said) && /PAUSED/.test(r.said) && r.said.includes(T._id) && /Lines ordered, last 48 h/.test(r.said), r.said.split('\n').slice(0, 4).join(' | '))
  r = await run('/bulktest'); ok('/bulktest shows the current test line and that testing is off', /Testing is <b>OFF<\/b>/.test(r.said) && r.said.includes(T._id) && /plan_missing/.test(r.said))
  r = await run('/bulkprovision tester'); const t2 = await E.findOne({ role: 'tester', _id: { $ne: T._id } })
  ok('/bulkprovision tester buys a test line by hand during the pause', /Done \(ESIM-/.test(r.said) && !!t2, r.said)
  r = await run('/bulkset planHoldHours 0'); ok('/bulkset planHoldHours 0 lifts the pause', /Done/.test(r.said) && (await B.cfg()).planHoldHours === 0 && /Automatic line buying: on/.test((await run('/bulkcredit')).said))
  r = await run('/bulkreplace ESIM-9999 x'); ok('/bulkreplace unknown line → clear error', /Not found/.test(r.said), r.said)
  ok('unknown /bulk command is not swallowed', (await run('/bulkxyz')).handled === false)
  delete process.env.BULK_ESIM_FAKE_NOPLAN
  await db.dropDatabase(); await cl.close()
  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0)
})().catch(e => { console.error(e); process.exit(1) })
