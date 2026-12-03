// Iteration 337: unit checks — card-check isCardPayment and mollie.settleGiftCard (prepaid credited / debit to review).
// Uses a TEST_ chat id in the local Mongo and removes everything it creates.
const assert = require('assert')
const { MongoClient } = require('mongodb')
const { isCardPayment } = require('/app/js/cloudivr-web/card-check.js')
const { createMollie } = require('/app/js/cloudivr-web/mollie.js')

;(async () => {
  let pass = 0, fail = 0
  const t = async (name, fn) => { try { await fn(); pass++; console.log('PASS', name) } catch (e) { fail++; console.log('FAIL', name, e.message) } }
  await t('applepay false', () => assert.strictEqual(isCardPayment({ method: 'applepay' }), false))
  await t('googlepay false', () => assert.strictEqual(isCardPayment({ method: 'googlepay' }), false))
  await t('creditcard+wallet applepay false', () => assert.strictEqual(isCardPayment({ method: 'creditcard', details: { wallet: 'applepay' } }), false))
  await t('paybybank false', () => assert.strictEqual(isCardPayment({ method: 'paybybank' }), false))
  await t('creditcard true', () => assert.strictEqual(isCardPayment({ method: 'creditcard', details: {} }), true))

  const cli = await MongoClient.connect('mongodb://localhost:27017/?directConnection=true'); const db = cli.db('test')
  const chat = 'TEST_9999337unit'
  const pushes = [], admins = []
  const m = createMollie(db, { log: () => {}, push: async (c, x) => pushes.push(x), notifyAdmin: (x) => admins.push(x) })
  const mk = async (ref) => { const d = { chatId: chat, ref, kind: 'giftcard', amountUsd: 80, grossUsd: 100, feePct: 20, provider: 'mollie', currency: 'USD', amountCharged: '100.00', method: 'creditcard', molliePaymentId: 'tr_' + ref, createdAt: new Date() }; d._id = (await db.collection('webDeposits').insertOne(d)).insertedId; return d }
  const bal = async () => { const w = await db.collection('walletOf').findOne({ _id: chat }); return w ? Math.round(((w.usdIn || 0) - (w.usdOut || 0)) * 100) / 100 : 0 }
  try {
    const a = await mk('gft_TESTu1')
    await t('prepaid credited', async () => {
      const r = await m.settle(a, { id: 'tr_x', status: 'paid', method: 'creditcard', amount: { currency: 'USD', value: '100.00' }, details: { cardFunding: 'prepaid', cardLabel: 'Visa' } })
      assert.strictEqual(r.status, 'paid')
      assert.strictEqual(await bal(), 80)
      const d = await db.collection('webDeposits').findOne({ _id: a._id })
      assert.strictEqual(d.giftStatus, 'credited')
      assert.strictEqual(await db.collection('transactions').countDocuments({ chatId: chat, type: 'giftcard-credit' }), 1)
    })
    await t('prepaid settle twice no double credit', async () => {
      await m.settle(a, { id: 'tr_x', status: 'paid', method: 'creditcard', amount: { currency: 'USD', value: '100.00' }, details: { cardFunding: 'prepaid', cardLabel: 'Visa' } })
      assert.strictEqual(await bal(), 80)
    })
    const b = await mk('gft_TESTu2')
    await t('debit → review, not credited, admin notified', async () => {
      const n = admins.length
      const r = await m.settle(b, { id: 'tr_y', status: 'paid', method: 'creditcard', amount: { currency: 'USD', value: '100.00' }, details: { cardFunding: 'debit', cardLabel: 'Mastercard' } })
      assert.strictEqual(r.status, 'review')
      assert.strictEqual(await bal(), 80)
      assert.strictEqual((await db.collection('webDeposits').findOne({ _id: b._id })).giftStatus, 'review')
      assert.ok(admins.length > n && /Not a gift card/.test(admins[admins.length - 1]))
    })
    const c = await mk('gft_TESTu3')
    await t('credit card (no funding) → review', async () => {
      const r = await m.settle(c, { id: 'tr_z', status: 'paid', method: 'creditcard', amount: { currency: 'USD', value: '100.00' }, details: { cardLabel: 'Visa' } })
      assert.strictEqual(r.status, 'review'); assert.strictEqual(await bal(), 80)
    })
  } finally {
    await db.collection('webDeposits').deleteMany({ chatId: chat })
    await db.collection('walletOf').deleteOne({ _id: chat })
    await db.collection('transactions').deleteMany({ chatId: chat })
    await cli.close()
  }
  console.log(`${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0)
})()
