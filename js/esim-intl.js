'use strict'
// UK and Netherlands eSIMs (unlimited calls, texts and data), one-time price, sold in the bots and on CloudIVR web.
// Orders live in digitalOrders; the admin taps "📷 Send QR" on the order alert and sends the photo, which goes to the buyer
// (bot chat, or web inbox + eSIM page) and marks the order delivered.
const axios = require('axios')

const PRICE = Number(process.env.ESIM_INTL_PRICE) || 100
const P = {
  esim_uk: { flag: '🇬🇧', en: 'UK', fr: 'Royaume-Uni', zh: '英国', hi: 'UK' },
  esim_nl: { flag: '🇳🇱', en: 'Netherlands', fr: 'Pays-Bas', zh: '荷兰', hi: 'नीदरलैंड्स' },
}
const KEYS = Object.keys(P)
const country = (k, lang) => P[k][lang] || P[k].en
const productName = (k) => `${P[k].en} eSIM`
const byName = (product) => KEYS.find(k => productName(k) === product) || null
const esc = (s) => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const isWeb = (id) => require('./cloudivr-web/notify').isWebChatId(id)

const T = {
  en: {
    label: (k, p) => `${P[k].flag} ${country(k, 'en')} eSIM — $${p}`,
    usa: (p) => `🇺🇸 USA eSIM — $${p}/month`,
    pick: '📱 <b>eSIM</b>\n\nA mobile number on your own phone with unlimited calls, texts and data. Install it by scanning a QR code.\n\nPick a country:',
    summary: (k, p) => `${P[k].flag} <b>${country(k, 'en')} eSIM — $${p}</b>\n\n• A ${country(k, 'en')} mobile number\n• Unlimited calls, texts and data\n• Install by scanning a QR code (iPhone and Android with eSIM)\n• One-time payment, no renewals\n\nSelect payment method:`,
    paid: (k, p, id) => `✅ <b>Paid $${p}.</b> Your ${country(k, 'en')} eSIM is being set up.\n\n🆔 Order: <code>${id}</code>\n📷 Your QR code will arrive here within 10 minutes.`,
    ready: (k, id, note, phone) => `📱 <b>Your ${country(k, 'en')} eSIM is ready!</b>\n${phone ? `📞 Your number: <code>${phone}</code>\n` : ''}🆔 Order: <code>${id}</code>${note ? `\n\n${note}` : ''}\n\nTo install: Settings → Mobile data (Cellular) → Add eSIM → Use QR code, then scan this code. Save this image: it installs your line.`,
  },
  fr: {
    label: (k, p) => `${P[k].flag} eSIM ${country(k, 'fr')} — ${p} $`,
    usa: (p) => `🇺🇸 eSIM USA — ${p} $/mois`,
    pick: '📱 <b>eSIM</b>\n\nUn numéro mobile sur votre propre téléphone, avec appels, SMS et données illimités. Installation en scannant un QR code.\n\nChoisissez un pays :',
    summary: (k, p) => `${P[k].flag} <b>eSIM ${country(k, 'fr')} — ${p} $</b>\n\n• Un numéro mobile ${country(k, 'fr') === 'Pays-Bas' ? 'néerlandais' : 'britannique'}\n• Appels, SMS et données illimités\n• Installation en scannant un QR code (iPhone et Android compatibles eSIM)\n• Paiement unique, sans renouvellement\n\nChoisissez le mode de paiement :`,
    paid: (k, p, id) => `✅ <b>${p} $ payés.</b> Votre eSIM ${country(k, 'fr')} est en cours de préparation.\n\n🆔 Commande : <code>${id}</code>\n📷 Votre QR code arrivera ici d’ici 10 minutes.`,
    ready: (k, id, note, phone) => `📱 <b>Votre eSIM ${country(k, 'fr')} est prête !</b>\n${phone ? `📞 Votre numéro : <code>${phone}</code>\n` : ''}🆔 Commande : <code>${id}</code>${note ? `\n\n${note}` : ''}\n\nInstallation : Réglages → Données cellulaires → Ajouter une eSIM → Utiliser un QR code, puis scannez ce code. Gardez cette image : elle installe votre ligne.`,
  },
  zh: {
    label: (k, p) => `${P[k].flag} ${country(k, 'zh')} eSIM — $${p}`,
    usa: (p) => `🇺🇸 美国 eSIM — $${p}/月`,
    pick: '📱 <b>eSIM</b>\n\n在您自己的手机上使用的手机号码，无限通话、短信和流量。扫描二维码即可安装。\n\n请选择国家：',
    summary: (k, p) => `${P[k].flag} <b>${country(k, 'zh')} eSIM — $${p}</b>\n\n• 一个${country(k, 'zh')}手机号码\n• 无限通话、短信和流量\n• 扫描二维码即可安装（支持 eSIM 的 iPhone 和安卓手机）\n• 一次性付款，无需续费\n\n请选择付款方式：`,
    paid: (k, p, id) => `✅ <b>已支付 $${p}。</b>您的${country(k, 'zh')} eSIM 正在准备中。\n\n🆔 订单：<code>${id}</code>\n📷 二维码将在 10 分钟内发送到这里。`,
    ready: (k, id, note, phone) => `📱 <b>您的${country(k, 'zh')} eSIM 已就绪！</b>\n${phone ? `📞 您的号码：<code>${phone}</code>\n` : ''}🆔 订单：<code>${id}</code>${note ? `\n\n${note}` : ''}\n\n安装方法：设置 → 蜂窝网络 → 添加 eSIM → 使用二维码，然后扫描此码。请保存此图片：它用于安装您的线路。`,
  },
  hi: {
    label: (k, p) => `${P[k].flag} ${country(k, 'hi')} eSIM — $${p}`,
    usa: (p) => `🇺🇸 USA eSIM — $${p}/माह`,
    pick: '📱 <b>eSIM</b>\n\nआपके अपने फ़ोन पर एक मोबाइल नंबर, असीमित कॉल, SMS और डेटा के साथ। QR कोड स्कैन करके इंस्टॉल करें।\n\nदेश चुनें:',
    summary: (k, p) => `${P[k].flag} <b>${country(k, 'hi')} eSIM — $${p}</b>\n\n• ${country(k, 'hi')} का मोबाइल नंबर\n• असीमित कॉल, SMS और डेटा\n• QR कोड स्कैन करके इंस्टॉल करें (eSIM वाले iPhone और Android)\n• एक बार का भुगतान, कोई रिन्यूअल नहीं\n\nभुगतान का तरीका चुनें:`,
    paid: (k, p, id) => `✅ <b>$${p} का भुगतान हो गया।</b> आपका ${country(k, 'hi')} eSIM तैयार किया जा रहा है।\n\n🆔 ऑर्डर: <code>${id}</code>\n📷 आपका QR कोड 10 मिनट के भीतर यहाँ आ जाएगा।`,
    ready: (k, id, note, phone) => `📱 <b>आपका ${country(k, 'hi')} eSIM तैयार है!</b>\n${phone ? `📞 आपका नंबर: <code>${phone}</code>\n` : ''}🆔 ऑर्डर: <code>${id}</code>${note ? `\n\n${note}` : ''}\n\nइंस्टॉल करें: Settings → Mobile data → Add eSIM → Use QR code, फिर यह कोड स्कैन करें। यह इमेज सेव रखें: इससे आपकी लाइन इंस्टॉल होती है।`,
  },
}
const s = (lang) => T[lang] || T.en
const labels = (lang) => KEYS.map(k => s(lang).label(k, PRICE))

