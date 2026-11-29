const { MongoClient } = require('mongodb')
const cf = require('../cf-service')
cf.getZoneByName = async d => (d === 'nocf.com' ? null : { id: 'z_' + d })
cf.getDetailedZoneAnalytics = async () => ({ success: true, totals: { uniqueVisitors: 120 }, byCountry: [{ country: 'US', visitors: 90, requests: 900 }, { country: 'FR', visitors: 30, requests: 100 }] })
const vr = require('../hosting-visitor-report')
let pass = 0, fail = 0; const ok = (c, m) => { c ? pass++ : fail++; console.log(`${c ? '✅' : '❌'} ${m}`) }
;(async () => {
  const cl = await MongoClient.connect('mongodb://localhost:27017'); const db = cl.db('test_vr_' + Date.now())
  const col = db.collection('cpanelAccounts')
  await col.insertMany([
    { chatId: '111', domain: 'a.com', addonDomains: ['b.com', 'nocf.com'] },
    { chatId: '222', domain: 'c.com', visitorReportOff: true },
    { chatId: '333', domain: 'd.com', deleted: true },
    { chatId: '444', domain: 'e.com', visitorReportAt: new Date(Date.now() - 2 * 86400000) },
    { chatId: 'web_x', domain: 'f.com' },
  ])
  const sent = []
  const r = await vr.runOnce({ db, send: async (id, t) => sent.push({ id, t }), resolveLang: async () => 'en', panelUrl: 'https://p/panel', log: () => {} })
  ok(sent.length === 1 && sent[0].id === '111', 'only the due, opted-in Telegram plan gets a report')
  ok(/a\.com/.test(sent[0].t) && /b\.com/.test(sent[0].t) && !/nocf/.test(sent[0].t), 'report covers every Cloudflare domain on the plan')
  ok(/🇺🇸 United States  75%/.test(sent[0].t) && /120 visitors/.test(sent[0].t), 'visitor total and country share with flags')
  const r2 = await vr.runOnce({ db, send: async (id, t) => sent.push({ id, t }), resolveLang: async () => 'en', log: () => {} })
  ok(sent.length === 1 && r2.checked === 0, 'no second report inside 7 days')
  ok((await col.findOne({ chatId: 'web_x' })).visitorReportAt, 'non-Telegram plan is skipped but marked')
  const fr = vr.render([{ domain: 'x.fr', total: 5, top: [{ cc: 'FR', pct: 100 }] }], 'fr')
  ok(/hebdomadaire/.test(fr), 'report uses the customer language')
  await db.dropDatabase(); await cl.close()
  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0)
})()
