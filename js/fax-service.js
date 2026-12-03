'use strict'
// Fax (send + receive) on Business-plan Telnyx numbers, shared by every bot and the CloudIVR web app.
// Sending uses the brand's Telnyx Fax Application; receiving needs the number switched to "Fax line"
// (its connection moves to the Fax Application, so it stops taking voice calls until switched back).
// Billing: 50 free pages (sent + received) per number per plan month, then $2 a page from the wallet.
const axios = require('axios')
const crypto = require('crypto')
const FormData = require('form-data')
const { PDFDocument, StandardFonts, rgb } = require('pdf-lib')
const { GridFSBucket, ObjectId } = require('mongodb')
const { getBalance, forceWalletDebit } = require('./utils')
const phoneConfig = require('./phone-config')
const notify = require('./cloudivr-web/notify')

const BASE = 'https://api.telnyx.com/v2'
const FREE_PAGES = 25
const PAGE_PRICE = 0.05
const cents = (x) => Math.round(x * 100) / 100
const MAX_PAGES = 50
const MAX_BYTES = 10 * 1024 * 1024
const E164 = /^\+[1-9]\d{7,14}$/
const brand = () => String(process.env.CHAT_BOT_BRAND || 'Nomadly').trim() || 'Nomadly'
const dryRun = () => process.env.WEB_CLOUDIVR_DRY_RUN === 'true'
const faxAcct = require('./telnyx-fax-account')
const swFax = require('./signalwire/fax')
const mtFax = require('./multitel/fax')
const hdrs = () => faxAcct.headers()
const esc = (s) => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const fmt = (p) => phoneConfig.formatPhone(p)

let _sweep = null, _db = null, _bot = null, _walletOf = null, _log = console.log, _ccApp = () => process.env.TELNYX_CALL_CONTROL_APP_ID, _appId = null
const col = (n) => _db.collection(n)
const bucket = () => new GridFSBucket(_db, { bucketName: 'faxFiles' })

class FaxError extends Error { constructor(code, message, extra) { super(message); this.code = code; this.extra = extra } }