const keyFromLabel = (text) => { for (const L of Object.values(T)) for (const k of KEYS) if (L.label(k, PRICE) === text) return k; return null }
const paidText = (product, price, orderId, lang) => { const k = byName(product); return k ? s(lang).paid(k, price, orderId) : null }
const adminLine = (orderId) => `📷 Tap <b>Send QR</b> below, then send the QR code photo with the eSIM phone number as the caption.`
// "+44 7700 900123" / "0031 6 1234 5678" → +447700900123; null when there is no phone-like number.
const parsePhone = (t) => { const m = String(t || '').match(/\+?\d[\d\s().-]{6,18}\d/); if (!m) return null; const d = m[0].replace(/\D/g, '').replace(/^00/, ''); return d.length >= 8 && d.length <= 15 ? `+${d}` : null }

let bot = null
const setBot = (b) => { bot = b }
const qrButton = (orderId) => ({ text: '📷 Send QR', callback_data: `aQR:${orderId}` })

async function buyWeb(db, chatId, key, { walletOps, notifyAdmin }) {
  if (!P[key]) return { error: 'Pick the UK or Netherlands eSIM.', code: 'bad_product' }
  const w = walletOps(db)
  if (!(await w.debit(chatId, PRICE))) return { error: `Your wallet needs $${PRICE} for this eSIM. Top up and try again.`, code: 'insufficient_balance', cost: PRICE }
  const orderId = require('crypto').randomBytes(4).toString('hex').toUpperCase()
  const acc = await db.collection('webAccounts').findOne({ _id: Number(chatId) }, { projection: { email: 1, name: 1 } }).catch(() => null)
  const order = { orderId, chatId: String(chatId), username: '', name: acc?.name || acc?.email || '', email: acc?.email || '', product: productName(key), productKey: key, price: PRICE, currency: 'USD', paymentMethod: 'wallet_usd', source: 'web', status: 'pending', createdAt: new Date(), deliveredAt: null }
  try { await db.collection('digitalOrders').insertOne(order) } catch (e) { await w.credit(chatId, PRICE); throw e }
  await require('./transaction-id.js').logTransaction(db, { chatId, type: 'esim-intl', amount: PRICE, currency: 'USD', status: 'completed', metadata: { orderId, product: order.product, via: 'web' } }).catch(() => {})
  mailPlaced(order).catch(() => {})
  const text = `${P[key].flag} <b>New ${order.product} order (CloudIVR web)</b>\n\n🆔 Order: <code>${orderId}</code>\n👤 ${esc(acc?.email || chatId)} (${chatId})\n💵 Paid: <b>$${PRICE}</b> (wallet)\n\n${adminLine(orderId)}`
  if (bot && process.env.TELEGRAM_ADMIN_CHAT_ID) bot.sendMessage(process.env.TELEGRAM_ADMIN_CHAT_ID, text, { parse_mode: 'HTML', reply_markup: { inline_keyboard: [[qrButton(orderId)]] } }).catch(() => notifyAdmin?.(text))
  else notifyAdmin?.(text)
  return { item: view(order) }
}

