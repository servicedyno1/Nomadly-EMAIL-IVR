'use strict'
// "What is the number for?" quick picks above the plan list → cheapest plan that fits (5 languages).
const BTN_KEY = { starter: 'starterPlan', standard: 'standardPlan', pro: 'proPlan', business: 'businessPlan' }
const L = {
  en: { ask: '🧭 <b>Not sure which plan?</b> Tap what you need it for and I\'ll point you to the cheapest plan that fits:', soft: '📱 Softphone calls', dial: '🤖 Auto-dialer', fwd: '↪️ Call forwarding',
    soft_r: (p) => `📱 <b>Softphone calls</b> (Zoiper, Linphone, browser)\n\nCheapest plan that fits: <b>${p}</b> — SIP login included.`,
    dial_r: (p, b) => `🤖 <b>Auto-dialer</b>\n\n• <b>Your own dialer</b> (Ecsow, VICIdial…): <b>${p}</b> is enough — SIP login included, your number is the caller ID.${b ? `\n• <b>Our built-in dialer</b> (Bulk IVR campaigns, no software): <b>${b}</b>.` : ''}\n\nOutbound minutes are paid from your wallet on every plan.`,
    fwd_r: (p) => `↪️ <b>Call forwarding</b> to your phone\n\nCheapest plan that fits: <b>${p}</b>.`, tap: 'Tap the plan below to continue.' },
  fr: { ask: '🧭 <b>Quel forfait choisir ?</b> Dites-moi l’usage, je vous indique le forfait le moins cher :', soft: '📱 Appels softphone', dial: '🤖 Auto-dialer', fwd: '↪️ Renvoi d’appel',
    soft_r: (p) => `📱 <b>Appels softphone</b> (Zoiper, Linphone, navigateur)\n\nForfait le moins cher : <b>${p}</b> — identifiants SIP inclus.`,
    dial_r: (p, b) => `🤖 <b>Auto-dialer</b>\n\n• <b>Votre propre dialer</b> (Ecsow, VICIdial…) : <b>${p}</b> suffit — SIP inclus, votre numéro est le caller ID.${b ? `\n• <b>Notre dialer intégré</b> (campagnes Bulk IVR) : <b>${b}</b>.` : ''}\n\nLes minutes sortantes sont payées depuis le portefeuille.`,
    fwd_r: (p) => `↪️ <b>Renvoi d’appel</b> vers votre téléphone\n\nForfait le moins cher : <b>${p}</b>.`, tap: 'Touchez le forfait ci-dessous pour continuer.' },
  zh: { ask: '🧭 <b>不知道选哪个套餐？</b>告诉我用途，我推荐最便宜的合适套餐：', soft: '📱 软电话通话', dial: '🤖 自动拨号器', fwd: '↪️ 呼叫转移',
    soft_r: (p) => `📱 <b>软电话通话</b>（Zoiper、Linphone、浏览器）\n\n最便宜的合适套餐：<b>${p}</b> — 含 SIP 登录。`,
    dial_r: (p, b) => `🤖 <b>自动拨号器</b>\n\n• <b>您自己的拨号器</b>（Ecsow、VICIdial…）：<b>${p}</b> 即可 — 含 SIP 登录，号码即来电显示。${b ? `\n• <b>我们的内置拨号器</b>（Bulk IVR 群呼）：<b>${b}</b>。` : ''}\n\n所有套餐的外呼分钟均从钱包扣费。`,
    fwd_r: (p) => `↪️ <b>呼叫转移</b>到您的手机\n\n最便宜的合适套餐：<b>${p}</b>。`, tap: '点击下方套餐继续。' },
  hi: { ask: '🧭 <b>कौन-सा प्लान लें?</b> बताइए किस काम के लिए चाहिए, मैं सबसे सस्ता सही प्लान बताऊँगा:', soft: '📱 सॉफ्टफ़ोन कॉल', dial: '🤖 ऑटो-डायलर', fwd: '↪️ कॉल फ़ॉरवर्डिंग',
    soft_r: (p) => `📱 <b>सॉफ्टफ़ोन कॉल</b> (Zoiper, Linphone, ब्राउज़र)\n\nसबसे सस्ता सही प्लान: <b>${p}</b> — SIP लॉगिन शामिल।`,
    dial_r: (p, b) => `🤖 <b>ऑटो-डायलर</b>\n\n• <b>आपका अपना डायलर</b> (Ecsow, VICIdial…): <b>${p}</b> काफ़ी है — SIP लॉगिन शामिल, आपका नंबर कॉलर ID।${b ? `\n• <b>हमारा बिल्ट-इन डायलर</b> (Bulk IVR कैंपेन): <b>${b}</b>।` : ''}\n\nआउटबाउंड मिनट हर प्लान में वॉलेट से कटते हैं।`,
    fwd_r: (p) => `↪️ अपने फ़ोन पर <b>कॉल फ़ॉरवर्डिंग</b>\n\nसबसे सस्ता सही प्लान: <b>${p}</b>।`, tap: 'आगे बढ़ने के लिए नीचे प्लान पर टैप करें।' },
  fa: { ask: '🧭 <b>کدام پلن؟</b> بگویید برای چه کاری می‌خواهید تا ارزان‌ترین پلن مناسب را معرفی کنم:', soft: '📱 تماس با سافت‌فون', dial: '🤖 دایلر خودکار', fwd: '↪️ انتقال تماس',
    soft_r: (p) => `📱 <b>تماس با سافت‌فون</b> (Zoiper، Linphone، مرورگر)\n\nارزان‌ترین پلن مناسب: <b>${p}</b> — ورود SIP شامل است.`,
    dial_r: (p, b) => `🤖 <b>دایلر خودکار</b>\n\n• <b>دایلر خودتان</b> (Ecsow، VICIdial…): <b>${p}</b> کافی است — ورود SIP شامل، شمارهٔ شما شناسهٔ تماس است.${b ? `\n• <b>دایلر داخلی ما</b> (کمپین Bulk IVR): <b>${b}</b>.` : ''}\n\nدقایق خروجی در همهٔ پلن‌ها از کیف پول پرداخت می‌شود.`,
    fwd_r: (p) => `↪️ <b>انتقال تماس</b> به تلفن شما\n\nارزان‌ترین پلن مناسب: <b>${p}</b>.`, tap: 'برای ادامه روی پلن زیر بزنید.' },
}
const T = (lang) => L[lang] || L.en
const KIND = { soft: 'sipCredentials', dial: 'sipCredentials', fwd: 'callForwarding' }
const kindOf = (m) => { for (const t of Object.values(L)) for (const k of Object.keys(KIND)) if (t[k] === m) return k; return null }
const cheapest = (pc, feature) => pc.PLAN_ORDER.find(k => pc.isPlanAvailable(k) && pc.canAccessFeature(k, feature)) || null
const row = (lang) => { const t = T(lang); return [t.soft, t.dial, t.fwd] }
// → { text, planKeys } — planKeys in the order to show (recommended first).
function recommend(pc, kind, lang) {
  const t = T(lang), btn = pc.getBtn(lang || 'en'), name = (k) => btn[BTN_KEY[k]]
  const main = cheapest(pc, KIND[kind]); if (!main) return null
  const built = kind === 'dial' ? cheapest(pc, 'bulkCall') : null
  const body = kind === 'dial' ? t.dial_r(name(main), built && built !== main ? name(built) : null) : t[`${kind}_r`](name(main))
  return { text: `${body}\n\n${t.tap}`, planKeys: [...new Set([main, built].filter(Boolean))], buttons: [...new Set([main, built].filter(Boolean))].map(name) }
}
module.exports = { T, row, kindOf, recommend }