const TXT = {
  en: {
    btnFax: '📠 Fax', btnSend: '📤 Send a fax', btnLineOn: '📥 Fax line: ON — switch back to voice', btnLineOff: '📥 Turn on fax line (receive faxes)', btnRecent: '🗂 Recent faxes', btnConfirm: '✅ Send fax', btnCancel: '❌ Cancel',
    menu: (n, u, line) => `📠 <b>Fax</b> — ${fmt(n)}\n\n🆓 Free pages left this plan month: <b>${u.left}/${u.free}</b>\n💵 After that: <b>$${PAGE_PRICE}/page</b> (sent or received) from your wallet\n\n📥 Fax line: <b>${line ? 'ON' : 'OFF'}</b>\n${line ? '<i>This number is receiving faxes now and does not take voice calls.</i>' : '<i>Turn it on to receive faxes. While on, voice calls to this number stop.</i>'}`,
    askTo: '📤 Enter the fax number to send to, with country code (e.g. +14155550100):',
    badTo: (m) => `⚠️ ${m}`,
    askDoc: (to) => `📎 Now send the PDF or a photo to fax to <b>${fmt(to)}</b>.`,
    needDoc: '📎 Please send a PDF file or a photo.',
    quote: (to, q) => `📠 Ready to fax <b>${q.pages}</b> page${q.pages === 1 ? '' : 's'} to <b>${fmt(to)}</b>.\n\n🆓 Free: ${q.freePages} · 💵 Paid: ${q.paidPages} × $${PAGE_PRICE} = <b>$${q.cost.toFixed(2)}</b>\n<i>You're only charged once the fax is delivered.</i>`,
    queued: (to) => `📤 Fax to ${fmt(to)} is on its way. You'll get a message when it's delivered.`,
    delivered: (to, pages, cost) => `✅ <b>Fax delivered</b> to ${fmt(to)} — ${pages} page${pages === 1 ? '' : 's'}${cost > 0 ? ` · $${cost.toFixed(2)} charged` : ' · free'}`,
    failed: (to, why) => `❌ <b>Fax to ${fmt(to)} failed</b>${why ? `\nReason: ${esc(why)}` : ''}\nNo charge.`,
    received: (from, to, pages, cost) => `📠 <b>Fax received</b>\nFrom: ${fmt(from)}\nTo: ${fmt(to)}\nPages: ${pages}${cost > 0 ? ` · $${cost.toFixed(2)} charged` : ' · free'}`,
    lineOn: (n) => `📥 Fax line is ON for ${fmt(n)}. Faxes sent to it arrive here as PDF. Voice calls to it are paused.`,
    lineOff: (n) => `📞 ${fmt(n)} is back on voice. It no longer receives faxes.`,
    none: '🗂 No faxes yet.',
    cancelled: '❌ Fax cancelled.',
    held: (from, pages, cost) => `📠 <b>Fax received</b> from ${fmt(from)} — ${pages} page${pages === 1 ? '' : 's'}.\nYour free pages are used up and the wallet can't cover <b>$${cost.toFixed(2)}</b>. Top up and the fax is delivered here automatically.`,
    mediaFailed: (from) => `⚠️ A fax from ${fmt(from)} arrived but its document could not be downloaded. You were not charged.`,
    lineAutoOff: (n) => `📞 ${fmt(n)} is no longer on an active Business plan, so its fax line was switched off and it takes voice calls again.`,
    emailHint: '✉️ Tip: add an email under 📠 Fax → ✉️ Fax email to also get a PDF copy by email.',
    bulkFailedList: (list, n) => `❌ <b>Failed numbers</b> (${n}):\n${list}${n > 15 ? '\n… full list in the CSV below.' : ''}`,
    btnEmail: (e) => (e ? `✉️ Fax email: ${e}` : '✉️ Add fax email (PDF copies)'),
    askEmail: '✉️ Send the email address that should get a PDF copy of every fax you receive (or type <b>off</b> to stop email copies).',
    emailSaved: (e) => (e ? `✅ Received faxes will also be emailed to ${esc(e)}.` : '✅ Email copies turned off.'),
    badEmail: '⚠️ That doesn’t look like an email address. Try again, e.g. name@example.com.',
    btnPdf: (i) => `📄 PDF ${i}`,
    btnBulk: '📤 Bulk fax (up to 500 numbers)',
    askBulk: '📤 <b>Bulk fax</b>\n\nPaste up to 500 fax numbers (one per line, with country code) or send a .csv / .txt file with the numbers.',
    bulkList: (n, bad) => `✅ ${n} fax number${n === 1 ? '' : 's'} added${bad ? ` · ${bad} skipped (not valid)` : ''}.`,
    bulkQuote: (q) => `📠 Ready to fax <b>${q.pagesEach}</b> page${q.pagesEach === 1 ? '' : 's'} to <b>${q.recipients}</b> numbers (${q.pages} pages total).\n\n🆓 Free: ${q.freePages} · 💵 Paid: ${q.paidPages} × $${PAGE_PRICE} = <b>$${q.cost.toFixed(2)}</b>\n<i>Free pages are used first. Failed faxes are not charged.</i>`,
    bulkStarted: (n) => `📤 Bulk fax started to ${n} numbers. You'll get one summary when it's done.`,
    bulkDone: (b) => `📠 <b>Bulk fax ${b.status === 'cancelled' ? 'stopped' : 'finished'}</b> — ${fmt(b.phoneNumber)}\n✅ Delivered: ${b.delivered}\n❌ Failed: ${b.failed + b.startFailed}${b.status === 'cancelled' ? `\n⏹ Not sent: ${b.total - b.cursor}` : ''}\n💵 Charged: $${Number(b.cost || 0).toFixed(2)}`,
  },
  fr: {
    btnFax: '📠 Fax', btnSend: '📤 Envoyer un fax', btnLineOn: '📥 Ligne fax : OUI — revenir à la voix', btnLineOff: '📥 Activer la ligne fax (recevoir)', btnRecent: '🗂 Fax récents', btnConfirm: '✅ Envoyer le fax', btnCancel: '❌ Annuler',
    menu: (n, u, line) => `📠 <b>Fax</b> — ${fmt(n)}\n\n🆓 Pages gratuites restantes ce mois du forfait : <b>${u.left}/${u.free}</b>\n💵 Ensuite : <b>${PAGE_PRICE} $/page</b> (envoyée ou reçue) depuis votre portefeuille\n\n📥 Ligne fax : <b>${line ? 'OUI' : 'NON'}</b>\n${line ? '<i>Ce numéro reçoit les fax et ne prend plus les appels vocaux.</i>' : '<i>Activez-la pour recevoir des fax. Les appels vocaux sont alors suspendus.</i>'}`,
    askTo: '📤 Entrez le numéro de fax avec l’indicatif pays (ex. +14155550100) :',
    badTo: (m) => `⚠️ ${m}`,
    askDoc: (to) => `📎 Envoyez maintenant le PDF ou une photo à faxer vers <b>${fmt(to)}</b>.`,
    needDoc: '📎 Envoyez un fichier PDF ou une photo.',
    quote: (to, q) => `📠 Prêt à faxer <b>${q.pages}</b> page(s) vers <b>${fmt(to)}</b>.\n\n🆓 Gratuites : ${q.freePages} · 💵 Payantes : ${q.paidPages} × ${PAGE_PRICE} $ = <b>${q.cost.toFixed(2)} $</b>\n<i>Débit uniquement après la livraison du fax.</i>`,
    queued: (to) => `📤 Le fax vers ${fmt(to)} est en route. Vous serez prévenu à la livraison.`,
    delivered: (to, pages, cost) => `✅ <b>Fax livré</b> à ${fmt(to)} — ${pages} page(s)${cost > 0 ? ` · ${cost.toFixed(2)} $ débités` : ' · gratuit'}`,
    failed: (to, why) => `❌ <b>Échec du fax vers ${fmt(to)}</b>${why ? `\nRaison : ${esc(why)}` : ''}\nAucun débit.`,
    received: (from, to, pages, cost) => `📠 <b>Fax reçu</b>\nDe : ${fmt(from)}\nÀ : ${fmt(to)}\nPages : ${pages}${cost > 0 ? ` · ${cost.toFixed(2)} $ débités` : ' · gratuit'}`,
    lineOn: (n) => `📥 Ligne fax activée pour ${fmt(n)}. Les fax arrivent ici en PDF. Appels vocaux suspendus.`,
    lineOff: (n) => `📞 ${fmt(n)} est revenu en mode voix. Il ne reçoit plus de fax.`,
    none: '🗂 Aucun fax pour l’instant.',
    cancelled: '❌ Fax annulé.',
    held: (from, pages, cost) => `📠 <b>Fax reçu</b> de ${fmt(from)} — ${pages} page(s).\nVos pages gratuites sont épuisées et le portefeuille ne couvre pas <b>${cost.toFixed(2)} $</b>. Rechargez et le fax arrivera ici automatiquement.`,
    mediaFailed: (from) => `⚠️ Un fax de ${fmt(from)} est arrivé mais son document n’a pas pu être téléchargé. Aucun débit.`,
    lineAutoOff: (n) => `📞 ${fmt(n)} n’a plus de forfait Business actif : sa ligne fax a été désactivée et il reprend les appels vocaux.`,
    emailHint: '✉️ Astuce : ajoutez un e-mail dans 📠 Fax → ✉️ E-mail fax pour recevoir aussi une copie PDF.',
    bulkFailedList: (list, n) => `❌ <b>Numéros en échec</b> (${n}) :\n${list}${n > 15 ? '\n… liste complète dans le CSV ci-dessous.' : ''}`,
    btnEmail: (e) => (e ? `✉️ E-mail fax : ${e}` : '✉️ Ajouter un e-mail fax (copies PDF)'),
    askEmail: '✉️ Envoyez l’adresse e-mail qui recevra une copie PDF de chaque fax reçu (ou tapez <b>off</b> pour arrêter).',
    emailSaved: (e) => (e ? `✅ Les fax reçus seront aussi envoyés à ${esc(e)}.` : '✅ Copies par e-mail désactivées.'),
    badEmail: '⚠️ Adresse e-mail invalide. Réessayez, ex. nom@exemple.com.',
    btnPdf: (i) => `📄 PDF ${i}`,
    btnBulk: '📤 Fax groupé (jusqu’à 500 numéros)',
    askBulk: '📤 <b>Fax groupé</b>\n\nCollez jusqu’à 500 numéros de fax (un par ligne, avec indicatif) ou envoyez un fichier .csv / .txt.',
    bulkList: (n, bad) => `✅ ${n} numéro(s) ajouté(s)${bad ? ` · ${bad} ignoré(s) (invalides)` : ''}.`,
    bulkQuote: (q) => `📠 Prêt à faxer <b>${q.pagesEach}</b> page(s) vers <b>${q.recipients}</b> numéros (${q.pages} pages au total).\n\n🆓 Gratuites : ${q.freePages} · 💵 Payantes : ${q.paidPages} × ${PAGE_PRICE} $ = <b>${q.cost.toFixed(2)} $</b>\n<i>Les pages gratuites passent en premier. Les fax échoués ne sont pas facturés.</i>`,
    bulkStarted: (n) => `📤 Fax groupé lancé vers ${n} numéros. Un résumé suivra à la fin.`,
    bulkDone: (b) => `📠 <b>Fax groupé ${b.status === 'cancelled' ? 'arrêté' : 'terminé'}</b> — ${fmt(b.phoneNumber)}\n✅ Livrés : ${b.delivered}\n❌ Échecs : ${b.failed + b.startFailed}${b.status === 'cancelled' ? `\n⏹ Non envoyés : ${b.total - b.cursor}` : ''}\n💵 Débité : ${Number(b.cost || 0).toFixed(2)} $`,
  },
  zh: {
    btnFax: '📠 传真', btnSend: '📤 发送传真', btnLineOn: '📥 传真线路：开 — 切回语音', btnLineOff: '📥 开启传真线路（接收传真）', btnRecent: '🗂 最近传真', btnConfirm: '✅ 发送传真', btnCancel: '❌ 取消',
    menu: (n, u, line) => `📠 <b>传真</b> — ${fmt(n)}\n\n🆓 本套餐月剩余免费页数：<b>${u.left}/${u.free}</b>\n💵 超出后：每页 <b>$${PAGE_PRICE}</b>（发送或接收），从钱包扣除\n\n📥 传真线路：<b>${line ? '开' : '关'}</b>\n${line ? '<i>此号码正在接收传真，暂停语音来电。</i>' : '<i>开启后可接收传真，期间语音来电暂停。</i>'}`,
    askTo: '📤 请输入带国家代码的传真号码（如 +14155550100）：',
    badTo: (m) => `⚠️ ${m}`,
    askDoc: (to) => `📎 请发送要传真到 <b>${fmt(to)}</b> 的 PDF 或照片。`,
    needDoc: '📎 请发送 PDF 文件或照片。',
    quote: (to, q) => `📠 准备向 <b>${fmt(to)}</b> 发送 <b>${q.pages}</b> 页。\n\n🆓 免费：${q.freePages} · 💵 付费：${q.paidPages} × $${PAGE_PRICE} = <b>$${q.cost.toFixed(2)}</b>\n<i>传真送达后才扣费。</i>`,
    queued: (to) => `📤 发往 ${fmt(to)} 的传真已发出，送达后会通知您。`,
    delivered: (to, pages, cost) => `✅ <b>传真已送达</b> ${fmt(to)} — ${pages} 页${cost > 0 ? ` · 扣费 $${cost.toFixed(2)}` : ' · 免费'}`,
    failed: (to, why) => `❌ <b>发往 ${fmt(to)} 的传真失败</b>${why ? `\n原因：${esc(why)}` : ''}\n未扣费。`,
    received: (from, to, pages, cost) => `📠 <b>收到传真</b>\n发件人：${fmt(from)}\n收件人：${fmt(to)}\n页数：${pages}${cost > 0 ? ` · 扣费 $${cost.toFixed(2)}` : ' · 免费'}`,
    lineOn: (n) => `📥 ${fmt(n)} 传真线路已开启，传真将以 PDF 发到这里，语音来电暂停。`,
    lineOff: (n) => `📞 ${fmt(n)} 已切回语音，不再接收传真。`,
    none: '🗂 暂无传真。',
    cancelled: '❌ 已取消传真。',
    held: (from, pages, cost) => `📠 <b>收到传真</b>，来自 ${fmt(from)} — ${pages} 页。\n免费页数已用完，钱包余额不足 <b>$${cost.toFixed(2)}</b>。充值后传真会自动发送到这里。`,
    mediaFailed: (from) => `⚠️ 收到来自 ${fmt(from)} 的传真，但文件无法下载。未扣费。`,
    lineAutoOff: (n) => `📞 ${fmt(n)} 已不再是有效的 Business 套餐，传真线路已关闭，恢复接听语音来电。`,
    emailHint: '✉️ 提示：在 📠 传真 → ✉️ 传真邮箱 添加邮箱，即可同时收到 PDF 邮件副本。',
    bulkFailedList: (list, n) => `❌ <b>失败号码</b>（${n}）：\n${list}${n > 15 ? '\n… 完整列表见下方 CSV。' : ''}`,
    btnEmail: (e) => (e ? `✉️ 传真邮箱：${e}` : '✉️ 添加传真邮箱（PDF 副本）'),
    askEmail: '✉️ 请发送接收每份传真 PDF 副本的邮箱地址（输入 <b>off</b> 停止邮件副本）。',
    emailSaved: (e) => (e ? `✅ 收到的传真也会发送到 ${esc(e)}。` : '✅ 已关闭邮件副本。'),
    badEmail: '⚠️ 邮箱格式不正确，请重试，例如 name@example.com。',
    btnPdf: (i) => `📄 PDF ${i}`,
    btnBulk: '📤 群发传真（最多 500 个号码）',
    askBulk: '📤 <b>群发传真</b>\n\n粘贴最多 500 个传真号码（每行一个，带国家代码），或发送包含号码的 .csv / .txt 文件。',
    bulkList: (n, bad) => `✅ 已添加 ${n} 个号码${bad ? ` · 跳过 ${bad} 个无效号码` : ''}。`,
    bulkQuote: (q) => `📠 准备向 <b>${q.recipients}</b> 个号码各发送 <b>${q.pagesEach}</b> 页（共 ${q.pages} 页）。\n\n🆓 免费：${q.freePages} · 💵 付费：${q.paidPages} × $${PAGE_PRICE} = <b>$${q.cost.toFixed(2)}</b>\n<i>优先使用免费页数，失败的传真不收费。</i>`,
    bulkStarted: (n) => `📤 已开始向 ${n} 个号码群发传真，完成后会发送汇总。`,
    bulkDone: (b) => `📠 <b>群发传真${b.status === 'cancelled' ? '已停止' : '已完成'}</b> — ${fmt(b.phoneNumber)}\n✅ 送达：${b.delivered}\n❌ 失败：${b.failed + b.startFailed}${b.status === 'cancelled' ? `\n⏹ 未发送：${b.total - b.cursor}` : ''}\n💵 扣费：$${Number(b.cost || 0).toFixed(2)}`,
  },
  hi: {
    btnFax: '📠 फैक्स', btnSend: '📤 फैक्स भेजें', btnLineOn: '📥 फैक्स लाइन: चालू — वॉइस पर लौटें', btnLineOff: '📥 फैक्स लाइन चालू करें (फैक्स पाएँ)', btnRecent: '🗂 हाल के फैक्स', btnConfirm: '✅ फैक्स भेजें', btnCancel: '❌ रद्द करें',
    menu: (n, u, line) => `📠 <b>फैक्स</b> — ${fmt(n)}\n\n🆓 इस प्लान माह बचे मुफ़्त पेज: <b>${u.left}/${u.free}</b>\n💵 उसके बाद: <b>$${PAGE_PRICE}/पेज</b> (भेजा या पाया) वॉलेट से\n\n📥 फैक्स लाइन: <b>${line ? 'चालू' : 'बंद'}</b>\n${line ? '<i>यह नंबर अभी फैक्स पा रहा है, वॉइस कॉल रुकी हैं।</i>' : '<i>फैक्स पाने के लिए चालू करें। चालू रहने तक वॉइस कॉल रुकेंगी।</i>'}`,
    askTo: '📤 देश कोड के साथ फैक्स नंबर दर्ज करें (जैसे +14155550100):',
    badTo: (m) => `⚠️ ${m}`,
    askDoc: (to) => `📎 अब <b>${fmt(to)}</b> पर भेजने के लिए PDF या फ़ोटो भेजें।`,
    needDoc: '📎 कृपया PDF फ़ाइल या फ़ोटो भेजें।',
    quote: (to, q) => `📠 <b>${fmt(to)}</b> पर <b>${q.pages}</b> पेज भेजने के लिए तैयार।\n\n🆓 मुफ़्त: ${q.freePages} · 💵 सशुल्क: ${q.paidPages} × $${PAGE_PRICE} = <b>$${q.cost.toFixed(2)}</b>\n<i>फैक्स पहुँचने के बाद ही शुल्क लगेगा।</i>`,
    queued: (to) => `📤 ${fmt(to)} पर फैक्स भेजा जा रहा है। पहुँचने पर सूचना मिलेगी।`,
    delivered: (to, pages, cost) => `✅ <b>फैक्स पहुँचा</b> ${fmt(to)} — ${pages} पेज${cost > 0 ? ` · $${cost.toFixed(2)} शुल्क` : ' · मुफ़्त'}`,
    failed: (to, why) => `❌ <b>${fmt(to)} पर फैक्स विफल</b>${why ? `\nकारण: ${esc(why)}` : ''}\nकोई शुल्क नहीं।`,
    received: (from, to, pages, cost) => `📠 <b>फैक्स प्राप्त</b>\nप्रेषक: ${fmt(from)}\nप्राप्तकर्ता: ${fmt(to)}\nपेज: ${pages}${cost > 0 ? ` · $${cost.toFixed(2)} शुल्क` : ' · मुफ़्त'}`,
    lineOn: (n) => `📥 ${fmt(n)} की फैक्स लाइन चालू। फैक्स यहाँ PDF में आएँगे। वॉइस कॉल रुकी हैं।`,
    lineOff: (n) => `📞 ${fmt(n)} वापस वॉइस पर है। अब फैक्स नहीं आएँगे।`,
    none: '🗂 अभी कोई फैक्स नहीं।',
    cancelled: '❌ फैक्स रद्द।',
    held: (from, pages, cost) => `📠 <b>फैक्स प्राप्त</b> ${fmt(from)} से — ${pages} पेज।\nमुफ़्त पेज खत्म हो गए हैं और वॉलेट <b>$${cost.toFixed(2)}</b> नहीं भर सकता। टॉप-अप करें, फैक्स अपने-आप यहाँ आ जाएगा।`,
    mediaFailed: (from) => `⚠️ ${fmt(from)} से फैक्स आया, पर दस्तावेज़ डाउनलोड नहीं हो सका। कोई शुल्क नहीं।`,
    lineAutoOff: (n) => `📞 ${fmt(n)} अब सक्रिय Business प्लान पर नहीं है, इसलिए फैक्स लाइन बंद कर दी गई और वॉइस कॉल फिर से चालू हैं।`,
    emailHint: '✉️ टिप: 📠 फैक्स → ✉️ फैक्स ईमेल में ईमेल जोड़ें ताकि PDF कॉपी ईमेल पर भी मिले।',
    bulkFailedList: (list, n) => `❌ <b>विफल नंबर</b> (${n}):\n${list}${n > 15 ? '\n… पूरी सूची नीचे CSV में।' : ''}`,
    btnEmail: (e) => (e ? `✉️ फैक्स ईमेल: ${e}` : '✉️ फैक्स ईमेल जोड़ें (PDF कॉपी)'),
    askEmail: '✉️ वह ईमेल भेजें जिस पर हर प्राप्त फैक्स की PDF कॉपी जाए (या ईमेल कॉपी बंद करने के लिए <b>off</b> लिखें)।',
    emailSaved: (e) => (e ? `✅ प्राप्त फैक्स ${esc(e)} पर भी भेजे जाएँगे।` : '✅ ईमेल कॉपी बंद।'),
    badEmail: '⚠️ यह ईमेल पता सही नहीं लगता। फिर कोशिश करें, जैसे name@example.com।',
    btnPdf: (i) => `📄 PDF ${i}`,
    btnBulk: '📤 बल्क फैक्स (500 नंबर तक)',
    askBulk: '📤 <b>बल्क फैक्स</b>\n\n500 तक फैक्स नंबर पेस्ट करें (हर लाइन में एक, देश कोड सहित) या नंबरों वाली .csv / .txt फ़ाइल भेजें।',
    bulkList: (n, bad) => `✅ ${n} नंबर जोड़े गए${bad ? ` · ${bad} छोड़े (अमान्य)` : ''}।`,
    bulkQuote: (q) => `📠 <b>${q.recipients}</b> नंबरों पर <b>${q.pagesEach}</b> पेज भेजने के लिए तैयार (कुल ${q.pages} पेज)।\n\n🆓 मुफ़्त: ${q.freePages} · 💵 सशुल्क: ${q.paidPages} × $${PAGE_PRICE} = <b>$${q.cost.toFixed(2)}</b>\n<i>पहले मुफ़्त पेज लगेंगे। विफल फैक्स का शुल्क नहीं।</i>`,
    bulkStarted: (n) => `📤 ${n} नंबरों पर बल्क फैक्स शुरू। पूरा होने पर सारांश मिलेगा।`,
    bulkDone: (b) => `📠 <b>बल्क फैक्स ${b.status === 'cancelled' ? 'रोका गया' : 'पूरा'}</b> — ${fmt(b.phoneNumber)}\n✅ पहुँचे: ${b.delivered}\n❌ विफल: ${b.failed + b.startFailed}${b.status === 'cancelled' ? `\n⏹ नहीं भेजे: ${b.total - b.cursor}` : ''}\n💵 शुल्क: $${Number(b.cost || 0).toFixed(2)}`,
  },
  fa: {
    btnFax: '📠 فکس', btnSend: '📤 ارسال فکس', btnLineOn: '📥 خط فکس: روشن — بازگشت به تماس صوتی', btnLineOff: '📥 روشن کردن خط فکس (دریافت فکس)', btnRecent: '🗂 فکس‌های اخیر', btnConfirm: '✅ ارسال فکس', btnCancel: '❌ لغو',
    menu: (n, u, line) => `📠 <b>فکس</b> — ${fmt(n)}\n\n🆓 صفحات رایگان باقی‌مانده در این ماه طرح: <b>${u.left}/${u.free}</b>\n💵 پس از آن: <b>$${PAGE_PRICE} برای هر صفحه</b> (ارسال یا دریافت) از کیف پول\n\n📥 خط فکس: <b>${line ? 'روشن' : 'خاموش'}</b>\n${line ? '<i>این شماره اکنون فکس دریافت می‌کند و تماس صوتی نمی‌پذیرد.</i>' : '<i>برای دریافت فکس روشنش کنید. تا وقتی روشن است، تماس‌های صوتی متوقف می‌شوند.</i>'}`,
    askTo: '📤 شماره فکس مقصد را با کد کشور وارد کنید (مثلاً +14155550100):',
    badTo: (m) => `⚠️ ${m}`,
    askDoc: (to) => `📎 حالا PDF یا عکسی را که باید به <b>${fmt(to)}</b> فکس شود بفرستید.`,
    needDoc: '📎 لطفاً یک فایل PDF یا عکس بفرستید.',
    quote: (to, q) => `📠 آماده ارسال <b>${q.pages}</b> صفحه به <b>${fmt(to)}</b>.\n\n🆓 رایگان: ${q.freePages} · 💵 پولی: ${q.paidPages} × $${PAGE_PRICE} = <b>$${q.cost.toFixed(2)}</b>\n<i>هزینه فقط پس از تحویل فکس کسر می‌شود.</i>`,
    queued: (to) => `📤 فکس به ${fmt(to)} در راه است. پس از تحویل به شما خبر می‌دهیم.`,
    delivered: (to, pages, cost) => `✅ <b>فکس تحویل شد</b> به ${fmt(to)} — ${pages} صفحه${cost > 0 ? ` · $${cost.toFixed(2)} کسر شد` : ' · رایگان'}`,
    failed: (to, why) => `❌ <b>ارسال فکس به ${fmt(to)} ناموفق بود</b>${why ? `\nدلیل: ${esc(why)}` : ''}\nهزینه‌ای کسر نشد.`,
    received: (from, to, pages, cost) => `📠 <b>فکس دریافت شد</b>\nاز: ${fmt(from)}\nبه: ${fmt(to)}\nصفحات: ${pages}${cost > 0 ? ` · $${cost.toFixed(2)} کسر شد` : ' · رایگان'}`,
    lineOn: (n) => `📥 خط فکس ${fmt(n)} روشن شد. فکس‌ها به صورت PDF اینجا می‌رسند. تماس‌های صوتی متوقف شدند.`,
    lineOff: (n) => `📞 ${fmt(n)} به حالت تماس صوتی برگشت و دیگر فکس دریافت نمی‌کند.`,
    none: '🗂 هنوز فکسی ندارید.',
    cancelled: '❌ فکس لغو شد.',
    btnBulk: '📤 فکس گروهی (تا ۵۰۰ شماره)',
    askBulk: '📤 <b>فکس گروهی</b>\n\nتا ۵۰۰ شماره فکس را (هر خط یک شماره، با کد کشور) بچسبانید یا یک فایل .csv / .txt بفرستید.',
    bulkList: (n, bad) => `✅ ${n} شماره اضافه شد${bad ? ` · ${bad} مورد نامعتبر رد شد` : ''}.`,
    bulkQuote: (q) => `📠 آماده ارسال <b>${q.pagesEach}</b> صفحه به <b>${q.recipients}</b> شماره (مجموعاً ${q.pages} صفحه).\n\n🆓 رایگان: ${q.freePages} · 💵 پولی: ${q.paidPages} × $${PAGE_PRICE} = <b>$${q.cost.toFixed(2)}</b>\n<i>اول صفحات رایگان مصرف می‌شود. فکس‌های ناموفق هزینه ندارند.</i>`,
    bulkStarted: (n) => `📤 فکس گروهی به ${n} شماره آغاز شد. در پایان یک گزارش دریافت می‌کنید.`,
    bulkDone: (b) => `📠 <b>فکس گروهی ${b.status === 'cancelled' ? 'متوقف شد' : 'تمام شد'}</b> — ${fmt(b.phoneNumber)}\n✅ تحویل‌شده: ${b.delivered}\n❌ ناموفق: ${b.failed + b.startFailed}${b.status === 'cancelled' ? `\n⏹ ارسال‌نشده: ${b.total - b.cursor}` : ''}\n💵 کسرشده: $${Number(b.cost || 0).toFixed(2)}`,
    held: (from, pages, cost) => `📠 <b>فکس دریافت شد</b> از ${fmt(from)} — ${pages} صفحه.\nصفحات رایگان تمام شده و کیف پول <b>$${cost.toFixed(2)}</b> را پوشش نمی‌دهد. شارژ کنید تا فکس خودکار اینجا برسد.`,
    mediaFailed: (from) => `⚠️ فکسی از ${fmt(from)} رسید اما سند آن دانلود نشد. هزینه‌ای کسر نشد.`,
    lineAutoOff: (n) => `📞 ${fmt(n)} دیگر طرح Business فعال ندارد، پس خط فکس خاموش شد و دوباره تماس صوتی می‌پذیرد.`,
    emailHint: '✉️ نکته: در 📠 فکس → ✉️ ایمیل فکس یک ایمیل اضافه کنید تا نسخه PDF هم برایتان ایمیل شود.',
    bulkFailedList: (list, n) => `❌ <b>شماره‌های ناموفق</b> (${n}):\n${list}${n > 15 ? '\n… فهرست کامل در فایل CSV زیر.' : ''}`,
    btnEmail: (e) => (e ? `✉️ ایمیل فکس: ${e}` : '✉️ افزودن ایمیل فکس (نسخه PDF)'),
    askEmail: '✉️ ایمیلی را بفرستید که نسخه PDF هر فکس دریافتی به آن ارسال شود (یا برای توقف <b>off</b> بنویسید).',
    emailSaved: (e) => (e ? `✅ فکس‌های دریافتی به ${esc(e)} هم ایمیل می‌شوند.` : '✅ ارسال ایمیل خاموش شد.'),
    badEmail: '⚠️ این آدرس ایمیل معتبر به نظر نمی‌رسد. دوباره امتحان کنید، مثلاً name@example.com.',
    btnPdf: (i) => `📄 PDF ${i}`,
  },
}
const PATH = '📞 Cloud IVR + SIP → 📋 My Plans → your number → 📠 Fax'
const EXTRA = {
  en: {
    btnCover: '📝 Add a cover page',
    askCover: '📝 <b>Cover page</b> (counts as 1 page)\n\nSend the details in one message, one per line:\n1️⃣ Your name\n2️⃣ Recipient name\n3️⃣ Subject\n4️⃣ Note (any further lines)\n\nUse <b>-</b> to leave a line empty. Your fax number, page count and date are added for you. Latin letters only.',
    coverAdded: '✅ Cover page added.',
    lineWarn: (n, what) => `⚠️ <b>Turn on the fax line for ${fmt(n)}?</b>\n\nThis number is set up to take <b>calls</b> with your ${what}. A number can do calls <b>or</b> receive faxes — not both at once.\n\nIf you turn the fax line on, callers will hear fax tones instead of your ${what} until you switch it back to voice.`,
    btnLineYes: '📥 Turn on fax line anyway',
    btnKeepVoice: '📞 Keep taking calls',
    voiceKept: (n) => `📞 Fax line left off for ${fmt(n)} — it keeps taking calls as before.`,
    voiceOnFax: (n, what) => `📞 <b>Callers may be hitting fax tones on ${fmt(n)}</b>\n\nIts fax line is ON, so the number answers as a fax machine and your ${what} is paused. We've seen incoming <b>calls</b> on it but no fax in the last day.\n\nIf you're done receiving faxes, open the number → 📠 Fax → switch the fax line back to voice so callers reach your ${what} again.`,
    announce: (list) => `📠 <b>New: Fax on your Business number</b>\n\nYou can now send and receive faxes on ${list}.\n\n🆓 <b>${FREE_PAGES} free pages every month</b> per number (sent + received), then $${PAGE_PRICE}/page.\n📤 Send a PDF or photo to one number or up to ${BULK_MAX} at once, with an optional cover page.\n📥 Turn on the Fax line to get faxes here as PDF.\n\nOpen: ${PATH}`,
  },
  fr: {
    btnCover: '📝 Ajouter une page de garde',
    askCover: '📝 <b>Page de garde</b> (compte comme 1 page)\n\nEnvoyez les infos en un message, une par ligne :\n1️⃣ Votre nom\n2️⃣ Nom du destinataire\n3️⃣ Objet\n4️⃣ Note (lignes suivantes)\n\nMettez <b>-</b> pour laisser une ligne vide. Votre numéro de fax, le nombre de pages et la date sont ajoutés automatiquement. Lettres latines uniquement.',
    coverAdded: '✅ Page de garde ajoutée.',
    lineWarn: (n, what) => `⚠️ <b>Activer la ligne fax pour ${fmt(n)} ?</b>\n\nCe numéro est configuré pour prendre les <b>appels</b> avec votre ${what}. Un numéro peut prendre les appels <b>ou</b> recevoir des fax, pas les deux à la fois.\n\nSi vous activez la ligne fax, les appelants entendront une tonalité de fax au lieu de votre ${what} jusqu’à ce que vous reveniez à la voix.`,
    btnLineYes: '📥 Activer la ligne fax quand même',
    btnKeepVoice: '📞 Continuer à prendre les appels',
    voiceKept: (n) => `📞 Ligne fax laissée désactivée pour ${fmt(n)} — il continue de prendre les appels.`,
    voiceOnFax: (n, what) => `📞 <b>Des appelants tombent peut-être sur une tonalité de fax sur ${fmt(n)}</b>\n\nSa ligne fax est activée : le numéro répond comme un fax et votre ${what} est suspendu. Nous avons vu des <b>appels</b> mais aucun fax depuis un jour.\n\nSi vous n’attendez plus de fax, ouvrez le numéro → 📠 Fax → repassez la ligne fax en voix pour que les appelants retrouvent votre ${what}.`,
    announce: (list) => `📠 <b>Nouveau : le fax sur votre numéro Business</b>\n\nVous pouvez maintenant envoyer et recevoir des fax sur ${list}.\n\n🆓 <b>${FREE_PAGES} pages gratuites chaque mois</b> par numéro (envoyées + reçues), puis ${PAGE_PRICE} $/page.\n📤 Envoyez un PDF ou une photo à un numéro ou jusqu’à ${BULK_MAX} à la fois, avec page de garde en option.\n📥 Activez la ligne fax pour recevoir les fax ici en PDF.\n\nOuvrir : ${PATH}`,
  },
  zh: {
    btnCover: '📝 添加封面页',
    askCover: '📝 <b>封面页</b>（计为 1 页）\n\n请在一条消息中逐行发送：\n1️⃣ 您的姓名\n2️⃣ 收件人姓名\n3️⃣ 主题\n4️⃣ 备注（其余各行）\n\n用 <b>-</b> 留空某行。您的传真号码、页数和日期会自动添加。仅支持拉丁字母。',
    coverAdded: '✅ 已添加封面页。',
    lineWarn: (n, what) => `⚠️ <b>要为 ${fmt(n)} 开启传真线路吗？</b>\n\n此号码已设置用您的${what}接听<b>来电</b>。一个号码只能接电话<b>或</b>收传真，不能同时进行。\n\n如果开启传真线路，来电者会听到传真提示音而不是您的${what}，直到您切回语音。`,
    btnLineYes: '📥 仍然开启传真线路',
    btnKeepVoice: '📞 继续接听来电',
    voiceKept: (n) => `📞 ${fmt(n)} 的传真线路保持关闭——继续像以前一样接听来电。`,
    voiceOnFax: (n, what) => `📞 <b>${fmt(n)} 的来电者可能听到传真提示音</b>\n\n它的传真线路已开启，号码以传真机方式应答，您的${what}被暂停。过去一天我们看到有<b>来电</b>但没有传真。\n\n如果您不再接收传真，请打开该号码 → 📠 传真 → 将传真线路切回语音，让来电者重新接通您的${what}。`,
    announce: (list) => `📠 <b>新功能：Business 号码支持传真</b>\n\n现在可以在 ${list} 上收发传真。\n\n🆓 每个号码<b>每月 ${FREE_PAGES} 页免费</b>（发送 + 接收），之后每页 $${PAGE_PRICE}。\n📤 可将 PDF 或照片发送到一个号码或一次最多 ${BULK_MAX} 个号码，可选封面页。\n📥 开启传真线路即可在这里收到 PDF 传真。\n\n打开：${PATH}`,
  },
  hi: {
    btnCover: '📝 कवर पेज जोड़ें',
    askCover: '📝 <b>कवर पेज</b> (1 पेज गिना जाएगा)\n\nएक ही संदेश में हर लाइन पर भेजें:\n1️⃣ आपका नाम\n2️⃣ प्राप्तकर्ता का नाम\n3️⃣ विषय\n4️⃣ नोट (बाकी लाइनें)\n\nकोई लाइन खाली छोड़ने के लिए <b>-</b> लिखें। आपका फैक्स नंबर, पेज संख्या और तारीख अपने-आप जुड़ते हैं। केवल लैटिन अक्षर।',
    coverAdded: '✅ कवर पेज जोड़ा गया।',
    lineWarn: (n, what) => `⚠️ <b>${fmt(n)} के लिए फैक्स लाइन चालू करें?</b>\n\nयह नंबर आपके ${what} से <b>कॉल</b> लेने के लिए सेट है। एक नंबर या तो कॉल ले सकता है <b>या</b> फैक्स पा सकता है — एक साथ दोनों नहीं।\n\nफैक्स लाइन चालू करने पर, जब तक आप वापस वॉइस पर न लौटें, कॉल करने वालों को आपके ${what} के बजाय फैक्स टोन सुनाई देगी।`,
    btnLineYes: '📥 फिर भी फैक्स लाइन चालू करें',
    btnKeepVoice: '📞 कॉल लेते रहें',
    voiceKept: (n) => `📞 ${fmt(n)} की फैक्स लाइन बंद रखी गई — यह पहले की तरह कॉल लेता रहेगा।`,
    voiceOnFax: (n, what) => `📞 <b>${fmt(n)} पर कॉल करने वालों को फैक्स टोन मिल सकती है</b>\n\nइसकी फैक्स लाइन चालू है, इसलिए नंबर फैक्स मशीन की तरह जवाब देता है और आपका ${what} रुका है। पिछले एक दिन में इस पर <b>कॉल</b> आईं पर कोई फैक्स नहीं।\n\nअगर आपको अब फैक्स नहीं चाहिए, तो नंबर खोलें → 📠 फैक्स → फैक्स लाइन वापस वॉइस पर करें ताकि कॉल करने वाले फिर आपके ${what} तक पहुँचें।`,
    announce: (list) => `📠 <b>नया: आपके Business नंबर पर फैक्स</b>\n\nअब आप ${list} पर फैक्स भेज और पा सकते हैं।\n\n🆓 हर नंबर पर <b>हर महीने ${FREE_PAGES} मुफ़्त पेज</b> (भेजे + पाए), फिर $${PAGE_PRICE}/पेज।\n📤 PDF या फ़ोटो एक नंबर या एक साथ ${BULK_MAX} नंबरों तक भेजें, वैकल्पिक कवर पेज के साथ।\n📥 फैक्स लाइन चालू करें और फैक्स यहाँ PDF में पाएँ।\n\nखोलें: ${PATH}`,
  },
  fa: {
    btnCover: '📝 افزودن صفحه جلد',
    askCover: '📝 <b>صفحه جلد</b> (۱ صفحه حساب می‌شود)\n\nجزئیات را در یک پیام و هر کدام در یک خط بفرستید:\n1️⃣ نام شما\n2️⃣ نام گیرنده\n3️⃣ موضوع\n4️⃣ یادداشت (خطوط بعدی)\n\nبرای خالی گذاشتن یک خط <b>-</b> بنویسید. شماره فکس، تعداد صفحات و تاریخ خودکار اضافه می‌شوند. فقط حروف لاتین.',
    coverAdded: '✅ صفحه جلد اضافه شد.',
    lineWarn: (n, what) => `⚠️ <b>خط فکس برای ${fmt(n)} روشن شود؟</b>\n\nاین شماره برای پاسخ‌گویی به <b>تماس‌ها</b> با ${what} شما تنظیم شده است. یک شماره یا می‌تواند تماس بگیرد <b>یا</b> فکس دریافت کند — نه هر دو با هم.\n\nاگر خط فکس را روشن کنید، تماس‌گیرندگان تا زمانی که به حالت صوتی برنگردید، به جای ${what} شما صدای فکس می‌شنوند.`,
    btnLineYes: '📥 با این حال خط فکس روشن شود',
    btnKeepVoice: '📞 ادامه پاسخ به تماس‌ها',
    voiceKept: (n) => `📞 خط فکس ${fmt(n)} خاموش ماند — مثل قبل تماس‌ها را پاسخ می‌دهد.`,
    voiceOnFax: (n, what) => `📞 <b>ممکن است تماس‌گیرندگان روی ${fmt(n)} صدای فکس بشنوند</b>\n\nخط فکس آن روشن است، پس شماره مانند دستگاه فکس پاسخ می‌دهد و ${what} شما متوقف شده است. در یک روز گذشته <b>تماس</b> دیده‌ایم اما هیچ فکسی نه.\n\nاگر دیگر فکس نمی‌خواهید، شماره را باز کنید → 📠 فکس → خط فکس را به حالت صوتی برگردانید تا تماس‌گیرندگان دوباره به ${what} شما برسند.`,
    announce: (list) => `📠 <b>جدید: فکس روی شماره Business شما</b>\n\nاکنون می‌توانید روی ${list} فکس ارسال و دریافت کنید.\n\n🆓 <b>${FREE_PAGES} صفحه رایگان در هر ماه</b> برای هر شماره (ارسال + دریافت)، سپس $${PAGE_PRICE} برای هر صفحه.\n📤 PDF یا عکس را به یک شماره یا تا ${BULK_MAX} شماره همزمان بفرستید، با صفحه جلد اختیاری.\n📥 خط فکس را روشن کنید تا فکس‌ها به صورت PDF اینجا برسند.\n\nباز کنید: ${PATH}`,
  },
}
for (const [l, v] of Object.entries(EXTRA)) Object.assign(TXT[l], v)

