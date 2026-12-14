'use strict'
// AI support chat for the web app (owner's OpenAI key). Answers CloudIVR questions in the user's language and
// offers the human support link when it can't help.
const OpenAI = require('openai')
const fax = require('../fax-service')
const phoneConfig = require('../phone-config')
const { catalog, mobileLines, textingLines } = require('./numbers')
const { walletOps } = require('./wallet')
const { clientIp } = require('./auth')

const MODEL = 'gpt-4.1-mini'
const HANDOFF = '[[HANDOFF]]'
const LANG_NAMES = { en: 'English', fr: 'French', es: 'Spanish' }
const MAX_PER_10MIN = 20
const VISITOR_PER_HOUR = 10
// Screen names exactly as the translated app shows them, so steps match what the user sees.
const UI_NAMES = ['Overview', 'My numbers', 'Buy a number', 'Quick IVR call', 'Campaigns', 'Audio library', 'Inbox', 'Wallet', 'Settings', 'Forwarding', 'Hours', 'Voicemail', 'Recording', 'Logs', 'Billing', 'Extra numbers', 'Downgrade plan', 'Test my number', 'Test outbound SIP', 'Private mode', 'Verification', 'Get your number', 'Free test call', 'Sign in', 'Pricing']
const uiNames = (lang) => {
  try {
    const d = require(`../../frontend/src/cloudivr/i18n/${lang}.json`)
    return UI_NAMES.filter(k => d[k]).map(k => `"${k}" = "${d[k]}"`).join('; ')
  } catch (_) { return '' }
}
const HUMAN = /\b(human|agent|person|operator|refund|chargeback|humain|remboursement|persona|reembolso)\b/i

let client = null
const ai = () => {
  if (client) return client
  const apiKey = process.env.APP_OPEN_API_KEY || process.env.OPEN_API_KEY
  if (apiKey) client = new OpenAI({ apiKey })
  return client
}

const TYPE = { local: 'local', mobile: 'mobile', national: 'national', toll_free: 'toll-free' }
// "Germany: local ID documents, toll-free ID documents" — every country/type that needs more than nothing.
const paperworkLines = (c) => c.countries.map(x => { const t = x.types.filter(k => x.offers?.[k]?.level).map(k => `${TYPE[k] || k} ${x.offers[k].level === 2 ? 'ID documents' : 'name + address'}${x.offers[k].businessOnly ? ' (companies only)' : ''}`); return t.length ? `${x.name}: ${t.join(', ')}` : null }).filter(Boolean).join('; ') || 'none'