// Web buyers get email at order time and at delivery (number + QR attached).
const mailTo = (o) => o.email && require('./cloudivr-web/auth').sendMail
const base = () => String(process.env.CLOUDIVR_PUBLIC_URL || 'https://cloudivr.net').replace(/\/$/, '')
function mailPlaced(o) {
  if (!mailTo(o)) return Promise.resolve(false)
  return require('./cloudivr-web/auth').sendMail(o.email, `Order confirmed: your ${o.product}`, `<p>Thanks for your order!</p><p><b>${esc(o.product)}</b> · unlimited calls, texts and data<br>Order: <b>${o.orderId}</b><br>Paid: <b>$${o.price}</b> from your CloudIVR wallet</p><p>Your eSIM is being set up. We'll email you the phone number and the QR code to install it within 10 minutes. They'll also be on your <a href="${base()}/app/intl-esim">eSIM page</a>.</p>`)
}
async function mailReady(o, fileId, phone, note) {
  if (!mailTo(o)) return false
  const r = await axios.get(await bot.getFileLink(fileId), { responseType: 'arraybuffer', timeout: 20000 })
  return require('./cloudivr-web/auth').sendMail(o.email, `Your ${o.product} is ready${phone ? `: ${phone}` : ''}`, `<p>Your <b>${esc(o.product)}</b> is ready to install.</p><p>${phone ? `Your number: <b>${phone}</b><br>` : ''}Order: <b>${o.orderId}</b></p>${note ? `<p>${esc(note)}</p>` : ''}<p>The QR code is attached. To install it, open Settings → Mobile data (or Cellular) → Add eSIM → Use QR code on your phone and scan it. Keep it private: the code installs your line.</p><p>You can also see it any time on your <a href="${base()}/app/intl-esim">eSIM page</a>.</p>`, [{ filename: `${o.productKey}-${o.orderId}-qr.jpg`, content: Buffer.from(r.data), contentType: 'image/jpeg' }])
}

