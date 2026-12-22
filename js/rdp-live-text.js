'use strict'
// Live Remote Desktop status lines for the bot (Restart, Show Password), in every bot language.
const T = {
  en: {
    up: (ip, port) => `🟢 <b>Remote Desktop is answering right now</b> at <code>${ip}:${port}</code>.`,
    down: '⚠️ <b>Remote Desktop is not answering right now</b> — Windows is running, so we started an automatic repair (your files are kept). Try again in 2–3 minutes.',
    restartWait: (name) => `🔄 Restart sent to <b>${name}</b>. Windows takes 1–3 minutes to come back — I'll check Remote Desktop and tell you when it answers.`,
    back: (name, ip, port) => `✅ <b>${name}</b> is back: Remote Desktop answers at <code>${ip}:${port}</code>. You can log in now.`,
    fixed: (name, ip, port) => `✅ <b>${name}</b>: Remote Desktop was off inside Windows — we repaired it automatically. It answers at <code>${ip}:${port}</code>; you can log in now.`,
    still: (name) => `⚠️ <b>${name}</b> is running, but Remote Desktop still isn't answering after an automatic repair. Our technical team has been alerted and will fix it — no need to restart again.`,
  },
  fr: {
    up: (ip, port) => `🟢 <b>Le Bureau à distance répond en ce moment</b> sur <code>${ip}:${port}</code>.`,
    down: '⚠️ <b>Le Bureau à distance ne répond pas en ce moment</b> — Windows tourne, nous avons lancé une réparation automatique (vos fichiers sont conservés). Réessayez dans 2–3 minutes.',
    restartWait: (name) => `🔄 Redémarrage envoyé à <b>${name}</b>. Windows met 1 à 3 minutes à revenir — je vérifie le Bureau à distance et je vous préviens dès qu'il répond.`,
    back: (name, ip, port) => `✅ <b>${name}</b> est de retour : le Bureau à distance répond sur <code>${ip}:${port}</code>. Vous pouvez vous connecter.`,
    fixed: (name, ip, port) => `✅ <b>${name}</b> : le Bureau à distance était désactivé dans Windows — réparé automatiquement. Il répond sur <code>${ip}:${port}</code> ; vous pouvez vous connecter.`,
    still: (name) => `⚠️ <b>${name}</b> tourne, mais le Bureau à distance ne répond toujours pas après une réparation automatique. Notre équipe technique est prévenue et va le corriger — inutile de redémarrer à nouveau.`,
  },
  zh: {
    up: (ip, port) => `🟢 <b>远程桌面当前可连接</b>：<code>${ip}:${port}</code>。`,
    down: '⚠️ <b>远程桌面当前无响应</b> — Windows 正在运行，我们已启动自动修复（文件会保留）。请在 2–3 分钟后重试。',
    restartWait: (name) => `🔄 已向 <b>${name}</b> 发送重启。Windows 需要 1–3 分钟恢复 — 我会检查远程桌面并在可连接时通知您。`,
    back: (name, ip, port) => `✅ <b>${name}</b> 已恢复：远程桌面可连接 <code>${ip}:${port}</code>，现在可以登录。`,
    fixed: (name, ip, port) => `✅ <b>${name}</b>：Windows 内的远程桌面已关闭 — 我们已自动修复。可连接 <code>${ip}:${port}</code>，现在可以登录。`,
    still: (name) => `⚠️ <b>${name}</b> 正在运行，但自动修复后远程桌面仍无响应。技术团队已收到通知并将处理 — 无需再次重启。`,
  },
  hi: {
    up: (ip, port) => `🟢 <b>Remote Desktop अभी जवाब दे रहा है</b> — <code>${ip}:${port}</code>.`,
    down: '⚠️ <b>Remote Desktop अभी जवाब नहीं दे रहा</b> — Windows चल रहा है, हमने अपने-आप ठीक करना शुरू किया है (आपकी फ़ाइलें सुरक्षित हैं)। 2–3 मिनट बाद फिर कोशिश करें।',
    restartWait: (name) => `🔄 <b>${name}</b> को रीस्टार्ट भेजा गया। Windows को लौटने में 1–3 मिनट लगते हैं — Remote Desktop जवाब देते ही मैं बताऊँगा।`,
    back: (name, ip, port) => `✅ <b>${name}</b> वापस आ गया: Remote Desktop <code>${ip}:${port}</code> पर जवाब दे रहा है। अब लॉग इन करें।`,
    fixed: (name, ip, port) => `✅ <b>${name}</b>: Windows में Remote Desktop बंद था — हमने अपने-आप ठीक कर दिया। <code>${ip}:${port}</code> पर जवाब दे रहा है; अब लॉग इन करें।`,
    still: (name) => `⚠️ <b>${name}</b> चल रहा है, पर अपने-आप ठीक करने के बाद भी Remote Desktop जवाब नहीं दे रहा। हमारी तकनीकी टीम को सूचना दी गई है — फिर से रीस्टार्ट की ज़रूरत नहीं।`,
  },
  fa: {
    up: (ip, port) => `🟢 <b>ریموت دسکتاپ همین حالا پاسخ می‌دهد</b> روی <code>${ip}:${port}</code>.`,
    down: '⚠️ <b>ریموت دسکتاپ همین حالا پاسخ نمی‌دهد</b> — ویندوز در حال اجراست، تعمیر خودکار را شروع کردیم (فایل‌های شما حفظ می‌شوند). ۲ تا ۳ دقیقه دیگر دوباره امتحان کنید.',
    restartWait: (name) => `🔄 ری‌استارت برای <b>${name}</b> ارسال شد. برگشت ویندوز ۱ تا ۳ دقیقه طول می‌کشد — وقتی ریموت دسکتاپ پاسخ داد خبرتان می‌کنم.`,
    back: (name, ip, port) => `✅ <b>${name}</b> برگشت: ریموت دسکتاپ روی <code>${ip}:${port}</code> پاسخ می‌دهد. اکنون وارد شوید.`,
    fixed: (name, ip, port) => `✅ <b>${name}</b>: ریموت دسکتاپ داخل ویندوز خاموش بود — به‌طور خودکار تعمیر شد. روی <code>${ip}:${port}</code> پاسخ می‌دهد؛ اکنون وارد شوید.`,
    still: (name) => `⚠️ <b>${name}</b> در حال اجراست، اما پس از تعمیر خودکار هنوز ریموت دسکتاپ پاسخ نمی‌دهد. تیم فنی ما مطلع شد و آن را درست می‌کند — نیازی به ری‌استارت دوباره نیست.`,
  },
}
const rdpText = (lang) => T[lang] || T.en
module.exports = { rdpText }