// Payment links, keypad actions and wallet money features (shipped Dec 2026).
function moneyFeatures() {
  const { MIN_USD, FEE_PCT } = require('./cashout')
  return `Keypad actions on Quick IVR calls and Bulk campaigns (Quick IVR call page or Campaigns → key press "Route each key"): each key can connect them to a phone, play a message, text them (from the owner's Texting Number, USA/Canada only, $${require('../spenza.js').TEXT_PRICE}/text), text them a payment link, email them / alert the owner / both, notify the owner (optional https webhook), fax them a document (Fax column of the list, or asked on the call), stop calling them (do-not-call) or hang up; one sub-menu level. Extra rows: "If they press nothing" and "If voicemail answers" (e.g. text a callback link). Emails to people go from a domain the owner bought from us — search and buy it right under the Email key (.com .net .org .co .io .biz, 1 year, paid from the wallet), used by all Email keys. Campaign lists can carry Email and Fax columns (e.g. +14155550100,Jane,jane@example.com). The page shows extra cost per person before sending; results show each action per person. A test call button rings the owner with the setup first.
Payment link key (Quick IVR call / campaigns): default = CloudIVR payment link — the owner sets the amount (1–5,000), currency (EUR, USD, GBP, CAD, CHF, PLN, SEK, DKK, NOK) and what it is for; the person pays by Apple Pay, Google Pay, instant bank payment, iDEAL, Bancontact or another local bank method (no typing card numbers). The money lands in the owner's CloudIVR wallet, the payer gets a text receipt from the Texting Number and the owner an alert. Needs a Texting Number. Or "own link" = the owner's own https payment page. Incoming keypad menu (number → Keypad menu) "Text a payment link" key has three choices: "CloudIVR payment link" (default — same as above: amount, currency, what it's for; money into the CloudIVR wallet, text receipt, owner alert, listed under Keypad payments as "Incoming call to <number>"), "My own payment page link", or "My payment account (Stripe, PayPal…)" = a link for an exact amount or what each caller owes from their own connected Stripe, PayPal, Square, Razorpay or Mollie account (money goes to that account, not the wallet). All need a Texting Number. Set it up: My numbers → the number → Keypad menu tab → add a key → "Text a payment link" → keep "CloudIVR payment link", pick the Texting Number, type amount, currency and what it's for → Save and switch the menu on (or ask Emily on that tab). Do NOT send people to Quick IVR call / Campaigns for incoming menus.
Wallet → Keypad payments: every payment link sent from calls — status (paid / waiting), receipt sent, wallet credit and totals.
Wallet → Cash out: cash out keypad-payment money and gift-card credit (not normal top-ups) in crypto; minimum $${MIN_USD}, ${FEE_PCT}% fee, wallet address checked per coin; the amount is set aside at once and our team sends it after review (one request pending at a time; rejected or cancelled = money returned to the wallet).
Gift card to wallet (sidebar "Gift card to wallet", promo on the Wallet page): pay with a prepaid Visa / Mastercard / Amex gift card, any amount, 20% fee, the rest is added to the wallet as soon as the card is accepted (and can be spent or cashed out). Bank debit or credit cards are not approved: nothing is added and our team refunds the card (5–10 days).
Setting these up: on the Quick IVR call, Campaigns and Keypad menu pages, Emily (the setup assistant on that page) builds the keys from a plain request (e.g. "press 1 texts a $50 payment link for the deposit, press 2 emails me"), the owner presses "Fill in the form", checks it and presses Save. By hand on Quick IVR call: after the script choose "Route each key", add key 1 → "Text them a payment link", pick the Texting Number, keep "CloudIVR payment link", type amount, currency and what it is for. Give one of these two ways, not a mix.
Forwarding extras (number → Forwarding): "Announce the caller when you answer" (you hear who is calling and for which number before you're connected; also for keypad-menu forwards). Caller ID on forwarded calls: the forwarded phone sees your CloudIVR number; showing the caller's own number is a Business Plan feature and only on numbers that support it (the setting says so). Lower plans see an upgrade note.
AI receptionist (sidebar AI): edit its business name, greeting and FAQs / business info any time; it answers callers from those.`
}