// Telnyx failure_reason → plain-language reason (users never see raw codes).
const REASON_OF = {
  notFax: ['fax_initial_communication_timeout', 'receiver_no_response', 'receiver_incompatible_destination', 'receiver_recovery_on_timer_expire'],
  busy: ['user_busy', 'receiver_busy'],
  noAnswer: ['receiver_no_answer', 'no_answer', 'timeout'],
  badNumber: ['destination_invalid', 'receiver_invalid_number_format', 'receiver_unallocated_number', 'destination_unreachable', 'invalid_number'],
  declined: ['receiver_decline', 'call_rejected', 'receiver_call_rejected'],
  dropped: ['receiver_call_dropped', 'receiver_communication_error', 'fax_signaling_error', 'invalid_ecm_response_from_receiver', 'fax_communication_error'],
  ours: ['service_unavailable', 'connection_channel_limit_exceeded', 'user_channel_limit_exceeded', 'outbound_profile_channel_limit_exceeded', 'outbound_profile_daily_spend_limit_exceeded', 'no_outbound_profile', 'account_disabled', 'destination_not_in_countries_whitelist', 'destination_not_in_service_plan'],
}
const REASONS = {
  en: { notFax: 'The number answered, but no fax machine responded. Check that it is a fax line that is switched on, then try again.', busy: 'The fax line was busy. Please try again in a few minutes.', noAnswer: 'Nobody answered. Check the fax machine is on, then try again.', badNumber: 'This number can’t be reached. Check the fax number and country code.', declined: 'The receiving side declined the call. Check with the recipient, then try again.', dropped: 'The connection dropped part-way. Please try again — if it keeps happening, ask the recipient to check their fax line.', ours: 'Our fax service couldn’t place the call right now. Please try again shortly or message support.', other: 'The fax couldn’t be completed. Please try again.' },
  fr: { notFax: 'Le numéro a répondu, mais aucun fax n’a répondu. Vérifiez qu’il s’agit d’une ligne fax allumée, puis réessayez.', busy: 'La ligne fax était occupée. Réessayez dans quelques minutes.', noAnswer: 'Pas de réponse. Vérifiez que le fax est allumé, puis réessayez.', badNumber: 'Ce numéro est injoignable. Vérifiez le numéro de fax et l’indicatif du pays.', declined: 'Le destinataire a refusé l’appel. Vérifiez avec lui, puis réessayez.', dropped: 'La connexion a été coupée en cours d’envoi. Réessayez — si cela se répète, demandez au destinataire de vérifier sa ligne fax.', ours: 'Notre service fax n’a pas pu passer l’appel pour le moment. Réessayez bientôt ou contactez le support.', other: 'Le fax n’a pas pu être envoyé. Réessayez.' },
  zh: { notFax: '对方号码已接通，但没有传真机响应。请确认这是已开启的传真线路，然后重试。', busy: '传真线路忙。请几分钟后重试。', noAnswer: '无人接听。请确认传真机已开启，然后重试。', badNumber: '无法拨通此号码。请检查传真号码和国家代码。', declined: '接收方拒绝了呼叫。请与收件人确认后重试。', dropped: '发送途中连接中断。请重试——如果反复出现，请让收件人检查其传真线路。', ours: '我们的传真服务暂时无法拨出。请稍后重试或联系客服。', other: '传真未能完成。请重试。' },
  hi: { notFax: 'नंबर ने कॉल उठाई, पर कोई फैक्स मशीन नहीं बोली। जाँचें कि यह चालू फैक्स लाइन है, फिर दोबारा भेजें।', busy: 'फैक्स लाइन व्यस्त थी। कुछ मिनट बाद फिर कोशिश करें।', noAnswer: 'किसी ने जवाब नहीं दिया। फैक्स मशीन चालू है यह जाँचें, फिर दोबारा भेजें।', badNumber: 'यह नंबर नहीं लग रहा। फैक्स नंबर और देश कोड जाँचें।', declined: 'प्राप्तकर्ता की ओर से कॉल अस्वीकार हुई। उनसे पूछें, फिर दोबारा भेजें।', dropped: 'भेजते समय कनेक्शन टूट गया। फिर कोशिश करें — बार-बार हो तो प्राप्तकर्ता से फैक्स लाइन जाँचने को कहें।', ours: 'हमारी फैक्स सेवा अभी कॉल नहीं कर सकी। थोड़ी देर बाद कोशिश करें या सपोर्ट से संपर्क करें।', other: 'फैक्स पूरा नहीं हो सका। फिर कोशिश करें।' },
  fa: { notFax: 'شماره پاسخ داد، اما هیچ دستگاه فکسی جواب نداد. مطمئن شوید این یک خط فکس روشن است و دوباره امتحان کنید.', busy: 'خط فکس مشغول بود. چند دقیقه دیگر دوباره امتحان کنید.', noAnswer: 'کسی پاسخ نداد. مطمئن شوید دستگاه فکس روشن است و دوباره امتحان کنید.', badNumber: 'این شماره در دسترس نیست. شماره فکس و کد کشور را بررسی کنید.', declined: 'طرف گیرنده تماس را رد کرد. با گیرنده هماهنگ کنید و دوباره امتحان کنید.', dropped: 'اتصال در میانه ارسال قطع شد. دوباره امتحان کنید — اگر تکرار شد، از گیرنده بخواهید خط فکس خود را بررسی کند.', ours: 'سرویس فکس ما فعلاً نتوانست تماس بگیرد. کمی بعد دوباره امتحان کنید یا با پشتیبانی تماس بگیرید.', other: 'فکس کامل نشد. دوباره امتحان کنید.' },
}
const reasonKey = (code) => Object.keys(REASON_OF).find(k => REASON_OF[k].includes(String(code || '').toLowerCase())) || 'other'
const reasonText = (code, lang = 'en') => (REASONS[lang] || REASONS.en)[reasonKey(code)]
const t = (lang) => ({ ...TXT.en, ...(TXT[lang] || {}) })
// Bot cover message → fields (one per line, "-" = empty, line 4+ = note).
const parseCoverText = (text) => {
  const ln = String(text || '').split('\n').map(x => x.trim())
  const v = (x) => (x && x !== '-' ? x : '')
  return { name: v(ln[0]), recipient: v(ln[1]), subject: v(ln[2]), note: ln.slice(3).map(v).join('\n').trim() }
}

