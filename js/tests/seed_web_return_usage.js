// TEST seed for CloudIVR web BulkSMS cards (local preview DB). node tests/seed_web_return_usage.js [clean]
process.env.BULK_ESIM_WORKER = 'false'
require('dotenv').config({ path: '/app/backend/.env' })
const { MongoClient } = require('mongodb'); const B = require('../bulk-esim/core')
;(async () => { const cl = await MongoClient.connect(process.env.MONGO_URL), db = cl.db(process.env.DB_NAME), C = n => db.collection(n)
 await B.init({ db, log: () => {}, notifyAdmin: () => {} })
 const cid = 'CloudIVR:5000000000000077', cp = 'cp_TEST_t1web', E1 = 'ESIM-TEST-T1WEB'
 const nums = Array.from({ length: 120 }, (_, i) => `+1212557${String(i).padStart(4, '0')}`)
 await C('bsMessages').deleteMany({ campaignId: cp }); await C('bsSessions').deleteMany({ _id: /^s_TEST_t1web/ }); await C('bsCampaigns').deleteMany({ cid, name: /^TEST_/ }); await C('bsEsims').deleteOne({ _id: E1 }); await C('bsNotify').deleteMany({ campaignId: cp })
 if (process.argv[2] === 'clean') { console.log('cleaned'); return process.exit(0) }
 console.log('campaignsClosed', await B.campaignsClosed(), 'closed', await B.closed())
 await C('bsEsims').insertOne({ _id: E1, role: 'service', status: 'available', health: 'healthy', msisdn: '+16295570001', account: 'spenza1', iccid: 'test-t1web', stats: {}, createdAt: new Date() })
 await C('bsCampaigns').insertOne({ _id: cp, cid, name: 'TEST_T1 Promo', status: 'completed', content: ['TEST winter sale is on today'], optOut: true, replies: false, withLinks: false, volume: 120, parts: 120, createdAt: new Date(Date.now() - 864e5), completedAt: new Date(), stats: {} })
 await C('bsMessages').insertMany(nums.map((to, i) => ({ _id: `m_TEST_t1web${i}`, cid, campaignId: cp, esimId: E1, to, from: '+16295570001', direction: 'out', status: 'delivered', submittedAt: new Date(), sentAt: new Date(), body: 'TEST winter sale' })))
 await C('bsSessions').insertMany(nums.slice(0, 5).map((to, i) => ({ _id: `s_TEST_t1web${i}`, cid, to, esimId: E1, status: 'active', lastActivityAt: new Date(), expiresAt: new Date(Date.now() + 864e5) })))
 for (const [i, t] of [[0, 'Yes interested'], [1, 'Price?'], [2, 'Tell me more']]) await B.onWebhook('x', {}, { Message_ID: `t1web-${Date.now()}-${i}`, From: nums[i], Owner: '+16295570001', Message_Body: t }, { verified: true })
 console.log('in', JSON.stringify(await C('bsMessages').find({ campaignId: cp, direction: 'in' }, { projection: { status: 1, sample: 1 } }).toArray()))
 const w = await C('walletOf').findOne({ _id: '5000000000000077' }); console.log('wallet', w && (w.usdIn - w.usdOut))
 process.exit(0) })()