function knowledge() {
  const c = catalog()
  const plans = c.plans.filter(p => p.available).map(p => `- ${p.name}: $${p.price}/month, ${p.minutes} inbound minutes, ${p.sms} SMS, up to ${phoneConfig.getSubNumberLimit(p.id)} extra numbers. Includes: ${p.webFeatures.filter(f => f.included).map(f => f.label).join('; ')}.`).join('\n')
  return `You are the support assistant inside the CloudIVR web app (cloud phone numbers, IVR and SIP).
Plans:
${plans}
A new number costs its plan's monthly price (from $${Math.min(...c.plans.filter(p => p.available).map(p => p.price))}/month). The number is free with the plan when it comes from the USA, Canada or UK (every plan) or the Netherlands, France or Spain (Business plan). A plan's first number can also come from any other country: that adds a monthly country charge on top of the plan (shown on the number and plan cards before paying, and billed every month with the plan). Extra numbers ($${phoneConfig.SUB_NUMBER_BASE_PRICE}/month and up) are always paid and are added to a number you already have.
Texting Number (sidebar Phone numbers → Texting Number): a USA number on a real carrier for sending and receiving texts in Messages (incl. verification codes), used in the browser, no phone or SIM; $${require('../spenza.js').MOBILE_PRICE}/month; ${require('../spenza.js').MOBILE_TEXT_PRICE ? `each text $${require('../spenza.js').MOBILE_TEXT_PRICE} from the wallet` : 'texts are unlimited, no per-text charge'}; outgoing browser-phone calls $${c.rates.outboundPerMinUsCa}/min to USA/Canada (other countries from $${c.rates.outboundPerMinIntl}/min) plus $${phoneConfig.CALL_CONNECTION_FEE} per call, from the wallet. The app no longer shows these per-text/per-minute prices, so tell customers when they ask. USA eSIM = a line on their own phone; Landline to Texting = add texting to a number they already have.
Extra usage: forwarding $${c.rates.forwardingPerMin}/min, overage $${c.rates.overagePerMin}/min and $${c.rates.overagePerSms}/SMS. Quick IVR and campaign calls bill per minute from the wallet (US/CA cheaper than international).
Countries: ${c.countries.map(x => x.name).join(', ')}.
Paperwork by country (the app does not show this in the country list, so answer exactly from here): ${paperworkLines(c)}. Name + address = saved once in the legal details. ID documents = uploaded before paying; the carrier approves within a few days, full refund if it says no.
Payments: wallet top-up on the Wallet page with crypto, or "Card or bank" (secure Mollie checkout: card, Apple Pay / Google Pay on supported devices, or local bank methods — what shows depends on the amount; a typed-in card may ask for a quick ID check, Apple/Google Pay and bank methods don't), or pay a number directly with crypto. No PayPal or manual bank transfer. Coupon codes work at checkout; a daily coupon is posted in the Inbox.
${moneyFeatures()}
App sections: Overview; SIP & softphones (every number's SIP username, password, server and a Zoiper/Linphone/MicroSIP setup guide; every plan, with a live signed-in badge); My numbers (each number has tabs: Overview with "what callers get now", Forwarding, Hours (on/off hours), Keypad menu (IVR for incoming calls: callers press keys; builder, templates, spoken voices, key analytics; Pro and up), AI voice agent (pick the agent that answers; Business), Voicemail (greeting language, transcripts), SMS, Text Triggers (a text starts a callback, a spoken reply or an AI call; Business), Browser ring (calls ring the open app; Pro and up, answering as text needs Business), SIP (credentials, test inbound/outbound SIP), Recording, Logs (notes), Billing (renew, auto-renew, upgrade, downgrade — switches now, no refund — extra numbers $${phoneConfig.SUB_NUMBER_BASE_PRICE} each, delete)); Buy a number; Quick IVR call (script templates, OTP collection, per-key menu, several numbers; needs a Pro or Business caller number; custom caller ID — call from any number is Business only; scheduling a call, saved presets, redial, custom OTP confirm/reject messages and a saved default voice are Business only); Text calls (for deaf and hard-of-hearing users: you type, a natural voice speaks, their words show as live text; Business plan); Campaigns (bulk IVR, CSV report; AI voice agent campaigns need a Business caller number); AI voice agents (build and test agents free in the browser; real calls need a Business number, $${require('../ai-agent').RATE()}/min from the wallet); Audio library (upload or AI voice); Inbox; Wallet; Settings (language, default voice, password); Help center (short how-to articles: book icon in the sidebar or the phone More menu, ? icon in the top bar opens help for the current page); browser phone (phone icon in the top bar); Private mode (eye icon hides numbers).
How-tos: extra numbers = open the main number → Billing tab → Extra numbers → search and buy ($${phoneConfig.SUB_NUMBER_BASE_PRICE} each from the wallet, they share the main number's plan). Change plan = number → Billing tab. Test a number = number → Overview (Test my number) or SIP tab (Test outbound SIP). Language = globe menu in the top bar or Settings; spoken IVR menus follow the app language. News and daily coupons: our Telegram channel (link in the sidebar and Settings).
Fax (Business numbers only): Fax is its own page — sidebar Numbers section → "Fax" tab (next to SIP & softphones); it is NOT inside a single number's tabs. Send = on the Fax page pick the From number, type the fax number with country code, choose a PDF, JPG or PNG (max 10 MB / 50 pages; a photo is 1 page) → Upload & check price → Send fax. Optional cover page = tick "Add a cover page" before Upload & check price and fill in your name, recipient, subject and note (fax number, page count and date are added automatically; Latin letters only); it is the first page and counts as one page per number. Help center → Fax has a step-by-step guide with diagrams. Bulk = switch to "Bulk — up to ${fax.BULK_MAX}", paste numbers (one per line) or Load CSV / TXT, then the same steps; progress shows under Bulk faxes and can be stopped. Receive = on the Fax page, under "Receive faxes", turn on that number's Fax line switch; while on, that number receives faxes and does NOT take voice calls (switch off to go back to voice). Received faxes appear in Fax history (PDF download) and the Inbox, and a PDF copy is emailed to the account email. Pricing: ${fax.FREE_PAGES} free pages per number per plan month (sent + received), then $${fax.PAGE_PRICE}/page from the wallet; bulk = pages × numbers, free pages first; charged only on delivery, failed faxes are free; the wallet must cover paid pages before sending. Starter/Pro numbers see an upgrade card (Billing tab → upgrade to Business). The Telegram bot has the same Fax feature under the number's 📠 Fax button. If free pages are used up and the wallet can't cover a received fax, it shows "Top up to open" and is delivered automatically a few minutes after topping up. Each bulk fax has a Report button (CSV of every number with its result). When the fax line is on, the number's Overview shows a "Fax line is on" notice. If the Business plan lapses or is downgraded, the fax line switches back to voice automatically.
Keypad menu vs AI voice agent: the keypad menu plays a greeting and callers press a key (uses plan minutes); the AI voice agent holds a real conversation, answers questions, books appointments and takes messages (billed per minute from the wallet). A number uses one or the other — turning one on switches the other off.
Rules: answer only about CloudIVR, briefly (max ~120 words), with plain steps that name the section/tab. Never invent prices or features. Never ask for passwords or codes. You cannot change accounts, move money or issue refunds.
Only when the user asks for a person, a refund, a billing dispute or an account change, or you truly cannot answer, say a support agent can help and end your reply with ${HANDOFF}. Never add it to normal how-to answers.${require('../support-rules').text()}${require('../support-rules').finalRules()}`
}

