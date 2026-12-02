// Spenza suspends a BulkSMS account → one clear alert naming the account; lifting it says so. Run: node js/tests/test_bulk_suspended_alert.js
require('dotenv').config({ path: require('path').join(__dirname, '../../backend/.env') })
process.env.WEB_CLOUDIVR_DRY_RUN = 'true'; process.env.BULK_ESIM_WORKER = 'false'; process.env.BULK_ESIM_FAKE_ACCOUNTS = '2'
const { MongoClient } = require('mongodb')
const B = require('../bulk-esim/core'), P = require('../bulk-esim/provider-spenza')
let fail = 0
const ok = (n, c, x = '') => { if (!c) fail++; console.log(`${c ? '✅' : '❌'} ${n}${x ? ` — ${x}` : ''}`) }
;(async () => {
  const cl = await MongoClient.connect(process.env.MONGO_URL), db = cl.db(process.env.DB_NAME + '_suspendtest')
  await db.dropDatabase()
  const alerts = []
  await B.init({ db, log: () => {}, notifyAdmin: (t) => alerts.push(t) })
  const real = P.credit
  P.credit = async (id) => { if (id === 'spenza1') { const e = new Error('Your account has been suspended. Please contact support.'); e.code = 'ACCOUNT_SUSPENDED'; e.status = 403; throw e } return 50 }
  await B.creditWatch(); await B.creditWatch()
  const sus = alerts.filter(a => a.includes('SUSPENDED'))
  ok('one suspended alert (not repeated on the next check)', sus.length === 1, String(sus.length))
  ok('names the BulkSMS account and says eSIM sales are separate', /BulkSMS account #1 is SUSPENDED/.test(sus[0] || '') && /Affected: BulkSMS only/.test(sus[0] || '') && /Still sending: 1 other BulkSMS account/.test(sus[0] || ''), (sus[0] || '').slice(0, 400))
  const o = await B.overview()
  ok('/bulk overview flags the account', o.accounts.find(a => a.id === 'spenza1')?.suspended === true)
  P.credit = async () => 50
  await B.creditWatch()
  ok('lifted → active-again alert', alerts.some(a => /BulkSMS account #1 is active again/.test(a)))
  P.credit = real
  await db.dropDatabase(); await cl.close()
  console.log(fail ? `${fail} failed` : 'all passed'); process.exit(fail ? 1 : 0)
})().catch(e => { console.log('ERR', e); process.exit(1) })