const view = (o) => ({ id: o.orderId, key: o.productKey, name: o.product, flag: P[o.productKey]?.flag, price: o.price, status: o.status === 'delivered' ? 'delivered' : 'preparing', createdAt: o.createdAt, deliveredAt: o.deliveredAt || null, hasQr: !!o.qrFileId, phoneNumber: o.phoneNumber || null, note: o.deliveryContent && o.deliveryContent !== 'QR code' ? o.deliveryContent : null })
const listFor = async (db, chatId) => (await db.collection('digitalOrders').find({ chatId: String(chatId), productKey: { $in: KEYS }, status: { $in: ['pending', 'delivered'] } }).sort({ createdAt: -1 }).limit(20).toArray()).map(view)

// Admin's photo → buyer; marks the order delivered. Returns { ok, order } or { error }.
async function deliverQr(db, orderId, fileId, note, phone) {
  if (/^es_/.test(orderId)) return require('./spenza').deliverManual(orderId, fileId, note, phone) // USA eSIM sent by hand while Spenza is suspended
  const col = db.collection('digitalOrders')
  const order = await col.findOne({ orderId })
  if (!order) return { error: `Order ${orderId} not found.` }
  if (!KEYS.includes(order.productKey)) return { error: `Order ${orderId} is not a UK/Netherlands eSIM.` }
  if (order.status === 'delivered') return { error: `Order ${orderId} was already delivered.` }
  if (order.status !== 'pending') return { error: `Order ${orderId} is ${order.status}, not paid.` }
  // Claim the order first so two admins (Telegram + dashboard) can't both deliver it.
  const claimed = await col.findOneAndUpdate({ orderId, status: 'pending' }, { $set: { status: 'delivering', deliveringAt: new Date() } })
  if (!(claimed?.value !== undefined ? claimed.value : claimed)) return { error: `Order ${orderId} is already being delivered.` }
  try {
  const lang = (await db.collection('state').findOne({ _id: String(order.chatId) }, { projection: { userLanguage: 1 } }).catch(() => null))?.userLanguage || 'en'
  const caption = s(isWeb(order.chatId) ? 'en' : lang).ready(order.productKey, orderId, esc(note), phone)
  if (isWeb(order.chatId)) await require('./cloudivr-web/notify').push(order.chatId, caption.replace('Save this image: it installs your line.', 'Open eSIM → UK & Netherlands in CloudIVR to see and download the QR code.'), null, { kind: 'system' })
  else await bot.sendPhoto(order.chatId, fileId, { caption, parse_mode: 'HTML' })
  } catch (e) { await col.updateOne({ orderId, status: 'delivering' }, { $set: { status: 'pending' } }); throw e }
  await col.updateOne({ orderId }, { $set: { status: 'delivered', deliveredAt: new Date(), qrFileId: fileId, phoneNumber: phone || null, deliveryContent: note || 'QR code' } })
  if (isWeb(order.chatId)) mailReady(order, fileId, phone, note).catch(() => {})
  return { ok: true, order }
}