async function userContext(db, chatId, numbersApi) {
  const nums = await numbersApi.myNumbers(chatId)
  const bal = await walletOps(db).balance(chatId)
  const list = nums.slice(0, 10).map(n => `${n.phoneNumber} (${phoneConfig.plans[n.plan]?.name || n.plan}, ${n.status}${n.isSubNumber ? `, extra on ${n.parentNumber}` : ''}, paid until ${String(n.expiresAt || '').slice(0, 10)})`).join('; ')
  const mob = (await mobileLines(db, chatId)).map(d => `${d.phoneNumber || 'number being assigned'} (Texting Number: two-way SMS in Messages, ${d.status}${d.expiresAt ? `, paid until ${new Date(d.expiresAt).toISOString().slice(0, 10)}` : ''})`).join('; ')
  const txt = (await textingLines(db, chatId)).map(d => `${d.phoneNumber} (Landline to Texting, receive-only texts, ${d.status}${d.planNumber ? `, included with ${d.planNumber}` : d.expiresAt ? `, next bill ${new Date(d.expiresAt).toISOString().slice(0, 10)}` : ''})`).join('; ')
  return `This user: wallet $${bal.toFixed(2)}; numbers: ${[list, mob, txt].filter(Boolean).join('; ') || 'none yet'}.`
}
const VISITOR = 'This is a visitor on the public landing page, not signed in. Answer pre-sales questions (plans, prices, countries, features, how it works). To buy, they sign up free with the "Get your number" button; the free test call is on the landing page.'

const supportLink = () => String(process.env.CLOUDIVR_SUPPORT_LINK || '').trim()
const bad = (res, status, error, message) => res.status(status).json({ error, message })

