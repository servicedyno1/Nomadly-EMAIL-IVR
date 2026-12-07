// One-off: "forwarded calls show the caller's number on Business plan" (run once per brand from its release dir):
//   node scripts/cid_forwarding_announce.js [--dry]
// Telegram: every bot user (skips blocked/deleted), in their language. Main brand also: web app notice per web account.
// Each recipient is recorded in `announcements`, so re-running never sends twice.
require('dotenv').config()
const axios = require('axios')
const { MongoClient } = require('mongodb')
const DRY = process.argv.includes('--dry')
const ID = 'cid-forwarding-2026-12'
const sleep = (ms) => new Promise(r => setTimeout(r, ms))
const MSG = {
  en: "📞 <b>New: see who's calling on forwarded calls</b>\n\nCalls forwarded from a <b>Business plan</b> number now show the <b>caller's own number</b> on your phone, not your business number, so you know who's calling before you answer.\n\n• Works on Business plan numbers in the <b>USA</b>.\n• <b>Already on the Business plan?</b> Message support and we'll swap your main number for a new one that supports this, <b>free of charge</b>.\n• <b>On Starter or Pro?</b> Upgrade to Business to turn it on.\n\nTurn it on: 📞 Cloud IVR + SIP → your number → Call Forwarding → 🪪 Caller ID: caller's number.\n\n💬 Questions? Tap <b>💬 Support</b>.",
  fr: "📞 <b>Nouveau : voyez qui appelle sur les appels transférés</b>\n\nLes appels transférés depuis un numéro du <b>forfait Business</b> affichent désormais le <b>numéro de l'appelant</b> sur votre téléphone, et non votre numéro professionnel — vous savez qui appelle avant de répondre.\n\n• Disponible sur les numéros Business aux <b>États-Unis</b>.\n• <b>Déjà au forfait Business ?</b> Écrivez au support et nous remplacerons votre numéro principal par un nouveau numéro compatible, <b>gratuitement</b>.\n• <b>En Starter ou Pro ?</b> Passez au forfait Business pour l'activer.\n\nPour l'activer : 📞 Cloud IVR + SIP → votre numéro → Renvoi d'appel → 🪪 Identifiant : numéro de l'appelant.\n\n💬 Des questions ? Touchez <b>💬 Support</b>.",
  zh: '📞 <b>新功能：转接来电显示来电者号码</b>\n\n从 <b>Business 套餐</b>号码转接的来电，现在会在您的手机上显示<b>来电者本人的号码</b>，而不是您的业务号码——接听前就知道是谁来电。\n\n• 适用于<b>美国</b>的 Business 套餐号码。\n• <b>已经是 Business 套餐？</b>联系客服，我们将<b>免费</b>为您更换一个支持此功能的新主号码。\n• <b>Starter 或 Pro 套餐？</b>升级到 Business 即可开启。\n\n开启方法：📞 Cloud IVR + SIP → 您的号码 → 呼叫转移 → 🪪 来电显示：来电者号码。\n\n💬 有疑问？点击 <b>💬 Support</b>。',
  hi: '📞 <b>नया: फ़ॉरवर्ड की गई कॉल पर देखें कौन कॉल कर रहा है</b>\n\n<b>Business प्लान</b> नंबर से फ़ॉरवर्ड की गई कॉल अब आपके फ़ोन पर आपके बिज़नेस नंबर की जगह <b>कॉल करने वाले का अपना नंबर</b> दिखाती हैं — जवाब देने से पहले ही पता चल जाता है कि कौन है।\n\n• <b>USA</b> के Business प्लान नंबरों पर उपलब्ध।\n• <b>पहले से Business प्लान पर हैं?</b> सपोर्ट को मैसेज करें, हम आपका मुख्य नंबर इस सुविधा वाले नए नंबर से <b>मुफ़्त</b> बदल देंगे।\n• <b>Starter या Pro पर हैं?</b> इसे चालू करने के लिए Business में अपग्रेड करें।\n\nचालू करें: 📞 Cloud IVR + SIP → आपका नंबर → Call Forwarding → 🪪 Caller ID: कॉलर का नंबर।\n\n💬 सवाल? <b>💬 Support</b> दबाएँ।',
  fa: '📞 <b>جدید: در تماس‌های انتقالی ببینید چه کسی تماس می‌گیرد</b>\n\nتماس‌هایی که از شماره‌های <b>پلن Business</b> انتقال داده می‌شوند، اکنون به‌جای شماره کسب‌وکار شما، <b>شماره خود تماس‌گیرنده</b> را روی گوشی‌تان نشان می‌دهند — پیش از پاسخ می‌دانید چه کسی است.\n\n• برای شماره‌های پلن Business در <b>آمریکا</b>.\n• <b>الان پلن Business دارید؟</b> به پشتیبانی پیام دهید تا شماره اصلی‌تان را <b>رایگان</b> با شماره جدیدی که از این قابلیت پشتیبانی می‌کند عوض کنیم.\n• <b>پلن Starter یا Pro دارید؟</b> برای فعال‌سازی به Business ارتقا دهید.\n\nفعال‌سازی: 📞 Cloud IVR + SIP ← شماره شما ← Call Forwarding ← 🪪 Caller ID: شماره تماس‌گیرنده.\n\n💬 سؤالی دارید؟ <b>💬 Support</b> را بزنید.',
}
const WEB_TEXT = "Forwarded calls can now show who's calling. Business plan numbers in the USA now show the caller's own number on forwarded calls. Already on Business? Message support and we'll swap your main number for one that supports this, free of charge. On Starter or Pro? Upgrade to Business to turn it on."
const isWeb = (id) => require('../js/cloudivr-web/notify').isWebChatId(id)