async function qrImage(db, chatId, orderId) {
  const o = await db.collection('digitalOrders').findOne({ orderId, chatId: String(chatId), productKey: { $in: KEYS } })
  if (!o?.qrFileId || !bot) return null
  const r = await axios.get(await bot.getFileLink(o.qrFileId), { responseType: 'arraybuffer', timeout: 20000 })
  return { data: Buffer.from(r.data), type: /^image\//.test(r.headers['content-type'] || '') ? r.headers['content-type'] : /\.png$/i.test(o.qrFileId) ? 'image/png' : 'image/jpeg' }
}

// Dashboard upload: the image is stored by sending it to the admin Telegram chat (one file_id for bot + web buyers).
async function deliverUpload(db, orderId, file, note, by, phone) {
  if (!bot || !process.env.TELEGRAM_ADMIN_CHAT_ID) return { error: 'The Telegram bot is not connected, so the QR code cannot be stored.' }
  if (!file || !/^image\//.test(file.mimetype || '')) return { error: 'Upload the QR code as an image (PNG or JPG).' }
  const o = await db.collection('digitalOrders').findOne({ orderId })
  if (!o) return { error: `Order ${orderId} not found.` }
  if (o.status !== 'pending') return { error: `Order ${orderId} is ${o.status}.` }
  const m = await bot.sendPhoto(process.env.TELEGRAM_ADMIN_CHAT_ID, file.buffer, { caption: `📷 QR for ${o.product} order ${orderId} — sent from the web dashboard by ${by}` }, { filename: file.originalname || 'qr.jpg', contentType: file.mimetype })
  const fileId = m?.photo?.length ? m.photo[m.photo.length - 1].file_id : null
  if (!fileId) return { error: 'Telegram did not accept the image. Try a PNG or JPG.' }
  return deliverQr(db, orderId, fileId, note, phone)
}

function adminRoutes(r, { db, h, A }) {
  const upload = require('multer')({ storage: require('multer').memoryStorage(), limits: { fileSize: 8 * 1024 * 1024, files: 1 } })
  r.get('/admin/intl-esim', A, h(async (req, res) => {
    const status = req.query.status === 'delivered' ? 'delivered' : 'pending'
    const col = db.collection('digitalOrders')
    const rows = await col.find({ productKey: { $in: KEYS }, status }).sort({ createdAt: status === 'pending' ? 1 : -1 }).limit(200).toArray()
    const pending = await col.countDocuments({ productKey: { $in: KEYS }, status: 'pending' })
    res.json({ status, pending, items: rows.map(o => ({ ...view(o), chatId: o.chatId, source: o.source === 'web' || isWeb(o.chatId) ? 'web' : 'bot', who: o.email || o.username || o.name || '', paymentMethod: o.paymentMethod || null })) })
  }))
  r.post('/admin/intl-esim/:id/qr', A, upload.single('file'), h(async (req, res) => {
    const phone = parsePhone(req.body?.phone)
    if (!phone) return res.status(400).json({ error: 'phone', message: 'Enter the eSIM phone number with its country code, e.g. +44 7700 900123.' })
    const x = await deliverUpload(db, req.params.id, req.file, String(req.body?.note || '').trim().slice(0, 500), req.admin.email, phone).catch(e => ({ error: e.message }))
    if (x.error) return res.status(400).json({ error: 'not_delivered', message: x.error })
    await db.collection('adminAudit').insertOne({ at: new Date(), admin: req.admin.email, ip: req.admin.ip, action: 'intl_esim_deliver', target: String(x.order.chatId), reason: null, details: { orderId: req.params.id, product: x.order.product } }).catch(() => {})
    res.json({ ok: true })
  }))
}

function routes(r, { db, h, walletOps, notifyAdmin }) {
  r.get('/intl-esim', h(async (req, res) => res.json({ price: PRICE, products: KEYS.map(k => ({ key: k, flag: P[k].flag, name: productName(k), country: P[k].en })), items: await listFor(db, req.webChatId) })))
  r.post('/intl-esim', h(async (req, res) => { const x = await buyWeb(db, req.webChatId, String(req.body?.key || ''), { walletOps, notifyAdmin }); return x.error ? res.status(x.code === 'insufficient_balance' ? 402 : 400).json({ error: x.code, message: x.error, cost: x.cost }) : res.json(x) }))
  r.get('/intl-esim/:id/qr', h(async (req, res) => { const img = await qrImage(db, req.webChatId, req.params.id).catch(() => null); if (!img) return res.status(404).json({ error: 'not_ready', message: 'The QR code isn’t ready yet.' }); res.set('Content-Type', img.type).set('Cache-Control', 'private, max-age=300').send(img.data) }))
}

module.exports = { PRICE, KEYS, productName, byName, labels, keyFromLabel, s, paidText, adminLine, qrButton, setBot, deliverQr, parsePhone, listFor, routes, adminRoutes }