// Chat endpoints on `path`. `who(req)` → Mongo filter owning the thread (null = bad request), `context(req)` → system
// note about the asker, `limit` = { max, windowMs, scope(req) → filter counted for the rate limit }.
function chatRoutes(router, { h, chats, path, who, context, limit, log }) {
  const owner = (req, res) => { const f = who(req); if (!f) bad(res, 400, 'invalid_visitor', 'Reload the page and try again.'); return f }
  router.get(path, h(async (req, res) => {
    const f = owner(req, res); if (!f) return
    const list = await chats.find(f).sort({ createdAt: -1 }).limit(40).toArray()
    res.json({ enabled: !!ai(), supportLink: supportLink(), messages: list.reverse().map(m => ({ role: m.role, content: m.content, escalate: !!m.escalate, at: m.createdAt })) })
  }))
  router.post(path, h(async (req, res) => {
    const f = owner(req, res); if (!f) return
    const text = String(req.body.message || '').trim().slice(0, 1000)
    const lang = LANG_NAMES[req.body.lang] ? req.body.lang : 'en'
    // Screen the signed-in user is on (from the app's page map), so "how do I do this here?" makes sense.
    const page = String(req.body.page || '').replace(/[^\p{L}\p{N} &·—()-]/gu, '').trim().slice(0, 80)
    if (!text) return bad(res, 400, 'empty', 'Type your question.')
    if (!ai()) return res.json({ reply: null, escalate: true, supportLink: supportLink(), message: 'The assistant is offline right now — message our support team.' })
    if (await chats.countDocuments({ ...limit.scope(req), role: 'user', createdAt: { $gt: new Date(Date.now() - limit.windowMs) } }) >= limit.max) return bad(res, 429, 'slow_down', limit.message)
    const history = (await chats.find(f).sort({ createdAt: -1 }).limit(10).toArray()).reverse()
    await chats.insertOne({ ...f, ...limit.scope(req), role: 'user', content: text, createdAt: new Date() })
    const messages = [
      { role: 'system', content: knowledge() },
      { role: 'system', content: `${await context(req)}${page ? ` They are on this screen: ${page}.` : ''} Reply in ${LANG_NAMES[lang]}${lang === 'en' ? '' : `. The app is shown in ${LANG_NAMES[lang]}: always use these on-screen names instead of the English ones: ${uiNames(lang)}`}.` },
      ...history.map(m => ({ role: m.role, content: m.content })),
      { role: 'user', content: text },
    ]
    let out
    try {
      const r = await ai().chat.completions.create({ model: MODEL, messages, temperature: 0.3, max_tokens: 400 })
      out = String(r.choices?.[0]?.message?.content || '').trim()
    } catch (e) {
      log(`[CloudIVR-Web] AI support failed for ${JSON.stringify(f)}: ${e.status || ''} ${e.message}`)
      return res.json({ reply: null, escalate: true, supportLink: supportLink(), message: 'The assistant could not answer just now — message our support team.' })
    }
    const escalate = out.includes(HANDOFF) || HUMAN.test(text)
    const reply = out.replace(HANDOFF, '').trim()
    await chats.insertOne({ ...f, role: 'assistant', content: reply, escalate, createdAt: new Date() })
    res.json({ reply, escalate, supportLink: supportLink() })
  }))
  router.delete(path, h(async (req, res) => {
    const f = owner(req, res); if (!f) return
    await chats.deleteMany(f)
    res.json({ cleared: true })
  }))
}

function routes(router, { db, h, numbersApi, log = console.log }) {
  const chats = db.collection('webSupportChats')
  chats.createIndex({ chatId: 1, createdAt: -1 }).catch(() => {})
  chats.createIndex({ createdAt: 1 }, { expireAfterSeconds: 30 * 86400 }).catch(() => {})
  chatRoutes(router, {
    h, chats, path: '/support/chat', log,
    who: (req) => ({ chatId: req.webChatId }),
    context: (req) => userContext(db, req.webChatId, numbersApi),
    limit: { max: MAX_PER_10MIN, windowMs: 600000, scope: (req) => ({ chatId: req.webChatId }), message: 'Too many questions in a short time. Wait a few minutes or message our support team.' },
  })
}

// Landing-page chat for visitors: thread per browser (visitorId), 10 questions an hour per network.
function publicRoutes(router, { db, h, log = console.log }) {
  const chats = db.collection('webVisitorChats')
  chats.createIndex({ visitorId: 1, createdAt: -1 }).catch(() => {})
  chats.createIndex({ ip: 1, createdAt: -1 }).catch(() => {})
  chats.createIndex({ createdAt: 1 }, { expireAfterSeconds: 7 * 86400 }).catch(() => {})
  const visitorOf = (req) => { const v = String(req.body?.visitorId || req.query.visitorId || ''); return /^[A-Za-z0-9-]{8,64}$/.test(v) ? v : null }
  chatRoutes(router, {
    h, chats, path: '/public/support/chat', log,
    who: (req) => (visitorOf(req) ? { visitorId: visitorOf(req) } : null),
    context: async () => VISITOR,
    limit: { max: VISITOR_PER_HOUR, windowMs: 3600000, scope: (req) => ({ ip: clientIp(req) }), message: 'You have asked 10 questions this hour. Sign up free to keep chatting, or message our support team.' },
  })
}

module.exports = { routes, publicRoutes, knowledge, supportLink }