;(async () => {
  const c = await MongoClient.connect(process.env.MONGO_URL); const db = c.db(process.env.DB_NAME)
  const sent = db.collection('announcements'), brand = process.env.CHAT_BOT_BRAND || 'CloudIVR'
  const once = async (key) => DRY ? !(await sent.findOne({ _id: key })) : (await sent.updateOne({ _id: key }, { $setOnInsert: { at: new Date(), id: ID } }, { upsert: true })).upsertedCount === 1
  const stats = { tg: 0, tgFail: 0, tgSkip: 0, web: 0 }
  const token = process.env.TELEGRAM_BOT_TOKEN_PROD
  const dead = new Set((await db.collection('promoOptOut').find({ optedOut: true, reason: { $in: ['chat_not_found', 'user_deactivated', 'bot_blocked'] } }).project({ _id: 1 }).toArray()).map(r => String(r._id)))
  const ids = (await db.collection('nameOf').find({}).project({ _id: 1 }).toArray()).map(u => String(u._id)).filter(id => /^\d+$/.test(id) && !isWeb(id))
  for (const chatId of ids) {
    if (dead.has(chatId)) { stats.tgSkip++; continue }
    if (!(await once(`${ID}:tg:${chatId}`))) { stats.tgSkip++; continue }
    const st = await db.collection('state').findOne({ _id: Number(chatId) }, { projection: { userLanguage: 1 } }) || await db.collection('state').findOne({ _id: chatId }, { projection: { userLanguage: 1 } })
    const lang = MSG[st?.userLanguage] ? st.userLanguage : 'en'
    if (DRY) { stats.tg++; continue }
    try {
      await axios.post(`https://api.telegram.org/bot${token}/sendMessage`, { chat_id: chatId, text: MSG[lang], parse_mode: 'HTML' }, { timeout: 15000 })
      stats.tg++
    } catch (e) {
      stats.tgFail++
      const d = e.response?.data?.description || e.message
      if (!process.env.NO_OPTOUT && /blocked|deactivated|chat not found/i.test(d)) await db.collection('promoOptOut').updateOne({ _id: chatId }, { $set: { optedOut: true, reason: /blocked/i.test(d) ? 'bot_blocked' : /deactivated/i.test(d) ? 'user_deactivated' : 'chat_not_found', at: new Date() } }, { upsert: true }).catch(() => {})
      if (e.response?.status === 429) await sleep(((e.response.data?.parameters?.retry_after) || 5) * 1000)
    }
    await sleep(60)
  }
  if (process.env.CLOUDIVR_WEB_ON === 'true') {
    const accs = await db.collection('webAccounts').find({ disabledAt: { $exists: false } }).project({ _id: 1 }).toArray()
    for (const a of accs) {
      const id = String(a._id)
      if (await once(`${ID}:web:${id}`)) { if (!DRY) await db.collection('webNotifications').insertOne({ chatId: id, text: WEB_TEXT, kind: 'product', mediaUrl: null, meta: { link: '/app/help' }, read: false, createdAt: new Date() }); stats.web++ }
    }
  }
  console.log(`[CidFwdAnnounce] ${brand}${DRY ? ' (DRY)' : ''}: ${JSON.stringify(stats)} of ${ids.length} bot users`)
  await c.close(); process.exit(0)
})().catch(e => { console.error(e); process.exit(1) })