function init({ db, bot, walletOf, log, callControlAppId }) {
  _db = db; if (bot) _bot = bot; _walletOf = walletOf || db.collection('walletOf')
  if (log) _log = log
  if (callControlAppId) _ccApp = callControlAppId
  if (!_sweep) {
    const run = () => resumeBatches().then(maintain).catch(e => _log(`[Fax] maintenance failed: ${e.message}`))
    setTimeout(run, 15000).unref?.()
    _sweep = setInterval(run, 2 * 60000)
    _sweep.unref?.()
  }
}

// Fax runs on standalone fax numbers only (no longer part of the Business plan).
const eligible = (num) => !!num && !!num.faxOnly && num.status === 'active'
const lineOn = (num) => !!num?.faxOnly || num?.features?.faxLine?.enabled === true
// What voice routing is set on this number (so we can warn it'll stop when the fax line is turned on). Returns a label or null.
function voiceRouting(num) {
  const f = num?.features || {}
  if (f.aiAgent?.enabled && phoneConfig.canAccessFeature(num.plan, 'aiAgent')) return 'AI agent'
  if (f.ivr?.enabled && phoneConfig.canAccessFeature(num.plan, 'ivr')) return 'keypad menu (IVR)'
  if (f.ringGroup?.enabled && f.ringGroup?.members?.length && phoneConfig.canAccessFeature(num.plan, 'ringGroup')) return 'ring group'
  if (f.callForwarding?.enabled && f.callForwarding?.forwardTo) return 'call forwarding'
  return null
}

// ── Fax Application (one per brand, found by name; production creates it and keeps its webhook on SELF_URL) ──
async function ensureApp({ create = process.env.SKIP_WEBHOOK_SYNC !== 'true' } = {}) {
  if (_appId) return _appId
  const name = `${brand()} Fax`
  const key = `${name}|fax-account`
  const saved = await col('faxConfig').findOne({ _id: key })
  if (saved?.appId) return (_appId = saved.appId)
  if (dryRun() || !faxAcct.enabled()) return null
  const list = await axios.get(`${BASE}/fax_applications`, { headers: hdrs(), params: { 'filter[application_name][contains]': name, 'page[size]': 50 } })
  let app = (list.data?.data || []).find(a => a.application_name === name)
  const webhook = `${process.env.SELF_URL}/telnyx/fax-webhook`
  if (!app && create) {
    const profiles = await axios.get(`${BASE}/outbound_voice_profiles`, { headers: hdrs() }).catch(() => null)
    let ovp = (profiles?.data?.data || []).find(p => p.enabled)
    if (!ovp) ovp = (await axios.post(`${BASE}/outbound_voice_profiles`, { name: `${name} outbound`, enabled: true }, { headers: hdrs() }).catch(e => { _log(`[Fax] outbound profile create failed: ${e.response?.data?.errors?.[0]?.detail || e.message}`); return null }))?.data?.data
    const r = await axios.post(`${BASE}/fax_applications`, { application_name: name, webhook_event_url: webhook, active: true, ...(ovp ? { outbound: { outbound_voice_profile_id: ovp.id } } : {}) }, { headers: hdrs() })
    app = r.data?.data
    _log(`[Fax] Created Telnyx Fax Application ${app?.id} (${name}) → ${webhook}`)
  } else if (app && create && app.webhook_event_url !== webhook) {
    await axios.patch(`${BASE}/fax_applications/${app.id}`, { webhook_event_url: webhook }, { headers: hdrs() })
    _log(`[Fax] Fax Application webhook → ${webhook}`)
  }
  if (!app?.id) return null
  await col('faxConfig').updateOne({ _id: key }, { $set: { appId: app.id, updatedAt: new Date() } }, { upsert: true })
  return (_appId = app.id)
}

// ── Owner lookup + number record update ──
async function findOwner(phone) {
  const doc = await col('phoneNumbersOf').findOne({ 'val.numbers': { $elemMatch: { phoneNumber: phone, status: { $ne: 'released' } } } })
  const num = (doc?.val?.numbers || []).find(n => n.phoneNumber === phone && n.status !== 'released')
  if (num) return { chatId: String(doc._id), num }
  const f = await col('faxNumbers').findOne({ _id: phone, status: { $ne: 'released' } })
  return f ? { chatId: String(f.chatId), num: f } : null
}
async function findMine(chatId, phone) {
  const doc = await col('phoneNumbersOf').findOne({ _id: chatId })
  return (doc?.val?.numbers || []).find(n => n.phoneNumber === phone && n.status !== 'released') || (await col('faxNumbers').findOne({ _id: phone, chatId: String(chatId), status: { $ne: 'released' } })) || null
}

// ── Free-page allowance: 25 pages per number per plan month (the month ending at expiresAt) ──
const usageKey = (num) => `${num.phoneNumber}|${String(num.expiresAt || new Date().toISOString().slice(0, 7)).slice(0, 10)}`
async function usage(num) {
  const d = await col('faxUsage').findOne({ _id: usageKey(num) })
  const used = d?.pages || 0
  return { used, free: FREE_PAGES, left: Math.max(0, FREE_PAGES - used), pagePrice: PAGE_PRICE, resetsOn: num.expiresAt || null }
}
// Pages already sent/queued but not yet delivered (incl. unsent bulk recipients) — they will use the allowance first.
async function pendingPages(num) {
  const [a] = await col('faxes').aggregate([{ $match: { phoneNumber: num.phoneNumber, direction: 'outbound', settled: { $ne: true }, status: { $ne: 'failed' } } }, { $group: { _id: null, p: { $sum: '$pages' } } }]).toArray()
  const bs = await col('faxBatches').find({ phoneNumber: num.phoneNumber, status: 'running' }, { projection: { cursor: 1, total: 1, pages: 1 } }).toArray()
  return (a?.p || 0) + bs.reduce((s, b) => s + Math.max(0, b.total - b.cursor) * b.pages, 0)
}
async function quote(num, pages) {
  const { left } = await usage(num)
  const pending = await pendingPages(num)
  const freePages = Math.min(pages, Math.max(0, left - pending))
  const paidPages = pages - freePages
  return { pages, freePages, paidPages, cost: cents(paidPages * PAGE_PRICE), pendingCost: cents(Math.max(0, pending - left) * PAGE_PRICE) }
}
async function consume(num, pages) {
  const after = await col('faxUsage').findOneAndUpdate({ _id: usageKey(num) }, { $inc: { pages }, $setOnInsert: { phoneNumber: num.phoneNumber, createdAt: new Date() } }, { upsert: true, returnDocument: 'after', includeResultMetadata: false })
  const before = (after?.pages || pages) - pages
  const freePages = Math.max(0, Math.min(pages, FREE_PAGES - before))
  return { freePages, paidPages: pages - freePages, cost: cents((pages - freePages) * PAGE_PRICE) }
}

// Charges a fax exactly once (webhook retries are no-ops) → { freePages, paidPages, cost }. With hold, a received fax
// the wallet can't cover is kept (held) instead — maintain() charges and delivers it after a top-up.
async function settle(fax, num, pages, { hold = false } = {}) {
  const claimed = await col('faxes').findOneAndUpdate({ _id: fax._id, settled: { $ne: true } }, { $set: { settled: true } }, { includeResultMetadata: false })
  if (!claimed) return { freePages: fax.freePages || 0, paidPages: fax.paidPages || 0, cost: fax.cost || 0 }
  const q = await consume(num, pages)
  if (q.cost > 0 && hold && ((await getBalance(_walletOf, fax.chatId)).usdBal || 0) < q.cost) {
    await col('faxes').updateOne({ _id: fax._id }, { $set: { pages, ...q, held: true, settledAt: new Date() } })
    return { ...q, held: true }
  }
  if (q.cost > 0) {
    await forceWalletDebit(_walletOf, fax.chatId, q.cost, {
      type: 'fax', callType: fax.direction === 'inbound' ? 'Fax_Received' : 'Fax_Sent', callRef: `fax:${fax._id}`,
      description: `Fax ${fax.direction === 'inbound' ? 'received from' : 'sent to'} ${fax.direction === 'inbound' ? fax.from : fax.to} — ${q.paidPages} paid page(s) × $${PAGE_PRICE}`,
      destination: fax.direction === 'inbound' ? fax.from : fax.to, phoneNumber: num.phoneNumber,
    })
  }
  await col('faxes').updateOne({ _id: fax._id }, { $set: { pages, ...q, settledAt: new Date() } })
  return q
}

// ── Documents: PDF as-is, JPG/PNG photo → one letter-size page ──
async function toPdf(buf) {
  if (!buf?.length) throw new FaxError('empty', 'The file is empty.')
  if (buf.length > MAX_BYTES) throw new FaxError('too_big', 'Files must be under 10 MB.')
  if (buf.slice(0, 4).toString() === '%PDF') {
    let doc
    try { doc = await PDFDocument.load(buf, { ignoreEncryption: true }) } catch (_) { throw new FaxError('bad_file', 'That PDF could not be read. Try saving it again or send a photo.') }
    const pages = doc.getPageCount()
    if (pages > MAX_PAGES) throw new FaxError('too_many_pages', `Faxes can have up to ${MAX_PAGES} pages.`)
    return { pdf: buf, pages }
  }
  const png = buf[0] === 0x89 && buf.slice(1, 4).toString() === 'PNG'
  const jpg = buf[0] === 0xff && buf[1] === 0xd8
  if (!png && !jpg) throw new FaxError('bad_type', 'Send a PDF, JPG or PNG file.')
  const doc = await PDFDocument.create()
  const img = png ? await doc.embedPng(buf) : await doc.embedJpg(buf)
  const W = 612, H = 792, M = 24
  const s = Math.min((W - 2 * M) / img.width, (H - 2 * M) / img.height)
  doc.addPage([W, H]).drawImage(img, { x: (W - img.width * s) / 2, y: (H - img.height * s) / 2, width: img.width * s, height: img.height * s })
  return { pdf: Buffer.from(await doc.save()), pages: 1 }
}

function saveFile(buf, meta) {
  return new Promise((resolve, reject) => {
    const up = bucket().openUploadStream(meta.filename || 'fax.pdf', { contentType: 'application/pdf', metadata: meta })
    up.on('error', reject).on('finish', () => resolve(up.id))
    up.end(buf)
  })
}
async function readFile(fileId) {
  const chunks = []
  for await (const c of bucket().openDownloadStream(new ObjectId(String(fileId)))) chunks.push(c)
  return Buffer.concat(chunks)
}

// Uploads never sent within a day are removed with their file.
async function sweepStages() {
  const old = await col('faxStaged').find({ createdAt: { $lt: new Date(Date.now() - 86400000) } }).limit(100).toArray()
  for (const st of old) {
    await bucket().delete(new ObjectId(String(st.fileId))).catch(() => {})
    await col('faxStaged').deleteOne({ _id: st._id })
  }
}

// ── Optional cover page (first page; counts as a page): sender name, fax number, recipient, subject, note, pages, date ──
const COVER_MAX = { name: 60, recipient: 60, subject: 100, note: 1200 }
const latin = (v, n) => String(v || '').replace(/[\r\t]/g, ' ').replace(/[^\x20-\x7E\u00A0-\u00FF\n]/g, '?').slice(0, n).trim()
function cleanCover(c) {
  if (!c || typeof c !== 'object') return null
  const o = Object.fromEntries(Object.entries(COVER_MAX).map(([k, n]) => [k, latin(c[k], n).replace(/^-$/, '')]))
  if (c.toFax) o.toFax = String(c.toFax).replace(/[^+\d]/g, '').slice(0, 16)
  return o.name || o.recipient || o.subject || o.note ? o : null
}
function wrap(text, font, size, width) {
  const out = []
  for (const para of String(text).split('\n')) {
    let line = ''
    for (const w of para.split(/\s+/)) {
      const tryLine = line ? `${line} ${w}` : w
      if (font.widthOfTextAtSize(tryLine, size) <= width) { line = tryLine; continue }
      if (line) out.push(line)
      line = w
      while (font.widthOfTextAtSize(line, size) > width) { let i = line.length; while (i > 1 && font.widthOfTextAtSize(line.slice(0, i), size) > width) i--; out.push(line.slice(0, i)); line = line.slice(i) }
    }
    out.push(line)
  }
  return out
}
async function coverPdf(c, from, totalPages, date = new Date()) {
  const doc = await PDFDocument.create()
  const [reg, bold] = [await doc.embedFont(StandardFonts.Helvetica), await doc.embedFont(StandardFonts.HelveticaBold)]
  const page = doc.addPage([612, 792])
  const ink = rgb(0, 0, 0), grey = rgb(0.35, 0.35, 0.35), L = 60, W = 492
  page.drawText('FAX', { x: L, y: 700, size: 44, font: bold, color: ink })
  page.drawText(latin(brand(), 40), { x: L + W - reg.widthOfTextAtSize(latin(brand(), 40), 11), y: 712, size: 11, font: reg, color: grey })
  page.drawLine({ start: { x: L, y: 684 }, end: { x: L + W, y: 684 }, thickness: 2, color: ink })
  const rows = [['To', c.recipient], ['To fax', c.toFax ? fmt(c.toFax) : ''], ['From', c.name], ['From fax', fmt(from)], ['Pages', `${totalPages} (including this cover page)`], ['Date', date.toUTCString().replace(/:\d\d GMT$/, ' UTC')]].filter(([, v]) => v)
  let y = 652
  for (const [k, v] of rows) {
    page.drawText(k, { x: L, y, size: 12, font: bold, color: ink })
    page.drawText(latin(v, 80), { x: L + 110, y, size: 12, font: reg, color: ink })
    y -= 26
  }
  if (c.subject) {
    y -= 10
    page.drawText('Subject', { x: L, y, size: 12, font: bold, color: ink })
    for (const ln of wrap(c.subject, reg, 12, W - 110).slice(0, 3)) { page.drawText(ln, { x: L + 110, y, size: 12, font: reg, color: ink }); y -= 18 }
  }
  if (c.note) {
    y -= 16
    page.drawLine({ start: { x: L, y: y + 8 }, end: { x: L + W, y: y + 8 }, thickness: 0.75, color: grey })
    y -= 14
    for (const ln of wrap(c.note, reg, 12, W).slice(0, Math.floor((y - 60) / 17))) { page.drawText(ln, { x: L, y, size: 12, font: reg, color: ink }); y -= 17 }
  }
  return doc
}
async function withCover(pdf, pages, cover, from) {
  const out = await coverPdf(cover, from, pages + 1)
  const src = await PDFDocument.load(pdf, { ignoreEncryption: true })
  for (const pg of await out.copyPages(src, src.getPageIndices())) out.addPage(pg)
  return { pdf: Buffer.from(await out.save()), pages: pages + 1 }
}

// Step 1 (bot + web): store the document (with an optional cover page) and price it → { stageId, pages, quote }.
async function stage({ chatId, num, buffer, cover }) {
  if (!eligible(num)) throw new FaxError('plan_upgrade_required', 'Fax is on the Business plan. Upgrade this number to use it.')
  let { pdf, pages } = await toPdf(buffer)
  const c = cleanCover(cover)
  if (c) ({ pdf, pages } = await withCover(pdf, pages, c, num.phoneNumber))
  sweepStages().catch(() => {})
  const fileId = await saveFile(pdf, { chatId, kind: 'staged' })
  const stageId = crypto.randomUUID()
  await col('faxStaged').insertOne({ _id: stageId, chatId, phoneNumber: num.phoneNumber, fileId, pages, ...(c ? { cover: true } : {}), createdAt: new Date() })
  return { stageId, pages, cover: !!c, quote: await quote(num, pages) }
}
// Bot: add a cover page to an upload that is waiting for confirmation.
async function addCover({ chatId, num, stageId, cover }) {
  if (!eligible(num)) throw planErr()
  const c = cleanCover(cover)
  if (!c) throw new FaxError('bad_cover', 'Add at least your name, the recipient, a subject or a note for the cover page.')
  const st = await getStage(chatId, num, stageId)
  if (st.cover) throw new FaxError('has_cover', 'This fax already has a cover page.')
  const { pdf, pages } = await withCover(await readFile(st.fileId), st.pages, c, num.phoneNumber)
  const fileId = await saveFile(pdf, { chatId, kind: 'staged' })
  const r = await col('faxStaged').findOneAndUpdate({ _id: st._id, cover: { $ne: true } }, { $set: { fileId, pages, cover: true } }, { includeResultMetadata: false })
  if (!r) { await bucket().delete(fileId).catch(() => {}); throw new FaxError('expired', 'That upload expired. Please upload the document again.') }
  await bucket().delete(new ObjectId(String(st.fileId))).catch(() => {})
  return { stageId: st._id, pages, cover: true, quote: await quote(num, pages) }
}

function checkTo(to, from) {
  const n = require('./backup-numbers').norm(String(to || '').trim())
  if (!n || !E164.test(n)) return { error: 'Use the full fax number with country code, e.g. +14155550100.' }
  if (n === from) return { error: 'You can’t fax your own number.' }
  const issue = require('./dial-check').dialIssue(n)
  if (issue) return { error: issue }
  if (phoneConfig.isBlockedPrefix(n)) return { error: `${n} is a blocked premium/satellite destination.` }
  return { to: n }
}

const planErr = () => new FaxError('plan_upgrade_required', 'Fax is on the Business plan. Upgrade this number to use it.')
const getStage = async (chatId, num, stageId) => {
  const st = await col('faxStaged').findOne({ _id: String(stageId || ''), chatId, phoneNumber: num.phoneNumber })
  if (!st) throw new FaxError('expired', 'That upload expired. Please upload the document again.')
  return st
}
// Wallet must cover the paid pages of this send plus paid pages still waiting on earlier sends.
async function coverCost(chatId, q) {
  const need = q.cost + (q.pendingCost || 0)
  if (need <= 0) return
  const { usdBal } = await getBalance(_walletOf, chatId)
  if ((usdBal || 0) < need) throw new FaxError('insufficient_balance', `This fax needs $${need.toFixed(2)} for paid pages${q.pendingCost ? ' (including faxes still sending)' : ''}. Your wallet has $${Number(usdBal || 0).toFixed(2)}.`, { cost: need })
}
const claimStage = async (st) => {
  if (!(await col('faxStaged').findOneAndDelete({ _id: st._id }, { includeResultMetadata: false }))) throw new FaxError('expired', 'That upload expired. Please upload the document again.')
}

// Sends one fax through SignalWire (SignalWire fax numbers) or Telnyx (older numbers), or simulates it in preview → fax record.
async function dispatch({ chatId, num, fileId, pages, to, batchId = null }) {
  let faxId
  if (dryRun()) faxId = `dry_${crypto.randomUUID()}`
  else if (num.provider === 'multitel_fax') {
    try { faxId = await mtFax.sendFax({ from: num.phoneNumber, to, pdf: await readFile(fileId) }) } catch (e) {
      _log(`[Fax] MultiTEL send ${num.phoneNumber} → ${to} failed: ${e.message}`)
      throw new FaxError('send_failed', 'The fax could not be sent. Check the number and try again.')
    }
  } else if (num.provider === 'infobip_fax') {
    try { faxId = await require('./infobip/fax').sendFax({ from: num.phoneNumber, to, fileId }) } catch (e) {
      _log(`[Fax] Infobip/Bird send ${num.phoneNumber} → ${to} failed: ${e.response?.data?.message || e.message}`)
      throw new FaxError('send_failed', 'The fax could not be sent. Check the number and try again.')
    }
  } else if (num.provider === 'signalwire_fax') {
    try { faxId = await swFax.sendFax({ from: num.phoneNumber, to, fileId }) } catch (e) {
      _log(`[Fax] SignalWire send ${num.phoneNumber} → ${to} failed: ${e.response?.data?.message || e.message}`)
      throw new FaxError('send_failed', 'The fax could not be sent. Check the number and try again.')
    }
    if (!faxId) throw new FaxError('send_failed', 'The fax could not be sent. Check the number and try again.')
  } else {
    const appId = await ensureApp()
    if (!appId) throw new FaxError('unavailable', 'Fax is not available right now. Please try again later.')
    const form = new FormData()
    form.append('connection_id', appId)
    form.append('from', num.phoneNumber)
    form.append('to', to)
    form.append('contents', await readFile(fileId), { filename: 'fax.pdf', contentType: 'application/pdf' })
    try {
      const r = await axios.post(`${BASE}/faxes`, form, { headers: { ...hdrs(), ...form.getHeaders() }, maxBodyLength: Infinity, timeout: 60000 })
      faxId = r.data?.data?.id
    } catch (e) {
      _log(`[Fax] send ${num.phoneNumber} → ${to} failed: ${e.response?.data?.errors?.[0]?.detail || e.message}`)
      throw new FaxError('send_failed', 'The fax could not be sent. Check the number and try again.')
    }
  }
  const fax = { _id: faxId, chatId, phoneNumber: num.phoneNumber, direction: 'outbound', from: num.phoneNumber, to, pages, status: 'queued', fileId, ...(batchId ? { batchId } : {}), createdAt: new Date() }
  await col('faxes').insertOne(fax)
  _log(`[Fax] queued ${faxId}: ${num.phoneNumber} → ${to} (${pages} page(s), chatId=${chatId}${batchId ? `, batch=${batchId}` : ''})`)
  if (dryRun()) setTimeout(() => handleEvent({ event_type: 'fax.delivered', payload: { fax_id: faxId, page_count: pages, to, from: num.phoneNumber } }).catch(() => {}), 3000).unref?.()
  return fax
}

// Step 2: send a staged document to one number. Paid pages are charged on delivery.
async function sendStaged({ chatId, num, stageId, to }) {
  if (!eligible(num)) throw planErr()
  const chk = checkTo(to, num.phoneNumber)
  if (chk.error) throw new FaxError('bad_number', chk.error)
  const st = await getStage(chatId, num, stageId)
  await coverCost(chatId, await quote(num, st.pages))
  await claimStage(st)
  try { return publicFax(await dispatch({ chatId, num, fileId: st.fileId, pages: st.pages, to: chk.to })) } catch (e) {
    await col('faxStaged').insertOne(st).catch(() => {})
    throw e
  }
}

// ── Bulk: one document to up to 500 numbers (pasted list or CSV/TXT), sent one by one in the background ──
const BULK_MAX = 500
const gap = () => (dryRun() ? 100 : 1500)
function parseRecipients(text, from) {
  const list = [], invalid = [], seen = new Set()
  for (const raw of String(text || '').split(/[\r\n,;\t|]+|\s+(?=\+)/)) {
    const tk = raw.replace(/["']/g, '').trim()
    if (!tk || !/\d{3}/.test(tk)) continue
    const c = checkTo(tk, from)
    if (c.error) { invalid.push(tk.slice(0, 30)); continue }
    if (!seen.has(c.to)) { seen.add(c.to); list.push(c.to) }
  }
  return { list, invalid }
}
async function bulkQuote({ chatId, num, stageId, recipients }) {
  if (!eligible(num)) throw planErr()
  const { list, invalid } = parseRecipients(recipients, num.phoneNumber)
  if (!list.length) throw new FaxError('no_recipients', 'Add at least one valid fax number with country code, e.g. +14155550100.')
  if (list.length > BULK_MAX) throw new FaxError('too_many', `Bulk fax goes to up to ${BULK_MAX} numbers at a time — you added ${list.length}.`)
  const st = await getStage(chatId, num, stageId)
  return { st, list, invalid, quote: { ...(await quote(num, st.pages * list.length)), recipients: list.length, pagesEach: st.pages } }
}
async function sendBulk({ chatId, num, stageId, recipients }) {
  const { st, list, invalid, quote: q } = await bulkQuote({ chatId, num, stageId, recipients })
  await coverCost(chatId, q)
  await claimStage(st)
  const batch = { _id: crypto.randomUUID(), chatId, phoneNumber: num.phoneNumber, fileId: st.fileId, pages: st.pages, recipients: list, total: list.length, cursor: 0, started: 0, startFailed: 0, delivered: 0, failed: 0, status: 'running', createdAt: new Date() }
  await col('faxBatches').insertOne(batch)
  _log(`[Fax] bulk ${batch._id}: ${num.phoneNumber} → ${list.length} numbers × ${st.pages} page(s) (chatId=${chatId})`)
  runBatch(batch._id)
  return { batch: publicBatch(batch), invalid, quote: q }
}
const _running = new Set()
const sleep = (ms) => new Promise(r => setTimeout(r, ms))
// Claims recipients one at a time ($inc cursor), so two app slots running the same batch never double-send.
async function runBatch(id) {
  if (_running.has(id)) return
  _running.add(id)
  try {
    for (;;) {
      const b = await col('faxBatches').findOneAndUpdate({ _id: id, status: 'running', $expr: { $lt: ['$cursor', '$total'] } }, { $inc: { cursor: 1 }, $set: { updatedAt: new Date() } }, { returnDocument: 'after', includeResultMetadata: false })
      if (!b) break
      const to = b.recipients[b.cursor - 1]
      const num = (await findMine(b.chatId, b.phoneNumber)) || { phoneNumber: b.phoneNumber }
      try {
        await dispatch({ chatId: b.chatId, num, fileId: b.fileId, pages: b.pages, to, batchId: id })
        await col('faxBatches').updateOne({ _id: id }, { $inc: { started: 1 } })
      } catch (e) {
        await col('faxBatches').updateOne({ _id: id }, { $inc: { startFailed: 1 }, $push: { errors: { $each: [{ to, error: e.message }], $slice: -50 } } })
      }
      await sleep(gap())
    }
    await finishBatch(id)
  } catch (e) { _log(`[Fax] bulk ${id} worker error: ${e.message}`) } finally { _running.delete(id) }
}
async function finishBatch(id) {
  const b = await col('faxBatches').findOne({ _id: id })
  if (!b || b.summarySent) return
  const dispatched = b.status === 'cancelled' ? b.cursor : b.total
  if (b.started + b.startFailed < dispatched || b.delivered + b.failed < b.started) return
  const done = await col('faxBatches').findOneAndUpdate({ _id: id, summarySent: { $ne: true } }, { $set: { summarySent: true, status: b.status === 'cancelled' ? 'cancelled' : 'done', finishedAt: new Date() } }, { returnDocument: 'after', includeResultMetadata: false })
  if (!done) return
  const [c] = await col('faxes').aggregate([{ $match: { batchId: id } }, { $group: { _id: null, cost: { $sum: { $ifNull: ['$cost', 0] } } } }]).toArray()
  const lang = await langOf(b.chatId)
  const failed = (await batchReport(b.chatId, id) || []).filter(r => r.status === 'failed')
  const list = failed.length ? `\n\n${t(lang).bulkFailedList(failed.slice(0, 15).map(r => `${fmt(r.to)}${r.reason ? ` — ${esc(String(r.reason).replace(/_/g, ' '))}` : ''}`).join('\n'), failed.length)}` : ''
  await tell(b.chatId, t(lang).bulkDone({ ...done, cost: c?.cost || 0 }) + list, { batchId: id })
  if (failed.length > 15 && !notify.isWebChatId(b.chatId)) {
    await _bot?.sendDocument(b.chatId, Buffer.from(reportCsv(failed)), { caption: `❌ ${failed.length}` }, { filename: `bulk_fax_failed_${String(id).slice(0, 8)}.csv`, contentType: 'text/csv' }).catch(e => _log(`[Fax] bulk report send failed: ${e.message}`))
  }
}
async function cancelBatch(chatId, id) {
  if (!(await col('faxBatches').findOne({ _id: String(id), chatId }, { projection: { _id: 1 } }))) throw new FaxError('not_found', 'Bulk fax not found.')
  const r = await col('faxBatches').findOneAndUpdate({ _id: String(id), chatId, status: 'running' }, { $set: { status: 'cancelled' } }, { returnDocument: 'after', includeResultMetadata: false })
  if (!r) throw new FaxError('not_running', 'This bulk fax has already finished.')
  setTimeout(() => finishBatch(r._id).catch(() => {}), 2000).unref?.()
  return publicBatch(r)
}
// Runs at boot and every 2 min: a recipient claimed but never recorded (process died mid-send) counts as failed once the
// batch has been idle 2 min, then the rest resumes and finished batches get their summary.
async function resumeBatches() {
  const idle = new Date(Date.now() - 2 * 60000)
  if (dryRun()) {
    for (const f of await col('faxes').find({ batchId: { $exists: true }, status: 'queued', createdAt: { $lt: idle } }).limit(500).toArray()) {
      await handleEvent({ event_type: 'fax.delivered', payload: { fax_id: f._id, page_count: f.pages } }).catch(() => {})
    }
  }
  for (const b of await col('faxBatches').find({ status: { $in: ['running', 'cancelled'] }, summarySent: { $ne: true } }, { projection: { recipients: 0 } }).toArray()) {
    if (!b.updatedAt || b.updatedAt < idle) {
      const started = await col('faxes').countDocuments({ batchId: b._id })
      const lost = Math.max(0, b.cursor - started - b.startFailed)
      if (lost || started !== b.started) await col('faxBatches').updateOne({ _id: b._id }, { $set: { started }, $inc: { startFailed: lost } })
    }
    if (b.status === 'running') runBatch(b._id)
    else finishBatch(b._id).catch(() => {})
  }
}
const publicBatch = (b) => ({ id: b._id, phoneNumber: b.phoneNumber, pages: b.pages, total: b.total, sent: b.started, startFailed: b.startFailed, delivered: b.delivered, failed: b.failed, status: b.status, createdAt: b.createdAt })
async function listBatches(chatId, limit = 20) {
  return (await col('faxBatches').find({ chatId }, { projection: { recipients: 0 } }).sort({ createdAt: -1 }).limit(limit).toArray()).map(publicBatch)
}

// ── Fax line: move the number's connection to the Fax Application (receive) or back to voice ──
// Periodic re-apply: fix the Telnyx connection only if it drifted; silent when nothing changed.
async function reapplyLine(chatId, num) {
  const target = await ensureApp()
  const found = target && (await axios.get(`${BASE}/phone_numbers`, { headers: hdrs(), params: { 'filter[phone_number]': num.phoneNumber, 'page[size]': 1 } })).data?.data?.[0]
  if (!found || found.connection_id === target) return false
  await axios.patch(`${BASE}/phone_numbers/${found.id}`, { connection_id: target }, { headers: hdrs() })
  _log(`[Fax] fax line re-applied for ${num.phoneNumber} (chatId=${chatId}) — connection had drifted to ${found.connection_id || 'none'}`)
  return true
}
async function setLine({ chatId, num, enabled, force = false }) {
  if (num?.faxOnly) throw new FaxError('fax_only', 'This is a fax-only number. It always receives faxes and never takes calls.')
  if (!force && !eligible(num)) throw new FaxError('plan_upgrade_required', 'Fax is on the Business plan. Upgrade this number to use it.')
  if (!dryRun()) {
    const target = enabled ? await ensureApp() : _ccApp()
    if (!target) throw new FaxError('unavailable', 'Fax is not available right now. Please try again later.')
    const found = (await axios.get(`${BASE}/phone_numbers`, { headers: hdrs(), params: { 'filter[phone_number]': num.phoneNumber, 'page[size]': 1 } })).data?.data?.[0]
    if (!found) throw new FaxError('unavailable', 'This number could not be switched right now. Please message support.')
    if (found.connection_id !== target) await axios.patch(`${BASE}/phone_numbers/${found.id}`, { connection_id: target }, { headers: hdrs() })
  }
  const faxLine = { enabled: !!enabled, at: new Date().toISOString() }
  await col('phoneNumbersOf').updateOne({ _id: chatId }, { $set: { 'val.numbers.$[n].features.faxLine': faxLine } }, { arrayFilters: [{ 'n.phoneNumber': num.phoneNumber }] })
  _log(`[Fax] fax line ${enabled ? 'ON' : 'OFF'} for ${num.phoneNumber} (chatId=${chatId})`)
  return faxLine
}

// ── Delivery to the owner: bot PDF (web accounts → inbox item), plus email copy ──
async function langOf(chatId) { return (await col('state').findOne({ _id: chatId }, { projection: { userLanguage: 1 } }))?.userLanguage || 'en' }
async function emailOf(chatId) {
  if (notify.isWebChatId(chatId)) return (await col('webAccounts').findOne({ _id: { $in: [chatId, Number(chatId)] } }, { projection: { email: 1 } }))?.email || null
  const s = await col('state').findOne({ _id: chatId }, { projection: { faxEmail: 1, accountEmail: 1, welcomeEmailSentTo: 1, email: 1 } })
  if (s?.faxEmail === false) return null
  return s?.faxEmail || s?.accountEmail || s?.welcomeEmailSentTo || s?.email || null
}
async function tell(chatId, text, meta) {
  if (notify.isWebChatId(chatId)) return notify.push(chatId, text, null, { kind: 'fax', meta: { ...meta, link: '/app/fax' } }).catch(() => {})
  return _bot?.sendMessage(chatId, text, { parse_mode: 'HTML' }).catch(() => {})
}
async function emailCopy(chatId, fax, pdf) {
  const to = await emailOf(chatId)
  if (!to) return false
  const subject = `Fax received from ${fmt(fax.from)} (${fax.pages} page${fax.pages === 1 ? '' : 's'})`
  const html = `<p><b>New fax</b> on ${esc(fmt(fax.to))}</p><p>From: ${esc(fmt(fax.from))}<br/>Pages: ${fax.pages}<br/>Received: ${new Date().toUTCString()}</p><p>The fax is attached as a PDF.</p>`
  const attachments = [{ filename: `fax_${String(fax.from).replace(/\D/g, '')}.pdf`, content: pdf, contentType: 'application/pdf' }]
  try {
    if (notify.isWebChatId(chatId)) return await require('./cloudivr-web/auth').sendMail(to, subject, html, attachments)
    await require('./mailer').send({ from: { name: process.env.MAIL_SENDER_NAME || brand(), address: process.env.MAIL_SENDER }, to, subject, html: require('./sms-app-brand').logoImg(36) + html, attachments })
    return true
  } catch (e) { _log(`[Fax] email copy to ${to} failed: ${e.message}`); return false }
}
// Delivery receipt: a one-page PDF (from, to, pages, sent and delivered time) emailed to the owner.
async function receiptPdf(fax, pages, at) {
  const doc = await PDFDocument.create(), page = doc.addPage([612, 792])
  const font = await doc.embedFont(StandardFonts.Helvetica), bold = await doc.embedFont(StandardFonts.HelveticaBold)
  page.drawText('Fax delivery confirmation', { x: 60, y: 700, size: 22, font: bold })
  const rows = [['Result', 'Delivered'], ['From', fmt(fax.from)], ['To', fmt(fax.to)], ['Pages', String(pages)], ['Sent', new Date(fax.createdAt || at).toUTCString()], ['Delivered', at.toUTCString()], ['Reference', String(fax._id)]]
  rows.forEach(([k, v], i) => { page.drawText(k, { x: 60, y: 640 - i * 30, size: 12, font: bold }); page.drawText(latin(v, 90), { x: 180, y: 640 - i * 30, size: 12, font }) })
  page.drawText(`${brand()}`, { x: 60, y: 80, size: 10, font, color: rgb(0.4, 0.4, 0.4) })
  return Buffer.from(await doc.save())
}
async function emailReceipt(fax, pages, at) {
  const to = await emailOf(fax.chatId)
  if (!to) return false
  const subject = `Fax delivered to ${fmt(fax.to)} (${pages} page${pages === 1 ? '' : 's'})`
  const html = `<p><b>Your fax was delivered.</b></p><p>From: ${esc(fmt(fax.from))}<br/>To: ${esc(fmt(fax.to))}<br/>Pages: ${pages}<br/>Delivered: ${at.toUTCString()}</p><p>The confirmation page is attached.</p>`
  try {
    const attachments = [{ filename: `fax_receipt_${String(fax.to).replace(/\D/g, '')}.pdf`, content: await receiptPdf(fax, pages, at), contentType: 'application/pdf' }]
    if (notify.isWebChatId(fax.chatId)) await require('./cloudivr-web/auth').sendMail(to, subject, html, attachments)
    else await require('./mailer').send({ from: { name: process.env.MAIL_SENDER_NAME || brand(), address: process.env.MAIL_SENDER }, to, subject, html: require('./sms-app-brand').logoImg(36) + html, attachments })
    await col('faxes').updateOne({ _id: fax._id }, { $set: { receiptEmailed: true } })
    return true
  } catch (e) { _log(`[Fax] receipt email to ${to} failed: ${e.message}`); return false }
}
async function download(url) {
  if (swFax.isSwMedia(url)) return swFax.download(url)
  try { return Buffer.from((await axios.get(url, { responseType: 'arraybuffer', timeout: 30000 })).data) } catch (_) {
    return Buffer.from((await axios.get(url, { responseType: 'arraybuffer', timeout: 30000, headers: hdrs() })).data)
  }
}

async function deliverInbound(fax, pdf, q) {
  const chatId = fax.chatId
  const lang = await langOf(chatId)
  const email = await emailOf(chatId)
  let caption = t(lang).received(fax.from, fax.to, fax.pages, q.cost)
  if (!email && !notify.isWebChatId(chatId)) caption += `\n\n${t(lang).emailHint}`
  if (notify.isWebChatId(chatId)) await tell(chatId, caption, { faxId: fax._id })
  else if (pdf) await _bot?.sendDocument(chatId, pdf, { caption, parse_mode: 'HTML' }, { filename: `fax_${String(fax.from).replace(/\D/g, '')}.pdf`, contentType: 'application/pdf' }).catch(e => _log(`[Fax] bot PDF send failed: ${e.message}`))
  else await tell(chatId, caption)
  const emailed = pdf && email ? await emailCopy(chatId, fax, pdf) : false
  await col('faxes').updateOne({ _id: fax._id }, { $set: { emailed, deliveredAt: new Date() } })
  _log(`[Fax] received ${fax._id}: ${fax.from} → ${fax.to} (${fax.pages} page(s), $${q.cost}, emailed=${emailed})`)
}

// Charge (or hold when the wallet can't cover the paid pages) and deliver a received fax whose PDF we have.
async function settleAndDeliver(fax, num, pdf) {
  const q = await settle(fax, num, fax.pages, { hold: true })
  if (!q.held) return deliverInbound(fax, pdf, q)
  _log(`[Fax] received ${fax._id} held: ${q.paidPages} paid page(s) $${q.cost} > wallet (chatId=${fax.chatId})`)
  return tell(fax.chatId, t(await langOf(fax.chatId)).held(fax.from, fax.pages, q.cost), { faxId: fax._id })
}

async function fetchMedia(faxId, mediaUrl) {
  let media = mediaUrl
  if (!media && swFax.isSwFax(faxId)) media = (await swFax.getFax(faxId).catch(() => null))?.media_url
  if (!media) media = (await axios.get(`${BASE}/faxes/${faxId}`, { headers: hdrs() }).catch(() => null))?.data?.data?.media_url
  if (!media) return null
  try { return await download(media) } catch (e) { _log(`[Fax] media download failed for ${faxId}: ${e.message}`); return null }
}

async function onReceived(p) {
  const faxId = p.fax_id || p.id
  if (!faxId || await col('faxes').findOne({ _id: faxId })) return
  const owner = await findOwner(p.to)
  if (!owner) return _log(`[Fax] received for unknown number ${p.to}`)
  const { chatId, num } = owner
  if (!eligible(num)) {
    _log(`[Fax] ${p.to} is no longer on Business — fax line switched back to voice, fax dropped`)
    return switchOff(chatId, num).catch(e => _log(`[Fax] restore voice failed: ${e.message}`))
  }
  const pdf = p.pdf || await fetchMedia(faxId, p.media_url)
  let pages = Number(p.page_count) || 0
  if (!pages && pdf) pages = await PDFDocument.load(pdf, { ignoreEncryption: true }).then(d => d.getPageCount()).catch(() => 1)
  pages = pages || 1
  const fileId = pdf ? await saveFile(pdf, { chatId, kind: 'received', faxId }) : null
  const fax = { _id: faxId, chatId, phoneNumber: num.phoneNumber, direction: 'inbound', from: p.from, to: p.to, pages, status: pdf ? 'received' : 'received_no_media', fileId, mediaTries: pdf ? 0 : 1, createdAt: new Date() }
  try { await col('faxes').insertOne(fax) } catch (e) { if (e.code === 11000) return; throw e }
  if (pdf) return settleAndDeliver(fax, num, pdf)
  _log(`[Fax] received ${faxId} without media yet — will retry download`)
}

// Fax line forced back to voice (plan no longer Business, number expired) and the owner told.
async function switchOff(chatId, num) {
  if (num?.faxOnly) return
  await setLine({ chatId, num, enabled: false, force: true })
  await tell(chatId, t(await langOf(chatId)).lineAutoOff(num.phoneNumber), { phone: num.phoneNumber })
}

// One-time Telegram message to every Business-number owner (new ones within the hour). The marker is written first,
// so blue/green slots never both send. Production only.
async function announce() {
  if (dryRun() || process.env.SKIP_WEBHOOK_SYNC === 'true' || !_bot) return 0
  let sent = 0
  for (const d of await col('phoneNumbersOf').find({ 'val.numbers.status': 'active' }, { projection: { 'val.numbers': 1 } }).toArray()) {
    const chatId = String(d._id)
    const nums = (d.val?.numbers || []).filter(eligible)
    if (!nums.length || notify.isWebChatId(chatId)) continue
    try { await col('faxAnnounced').insertOne({ _id: chatId, numbers: nums.map(n => n.phoneNumber), at: new Date() }) } catch (e) { if (e.code === 11000) continue; throw e }
    const list = nums.slice(0, 5).map(n => `<b>${fmt(n.phoneNumber)}</b>`).join(', ') + (nums.length > 5 ? ` +${nums.length - 5}` : '')
    const ok = await _bot.sendMessage(chatId, t(await langOf(chatId)).announce(list), { parse_mode: 'HTML' }).then(() => true).catch(e => { _log(`[Fax] announce to ${chatId} failed: ${e.message}`); return false })
    if (ok) sent++
    await sleep(1200)
  }
  if (sent) _log(`[Fax] announced fax to ${sent} Business owner(s)`)
  return sent
}

// Every 2 min: release held faxes once the wallet covers them, retry missing fax downloads, switch fax lines on
// non-Business/expired numbers back to voice, and (every 10 min) re-apply fax lines a number change may have undone.
let _maintRuns = 0
async function maintain() {
  _maintRuns++
  // MultiTEL fax numbers: pick up received faxes and delivery results.
  if (mtFax.enabled() && !dryRun() && await col('faxNumbers').findOne({ provider: 'multitel_fax', status: { $ne: 'released' } })) {
    await mtFax.pollInbox((ev) => handleEvent(ev), async (id) => !!(await col('faxes').findOne({ _id: id }, { projection: { _id: 1 } }))).catch(e => _log(`[Fax] MultiTEL inbox poll failed: ${e.message}`))
    const pending = await col('faxes').find({ _id: { $regex: '^mtfax:' }, status: { $in: ['queued', 'sending'] } }).limit(100).toArray()
    await mtFax.pollOutbox(pending, (ev) => handleEvent(ev)).catch(e => _log(`[Fax] MultiTEL outbox poll failed: ${e.message}`))
  }
  if (_maintRuns % 30 === 1) sweepAllIvrDocs().catch(e => _log(`[Fax] keypad document cleanup failed: ${e.message}`))
  if (_maintRuns % 30 === 1) announce().catch(e => _log(`[Fax] announce failed: ${e.message}`))
  for (const f of await col('faxes').find({ held: true }).limit(100).toArray()) {
    const { usdBal } = await getBalance(_walletOf, f.chatId)
    if ((usdBal || 0) < f.cost) continue
    const un = await col('faxes').findOneAndUpdate({ _id: f._id, held: true }, { $unset: { held: '' } }, { includeResultMetadata: false })
    if (!un) continue
    try {
      const pdf = f.fileId ? await readFile(f.fileId) : null
      await forceWalletDebit(_walletOf, f.chatId, f.cost, { type: 'fax', callType: 'Fax_Received', callRef: `fax:${f._id}`, description: `Fax received from ${f.from} — ${f.paidPages} paid page(s) × $${PAGE_PRICE}`, destination: f.from, phoneNumber: f.phoneNumber })
      await deliverInbound(f, pdf, f)
    } catch (e) {
      _log(`[Fax] held release ${f._id} failed: ${e.message}`)
      if (!(await col('walletLedger').findOne({ callRef: `fax:${f._id}` }).catch(() => null))) await col('faxes').updateOne({ _id: f._id }, { $set: { held: true } })
    }
  }
  if (!dryRun()) {
    for (const f of await col('faxes').find({ status: 'received_no_media' }).limit(50).toArray()) {
      const pdf = await fetchMedia(f._id)
      if (!pdf) {
        const tries = (f.mediaTries || 0) + 1
        await col('faxes').updateOne({ _id: f._id }, { $set: { mediaTries: tries, ...(tries >= 10 ? { status: 'media_failed' } : {}) } })
        if (tries >= 10) await tell(f.chatId, t(await langOf(f.chatId)).mediaFailed(f.from), { faxId: f._id })
        continue
      }
      const fileId = await saveFile(pdf, { chatId: f.chatId, kind: 'received', faxId: f._id })
      await col('faxes').updateOne({ _id: f._id }, { $set: { fileId, status: 'received' } })
      const num = (await findMine(f.chatId, f.phoneNumber)) || { phoneNumber: f.phoneNumber }
      await settleAndDeliver({ ...f, fileId, status: 'received' }, num, pdf)
    }
  }
  const docs = await col('phoneNumbersOf').find({ 'val.numbers.features.faxLine.enabled': true }, { projection: { 'val.numbers': 1 } }).toArray()
  for (const d of docs) {
    for (const num of (d.val?.numbers || []).filter(lineOn)) {
      const chatId = String(d._id)
      if (num.status === 'released') continue
      if (!eligible(num)) { await switchOff(chatId, num).catch(e => _log(`[Fax] auto voice restore ${num.phoneNumber} failed: ${e.message}`)); continue }
      if (_maintRuns % 5 === 1 && !dryRun()) await reapplyLine(chatId, num).catch(e => _log(`[Fax] re-apply fax line ${num.phoneNumber} failed: ${e.message}`))
      if (_maintRuns % 30 === 1) await voiceOnFaxNudge(chatId, num).catch(e => _log(`[Fax] voice-on-fax nudge ${num.phoneNumber} failed: ${e.message}`))
    }
  }
}

// Nudge the owner (max once/day/number) when a fax-line number has voice routing set and is getting calls
// (which land as media-less inbound "faxes") but no real fax has arrived in the last day.
const NUDGE_WINDOW_MS = 24 * 3600 * 1000
async function voiceOnFaxNudge(chatId, num) {
  const what = voiceRouting(num)
  if (!what) return
  const since = new Date(Date.now() - NUDGE_WINDOW_MS)
  const gotFax = await col('faxes').findOne({ phoneNumber: num.phoneNumber, direction: 'inbound', status: 'received', createdAt: { $gte: since } })
  if (gotFax) return
  const callsHittingFax = await col('faxes').countDocuments({ phoneNumber: num.phoneNumber, direction: 'inbound', status: 'media_failed', createdAt: { $gte: since } })
  if (callsHittingFax < 1) return
  const today = new Date().toISOString().slice(0, 10)
  try { await col('faxConfig').insertOne({ _id: `voiceNudge:${num.phoneNumber}:${today}`, chatId, at: new Date() }) } catch (e) { if (e.code === 11000) return; throw e }
  await tell(chatId, t(await langOf(chatId)).voiceOnFax(num.phoneNumber, what), { phone: num.phoneNumber })
  _log(`[Fax] voice-on-fax nudge sent for ${num.phoneNumber} (chatId=${chatId}, ${callsHittingFax} call(s) hit fax)`)
}

// Telnyx fax webhook (/telnyx/fax-webhook) — event = req.body.data.
async function handleEvent(event) {
  const type = event?.event_type
  const p = event?.payload || {}
  if (type === 'fax.received') return onReceived(p)
  const faxId = p.fax_id || p.id
  const fax = faxId && await col('faxes').findOne({ _id: faxId })
  if (!fax) { if (type === 'fax.failed') _log(`[Fax] failed (untracked) ${p.from} → ${p.to}: ${p.failure_reason || 'unknown'}`); return }
  if (fax.direction !== 'outbound') return
  const status = type.replace(/^fax\./, '')
  if (type === 'fax.delivered') {
    if (fax.status === 'delivered' || fax.status === 'failed') return
    await col('faxes').updateOne({ _id: faxId }, { $set: { status: 'delivered', deliveredAt: new Date() } })
    const num = (await findMine(fax.chatId, fax.phoneNumber)) || { phoneNumber: fax.phoneNumber, expiresAt: null }
    const q = await settle(fax, num, Number(p.page_count) || fax.pages)
    if (fax.batchId) { await col('faxBatches').updateOne({ _id: fax.batchId }, { $inc: { delivered: 1 } }); return finishBatch(fax.batchId) }
    const pages = Number(p.page_count) || fax.pages, at = new Date()
    await tell(fax.chatId, `${t(await langOf(fax.chatId)).delivered(fax.to, pages, q.cost)}\n🕒 ${at.toUTCString()}`, { faxId })
    return emailReceipt(fax, pages, at)
  }
  if (type === 'fax.failed') {
    if (fax.status === 'failed' || fax.status === 'delivered') return
    await col('faxes').updateOne({ _id: faxId }, { $set: { status: 'failed', failureReason: p.failure_reason || null } })
    if (fax.batchId) { await col('faxBatches').updateOne({ _id: fax.batchId }, { $inc: { failed: 1 } }); return finishBatch(fax.batchId) }
    const lang = await langOf(fax.chatId)
    return tell(fax.chatId, t(lang).failed(fax.to, reasonText(p.failure_reason, lang)), { faxId })
  }
  if (!['delivered', 'failed'].includes(fax.status)) await col('faxes').updateOne({ _id: faxId }, { $set: { status } })
}

const publicFax = (f) => ({ id: f._id, direction: f.direction, phoneNumber: f.phoneNumber, from: f.from, to: f.to, pages: f.pages, status: f.held ? 'held' : f.status, failureReason: f.failureReason || null, reason: f.failureReason ? reasonText(f.failureReason) : null, cost: f.cost || 0, freePages: f.freePages ?? null, hasFile: !!f.fileId, createdAt: f.createdAt })
async function list(chatId, limit = 100) {
  return (await col('faxes').find({ chatId, batchId: { $exists: false } }).sort({ createdAt: -1 }).limit(limit).toArray()).map(publicFax)
}
async function fileOf(chatId, faxId) {
  const f = await col('faxes').findOne({ _id: String(faxId), chatId })
  if (f?.held) throw new FaxError('insufficient_balance', `This fax costs $${Number(f.cost).toFixed(2)} to open — it's delivered automatically once it's paid.`, { cost: Number(f.cost) })
  return f?.fileId ? { buffer: await readFile(f.fileId), fax: f } : null
}
// Bulk report rows: every recipient with its result (failed-to-start ones included).
async function batchReport(chatId, id) {
  const b = await col('faxBatches').findOne({ _id: String(id), chatId })
  if (!b) return null
  const faxes = await col('faxes').find({ batchId: b._id }).project({ to: 1, status: 1, failureReason: 1, pages: 1, cost: 1 }).toArray()
  const by = new Map(faxes.map(f => [f.to, f]))
  const errs = new Map((b.errors || []).map(e => [e.to, e.error]))
  return b.recipients.map((to, i) => {
    const f = by.get(to)
    if (f) return { to, status: f.status, reason: f.failureReason ? reasonText(f.failureReason) : '', pages: f.pages, cost: f.cost || 0 }
    return { to, status: i < b.cursor ? 'failed' : (b.status === 'cancelled' ? 'not_sent' : 'waiting'), reason: errs.get(to) || '', pages: 0, cost: 0 }
  })
}
const reportCsv = (rows) => ['fax_number,status,reason,pages,cost_usd', ...rows.map(r => [r.to, r.status, `"${String(r.reason).replace(/"/g, "'").replace(/_/g, ' ')}"`, r.pages, Number(r.cost).toFixed(2)].join(','))].join('\n')

const isReady = () => !!_db

// Keypad "fax me a document" key: the owner's document is kept as a PDF; a caller types their fax number and gets it
// from one of the owner's fax numbers (free pages first, then the usual per-page price from the wallet).
async function storeIvrDoc({ chatId, buffer, name }) {
  const { pdf, pages } = await toPdf(buffer)
  if (pages > 20) throw new FaxError('too_long', 'Keep the document to 20 pages or fewer for callers.')
  const fileId = await saveFile(pdf, { chatId, kind: 'ivr', filename: String(name || 'document.pdf').slice(0, 80) })
  return { fileId: String(fileId), pages }
}
async function sendIvrDoc({ chatId, faxFrom, fileId, pages, to }) {
  const num = await findMine(chatId, faxFrom)
  if (!eligible(num)) throw new FaxError('no_fax_number', 'The fax number for this key is not active.')
  const chk = checkTo(to, num.phoneNumber)
  if (chk.error) throw new FaxError('bad_number', chk.error)
  await coverCost(chatId, await quote(num, pages))
  return publicFax(await dispatch({ chatId, num, fileId, pages, to: chk.to }))
}

// Keypad fax documents no saved keypad menu uses any more: a key's old document goes right away when the menu is saved;
// uploads that were never saved go after 6 hours (hourly check over every account).
const IVR_DOC_GRACE_MS = 6 * 3600000
const everyKey = (opts) => Object.values(opts || {}).flatMap(o => [o, ...everyKey(o?.subMenu?.options)])
const ivrDocIds = (numbers) => (numbers || []).flatMap(n => [...everyKey(n.features?.ivr?.options), ...everyKey(n.features?.ivr?.afterHours?.options)]).filter(k => k?.action === 'fax' && k.fileId).map(k => String(k.fileId))
// Fax keys of outbound calls (campaigns not finished, scheduled / recent Quick calls, saved presets) keep their documents too.
async function outboundDocIds(chatId) {
  const ids = [String(chatId), ...(/^\d+$/.test(String(chatId)) ? [Number(chatId)] : [])]
  const [camps, quick, sched, prefs] = await Promise.all([
    col('bulkCallCampaigns').find({ chatId: { $in: ids }, status: { $nin: ['completed', 'cancelled'] } }, { projection: { menu: 1 } }).limit(500).toArray(),
    col('webQuickCalls').find({ chatId: { $in: ids }, at: { $gt: new Date(Date.now() - 30 * 864e5) } }, { projection: { 'cfg.menu': 1 } }).limit(500).toArray(),
    col('scheduledCalls').find({ chatId: { $in: ids } }, { projection: { body: 1, cfg: 1 } }).limit(500).toArray(),
    col('webPrefs').findOne({ _id: { $in: ids } }, { projection: { ivrPresets: 1 } }),
  ]).catch(() => [[], [], [], null])
  return [...JSON.stringify([camps, quick, sched, prefs]).matchAll(/"fileId":"([0-9a-f]{24})"/g)].map(m => m[1])
}
async function sweepIvrDocs(chatId, usedIds, droppedIds = []) {
  const keep = new Set([...(usedIds || []).map(String), ...(await outboundDocIds(chatId))])
  const gone = [...new Set((droppedIds || []).map(String))].filter(id => !keep.has(id) && /^[0-9a-f]{24}$/.test(id)).map(id => new ObjectId(id))
  const now = gone.length ? await col('faxFiles.files').find({ _id: { $in: gone }, 'metadata.chatId': chatId, 'metadata.kind': 'ivr' }, { projection: { _id: 1 } }).toArray() : []
  const old = await col('faxFiles.files').find({ 'metadata.chatId': chatId, 'metadata.kind': 'ivr', uploadDate: { $lt: new Date(Date.now() - IVR_DOC_GRACE_MS) } }, { projection: { _id: 1 } }).limit(200).toArray()
  let n = 0
  for (const f of [...now, ...old]) if (!keep.has(String(f._id))) { await bucket().delete(f._id).catch(() => {}); n++ }
  return n
}
async function sweepAllIvrDocs() {
  // aggregate instead of distinct: this database runs the strict API, which doesn't allow distinct.
  const chats = (await col('faxFiles.files').aggregate([{ $match: { 'metadata.kind': 'ivr', uploadDate: { $lt: new Date(Date.now() - IVR_DOC_GRACE_MS) } } }, { $group: { _id: '$metadata.chatId' } }, { $limit: 500 }]).toArray()).map(x => x._id)
  for (const chatId of chats) {
    const d = await col('phoneNumbersOf').findOne({ _id: chatId }, { projection: { 'val.numbers.features.ivr': 1 } })
    const n = await sweepIvrDocs(chatId, ivrDocIds(d?.val?.numbers))
    if (n) _log(`[Fax] removed ${n} unused keypad fax document(s) for ${chatId}`)
  }
}
module.exports = { sweepIvrDocs, sweepAllIvrDocs, ivrDocIds, storeIvrDoc, sendIvrDoc, readFile, voiceRouting, voiceOnFaxNudge, reasonText, reapplyLine, parseCoverText, addCover, cleanCover, coverPdf, announce, batchReport, reportCsv, emailOf, maintain, BULK_MAX, parseRecipients, bulkQuote, sendBulk, cancelBatch, resumeBatches, listBatches, init, isReady, t, TXT, FREE_PAGES, PAGE_PRICE, FaxError, eligible, lineOn, ensureApp, usage, quote, stage, sendStaged, setLine, handleEvent, list, fileOf, toPdf, checkTo, findMine }
