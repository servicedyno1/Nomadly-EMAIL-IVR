// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// Cloud IVR Config — Texts, keyboards, state actions
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

// ── 2026-08-03: HTML-escape helper for user-supplied strings ──
// Telegram's parse_mode:'HTML' rejects messages containing raw `<`/`>`/`&`
// with unrecognized tags, and mismatched tags corrupt the render. Every
// user-controlled string (IVR labels, greetings, messages, sub-menu names,
// audio filenames) that gets interpolated into an HTML-parse-mode message
// MUST go through this. See security audit SEC-004 (2026-08-03).
function escapeHtml(s) {
  if (s === null || s === undefined) return ''
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}


// Defaults match current public pricing. If env is missing, we MUST fall back
// to the live prices (not cheap dev defaults) so a misconfigured deploy never
// silently provisions plans at legacy/dev rates. See post-mortem on the $30
// Business / $15 Pro grandfathered numbers (2026-04-30 audit).
const PHONE_STARTER_PRICE = parseFloat(process.env.PHONE_STARTER_PRICE || '50')
const PHONE_STANDARD_PRICE = parseFloat(process.env.PHONE_STANDARD_PRICE || '75')
const PHONE_PRO_PRICE = parseFloat(process.env.PHONE_PRO_PRICE || '100')
const PHONE_BUSINESS_PRICE = parseFloat(process.env.PHONE_BUSINESS_PRICE || '120')
if (!process.env.PHONE_STARTER_PRICE || !process.env.PHONE_PRO_PRICE || !process.env.PHONE_BUSINESS_PRICE) {
  // Loud warning so missing env is visible in logs and supervisor health checks.
  console.warn(`[phone-config] ⚠️ One or more PHONE_*_PRICE env vars missing; using current public defaults: starter=$${PHONE_STARTER_PRICE} pro=$${PHONE_PRO_PRICE} business=$${PHONE_BUSINESS_PRICE}`)
}
const SIP_DOMAIN = process.env.SIP_DOMAIN || 'sip.speechcue.com'
// CloudIVR web accounts register on their own brand domain (same Telnyx SIP edge as SIP_DOMAIN).
const WEB_SIP_DOMAIN = process.env.CLOUDIVR_SIP_DOMAIN || 'sip.cloudivr.net'
const CALL_PAGE_URL = process.env.CALL_PAGE_URL || 'https://speechcue.com/call'

// ── Configurable plan minutes & SMS from .env ──
// IMPORTANT: env keys are UN-prefixed (STARTER_MINUTES / PRO_MINUTES / BUSINESS_MINUTES …).
// Included minutes cover INCOMING calls answered via SIP/browser only — call
// forwarding to an external number is billed separately from the wallet.
// Defaults mirror the live public quotas so a missing env never advertises stale numbers.
const STARTER_MINUTES = parseInt(process.env.STARTER_MINUTES || '100', 10)
const STARTER_SMS = parseInt(process.env.STARTER_SMS || '0', 10)
const STANDARD_MINUTES = parseInt(process.env.STANDARD_MINUTES || '250', 10)
const PRO_MINUTES = parseInt(process.env.PRO_MINUTES || '400', 10)
const PRO_SMS = parseInt(process.env.PRO_SMS || '0', 10)
const BUSINESS_MINUTES = process.env.BUSINESS_MINUTES === 'Unlimited' ? 'Unlimited' : parseInt(process.env.BUSINESS_MINUTES || '600', 10)
const BUSINESS_SMS = parseInt(process.env.BUSINESS_SMS || '0', 10)

// All users always connect to sip.speechcue.com regardless of provider
// Telnyx: DNS A record resolves to Telnyx SIP IP (192.76.120.10)
// Twilio: Dual credentials created on both Telnyx + Twilio so sip.speechcue.com works
function getSipDomainForNumber() {
  return SIP_DOMAIN
}

// ── Sub-Number Pricing ──
const SUB_NUMBER_BASE_PRICE = 25  // Minimum price for a sub-number
const SUB_NUMBER_MARKUP = 0.5     // 50% markup on Twilio number cost
// Extra numbers each plan can hold (Enterprise: no limit).
const SUB_NUMBER_LIMITS = { starter: 5, standard: 10, pro: 25, business: 50, enterprise: Infinity }
const ENTERPRISE_PRICE = parseFloat(process.env.PHONE_ENTERPRISE_PRICE || '399')

function getSubNumberLimit(planKey) {
  return SUB_NUMBER_LIMITS[planKey] || 0
}
// Free extra-number slots on a plan (Infinity = unlimited).
const subSlotsLeft = (planKey, used) => Math.max(0, getSubNumberLimit(planKey) - (used || 0))

// ── Plan availability (admin toggle via .env) ──
const PHONE_STARTER_ON = (process.env.PHONE_STARTER_ON || 'true').toLowerCase() === 'true'
const PHONE_STANDARD_ON = (process.env.PHONE_STANDARD_ON || 'true').toLowerCase() === 'true'
const PHONE_PRO_ON = (process.env.PHONE_PRO_ON || 'true').toLowerCase() === 'true'
const PHONE_BUSINESS_ON = (process.env.PHONE_BUSINESS_ON || 'true').toLowerCase() === 'true'

const planAvailability = {
  starter: PHONE_STARTER_ON,
  standard: PHONE_STANDARD_ON,
  pro: PHONE_PRO_ON,
  business: PHONE_BUSINESS_ON,
}

const isPlanAvailable = (planKey) => planAvailability[planKey] !== false

const comingSoonFeatures = {
  starter: [
    `${STARTER_MINUTES} inbound minutes/mo + ${STARTER_SMS} SMS`,
    'Dedicated local phone number',
    'Call forwarding to any number',
    'Voicemail with custom greetings',
    'AI receptionist (pay per minute)',
    `➕ Add up to ${SUB_NUMBER_LIMITS.starter} extra numbers`,
  ],
  standard: [
    `${STANDARD_MINUTES} inbound minutes/mo`,
    'All Basic features',
    'IVR Auto-Attendant (callers press keys)',
    'Ring groups & Call Recording',
    'AI call summaries',
    `➕ Add up to ${SUB_NUMBER_LIMITS.standard} extra numbers`,
  ],
  pro: [
    `${PRO_MINUTES} inbound minutes/mo + ${PRO_SMS} SMS`,
    'All Plus features',
    'SMS to Telegram & Email + Webhooks',
    'Quick IVR Call & Bulk IVR Campaign (start now or schedule)',
    'AI conversation campaigns',
    '2FA Code Delivery (your own users)',
    'Quick IVR Presets & Consistent TTS Voice',
    `➕ Add up to ${SUB_NUMBER_LIMITS.pro} extra numbers`,
  ],
  business: [
    `${BUSINESS_MINUTES === 'Unlimited' ? 'Unlimited' : BUSINESS_MINUTES} inbound minutes + ${BUSINESS_SMS} SMS`,
    'All Pro features included',
    'Custom caller ID — call from any number',
    'IVR Redial Button & Custom 2FA Messages',
    'Text Triggers & text calls',
    'Encrypted calls (SRTP) & Priority Support',
    `➕ Add up to ${SUB_NUMBER_LIMITS.business} extra numbers`,
  ],
}

const comingSoonText = (planKey) => {
  const plan = plans[planKey] || {}
  const features = comingSoonFeatures[planKey] || []
  const icon = planKey === 'starter' ? '💡' : planKey === 'standard' ? '🧩' : planKey === 'pro' ? '⭐' : '👑'
  return `${icon} <b>${plan.name || planKey} Plan — Coming Soon!</b>

🚀 We're loading this plan with powerful features:

${features.map(f => `  ✦ ${f}`).join('\n')}

📢 Stay tuned — this plan will be available very soon.
Use /start to check back later!`
}

// ── Overage rates (pay-per-use above plan limits, from .env) ──
const OVERAGE_RATE_SMS = parseFloat(process.env.OVERAGE_RATE_SMS || '0.05')
const OVERAGE_RATE_MIN = parseFloat(process.env.OVERAGE_RATE_MIN || '0.15')
const CALL_FORWARDING_RATE_MIN = parseFloat(process.env.CALL_FORWARDING_RATE_MIN || '0.50')
const CALL_CONNECTION_FEE = parseFloat(process.env.CALL_CONNECTION_FEE || '0.03')

// ── Premium/high-cost prefixes that are blocked for forwarding ──
// These prefixes have extremely high termination rates ($1+/min) on Telnyx
const BLOCKED_FORWARDING_PREFIXES = [
  // Premium rate service numbers
  '900', '901', '906', '908', '909',   // US/International premium
  // Satellite / VSAT
  '870', '871', '872', '873', '874',   // Inmarsat
  '875', '876', '877',                  // Maritime mobile satellite
  '881', '882', '883', '888',           // Iridium / Globalstar / Intl Networks / disaster-relief satellite
  '449',                                // UK premium-rate (+44 9xx, up to ~$1.05/min)
  // Premium Portuguese prefixes (up to $3.62/min on Telnyx)
  '35176', '351760', '351761',
  // Cuban mobile (very high rates)
  '535',
  // Premium Spanish prefixes
  '3480', '3490',
  // Tunisian premium
  '21680', '21681', '21682',
  // Russian premium
  '7809', '7803',
  // African premium/satellite
  '88216',
  // Shared cost / premium across countries
  '878', '879',
]

function isBlockedPrefix(phoneNumber) {
  const clean = phoneNumber.replace(/[^0-9]/g, '')
  return BLOCKED_FORWARDING_PREFIXES.some(prefix => clean.startsWith(prefix))
}

// ── Button labels ──
const btn = {
  cloudPhone: `📞☁️ Cloud IVR — ${process.env.BRAND_PHONE_NAME || 'Speechcue'}`,
  buyPhoneNumber: '🛒 Get a Plan',
  myNumbers: '📋 My Plans',
  sipSettings: '📖 SIP Setup Guide',
  usageBilling: '📊 Usage & Billing',

  // Number types
  localNumber: '📍 Local Number',
  tollFreeNumber: '📞 Toll-Free Number',
  mobileNumber: '📱 Mobile Number',
  nationalNumber: '🌐 National Number',

  // Plans
  starterPlan: PHONE_STARTER_ON ? `💡 Basic — $${PHONE_STARTER_PRICE}/mo` : `💡 Basic — Coming Soon 🔜`,
  standardPlan: PHONE_STANDARD_ON ? `🧩 Plus — $${PHONE_STANDARD_PRICE}/mo` : `🧩 Plus — Coming Soon 🔜`,
  proPlan: PHONE_PRO_ON ? `⭐ Pro — $${PHONE_PRO_PRICE}/mo` : `⭐ Pro — Coming Soon 🔜`,
  businessPlan: PHONE_BUSINESS_ON ? `👑 Business — $${PHONE_BUSINESS_PRICE}/mo` : `👑 Business — Coming Soon 🔜`,

  // Management
  addNumber: '➕ Add Number to Plan',
  callForwarding: '📞 Call Forwarding',
  smsSettings: '📩 SMS Settings',
  smsInbox: '📨 SMS Inbox',
  voicemail: '🎙️ Voicemail',
  sipCredentials: '🔑 SIP Credentials',
  callRecording: '🔴 Call Recording',
  ivrAutoAttendant: '🤖 IVR / Auto-attendant',
  callSmsLogs: '📊 Call & SMS Logs',
  testMyNumber: '📞 Test My Number',
  testOutboundSip: '📤 Test Outbound SIP',
  renewChangePlan: '🔄 Renew / Change Plan',
  releaseNumber: '🗑️ Delete Number',

  // Forwarding modes
  alwaysForward: '📞 Always Forward',
  forwardBusy: '📵 Forward When Busy',
  forwardNoAnswer: '⏰ Forward If No Answer',
  disableForwarding: '🚫 Disable Forwarding',
  holdMusicOn: '🎵 Hold Music: ON',
  holdMusicOff: '🎵 Hold Music: OFF',

  // SMS
  smsToTelegram: '📲 SMS to Telegram',
  smsToEmail: '📧 SMS to Email',
  smsWebhook: '🔗 Webhook URL',

  // Voicemail
  enableVoicemail: '✅ Enable Voicemail',
  disableVoicemail: '🚫 Disable Voicemail',
  vmGreeting: '🔊 Greeting',
  vmCustomGreeting: '🎤 Custom Greeting (Audio)',
  vmDefaultGreeting: '🔄 Default Greeting',
  vmToTelegram: '📲 Send to Telegram',
  vmToEmail: '📧 Send to Email',
  vmRingTime: '⏰ Ring Time',

  // SIP
  revealPassword: '👁️ Reveal Password',
  sipQr: '📲 QR Setup',
  resetPassword: '🔄 Reset Password',
  softphoneGuide: '📖 SIP Setup Guide',
  sipTest: '🧪 Test SIP Registration',

  // Renew
  renewNow: '🔄 Renew Now',
  changePlan: '📦 Change Plan',
  upgradeToPro: '⬆️ Upgrade to Pro',
  upgradeToBusiness: '⬆️ Upgrade to Business',
  autoRenew: '🔁 Auto-Renew',

  // Misc
  showMore: '🔄 Show More Numbers',
  searchByArea: '🔍 Search by Area Code',
  moreCountries: '🌍 More Countries',
  applyCoupon: '🎟️ Apply Coupon',
  proceedPayment: '✅ Proceed to Payment',
  buyAnother: '🛒 Buy Another Number',
  confirm: '✅ Confirm',
  yesRelease: '⚠️ Yes, Permanently Delete',
  noKeep: '↩️ No, Keep It',
  yesReset: 'Yes, Reset',

  // IVR
  enableIvr: '✅ Enable IVR',
  disableIvr: '🚫 Disable IVR',
  ivrGreeting: '🎤 Set Greeting',
  ivrAddOption: '➕ Add Menu Option',
  ivrRemoveOption: '➖ Remove Option',
  ivrViewOptions: '📋 View Menu Options',
  ivrAnalytics: '📊 IVR Analytics',
  ivrEditSubMenu: '🔧 Edit Sub-Menu',
  ivrUseTemplate: '📋 Start from Template',
  ivrSaveTemplate: '💾 Save as Template',

  // Recording
  enableRecording: '✅ Enable Recording',
  disableRecording: '🚫 Disable Recording',

  // SMS Inbox
  inboxNewerPage: '◀️ Newer',
  inboxOlderPage: '▶️ Older',
  inboxRefresh: '🔄 Refresh',

  // Quick IVR Call (single number)
  ivrOutboundCall: '📢 Quick IVR Call',
  ivrOutboundCallTrial: '📢 Quick IVR Call — 1 Free',
  ivrOutboundBack: '↩️ Back',

  // Bulk IVR Campaign (multiple numbers)
  bulkCallCampaign: '📞 Bulk IVR Campaign',
  myCampaigns: '📋 My Campaigns',
  audioLibrary: '🎵 Audio Library',

  // Test SIP
  testSipFree: '🆓 Try SIP Call Free',

  // How It Works
  howItWorks: '❓ How It Works',

  back: 'Back',
  cancel: 'Cancel',
}

// ── Provider availability switch (REVERSIBLE) ──────────────────────────────
// TWILIO_ENABLED unset/"true"  → current dual-provider behavior (Twilio + Telnyx).
// TWILIO_ENABLED="false"       → Twilio hidden: Telnyx-only catalog. Set this when
//                                the Twilio account is suspended. Flip back to "true"
//                                (then restart the process) to restore Twilio to its
//                                exact current role — no data migration needed.
// Read at module load on purpose: env vars are fixed per process, and flipping the
// flag requires an .env edit + restart anyway.
function isTwilioEnabled() {
  return String(process.env.TWILIO_ENABLED ?? 'true').toLowerCase().trim() !== 'false'
}

// True when a number lives on Twilio while Twilio is switched off (held for migration).
function isHeldTwilioNumber(n) {
  return !!n && n.provider === 'twilio' && !isTwilioEnabled()
}

// Shown instead of Renew / Change Plan / Auto-Renew for a held Twilio number.
function twilioUpgradeHoldMsg(lang, expiresAt) {
  const d = expiresAt ? new Date(expiresAt).toISOString().slice(0, 10) : '—'
  const m = {
    en: `🔧 <b>This number is being upgraded</b>\n\nRenewals and plan changes are paused while we move it to our new calling network — <b>you won't be charged</b>. Your plan keeps its current expiry date (<b>${d}</b>) and moves with it to your new number. We'll message you as soon as it's ready.`,
    fr: `🔧 <b>Ce numéro est en cours de mise à niveau</b>\n\nLes renouvellements et changements de forfait sont en pause pendant le transfert vers notre nouveau réseau — <b>aucun débit</b>. Votre forfait garde sa date d'expiration (<b>${d}</b>) et sera transféré sur votre nouveau numéro. Nous vous préviendrons dès qu'il sera prêt.`,
    zh: `🔧 <b>此号码正在升级</b>\n\n在迁移到新通话网络期间，续费和套餐变更已暂停 — <b>不会向您收费</b>。您的套餐保留当前到期日（<b>${d}</b>），并将随迁移转到您的新号码。准备就绪后我们会立即通知您。`,
    hi: `🔧 <b>यह नंबर अपग्रेड हो रहा है</b>\n\nहमारे नए कॉलिंग नेटवर्क पर ले जाते समय नवीनीकरण और प्लान बदलाव रुके हुए हैं — <b>आपसे कोई शुल्क नहीं लिया जाएगा</b>। आपका प्लान अपनी मौजूदा समाप्ति तिथि (<b>${d}</b>) बनाए रखेगा और आपके नए नंबर पर चला जाएगा। तैयार होते ही हम आपको सूचित करेंगे।`,
  }
  return m[lang] || m.en
}

// ── Countries with flag (compliance-free only — no additional registration needed) ──
const countries = [
  { code: 'US', name: '🇺🇸 United States', provider: 'telnyx' },
  { code: 'CA', name: '🇨🇦 Canada', provider: 'telnyx' },
]

// Twilio countries (verified via live API query — instant activation, some need address)
const twilioCountries = [
  { code: 'GB', name: '🇬🇧 United Kingdom', provider: 'twilio', types: ['mobile'] },
  { code: 'IE', name: '🇮🇪 Ireland', provider: 'twilio', types: ['local'] },
  { code: 'IL', name: '🇮🇱 Israel', provider: 'twilio', types: ['local', 'mobile'] },
  { code: 'AU', name: '🇦🇺 Australia', provider: 'twilio', types: ['toll_free', 'mobile'] },
  { code: 'NZ', name: '🇳🇿 New Zealand', provider: 'twilio', types: ['local', 'toll_free'] },
  { code: 'HK', name: '🇭🇰 Hong Kong', provider: 'twilio', types: ['toll_free', 'mobile'] },
  { code: 'NL', name: '🇳🇱 Netherlands', provider: 'twilio', types: ['mobile'] },
  { code: 'IT', name: '🇮🇹 Italy', provider: 'twilio', types: ['toll_free'] },
]

// ── Telnyx international catalog (2026-10, audited in memory/TELNYX_INTL_COVERAGE_2026-10-22.md) ──
// Shown ONLY while Twilio is switched off (TWILIO_ENABLED=false) so flipping Twilio
// back on restores the exact Twilio catalog. Kill-switch: TELNYX_INTL_ON=false.
// `verify: true` → Telnyx needs contact details / address / documents before ordering
// (collected pre-payment by telnyx-regulatory.js, requirements fetched LIVE from Telnyx).
// Not offered: AU mobile (needs a live Onfido face check), countries with no Telnyx stock.
function isTelnyxIntlEnabled() {
  return String(process.env.TELNYX_INTL_ON ?? 'true').toLowerCase().trim() !== 'false'
}
const telnyxIntlCountries = [
  { code: 'GB', name: '🇬🇧 United Kingdom', provider: 'telnyx', types: ['mobile'], verify: true },
  { code: 'NL', name: '🇳🇱 Netherlands', provider: 'telnyx', types: ['mobile'], verify: true },
  { code: 'IL', name: '🇮🇱 Israel', provider: 'telnyx', types: ['mobile', 'local'], verify: true },
  { code: 'NZ', name: '🇳🇿 New Zealand', provider: 'telnyx', types: ['local', 'toll_free'], verify: true },
  { code: 'AU', name: '🇦🇺 Australia', provider: 'telnyx', types: ['toll_free'], verify: true },
  { code: 'IE', name: '🇮🇪 Ireland', provider: 'telnyx', types: ['local'], verify: true },
  { code: 'PR', name: '🇵🇷 Puerto Rico', provider: 'telnyx', types: ['local', 'toll_free'] },
  { code: 'CO', name: '🇨🇴 Colombia', provider: 'telnyx', types: ['mobile'] },
]
const _telnyxIntlMore = [
  { code: 'HK', name: '🇭🇰 Hong Kong', provider: 'telnyx', types: ['toll_free'], verify: true },
  { code: 'CZ', name: '🇨🇿 Czech Republic', provider: 'telnyx', types: ['local', 'toll_free'], verify: true },
  { code: 'EE', name: '🇪🇪 Estonia', provider: 'telnyx', types: ['local', 'toll_free'], verify: true },
  { code: 'MX', name: '🇲🇽 Mexico', provider: 'telnyx', types: ['toll_free'], verify: true },
  { code: 'RO', name: '🇷🇴 Romania', provider: 'telnyx', types: ['toll_free'], verify: true },
  { code: 'SK', name: '🇸🇰 Slovakia', provider: 'telnyx', types: ['toll_free'], verify: true },
  { code: 'ZA', name: '🇿🇦 South Africa', provider: 'telnyx', types: ['local'], verify: true },
]
const _telnyxIntlOn = !isTwilioEnabled() && isTelnyxIntlEnabled()
// Countries follow the providers that can sell numbers right now: SignalWire → US/CA; international only while
// Telnyx answers number searches (checked live by telnyx-service). NUMBER_SEARCH_US_CA_ONLY=true/false forces either way.
let _telnyxNumbersOk = false
const setTelnyxNumbersOk = (ok) => { _telnyxNumbersOk = !!ok }
const numberSearchUsCaOnly = () => {
  const forced = String(process.env.NUMBER_SEARCH_US_CA_ONLY || '').toLowerCase()
  return forced === 'true' ? true : forced === 'false' ? false : !_telnyxNumbersOk
}
// Bot: only numbers that need no ID — instant (no paperwork) or address-only, never business-only or order-and-wait.
const BOT_CATALOG = () => (process.env.BOT_NUMBER_CATALOG || 'true').toLowerCase() === 'true'
const FLAG = (cc) => String.fromCodePoint(...[...cc].map(c => 0x1f1e6 + c.charCodeAt(0) - 65))
const botOffer = (cc, t) => { const b = require('./number-catalog').best(cc, t); return b && b.level <= 1 && !b.businessOnly && !b.request ? b : null }
// Name + address numbers: the bot uses our fixed end-user address unless the provider wants an address in that country.
const botNeedsAddress = (cc, t) => BOT_CATALOG() && !['US', 'CA'].includes(cc) && botOffer(cc, t)?.level === 1 && botOffer(cc, t).address !== 'any'
const botUsesFixedAddress = (cc, t) => BOT_CATALOG() && !['US', 'CA'].includes(cc) && botOffer(cc, t)?.level === 1 && botOffer(cc, t).address === 'any'
const BOT_END_USER_ADDRESS = 'İstiklal Caddesi No: 120, Hüseyinağa Mahallesi, Beyoğlu / İstanbul 34435, Türkiye'
const botEndUserName = () => String(process.env.BOT_END_USER_NAME || '').trim() || 'Zeynep Kaya'
// The one number that comes with a plan: an instant no-ID number from these countries (Business adds NL, FR, ES).
// Every other country/type is bought as an extra number on a plan.
const INCLUDED_ALL = ['US', 'CA', 'GB'], INCLUDED_BUSINESS = ['NL', 'FR', 'ES']
const includedCountries = (planKey) => (['business', 'enterprise'].includes(planKey) ? [...INCLUDED_ALL, ...INCLUDED_BUSINESS] : INCLUDED_ALL)
const includedTier = (cc) => (INCLUDED_ALL.includes(cc) ? 'all' : INCLUDED_BUSINESS.includes(cc) ? 'business' : null)
// Instant + no ID: no paperwork level, not a request-based order. US/CA with no MultiTEL/Infobip offer use the Telnyx chain (instant).
const instantNoId = (cc, t) => { const b = require('./number-catalog').best(cc, t); return b ? b.level === 0 && !b.request && !b.businessOnly : ['US', 'CA'].includes(cc) }
// A plan's own number can come from any country; outside the plan's countries it costs the admin's country add-on, else the extra-number price.
const planAddon = (planKey, cc, t, surcharge = 0) => (includedCountries(planKey).includes(cc) || surcharge > 0 ? surcharge : SUB_NUMBER_BASE_PRICE)
const planNumberIssue = (cc, t) => (!['US', 'CA'].includes(cc) && !require('./number-catalog').best(cc, t) ? 'Numbers from this country are temporarily unavailable. Try again shortly, or pick another country.' : null)
function includedIssue(planKey, cc, t) {
  if (!includedCountries(planKey).includes(cc)) return includedTier(cc) === 'business'
    ? 'Netherlands, France and Spain numbers come free with the Business plan. Pick Business, or a USA, Canada or UK number.'
    : 'A plan comes with a USA, Canada or UK number (Business also: Netherlands, France, Spain). Add other countries as an extra number once you have a plan.'
  if (!['US', 'CA'].includes(cc) && !require('./number-catalog').best(cc, t)) return 'Numbers from this country are temporarily unavailable. Try again shortly, or pick another country.'
  if (!instantNoId(cc, t)) return 'That number type needs paperwork, so it can only be added as an extra number on a plan. Pick another type for your plan’s free number.'
  return null
}
// Bot plan flow: the extra countries (beyond US/CA) a plan's free number can come from.
// Bot = web: every plan can add any instant number that needs no ID (address-only is fine), priced plan + add-on.
const instantNoIdDoc = (cc, t) => { const b = require('./number-catalog').best(cc, t); return b ? b.level <= 1 && !b.request && !b.businessOnly : ['US', 'CA'].includes(cc) }
const botPlanCountries = (planKey) => botCatalogCountries().map(c => ({ ...c, types: c.types.filter(t => instantNoId(c.code, t)) })).filter(c => c.types.length)
const botExtraOrMore = () => (BOT_CATALOG() ? botExtraCountries() : getMoreCountries())
const botExtraCountries = () => botCatalogCountries().map(c => ({ ...c, types: c.types.filter(t => instantNoIdDoc(c.code, t)) })).filter(c => c.types.length)
function botCatalogCountries() {
  const cat = require('./number-catalog'), out = []
  for (const [cc, types] of Object.entries(cat.sold())) {
    if (cc === 'US' || cc === 'CA') continue
    const ok = types.filter(t => botOffer(cc, t))
    if (ok.length) out.push({ code: cc, name: `${FLAG(cc)} ${cat.nameOf(cc)}`, provider: botOffer(cc, ok[0]).provider, types: ok })
  }
  out.sort((a, b) => a.name.slice(5).localeCompare(b.name.slice(5)))
  try { for (const c of out) countryByName[c.name] = c.code } catch {} // not defined yet during module load (country count)
  return out
}
const getAllCountries = () => BOT_CATALOG() ? countries.map(c => ({ ...c, types: require('./number-catalog').usCaTypes(c.code) })).filter(c => c.types.length) : numberSearchUsCaOnly() ? [...countries] : (isTwilioEnabled() ? [...countries, ...twilioCountries] : [...countries, ...(_telnyxIntlOn ? telnyxIntlCountries : [])])

// Additional countries (shown after "More Countries" button) — Twilio's list while Twilio
// is on; the Telnyx international extras while it is off (empty → button auto-hides).
const _twilioMoreCountries = [
  { code: 'PR', name: '🇵🇷 Puerto Rico', provider: 'twilio', types: ['local'] },
  { code: 'TN', name: '🇹🇳 Tunisia', provider: 'twilio', types: ['local'] },
  { code: 'FI', name: '🇫🇮 Finland', provider: 'twilio', types: ['toll_free', 'mobile'] },
  { code: 'MX', name: '🇲🇽 Mexico', provider: 'twilio', types: ['toll_free'] },
  { code: 'CO', name: '🇨🇴 Colombia', provider: 'twilio', types: ['toll_free'] },
  { code: 'BG', name: '🇧🇬 Bulgaria', provider: 'twilio', types: ['toll_free'] },
  { code: 'CZ', name: '🇨🇿 Czech Republic', provider: 'twilio', types: ['local', 'toll_free'] },
  { code: 'EE', name: '🇪🇪 Estonia', provider: 'twilio', types: ['local', 'toll_free', 'mobile'] },
  { code: 'ID', name: '🇮🇩 Indonesia', provider: 'twilio', types: ['toll_free'] },
  { code: 'KE', name: '🇰🇪 Kenya', provider: 'twilio', types: ['local'] },
  { code: 'MY', name: '🇲🇾 Malaysia', provider: 'twilio', types: ['local'] },
  { code: 'PL', name: '🇵🇱 Poland', provider: 'twilio', types: ['mobile'] },
  { code: 'RO', name: '🇷🇴 Romania', provider: 'twilio', types: ['toll_free'] },
  { code: 'SK', name: '🇸🇰 Slovakia', provider: 'twilio', types: ['toll_free'] },
  { code: 'ZA', name: '🇿🇦 South Africa', provider: 'twilio', types: ['local'] },
  { code: 'TH', name: '🇹🇭 Thailand', provider: 'twilio', types: ['toll_free', 'mobile'] },
]
const getMoreCountries = () => BOT_CATALOG() ? botCatalogCountries() : numberSearchUsCaOnly() ? [] : (isTwilioEnabled() ? _twilioMoreCountries : (_telnyxIntlOn ? _telnyxIntlMore : []))
// Countries the bot actually sells numbers in (used in the hub / welcome copy instead of a fixed "30+").
const CLOUD_COUNTRY_COUNT = new Set([...getAllCountries(), ...getMoreCountries()].map(c => c.code)).size

// US popular area codes
const usAreaCodes = [
  { code: '212', city: 'New York' },
  { code: '310', city: 'Los Angeles' },
  { code: '312', city: 'Chicago' },
  { code: '305', city: 'Miami' },
  { code: '713', city: 'Houston' },
  { code: '214', city: 'Dallas' },
  { code: '415', city: 'San Francisco' },
  { code: '206', city: 'Seattle' },
]

const countryByName = {}
;[...countries, ...twilioCountries, ...telnyxIntlCountries, ..._twilioMoreCountries, ..._telnyxIntlMore].forEach(c => { countryByName[c.name] = c.code })

const areaByLabel = {}
usAreaCodes.forEach(a => { areaByLabel[`${a.city} (${a.code})`] = a.code })

// ── Plans ──
const plans = {
  starter: { name: 'Basic', price: PHONE_STARTER_PRICE, minutes: STARTER_MINUTES, sms: STARTER_SMS, features: ['Call forwarding to any number', 'Voicemail with custom greetings', 'SMS forwarded to Telegram', 'SIP credentials for softphones', 'AI receptionist (pay per minute)', `Add up to ${SUB_NUMBER_LIMITS.starter} extra numbers`] },
  standard: { name: 'Plus', price: PHONE_STANDARD_PRICE, minutes: STANDARD_MINUTES, sms: 0, features: ['All Basic features', 'IVR Auto-Attendant (callers press keys)', 'IVR Call Analytics', 'Ring groups — ring several phones at once', 'Call Recording', 'AI call summaries', `Add up to ${SUB_NUMBER_LIMITS.standard} extra numbers`] },
  pro: { name: 'Pro', price: PHONE_PRO_PRICE, minutes: PRO_MINUTES, sms: PRO_SMS, features: ['All Plus features', 'SMS to Telegram & Email', 'Webhook integrations', 'Quick IVR Call', 'Bulk IVR Campaign (start now or schedule)', 'AI conversation campaigns', 'Verify your customers identity via OTP', 'Quick IVR Presets & Scheduling', 'Consistent TTS Voice', `Add up to ${SUB_NUMBER_LIMITS.pro} extra numbers`] },
  business: { name: 'Business', price: PHONE_BUSINESS_PRICE, minutes: BUSINESS_MINUTES, sms: BUSINESS_SMS, features: ['All Pro features', 'Custom caller ID — call from any number', 'IVR Redial Button', 'Custom 2FA Messages', 'Text Triggers', 'Text calls for deaf & hard-of-hearing users', 'Encrypted calls (SRTP)', 'Priority Support', `Add up to ${SUB_NUMBER_LIMITS.business} extra numbers`] },
}

// Language-specific plan features
const plansI18n = {
  en: {
    starter: { features: ['Call forwarding to any number', 'Voicemail with custom greetings', 'SMS forwarded to Telegram', 'SIP credentials for softphones', 'AI receptionist (pay per minute)', `Add up to ${SUB_NUMBER_LIMITS.starter} extra numbers`] },
    standard: { features: ['All Basic features', 'IVR Auto-Attendant (callers press keys)', 'IVR Call Analytics', 'Ring groups — ring several phones at once', 'Call Recording', 'AI call summaries', `Add up to ${SUB_NUMBER_LIMITS.standard} extra numbers`] },
    pro: { features: ['All Plus features', 'SMS to Telegram & Email', 'Webhook integrations', 'Quick IVR Call', 'Bulk IVR Campaign (start now or schedule)', 'AI conversation campaigns', 'Verify your customers identity via OTP', 'Quick IVR Presets & Scheduling', 'Consistent TTS Voice', `Add up to ${SUB_NUMBER_LIMITS.pro} extra numbers`] },
    business: { features: ['All Pro features', 'Custom caller ID — call from any number', 'IVR Redial Button', 'Custom 2FA Messages', 'Text Triggers', 'Text calls for deaf & hard-of-hearing users', 'Encrypted calls (SRTP)', 'Priority Support', `Add up to ${SUB_NUMBER_LIMITS.business} extra numbers`] },
  },
  fr: {
    starter: { features: ['Transfert d\'appels vers n\'importe quel numéro', 'Messagerie vocale personnalisée', 'SMS vers Telegram', 'Identifiants SIP pour softphones', 'Réceptionniste IA (à la minute)', `Jusqu'à ${SUB_NUMBER_LIMITS.starter} numéros supplémentaires`] },
    standard: { features: ['Toutes fonctions Basic', 'Standard automatique IVR', 'Analytiques SVI', 'Groupes de sonnerie', 'Enregistrement d\'appels', 'Résumés d\'appels IA', `Jusqu'à ${SUB_NUMBER_LIMITS.standard} numéros supplémentaires`] },
    pro: { features: ['Toutes fonctions Plus', 'SMS vers Telegram & Email', 'Intégrations Webhook', 'Appel IVR rapide', 'Campagne IVR en masse (immédiate ou planifiée)', 'Campagnes de conversations IA', 'Vérifiez l’identité de vos clients par OTP', 'Préréglages & planification IVR', 'Voix TTS cohérente', `Jusqu'à ${SUB_NUMBER_LIMITS.pro} numéros supplémentaires`] },
    business: { features: ['Toutes fonctions Pro', 'Caller ID personnalisé — appeler depuis n’importe quel numéro', 'Bouton de rappel IVR', 'Messages 2FA personnalisés', 'Déclencheurs SMS', 'Appels texte (sourds et malentendants)', 'Appels chiffrés (SRTP)', 'Support prioritaire', `Jusqu'à ${SUB_NUMBER_LIMITS.business} numéros supplémentaires`] },
  },
  zh: {
    starter: { features: ['呼叫转移至任何号码', '自定义语音信箱', '短信转发至Telegram', 'SIP 软电话凭据', 'AI 接待员（按分钟计费）', `添加最多 ${SUB_NUMBER_LIMITS.starter} 个号码`] },
    standard: { features: ['所有基础版功能', 'IVR自动应答', 'IVR 通话分析', '振铃组', '通话录音', 'AI 通话摘要', `添加最多 ${SUB_NUMBER_LIMITS.standard} 个号码`] },
    pro: { features: ['所有Plus版功能', '短信转Telegram和邮箱', 'Webhook集成', '快速IVR呼叫', '批量IVR活动（立即或定时）', 'AI 对话活动', '通过 OTP 验证客户身份', 'IVR预设与定时', '一致TTS语音', `添加最多 ${SUB_NUMBER_LIMITS.pro} 个号码`] },
    business: { features: ['所有专业版功能', '自定义来电显示 — 从任意号码拨打', 'IVR重拨按钮', '自定义OTP消息', '短信触发器', '文字通话（听障用户）', '加密通话 (SRTP)', '优先支持', `添加最多 ${SUB_NUMBER_LIMITS.business} 个号码`] },
  },
  hi: {
    starter: { features: ['किसी भी नंबर पर कॉल फ़ॉरवर्डिंग', 'कस्टम वॉइसमेल', 'SMS से Telegram', 'सॉफ्टफ़ोन के लिए SIP क्रेडेंशियल्स', 'AI रिसेप्शनिस्ट (प्रति मिनट)', `${SUB_NUMBER_LIMITS.starter} अतिरिक्त नंबर तक`] },
    standard: { features: ['सभी बेसिक सुविधाएँ', 'IVR ऑटो-अटेंडेंट', 'IVR कॉल Analytics', 'रिंग ग्रुप', 'कॉल रिकॉर्डिंग', 'AI कॉल सारांश', `${SUB_NUMBER_LIMITS.standard} अतिरिक्त नंबर तक`] },
    pro: { features: ['सभी Plus सुविधाएँ', 'SMS से Telegram और Email', 'Webhook इंटीग्रेशन', 'त्वरित IVR कॉल', 'बल्क IVR अभियान (अभी या शेड्यूल)', 'AI बातचीत अभियान', 'OTP से अपने ग्राहकों की पहचान सत्यापित करें', 'IVR प्रीसेट और शेड्यूलिंग', 'सुसंगत TTS आवाज़', `${SUB_NUMBER_LIMITS.pro} अतिरिक्त नंबर तक`] },
    business: { features: ['सभी Pro सुविधाएँ', 'कस्टम कॉलर ID — किसी भी नंबर से कॉल करें', 'IVR रीडायल बटन', 'कस्टम OTP संदेश', 'टेक्स्ट ट्रिगर', 'टेक्स्ट कॉल (बधिर उपयोगकर्ता)', 'एन्क्रिप्टेड कॉल (SRTP)', 'प्राथमिकता समर्थन', `${SUB_NUMBER_LIMITS.business} अतिरिक्त नंबर तक`] },
  },
  fa: {
    starter: { features: ['انتقال تماس به هر شماره', 'پیغام‌گیر صوتی با خوشامد سفارشی', 'ارسال SMS به Telegram', 'اطلاعات ورود SIP برای سافت‌فون', 'منشی هوش مصنوعی (دقیقه‌ای)', `افزودن تا ${SUB_NUMBER_LIMITS.starter} شماره اضافه`] },
    standard: { features: ['همه امکانات Basic', 'منشی خودکار IVR', 'آمار تماس IVR', 'گروه زنگ', 'ضبط تماس', 'خلاصه تماس هوش مصنوعی', `افزودن تا ${SUB_NUMBER_LIMITS.standard} شماره اضافه`] },
    pro: { features: ['همه امکانات Plus', 'SMS به Telegram و ایمیل', 'یکپارچه‌سازی Webhook', 'تماس سریع IVR', 'کمپین IVR انبوه (فوری یا زمان‌بندی‌شده)', 'کمپین گفتگوی هوش مصنوعی', 'تأیید هویت مشتریان با OTP', 'پیش‌تنظیم و زمان‌بندی IVR', 'صدای TTS یکسان', `افزودن تا ${SUB_NUMBER_LIMITS.pro} شماره اضافه`] },
    business: { features: ['همه امکانات Pro', 'شناسه تماس‌گیرنده دلخواه — تماس از هر شماره', 'دکمه تماس مجدد IVR', 'پیام‌های OTP سفارشی', 'محرک‌های پیامکی', 'تماس متنی (ناشنوایان)', 'تماس رمزگذاری‌شده (SRTP)', 'پشتیبانی ویژه', `افزودن تا ${SUB_NUMBER_LIMITS.business} شماره اضافه`] },
  },

}
// Texting is hidden from plans until MultiTEL / Infobip texting is switched on (PLAN_TEXTING=true shows it again).
const PLAN_TEXTING = () => String(process.env.PLAN_TEXTING || '').toLowerCase() === 'true'
const SMS_BIT = () => (PLAN_TEXTING() ? `📩 $${OVERAGE_RATE_SMS}/SMS · ` : '')
const TEXTING_FEATURE = /\bSMS\b|短信|एसएमएस|پیامک|texto/i
if (!PLAN_TEXTING()) for (const set of [plans, ...Object.values(plansI18n)]) for (const p of Object.values(set)) if (Array.isArray(p?.features)) p.features = p.features.filter(f => !TEXTING_FEATURE.test(f))

// Feature gating per plan — which features each plan unlocks
const planFeatureAccess = {
  starter: {
    callForwarding: true,
    smsToTelegram: true,
    smsToEmail: false,
    smsWebhook: false,
    voicemail: true,
    sipCredentials: true,
    callRecording: false,
    ivr: false,
    ivrOutbound: false,
    bulkCall: false,
    otpCollection: false,
    ivrRedial: false,
    otpCustomMessages: false,
    aiAgent: true,
    aiCampaigns: false,
    textRelay: false,
    ringGroup: false,
    textTriggers: false,
    aiSummary: false,
    browserRing: true,
    browserPhone: true,
    ivrSchedule: false,
    ivrPresets: false,
    consistentVoice: false,
  },
  standard: {
    callForwarding: true,
    smsToTelegram: true,
    smsToEmail: false,
    smsWebhook: false,
    voicemail: true,
    sipCredentials: true,
    callRecording: true,
    ivr: true,
    ivrOutbound: false,
    bulkCall: false,
    otpCollection: false,
    ivrRedial: false,
    otpCustomMessages: false,
    aiAgent: true,
    aiCampaigns: false,
    textRelay: false,
    ringGroup: true,
    textTriggers: false,
    aiSummary: true,
    browserRing: true,
    browserPhone: true,
    ivrSchedule: false,
    ivrPresets: false,
    consistentVoice: false,
  },
  pro: {
    callForwarding: true,
    smsToTelegram: true,
    smsToEmail: true,
    smsWebhook: true,
    voicemail: true,
    sipCredentials: true,
    callRecording: true,
    ivr: true,
    ivrOutbound: true,
    bulkCall: true,
    otpCollection: true,
    ivrRedial: false,
    otpCustomMessages: false,
    aiAgent: true,
    aiCampaigns: true,
    textRelay: false,
    ringGroup: true,
    textTriggers: false,
    aiSummary: true,
    browserRing: true,
    browserPhone: true,
    ivrSchedule: true,
    ivrPresets: true,
    consistentVoice: true,
  },
  business: {
    callForwarding: true,
    smsToTelegram: true,
    smsToEmail: true,
    smsWebhook: true,
    voicemail: true,
    sipCredentials: true,
    callRecording: true,
    ivr: true,
    ivrOutbound: true,
    bulkCall: true,
    otpCollection: true,
    ivrRedial: true,
    otpCustomMessages: true,
    aiAgent: true,
    aiCampaigns: true,
    textRelay: true,
    ringGroup: true,
    textTriggers: true,
    aiSummary: true,
    browserRing: true,
    browserPhone: true,
    ivrSchedule: true,
    ivrPresets: true,
    consistentVoice: true,
  },
}

const canAccessFeature = (planKey, feature) => {
  return planFeatureAccess[planKey]?.[feature] === true
}
// "any plan" / "the Plus plan or higher" / "the Business plan" — the cheapest plan that unlocks a feature, in words.
const PLAN_ORDER = ['starter', 'standard', 'pro', 'business']
const planNeed = (feature) => {
  const i = PLAN_ORDER.findIndex(k => canAccessFeature(k, feature))
  if (i <= 0) return 'any plan'
  return i === PLAN_ORDER.length - 1 ? `the ${plans[PLAN_ORDER[i]].name} plan` : `the ${plans[PLAN_ORDER[i]].name} plan or higher`
}
const minPlanFor = (feature) => PLAN_ORDER.find(k => canAccessFeature(k, feature)) || null

// ── Bulk IVR maintenance switch (env BULK_IVR_MAINTENANCE=true) ──
// When on, no Bulk IVR campaign can be created or launched on any bot or the web panel,
// and no bulk calls go out over SIP. Quick IVR, the test-call page and number search stay live.
// Campaigns run unless BULK_IVR_MAINTENANCE=true pauses them.
const bulkIvrMaintenance = () => String(process.env.BULK_IVR_MAINTENANCE ?? 'false').toLowerCase() === 'true'
const bulkMaintenanceMsg = (lang) => ({
  en: '🛠️ <b>Bulk IVR is temporarily under maintenance</b>\n\nWe\'re upgrading the calling network. Quick IVR, test calls and buying numbers still work. Bulk campaigns will be back shortly — thanks for your patience.',
  fr: '🛠️ <b>Le Bulk IVR est en maintenance</b>\n\nNous améliorons le réseau d\'appels. L\'IVR rapide, les appels de test et l\'achat de numéros fonctionnent toujours. Les campagnes de masse reviendront bientôt — merci de votre patience.',
  zh: '🛠️ <b>批量 IVR 正在维护中</b>\n\n我们正在升级呼叫网络。快速 IVR、测试呼叫和购买号码仍可使用。批量活动很快恢复，感谢耐心等待。',
  hi: '🛠️ <b>बल्क IVR अस्थायी रूप से रखरखाव में है</b>\n\nहम कॉलिंग नेटवर्क अपग्रेड कर रहे हैं। क्विक IVR, टेस्ट कॉल और नंबर खरीदना अब भी चालू है। बल्क अभियान जल्द लौटेंगे — धन्यवाद।',
  fa: '🛠️ <b>Bulk IVR موقتاً در حال نگهداری است</b>\n\nدر حال ارتقای شبکه تماس هستیم. IVR سریع، تماس آزمایشی و خرید شماره همچنان کار می‌کند. کمپین‌های انبوه به‌زودی بازمی‌گردند — ممنون از صبر شما.',
}[lang] || null) || '🛠️ Bulk IVR is temporarily under maintenance. Quick IVR, test calls and buying numbers still work. Bulk campaigns will be back shortly.'

const upgradeMessage = (feature, currentPlan, lang) => {
  const neededKey = canAccessFeature('standard', feature) ? 'standard' : canAccessFeature('pro', feature) ? 'pro' : 'business'
  const needed = plans[neededKey].name
  // Detect "current plan already meets the required tier" — happens when the
  // gate fires for a non-plan reason (e.g. legacy `sipDisabled` flag stuck
  // from a previous lower plan). Showing "requires Pro or higher. Your
  // current plan: business" is contradictory and confusing — root-caused
  // via @wizardchop 2026-05-05 SIP report. Use a neutral "feature is locked"
  // copy in that case.
  const planRank = { starter: 1, standard: 2, pro: 3, business: 4 }
  const currentRank = planRank[String(currentPlan || '').toLowerCase()] || 0
  const neededRank = planRank[neededKey] || 0
  const planAlreadyMeets = currentRank > 0 && currentRank >= neededRank
  const featureNamesI18n = {
    en: { browserPhone: 'Browser Phone', voicemail: 'Voicemail', sipCredentials: 'SIP Credentials', smsToEmail: 'SMS to Email', smsWebhook: 'SMS Webhook', callRecording: 'Call Recording', ivr: 'IVR / Auto-attendant', ivrOutbound: 'Quick IVR Call', bulkCall: 'Bulk IVR Campaign', otpCollection: 'Verify your customers identity via OTP', ivrRedial: 'IVR Redial', otpCustomMessages: 'Custom 2FA Messages' , ivrSchedule: 'Quick IVR Scheduling', ivrPresets: 'Quick IVR Presets', consistentVoice: 'Saved Default Voice', aiAgent: 'AI Receptionist', aiCampaigns: 'AI Conversation Campaigns', fax: 'Fax' },
    fr: { browserPhone: 'Téléphone Navigateur', voicemail: 'Messagerie Vocale', sipCredentials: 'Identifiants SIP', smsToEmail: 'SMS par Email', smsWebhook: 'Webhook SMS', callRecording: 'Enregistrement d\'Appels', ivr: 'SVI / Standard Auto', ivrOutbound: 'Appel IVR Rapide', bulkCall: 'Campagne IVR en Masse', otpCollection: 'Vérifiez l’identité de vos clients par OTP', ivrRedial: 'Rappel IVR', otpCustomMessages: 'Messages OTP Personnalisés' , ivrSchedule: 'Planification IVR Rapide', ivrPresets: 'Préréglages IVR Rapide', consistentVoice: 'Voix par Défaut', aiAgent: 'Agent Vocal IA', aiCampaigns: 'Campagnes Agent IA', fax: 'Fax' },
    zh: { browserPhone: '浏览器电话', voicemail: '语音信箱', sipCredentials: 'SIP 凭据', smsToEmail: '短信转邮箱', smsWebhook: '短信 Webhook', callRecording: '通话录音', ivr: 'IVR / 自动应答', ivrOutbound: '快速IVR呼叫', bulkCall: '批量IVR活动', otpCollection: '通过 OTP 验证客户身份', ivrRedial: 'IVR 重拨', otpCustomMessages: '自定义OTP消息' , ivrSchedule: '快速IVR定时', ivrPresets: '快速IVR预设', consistentVoice: '默认语音', aiAgent: 'AI 语音助手', aiCampaigns: 'AI 外呼活动', fax: '传真' },
    hi: { browserPhone: 'ब्राउज़र फ़ोन', voicemail: 'वॉइसमेल', sipCredentials: 'SIP क्रेडेंशियल्स', smsToEmail: 'SMS ईमेल पर', smsWebhook: 'SMS Webhook', callRecording: 'कॉल रिकॉर्डिंग', ivr: 'IVR / ऑटो-अटेंडेंट', ivrOutbound: 'त्वरित IVR कॉल', bulkCall: 'बल्क IVR अभियान', otpCollection: 'OTP से अपने ग्राहकों की पहचान सत्यापित करें', ivrRedial: 'IVR रीडायल', otpCustomMessages: 'कस्टम OTP संदेश' , ivrSchedule: 'त्वरित IVR शेड्यूलिंग', ivrPresets: 'त्वरित IVR प्रीसेट', consistentVoice: 'डिफ़ॉल्ट आवाज़', aiAgent: 'AI वॉइस एजेंट', aiCampaigns: 'AI एजेंट कैंपेन', fax: 'फैक्स' },
  }
  const upgradeTemplates = {
    en: (fn, nd, cp) => `🔒 <b>${fn}</b> requires the <b>${nd}</b> plan or higher.\n\nYour current plan: <b>${cp || 'Basic'}</b>\n\nUpgrade via 🔄 Renew / Change Plan.`,
    fr: (fn, nd, cp) => `🔒 <b>${fn}</b> nécessite le forfait <b>${nd}</b> ou supérieur.\n\nVotre forfait actuel : <b>${cp || 'Basic'}</b>\n\nMise à niveau via 🔄 Renouveler / Changer.`,
    zh: (fn, nd, cp) => `🔒 <b>${fn}</b> 需要 <b>${nd}</b> 或更高套餐。\n\n当前套餐：<b>${cp || 'Basic'}</b>\n\n通过 🔄 续费 / 更换套餐 升级。`,
    hi: (fn, nd, cp) => `🔒 <b>${fn}</b> के लिए <b>${nd}</b> या उच्चतर प्लान आवश्यक है।\n\nआपका वर्तमान प्लान: <b>${cp || 'Basic'}</b>\n\n🔄 नवीनीकरण / प्लान बदलें से अपग्रेड करें।`,
  }
  // "Already on a qualifying plan" templates — used when the gate fires for
  // a non-plan reason (rare; e.g. admin-disabled, post-abuse lockout, or a
  // legacy data flag that hasn't been cleared yet). Tells the user to
  // contact support instead of trying to upgrade to a plan they're already
  // on (which would do nothing).
  // Brand's support group (Nomadly → @Hostbay_support; white-labels set SUPPORT_HANDLE_2 in their .env).
  const sup = process.env.SUPPORT_HANDLE_2 || '@Hostbay_support'
  const lockedTemplates = {
    en: (fn, cp) => `🔒 <b>${fn}</b> is temporarily unavailable on this number.\n\nYour current plan: <b>${cp}</b> (already includes this feature).\n\nPlease contact <b>${sup}</b> — we'll re-enable it for you.`,
    fr: (fn, cp) => `🔒 <b>${fn}</b> est temporairement indisponible sur ce numéro.\n\nVotre forfait actuel : <b>${cp}</b> (inclut déjà cette fonctionnalité).\n\nContactez <b>${sup}</b> — nous la réactiverons pour vous.`,
    zh: (fn, cp) => `🔒 <b>${fn}</b> 在此号码上暂时不可用。\n\n当前套餐：<b>${cp}</b>（已包含此功能）。\n\n请联系 <b>${sup}</b> — 我们将为您重新启用。`,
    hi: (fn, cp) => `🔒 इस नंबर पर <b>${fn}</b> अस्थायी रूप से अनुपलब्ध है।\n\nआपका वर्तमान प्लान: <b>${cp}</b> (इस सुविधा को पहले से शामिल करता है)।\n\nकृपया <b>${sup}</b> से संपर्क करें — हम इसे पुनः सक्षम करेंगे।`,
  }
  // SIP-credentials specific upgrade pitch — for STARTER users who tap the
  // gated menu. Reassures them that credentials already exist on Telnyx
  // (provisioned at purchase regardless of plan — see _index.js:1740-1765)
  // and "ready to use" the moment they upgrade. Stronger CTA than the
  // generic upgrade copy used for other locked features.
  const sipCredsUpgradeTemplates = {
    en: (cp) => `🔐 <b>SIP Credentials — Pro / Business only</b>\n\nGood news: your SIP credentials were <b>already provisioned</b> on our network the moment your number was purchased.\n\nYour current plan: <b>${cp || 'Basic'}</b>\nUpgrade to <b>Pro</b> or <b>Business</b> to view and use them in your softphone (Linphone, Zoiper, Bria, etc.) — no extra setup required.\n\nTap <b>🔄 Renew / Change Plan</b> to upgrade.`,
    fr: (cp) => `🔐 <b>Identifiants SIP — Pro / Business uniquement</b>\n\nBonne nouvelle : vos identifiants SIP ont été <b>déjà provisionnés</b> sur notre réseau dès l'achat de votre numéro.\n\nVotre forfait actuel : <b>${cp || 'Basic'}</b>\nPassez à <b>Pro</b> ou <b>Business</b> pour les afficher et les utiliser dans votre softphone (Linphone, Zoiper, Bria, etc.) — aucune configuration supplémentaire requise.\n\nAppuyez sur <b>🔄 Renouveler / Changer</b> pour mettre à niveau.`,
    zh: (cp) => `🔐 <b>SIP 凭据 — 仅限 Pro / Business</b>\n\n好消息：您的 SIP 凭据在购买号码时<b>已自动配置</b>在我们的网络上。\n\n当前套餐：<b>${cp || 'Basic'}</b>\n升级到 <b>Pro</b> 或 <b>Business</b> 即可在您的软电话 (Linphone, Zoiper, Bria 等) 中查看和使用 — 无需额外设置。\n\n点击 <b>🔄 续费 / 更换套餐</b> 升级。`,
    hi: (cp) => `🔐 <b>SIP क्रेडेंशियल्स — केवल Pro / Business</b>\n\nखुशखबरी: आपके नंबर खरीदते ही आपके SIP क्रेडेंशियल्स हमारे नेटवर्क पर <b>स्वतः कॉन्फ़िगर</b> हो गए थे।\n\nआपका वर्तमान प्लान: <b>${cp || 'Basic'}</b>\nअपने सॉफ्टफ़ोन (Linphone, Zoiper, Bria आदि) में देखने और उपयोग करने के लिए <b>Pro</b> या <b>Business</b> में अपग्रेड करें — कोई अतिरिक्त सेटअप आवश्यक नहीं।\n\nअपग्रेड करने के लिए <b>🔄 नवीनीकरण / प्लान बदलें</b> पर टैप करें।`,
  }
  // Pick the right template family based on context:
  //   1. Plan already meets requirement      → lockedTemplates  (locked-state copy)
  //   2. Feature is `sipCredentials`         → sipCredsUpgrade  (creds-already-exist pitch)
  //   3. Anything else                       → upgradeTemplates (generic)
  let templates
  if (planAlreadyMeets) templates = lockedTemplates
  else if (feature === 'sipCredentials') templates = sipCredsUpgradeTemplates
  else templates = upgradeTemplates
  const l = lang && templates[lang] ? lang : 'en'
  const featureNames = featureNamesI18n[l] || featureNamesI18n.en
  const featureName = featureNames[feature] || feature
  if (planAlreadyMeets) return (templates[l] || templates.en)(featureName, currentPlan)
  if (feature === 'sipCredentials') return (templates[l] || templates.en)(currentPlan)
  return (templates[l] || templates.en)(featureName, needed, currentPlan)
}

// ── One-tap plan upgrades ──
// Maps the natural next-tier upgrade. Business has no next tier (top plan).
const NEXT_PLAN = { starter: 'standard', standard: 'pro', pro: 'business' }
const PLAN_UPGRADE_CREDIT_PCT = 0.25      // 14-day upgrade credit: 25% of the current plan's price
const PLAN_UPGRADE_CREDIT_AGE_DAYS = 14   // ...when the upgrade happens within 14 days of buying the number
const PLAN_BILLING_CYCLE_DAYS = 30

// computeUpgradeQuote — the ONE upgrade price used by the Manage-screen button, the upgrade preview, the day-12
// nudge and the web app. Rule (as on the plan cards): upgrade within 14 days of buying the number → 25% of the
// current plan's price is credited; after that the full new-plan price. The expiry date does not change.
// Returns null if either plan key is unknown.
function computeUpgradeQuote(num, newPlanKey) {
  if (!num || !newPlanKey) return null
  const oldPlanKey = num.plan
  const oldPlanObj = plans[oldPlanKey]
  const newPlanObj = plans[newPlanKey]
  if (!oldPlanObj || !newPlanObj) return null
  const lock = num.priceLock && num.priceLock.plan === oldPlanKey ? Number(num.priceLock.price) : 0
  const oldPrice = lock || Number(oldPlanObj.price) || Number(num.planPrice) || 0
  const newPrice = Number(newPlanObj.price) || 0

  const purchaseDate = num.purchaseDate ? new Date(num.purchaseDate) : null
  const ageDays = (purchaseDate && !isNaN(purchaseDate.getTime()))
    ? Math.floor((Date.now() - purchaseDate.getTime()) / 86400000)
    : null
  // No purchase date at all → benefit of the doubt, credit once.
  const eligibleForCredit = ageDays === null || ageDays <= PLAN_UPGRADE_CREDIT_AGE_DAYS
  const credit = eligibleForCredit ? Math.min(oldPrice, parseFloat((oldPrice * PLAN_UPGRADE_CREDIT_PCT).toFixed(2))) : 0
  const chargeAmount = Math.max(0, parseFloat((newPrice - credit).toFixed(2)))

  return {
    oldPlanKey, newPlanKey,
    oldPrice, newPrice,
    ageDays: ageDays === null ? Infinity : ageDays,
    remainingDays: null,
    eligibleForCredit,
    credit, chargeAmount,
    creditAgeLimitDays: PLAN_UPGRADE_CREDIT_AGE_DAYS,
    creditPct: PLAN_UPGRADE_CREDIT_PCT,
    billingCycleDays: PLAN_BILLING_CYCLE_DAYS,
    prorationBasis: eligibleForCredit ? (ageDays === null ? 'no_timestamps' : 'upgrade_credit_25pct') : 'none',
  }
}

// Caller-ID upsell: move a lower-plan number to Business for just the price gap between the two plans.
function callerIdUpgradeQuote(num) {
  const q = computeUpgradeQuote(num, 'business')
  if (!q) return null
  const chargeAmount = Math.max(0, parseFloat((q.newPrice - q.oldPrice).toFixed(2)))
  return { ...q, chargeAmount, credit: 0, eligibleForCredit: false, prorationBasis: 'price_difference' }
}

// nextUpgradePlan — returns the natural next-tier plan key for one-tap
// upgrades, or null if the number is on the top tier / sub-number / current
// plan-key is unknown / next plan is not currently available.
function nextUpgradePlan(num) {
  if (!num || num.isSubNumber) return null
  const next = NEXT_PLAN[num.plan]
  if (!next) return null
  if (!isPlanAvailable(next)) return null
  return next
}


const planByButton = {}
planByButton[btn.starterPlan] = 'starter'
planByButton[btn.standardPlan] = 'standard'
planByButton[btn.proPlan] = 'pro'
planByButton[btn.businessPlan] = 'business'

// ── Text messages ──
const txt = {
  hubWelcome: `📞 <b>Cloud IVR</b> <i>by ${process.env.BRAND_PHONE_NAME || 'Speechcue'}</i>

Built for nomads, founders, small businesses, remote teams and sales teams.

Virtual numbers in ${CLOUD_COUNTRY_COUNT} countries · Most are live in minutes

📞 Call forwarding · 💬 SMS to Telegram · 🌐 Browser calls · 🤖 IVR · 🔗 SIP

Plans from <b>$${PHONE_STARTER_PRICE}/mo</b> with incoming minutes and SMS included.

👉 Tap <b>🛒 Get a Plan</b> to get your plan and number in 4 quick steps.`,

  howItWorks: `📞 <b>Cloud IVR — How It Works</b>

Virtual phone numbers in ${CLOUD_COUNTRY_COUNT} countries, managed from Telegram.

<b>🚀 Quick Start:</b>
1. Choose Plan → Pick Country → Select Number
2. Pay from wallet → most numbers go live right away (a few countries need ID details first)

<b>📞 Features:</b>
• Forward calls to any phone
• SMS delivered to Telegram
• Browser calls at ${CALL_PAGE_URL}
• SIP softphone support
• Quick IVR & Bulk campaigns
• Auto-attendant menus
• Custom voicemail

<b>💰 Billing:</b>
Incoming calls you answer on SIP/browser + received SMS are included · Call forwarding & outgoing calls are charged from your wallet

<b>📋 Plans:</b>
💡 Basic $${PHONE_STARTER_PRICE}/mo — ${plans.starter.minutes} inbound min · Forwarding, voicemail, SIP softphone, AI receptionist
🧩 Plus $${PHONE_STANDARD_PRICE}/mo — ${plans.standard.minutes} inbound min · + Keypad menu (IVR), ring groups, call recording, AI call summaries
⭐ Pro $${PHONE_PRO_PRICE}/mo — ${plans.pro.minutes} inbound min · + Quick & Bulk IVR, AI conversation campaigns, customer identity checks via OTP, scheduling & presets
👑 Business $${PHONE_BUSINESS_PRICE}/mo — ${BUSINESS_MINUTES} inbound min · + Custom caller ID, IVR redial, Text Triggers, encrypted calls, priority support

🧪 Try SIP free — tap <b>🧪 Test SIP Free</b>`,

  selectCountry: '📍 Select country for your new phone number:',

  selectType: (country, types = ['local', 'toll_free']) => {
    const d = { local: '<b>📍 Local</b> — geographic number with an area code', mobile: '<b>📱 Mobile</b> — number from the mobile range', national: '<b>🌐 National</b> — nationwide number, no area code', toll_free: '<b>📞 Toll-Free</b> — free for callers, nationwide' }
    return `📱 Select number type for <b>${country}</b>:\n\n${types.map(t => d[t]).filter(Boolean).join('\n')}`
  },

  selectArea: '🏙️ Select area or enter your preferred area code:',
  enterAreaCode: 'Enter area code (e.g. 415):',

  searching: '🔍 Searching available numbers...',

  noSearchResults: '❌ No numbers available for this criteria. Try a different area or country.',

  showNumbers: (location, numbers) => {
    let text = `📞 Available numbers in <b>${location}</b>:\n\n`
    numbers.forEach((n, i) => {
      const caps = n._capabilities || n.capabilities || {}
      const voice = caps.voice === true || caps.voice === 'True'
      const sms = caps.sms === true || caps.sms === 'True'
      const fax = caps.fax === true || caps.fax === 'True'
      let capLabel = ''
      if (voice) capLabel += '📞'
      if (sms) capLabel += '💬'
      if (fax) capLabel += '📠'
      text += `${i + 1}️⃣  ${formatPhone(n.phone_number)} ${capLabel}\n`
    })
    text += '\n📞 = Voice  💬 = SMS  📠 = Fax\nTap a number to select it.'
    return text
  },

  selectPlan: (number) => {
    let text = `✅ Selected: <b>${formatPhone(number)}</b>\n\n📋 Choose your plan:\n\n`
    if (PHONE_STARTER_ON) {
      text += `<b>💡 Basic — $${PHONE_STARTER_PRICE}/mo</b>\n<i>👤 Best for nomads and travellers</i>\n📞 ${plans.starter.minutes} inbound min · ${SMS_BIT()}${plansI18n.en.starter.features.join(' · ')}\n🛡️ <i>14-day upgrade credit — 25% of your Basic price comes off Pro/Business if you upgrade within 14 days</i>\n\n`
    }
    if (PHONE_STANDARD_ON) {
      text += `<b>🧩 Plus — $${PHONE_STANDARD_PRICE}/mo</b>\n<i>👤 Best for teams answering customer calls</i>\n📞 ${plans.standard.minutes} inbound min · ${SMS_BIT()}${plansI18n.en.standard.features.join(' · ')}\n\n`
    }
    if (PHONE_PRO_ON) {
      text += `<b>⭐ Pro — $${PHONE_PRO_PRICE}/mo</b>\n<i>👤 Best for small businesses and remote teams</i>\n📞 ${plans.pro.minutes} inbound min · ${SMS_BIT()}${plansI18n.en.pro.features.join(' · ')}\n<b>🎙 Outbound:</b> ✅ <i>Quick IVR + Bulk IVR + AI conversation campaigns + customer identity checks via OTP</i>\n🛡️ <i>14-day upgrade credit — 25% of your Pro price comes off Business if you upgrade within 14 days</i>\n\n`
    }
    if (PHONE_BUSINESS_ON) {
      text += `<b>👑 Business — $${PHONE_BUSINESS_PRICE}/mo</b>\n<i>👤 Best for sales and outreach teams</i>\n📞 ${plans.business.minutes} inbound min · ${SMS_BIT()}${plansI18n.en.business.features.join(' · ')}\n<b>🎙 IVR / SIP softphone:</b> ✅ <i>Pro + Custom caller ID + Redial + Scheduling + Presets + Custom OTP messages</i>\n\n`
    }
    text += `<i>📞 Included minutes cover incoming calls you answer via SIP/browser. Call forwarding to another phone & all outbound calls (incl. IVR/OTP) are billed from your wallet.</i>\n<i>⚠️ Keypad menu (IVR) starts on Plus. Quick IVR, Bulk IVR, AI conversation campaigns and OTP start on Pro.</i>`
    return text
  },

  orderSummary: (number, country, plan, price) => {
    const planKey = (plan.name || '').toLowerCase()
    const ivrLine = ''
    const creditLine = planKey === 'starter'
      ? `\n<i>🛡️ 14-day upgrade credit — 25% of your Basic price comes off Pro/Business if you upgrade within 14 days</i>`
      : planKey === 'pro'
      ? `\n<i>🛡️ 14-day upgrade credit — 25% of your Pro price comes off Business if you upgrade within 14 days</i>`
      : ''
    return `🧾 <b>Step 4 of 4 · Review & pay</b>\n\n📞 <b>${formatPhone(number)}</b> · ${country}\n📦 <b>${plan.name}</b> — $${price}/mo, renews monthly\n✅ ${plan.minutes} incoming minutes · ${plan.sms} SMS\n\n💰 Due today: <b>$${price}</b>\n<i>Outgoing calls and call forwarding are paid from your wallet.</i>${creditLine}${ivrLine}`
  },

  paymentPrompt: () => `Choose how to pay:`,

  activated: (number, plan, price, sipUser, sipDomain, expiry) => `🎉 <b>You're live!</b>

📞 Number: <b>${formatPhone(number)}</b>
📦 Plan: ${plan} ($${price}/mo) · renews ${expiry}
${/starter/i.test(String(plan)) ? `
💬 Texts to this number arrive in this chat.
📲 Set call forwarding: 📱 My Numbers → Call Forwarding
<i>Want a SIP softphone or IVR? Upgrade to Pro anytime.</i>` : `
━━━ <b>SIP login</b> ━━━
🌐 Server: ${sipDomain}
👤 Username: ${sipUser}
🔑 Password: tap <b>🔑 SIP Credentials</b> below to show it
📡 Port: 5060 (UDP/TCP) · 5061 (TLS)

━━━ <b>Start calling</b> ━━━
• Browser: <a href="${CALL_PAGE_URL}">${CALL_PAGE_URL.replace('https://', '')}</a> — no app needed
• Softphone: install Zoiper or Linphone and enter the SIP login above
• Auto-dialer: Ecsow, VICIdial or any SIP dialer — same SIP login, this number is your caller ID
• SMS: texts to this number arrive in this chat
• Forwarding: 📱 My Numbers → Call Forwarding`}`,

  noNumbers: '📱 You don\'t have any phone numbers yet.\n\nTap below to get your first virtual number.',

  // ── Sub-Number Messages ──
  subNumberLimitReached: (plan, limit) => `⚠️ You've reached the sub-number limit for <b>${plan}</b> plan (${limit} numbers).\n\nUpgrade to a higher plan for more sub-numbers.`,
  
  subNumberOrderSummary: (number, country, parentNumber, price, parentPlan) => `📋 <b>Sub-Number Order</b>

📞 New: ${formatPhone(number)} · ${country}
🔗 Added to: ${formatPhone(parentNumber)} (${parentPlan} Plan)
💰 Price: <b>$${typeof price === 'number' ? price.toFixed(2) : price}/mo</b>

⚡ Shares parent plan minutes & SMS pool
🔑 Own SIP credentials included`,

  subActivated: (number, parentNumber, price, sipUser, sipDomain, expiry) => `🎉 <b>Sub-Number Added!</b>

📞 Number: ${formatPhone(number)}
🔗 Linked to: ${formatPhone(parentNumber)}
💰 Price: $${typeof price === 'number' ? price.toFixed(2) : price}/mo
📅 Renewal: ${expiry}

━━━ <b>SIP Credentials</b> ━━━
🌐 Server: ${sipDomain}
👤 Username: ${sipUser}
🔑 Password: ●●●●●●●● (use 🔑 SIP Credentials to reveal)
📡 Port: 5060 (UDP/TCP) | 5061 (TLS)

━━━ <b>Quick Setup</b> ━━━
• Browser: <a href="${CALL_PAGE_URL}">${CALL_PAGE_URL.replace('https://', '')}</a>
• Softphone: install Zoiper or Linphone and enter the SIP login above
• Auto-dialer: Ecsow, VICIdial or any SIP dialer — same SIP login, this number is your caller ID
• Minutes & SMS shared with parent number's plan pool`,

  adminSubPurchase: (name, number, parentNumber, price, paymentMethod) => `➕ <b>Sub-Number Added</b>\n👤 ${name}\n📞 ${maskPhone(number)} → ${maskPhone(parentNumber)}\n💰 $${price} · ${paymentMethod}`,
  adminSubPurchasePrivate: (name, number, parentNumber, price, paymentMethod) => `➕ <b>Sub-Number Added</b>\n👤 ${name}\n📞 New: ${formatPhone(number)}\n🔗 Parent: ${formatPhone(parentNumber)}\n💰 $${price}/mo · ${paymentMethod}`,
  
  // Sub-number flow messages
  subAddNumberHeader: (plan, parentNumber) => `➕ <b>Add Number to ${plan.charAt(0).toUpperCase() + plan.slice(1)} Plan</b>\n📞 Parent: ${formatPhone(parentNumber)}\n\n🌍 Select country for your new number:`,
  subNumbersAvailable: '📱 <b>Sub-Number — Available</b>',
  subNumberArea: (area) => `📱 <b>Sub-Number — Area ${area}</b>`,
  subNumberSelected: (location) => `📱 <b>Sub-Number — ${location}</b>`,
  bulkIvrSupport: '☎️ = Supports Bulk IVR',
  tapToSelect: 'Tap to select:',

  myNumbersList: (numbers) => {
    let text = '📱 <b>Your Cloud IVR Numbers:</b>\n\n'
    // Separate primary and sub numbers
    const primaryNumbers = numbers.filter(n => !n.isSubNumber)
    const subNumbers = numbers.filter(n => n.isSubNumber)
    primaryNumbers.forEach((n, i) => {
      const status = n.status === 'active' ? '✅ Active' : n.status === 'suspended' ? '⚠️ Suspended' : n.status === 'inactive_released' ? '🚫 Inactive (released by provider)' : '🗑️ Deleted'
      text += `${i + 1}️⃣  ${formatPhone(n.phoneNumber)}  ${status}\n`
      text += `    ${n.plan.charAt(0).toUpperCase() + n.plan.slice(1)} Plan · Renews ${shortDate(n.expiresAt)}\n`
      if (n.provider === 'twilio' && !isTwilioEnabled() && (n.status === 'active' || n.status === 'suspended')) {
        text += `    🔧 <i>Being upgraded to our new calling network — temporarily paused</i>\n`
      }
      if (n.status === 'inactive_released') {
        const hoursLeft = n._inactiveSince ? Math.max(0, 48 - Math.round((Date.now() - new Date(n._inactiveSince).getTime()) / 3600000)) : '?'
        text += `    <i>Auto-removal in ~${hoursLeft}h · Contact support if this is an error</i>\n`
      }
      // Show sub-numbers under this parent
      const subs = subNumbers.filter(s => s.parentNumber === n.phoneNumber && (s.status === 'active' || s.status === 'suspended'))
      if (subs.length > 0) {
        subs.forEach(s => {
          const subStatus = s.status === 'active' ? '✅' : '⚠️'
          text += `    ├ ${formatPhone(s.phoneNumber)} ${subStatus} (sub · $${s.planPrice}/mo)\n`
        })
      }
      text += '\n'
    })
    return text
  },

  manageNumber: (n, subCount, subLimit, allNumbers) => {
    // Same shared allowance the call/SMS limits enforce: main line + its extra lines, main line's plan.
    const pool = require('./plan-lifecycle.js').poolUsage(allNumbers && allNumbers.length ? allNumbers : [n], n)
    const minLimit = pool.minuteLimit === Infinity ? 'Unlimited' : pool.minuteLimit
    const smsLimit = pool.smsLimit === Infinity ? 0 : pool.smsLimit
    const minUsed = pool.minutesUsed
    const smsUsed = pool.smsUsed
    const minDisplay = minLimit === 'Unlimited' ? `${minUsed} (Unlimited)` : `${minUsed} / ${minLimit}`
    const smsDisplay = `${smsUsed} / ${smsLimit}`
    const minWarning = minLimit !== 'Unlimited' && minUsed >= minLimit ? `\n💰 <b>Overage active</b> — $${OVERAGE_RATE_MIN}/min from wallet` : ''
    const smsWarning = smsUsed >= smsLimit ? `\n💰 <b>Overage active</b> — $${OVERAGE_RATE_SMS}/SMS from wallet` : ''

    // Dynamic capabilities
    const hasSms = n.capabilities?.sms !== false && n.features?.sms !== false
    const hasFax = n.capabilities?.fax === true
    const hasVoice = n.capabilities?.voice !== false

    let text = `⚙️ Managing: <b>${formatPhone(n.phoneNumber)}</b>`
    if (n.isSubNumber) text += ` <i>(sub-number)</i>`
    if (n.provider === 'twilio' && !isTwilioEnabled() && n.status !== 'inactive_released') {
      text += `\n\n🔧 <b>This number is being upgraded</b>\nWe're moving it to our new, more reliable calling network. Calls and SMS from it are paused for a short while. No action needed — we'll notify you when it's ready. Questions? Tap 💬 Support.`
    }
    if (n.status === 'inactive_released') {
      const hoursLeft = n._inactiveSince ? Math.max(0, 48 - Math.round((Date.now() - new Date(n._inactiveSince).getTime()) / 3600000)) : '?'
      text += `\n\n🚫 <b>INACTIVE — Released by Provider</b>\nThis number has been removed by the telecom provider and can no longer make or receive calls.\nIt will be auto-removed from your account in ~${hoursLeft}h.\n\nIf this is an error, contact support immediately.`
      return text
    }
    if (n.isSubNumber) {
      text += `\n\nStatus: ${n.status === 'active' ? '✅ Active' : '⚠️ ' + n.status}\nSub-number — $${n.planPrice}/mo (under ${n.plan.charAt(0).toUpperCase() + n.plan.slice(1)} plan)`
    } else {
      text += `\n\nStatus: ${n.status === 'active' ? '✅ Active' : '⚠️ ' + n.status}\nPlan: ${n.plan.charAt(0).toUpperCase() + n.plan.slice(1)} ($${n.planPrice}/mo)`
    }
    if (n.isSubNumber && n.parentNumber) text += `\n🔗 Parent: ${formatPhone(n.parentNumber)}`
    if (hasVoice) text += `\n📞 Inbound Minutes: ${minDisplay}${minWarning}`
    if (hasSms) text += `\n📩 Plan SMS: ${smsDisplay} (received texts + web replies, shared with extra lines)${smsWarning}`
    if (hasFax) text += `\n📠 Fax: Included — inbound faxes forwarded to Telegram`
    if (hasVoice) text += `\n💳 Outbound calls charged from wallet`

    // Capabilities badge
    const caps = []
    if (hasVoice) caps.push('Voice')
    if (hasSms) caps.push('SMS')
    if (hasFax) caps.push('Fax')
    text += `\n📋 Capabilities: ${caps.join(' · ')}`

    // Sub-number count for primary numbers
    if (!n.isSubNumber && subCount !== undefined && subLimit !== undefined) {
      text += `\n➕ Sub-numbers: ${subCount} / ${subLimit}`
    }

    // ⚠️ IVR-incomplete badge — visible BEFORE user opens the IVR submenu
    if (n.features?.ivr?.enabled && Object.keys(n.features.ivr.options || {}).length === 0) {
      text += `\n\n⚠️ <b>IVR enabled but incomplete</b> — no menu options. Callers will skip the menu and go to voicemail. Tap <b>🤖 IVR / Auto-attendant</b> to add options.`
    }

    // Browser call hint
    if (hasVoice) text += `\n\n🌐 <a href="${CALL_PAGE_URL}">Make & receive calls in browser</a>`

    // "Last changed: X ago" — sourced from `n.updatedAt`, stamped by updatePhoneNumberFeature / updatePhoneNumberField
    const lastChanged = formatRelativeTime(n.updatedAt, 'en')
    if (lastChanged) text += `\n<i>🕒 Last changed: ${lastChanged}</i>`

    return text
  },

  // Call Forwarding
  forwardingStatus: (number, config, walletBal) => {
    const status = config?.enabled ? '✅ Active' : '❌ Off'
    let text = `📞 <b>Call Forwarding</b> — ${formatPhone(number)}\n\nStatus: ${status}`
    if (config?.enabled) {
      text += `\n📲 ${formatPhone(config.forwardTo)} · ${config.mode}`
      text += `\n🎵 Hold Music: ${config.holdMusic ? 'ON' : 'OFF'}`
      text += `\n🔁 Backup numbers: ${(config.backups || []).length ? config.backups.map(formatPhone).join(', ') : 'none'}`
    }
    const rate = config?.forwardTo && config.forwardTo.startsWith('+1') ? OVERAGE_RATE_MIN : CALL_FORWARDING_RATE_MIN
    text += `\n💳 Charged from wallet at $${rate}/min`
    if (walletBal !== undefined) {
      text += ` · 💳 $${walletBal.toFixed(2)}`
    }
    return text
  },
  enterForwardNumber: (walletBal) => {
    let text = `Enter forwarding number with country code (e.g. +14155551234)\n💰 Rate: <b>$${CALL_FORWARDING_RATE_MIN}/min</b>`
    if (walletBal !== undefined) {
      text += ` · 💳 $${walletBal.toFixed(2)}`
      if (walletBal < CALL_FORWARDING_RATE_MIN) text += `\n⚠️ Top up <b>$25</b> via 👛 Wallet first.`
    }
    return text
  },
  forwardingUpdated: (number, forwardTo, mode, walletBal) => {
    let text = `✅ <b>Forwarding Active</b>\n\n📞 ${formatPhone(number)} → ${formatPhone(forwardTo)}\n📋 ${mode} · $${CALL_FORWARDING_RATE_MIN}/min`
    if (walletBal !== undefined) {
      const estMin = Math.floor(walletBal / CALL_FORWARDING_RATE_MIN)
      text += `\n💳 $${walletBal.toFixed(2)} (~${estMin} min)`
      if (walletBal < 25) text += `\n💡 Top up to <b>$25</b> for uninterrupted forwarding.`
    }
    return text
  },
  forwardingBlocked: (number) => `🚫 <b>Blocked</b> — ${formatPhone(number)} is a premium destination.\nTap 💬 <b>Get Support</b> to request activation.`,
  forwardingNotRoutable: (number) => `⚠️ ${formatPhone(number)} is not routable. Check the number or tap 💬 <b>Get Support</b>.`,
  forwardingInsufficientBalance: (walletBal) => `🚫 <b>Insufficient Balance</b>\n\n💳 $${(walletBal || 0).toFixed(2)} · Need $${CALL_FORWARDING_RATE_MIN}/min\n\n👉 Top up <b>$25</b> via 👛 Wallet to activate forwarding.`,
  forwardingDisabled: (number) => `✅ Forwarding disabled for ${formatPhone(number)}.`,

  // SMS Settings
  smsSettingsMenu: (number, config, plan) => {
    const tg = config?.toTelegram ? '✅ ON' : '❌ OFF'
    const em = config?.toEmail ? '✅ ' + config.toEmail : '❌ OFF'
    const wh = config?.webhookUrl ? '✅ Set' : '❌ Not Set'
    const canEmail = canAccessFeature(plan, 'smsToEmail')
    const canWebhook = canAccessFeature(plan, 'smsWebhook')
    const planName = plan ? plan.charAt(0).toUpperCase() + plan.slice(1) : 'Unknown'
    return `📩 <b>Inbound SMS Settings</b> for <b>${formatPhone(number)}</b>

📌 SMS is <b>inbound only</b> — you receive SMS to this number but cannot send outbound.

📲 Forward to Telegram: ${tg}
📧 Forward to Email: ${canEmail ? em : `🔒 Requires Pro plan or higher (current: ${planName})`}
🔗 Webhook URL: ${canWebhook ? wh : `🔒 Requires Pro plan or higher (current: ${planName})`}`
  },
  smsToggled: (channel, state) => `${channel} is now ${state ? '✅ ON' : '❌ OFF'}`,

  // Fax Settings
  faxSettingsMenu: (number, config, provider) => {
    const tg = config?.toTelegram !== false ? '✅ ON' : '❌ OFF'
    if (provider === 'twilio') {
      return `📠 <b>Fax Settings</b> for <b>${formatPhone(number)}</b>\n\n⚠️ <b>Fax is not available for this number type.</b>\nThe provider for this number has discontinued fax service. Inbound faxes cannot be received.\n\nTo use fax, purchase a number with fax capability from a supported provider.`
    }
    return `📠 <b>Fax Settings</b> for <b>${formatPhone(number)}</b>\n\nInbound faxes are received as PDF and forwarded to this Telegram chat.\n\n📲 Forward to Telegram: ${tg}`
  },
  faxToggled: (state) => `📠 Fax to Telegram is now ${state ? '✅ ON' : '❌ OFF'}`,
  faxReceived: (from, to, pages) => `📠 <b>Fax Received</b>\nFrom: ${from}\nTo: ${formatPhone(to)}${pages ? `\nPages: ${pages}` : ''}`,
  faxFailed: (from, to, reason) => `📠 <b>Fax Failed</b>\nFrom: ${from}\nTo: ${formatPhone(to)}\nReason: ${reason || 'Unknown'}`,
  enterEmail: 'Enter the email address to forward SMS messages to:',
  emailSet: (email) => `✅ SMS to Email enabled!\nAll inbound SMS will also be sent to <b>${email}</b>.`,
  enterWebhook: 'Enter your webhook URL (inbound SMS will be POSTed as JSON):',
  webhookSet: (url) => `✅ Webhook URL configured!\nSMS will be POSTed to: ${url}`,

  // Voicemail
  voicemailMenu: (number, config) => {
    if (!config?.enabled) {
      return `🎙️ Voicemail for <b>${formatPhone(number)}</b>\n\nStatus: ❌ Disabled\n\nWhen enabled, unanswered calls will hear a greeting and callers can leave a voice message.`
    }
    const tg = config.forwardToTelegram ? '✅ ON' : '❌ OFF'
    const em = config.forwardToEmail ? '✅ ' + config.forwardToEmail : '❌ OFF'
    let greetInfo = ''
    if (config.greetingType === 'custom' && config.customAudioGreetingUrl) {
      greetInfo = '🎤 Custom Audio'
    } else if (config.greetingType === 'custom' && config.customGreetingText) {
      greetInfo = `📝 Custom: "${config.customGreetingText}"`
    } else {
      greetInfo = '🔊 Default: "You have reached ' + formatPhone(number) + '. Please leave a message after the tone."'
    }
    return `🎙️ Voicemail for <b>${formatPhone(number)}</b>\n\nStatus: ✅ Enabled\n🎤 Greeting: ${greetInfo}\n\n📲 Send to Telegram: ${tg}\n📧 Send to Email: ${em}\n⏰ Ring Time: ${config.ringTimeout || 25}s`
  },
  voicemailEnabled: (number) => `✅ Voicemail enabled for ${formatPhone(number)}!\nRecordings will be sent to this Telegram chat.`,
  voicemailDisabled: (number) => `✅ Voicemail disabled for ${formatPhone(number)}.`,

  vmGreetingMenu: (number, vm) => {
    let current = ''
    if (vm?.greetingType === 'custom' && vm?.customAudioGreetingUrl) {
      current = '🎤 Custom Audio\n📎 Audio file uploaded'
    } else if (vm?.greetingType === 'custom' && vm?.customGreetingText) {
      current = `📝 Custom Text: "${vm.customGreetingText}"`
    } else {
      current = `🔊 Default: "You have reached ${formatPhone(number)}. Please leave a message after the tone."`
    }
    return `🔊 <b>Voicemail Greeting</b> for <b>${formatPhone(number)}</b>\n\nCurrent: ${current}\n\nChoose an option below:`
  },
  vmSendAudioPrompt: '🎤 <b>Custom Audio Greeting</b>\n\nSend a voice message or audio file to use as your voicemail greeting.\n\nCallers will hear this audio when they reach your voicemail.\n\n<i>Tip: Record a professional greeting like "Hi, you\'ve reached [name]. I can\'t answer right now. Please leave a message after the tone."</i>',
  vmAudioSaved: '✅ Custom audio greeting saved! Callers will now hear your uploaded greeting.',
  vmDefaultRestored: '✅ Voicemail greeting reset to default text-to-speech.',
  vmTextGreetingPrompt: 'Enter a custom greeting text (will be read aloud by text-to-speech):',
  vmTextGreetingSet: (text) => `✅ Custom text greeting saved!\n\n"${text}"`,

  // SIP
  sipCredentialsMsg: (number, username, domain) => `🔑 SIP Credentials for <b>${formatPhone(number)}</b>

🌐 SIP Server: ${domain}
👤 Username: <code>${username}</code>
🔑 Password: ●●●●●●●●
📡 Ports: 5060 (UDP/TCP) · 5061 (TLS)
🎵 Codecs: G.711μ, G.711a, Opus`,

  sipRevealed: (password) => `🔑 Password: <code>${password}</code>\n\n⚠️ Save this now — this message will be deleted in 30 seconds.`,
  sipReset: (password) => `✅ SIP password has been reset!\n\n🔑 New Password: <code>${password}</code>\n\n⚠️ Save this now. Update this password on all your SIP devices.`,

  // ── Test My Number ──
  testMyNumber: {
    placing: (phone) => `🆓 <b>Free test ring</b> — calling <code>${phone}</code> from a ${(process.env.CHAT_BOT_BRAND || 'Nomadly')} test line… pick up on your softphone and press <b>1</b> when it rings (you have ~12 seconds after answer).\n\nResult will appear here within 60 seconds.`,
    successDtmf: (phone) => `✅ <b>Reached your SIP device</b> — calls to <code>${phone}</code> are working end-to-end. The far end answered and a key was pressed.`,
    voicemail: (phone) => `⚠️ <b>Got voicemail / PBX answer</b> on <code>${phone}</code>.\n\nThis usually means a PBX (3CX, FreePBX, Asterisk…) is answering and dumping the call to its own voicemail instead of ringing your extension.\n\nFix: open /sipguide for the SIP TRUNK setup walk-through, or switch to a single-line softphone (Linphone, Zoiper) for an instant fix.`,
    answeredNoDtmf: (phone) => `⚠️ <b>Call answered, but no key was pressed</b> on <code>${phone}</code> within 12 seconds.\n\nIf you didn't pick up, your softphone may not be receiving the call. If you DID pick up but didn't press 1, just retry. If a PBX (3CX/FreePBX) is involved, see /sipguide for SIP TRUNK setup.`,
    noAnswer: (phone) => `❌ <b>No answer</b> on <code>${phone}</code>.\n\nMake sure your softphone (Linphone / Zoiper / 3CX trunk) is registered and online, then run the test again. Open /sipguide for setup help.`,
    throttled: (max) => `⏳ You've already run ${max} tests on this number in the last 24 hours. Please wait before testing again.`,
    inactive: (phone) => `❌ Number <code>${phone}</code> is not active — testing is only available for active numbers.`,
    placeFailed: (err) => `❌ Couldn't place test call: ${err}`,
  },

  // ── Test Outbound SIP ──
  testOutboundSip: {
    listening: (phone, sipUser) => `📤 <b>Outbound SIP Test — listening for 90s</b>\n\n📞 Number: <code>${phone}</code>\n🔑 SIP user: <code>${sipUser}</code>\n\nFrom your softphone, dial <b>any number</b> within the next 90 seconds — your own mobile is ideal.\n\n💡 The call will be intercepted safely: <b>no wallet charges</b>, <b>no PSTN leg</b> will be placed. We just verify your softphone's outbound path reaches our servers with the correct SIP credentials.\n\nResult will appear here as soon as your call arrives.`,
    success: (phone, sipUser, provider, destination, elapsedSec) => `✅ <b>Outbound SIP verified</b>\n\nYour softphone successfully placed an outbound call.\n\n📞 Number: <code>${phone}</code>\n🔑 SIP user: <code>${sipUser}</code>\n🌐 Provider: <code>${provider}</code>\n📍 You dialed: <code>${destination}</code>\n⏱️ Latency to our servers: ${elapsedSec}s\n\n💡 The call was intercepted — no wallet charges, no PSTN leg placed. Your outbound SIP path is working end-to-end.`,
    timeout: (phone) => `❌ <b>No outbound SIP call detected</b> on <code>${phone}</code> in 90 seconds.\n\nLikely causes:\n• <b>SIP 403 Forbidden on register</b> — a mistyped username or password, or one cut short by the dialer. Copy-paste from 🔑 SIP Credentials; don't retype. Also make sure the domain <code>sip.speechcue.com</code> is in the <i>Domain / SIP Server</i> field, NOT appended to the username.\n• Softphone not registered — check the registration/status light in Linphone/Zoiper/MicroSIP\n• Wrong SIP credentials — verify username + password via <b>🔑 SIP Credentials</b>\n• Firewall blocking UDP 5060 / SIP traffic\n• <b>Predictive / auto-dialer</b> (Ecsow, DialFire, X-Lite) or PBX (3CX / FreePBX) misconfigured as user/extension instead of SIP TRUNK — see /sipguide\n\nOnce you see "Registered" in your softphone, run the test again.`,
    throttled: (max) => `⏳ You've already run ${max} outbound SIP tests on this number in the last 24 hours. Try again later.`,
    inactive: (phone) => `❌ Number <code>${phone}</code> is not active — outbound SIP testing is only available for active numbers.`,
    noSipConfigured: (phone) => `❌ No SIP credentials on <code>${phone}</code>. Set up SIP first via <b>🔑 SIP Credentials</b>, then retry.`,
  },

  softphoneGuide: (domain) => `📖 <b>SIP Setup Guide</b>

<b>🌐 Browser (Easiest)</b>
Make &amp; receive calls directly in your browser:
<a href="${CALL_PAGE_URL}">${CALL_PAGE_URL.replace('https://', '')}</a>
No sign-up or app install needed — just enter your SIP credentials.

<b>📱 Softphone Apps — Recommended</b>
Use a single-line softphone (one device per credential):
• <b>Linphone</b> — iOS / Android / Mac / Windows / Linux (free)
• <b>Zoiper</b> — iOS / Android / Desktop (free)
• <b>MicroSIP</b> — Windows (free, lightweight)
• <b>Bria Solo</b> — paid, polished UI

<b>Setup steps</b>
1. Install the app
2. Add Account → SIP / VoIP
3. Username + Password from 🔑 SIP Credentials — <b>copy-paste, don't retype</b>
4. Domain / SIP Server: <code>${domain}</code> — put this in the <i>Domain</i> field ONLY, do NOT append it to the username
5. Port 5060 (UDP/TCP) or 5061 (TLS) · DTMF: RFC 2833 · Codec: G.711μ
• STUN: turn it <b>OFF</b> (Zoiper: account → Network settings → STUN → off). Zoiper error "STUN server … (57)" = STUN is on. If your app requires one, use <code>${domain}</code> port 3478
6. Save and make a test call

⚠️ <b>Getting "403 Forbidden" / registration failed?</b>
The three usual causes:
1. <b>Username got truncated</b> — some old dialers cut long usernames short. Copy-paste the full username exactly.
2. <b>Domain in the wrong field</b> — the username box holds ONLY the username. Do NOT enter <code>username@${domain}</code> there. The <code>@${domain}</code> part belongs in the "Domain / SIP Server" field.
3. <b>Wrong password</b> — passwords are case-sensitive hex. Tap 🔄 Reset Password if unsure and copy-paste the fresh one.

⚠️ <b>Using Ecsow, DialFire, X-Lite, or another predictive / auto-dialer?</b>
These are <b>NOT</b> single-line softphones — they're built for outbound campaigns and expect a <b>SIP TRUNK</b>. If you added the credentials as a "SIP Account" / "Extension", you'll see registration errors (401/403) or calls that connect but drop instantly. Switch the account type to <b>SIP Trunk</b> and use the same domain / port / username / password.

⚠️ <b>Using 3CX, FreePBX, Asterisk or another PBX?</b>
Don't add the SIP credential as a "user / extension" — a PBX answers the call and dumps it straight to its own voicemail (you'll hear "Record your message and press pound, or press star to contact the operator", then "transfer failed" on star). Configure it as a <b>SIP TRUNK</b> instead:

<b>3CX example</b>
1. SIP Trunks → Add SIP Trunk → "Generic SIP Trunk"
2. Main Trunk No.: your ${(process.env.CHAT_BOT_BRAND || 'Nomadly')} number (e.g. <code>+18882437690</code>)
3. Registrar / Server / Outbound Proxy: <code>${domain}</code> · Port <code>5060</code>
4. Authentication: <b>Register/Account based</b>
   Username + Auth ID: your SIP username
   Password: your SIP password
5. Save → Inbound Rules → New Inbound Rule → <b>Route to your extension</b> (NOT voicemail)
6. Outbound Rules → match your extensions, route via this trunk
7. Apply &amp; reload — make a test call (your extension should ring, not voicemail)

🧪 <b>Free test calls:</b>
Send /testsip here to get your test code.

❓ Still stuck? Tap 💬 Support and we'll help.`,

  // Renew
  renewMenu: (number, plan, price, expiry, autoRenewOn) => `🔄 Plan for <b>${formatPhone(number)}</b>

Current Plan: ${plan} — $${price}/mo
Renewal Date: ${shortDate(expiry)}
Auto-Renew: ${autoRenewOn ? '✅ ON' : '❌ OFF'}`,

  // Delete
  releaseConfirm: (number) => `🗑️ <b>Delete ${formatPhone(number)}?</b>

⚠️ <b>This cannot be undone.</b>

• Number permanently deleted
• Monthly plan cancelled immediately
• All settings (forwarding, voicemail, SIP) removed
• No refund for remaining days

Are you sure?`,
  releaseConfirmDigits: (digits) => `⚠️ <b>Final confirmation</b>\n\nType the last 4 digits of the number to permanently delete it: <b>${digits}</b>`,
  released: (number) => `✅ ${formatPhone(number)} has been permanently deleted.\n\nPlan cancelled. All settings removed.`,

  // Real-time events
  inboundSms: (to, from, body, time) => `📩 <b>SMS Received</b>

📞 To: ${formatPhone(to)}
👤 From: ${formatPhone(from)}
🕐 ${time}

💬 "${body}"`,

  missedCall: (to, from, time) => `📞 <b>Missed Call</b>

📞 To: ${formatPhone(to)}
👤 From: ${formatPhone(from)}
🕐 ${time}`,

  callForwarded: (to, from, forwardedTo, duration, time) => `📞 <b>Call Forwarded</b>

📞 To: ${formatPhone(to)}
👤 From: ${formatPhone(from)}
📲 Forwarded: ${formatPhone(forwardedTo)}
⏱️ Duration: ${formatDuration(duration)}
🕐 ${time}`,

  newVoicemail: (to, from, duration, time) => `🎙️ <b>New Voicemail</b>

📞 To: ${formatPhone(to)}
👤 From: ${formatPhone(from)}
⏱️ Duration: ${formatDuration(duration)}
🕐 ${time}`,

  // Admin notifications
  adminPurchase: (user, number, plan, price, method) => `🎉 <b>New Cloud IVR Purchase!</b>\nUser ${user} bought a new number\nPlan: ${plan} ($${price}/mo)\nPayment: ${method}`,
  adminRelease: (user, number, plan) => `🗑️ <b>Number Released</b>\nUser ${user} released a number\nWas: ${plan} Plan`,
  adminPurchasePrivate: (user, number, plan, price, method) => `🎉 <b>New Cloud IVR Purchase!</b>\nUser ${user} bought ${formatPhone(number)}\nPlan: ${plan} ($${price}/mo)\nPayment: ${method}`,
  adminReleasePrivate: (user, number, plan) => `🗑️ <b>Number Released</b>\nUser ${user} released ${formatPhone(number)}\nWas: ${plan} Plan`,

  // Expiry reminders
  expiryReminder: (number, days, plan, price, balance) => `🔔 <b>Renewal Reminder</b>

Your Cloud IVR number ${formatPhone(number)} (${plan} Plan) expires in <b>${days} day${days !== 1 ? 's' : ''}</b>.

Wallet Balance: $${balance}
Plan Price: $${price}/mo${balance < price ? '\n\n⚠️ Insufficient balance. Please deposit funds.' : ''}`,

  autoRenewed: (number, plan, price, newExpiry, oldBal, newBal) => `✅ <b>Auto-Renewal Successful</b>

📞 ${formatPhone(number)}
📦 Plan: ${plan} ($${price}/mo)
📅 New expiry: ${shortDate(newExpiry)}
Wallet: $${oldBal} → $${newBal}`,

  autoRenewFailed: (number, plan, price, balance) => `❌ <b>Auto-Renewal Failed</b>

📞 ${formatPhone(number)}
📦 Plan: ${plan} ($${price}/mo)
💰 Wallet: $${balance} (need $${price})

⚠️ Your number is now SUSPENDED. Deposit funds and renew within 7 days.`,

  // IVR / Auto-attendant (Pro and Business)
  ivrMenu: (number, config) => {
    if (!config?.enabled) {
      return `🤖 <b>IVR / Auto-attendant</b> for <b>${formatPhone(number)}</b>\n\nStatus: ❌ Disabled\n\nWhen enabled, callers hear a greeting menu and can press keys to reach the right destination.`
    }
    const hasOptions = config.options && Object.keys(config.options).length > 0
    let text = `🤖 <b>IVR / Auto-attendant</b> for <b>${formatPhone(number)}</b>\n\nStatus: ${hasOptions ? '✅ Enabled' : '⚠️ Enabled (incomplete)'}\n\n🎤 Greeting: "${escapeHtml(config.greeting || 'Default')}"\n\n📋 <b>Menu Options:</b>\n`
    if (hasOptions) {
      Object.entries(config.options).forEach(([key, opt]) => {
        let desc
        if (opt.action === 'forward') desc = '📲 Forward to ' + formatPhone(opt.forwardTo)
        else if (opt.action === 'voicemail') desc = '🎙️ Voicemail'
        else if (opt.action === 'submenu') {
          const subCount = Object.keys(opt.subMenu?.options || {}).length
          const lbl = opt.label && opt.label.trim() ? opt.label.trim() : `Sub-Menu ${key}`
          desc = `📂 <b>${escapeHtml(lbl)}</b> — sub-menu (${subCount} option${subCount === 1 ? '' : 's'})`
        } else desc = '🔊 ' + escapeHtml(opt.message || 'Play message')
        text += `  Press <b>${escapeHtml(key)}</b> → ${desc}\n`
      })
    } else {
      text += '  ⚠️ <b>No options added yet — IVR will not run.</b>\n  Callers will skip the menu and go straight to voicemail (or hear "unavailable" if voicemail is off).\n  Tap <b>➕ Add Option</b> below to add at least one (e.g. <code>1 forward +14155551234</code>).\n'
    }
    return text
  },
  ivrEnabled: (number) => `✅ IVR / Auto-attendant enabled for ${formatPhone(number)}!\n\nCallers will hear your greeting and can press keys to navigate.`,
  ivrDisabled: (number) => `✅ IVR / Auto-attendant disabled for ${formatPhone(number)}.`,
  ivrSetGreeting: 'Enter the IVR greeting message (what callers will hear):\n\nExample: "Thank you for calling. Press 1 for support, press 2 for sales, or stay on the line."',
  ivrGreetingSet: (greeting) => `✅ IVR greeting updated!\n\n"${greeting}"`,
  ivrAddOption: 'Enter the key and action in this format:\n\n<code>KEY ACTION DESTINATION</code>\n\nExamples:\n• <code>1 forward +14155551234</code>\n• <code>2 voicemail</code>\n• <code>3 message We will call you back</code>\n• <code>0 forward +14155559999</code>',
  ivrOptionAdded: (key, action, destination) => `✅ IVR option added!\n\nPress <b>${key}</b> → ${action === 'forward' ? '📲 Forward to ' + formatPhone(destination) : action === 'voicemail' ? '🎙️ Voicemail' : '🔊 ' + destination}`,
  ivrOptionRemoved: (key) => `✅ IVR option for key <b>${key}</b> removed.`,
  ivrInvalidFormat: '❌ Invalid format. Please use:\n<code>KEY ACTION DESTINATION</code>\n\nExample: <code>1 forward +14155551234</code>',

  ivrAnalyticsReport: (number, data, labels) => {
    let text = `📊 <b>IVR Analytics</b> for <b>${formatPhone(number)}</b>\n(Last 30 days)\n\n`
    text += `📞 Total IVR calls: <b>${data.totalCalls}</b>\n`
    const _labelFor = (d) => (labels && labels[d]) ? ` <i>(${escapeHtml(labels[d])})</i>` : ''
    if (data.topOption) {
      text += `🏆 Most pressed: Key <b>${escapeHtml(data.topOption.digit)}</b>${_labelFor(data.topOption.digit)} (${data.topOption.count} times, ${data.topOption.percent}%)\n`
    }
    text += '\n'
    if (data.optionBreakdown.length > 0) {
      text += '📋 <b>Option Breakdown:</b>\n'
      data.optionBreakdown.forEach(o => {
        const bar = '█'.repeat(Math.max(1, Math.round(o.percent / 10))) + '░'.repeat(Math.max(0, 10 - Math.round(o.percent / 10)))
        text += `  Key <b>${escapeHtml(o.digit)}</b>${_labelFor(o.digit)}: ${bar} ${o.count} (${o.percent}%)\n`
      })
      text += '\n'
    }
    if (data.recentCalls.length > 0) {
      text += '📱 <b>Recent IVR Calls:</b>\n'
      data.recentCalls.forEach(c => {
        text += `  ${formatPhone(c.from)} → Key <b>${escapeHtml(c.digit)}</b>${_labelFor(c.digit)} (${escapeHtml(c.action)}) ${shortDate(c.time)}\n`
      })
    }
    if (data.totalCalls === 0) text += '\nNo IVR calls recorded yet.'
    return text
  },

  // Call Recording (Business Plan)
  recordingMenu: (number, config) => {
    const enabled = config?.recording === true
    return `🔴 <b>Call Recording</b> for <b>${formatPhone(number)}</b>\n\nStatus: ${enabled ? '✅ Enabled' : '❌ Disabled'}\n\nWhen enabled, all incoming and outgoing calls will be automatically recorded. Recordings are sent to your Telegram chat.`
  },
  recordingEnabled: (number) => `✅ Call recording enabled for ${formatPhone(number)}!\n\nAll calls will be recorded and sent to this chat.`,
  recordingDisabled: (number) => `✅ Call recording disabled for ${formatPhone(number)}.`,

  // SMS Inbox
  smsInboxHeader: (number, total) => `📨 <b>SMS Inbox</b> for <b>${formatPhone(number)}</b>\n\n${total === 0 ? 'No messages received yet.' : `${total} message${total > 1 ? 's' : ''} received:`}`,
  smsInboxEntry: (i, from, name, body, time) => {
    const nameDisplay = name && name !== 'None' ? ` (${name})` : ''
    const bodyPreview = body.length > 80 ? body.substring(0, 80) + '...' : body
    return `\n<b>${i}.</b> ${formatPhone(from)}${nameDisplay}\n   💬 "${bodyPreview}"\n   🕐 ${time}\n`
  },
  smsInboxEmpty: 'No inbound SMS received yet for this number.\n\n<i>When someone texts your number, messages will appear here.</i>',
  smsInboxFooter: (page, totalPages) => totalPages > 1 ? `\n📄 Page ${page}/${totalPages}` : '',
}

// ── Helpers ──
function formatPhone(num) {
  if (!num) return ''
  const clean = num.replace(/[^+\d]/g, '')
  if (clean.startsWith('+1') && clean.length === 12) {
    return `+1 (${clean.slice(2, 5)}) ${clean.slice(5, 8)}-${clean.slice(8)}`
  }
  return clean
}

/**
 * maskPhone — privacy-safe formatter for group / public broadcast messages.
 *
 * Keeps the country code + first 2 digits of the area/national code AND the
 * last 2 digits, masks the middle with •. Never returns enough to identify a
 * specific subscriber. Examples:
 *   +15105551234            → +1 51• •••• ••34
 *   +447911123456           → +4 47• •••• ••56
 *   12345                   → •••45            (short numbers — keep last 2)
 *   ''                      → ''               (empty stays empty)
 *
 * IMPORTANT: only safe for visible UI / group messages. Internal logs,
 * payment records, and admin-only DMs MUST still use formatPhone(num) (which
 * returns the full number) — there's a separate "private" arg on
 * notifyGroup() that delivers the full number to TELEGRAM_ADMIN_CHAT_ID only.
 *
 * Real bug this prevents (reported 2026-07-01): phone-scheduler.js was
 * passing formatPhone(num.phoneNumber) as the SOLE arg to _notifyGroup(...),
 * so every "Grace Period Started" / "Auto-Renewed" / "Expired + Released"
 * notification leaked the user's full phone number to the public notify
 * group AND every auto-registered group.
 */
function maskPhone(num) {
  if (!num) return ''
  const clean = String(num).replace(/[^+\d]/g, '')
  if (!clean) return ''
  // Short / weird numbers: keep last 2 only
  if (clean.length < 6) return '•••' + clean.slice(-2)
  const hasPlus = clean.startsWith('+')
  const digits = hasPlus ? clean.slice(1) : clean
  // Always reveal first 3 + last 2 of digit body; mask the middle with bullets.
  // For a typical US +1XXXXXXXXXX (11 digits incl. country code) → "1 51• •••• ••34"
  const head = digits.slice(0, 3)
  const tail = digits.slice(-2)
  // For US-style (+1NNNNNNNNNN), present in a familiar block layout
  if (hasPlus && digits.length === 11 && digits.startsWith('1')) {
    return `+1 (${head.slice(1)}•) •••-••${tail}`
  }
  // Default international-style layout
  const masked = digits.slice(3, -2).replace(/\d/g, '•')
  return (hasPlus ? '+' : '') + `${head} ${masked} ${tail}`.replace(/\s+/g, ' ')
}

// Last-line guard for group broadcasts: masks every phone number in free text
// ("+" followed by 7-15 digits, optionally spaced/bracketed, or a bare 11-digit +1 number).
function maskPhonesInText(text) {
  return String(text ?? '')
    .replace(/\+\d[\d ()\-]{5,20}\d/g, m => { const d = m.replace(/\D/g, '').length; return d >= 7 && d <= 15 ? maskPhone(m) : m })
    .replace(/(?<![\d/=.:-])1\d{10}(?![\d/])/g, m => maskPhone('+' + m))
}

function formatDuration(seconds) {
  if (!seconds || isNaN(seconds)) return '0:00'
  const m = Math.floor(seconds / 60)
  const s = seconds % 60
  return `${m}:${s.toString().padStart(2, '0')}`
}

// Relative-time formatter ("2 mins ago" / "il y a 2 min" / "2分钟前" / "2 मिनट पहले").
// Shown under each phone number on the Manage screen; sourced from `num.updatedAt`.
function formatRelativeTime(iso, lang) {
  if (!iso) return null
  const then = new Date(iso).getTime()
  if (!Number.isFinite(then)) return null
  const secs = Math.max(0, Math.floor((Date.now() - then) / 1000))
  const L = {
    en: { justNow: 'just now',            min: (n) => `${n} min${n === 1 ? '' : 's'} ago`,      hr: (n) => `${n} hr${n === 1 ? '' : 's'} ago`,  day: (n) => `${n} day${n === 1 ? '' : 's'} ago`,  wk: (n) => `${n} wk${n === 1 ? '' : 's'} ago` },
    fr: { justNow: 'à l’instant',         min: (n) => `il y a ${n} min`,                        hr: (n) => `il y a ${n} h`,                     day: (n) => `il y a ${n} j`,                      wk: (n) => `il y a ${n} sem` },
    zh: { justNow: '刚刚',                 min: (n) => `${n} 分钟前`,                            hr: (n) => `${n} 小时前`,                        day: (n) => `${n} 天前`,                           wk: (n) => `${n} 周前` },
    hi: { justNow: 'अभी अभी',              min: (n) => `${n} मिनट पहले`,                        hr: (n) => `${n} घंटे पहले`,                     day: (n) => `${n} दिन पहले`,                       wk: (n) => `${n} सप्ताह पहले` },
  }
  const l = L[lang] || L.en
  if (secs < 60) return l.justNow
  if (secs < 3600) return l.min(Math.floor(secs / 60))
  if (secs < 86400) return l.hr(Math.floor(secs / 3600))
  if (secs < 604800) return l.day(Math.floor(secs / 86400))
  return l.wk(Math.floor(secs / 604800))
}

function shortDate(dateStr) {
  if (!dateStr) return 'N/A'
  const d = new Date(dateStr)
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
}

// Short SIP login seed (10 chars, e.g. cvk3x9p2qa). With SIP_SHORT_LOGINS on it is replaced by the real short login;
// otherwise Telnyx answers with its own long gencred… username.
function generateSipUsername() {
  return require('./sip-logins.js').shortUser()
}

// 12 chars with upper, lower and digits (also meets Twilio's 12+ / mixed-case rule).
function generateSipPassword() {
  return require('./sip-logins.js').shortPass()
}

// ── Multilingual UI messages for Cloud IVR ──
const msg = {
  en: {
    selectOption: 'Please select an option.',
    selectValidCountry: 'Please select a valid country.',
    selectLocalOrTollFree: 'Please select Local or Toll-Free.',
    selectValidArea: 'Please select a valid area or use Search.',
    enterValidAreaCode: 'Enter a valid area code (e.g. 415).',
    tapNumberToSelect: 'Tap one of the numbers below to select it.',
    selectPlan: 'Please select a plan.',
    proceedOrBack: 'Please proceed to payment or go back.',
    selectByIndex: '💡 Tap one of the index numbers (1, 2, 3…) in the keyboard below — typed phone numbers won\'t work at this step.',
    selectForwardMode: 'Select a forwarding mode.',
    enterValidPhone: 'Enter a valid phone number with country code (e.g. +14155551234).',
    enterValidEmail: 'Enter a valid email address.',
    selectValidPlan: 'Select a valid plan.',
    noActiveNumbers: 'No active numbers. Buy one first!',
    purchasingNumber: '🔄 Purchasing your number...',
    purchaseFailed: '❌ Failed to purchase number. Your wallet has been refunded. Please try again or contact support.',
    bundleRequired: '📋 This country requires regulatory approval before activating a number. Approval typically takes 1-3 business days.',
    bundleSubmitted: '📋 Your regulatory bundle has been submitted for review. You will be notified when approved.',
    confirmOrCancel: 'Please confirm or cancel.',
    typeLast4: (digits) => `Type the last 4 digits: ${digits}`,
    noOptionForKey: (key) => `❌ No option found for key "${key}".`,
    enterValidForwardTo: 'Please provide a valid forward-to number. E.g: <code>1 forward +14155551234</code>',
    autoRenewToggled: (state) => `🔁 Auto-Renew is now ${state ? '✅ ON' : '❌ OFF'}`,
    vmTelegramToggled: (state) => `📲 Voicemail to Telegram is now ${state ? '✅ ON' : '❌ OFF'}`,
    ringTimeUpdated: (seconds) => `✅ Ring time updated to ${seconds} seconds.`,
    changePlanHeader: (number, plan, price) => `📦 Change plan for ${formatPhone(number)}\n\nCurrent: ${plan.charAt(0).toUpperCase() + plan.slice(1)} — $${price}/mo`,
    planChanged: (plan, price) => `✅ Plan changed to <b>${plan.charAt(0).toUpperCase() + plan.slice(1)}</b> — $${price}/mo`,
    featuresDisabled: 'Features disabled:',
    noIvrOptions: 'No IVR menu options configured yet.',
    whichKeyRemove: 'Which key do you want to remove?',
    sendVoiceOrText: 'Send a voice message, audio file, or type a custom greeting text.',
    noActivity: 'No activity yet.',
    insufficientBalUpgrade: (needed, bal) => `❌ Insufficient balance. You need $${needed.toFixed(2)} but have $${bal.toFixed(2)}.\n\nPlease top up your wallet first.`,
    sipTestCode: (otp, remaining) => `🔑 <b>Your SIP Test Code</b>\n\n<code>${otp}</code>\n\nEnter this code on the call page to get your free SIP credentials.\n⏱ Expires in 5 minutes.\n📞 ${remaining} test call${remaining !== 1 ? 's' : ''} remaining.\n\n🌐 <a href="${CALL_PAGE_URL}">Open Call Page</a>\n\n💡 <b>Like it?</b> Tap <b>📞 Cloud IVR + SIP</b> below to get your own number with unlimited calls.`,
    sipTestComplete: `📞 <b>SIP Test Complete</b>\n\nYou've used your free test calls. To make unlimited SIP calls, subscribe to a <b>Cloud IVR</b> plan with SIP support.\n\n👉 Tap <b>📞 Cloud IVR + SIP</b> below to browse plans and get your own number with full SIP credentials.\n\n🌐 You can also make & receive calls directly in your browser at <a href="${CALL_PAGE_URL}">${CALL_PAGE_URL.replace('https://', '')}</a>`,
    sipTestReferral: (link) => `\n\n🎁 <b>Want 1 more free test call?</b>\nShare this link with a friend. When they send /testsip, you'll get a bonus call:\n\n${link}`,
    sipTestError: '❌ Could not generate test code. Please try again later.',
    sipTestMenuHint: '🆓 <b>Try a free SIP call now!</b> Send /testsip',
    tryBeforeYouBuy: `💡 <b>Did you know?</b> You can try a <b>free SIP test call</b> and a <b>free IVR trial call</b> before choosing a plan!\n\n🆓 Tap <b>🆓 Try SIP Call Free</b> to test calling in your browser\n📢 Tap <b>📢 Quick IVR Call</b> for a free IVR demo\n\nOr continue below to pick a plan 👇`,
    buyPlansHeader: `📞 <b>Choose Your Plan</b>`,
  },
  fr: {
    selectOption: 'Veuillez sélectionner une option.',
    selectValidCountry: 'Veuillez sélectionner un pays valide.',
    selectLocalOrTollFree: 'Veuillez sélectionner Local ou Sans frais.',
    selectValidArea: 'Veuillez sélectionner une zone ou utiliser Recherche.',
    enterValidAreaCode: 'Entrez un indicatif régional valide (ex: 415).',
    tapNumberToSelect: 'Touchez un des numéros ci-dessous pour le choisir.',
    selectPlan: 'Veuillez sélectionner un forfait.',
    proceedOrBack: 'Procédez au paiement ou revenez en arrière.',
    selectByIndex: '💡 Touchez l\'un des indices (1, 2, 3…) dans le clavier ci-dessous — les numéros tapés ne fonctionnent pas à cette étape.',
    selectForwardMode: 'Sélectionnez un mode de transfert.',
    enterValidPhone: 'Entrez un numéro valide avec indicatif pays (ex: +14155551234).',
    enterValidEmail: 'Entrez une adresse email valide.',
    selectValidPlan: 'Sélectionnez un forfait valide.',
    noActiveNumbers: 'Aucun numéro actif. Achetez-en un d\'abord !',
    purchasingNumber: '🔄 Achat de votre numéro...',
    purchaseFailed: '❌ Échec de l\'achat. Votre portefeuille a été remboursé. Réessayez ou contactez le support.',
    bundleRequired: '📋 Ce pays nécessite une approbation réglementaire. L\'approbation prend généralement 1 à 3 jours ouvrables.',
    bundleSubmitted: '📋 Votre dossier réglementaire a été soumis. Vous serez notifié une fois approuvé.',
    confirmOrCancel: 'Veuillez confirmer ou annuler.',
    typeLast4: (digits) => `Tapez les 4 derniers chiffres : ${digits}`,
    noOptionForKey: (key) => `❌ Aucune option pour la touche "${key}".`,
    enterValidForwardTo: 'Fournissez un numéro valide. Ex: <code>1 forward +14155551234</code>',
    autoRenewToggled: (state) => `🔁 Renouvellement auto : ${state ? '✅ ACTIVÉ' : '❌ DÉSACTIVÉ'}`,
    vmTelegramToggled: (state) => `📲 Messagerie vocale Telegram : ${state ? '✅ ACTIVÉ' : '❌ DÉSACTIVÉ'}`,
    ringTimeUpdated: (seconds) => `✅ Durée de sonnerie : ${seconds} secondes.`,
    changePlanHeader: (number, plan, price) => `📦 Changer de forfait pour ${formatPhone(number)}\n\nActuel : ${plan.charAt(0).toUpperCase() + plan.slice(1)} — $${price}/mois`,
    planChanged: (plan, price) => `✅ Forfait changé : <b>${plan.charAt(0).toUpperCase() + plan.slice(1)}</b> — $${price}/mois`,
    featuresDisabled: 'Fonctionnalités désactivées :',
    noIvrOptions: 'Aucune option de menu IVR configurée.',
    whichKeyRemove: 'Quelle touche voulez-vous supprimer ?',
    sendVoiceOrText: 'Envoyez un message vocal, un fichier audio, ou tapez un texte personnalisé.',
    noActivity: 'Aucune activité pour le moment.',
    insufficientBalUpgrade: (needed, bal) => `❌ Solde insuffisant. Vous avez besoin de $${needed.toFixed(2)} mais n'avez que $${bal.toFixed(2)}.\n\nVeuillez recharger votre portefeuille.`,
    sipTestCode: (otp, remaining) => `🔑 <b>Votre code de test SIP</b>\n\n<code>${otp}</code>\n\nEntrez ce code sur la page d'appel pour obtenir vos identifiants SIP gratuits.\n⏱ Expire dans 5 minutes.\n📞 ${remaining} appel${remaining !== 1 ? 's' : ''} test restant${remaining !== 1 ? 's' : ''}.\n\n🌐 <a href="${CALL_PAGE_URL}">Ouvrir la page d'appel</a>\n\n💡 <b>Ça vous plaît ?</b> Appuyez sur <b>📞 Cloud IVR + SIP</b> pour obtenir votre propre numéro avec appels illimités.`,
    sipTestComplete: `📞 <b>Test SIP terminé</b>\n\nVous avez utilisé vos appels test gratuits. Pour des appels SIP illimités, souscrivez à un forfait <b>Cloud IVR</b> avec support SIP.\n\n👉 Appuyez sur <b>📞 Cloud IVR + SIP</b> pour parcourir les forfaits.\n\n🌐 Appelez depuis votre navigateur : <a href="${CALL_PAGE_URL}">${CALL_PAGE_URL.replace('https://', '')}</a>`,
    sipTestReferral: (link) => `\n\n🎁 <b>Voulez-vous 1 appel test gratuit de plus ?</b>\nPartagez ce lien avec un ami. Quand il enverra /testsip, vous obtiendrez un appel bonus :\n\n${link}`,
    sipTestError: '❌ Impossible de générer le code test. Veuillez réessayer.',
    sipTestMenuHint: '🆓 <b>Essayez un appel SIP gratuit !</b> Envoyez /testsip',
    tryBeforeYouBuy: `💡 <b>Le saviez-vous ?</b> Vous pouvez essayer un <b>appel SIP gratuit</b> et un <b>appel IVR d'essai</b> avant de choisir un forfait !\n\n🆓 Tapez <b>🆓 Essayer SIP Gratuit</b> pour tester\n📢 Tapez <b>📢 Appel IVR Rapide</b> pour une démo\n\nOu continuez ci-dessous 👇`,
    buyPlansHeader: `🛒 <b>Choisir un Forfait Cloud IVR</b>\n\nChoisissez d'abord votre forfait :`,
  },
  zh: {
    selectOption: '请选择一个选项。',
    selectValidCountry: '请选择一个有效的国家。',
    selectLocalOrTollFree: '请选择本地号码或免费号码。',
    selectValidArea: '请选择有效区域或使用搜索。',
    enterValidAreaCode: '输入有效的区号（如 415）。',
    tapNumberToSelect: '点击下方的号码进行选择。',
    selectPlan: '请选择一个套餐。',
    proceedOrBack: '请继续付款或返回。',
    selectByIndex: '💡 请点击下方键盘中的序号（1、2、3…）— 此步骤无法直接输入号码。',
    selectForwardMode: '选择转发模式。',
    enterValidPhone: '输入带国家代码的有效号码（如 +14155551234）。',
    enterValidEmail: '输入有效的电子邮件地址。',
    selectValidPlan: '选择有效的套餐。',
    noActiveNumbers: '没有活跃号码。请先购买一个！',
    purchasingNumber: '🔄 正在购买号码...',
    purchaseFailed: '❌ 购买失败。钱包已退款。请重试或联系客服。',
    bundleRequired: '📋 此国家需要监管审批。审批通常需要1-3个工作日。',
    bundleSubmitted: '📋 您的监管文件已提交审核。审批通过后将通知您。',
    confirmOrCancel: '请确认或取消。',
    typeLast4: (digits) => `输入最后4位数字：${digits}`,
    noOptionForKey: (key) => `❌ 未找到按键 "${key}" 的选项。`,
    enterValidForwardTo: '请提供有效的转发号码。例如：<code>1 forward +14155551234</code>',
    autoRenewToggled: (state) => `🔁 自动续费：${state ? '✅ 已开启' : '❌ 已关闭'}`,
    vmTelegramToggled: (state) => `📲 语音邮件转 Telegram：${state ? '✅ 已开启' : '❌ 已关闭'}`,
    ringTimeUpdated: (seconds) => `✅ 响铃时间已更新为 ${seconds} 秒。`,
    changePlanHeader: (number, plan, price) => `📦 更改 ${formatPhone(number)} 的套餐\n\n当前：${plan.charAt(0).toUpperCase() + plan.slice(1)} — $${price}/月`,
    planChanged: (plan, price) => `✅ 套餐已更改为 <b>${plan.charAt(0).toUpperCase() + plan.slice(1)}</b> — $${price}/月`,
    featuresDisabled: '已禁用的功能：',
    noIvrOptions: '尚未配置 IVR 菜单选项。',
    whichKeyRemove: '要删除哪个按键？',
    sendVoiceOrText: '发送语音消息、音频文件，或输入自定义问候语文本。',
    noActivity: '暂无活动记录。',
    insufficientBalUpgrade: (needed, bal) => `❌ 余额不足。需要 $${needed.toFixed(2)}，但仅有 $${bal.toFixed(2)}。\n\n请先充值。`,
    sipTestCode: (otp, remaining) => `🔑 <b>您的SIP测试码</b>\n\n<code>${otp}</code>\n\n在通话页面输入此代码以获取免费SIP凭据。\n⏱ 5分钟后过期。\n📞 剩余 ${remaining} 次测试通话。\n\n🌐 <a href="${CALL_PAGE_URL}">打开通话页面</a>\n\n💡 <b>喜欢吗？</b>点击 <b>📞 Cloud IVR + SIP</b> 获取您自己的号码和无限通话。`,
    sipTestComplete: `📞 <b>SIP测试完成</b>\n\n您已使用完免费测试通话。如需无限SIP通话，请订阅支持SIP的 <b>Cloud IVR</b> 套餐。\n\n👉 点击 <b>📞 Cloud IVR + SIP</b> 浏览套餐。\n\n🌐 在浏览器中拨打电话：<a href="${CALL_PAGE_URL}">${CALL_PAGE_URL.replace('https://', '')}</a>`,
    sipTestReferral: (link) => `\n\n🎁 <b>想要再获得1次免费测试通话？</b>\n将此链接分享给朋友。当他们发送 /testsip 时，您将获得一次额外通话：\n\n${link}`,
    sipTestError: '❌ 无法生成测试码。请稍后重试。',
    sipTestMenuHint: '🆓 <b>免费试用SIP通话！</b> 发送 /testsip',
    tryBeforeYouBuy: `💡 <b>您知道吗？</b>您可以在选择套餐之前试用<b>免费SIP测试通话</b>和<b>免费IVR试用通话</b>！\n\n🆓 点击 <b>🆓 免费试用SIP通话</b> 在浏览器中测试\n📢 点击 <b>📢 快速IVR呼叫</b> 免费体验\n\n或继续选择套餐 👇`,
    buyPlansHeader: `🛒 <b>选择云IVR套餐</b>\n\n请先选择您的套餐：`,
  },
  hi: {
    selectOption: 'कृपया एक विकल्प चुनें।',
    selectValidCountry: 'कृपया एक मान्य देश चुनें।',
    selectLocalOrTollFree: 'कृपया लोकल या टोल-फ्री चुनें।',
    selectValidArea: 'कृपया एक मान्य क्षेत्र चुनें या खोज का उपयोग करें।',
    enterValidAreaCode: 'एक मान्य एरिया कोड दर्ज करें (जैसे 415)।',
    tapNumberToSelect: 'चुनने के लिए नीचे दिए गए किसी नंबर पर टैप करें।',
    selectPlan: 'कृपया एक प्लान चुनें।',
    proceedOrBack: 'भुगतान जारी रखें या वापस जाएं।',
    selectByIndex: '💡 नीचे कीबोर्ड में किसी एक इंडेक्स (1, 2, 3…) को टैप करें — इस चरण में टाइप किए गए नंबर काम नहीं करेंगे।',
    selectForwardMode: 'फॉरवर्डिंग मोड चुनें।',
    enterValidPhone: 'देश कोड के साथ मान्य नंबर दर्ज करें (जैसे +14155551234)।',
    enterValidEmail: 'एक मान्य ईमेल पता दर्ज करें।',
    selectValidPlan: 'एक मान्य प्लान चुनें।',
    noActiveNumbers: 'कोई सक्रिय नंबर नहीं। पहले एक खरीदें!',
    purchasingNumber: '🔄 आपका नंबर खरीदा जा रहा है...',
    purchaseFailed: '❌ खरीदारी विफल। वॉलेट में रिफंड हो गया। कृपया पुनः प्रयास करें या सपोर्ट से संपर्क करें।',
    bundleRequired: '📋 इस देश में नियामक अनुमोदन आवश्यक है। अनुमोदन में आमतौर पर 1-3 कार्य दिवस लगते हैं।',
    bundleSubmitted: '📋 आपका नियामक बंडल समीक्षा के लिए जमा किया गया है। अनुमोदन पर आपको सूचित किया जाएगा।',
    confirmOrCancel: 'कृपया पुष्टि करें या रद्द करें।',
    typeLast4: (digits) => `अंतिम 4 अंक टाइप करें: ${digits}`,
    noOptionForKey: (key) => `❌ कुंजी "${key}" के लिए कोई विकल्प नहीं मिला।`,
    enterValidForwardTo: 'एक मान्य फॉरवर्ड नंबर दें। उदा: <code>1 forward +14155551234</code>',
    autoRenewToggled: (state) => `🔁 ऑटो-रिन्यू: ${state ? '✅ चालू' : '❌ बंद'}`,
    vmTelegramToggled: (state) => `📲 वॉइसमेल टेलीग्राम: ${state ? '✅ चालू' : '❌ बंद'}`,
    ringTimeUpdated: (seconds) => `✅ रिंग टाइम ${seconds} सेकंड अपडेट।`,
    changePlanHeader: (number, plan, price) => `📦 ${formatPhone(number)} का प्लान बदलें\n\nवर्तमान: ${plan.charAt(0).toUpperCase() + plan.slice(1)} — $${price}/माह`,
    planChanged: (plan, price) => `✅ प्लान <b>${plan.charAt(0).toUpperCase() + plan.slice(1)}</b> — $${price}/माह में बदला`,
    featuresDisabled: 'अक्षम सुविधाएँ:',
    noIvrOptions: 'कोई IVR मेनू विकल्प कॉन्फ़िगर नहीं किया गया।',
    whichKeyRemove: 'कौन सी कुंजी हटानी है?',
    sendVoiceOrText: 'वॉइस मैसेज, ऑडियो फ़ाइल भेजें, या कस्टम ग्रीटिंग टेक्स्ट टाइप करें।',
    noActivity: 'अभी तक कोई गतिविधि नहीं।',
    insufficientBalUpgrade: (needed, bal) => `❌ अपर्याप्त बैलेंस। आपको $${needed.toFixed(2)} चाहिए लेकिन $${bal.toFixed(2)} है।\n\nकृपया पहले वॉलेट में रिचार्ज करें।`,
    sipTestCode: (otp, remaining) => `🔑 <b>आपका SIP टेस्ट कोड</b>\n\n<code>${otp}</code>\n\nमुफ्त SIP क्रेडेंशियल्स पाने के लिए कॉल पेज पर यह कोड दर्ज करें।\n⏱ 5 मिनट में समाप्त।\n📞 ${remaining} टेस्ट कॉल शेष।\n\n🌐 <a href="${CALL_PAGE_URL}">कॉल पेज खोलें</a>\n\n💡 <b>पसंद आया?</b> अपना खुद का नंबर और असीमित कॉल पाने के लिए <b>📞 Cloud IVR + SIP</b> दबाएं।`,
    sipTestComplete: `📞 <b>SIP टेस्ट पूरा</b>\n\nआपके मुफ्त टेस्ट कॉल समाप्त हो गए। असीमित SIP कॉल के लिए, SIP सपोर्ट वाला <b>Cloud IVR</b> प्लान लें।\n\n👉 प्लान देखने के लिए <b>📞 Cloud IVR + SIP</b> दबाएं।\n\n🌐 ब्राउज़र में कॉल करें: <a href="${CALL_PAGE_URL}">${CALL_PAGE_URL.replace('https://', '')}</a>`,
    sipTestReferral: (link) => `\n\n🎁 <b>1 और मुफ्त टेस्ट कॉल चाहिए?</b>\nयह लिंक किसी दोस्त को भेजें। जब वे /testsip भेजेंगे, आपको बोनस कॉल मिलेगा:\n\n${link}`,
    sipTestError: '❌ टेस्ट कोड जनरेट नहीं हो सका। कृपया बाद में पुनः प्रयास करें।',
    sipTestMenuHint: '🆓 <b>मुफ्त SIP कॉल आज़माएं!</b> /testsip भेजें',
    tryBeforeYouBuy: `💡 <b>क्या आप जानते हैं?</b> प्लान चुनने से पहले आप <b>मुफ्त SIP टेस्ट कॉल</b> और <b>मुफ्त IVR ट्रायल कॉल</b> आज़मा सकते हैं!\n\n🆓 <b>🆓 SIP कॉल मुफ्त आज़माएं</b> पर टैप करें\n📢 <b>📢 त्वरित IVR कॉल</b> पर टैप करें\n\nया प्लान चुनने के लिए आगे बढ़ें 👇`,
    buyPlansHeader: `🛒 <b>क्लाउड IVR प्लान चुनें</b>\n\nपहले अपना प्लान चुनें:`,
  },
  fa: {
    selectOption: 'لطفاً یک گزینه انتخاب کنید.',
    selectValidCountry: 'لطفاً یک کشور معتبر انتخاب کنید.',
    selectLocalOrTollFree: 'لطفاً محلی یا رایگان را انتخاب کنید.',
    selectValidArea: 'لطفاً یک منطقه انتخاب کنید یا از جستجو استفاده کنید.',
    enterValidAreaCode: 'یک کد منطقه معتبر وارد کنید (مثال: 415).',
    tapNumberToSelect: 'برای انتخاب، یکی از شماره‌های زیر را لمس کنید.',
    selectPlan: 'لطفاً یک طرح انتخاب کنید.',
    proceedOrBack: 'به پرداخت ادامه دهید یا بازگردید.',
    selectByIndex: '💡 یکی از اندیس‌ها (1، 2، 3…) را در صفحه‌کلید زیر لمس کنید — اعداد تایپ‌شده در این مرحله کار نمی‌کنند.',
    selectForwardMode: 'یک حالت انتقال انتخاب کنید.',
    enterValidPhone: 'یک شماره معتبر با کد کشور وارد کنید (مثال: +14155551234).',
    enterValidEmail: 'یک آدرس ایمیل معتبر وارد کنید.',
    selectValidPlan: 'یک طرح معتبر انتخاب کنید.',
    noActiveNumbers: 'هیچ شماره فعالی وجود ندارد. ابتدا یکی بخرید!',
    purchasingNumber: '🔄 در حال خرید شماره شما...',
    purchaseFailed: '❌ خرید ناموفق بود. کیف پول شما بازپرداخت شد. دوباره امتحان کنید یا با پشتیبانی تماس بگیرید.',
    bundleRequired: '📋 این کشور نیاز به تأیید نظارتی دارد. تأیید معمولاً ۱ تا ۳ روز کاری طول می‌کشد.',
    bundleSubmitted: '📋 پرونده نظارتی شما ارسال شد. پس از تأیید به شما اطلاع داده می‌شود.',
    confirmOrCancel: 'لطفاً تأیید یا لغو کنید.',
    typeLast4: (digits) => `۴ رقم آخر را تایپ کنید: ${digits}`,
    noOptionForKey: (key) => `❌ هیچ گزینه‌ای برای کلید "${key}" وجود ندارد.`,
    enterValidForwardTo: 'یک شماره معتبر وارد کنید. مثال: <code>1 forward +14155551234</code>',
    autoRenewToggled: (state) => `🔁 تمدید خودکار: ${state ? '✅ فعال' : '❌ غیرفعال'}`,
    vmTelegramToggled: (state) => `📲 پیام صوتی Telegram: ${state ? '✅ فعال' : '❌ غیرفعال'}`,
    ringTimeUpdated: (seconds) => `✅ مدت زنگ: ${seconds} ثانیه.`,
    changePlanHeader: (number, plan, price) => `📦 تغییر طرح برای ${formatPhone(number)}\n\nفعلی: ${plan.charAt(0).toUpperCase() + plan.slice(1)} — $${price}/ماه`,
    planChanged: (plan, price) => `✅ طرح تغییر کرد: <b>${plan.charAt(0).toUpperCase() + plan.slice(1)}</b> — $${price}/ماه`,
    featuresDisabled: 'ویژگی‌های غیرفعال‌شده:',
    noIvrOptions: 'هیچ گزینه منوی IVR پیکربندی نشده است.',
whichKeyRemove: 'کدام کلید را می‌خواهید حذف کنید؟',
    sendVoiceOrText: 'یک پیام صوتی، فایل صوتی ارسال کنید، یا یک متن سفارشی تایپ کنید.',
    noActivity: 'در حال حاضر هیچ فعالیتی وجود ندارد.',
    insufficientBalUpgrade: (needed, bal) => `❌ موجودی ناکافی. شما به $${needed.toFixed(2)} نیاز دارید اما فقط $${bal.toFixed(2)} دارید.\n\nلطفاً کیف پول خود را شارژ کنید.`,
    sipTestCode: (otp, remaining) => `🔑 <b>کد تست SIP شما</b>\n\n<code>${otp}</code>\n\nاین کد را در صفحه تماس وارد کنید تا اطلاعات ورود SIP رایگان خود را دریافت کنید.\n⏱ در ۵ دقیقه منقضی می‌شود.\n📞 ${remaining} تماس${remaining !== 1 ? '' : ''} تست باقی‌مانده.\n\n🌐 <a href="${CALL_PAGE_URL}">باز کردن صفحه تماس</a>\n\n💡 <b>آیا دوست داشتید؟</b> روی <b>📞 Cloud IVR + SIP</b> بزنید تا شماره اختصاصی خود را با تماس‌های نامحدود دریافت کنید.`,
    sipTestComplete: `📞 <b>تست SIP تمام شد</b>\n\nشما تمام تماس‌های تست رایگان خود را استفاده کرده‌اید. برای تماس‌های SIP نامحدود، یک پلن <b>Cloud IVR</b> با پشتیبانی SIP تهیه کنید.\n\n👉 روی <b>📞 Cloud IVR + SIP</b> بزنید تا پلن‌ها را مشاهده کنید.\n\n🌐 از مرورگر خود تماس بگیرید: <a href="${CALL_PAGE_URL}">${CALL_PAGE_URL.replace('https://', '')}</a>`,
    sipTestReferral: (link) => `\n\n🎁 <b>می‌خواهید ۱ تماس تست رایگان بیشتر داشته باشید؟</b>\nاین لینک را با یک دوست به اشتراک بگذارید. وقتی او /testsip ارسال کند، شما یک تماس اضافه دریافت می‌کنید:\n\n${link}`,
    sipTestError: '❌ تولید کد تست امکان‌پذیر نیست. لطفاً دوباره امتحان کنید.',
    sipTestMenuHint: '🆓 <b>یک تماس SIP رایگان امتحان کنید!</b> ارسال /testsip',
    tryBeforeYouBuy: `💡 <b>آیا می‌دانستید؟</b> می‌توانید قبل از انتخاب پلن، یک <b>تماس SIP رایگان</b> و یک <b>تماس آزمایشی IVR</b> امتحان کنید!\n\n🆓 <b>🆓 امتحان SIP رایگان</b> را تایپ کنید تا تست کنید\n📢 <b>📢 تماس سریع IVR</b> را تایپ کنید برای دمو\n\nیا در زیر ادامه دهید 👇`,
    buyPlansHeader: `🛒 <b>انتخاب پلن Cloud IVR</b>\n\nابتدا پلن خود را انتخاب کنید:`,
  },
}

// ── Translated button labels (for multilingual keyboards) ──
const btnI18n = {
  fr: {
    buyPhoneNumber: '🛒 Choisir un forfait',
    myNumbers: '📋 Mes Forfaits',
    sipSettings: '📖 Guide SIP',
    usageBilling: '📊 Utilisation & Facturation',
    localNumber: '📍 Numéro Local',
    tollFreeNumber: '📞 Numéro Gratuit',
    mobileNumber: '📱 Numéro Mobile',
    nationalNumber: '🌐 Numéro National',
    starterPlan: PHONE_STARTER_ON ? `💡 Basic — $${PHONE_STARTER_PRICE}/mois` : '💡 Basic — Bientôt 🔜',
    standardPlan: PHONE_STANDARD_ON ? `🧩 Plus — $${PHONE_STANDARD_PRICE}/mois` : '🧩 Plus — Bientôt 🔜',
    proPlan: PHONE_PRO_ON ? `⭐ Pro — $${PHONE_PRO_PRICE}/mois` : '⭐ Pro — Bientôt 🔜',
    businessPlan: PHONE_BUSINESS_ON ? `👑 Business — $${PHONE_BUSINESS_PRICE}/mois` : '👑 Business — Bientôt 🔜',
    callForwarding: '📞 Transfert d\'Appels',
    smsSettings: '📩 Paramètres SMS',
    smsInbox: '📨 Boîte SMS',
    voicemail: '🎙️ Messagerie Vocale',
    sipCredentials: '🔑 Identifiants SIP',
    callRecording: '🔴 Enregistrement d\'Appels',
    ivrAutoAttendant: '🤖 SVI / Standard Auto',
    callSmsLogs: '📊 Journaux Appels & SMS',
    testMyNumber: '📞 Tester mon numéro',
    testOutboundSip: '📤 Tester SIP sortant',
    renewChangePlan: '🔄 Renouveler / Changer',
    releaseNumber: '🗑️ Supprimer le Numéro',
    alwaysForward: '📞 Toujours Transférer',
    forwardBusy: '📵 Transférer si Occupé',
    forwardNoAnswer: '⏰ Transférer sans Réponse',
    disableForwarding: '🚫 Désactiver le Transfert',
    holdMusicOn: '🎵 Musique d\'Attente: OUI',
    holdMusicOff: '🎵 Musique d\'Attente: NON',
    smsToTelegram: '📲 SMS vers Telegram',
    smsToEmail: '📧 SMS par Email',
    smsWebhook: '🔗 URL Webhook',
    enableVoicemail: '✅ Activer Messagerie',
    disableVoicemail: '🚫 Désactiver Messagerie',
    vmGreeting: '🔊 Message d\'Accueil',
    vmCustomGreeting: '🎤 Accueil Personnalisé',
    vmDefaultGreeting: '🔄 Accueil Par Défaut',
    vmToTelegram: '📲 Envoyer sur Telegram',
    vmToEmail: '📧 Envoyer par Email',
    vmRingTime: '⏰ Temps de Sonnerie',
    revealPassword: '👁️ Révéler le Mot de Passe',
    sipQr: '📲 Config. par QR',
    resetPassword: '🔄 Réinitialiser le Mot de Passe',
    softphoneGuide: '📖 Guide SIP',
    sipTest: '🧪 Tester l’enregistrement SIP',
    renewNow: '🔄 Renouveler Maintenant',
    changePlan: '📦 Changer de Forfait',
    upgradeToPro: '⬆️ Passer à Pro',
    upgradeToBusiness: '⬆️ Passer à Business',
    autoRenew: '🔁 Renouvellement Auto',
    showMore: '🔄 Plus de Numéros',
    searchByArea: '🔍 Chercher par Zone',
    moreCountries: '🌍 Plus de Pays',
    applyCoupon: '🎟️ Appliquer un Coupon',
    proceedPayment: '✅ Procéder au Paiement',
    buyAnother: '🛒 Acheter un Autre Numéro',
    confirm: '✅ Confirmer',
    yesRelease: '⚠️ Oui, Supprimer Définitivement',
    noKeep: '↩️ Non, Garder',
    yesReset: 'Oui, Réinitialiser',
    enableIvr: '✅ Activer le SVI',
    disableIvr: '🚫 Désactiver le SVI',
    ivrGreeting: '🎤 Message d\'Accueil',
    ivrAddOption: '➕ Ajouter une Option',
    ivrRemoveOption: '➖ Supprimer une Option',
    ivrViewOptions: '📋 Voir les Options',
    ivrAnalytics: '📊 Analytiques SVI',
    ivrEditSubMenu: '🔧 Modifier Sous-Menu',
    ivrUseTemplate: '📋 Partir d\'un Modèle',
    ivrSaveTemplate: '💾 Enregistrer comme Modèle',
    enableRecording: '✅ Activer l\'Enregistrement',
    disableRecording: '🚫 Désactiver l\'Enregistrement',
    inboxNewerPage: '◀️ Plus Récent',
    inboxOlderPage: '▶️ Plus Ancien',
    inboxRefresh: '🔄 Actualiser',
    ivrOutboundCall: '📢 Appel IVR Rapide',
    ivrOutboundCallTrial: '📢 Appel IVR Rapide — 1 Gratuit',
    ivrOutboundBack: '↩️ Retour',
    bulkCallCampaign: '📞 Campagne IVR en Masse',
    myCampaigns: '📋 Mes Campagnes',
    audioLibrary: '🎵 Bibliothèque Audio',
    testSipFree: '🆓 Essayer SIP Gratuit',
    howItWorks: '❓ Comment ça marche',
    addNumber: '➕ Ajouter un Numéro au Forfait',
    back: 'Retour',
    cancel: 'Annuler',
  },
  zh: {
    buyPhoneNumber: '🛒 选择套餐',
    myNumbers: '📋 我的套餐',
    sipSettings: '📖 SIP 设置指南',
    usageBilling: '📊 使用量与账单',
    localNumber: '📍 本地号码',
    tollFreeNumber: '📞 免费号码',
    mobileNumber: '📱 手机号码',
    nationalNumber: '🌐 全国号码',
    starterPlan: PHONE_STARTER_ON ? `💡 基础版 — $${PHONE_STARTER_PRICE}/月` : '💡 基础版 — 即将推出 🔜',
    standardPlan: PHONE_STANDARD_ON ? `🧩 Plus版 — $${PHONE_STANDARD_PRICE}/月` : '🧩 Plus版 — 即将推出 🔜',
    proPlan: PHONE_PRO_ON ? `⭐ 专业版 — $${PHONE_PRO_PRICE}/月` : '⭐ 专业版 — 即将推出 🔜',
    businessPlan: PHONE_BUSINESS_ON ? `👑 商务版 — $${PHONE_BUSINESS_PRICE}/月` : '👑 商务版 — 即将推出 🔜',
    callForwarding: '📞 呼叫转移',
    smsSettings: '📩 短信设置',
    smsInbox: '📨 短信收件箱',
    voicemail: '🎙️ 语音信箱',
    sipCredentials: '🔑 SIP 凭据',
    callRecording: '🔴 通话录音',
    ivrAutoAttendant: '🤖 IVR / 自动应答',
    callSmsLogs: '📊 通话和短信记录',
    testMyNumber: '📞 测试我的号码',
    testOutboundSip: '📤 测试 SIP 外呼',
    renewChangePlan: '🔄 续费 / 更换套餐',
    releaseNumber: '🗑️ 删除号码',
    alwaysForward: '📞 始终转发',
    forwardBusy: '📵 忙时转发',
    forwardNoAnswer: '⏰ 无人接听时转发',
    disableForwarding: '🚫 关闭转发',
    holdMusicOn: '🎵 等待音乐: 开',
    holdMusicOff: '🎵 等待音乐: 关',
    smsToTelegram: '📲 短信转发到 Telegram',
    smsToEmail: '📧 短信转发到邮箱',
    smsWebhook: '🔗 Webhook URL',
    enableVoicemail: '✅ 启用语音信箱',
    disableVoicemail: '🚫 关闭语音信箱',
    vmGreeting: '🔊 问候语',
    vmCustomGreeting: '🎤 自定义语音问候',
    vmDefaultGreeting: '🔄 默认问候语',
    vmToTelegram: '📲 发送到 Telegram',
    vmToEmail: '📧 发送到邮箱',
    vmRingTime: '⏰ 响铃时间',
    revealPassword: '👁️ 显示密码',
    sipQr: '📲 扫码设置',
    resetPassword: '🔄 重置密码',
    softphoneGuide: '📖 SIP 设置指南',
    sipTest: '🧪 测试 SIP 注册',
    renewNow: '🔄 立即续费',
    changePlan: '📦 更换套餐',
    upgradeToPro: '⬆️ 升级到专业版',
    upgradeToBusiness: '⬆️ 升级到商务版',
    autoRenew: '🔁 自动续费',
    showMore: '🔄 显示更多号码',
    searchByArea: '🔍 按区号搜索',
    moreCountries: '🌍 更多国家',
    applyCoupon: '🎟️ 使用优惠券',
    proceedPayment: '✅ 继续支付',
    buyAnother: '🛒 购买另一个号码',
    confirm: '✅ 确认',
    yesRelease: '⚠️ 是的，永久删除',
    noKeep: '↩️ 不，保留',
    yesReset: '是的，重置',
    enableIvr: '✅ 启用 IVR',
    disableIvr: '🚫 关闭 IVR',
    ivrGreeting: '🎤 设置问候语',
    ivrAddOption: '➕ 添加菜单选项',
    ivrRemoveOption: '➖ 删除选项',
    ivrViewOptions: '📋 查看菜单选项',
    ivrAnalytics: '📊 IVR 分析',
    ivrEditSubMenu: '🔧 编辑子菜单',
    ivrUseTemplate: '📋 从模板开始',
    ivrSaveTemplate: '💾 保存为模板',
    enableRecording: '✅ 启用录音',
    disableRecording: '🚫 关闭录音',
    inboxNewerPage: '◀️ 较新',
    inboxOlderPage: '▶️ 较旧',
    inboxRefresh: '🔄 刷新',
    ivrOutboundCall: '📢 快速IVR呼叫',
    ivrOutboundCallTrial: '📢 快速IVR呼叫 — 1次免费',
    ivrOutboundBack: '↩️ 返回',
    bulkCallCampaign: '📞 批量IVR活动',
    myCampaigns: '📋 我的活动',
    audioLibrary: '🎵 音频库',
    testSipFree: '🆓 免费试用SIP通话',
    howItWorks: '❓ 使用说明',
    addNumber: '➕ 添加号码到套餐',
    back: '返回',
    cancel: '取消',
  },
  hi: {
    buyPhoneNumber: '🛒 प्लान लें',
    myNumbers: '📋 मेरे प्लान',
    sipSettings: '📖 SIP सेटअप गाइड',
    usageBilling: '📊 उपयोग और बिलिंग',
    localNumber: '📍 लोकल नंबर',
    tollFreeNumber: '📞 टोल-फ्री नंबर',
    mobileNumber: '📱 मोबाइल नंबर',
    nationalNumber: '🌐 नेशनल नंबर',
    starterPlan: PHONE_STARTER_ON ? `💡 बेसिक — $${PHONE_STARTER_PRICE}/माह` : '💡 बेसिक — जल्द आ रहा है 🔜',
    standardPlan: PHONE_STANDARD_ON ? `🧩 Plus — $${PHONE_STANDARD_PRICE}/माह` : '🧩 Plus — जल्द आ रहा है 🔜',
    proPlan: PHONE_PRO_ON ? `⭐ प्रो — $${PHONE_PRO_PRICE}/माह` : '⭐ प्रो — जल्द आ रहा है 🔜',
    businessPlan: PHONE_BUSINESS_ON ? `👑 बिज़नेस — $${PHONE_BUSINESS_PRICE}/माह` : '👑 बिज़नेस — जल्द आ रहा है 🔜',
    callForwarding: '📞 कॉल फ़ॉरवर्डिंग',
    smsSettings: '📩 SMS सेटिंग्स',
    smsInbox: '📨 SMS इनबॉक्स',
    voicemail: '🎙️ वॉइसमेल',
    sipCredentials: '🔑 SIP क्रेडेंशियल्स',
    callRecording: '🔴 कॉल रिकॉर्डिंग',
    ivrAutoAttendant: '🤖 IVR / ऑटो-अटेंडेंट',
    callSmsLogs: '📊 कॉल और SMS लॉग',
    testMyNumber: '📞 मेरा नंबर परखें',
    testOutboundSip: '📤 आउटबाउंड SIP परखें',
    renewChangePlan: '🔄 नवीनीकरण / प्लान बदलें',
    releaseNumber: '🗑️ नंबर हटाएं',
    alwaysForward: '📞 हमेशा फ़ॉरवर्ड',
    forwardBusy: '📵 व्यस्त होने पर फ़ॉरवर्ड',
    forwardNoAnswer: '⏰ जवाब न होने पर फ़ॉरवर्ड',
    disableForwarding: '🚫 फ़ॉरवर्डिंग बंद करें',
    holdMusicOn: '🎵 होल्ड म्यूज़िक: चालू',
    holdMusicOff: '🎵 होल्ड म्यूज़िक: बंद',
    smsToTelegram: '📲 SMS टेलीग्राम पर',
    smsToEmail: '📧 SMS ईमेल पर',
    smsWebhook: '🔗 Webhook URL',
    enableVoicemail: '✅ वॉइसमेल चालू करें',
    disableVoicemail: '🚫 वॉइसमेल बंद करें',
    vmGreeting: '🔊 ग्रीटिंग',
    vmCustomGreeting: '🎤 कस्टम ग्रीटिंग (ऑडियो)',
    vmDefaultGreeting: '🔄 डिफ़ॉल्ट ग्रीटिंग',
    vmToTelegram: '📲 टेलीग्राम पर भेजें',
    vmToEmail: '📧 ईमेल पर भेजें',
    vmRingTime: '⏰ रिंग टाइम',
    revealPassword: '👁️ पासवर्ड दिखाएं',
    sipQr: '📲 QR सेटअप',
    resetPassword: '🔄 पासवर्ड रीसेट करें',
    softphoneGuide: '📖 SIP सेटअप गाइड',
    sipTest: '🧪 SIP रजिस्ट्रेशन टेस्ट',
    renewNow: '🔄 अभी नवीनीकरण करें',
    changePlan: '📦 प्लान बदलें',
    upgradeToPro: '⬆️ प्रो में अपग्रेड करें',
    upgradeToBusiness: '⬆️ बिज़नेस में अपग्रेड करें',
    autoRenew: '🔁 ऑटो-रिन्यू',
    showMore: '🔄 और नंबर दिखाएं',
    searchByArea: '🔍 एरिया कोड से खोजें',
    moreCountries: '🌍 और देश',
    applyCoupon: '🎟️ कूपन लगाएं',
    proceedPayment: '✅ भुगतान करें',
    buyAnother: '🛒 और एक नंबर खरीदें',
    confirm: '✅ पुष्टि करें',
    yesRelease: '⚠️ हाँ, स्थायी रूप से हटाएं',
    noKeep: '↩️ नहीं, रखें',
    yesReset: 'हाँ, रीसेट करें',
    enableIvr: '✅ IVR चालू करें',
    disableIvr: '🚫 IVR बंद करें',
    ivrGreeting: '🎤 ग्रीटिंग सेट करें',
    ivrAddOption: '➕ विकल्प जोड़ें',
    ivrRemoveOption: '➖ विकल्प हटाएं',
    ivrViewOptions: '📋 विकल्प देखें',
    ivrAnalytics: '📊 IVR एनालिटिक्स',
    ivrEditSubMenu: '🔧 सब-मेनू संपादित करें',
    ivrUseTemplate: '📋 टेम्पलेट से शुरू करें',
    ivrSaveTemplate: '💾 टेम्पलेट के रूप में सेव करें',
    enableRecording: '✅ रिकॉर्डिंग चालू करें',
    disableRecording: '🚫 रिकॉर्डिंग बंद करें',
    inboxNewerPage: '◀️ नए',
    inboxOlderPage: '▶️ पुराने',
    inboxRefresh: '🔄 रिफ्रेश',
    ivrOutboundCall: '📢 त्वरित IVR कॉल',
    ivrOutboundCallTrial: '📢 त्वरित IVR कॉल — 1 मुफ्त',
    ivrOutboundBack: '↩️ वापस',
    bulkCallCampaign: '📞 बल्क IVR अभियान',
    myCampaigns: '📋 मेरे अभियान',
    audioLibrary: '🎵 ऑडियो लाइब्रेरी',
    testSipFree: '🆓 SIP कॉल मुफ्त आज़माएं',
    howItWorks: '❓ कैसे काम करता है',
    addNumber: '➕ प्लान में नंबर जोड़ें',
    back: 'वापस',
    cancel: 'रद्द करें',
  },
  fa: {
    buyPhoneNumber: '🛒 دریافت پلن',
    myNumbers: '📋 پلن‌های من',
    sipSettings: '📖 راهنمای SIP',
    usageBilling: '📊 مصرف و صورت‌حساب',
    localNumber: '📍 شماره محلی',
    tollFreeNumber: '📞 شماره رایگان',
    mobileNumber: '📱 شماره موبایل',
    nationalNumber: '🌐 شماره ملی',
    starterPlan: PHONE_STARTER_ON ? `💡 Basic — $${PHONE_STARTER_PRICE}/ماه` : '💡 Basic — به زودی 🔜',
    standardPlan: PHONE_STANDARD_ON ? `🧩 Plus — $${PHONE_STANDARD_PRICE}/ماه` : '🧩 Plus — به زودی 🔜',
    proPlan: PHONE_PRO_ON ? `⭐ Pro — $${PHONE_PRO_PRICE}/ماه` : '⭐ Pro — به زودی 🔜',
    businessPlan: PHONE_BUSINESS_ON ? `👑 Business — $${PHONE_BUSINESS_PRICE}/ماه` : '👑 Business — به زودی 🔜',
    callForwarding: '📞 انتقال تماس',
    smsSettings: '📩 تنظیمات SMS',
    smsInbox: '📨 صندوق SMS',
    voicemail: '🎙️ پیام‌گیر صوتی',
    sipCredentials: '🔑 اطلاعات SIP',
    callRecording: '🔴 ضبط تماس',
    ivrAutoAttendant: '🤖 IVR / منشی خودکار',
    callSmsLogs: '📊 گزارش تماس‌ها و SMS',
    testMyNumber: '📞 آزمایش شماره من',
    testOutboundSip: '📤 آزمایش SIP خروجی',
    renewChangePlan: '🔄 تمدید / تغییر',
    releaseNumber: '🗑️ حذف شماره',
    alwaysForward: '📞 همیشه انتقال بده',
    forwardBusy: '📵 انتقال در صورت اشغال',
    forwardNoAnswer: '⏰ انتقال در صورت عدم پاسخ',
    disableForwarding: '🚫 غیرفعال کردن انتقال',
    holdMusicOn: '🎵 موسیقی انتظار: بله',
    holdMusicOff: '🎵 موسیقی انتظار: خیر',
   smsToTelegram: '📲 SMS به Telegram',
    smsToEmail: '📧 SMS از طریق Email',
    smsWebhook: '🔗 URL Webhook',
    enableVoicemail: '✅ فعال‌کردن پیام‌گیر',
    disableVoicemail: '🚫 غیرفعال‌کردن پیام‌گیر',
    vmGreeting: '🔊 پیام خوشامدگویی',
    vmCustomGreeting: '🎤 خوشامدگویی سفارشی',
    vmDefaultGreeting: '🔄 خوشامدگویی پیش‌فرض',
    vmToTelegram: '📲 ارسال به Telegram',
    vmToEmail: '📧 ارسال از طریق Email',
    vmRingTime: '⏰ زمان زنگ',
    revealPassword: '👁️ نمایش رمز عبور',
    sipQr: '📲 تنظیم با QR',
    resetPassword: '🔄 بازنشانی رمز عبور',
    softphoneGuide: '📖 راهنمای SIP',
    sipTest: '🧪 تست ثبت SIP',
    renewNow: '🔄 تمدید الان',
    changePlan: '📦 تغییر طرح',
    upgradeToPro: '⬆️ ارتقا به Pro',
    upgradeToBusiness: '⬆️ ارتقا به Business',
    autoRenew: '🔁 تمدید خودکار',
    showMore: '🔄 شماره‌های بیشتر',
    searchByArea: '🔍 جستجو بر اساس منطقه',
    moreCountries: '🌍 کشورهای بیشتر',
    applyCoupon: '🎟️ اعمال کوپن',
    proceedPayment: '✅ ادامه به پرداخت',
    buyAnother: '🛒 خرید شماره دیگر',
    confirm: '✅ تأیید',
    yesRelease: '⚠️ بله، حذف دائمی',
    noKeep: '↩️ نه، نگه‌دار',
    yesReset: 'بله، بازنشانی',
    enableIvr: '✅ فعال‌کردن IVR',
disableIvr: '🚫 غیرفعال کردن IVR',
    ivrGreeting: '🎤 پیام خوشامدگویی',
    ivrAddOption: '➕ افزودن گزینه',
    ivrRemoveOption: '➖ حذف گزینه',
    ivrViewOptions: '📋 مشاهده گزینه‌ها',
    ivrAnalytics: '📊 آمار IVR',
    ivrEditSubMenu: '🔧 ویرایش زیرمنو',
    ivrUseTemplate: '📋 شروع از یک قالب',
    ivrSaveTemplate: '💾 ذخیره به عنوان قالب',
    enableRecording: '✅ فعال کردن ضبط',
    disableRecording: '🚫 غیرفعال کردن ضبط',
    inboxNewerPage: '◀️ جدیدتر',
    inboxOlderPage: '▶️ قدیمی‌تر',
    inboxRefresh: '🔄 بازنشانی',
    ivrOutboundCall: '📢 تماس سریع IVR',
    ivrOutboundCallTrial: '📢 تماس سریع IVR — ۱ رایگان',
    ivrOutboundBack: '↩️ بازگشت',
    bulkCallCampaign: '📞 کمپین IVR انبوه',
    myCampaigns: '📋 کمپین‌های من',
    audioLibrary: '🎵 کتابخانه صوتی',
    testSipFree: '🆓 امتحان رایگان SIP',
    howItWorks: '❓ چگونه کار می‌کند',
    addNumber: '➕ افزودن شماره به طرح',
    back: 'بازگشت',
    cancel: 'لغو',
  },
}

// Build reverse lookup: for any button value → which key it belongs to
const _allBtnValueToKey = {}
// Add English btn values
for (const [key, val] of Object.entries(btn)) {
  if (typeof val === 'string') _allBtnValueToKey[val] = key
}
// Older keyboards still say "Choose a Plan".
for (const old of ['🛒 Choose a Plan', '🛒 Choisir un Forfait', '🛒 选择套餐', '🛒 प्लान चुनें', '🛒 انتخاب پلن', '🛒 Get a Number', '🛒 Obtenir un numéro', '🛒 获取号码', '🛒 नंबर लें', '🛒 دریافت شماره']) _allBtnValueToKey[old] = 'buyPhoneNumber'
// Add translated btn values
for (const [lang, labels] of Object.entries(btnI18n)) {
  for (const [key, val] of Object.entries(labels)) {
    if (typeof val === 'string') _allBtnValueToKey[val] = key
  }
  // planByButton was English-only → FR/ZH/HI users tapping "⭐ Pro — $75/mois" got
  // "Veuillez sélectionner un forfait" forever and could never buy a plan. (2026-10-01)
  if (labels.starterPlan) planByButton[labels.starterPlan] = 'starter'
  if (labels.standardPlan) planByButton[labels.standardPlan] = 'standard'
  if (labels.proPlan) planByButton[labels.proPlan] = 'pro'
  if (labels.businessPlan) planByButton[labels.businessPlan] = 'business'
}

/** Get full translated btn object for a language (falls back to English) */
function getBtn(lang) {
  if (!lang || lang === 'en') return btn
  const translations = btnI18n[lang]
  if (!translations) return btn
  return { ...btn, ...translations }
}

/** Get the translated button label for a specific key */
function getBtnLabel(key, lang) {
  if (!lang || lang === 'en') return btn[key]
  return btnI18n[lang]?.[key] || btn[key]
}

/** Check if a message matches ANY language variant of a button key */
function isBtnMatch(message, key) {
  if (message === btn[key]) return true
  for (const lang of Object.keys(btnI18n)) {
    if (btnI18n[lang][key] === message) return true
  }
  return false
}

/** Given a button value in any language, return its key name (or null) */
function btnKeyOf(message) {
  return _allBtnValueToKey[message] || null
}

// ── Translated txt (user-facing message texts) ──
const txtI18n = {
  fr: {
    hubWelcome: `📞 <b>Cloud IVR</b> <i>by ${process.env.BRAND_PHONE_NAME || 'Speechcue'}</i>

Conçu pour les nomades, fondateurs, petites entreprises, équipes à distance et équipes de vente.

Numéros virtuels dans ${CLOUD_COUNTRY_COUNT} pays · La plupart sont actifs en quelques minutes

📞 Transfert d'appel · 💬 SMS vers Telegram · 🌐 Appels via navigateur · 🤖 IVR · 🔗 SIP

Forfaits à partir de <b>$${PHONE_STARTER_PRICE}/mois</b> avec minutes entrantes et SMS inclus.

👉 Appuyez sur <b>🛒 Choisir un forfait</b> pour obtenir votre numéro en 4 étapes rapides.`,
    howItWorks: `📞 <b>Cloud IVR — Comment ça marche</b>

Votre propre numéro virtuel dans ${CLOUD_COUNTRY_COUNT} pays. Recevez des appels et des SMS, créez des menus IVR — tout depuis Telegram.

<b>🚀 Pour commencer :</b>
1. Appuyez sur <b>🛒 Choisir un forfait</b> → choisissez un pays → sélectionnez un numéro
2. Payez depuis votre portefeuille (crypto, banque ou carte)
3. La plupart des numéros sont actifs immédiatement (certains pays demandent des informations d’identité)

<b>📞 Ce que vous pouvez faire :</b>
• <b>Transférer les appels</b> vers votre vrai téléphone
• <b>SMS vers Telegram</b> — recevez les textos ici
• <b>Appels navigateur</b> — appelez/recevez à ${CALL_PAGE_URL} (sans appli)
• <b>Softphone SIP</b> — connectez avec n'importe quelle appli SIP
• <b>📢 Appel IVR Rapide</b> — appelez un numéro avec un message vocal
• <b>📞 Campagne IVR en Masse</b> — appelez des centaines de numéros
• <b>🤖 Standard Auto IVR</b> — menus "Appuyez 1 pour ventes, 2 pour support"
• <b>🎙️ Messagerie vocale</b> — messages personnalisés, livrés sur Telegram/Email

<b>💰 Facturation :</b>
• <b>Entrant</b> — appels répondus (SIP/navigateur) & SMS reçus inclus dans le forfait
• <b>Sortant</b> — appels & transferts facturés par minute depuis le portefeuille
• Renouvellement mensuel. Auto-renouvellement disponible.

<b>📋 Forfaits :</b>
💡 <b>Basic $${PHONE_STARTER_PRICE}/mois</b> — ${plans.starter.minutes} min, transfert, messagerie vocale, SIP, réceptionniste IA
🧩 <b>Plus $${PHONE_STANDARD_PRICE}/mois</b> — ${plans.standard.minutes} min, + standard automatique (IVR), groupes de sonnerie, enregistrement, résumés IA
⭐ <b>Pro $${PHONE_PRO_PRICE}/mois</b> — ${plans.pro.minutes} min, + IVR rapide & en masse, campagnes de conversations IA, vérification d’identité par OTP, planification
👑 <b>Business $${PHONE_BUSINESS_PRICE}/mois</b> — ${BUSINESS_MINUTES} min, + Caller ID personnalisé, rappel IVR, déclencheurs SMS, appels chiffrés, support prioritaire

🧪 Essayez SIP gratuitement — appuyez sur <b>🧪 Tester SIP Gratuit</b>`,

    selectCountry: '📍 Sélectionnez le pays pour votre nouveau numéro :',
    searching: '🔍 Recherche de numéros disponibles...',
    noSearchResults: '❌ Aucun numéro disponible. Essayez une autre zone ou un autre pays.',
    noNumbers: '📱 Vous n\'avez pas encore de numéro.\n\nAppuyez ci-dessous pour obtenir votre premier numéro virtuel.',
    ivrTrialUsed: (buyLabel) => `📢 <b>Appel IVR Sortant</b>\n\nVous avez déjà utilisé votre appel d'essai gratuit.\n\nAbonnez-vous à Cloud IVR pour des appels IVR illimités avec votre propre Caller ID !\n\nAppuyez sur <b>${buyLabel}</b> pour commencer.`,
    ivrTrialOffer: (callerId) => `📢 <b>Appel IVR Sortant — Essai Gratuit</b>\n\n🎁 Vous avez <b>1 appel d'essai gratuit !</b>\n📱 Caller ID: <b>${callerId}</b> (partagé)\n\nEntrez le numéro à appeler (avec indicatif pays) :\n<i>Exemple : +33612345678</i>`,
    ivrSelectCallerId: '📢 <b>Appel IVR Sortant</b>\n\nSélectionnez le numéro pour l\'appel (Caller ID) :',
    ivrEnterNumber: (phone) => `📱 Caller ID: <b>${phone}</b>\n\nEntrez le numéro à appeler (avec indicatif pays) :\n<i>Exemple : +33612345678</i>`,
    ivrFoundCnam: (name) => `📋 Trouvé : <b>${name}</b>`,
    ivrSelectCategory: (number) => `📞 Cible : <b>${number}</b>\n\nChoisissez une catégorie de modèle IVR :`,
    ivrCustomScript: `✍️ <b>Script Personnalisé</b>\n\nTapez votre message IVR. Utilisez des <b>[Crochets]</b> pour les variables :\n\n<i>Exemple : Bonjour [Nom]. Ici [Entreprise]. Un paiement de $[Montant] a été débité. Appuyez sur 1 pour contester.</i>\n\nTapez votre script :`,
    ivrEnterValue: (ph) => `Entrez la valeur pour <b>[${ph}]</b> :`,
    ivrValueSaved: (name, value, nextPh) => `✅ ${name} : <b>${value}</b>\n\nEntrez la valeur pour <b>[${nextPh}]</b> :`,
    ivrSelectVoiceProvider: '🎙 <b>Sélectionner le Fournisseur Vocal</b>\n\nChoisissez votre moteur TTS :',
    ivrSelectVoice: '🎤 <b>Sélectionner la Voix</b>\n\nChoisissez une voix pour l\'audio IVR :',
    ivrGeneratingPreview: (voice) => `🎤 Voix : <b>${voice}</b>\n\n⏳ Génération de l'aperçu audio...`,
    ivrHoldMusicStatus: (on) => `🎵 Musique d'Attente : <b>${on ? 'OUI' : 'NON'}</b>\n${on ? 'La cible entendra "Veuillez patienter" + musique avant le transfert.' : 'La cible entend la sonnerie standard pendant le transfert.'}`,
    ivrConfirmPrompt: 'Appuyez sur <b>✅ Confirmer</b> pour continuer, <b>🎤 Changer la Voix</b>, ou <b>Retour</b>.',
    ivrTemplatePreview: (icon, name, text, keys) => `📋 <b>${icon} ${name}</b>\n\n<i>"${text}"</i>\n\n🔘 Touches actives : <b>${keys}</b>`,
    bulkCallNoPlan: (buyLabel) => `📞 <b>Campagne IVR en Masse</b>\n\n🔒 Cette fonctionnalité nécessite le forfait <b>Pro</b> ou supérieur.\n\nObtenez d'abord un numéro Cloud IVR !\n\nAppuyez sur <b>${buyLabel}</b> pour commencer.`,
    bulkCallNoNumber: (buyLabel) => `📞 <b>Campagne IVR en Masse</b>\n\nVous avez besoin d'un numéro ☎️ capable IVR en masse.\n\nAppuyez sur <b>${buyLabel}</b> et choisissez un numéro avec le badge ☎️.`,
    bulkCallSelect: '📞 <b>Campagne d\'Appels en Masse</b>\n\nLancez des appels IVR automatisés vers plusieurs leads.\n\n☎️ = Numéros capables IVR en masse\n\n📱 Sélectionnez le Caller ID :',
    audioLibEmpty: '🎵 <b>Bibliothèque Audio</b>\n\nVous n\'avez pas de fichiers audio enregistrés.\n\nUploadez un fichier audio (MP3, WAV, OGG) pour les campagnes IVR.',
    audioLibTitle: (list) => `🎵 <b>Bibliothèque Audio</b>\n\n${list}\n\nUploadez un nouveau fichier ou supprimez-en un :`,
    audioUploadPrompt: '🎵 <b>Uploader Audio</b>\n\nEnvoyez-moi un fichier audio (MP3, WAV, OGG) ou un message vocal.\n\nIl sera sauvegardé dans votre bibliothèque pour les campagnes IVR.',
    audioSaved: (name) => `✅ Audio enregistré : <b>${name}</b>\n\nVous pouvez maintenant l'utiliser dans les Campagnes d'Appels en Masse !`,
    audioDeleted: (name) => `✅ Supprimé : <b>${name}</b>`,
    audioNamePrompt: (defaultName) => `✅ Audio reçu !\n\nDonnez-lui un nom :`,
    audioNamePromptLib: (size, defaultName) => `✅ Audio reçu ! (${size} KB)\n\nDonnez-lui un nom pour votre bibliothèque :`,
    audioLibEmptyShort: '🎵 <b>Bibliothèque Audio</b>\n\nAucun fichier audio. Uploadez-en un pour commencer.',
    vmRingPrompt: 'Combien de temps le téléphone doit-il sonner avant la messagerie vocale ?',
    enterValidUrl: 'Entrez une URL valide commençant par http:// ou https://.',
    enterAddress: (countryName, addrText) => `✅ Paiement reçu !\n\n📍 <b>${countryName}</b> nécessite une adresse de facturation pour activer le numéro.\nAdresse ${addrText || 'requise'}.\n\nVeuillez entrer votre adresse :\n<code>Rue, Ville, Pays</code>\n\n<i>Exemple : 123 Rue Principale, Paris, France</i>`,
    invalidAddress: '⚠️ Veuillez entrer au minimum : <code>Rue, Ville, Pays</code>\n\n<i>Exemple : 123 Rue Principale, Paris, France</i>',
    bulkUploadLeads: (phone) => `📱 Caller ID: <b>${phone}</b>\n\n📋 <b>Uploader les Leads</b>\n\nEnvoyez un fichier (.txt ou .csv) avec un numéro par ligne.\nOptionnel : <code>numéro,nom</code> par ligne.\n\nOu collez les numéros directement (un par ligne) :`,
    bulkLeadsLoaded: (count, preview, more, errNote) => `✅ <b>${count} leads chargés !</b>\n\n${preview}${more}${errNote}\n\n🎵 <b>Sélectionner Audio IVR</b>\n\nChoisissez un fichier audio, uploadez-en un, ou générez avec TTS :`,
    bulkTtsHint: '💡 Pour utiliser le TTS, générez d\'abord l\'audio via le flux <b>📢 Appel IVR Sortant</b>, ou uploadez un fichier audio.\n\nSélectionnez dans votre bibliothèque ou uploadez :',
    bulkAudioSelected: (name) => `🎵 Audio : <b>${name}</b>\n\n📋 <b>Mode de Campagne</b>\n\n🔗 <b>Transfert + Rapport</b> — Quand le lead appuie sur 1, pont vers votre SIP/téléphone + rapport\n📊 <b>Rapport Seul</b> — Suivi uniquement + rapport\n\nLes deux modes rapportent les résultats complets.`,
    bulkAudioSavedMode: (name) => `✅ Enregistré : <b>${name}</b>\n\n📋 <b>Mode de Campagne</b>\n\n🔗 <b>Transfert + Rapport</b> — Appuyer sur 1 fait le pont vers votre téléphone\n📊 <b>Rapport Seul</b> — Suivi uniquement\n\nLes deux modes rapportent les résultats.`,
    bulkTransferPrompt: '🔗 <b>Mode Transfert</b>\n\nEntrez le numéro pour transférer quand le lead appuie sur 1 :\n<i>(Votre numéro SIP ou tout numéro de téléphone)</i>',
    bulkConcurrency: (transferTo) => `${transferTo ? `🔗 Transfert vers : <b>${transferTo}</b>\n\n` : `📊 <b>Rapport Seul</b> — pas de transferts.\n\n`}⚡ <b>Concurrence</b>\n\nCombien d'appels simultanés ? (1-20)\nDéfaut : <b>10</b>`,
    bulkRunning: 'La campagne est en cours ! Vous verrez les mises à jour ici.\n\nAppuyez sur <b>🛑 Arrêter</b> pour annuler.',
    bulkCancelled: '🛑 <b>Campagne annulée.</b>\n\nLes appels actifs se termineront, aucun nouvel appel ne sera lancé.',
    // ── Phone number selection & management ──
    selectType: (country, types = ['local', 'toll_free']) => {
      const d = { local: '<b>📍 Local</b> — numéro géographique avec indicatif régional', mobile: '<b>📱 Mobile</b> — numéro de la plage mobile', national: '<b>🌐 National</b> — numéro national, sans indicatif régional', toll_free: '<b>📞 Gratuit</b> — gratuit pour l’appelant, national' }
      return `📱 Sélectionnez le type de numéro pour <b>${country}</b> :\n\n${types.map(t => d[t]).filter(Boolean).join('\n')}`
    },
    selectArea: '🏙️ Sélectionnez la zone ou entrez votre indicatif régional :',
    enterAreaCode: 'Entrez l\'indicatif régional (ex : 415) :',
    showNumbers: (location, numbers) => {
      let text = `📞 Numéros disponibles à <b>${location}</b> :\n\n`
      numbers.forEach((n, i) => {
        const caps = n._capabilities || n.capabilities || {}
        const voice = caps.voice === true || caps.voice === 'True'
        const sms = caps.sms === true || caps.sms === 'True'
        const fax = caps.fax === true || caps.fax === 'True'
        let capLabel = ''
        if (voice) capLabel += '📞'
        if (sms) capLabel += '💬'
        if (fax) capLabel += '📠'
        text += `${i + 1}️⃣  ${formatPhone(n.phone_number)} ${capLabel}\n`
      })
      text += '\n📞 = Voix  💬 = SMS  📠 = Fax\nAppuyez sur un numéro pour le sélectionner.'
      return text
    },
    selectPlan: (number) => {
      let text = `✅ Sélectionné : <b>${formatPhone(number)}</b>\n\n📋 Choisissez votre forfait :\n\n`
      if (PHONE_STARTER_ON) text += `<b>💡 Basic — $${PHONE_STARTER_PRICE}/mois</b>\n<i>👤 Idéal pour les nomades et voyageurs</i>\n📞 ${plans.starter.minutes} min entrantes · ${SMS_BIT()}${plansI18n.fr.starter.features.join(' · ')}\n🛡️ <i>Crédit de surclassement 14 jours — 25 % de remise sur Pro/Business si vous passez à un forfait supérieur dans les 14 jours</i>\n➕ Ajoutez jusqu'à ${SUB_NUMBER_LIMITS.starter} numéros supplémentaires (à partir de $${SUB_NUMBER_BASE_PRICE}/mois chacun)\n\n`
      if (PHONE_STANDARD_ON) text += `<b>🧩 Plus — $${PHONE_STANDARD_PRICE}/mois</b>\n<i>👤 Idéal pour les fondateurs</i>\n📞 ${plans.standard.minutes} min entrantes · ${SMS_BIT()}${plansI18n.fr.standard.features.join(' · ')}\n\n`
      if (PHONE_PRO_ON) text += `<b>⭐ Pro — $${PHONE_PRO_PRICE}/mois</b>\n<i>👤 Idéal pour les petites entreprises et équipes à distance</i>\n📞 ${plans.pro.minutes} min entrantes · ${SMS_BIT()}${plansI18n.fr.pro.features.join(' · ')}\n<b>🎙 IVR / SIP :</b> ✅ <i>Standard automatique + Quick IVR + Bulk IVR + OTP</i>\n🛡️ <i>Crédit de surclassement 14 jours — 25 % de remise sur Business si vous passez à un forfait supérieur dans les 14 jours</i>\n➕ Ajoutez jusqu'à ${SUB_NUMBER_LIMITS.pro} numéros supplémentaires (à partir de $${SUB_NUMBER_BASE_PRICE}/mois chacun)\n\n`
      if (PHONE_BUSINESS_ON) text += `<b>👑 Business — $${PHONE_BUSINESS_PRICE}/mois</b>\n<i>👤 Idéal pour les équipes de vente et de prospection</i>\n📞 ${plans.business.minutes} min entrantes · ${SMS_BIT()}${plansI18n.fr.business.features.join(' · ')}\n<b>🎙 IVR / SIP :</b> ✅ <i>Pro + Caller ID personnalisé + Rappel IVR + Messages 2FA personnalisés + Appels chiffrés</i>\n➕ Ajoutez jusqu'à ${SUB_NUMBER_LIMITS.business} numéros supplémentaires (à partir de $${SUB_NUMBER_BASE_PRICE}/mois chacun)\n\n`
      text += `<i>📞 Les minutes du forfait sont pour les appels entrants uniquement.\n💳 Les appels sortants et transferts sont facturés depuis votre portefeuille.\n⚠️ Standard automatique (IVR) dès Plus · IVR rapide, Bulk IVR, campagnes de conversations IA et OTP dès Pro.</i>`
      return text
    },
    orderSummary: (number, country, plan, price) => {
      const planKey = (plan.name || '').toLowerCase()
      const ivrLine = ''
      const creditLine = planKey === 'starter'
        ? `\n<i>🛡️ Crédit de mise à niveau de 14 jours — 25 % de votre prix Basic est déduit de Pro/Business si vous passez à un niveau supérieur dans les 14 jours</i>`
        : planKey === 'pro'
        ? `\n<i>🛡️ Crédit de mise à niveau de 14 jours — 25 % de votre prix Pro est déduit de Business si vous passez à un niveau supérieur dans les 14 jours</i>`
        : ''
      return `🧾 <b>Étape 4 sur 4 · Vérification & paiement</b>\n\n📞 <b>${formatPhone(number)}</b> · ${country}\n📦 <b>${plan.name}</b> — $${price}/mois, renouvellement mensuel\n✅ ${plan.minutes} minutes entrantes · ${plan.sms} SMS\n\n💰 À payer aujourd'hui : <b>$${price}</b>\n<i>Les appels sortants et le transfert d'appels sont débités de votre portefeuille.</i>${creditLine}${ivrLine}`
    },
    paymentPrompt: () => `Choisissez comment payer :`,
    activated: (number, plan, price, sipUser, sipDomain, expiry) => `🎉 <b>Vous êtes en ligne !</b>

📞 Numéro : <b>${formatPhone(number)}</b>
📦 Forfait : ${plan} ($${price}/mois) · renouvellement ${expiry}
${/starter/i.test(String(plan)) ? `
💬 Les SMS envoyés à ce numéro arrivent dans cette conversation.
📲 Configurer le renvoi d'appel : 📱 Mes Numéros → Renvoi d'Appel
<i>Vous voulez un softphone SIP ou un IVR ? Passez à Pro à tout moment.</i>` : `
━━━ <b>Connexion SIP</b> ━━━
🌐 Serveur : ${sipDomain}
👤 Nom d'utilisateur : ${sipUser}
🔑 Mot de passe : appuyez sur <b>🔑 Identifiants SIP</b> ci-dessous pour l'afficher
📡 Port : 5060 (UDP/TCP) · 5061 (TLS)

━━━ <b>Commencer à appeler</b> ━━━
• Navigateur : <a href="${CALL_PAGE_URL}">${CALL_PAGE_URL.replace('https://', '')}</a> — aucune application requise
• Softphone : installez Zoiper ou Linphone et entrez les identifiants SIP ci-dessus
• Auto-dialer : Ecsow, VICIdial ou tout dialer SIP — mêmes identifiants SIP, ce numéro est votre caller ID
• SMS : les SMS envoyés à ce numéro arrivent dans cette conversation
• Renvoi : 📱 Mes Numéros → Renvoi d'Appel`}`,
    myNumbersList: (numbers) => {
      let text = '📱 <b>Vos Numéros Cloud IVR :</b>\n\n'
      const primaryNumbers = numbers.filter(n => !n.isSubNumber)
      const subNumbers = numbers.filter(n => n.isSubNumber)
      primaryNumbers.forEach((n, i) => {
        const status = n.status === 'active' ? '✅ Actif' : n.status === 'suspended' ? '⚠️ Suspendu' : n.status === 'inactive_released' ? '🚫 Inactif (libéré par le fournisseur)' : '🗑️ Supprimé'
        text += `${i + 1}️⃣  ${formatPhone(n.phoneNumber)}  ${status}\n`
        text += `    Forfait ${n.plan.charAt(0).toUpperCase() + n.plan.slice(1)} · Renouvellement ${shortDate(n.expiresAt)}\n`
        if (n.provider === 'twilio' && !isTwilioEnabled() && (n.status === 'active' || n.status === 'suspended')) {
          text += `    🔧 <i>En cours de migration vers notre nouveau réseau d'appels — temporairement en pause</i>\n`
        }
        if (n.status === 'inactive_released') {
          const hoursLeft = n._inactiveSince ? Math.max(0, 48 - Math.round((Date.now() - new Date(n._inactiveSince).getTime()) / 3600000)) : '?'
          text += `    <i>Suppression auto dans ~${hoursLeft}h · Contactez le support en cas d'erreur</i>\n`
        }
        const subs = subNumbers.filter(s => s.parentNumber === n.phoneNumber && (s.status === 'active' || s.status === 'suspended'))
        if (subs.length > 0) {
          subs.forEach(s => {
            const subStatus = s.status === 'active' ? '✅' : '⚠️'
            text += `    ├ ${formatPhone(s.phoneNumber)} ${subStatus} (ajouté · $${s.planPrice}/mois)\n`
          })
        }
        text += '\n'
      })
      return text
    },
    manageNumber: (n, subCount, subLimit, allNumbers) => {
      const pool = require('./plan-lifecycle.js').poolUsage(allNumbers && allNumbers.length ? allNumbers : [n], n)
      const minLimit = pool.minuteLimit === Infinity ? 'Illimité' : pool.minuteLimit
      const smsLimit = pool.smsLimit === Infinity ? 0 : pool.smsLimit
      const minUsed = pool.minutesUsed
      const smsUsed = pool.smsUsed
      const minDisplay = minLimit === 'Illimité' ? `${minUsed} (Illimité)` : `${minUsed} / ${minLimit}`
      const smsDisplay = `${smsUsed} / ${smsLimit}`
      const minWarning = minLimit !== 'Illimité' && minUsed >= minLimit ? `\n💰 <b>Dépassement actif</b> — $${OVERAGE_RATE_MIN}/min depuis le portefeuille` : ''
      const smsWarning = smsUsed >= smsLimit ? `\n💰 <b>Dépassement actif</b> — $${OVERAGE_RATE_SMS}/SMS depuis le portefeuille` : ''
      const hasSms = n.capabilities?.sms !== false && n.features?.sms !== false
      const hasFax = n.capabilities?.fax === true
      const hasVoice = n.capabilities?.voice !== false
      let text = `⚙️ Gestion : <b>${formatPhone(n.phoneNumber)}</b>`
      if (n.isSubNumber) text += ` <i>(numéro ajouté)</i>`
      if (n.provider === 'twilio' && !isTwilioEnabled() && n.status !== 'inactive_released') {
        text += `\n\n🔧 <b>Ce numéro est en cours de mise à niveau</b>\nNous le transférons vers notre nouveau réseau d'appels, plus fiable. Les appels et SMS sont en pause pour un court moment. Aucune action requise — nous vous préviendrons dès qu'il sera prêt. Des questions ? Appuyez sur 💬 Support.`
      }
      if (n.status === 'inactive_released') {
        const hoursLeft = n._inactiveSince ? Math.max(0, 48 - Math.round((Date.now() - new Date(n._inactiveSince).getTime()) / 3600000)) : '?'
        text += `\n\n🚫 <b>INACTIF — Libéré par le fournisseur</b>\nCe numéro a été supprimé par l'opérateur et ne peut plus passer ni recevoir d'appels.\nSuppression auto dans ~${hoursLeft}h.\n\nSi c'est une erreur, contactez le support immédiatement.`
        return text
      }
      if (n.isSubNumber) {
        text += `\n\nStatut : ${n.status === 'active' ? '✅ Actif' : '⚠️ ' + n.status}\nNuméro ajouté — $${n.planPrice}/mois (sous le forfait ${n.plan.charAt(0).toUpperCase() + n.plan.slice(1)})`
      } else {
        text += `\n\nStatut : ${n.status === 'active' ? '✅ Actif' : '⚠️ ' + n.status}\nForfait : ${n.plan.charAt(0).toUpperCase() + n.plan.slice(1)} ($${n.planPrice}/mois)`
      }
      if (n.isSubNumber && n.parentNumber) text += `\n🔗 Parent : ${formatPhone(n.parentNumber)}`
      if (hasVoice) text += `\n📞 Minutes entrantes : ${minDisplay}${minWarning}`
      if (hasSms) text += `\n📩 SMS du forfait : ${smsDisplay} (reçus + réponses web, partagés avec les numéros ajoutés)${smsWarning}`
      if (hasFax) text += `\n📠 Fax : Inclus — fax entrants transférés vers Telegram`
      if (hasVoice) text += `\n💳 Appels sortants facturés depuis le portefeuille`
      const caps = []
      if (hasVoice) caps.push('Voix')
      if (hasSms) caps.push('SMS')
      if (hasFax) caps.push('Fax')
      text += `\n📋 Capacités : ${caps.join(' · ')}`
      if (!n.isSubNumber && subCount !== undefined && subLimit !== undefined) {
        text += `\n➕ Numéros ajoutés : ${subCount} / ${subLimit}`
      }
      if (n.features?.ivr?.enabled && Object.keys(n.features.ivr.options || {}).length === 0) {
        text += `\n\n⚠️ <b>SVI activé mais incomplet</b> — aucune option de menu. Les appelants ignoreront le menu et iront vers la messagerie. Touchez <b>🤖 SVI / Standard Auto</b> pour ajouter des options.`
      }
      if (hasVoice) text += `\n\n🌐 <a href="${CALL_PAGE_URL}">Appeler et recevoir dans le navigateur</a>`
      const lastChanged = formatRelativeTime(n.updatedAt, 'fr')
      if (lastChanged) text += `\n<i>🕒 Dernière modif. : ${lastChanged}</i>`
      return text
    },
    // ── Sub-number texts ──
    subNumberLimitReached: (plan, limit) => `⚠️ Vous avez atteint la limite de numéros ajoutés pour le forfait <b>${plan}</b> (${limit} numéros).\n\nPassez à un forfait supérieur pour plus de numéros.`,
    subNumberOrderSummary: (number, country, parentNumber, price, parentPlan) => `📋 <b>Commande Numéro Supplémentaire</b>\n\n📞 Nouveau : ${formatPhone(number)} · ${country}\n🔗 Ajouté à : ${formatPhone(parentNumber)} (Forfait ${parentPlan})\n💰 Prix : <b>$${typeof price === 'number' ? price.toFixed(2) : price}/mois</b>\n\n⚡ Partage les minutes & SMS du forfait parent\n🔑 Identifiants SIP propres inclus`,
    subActivated: (number, parentNumber, price, sipUser, sipDomain, expiry) => `🎉 <b>Numéro Supplémentaire Ajouté !</b>\n\n📞 Numéro : ${formatPhone(number)}\n🔗 Lié à : ${formatPhone(parentNumber)}\n💰 Prix : $${typeof price === 'number' ? price.toFixed(2) : price}/mois\n📅 Renouvellement : ${expiry}\n\n━━━ <b>Identifiants SIP</b> ━━━\n🌐 Serveur : ${sipDomain}\n👤 Utilisateur : ${sipUser}\n🔑 Mot de passe : ●●●●●●●● (utilisez 🔑 Identifiants SIP pour révéler)\n📡 Port : 5060 (UDP/TCP) | 5061 (TLS)\n\n━━━ <b>Configuration Rapide</b> ━━━\n• Navigateur : <a href="${CALL_PAGE_URL}">${CALL_PAGE_URL.replace('https://', '')}</a>\n• Softphone : Zoiper/Ooma avec identifiants SIP\n• Minutes & SMS partagés avec le forfait parent`,
    adminSubPurchase: (name, number, parentNumber, price, paymentMethod) => `➕ <b>Numéro Ajouté</b>\n👤 ${name}\n📞 ${maskPhone(number)} → ${maskPhone(parentNumber)}\n💰 $${price} · ${paymentMethod}`,
    adminSubPurchasePrivate: (name, number, parentNumber, price, paymentMethod) => `➕ <b>Numéro Ajouté</b>\n👤 ${name}\n📞 Nouveau : ${formatPhone(number)}\n🔗 Parent : ${formatPhone(parentNumber)}\n💰 $${price}/mois · ${paymentMethod}`,
    
    // Sub-number flow messages
    subAddNumberHeader: (plan, parentNumber) => `➕ <b>Ajouter un Numéro au Forfait ${plan.charAt(0).toUpperCase() + plan.slice(1)}</b>\n📞 Parent : ${formatPhone(parentNumber)}\n\n🌍 Sélectionnez le pays pour votre nouveau numéro :`,
    subNumbersAvailable: '📱 <b>Numéro Supplémentaire — Disponible</b>',
    subNumberArea: (area) => `📱 <b>Numéro Supplémentaire — Zone ${area}</b>`,
    subNumberSelected: (location) => `📱 <b>Numéro Supplémentaire — ${location}</b>`,
    bulkIvrSupport: '☎️ = Prend en charge IVR en Masse',
    tapToSelect: 'Tapez pour sélectionner :',
    
    // Call Forwarding
    forwardingStatus: (number, config, walletBal) => {
      const status = config?.enabled ? '✅ Actif' : '❌ Désactivé'
      let text = `📞 <b>Transfert d'Appels</b> — ${formatPhone(number)}\n\nStatut : ${status}`
      if (config?.enabled) {
        text += `\n📲 ${formatPhone(config.forwardTo)} · ${config.mode}`
        text += `\n🎵 Musique d'attente : ${config.holdMusic ? 'OUI' : 'NON'}`
        text += `\n🔁 Numéros de secours : ${(config.backups || []).length ? config.backups.map(formatPhone).join(', ') : 'aucun'}`
      }
      const rate = config?.forwardTo && config.forwardTo.startsWith('+1') ? OVERAGE_RATE_MIN : CALL_FORWARDING_RATE_MIN
      text += `\n💳 Facturé depuis le portefeuille à $${rate}/min`
      if (walletBal !== undefined) text += ` · 💳 $${walletBal.toFixed(2)}`
      return text
    },
    enterForwardNumber: (walletBal) => {
      let text = `Entrez le numéro de transfert avec l'indicatif pays (ex : +14155551234)\n💰 Tarif : <b>$${CALL_FORWARDING_RATE_MIN}/min</b>`
      if (walletBal !== undefined) {
        text += ` · 💳 $${walletBal.toFixed(2)}`
        if (walletBal < CALL_FORWARDING_RATE_MIN) text += `\n⚠️ Rechargez <b>25$</b> via 👛 Portefeuille d'abord.`
      }
      return text
    },
    forwardingUpdated: (number, forwardTo, mode, walletBal) => {
      let text = `✅ <b>Transfert Actif</b>\n\n📞 ${formatPhone(number)} → ${formatPhone(forwardTo)}\n📋 ${mode} · $${CALL_FORWARDING_RATE_MIN}/min`
      if (walletBal !== undefined) {
        const estMin = Math.floor(walletBal / CALL_FORWARDING_RATE_MIN)
        text += `\n💳 $${walletBal.toFixed(2)} (~${estMin} min)`
        if (walletBal < 25) text += `\n💡 Rechargez à <b>25$</b> pour un transfert ininterrompu.`
      }
      return text
    },
    forwardingBlocked: (number) => `🚫 <b>Bloqué</b> — ${formatPhone(number)} est une destination premium.\nAppuyez sur 💬 <b>Support</b> pour demander l'activation.`,
    forwardingNotRoutable: (number) => `⚠️ ${formatPhone(number)} n'est pas routable. Vérifiez le numéro ou appuyez sur 💬 <b>Support</b>.`,
    forwardingInsufficientBalance: (walletBal) => `🚫 <b>Solde Insuffisant</b>\n\n💳 $${(walletBal || 0).toFixed(2)} · Nécessaire $${CALL_FORWARDING_RATE_MIN}/min\n\n👉 Rechargez <b>25$</b> via 👛 Portefeuille pour activer le transfert.`,
    forwardingDisabled: (number) => `✅ Transfert désactivé pour ${formatPhone(number)}.`,
    // SMS Settings
    smsSettingsMenu: (number, config, plan) => {
      const tg = config?.toTelegram ? '✅ OUI' : '❌ NON'
      const em = config?.toEmail ? '✅ ' + config.toEmail : '❌ NON'
      const wh = config?.webhookUrl ? '✅ Configuré' : '❌ Non configuré'
      const canEmail = canAccessFeature(plan, 'smsToEmail')
      const canWebhook = canAccessFeature(plan, 'smsWebhook')
      const planName = plan ? plan.charAt(0).toUpperCase() + plan.slice(1) : 'Inconnu'
      return `📩 <b>Paramètres SMS Entrants</b> pour <b>${formatPhone(number)}</b>\n\n📌 Les SMS sont <b>entrants uniquement</b> — vous recevez les SMS mais ne pouvez pas en envoyer.\n\n📲 Transférer sur Telegram : ${tg}\n📧 Transférer par Email : ${canEmail ? em : `🔒 Nécessite le forfait Pro ou supérieur (actuel : ${planName})`}\n🔗 URL Webhook : ${canWebhook ? wh : `🔒 Nécessite le forfait Pro ou supérieur (actuel : ${planName})`}`
    },
    smsToggled: (channel, state) => `${channel} est maintenant ${state ? '✅ ACTIVÉ' : '❌ DÉSACTIVÉ'}`,
    // Fax Settings
    faxSettingsMenu: (number, config, provider) => {
      const tg = config?.toTelegram !== false ? '✅ OUI' : '❌ NON'
      if (provider === 'twilio') {
        return `📠 <b>Paramètres Fax</b> pour <b>${formatPhone(number)}</b>\n\n⚠️ <b>Le fax n'est pas disponible pour ce type de numéro.</b>\nLe fournisseur a arrêté le service fax. Les fax entrants ne peuvent pas être reçus.\n\nPour utiliser le fax, achetez un numéro compatible fax auprès d'un fournisseur pris en charge.`
      }
      return `📠 <b>Paramètres Fax</b> pour <b>${formatPhone(number)}</b>\n\nLes fax entrants sont reçus en PDF et transférés sur ce chat Telegram.\n\n📲 Transférer sur Telegram : ${tg}`
    },
    faxToggled: (state) => `📠 Fax vers Telegram est maintenant ${state ? '✅ OUI' : '❌ NON'}`,
    faxReceived: (from, to, pages) => `📠 <b>Fax Reçu</b>\nDe : ${from}\nÀ : ${formatPhone(to)}${pages ? `\nPages : ${pages}` : ''}`,
    faxFailed: (from, to, reason) => `📠 <b>Échec du Fax</b>\nDe : ${from}\nÀ : ${formatPhone(to)}\nRaison : ${reason || 'Inconnue'}`,
    enterEmail: 'Entrez l\'adresse email pour transférer les SMS :',
    emailSet: (email) => `✅ SMS par email activé !\nTous les SMS entrants seront aussi envoyés à <b>${email}</b>.`,
    enterWebhook: 'Entrez votre URL webhook (les SMS entrants seront envoyés en JSON) :',
    webhookSet: (url) => `✅ URL Webhook configurée !\nLes SMS seront envoyés à : ${url}`,
    // Voicemail
    voicemailMenu: (number, config) => {
      if (!config?.enabled) {
        return `🎙️ Messagerie vocale pour <b>${formatPhone(number)}</b>\n\nStatut : ❌ Désactivée\n\nLorsqu'elle est activée, les appels sans réponse entendront un message d'accueil et les appelants pourront laisser un message.`
      }
      const tg = config.forwardToTelegram ? '✅ OUI' : '❌ NON'
      const em = config.forwardToEmail ? '✅ ' + config.forwardToEmail : '❌ NON'
      let greetInfo = ''
      if (config.greetingType === 'custom' && config.customAudioGreetingUrl) {
        greetInfo = '🎤 Audio personnalisé'
      } else if (config.greetingType === 'custom' && config.customGreetingText) {
        greetInfo = `📝 Personnalisé : "${config.customGreetingText}"`
      } else {
        greetInfo = '🔊 Par défaut : "Vous avez joint le ' + formatPhone(number) + '. Veuillez laisser un message après le bip."'
      }
      return `🎙️ Messagerie vocale pour <b>${formatPhone(number)}</b>\n\nStatut : ✅ Activée\n🎤 Message : ${greetInfo}\n\n📲 Envoyer sur Telegram : ${tg}\n📧 Envoyer par Email : ${em}\n⏰ Temps de sonnerie : ${config.ringTimeout || 25}s`
    },
    voicemailEnabled: (number) => `✅ Messagerie vocale activée pour ${formatPhone(number)} !\nLes enregistrements seront envoyés sur ce chat Telegram.`,
    voicemailDisabled: (number) => `✅ Messagerie vocale désactivée pour ${formatPhone(number)}.`,
    vmGreetingMenu: (number, vm) => {
      let current = ''
      if (vm?.greetingType === 'custom' && vm?.customAudioGreetingUrl) {
        current = '🎤 Audio personnalisé\n📎 Fichier audio chargé'
      } else if (vm?.greetingType === 'custom' && vm?.customGreetingText) {
        current = `📝 Texte personnalisé : "${vm.customGreetingText}"`
      } else {
        current = `🔊 Par défaut : "Vous avez joint le ${formatPhone(number)}. Veuillez laisser un message après le bip."`
      }
      return `🔊 <b>Message d'Accueil</b> pour <b>${formatPhone(number)}</b>\n\nActuel : ${current}\n\nChoisissez une option :`
    },
    vmSendAudioPrompt: '🎤 <b>Message Audio Personnalisé</b>\n\nEnvoyez un message vocal ou un fichier audio comme message d\'accueil.\n\nLes appelants entendront cet audio quand ils atteindront votre messagerie.\n\n<i>Conseil : Enregistrez un message professionnel comme "Bonjour, vous avez joint [nom]. Je ne peux pas répondre pour le moment. Laissez un message après le bip."</i>',
    vmAudioSaved: '✅ Message audio personnalisé enregistré ! Les appelants entendront maintenant votre message.',
    vmDefaultRestored: '✅ Message d\'accueil réinitialisé au texte par défaut.',
    vmTextGreetingPrompt: 'Entrez un texte de message d\'accueil personnalisé (sera lu par synthèse vocale) :',
    vmTextGreetingSet: (text) => `✅ Message texte personnalisé enregistré !\n\n"${text}"`,
    // SIP
    sipCredentialsMsg: (number, username, domain) => `🔑 Identifiants SIP pour <b>${formatPhone(number)}</b>\n\n🌐 Serveur SIP : ${domain}\n👤 Utilisateur : <code>${username}</code>\n🔑 Mot de passe : ●●●●●●●●\n📡 Ports : 5060 (UDP/TCP) · 5061 (TLS)\n🎵 Codecs : G.711μ, G.711a, Opus`,
    sipRevealed: (password) => `🔑 Mot de passe : <code>${password}</code>\n\n⚠️ Sauvegardez maintenant — ce message sera supprimé dans 30 secondes.`,
    sipReset: (password) => `✅ Mot de passe SIP réinitialisé !\n\n🔑 Nouveau mot de passe : <code>${password}</code>\n\n⚠️ Sauvegardez maintenant. Mettez à jour ce mot de passe sur tous vos appareils SIP.`,
    softphoneGuide: (domain) => `📖 <b>Guide de Configuration SIP</b>

<b>🌐 Navigateur (Le plus simple)</b>
Appelez directement depuis votre navigateur :
<a href="${CALL_PAGE_URL}">${CALL_PAGE_URL.replace('https://', '')}</a>
Aucune inscription ni application nécessaire.

<b>📱 Apps Softphone — Recommandé</b>
Utilisez un softphone mono-ligne (un appareil par identifiant) :
• <b>Linphone</b> — iOS / Android / Mac / Windows / Linux (gratuit)
• <b>Zoiper</b> — iOS / Android / Bureau (gratuit)
• <b>MicroSIP</b> — Windows (gratuit, léger)
• <b>Bria Solo</b> — payant, interface soignée

<b>Étapes</b>
1. Installer l'app
2. Ajouter un compte → SIP / VoIP
3. Nom d'utilisateur + mot de passe depuis 🔑 Identifiants SIP
4. Domaine / Serveur SIP : <code>${domain}</code>
5. Port 5060 (UDP/TCP) ou 5061 (TLS) · DTMF : RFC 2833 · Codec : G.711μ
• STUN : <b>désactivez-le</b> (Zoiper : compte → Paramètres réseau → STUN → désactivé). L'erreur Zoiper « STUN server … (57) » = STUN activé. Si votre application en exige un : <code>${domain}</code> port 3478
6. Enregistrez et faites un appel test

⚠️ <b>Vous utilisez 3CX, FreePBX, Asterisk ou un autre PBX ?</b>
N'ajoutez pas l'identifiant SIP comme "utilisateur / extension" — un PBX répond à l'appel et l'envoie directement vers sa propre messagerie (vous entendrez "Record your message and press pound, or press star to contact the operator", puis "transfer failed" sur étoile). Configurez-le comme <b>TRUNK SIP</b> :

<b>Exemple 3CX</b>
1. SIP Trunks → Add SIP Trunk → "Generic SIP Trunk"
2. Main Trunk No. : votre numéro ${(process.env.CHAT_BOT_BRAND || 'Nomadly')} (ex. <code>+18882437690</code>)
3. Registrar / Serveur / Outbound Proxy : <code>${domain}</code> · Port <code>5060</code>
4. Authentification : <b>Register/Account based</b>
   Username + Auth ID : votre identifiant SIP
   Mot de passe : votre mot de passe SIP
5. Enregistrer → Inbound Rules → New Inbound Rule → <b>Router vers votre extension</b> (PAS messagerie)
6. Outbound Rules → routez vos extensions via ce trunk
7. Appliquer &amp; recharger — faites un appel test

🧪 <b>Appels test gratuits :</b>
Envoyez /testsip ici pour obtenir votre code test.

❓ Bloqué ? Touchez 💬 Support, nous vous aiderons.`,
    // Renew
    renewMenu: (number, plan, price, expiry, autoRenewOn) => `🔄 Forfait pour <b>${formatPhone(number)}</b>\n\nForfait actuel : ${plan} — $${price}/mois\nDate de renouvellement : ${shortDate(expiry)}\nRenouvellement auto : ${autoRenewOn ? '✅ OUI' : '❌ NON'}`,
    // Delete
    releaseConfirm: (number) => `🗑️ <b>Supprimer ${formatPhone(number)} ?</b>\n\n⚠️ <b>Cette action est irréversible.</b>\n\n• Numéro supprimé définitivement\n• Forfait mensuel annulé immédiatement\n• Tous les paramètres supprimés\n• Aucun remboursement pour les jours restants\n\nÊtes-vous sûr ?`,
    releaseConfirmDigits: (digits) => `⚠️ <b>Confirmation finale</b>\n\nTapez les 4 derniers chiffres du numéro pour le supprimer : <b>${digits}</b>`,
    released: (number) => `✅ ${formatPhone(number)} a été supprimé définitivement.\n\nForfait annulé. Tous les paramètres supprimés.`,
    // Real-time events
    inboundSms: (to, from, body, time) => `📩 <b>SMS Reçu</b>\n\n📞 À : ${formatPhone(to)}\n👤 De : ${formatPhone(from)}\n🕐 ${time}\n\n💬 "${body}"`,
    missedCall: (to, from, time) => `📞 <b>Appel Manqué</b>\n\n📞 À : ${formatPhone(to)}\n👤 De : ${formatPhone(from)}\n🕐 ${time}`,
    callForwarded: (to, from, forwardedTo, duration, time) => `📞 <b>Appel Transféré</b>\n\n📞 À : ${formatPhone(to)}\n👤 De : ${formatPhone(from)}\n📲 Transféré : ${formatPhone(forwardedTo)}\n⏱️ Durée : ${formatDuration(duration)}\n🕐 ${time}`,
    newVoicemail: (to, from, duration, time) => `🎙️ <b>Nouveau Message Vocal</b>\n\n📞 À : ${formatPhone(to)}\n👤 De : ${formatPhone(from)}\n⏱️ Durée : ${formatDuration(duration)}\n🕐 ${time}`,
    // Expiry
    expiryReminder: (number, days, plan, price, balance) => `🔔 <b>Rappel de Renouvellement</b>\n\nVotre numéro ${formatPhone(number)} (Forfait ${plan}) expire dans <b>${days} jour${days !== 1 ? 's' : ''}</b>.\n\nSolde portefeuille : $${balance}\nPrix du forfait : $${price}/mois${balance < price ? '\n\n⚠️ Solde insuffisant. Veuillez recharger.' : ''}`,
    autoRenewed: (number, plan, price, newExpiry, oldBal, newBal) => `✅ <b>Renouvellement Automatique Réussi</b>\n\n📞 ${formatPhone(number)}\n📦 Forfait : ${plan} ($${price}/mois)\n📅 Nouvelle expiration : ${shortDate(newExpiry)}\nPortefeuille : $${oldBal} → $${newBal}`,
    autoRenewFailed: (number, plan, price, balance) => `❌ <b>Échec du Renouvellement Automatique</b>\n\n📞 ${formatPhone(number)}\n📦 Forfait : ${plan} ($${price}/mois)\n💰 Portefeuille : $${balance} (nécessaire $${price})\n\n⚠️ Votre numéro est maintenant SUSPENDU. Rechargez et renouvelez sous 7 jours.`,
    // IVR
    ivrMenu: (number, config) => {
      if (!config?.enabled) {
        return `🤖 <b>SVI / Standard Auto</b> pour <b>${formatPhone(number)}</b>\n\nStatut : ❌ Désactivé\n\nLorsqu'il est activé, les appelants entendent un menu d'accueil et peuvent appuyer sur des touches pour atteindre la bonne destination.`
      }
      const hasOptions = config.options && Object.keys(config.options).length > 0
      let text = `🤖 <b>SVI / Standard Auto</b> pour <b>${formatPhone(number)}</b>\n\nStatut : ${hasOptions ? '✅ Activé' : '⚠️ Activé (incomplet)'}\n\n🎤 Message : "${escapeHtml(config.greeting || 'Par défaut')}"\n\n📋 <b>Options du Menu :</b>\n`
      if (hasOptions) {
        Object.entries(config.options).forEach(([key, opt]) => {
          let desc
          if (opt.action === 'forward') desc = '📲 Transférer vers ' + formatPhone(opt.forwardTo)
          else if (opt.action === 'voicemail') desc = '🎙️ Messagerie vocale'
          else if (opt.action === 'submenu') {
            const subCount = Object.keys(opt.subMenu?.options || {}).length
            const lbl = opt.label && opt.label.trim() ? opt.label.trim() : `Sous-Menu ${key}`
            desc = `📂 <b>${escapeHtml(lbl)}</b> — sous-menu (${subCount} option${subCount === 1 ? '' : 's'})`
          } else desc = '🔊 ' + escapeHtml(opt.message || 'Lire le message')
          text += `  Appuyez <b>${escapeHtml(key)}</b> → ${desc}\n`
        })
      } else {
        text += '  ⚠️ <b>Aucune option ajoutée — le SVI ne se déclenchera pas.</b>\n  Les appelants ignoreront le menu et iront directement à la messagerie vocale (ou entendront "indisponible" si la messagerie est désactivée).\n  Appuyez sur <b>➕ Ajouter une Option</b> ci-dessous pour en ajouter au moins une (ex. <code>1 forward +14155551234</code>).\n'
      }
      return text
    },
    ivrEnabled: (number) => `✅ SVI / Standard auto activé pour ${formatPhone(number)} !\n\nLes appelants entendront votre message d'accueil et pourront naviguer avec les touches.`,
    ivrDisabled: (number) => `✅ SVI / Standard auto désactivé pour ${formatPhone(number)}.`,
    ivrSetGreeting: 'Entrez le message d\'accueil du SVI (ce que les appelants entendront) :\n\nExemple : "Merci d\'appeler. Appuyez sur 1 pour le support, sur 2 pour les ventes, ou restez en ligne."',
    ivrGreetingSet: (greeting) => `✅ Message d'accueil du SVI mis à jour !\n\n"${greeting}"`,
    ivrAddOption: 'Entrez la touche et l\'action dans ce format :\n\n<code>TOUCHE ACTION DESTINATION</code>\n\nExemples :\n• <code>1 forward +14155551234</code>\n• <code>2 voicemail</code>\n• <code>3 message Nous vous rappellerons</code>\n• <code>0 forward +14155559999</code>',
    ivrOptionAdded: (key, action, destination) => `✅ Option SVI ajoutée !\n\nAppuyez <b>${key}</b> → ${action === 'forward' ? '📲 Transférer vers ' + formatPhone(destination) : action === 'voicemail' ? '🎙️ Messagerie vocale' : '🔊 ' + destination}`,
    ivrOptionRemoved: (key) => `✅ Option SVI pour la touche <b>${key}</b> supprimée.`,
    ivrInvalidFormat: '❌ Format invalide. Utilisez :\n<code>TOUCHE ACTION DESTINATION</code>\n\nExemple : <code>1 forward +14155551234</code>',
    ivrAnalyticsReport: (number, data, labels) => {
      let text = `📊 <b>Analytiques SVI</b> pour <b>${formatPhone(number)}</b>\n(30 derniers jours)\n\n`
      text += `📞 Total appels SVI : <b>${data.totalCalls}</b>\n`
      const _labelFor = (d) => (labels && labels[d]) ? ` <i>(${escapeHtml(labels[d])})</i>` : ''
      if (data.topOption) text += `🏆 Plus pressée : Touche <b>${escapeHtml(data.topOption.digit)}</b>${_labelFor(data.topOption.digit)} (${data.topOption.count} fois, ${data.topOption.percent}%)\n`
      text += '\n'
      if (data.optionBreakdown.length > 0) {
        text += '📋 <b>Répartition :</b>\n'
        data.optionBreakdown.forEach(o => {
          const bar = '█'.repeat(Math.max(1, Math.round(o.percent / 10))) + '░'.repeat(Math.max(0, 10 - Math.round(o.percent / 10)))
          text += `  Touche <b>${escapeHtml(o.digit)}</b>${_labelFor(o.digit)} : ${bar} ${o.count} (${o.percent}%)\n`
        })
        text += '\n'
      }
      if (data.recentCalls.length > 0) {
        text += '📱 <b>Appels SVI Récents :</b>\n'
        data.recentCalls.forEach(c => {
          text += `  ${formatPhone(c.from)} → Touche <b>${escapeHtml(c.digit)}</b>${_labelFor(c.digit)} (${escapeHtml(c.action)}) ${shortDate(c.time)}\n`
        })
      }
      if (data.totalCalls === 0) text += '\nAucun appel SVI enregistré.'
      return text
    },
    // Recording
    recordingMenu: (number, config) => {
      const enabled = config?.recording === true
      return `🔴 <b>Enregistrement d'Appels</b> pour <b>${formatPhone(number)}</b>\n\nStatut : ${enabled ? '✅ Activé' : '❌ Désactivé'}\n\nLorsqu'il est activé, tous les appels entrants et sortants sont automatiquement enregistrés. Les enregistrements sont envoyés sur votre chat Telegram.`
    },
    recordingEnabled: (number) => `✅ Enregistrement d'appels activé pour ${formatPhone(number)} !\n\nTous les appels seront enregistrés et envoyés sur ce chat.`,
    recordingDisabled: (number) => `✅ Enregistrement d'appels désactivé pour ${formatPhone(number)}.`,
    // SMS Inbox
    smsInboxHeader: (number, total) => `📨 <b>Boîte SMS</b> pour <b>${formatPhone(number)}</b>\n\n${total === 0 ? 'Aucun message reçu.' : `${total} message${total > 1 ? 's' : ''} reçu${total > 1 ? 's' : ''} :`}`,
    smsInboxEntry: (i, from, name, body, time) => {
      const nameDisplay = name && name !== 'None' ? ` (${name})` : ''
      const bodyPreview = body.length > 80 ? body.substring(0, 80) + '...' : body
      return `\n<b>${i}.</b> ${formatPhone(from)}${nameDisplay}\n   💬 "${bodyPreview}"\n   🕐 ${time}\n`
    },
    smsInboxEmpty: 'Aucun SMS entrant reçu pour ce numéro.\n\n<i>Quand quelqu\'un envoie un SMS à votre numéro, les messages apparaîtront ici.</i>',
    smsInboxFooter: (page, totalPages) => totalPages > 1 ? `\n📄 Page ${page}/${totalPages}` : '',
    btnUploadAudio: '📎 Uploader Audio',
    btnConfirm: '✅ Confirmer',
    btnChangeVoice: '🎤 Changer la Voix',
    btnTransferReport: '🔗 Transfert + Rapport',
    btnReportOnly: '📊 Rapport Seul',
    btnStopCampaign: '🛑 Arrêter la Campagne',
    btnShowStatus: '📊 Afficher le Statut',
    btnUploadNewAudio: '📎 Uploader Nouveau',
    btnBack: '↩️ Retour',
    testMyNumber: {
      placing: (phone) => `📞 Appel vers <code>${phone}</code> depuis une ligne de test ${(process.env.CHAT_BOT_BRAND || 'Nomadly')}… décrochez sur votre softphone et appuyez sur <b>1</b> quand ça sonne (vous avez ~12 secondes après décrochage).\n\nLe résultat apparaîtra ici dans les 60 secondes.`,
      successDtmf: (phone) => `✅ <b>Votre appareil SIP a répondu</b> — les appels vers <code>${phone}</code> fonctionnent de bout en bout. Le destinataire a répondu et une touche a été pressée.`,
      voicemail: (phone) => `⚠️ <b>Messagerie vocale / PBX a répondu</b> sur <code>${phone}</code>.\n\nCela signifie généralement qu'un PBX (3CX, FreePBX, Asterisk…) répond et bascule l'appel vers sa propre messagerie au lieu de faire sonner votre extension.\n\nSolution : ouvrez /sipguide pour la configuration SIP TRUNK, ou passez à un softphone monoligne (Linphone, Zoiper) pour une solution immédiate.`,
      answeredNoDtmf: (phone) => `⚠️ <b>Appel répondu, mais aucune touche pressée</b> sur <code>${phone}</code> dans les 12 secondes.\n\nSi vous n'avez pas décroché, votre softphone ne reçoit peut-être pas l'appel. Si vous avez décroché mais pas appuyé sur 1, réessayez. Si un PBX (3CX/FreePBX) est impliqué, consultez /sipguide pour la configuration SIP TRUNK.`,
      noAnswer: (phone) => `❌ <b>Pas de réponse</b> sur <code>${phone}</code>.\n\nAssurez-vous que votre softphone (Linphone / Zoiper / trunk 3CX) est enregistré et en ligne, puis relancez le test. Ouvrez /sipguide pour l'aide à la configuration.`,
      throttled: (max) => `⏳ Vous avez déjà effectué ${max} tests sur ce numéro dans les dernières 24 heures. Patientez avant de retester.`,
      inactive: (phone) => `❌ Le numéro <code>${phone}</code> n'est pas actif — le test est réservé aux numéros actifs.`,
      placeFailed: (err) => `❌ Impossible de passer l'appel de test : ${err}`,
    },
    testOutboundSip: {
      listening: (phone, sipUser) => `📤 <b>Test SIP sortant — écoute pendant 90s</b>\n\n📞 Numéro : <code>${phone}</code>\n🔑 Utilisateur SIP : <code>${sipUser}</code>\n\nDepuis votre softphone, composez <b>n'importe quel numéro</b> dans les 90 prochaines secondes — votre propre mobile est idéal.\n\n💡 L'appel sera intercepté en toute sécurité : <b>aucun débit du portefeuille</b>, <b>aucune branche PSTN</b> ne sera établie. Nous vérifions simplement que le chemin sortant de votre softphone atteint nos serveurs avec les bons identifiants SIP.\n\nLe résultat apparaîtra dès que votre appel arrivera.`,
      success: (phone, sipUser, provider, destination, elapsedSec) => `✅ <b>SIP sortant vérifié</b>\n\nVotre softphone a placé un appel sortant avec succès.\n\n📞 Numéro : <code>${phone}</code>\n🔑 Utilisateur SIP : <code>${sipUser}</code>\n🌐 Opérateur : <code>${provider}</code>\n📍 Vous avez composé : <code>${destination}</code>\n⏱️ Latence vers nos serveurs : ${elapsedSec}s\n\n💡 L'appel a été intercepté — aucun débit, aucune branche PSTN. Votre chemin SIP sortant fonctionne de bout en bout.`,
      timeout: (phone) => `❌ <b>Aucun appel SIP sortant détecté</b> sur <code>${phone}</code> en 90 secondes.\n\nCauses probables :\n• Softphone non enregistré — vérifiez le voyant d'enregistrement dans Linphone/Zoiper\n• Mauvais identifiants SIP — vérifiez nom d'utilisateur + mot de passe via <b>🔑 Identifiants SIP</b>\n• Pare-feu bloquant le UDP 5060 / trafic SIP\n• PBX (3CX / FreePBX) mal configuré comme utilisateur/extension au lieu de SIP TRUNK — consultez /sipguide\n\nUne fois "Enregistré" visible dans votre softphone, relancez le test.`,
      throttled: (max) => `⏳ Vous avez déjà effectué ${max} tests SIP sortants sur ce numéro dans les dernières 24 heures. Réessayez plus tard.`,
      inactive: (phone) => `❌ Le numéro <code>${phone}</code> n'est pas actif — le test SIP sortant est réservé aux numéros actifs.`,
      noSipConfigured: (phone) => `❌ Aucun identifiant SIP sur <code>${phone}</code>. Configurez d'abord SIP via <b>🔑 Identifiants SIP</b>, puis réessayez.`,
    },
  },
  zh: {
    hubWelcome: `📞 <b>Cloud IVR</b> <i>by ${process.env.BRAND_PHONE_NAME || 'Speechcue'}</i>

为数字游民、创业者、小型企业、远程团队和销售团队打造。

${CLOUD_COUNTRY_COUNT} 个国家的虚拟号码 · 大多数可在几分钟内启用

📞 来电转接 · 💬 短信到 Telegram · 🌐 浏览器通话 · 🤖 IVR · 🔗 SIP

套餐起价 <b>$${PHONE_STARTER_PRICE}/月</b>，含来电分钟数和短信。

👉 点击 <b>🛒 选择套餐</b>，通过 4 个简单步骤获取套餐和号码。`,
    howItWorks: `📞 <b>Cloud IVR — 使用说明</b>

在 ${CLOUD_COUNTRY_COUNT} 个国家拥有您的虚拟号码。接听电话和短信、创建IVR菜单 — 全部通过Telegram管理。

<b>🚀 开始使用：</b>
1. 点击 <b>🛒 选择套餐</b> → 选择国家 → 选择号码
2. 从钱包支付（加密货币、银行或卡）
3. 大多数号码立即激活（部分国家需要先提交身份信息）

<b>📞 功能：</b>
• <b>来电转接</b> — 转到您的真实手机
• <b>短信到Telegram</b> — 在这里接收短信
• <b>浏览器通话</b> — 在 ${CALL_PAGE_URL} 拨打/接听（无需应用）
• <b>SIP软电话</b> — 使用任何SIP应用连接
• <b>📢 快速IVR呼叫</b> — 用自定义语音消息拨打号码
• <b>📞 批量IVR活动</b> — 一次拨打数百个号码
• <b>🤖 IVR自动应答</b> — "按1转销售，按2转支持"菜单
• <b>🎙️ 语音信箱</b> — 自定义问候语，发送到Telegram/Email

<b>💰 计费：</b>
• <b>来电</b> — 通过 SIP/浏览器接听的通话和收到的短信包含在套餐中
• <b>外呼</b> — 按分钟从钱包扣费
• 按月续费。可设置自动续费。

<b>📋 套餐：</b>
💡 <b>基础版 $${PHONE_STARTER_PRICE}/月</b> — ${plans.starter.minutes}分钟，转接、语音信箱、SIP、AI 接待员
🧩 <b>Plus版 $${PHONE_STANDARD_PRICE}/月</b> — ${plans.standard.minutes}分钟，+ 自动应答（IVR）、振铃组、通话录音、AI 摘要
⭐ <b>专业 $${PHONE_PRO_PRICE}/月</b> — ${plans.pro.minutes}分钟，+ 快速及批量IVR、AI 对话活动、OTP、定时
👑 <b>商务 $${PHONE_BUSINESS_PRICE}/月</b> — ${BUSINESS_MINUTES}分钟，+ 自定义来电显示、IVR重拨、短信触发器、加密通话、优先支持

🧪 免费试用SIP通话 — 点击 <b>🧪 免费测试 SIP</b>`,

    selectCountry: '📍 为您的新号码选择国家：',
    searching: '🔍 正在搜索可用号码...',
    noSearchResults: '❌ 没有可用号码。请尝试其他区域或国家。',
    noNumbers: '📱 您还没有电话号码。\n\n点击下方获取您的第一个虚拟号码。',
    ivrTrialUsed: (buyLabel) => `📢 <b>IVR 外呼</b>\n\n您已使用了免费试用通话。\n\n订阅 Cloud IVR 即可使用您自己的来电显示进行无限 IVR 通话！\n\n点击 <b>${buyLabel}</b> 开始。`,
    ivrTrialOffer: (callerId) => `📢 <b>IVR 外呼 — 免费试用</b>\n\n🎁 您有 <b>1 次免费试用通话！</b>\n📱 来电显示：<b>${callerId}</b>（共享）\n\n输入要拨打的电话号码（含国际区号）：\n<i>示例：+8613812345678</i>`,
    ivrSelectCallerId: '📢 <b>IVR 外呼</b>\n\n选择拨出号码（来电显示）：',
    ivrEnterNumber: (phone) => `📱 来电显示：<b>${phone}</b>\n\n输入要拨打的电话号码（含国际区号）：\n<i>示例：+8613812345678</i>`,
    ivrFoundCnam: (name) => `📋 查询结果：<b>${name}</b>`,
    ivrSelectCategory: (number) => `📞 目标：<b>${number}</b>\n\n选择 IVR 模板类别：`,
    ivrCustomScript: '✍️ <b>自定义脚本</b>\n\n输入您的 IVR 消息。使用 <b>[方括号]</b> 表示变量：\n\n<i>示例：您好 [姓名]。这里是 [公司]。一笔 $[金额] 的付款已扣除。按 1 争议。</i>\n\n输入您的脚本：',
    ivrEnterValue: (ph) => `输入 <b>[${ph}]</b> 的值：`,
    ivrValueSaved: (name, value, nextPh) => `✅ ${name}：<b>${value}</b>\n\n输入 <b>[${nextPh}]</b> 的值：`,
    ivrSelectVoiceProvider: '🎙 <b>选择语音引擎</b>\n\n选择您的 TTS 引擎：',
    ivrSelectVoice: '🎤 <b>选择语音</b>\n\n为 IVR 音频选择语音：',
    ivrGeneratingPreview: (voice) => `🎤 语音：<b>${voice}</b>\n\n⏳ 正在生成音频预览...`,
    ivrHoldMusicStatus: (on) => `🎵 等待音乐：<b>${on ? '开' : '关'}</b>\n${on ? '目标将听到"请稍候"+ 音乐。' : '目标听到标准回铃音。'}`,
    ivrConfirmPrompt: '点击 <b>✅ 确认</b> 继续，<b>🎤 更换语音</b>，或 <b>返回</b>。',
    ivrTemplatePreview: (icon, name, text, keys) => `📋 <b>${icon} ${name}</b>\n\n<i>"${text}"</i>\n\n🔘 活动按键：<b>${keys}</b>`,
    bulkCallNoPlan: (buyLabel) => `📞 <b>批量IVR活动</b>\n\n🔒 此功能需要 <b>Pro</b> 或更高套餐。\n\n请先获取 Cloud IVR 号码！\n\n点击 <b>${buyLabel}</b> 开始。`,
    bulkCallNoNumber: (buyLabel) => `📞 <b>批量IVR活动</b>\n\n您需要一个 ☎️ 支持批量 IVR 的号码。\n\n点击 <b>${buyLabel}</b> 并选择带有 ☎️ 标记的号码。`,
    bulkCallSelect: '📞 <b>批量呼叫活动</b>\n\n向多个线索发起自动 IVR 通话。\n\n☎️ = 支持批量 IVR 的号码\n\n📱 选择来电显示：',
    audioLibEmpty: '🎵 <b>音频库</b>\n\n您没有保存的音频文件。\n\n上传音频文件（MP3、WAV、OGG）用于 IVR 活动。',
    audioLibTitle: (list) => `🎵 <b>音频库</b>\n\n${list}\n\n上传新音频或删除现有音频：`,
    audioUploadPrompt: '🎵 <b>上传音频</b>\n\n发送音频文件（MP3、WAV、OGG）或语音消息。\n\n将保存到您的库中用于 IVR 活动。',
    audioSaved: (name) => `✅ 音频已保存：<b>${name}</b>\n\n现在可以在批量呼叫活动中使用！`,
    audioDeleted: (name) => `✅ 已删除：<b>${name}</b>`,
    audioNamePrompt: () => '✅ 收到音频！\n\n请命名：',
    audioNamePromptLib: (size) => `✅ 收到音频！（${size} KB）\n\n为您的库命名：`,
    audioLibEmptyShort: '🎵 <b>音频库</b>\n\n没有音频文件。上传一个开始。',
    vmRingPrompt: '电话应响铃多长时间后转到语音信箱？',
    enterValidUrl: '请输入有效的 URL，以 http:// 或 https:// 开头。',
    enterAddress: (countryName, addrText) => `✅ 已收到付款！\n\n📍 <b>${countryName}</b> 需要账单地址才能激活号码。\n地址 ${addrText || '必填'}。\n\n请输入您的地址：\n<code>街道, 城市, 国家</code>\n\n<i>示例：中山路123号, 上海, 中国</i>`,
    invalidAddress: '⚠️ 请至少输入：<code>街道, 城市, 国家</code>\n\n<i>示例：中山路123号, 上海, 中国</i>',
    bulkUploadLeads: (phone) => `📱 来电显示：<b>${phone}</b>\n\n📋 <b>上传线索</b>\n\n发送文件（.txt 或 .csv），每行一个号码。\n可选：<code>号码,姓名</code>\n\n或直接粘贴号码（每行一个）：`,
    bulkLeadsLoaded: (count, preview, more, errNote) => `✅ <b>已加载 ${count} 条线索！</b>\n\n${preview}${more}${errNote}\n\n🎵 <b>选择 IVR 音频</b>\n\n从库中选择、上传新文件或使用 TTS 生成：`,
    bulkTtsHint: '💡 要使用 TTS，请先通过 <b>📢 IVR 外呼</b> 生成音频，或上传预录音频。\n\n从库中选择或上传新文件：',
    bulkAudioSelected: (name) => `🎵 音频：<b>${name}</b>\n\n📋 <b>活动模式</b>\n\n🔗 <b>转接 + 报告</b> — 线索按 1 时桥接到您的 SIP/电话 + 报告\n📊 <b>仅报告</b> — 仅追踪 + 报告\n\n两种模式均报告完整结果。`,
    bulkAudioSavedMode: (name) => `✅ 已保存：<b>${name}</b>\n\n📋 <b>活动模式</b>\n\n🔗 <b>转接 + 报告</b> — 按 1 桥接到您的电话\n📊 <b>仅报告</b> — 仅追踪\n\n两种模式均报告完整结果。`,
    bulkTransferPrompt: '🔗 <b>转接模式</b>\n\n输入线索按 1 时转接到的号码：\n<i>（您的 SIP 号码或任何电话号码）</i>',
    bulkConcurrency: (transferTo) => `${transferTo ? `🔗 转接到：<b>${transferTo}</b>\n\n` : '📊 <b>仅报告</b> — 不转接。\n\n'}⚡ <b>并发设置</b>\n\n同时拨打多少通电话？（1-20）\n默认：<b>10</b>`,
    bulkRunning: '活动正在运行！您将看到进度更新。\n\n点击 <b>🛑 停止</b> 取消。',
    bulkCancelled: '🛑 <b>活动已取消。</b>\n\n进行中的通话将完成，不会发起新通话。',
    // ── 电话号码选择与管理 ──
    selectType: (country, types = ['local', 'toll_free']) => {
      const d = { local: '<b>📍 本地</b> — 带区号的地理号码', mobile: '<b>📱 手机</b> — 手机号段号码', national: '<b>🌐 全国</b> — 全国通用号码，无区号', toll_free: '<b>📞 免费</b> — 来电方免费，全国通用' }
      return `📱 选择 <b>${country}</b> 的号码类型：\n\n${types.map(t => d[t]).filter(Boolean).join('\n')}`
    },
    selectArea: '🏙️ 选择地区或输入区号：',
    enterAreaCode: '输入区号（如 415）：',
    showNumbers: (location, numbers) => {
      let text = `📞 <b>${location}</b> 的可用号码：\n\n`
      numbers.forEach((n, i) => {
        const caps = n._capabilities || n.capabilities || {}
        const voice = caps.voice === true || caps.voice === 'True'
        const sms = caps.sms === true || caps.sms === 'True'
        const fax = caps.fax === true || caps.fax === 'True'
        let capLabel = ''
        if (voice) capLabel += '📞'
        if (sms) capLabel += '💬'
        if (fax) capLabel += '📠'
        text += `${i + 1}️⃣  ${formatPhone(n.phone_number)} ${capLabel}\n`
      })
      text += '\n📞 = 语音  💬 = 短信  📠 = 传真\n点击号码进行选择。'
      return text
    },
    selectPlan: (number) => {
      let text = `✅ 已选择：<b>${formatPhone(number)}</b>\n\n📋 选择您的套餐：\n\n`
      if (PHONE_STARTER_ON) text += `<b>💡 基础版 — $${PHONE_STARTER_PRICE}/月</b>\n<i>👤 适合数字游民和旅行者</i>\n📞 ${plans.starter.minutes} 来电分钟 · ${SMS_BIT()}${plansI18n.zh.starter.features.join(' · ')}\n🛡️ <i>14天升级抵扣 — 14天内升级到专业版/商务版可享 25% 抵扣</i>\n➕ 可添加最多 ${SUB_NUMBER_LIMITS.starter} 个额外号码（每个 $${SUB_NUMBER_BASE_PRICE}/月起）\n\n`
      if (PHONE_STANDARD_ON) text += `<b>🧩 Plus版 — $${PHONE_STANDARD_PRICE}/月</b>\n<i>👤 适合创业者</i>\n📞 ${plans.standard.minutes} 来电分钟 · ${SMS_BIT()}${plansI18n.zh.standard.features.join(' · ')}\n\n`
      if (PHONE_PRO_ON) text += `<b>⭐ 专业版 — $${PHONE_PRO_PRICE}/月</b>\n<i>👤 适合小型企业和远程团队</i>\n📞 ${plans.pro.minutes} 来电分钟 · ${SMS_BIT()}${plansI18n.zh.pro.features.join(' · ')}\n<b>🎙 IVR / SIP：</b> ✅ <i>自动应答 + 快速IVR + 批量IVR + OTP</i>\n🛡️ <i>14天升级抵扣 — 14天内升级到商务版可享 25% 抵扣</i>\n➕ 可添加最多 ${SUB_NUMBER_LIMITS.pro} 个额外号码（每个 $${SUB_NUMBER_BASE_PRICE}/月起）\n\n`
      if (PHONE_BUSINESS_ON) text += `<b>👑 商务版 — $${PHONE_BUSINESS_PRICE}/月</b>\n<i>👤 适合销售和外联团队</i>\n📞 ${plans.business.minutes} 来电分钟 · ${SMS_BIT()}${plansI18n.zh.business.features.join(' · ')}\n<b>🎙 IVR / SIP：</b> ✅ <i>专业版 + IVR重拨 + 自定义OTP消息</i>\n➕ 可添加最多 ${SUB_NUMBER_LIMITS.business} 个额外号码（每个 $${SUB_NUMBER_BASE_PRICE}/月起）\n\n`
      text += `<i>📞 套餐分钟仅用于来电。\n💳 外呼通话和转发从钱包余额扣费。\n⚠️ 自动应答（IVR）从 Plus 版起 · 快速IVR、批量IVR、AI 对话活动和 OTP 从专业版起。</i>`
      return text
    },
    orderSummary: (number, country, plan, price) => {
      const planKey = (plan.name || '').toLowerCase()
      const ivrLine = ''
      const creditLine = planKey === 'starter'
        ? `\n<i>🛡️ 14 天升级抵扣 — 如果您在 14 天内升级，Basic 价格的 25% 将从 Pro/Business 费用中扣除</i>`
        : planKey === 'pro'
        ? `\n<i>🛡️ 14 天升级抵扣 — 如果您在 14 天内升级，Pro 价格的 25% 将从 Business 费用中扣除</i>`
        : ''
      return `🧾 <b>第 4 步，共 4 步 · 确认并付款</b>\n\n📞 <b>${formatPhone(number)}</b> · ${country}\n📦 <b>${plan.name}</b> — $${price}/月，按月续费\n✅ ${plan.minutes} 分钟来电 · ${plan.sms} SMS\n\n💰 今日应付：<b>$${price}</b>\n<i>拨出电话和呼叫转移费用从您的钱包中扣除。</i>${creditLine}${ivrLine}`
    },
    paymentPrompt: () => `选择支付方式：`,
    activated: (number, plan, price, sipUser, sipDomain, expiry) => `🎉 <b>您已上线！</b>

📞 号码：<b>${formatPhone(number)}</b>
📦 套餐：${plan}（$${price}/月）· 续费时间 ${expiry}
${/starter/i.test(String(plan)) ? `
💬 发送到此号码的短信将显示在此对话中。
📲 设置呼叫转移：📱 我的号码 → 呼叫转移
<i>需要 SIP 软电话或 IVR？随时升级至 Pro。</i>` : `
━━━ <b>SIP 登录信息</b> ━━━
🌐 服务器：${sipDomain}
👤 用户名：${sipUser}
🔑 密码：点击下方 <b>🔑 SIP 凭据</b> 查看
📡 端口：5060（UDP/TCP）· 5061（TLS）

━━━ <b>开始通话</b> ━━━
• 浏览器：<a href="${CALL_PAGE_URL}">${CALL_PAGE_URL.replace('https://', '')}</a> — 无需安装应用
• 软电话：安装 Zoiper 或 Linphone，输入上方 SIP 登录信息
• 自动拨号器：Ecsow、VICIdial 或任何 SIP 拨号器 — 使用同一 SIP 登录，此号码即为来电显示
• 短信：发送到此号码的短信将显示在此对话中
• 呼叫转移：📱 我的号码 → 呼叫转移`}`,
    myNumbersList: (numbers) => {
      let text = '📱 <b>您的 Cloud IVR 号码：</b>\n\n'
      const primaryNumbers = numbers.filter(n => !n.isSubNumber)
      const subNumbers = numbers.filter(n => n.isSubNumber)
      primaryNumbers.forEach((n, i) => {
        const status = n.status === 'active' ? '✅ 活跃' : n.status === 'suspended' ? '⚠️ 已暂停' : n.status === 'inactive_released' ? '🚫 不活跃 (已被运营商释放)' : '🗑️ 已删除'
        text += `${i + 1}️⃣  ${formatPhone(n.phoneNumber)}  ${status}\n`
        text += `    ${n.plan.charAt(0).toUpperCase() + n.plan.slice(1)} 套餐 · 续费 ${shortDate(n.expiresAt)}\n`
        if (n.provider === 'twilio' && !isTwilioEnabled() && (n.status === 'active' || n.status === 'suspended')) {
          text += `    🔧 <i>正在升级到我们的新通话网络 — 暂时暂停</i>\n`
        }
        if (n.status === 'inactive_released') {
          const hoursLeft = n._inactiveSince ? Math.max(0, 48 - Math.round((Date.now() - new Date(n._inactiveSince).getTime()) / 3600000)) : '?'
          text += `    <i>~${hoursLeft}小时后自动移除 · 如有错误请联系客服</i>\n`
        }
        const subs = subNumbers.filter(s => s.parentNumber === n.phoneNumber && (s.status === 'active' || s.status === 'suspended'))
        if (subs.length > 0) {
          subs.forEach(s => {
            const subStatus = s.status === 'active' ? '✅' : '⚠️'
            text += `    ├ ${formatPhone(s.phoneNumber)} ${subStatus} (附加 · $${s.planPrice}/月)\n`
          })
        }
        text += '\n'
      })
      return text
    },
    manageNumber: (n, subCount, subLimit, allNumbers) => {
      const pool = require('./plan-lifecycle.js').poolUsage(allNumbers && allNumbers.length ? allNumbers : [n], n)
      const minLimit = pool.minuteLimit === Infinity ? '无限' : pool.minuteLimit
      const smsLimit = pool.smsLimit === Infinity ? 0 : pool.smsLimit
      const minUsed = pool.minutesUsed
      const smsUsed = pool.smsUsed
      const minDisplay = minLimit === '无限' ? `${minUsed}（无限）` : `${minUsed} / ${minLimit}`
      const smsDisplay = `${smsUsed} / ${smsLimit}`
      const minWarning = minLimit !== '无限' && minUsed >= minLimit ? `\n💰 <b>超额计费中</b> — $${OVERAGE_RATE_MIN}/分钟（从钱包扣费）` : ''
      const smsWarning = smsUsed >= smsLimit ? `\n💰 <b>超额计费中</b> — $${OVERAGE_RATE_SMS}/条（从钱包扣费）` : ''
      const hasSms = n.capabilities?.sms !== false && n.features?.sms !== false
      const hasFax = n.capabilities?.fax === true
      const hasVoice = n.capabilities?.voice !== false
      let text = `⚙️ 管理：<b>${formatPhone(n.phoneNumber)}</b>`
      if (n.isSubNumber) text += ` <i>(附加号码)</i>`
      if (n.provider === 'twilio' && !isTwilioEnabled() && n.status !== 'inactive_released') {
        text += `\n\n🔧 <b>此号码正在升级</b>\n我们正在将其迁移到更可靠的新通话网络。通话和短信暂时暂停。无需任何操作 — 准备就绪后我们会通知您。有疑问？请点击 💬 Support。`
      }
      if (n.status === 'inactive_released') {
        const hoursLeft = n._inactiveSince ? Math.max(0, 48 - Math.round((Date.now() - new Date(n._inactiveSince).getTime()) / 3600000)) : '?'
        text += `\n\n🚫 <b>不活跃 — 已被运营商释放</b>\n此号码已被电信运营商停用，无法再拨打或接听电话。\n将在约 ${hoursLeft} 小时后自动移除。\n\n如有错误，请立即联系客服。`
        return text
      }
      if (n.isSubNumber) {
        text += `\n\n状态：${n.status === 'active' ? '✅ 活跃' : '⚠️ ' + n.status}\n附加号码 — $${n.planPrice}/月（在 ${n.plan.charAt(0).toUpperCase() + n.plan.slice(1)} 套餐下）`
      } else {
        text += `\n\n状态：${n.status === 'active' ? '✅ 活跃' : '⚠️ ' + n.status}\n套餐：${n.plan.charAt(0).toUpperCase() + n.plan.slice(1)}（$${n.planPrice}/月）`
      }
      if (n.isSubNumber && n.parentNumber) text += `\n🔗 主号码：${formatPhone(n.parentNumber)}`
      if (hasVoice) text += `\n📞 来电分钟：${minDisplay}${minWarning}`
      if (hasSms) text += `\n📩 套餐短信：${smsDisplay}（收到的短信 + 网页回复，与附加号码共享）${smsWarning}`
      if (hasFax) text += `\n📠 传真：已包含 — 来电传真转发到 Telegram`
      if (hasVoice) text += `\n💳 外呼通话从钱包扣费`
      const caps = []
      if (hasVoice) caps.push('语音')
      if (hasSms) caps.push('短信')
      if (hasFax) caps.push('传真')
      text += `\n📋 功能：${caps.join(' · ')}`
      if (!n.isSubNumber && subCount !== undefined && subLimit !== undefined) {
        text += `\n➕ 附加号码：${subCount} / ${subLimit}`
      }
      if (n.features?.ivr?.enabled && Object.keys(n.features.ivr.options || {}).length === 0) {
        text += `\n\n⚠️ <b>IVR 已启用但不完整</b> — 没有菜单选项。来电者将跳过菜单直接进入语音信箱。点击 <b>🤖 IVR / 自动应答</b> 添加选项。`
      }
      if (hasVoice) text += `\n\n🌐 <a href="${CALL_PAGE_URL}">在浏览器中拨打电话</a>`
      const lastChanged = formatRelativeTime(n.updatedAt, 'zh')
      if (lastChanged) text += `\n<i>🕒 上次修改：${lastChanged}</i>`
      return text
    },
    // ── 附加号码 ──
    subNumberLimitReached: (plan, limit) => `⚠️ 您已达到 <b>${plan}</b> 套餐的附加号码上限（${limit} 个）。\n\n升级到更高套餐以获取更多号码。`,
    subNumberOrderSummary: (number, country, parentNumber, price, parentPlan) => `📋 <b>附加号码订单</b>\n\n📞 新号码：${formatPhone(number)} · ${country}\n🔗 添加到：${formatPhone(parentNumber)}（${parentPlan} 套餐）\n💰 价格：<b>$${typeof price === 'number' ? price.toFixed(2) : price}/月</b>\n\n⚡ 共享主号码的通话分钟和短信\n🔑 独立 SIP 凭据`,
    subActivated: (number, parentNumber, price, sipUser, sipDomain, expiry) => `🎉 <b>附加号码已添加！</b>\n\n📞 号码：${formatPhone(number)}\n🔗 关联到：${formatPhone(parentNumber)}\n💰 价格：$${typeof price === 'number' ? price.toFixed(2) : price}/月\n📅 续费：${expiry}\n\n━━━ <b>SIP 凭据</b> ━━━\n🌐 服务器：${sipDomain}\n👤 用户名：${sipUser}\n🔑 密码：●●●●●●●●（使用 🔑 SIP 凭据 查看）\n📡 端口：5060 (UDP/TCP) | 5061 (TLS)\n\n━━━ <b>快速设置</b> ━━━\n• 浏览器：<a href="${CALL_PAGE_URL}">${CALL_PAGE_URL.replace('https://', '')}</a>\n• 软电话：使用 Zoiper/Ooma 配置 SIP\n• 分钟和短信与主号码共享`,
    adminSubPurchase: (name, number, parentNumber, price, paymentMethod) => `➕ <b>附加号码</b>\n👤 ${name}\n📞 ${maskPhone(number)} → ${maskPhone(parentNumber)}\n💰 $${price} · ${paymentMethod}`,
    adminSubPurchasePrivate: (name, number, parentNumber, price, paymentMethod) => `➕ <b>附加号码</b>\n👤 ${name}\n📞 新：${formatPhone(number)}\n🔗 主：${formatPhone(parentNumber)}\n💰 $${price}/月 · ${paymentMethod}`,
    
    // Sub-number flow messages
    subAddNumberHeader: (plan, parentNumber) => `➕ <b>添加号码到 ${plan.charAt(0).toUpperCase() + plan.slice(1)} 套餐</b>\n📞 主号码：${formatPhone(parentNumber)}\n\n🌍 选择新号码的国家：`,
    subNumbersAvailable: '📱 <b>附加号码 — 可用</b>',
    subNumberArea: (area) => `📱 <b>附加号码 — 区域 ${area}</b>`,
    subNumberSelected: (location) => `📱 <b>附加号码 — ${location}</b>`,
    bulkIvrSupport: '☎️ = 支持批量IVR',
    tapToSelect: '点击选择：',
    
    // 呼叫转移
    forwardingStatus: (number, config, walletBal) => {
      const status = config?.enabled ? '✅ 已启用' : '❌ 已关闭'
      let text = `📞 <b>呼叫转移</b> — ${formatPhone(number)}\n\n状态：${status}`
      if (config?.enabled) {
        text += `\n📲 ${formatPhone(config.forwardTo)} · ${config.mode}`
        text += `\n🎵 等待音乐：${config.holdMusic ? '开' : '关'}`
        text += `\n🔁 备用号码：${(config.backups || []).length ? config.backups.map(formatPhone).join('、') : '无'}`
      }
      const rate = config?.forwardTo && config.forwardTo.startsWith('+1') ? OVERAGE_RATE_MIN : CALL_FORWARDING_RATE_MIN
      text += `\n💳 从钱包扣费 $${rate}/分钟`
      if (walletBal !== undefined) text += ` · 💳 $${walletBal.toFixed(2)}`
      return text
    },
    enterForwardNumber: (walletBal) => {
      let text = `输入带国家代码的转发号码（如 +14155551234）\n💰 费率：<b>$${CALL_FORWARDING_RATE_MIN}/分钟</b>`
      if (walletBal !== undefined) {
        text += ` · 💳 $${walletBal.toFixed(2)}`
        if (walletBal < CALL_FORWARDING_RATE_MIN) text += `\n⚠️ 请先通过 👛 钱包 充值 <b>$25</b>。`
      }
      return text
    },
    forwardingUpdated: (number, forwardTo, mode, walletBal) => {
      let text = `✅ <b>转发已启用</b>\n\n📞 ${formatPhone(number)} → ${formatPhone(forwardTo)}\n📋 ${mode} · $${CALL_FORWARDING_RATE_MIN}/分钟`
      if (walletBal !== undefined) {
        const estMin = Math.floor(walletBal / CALL_FORWARDING_RATE_MIN)
        text += `\n💳 $${walletBal.toFixed(2)}（约 ${estMin} 分钟）`
        if (walletBal < 25) text += `\n💡 充值到 <b>$25</b> 以确保不间断转发。`
      }
      return text
    },
    forwardingBlocked: (number) => `🚫 <b>已阻止</b> — ${formatPhone(number)} 是高级目的地。\n点击 💬 <b>获取支持</b> 申请开通。`,
    forwardingNotRoutable: (number) => `⚠️ ${formatPhone(number)} 无法路由。请检查号码或点击 💬 <b>获取支持</b>。`,
    forwardingInsufficientBalance: (walletBal) => `🚫 <b>余额不足</b>\n\n💳 $${(walletBal || 0).toFixed(2)} · 需要 $${CALL_FORWARDING_RATE_MIN}/分钟\n\n👉 通过 👛 钱包 充值 <b>$25</b> 以启用转发。`,
    forwardingDisabled: (number) => `✅ 已关闭 ${formatPhone(number)} 的呼叫转移。`,
    // 短信设置
    smsSettingsMenu: (number, config, plan) => {
      const tg = config?.toTelegram ? '✅ 开' : '❌ 关'
      const em = config?.toEmail ? '✅ ' + config.toEmail : '❌ 关'
      const wh = config?.webhookUrl ? '✅ 已设置' : '❌ 未设置'
      const canEmail = canAccessFeature(plan, 'smsToEmail')
      const canWebhook = canAccessFeature(plan, 'smsWebhook')
      const planName = plan ? plan.charAt(0).toUpperCase() + plan.slice(1) : '未知'
      return `📩 <b>来电短信设置</b> — <b>${formatPhone(number)}</b>\n\n📌 短信为 <b>仅接收</b> — 您可以接收短信但不能发送。\n\n📲 转发到 Telegram：${tg}\n📧 转发到邮箱：${canEmail ? em : `🔒 需要 Pro 或更高套餐（当前：${planName}）`}\n🔗 Webhook URL：${canWebhook ? wh : `🔒 需要 Pro 或更高套餐（当前：${planName}）`}`
    },
    smsToggled: (channel, state) => `${channel} 现在 ${state ? '✅ 已开启' : '❌ 已关闭'}`,
    // 传真设置
    faxSettingsMenu: (number, config, provider) => {
      const tg = config?.toTelegram !== false ? '✅ 开' : '❌ 关'
      if (provider === 'twilio') {
        return `📠 <b>传真设置</b> — <b>${formatPhone(number)}</b>\n\n⚠️ <b>此号码类型不支持传真。</b>\n该号码的服务商已停止传真服务。此号码无法接收传真。\n\n如需使用传真，请购买支持传真的号码。`
      }
      return `📠 <b>传真设置</b> — <b>${formatPhone(number)}</b>\n\n来电传真以 PDF 格式接收并转发到此 Telegram 聊天。\n\n📲 转发到 Telegram：${tg}`
    },
    faxToggled: (state) => `📠 传真转发到 Telegram 现在 ${state ? '✅ 已开启' : '❌ 已关闭'}`,
    faxReceived: (from, to, pages) => `📠 <b>收到传真</b>\n发件人：${from}\n收件人：${formatPhone(to)}${pages ? `\n页数：${pages}` : ''}`,
    faxFailed: (from, to, reason) => `📠 <b>传真失败</b>\n发件人：${from}\n收件人：${formatPhone(to)}\n原因：${reason || '未知'}`,
    enterEmail: '输入用于转发短信的电子邮件地址：',
    emailSet: (email) => `✅ 短信转发到邮箱已启用！\n所有来电短信也将发送到 <b>${email}</b>。`,
    enterWebhook: '输入您的 Webhook URL（来电短信将以 JSON 格式 POST）：',
    webhookSet: (url) => `✅ Webhook URL 已配置！\n短信将 POST 到：${url}`,
    // 语音信箱
    voicemailMenu: (number, config) => {
      if (!config?.enabled) {
        return `🎙️ <b>${formatPhone(number)}</b> 的语音信箱\n\n状态：❌ 已关闭\n\n启用后，未接来电将听到问候语，来电者可以留言。`
      }
      const tg = config.forwardToTelegram ? '✅ 开' : '❌ 关'
      const em = config.forwardToEmail ? '✅ ' + config.forwardToEmail : '❌ 关'
      let greetInfo = ''
      if (config.greetingType === 'custom' && config.customAudioGreetingUrl) {
        greetInfo = '🎤 自定义音频'
      } else if (config.greetingType === 'custom' && config.customGreetingText) {
        greetInfo = `📝 自定义："${config.customGreetingText}"`
      } else {
        greetInfo = '🔊 默认："您已接通 ' + formatPhone(number) + '。请在提示音后留言。"'
      }
      return `🎙️ <b>${formatPhone(number)}</b> 的语音信箱\n\n状态：✅ 已启用\n🎤 问候语：${greetInfo}\n\n📲 发送到 Telegram：${tg}\n📧 发送到邮箱：${em}\n⏰ 响铃时间：${config.ringTimeout || 25}秒`
    },
    voicemailEnabled: (number) => `✅ 已为 ${formatPhone(number)} 启用语音信箱！\n录音将发送到此 Telegram 聊天。`,
    voicemailDisabled: (number) => `✅ 已为 ${formatPhone(number)} 关闭语音信箱。`,
    vmGreetingMenu: (number, vm) => {
      let current = ''
      if (vm?.greetingType === 'custom' && vm?.customAudioGreetingUrl) {
        current = '🎤 自定义音频\n📎 已上传音频文件'
      } else if (vm?.greetingType === 'custom' && vm?.customGreetingText) {
        current = `📝 自定义文本："${vm.customGreetingText}"`
      } else {
        current = `🔊 默认："您已接通 ${formatPhone(number)}。请在提示音后留言。"`
      }
      return `🔊 <b>语音信箱问候语</b> — <b>${formatPhone(number)}</b>\n\n当前：${current}\n\n请选择一个选项：`
    },
    vmSendAudioPrompt: '🎤 <b>自定义音频问候语</b>\n\n发送语音消息或音频文件作为语音信箱问候语。\n\n来电者将在到达语音信箱时听到此音频。\n\n<i>提示：录制专业问候语，如"您好，这里是[姓名]。我暂时无法接听。请在提示音后留言。"</i>',
    vmAudioSaved: '✅ 自定义音频问候语已保存！来电者现在将听到您上传的问候语。',
    vmDefaultRestored: '✅ 语音信箱问候语已恢复为默认。',
    vmTextGreetingPrompt: '输入自定义问候语文本（将通过文字转语音朗读）：',
    vmTextGreetingSet: (text) => `✅ 自定义文本问候语已保存！\n\n"${text}"`,
    // SIP
    sipCredentialsMsg: (number, username, domain) => `🔑 <b>${formatPhone(number)}</b> 的 SIP 凭据\n\n🌐 SIP 服务器：${domain}\n👤 用户名：<code>${username}</code>\n🔑 密码：●●●●●●●●\n📡 端口：5060 (UDP/TCP) · 5061 (TLS)\n🎵 编解码器：G.711μ, G.711a, Opus`,
    sipRevealed: (password) => `🔑 密码：<code>${password}</code>\n\n⚠️ 请立即保存 — 此消息将在 30 秒后删除。`,
    sipReset: (password) => `✅ SIP 密码已重置！\n\n🔑 新密码：<code>${password}</code>\n\n⚠️ 请立即保存。请在所有 SIP 设备上更新此密码。`,
    softphoneGuide: (domain) => `📖 <b>SIP 设置指南</b>

<b>🌐 浏览器（最简单）</b>
直接在浏览器中拨打和接听电话：
<a href="${CALL_PAGE_URL}">${CALL_PAGE_URL.replace('https://', '')}</a>
无需注册或安装应用。

<b>📱 软电话应用 — 推荐</b>
使用单线软电话（每个凭据对应一个设备）：
• <b>Linphone</b> — iOS / Android / Mac / Windows / Linux（免费）
• <b>Zoiper</b> — iOS / Android / 桌面（免费）
• <b>MicroSIP</b> — Windows（免费，轻量）
• <b>Bria Solo</b> — 付费，界面精美

<b>设置步骤</b>
1. 安装应用
2. 添加账户 → SIP / VoIP
3. 用户名 + 密码（来自 🔑 SIP 凭据）
4. 域名 / SIP 服务器：<code>${domain}</code>
5. 端口 5060 (UDP/TCP) 或 5061 (TLS) · DTMF：RFC 2833 · 编解码器：G.711μ
• STUN：请<b>关闭</b>（Zoiper：账户 → 网络设置 → STUN → 关闭）。Zoiper 报错“STUN server … (57)”即 STUN 处于开启状态。若应用必须填写：<code>${domain}</code> 端口 3478
6. 保存并拨打测试电话

⚠️ <b>使用 3CX、FreePBX、Asterisk 或其他 PBX？</b>
不要将 SIP 凭据添加为"用户/分机"——PBX 会接听呼叫并直接转入其语音信箱（您会听到 "Record your message and press pound, or press star to contact the operator"，按星号后听到 "transfer failed"）。请将其配置为 <b>SIP 中继 (SIP TRUNK)</b>：

<b>3CX 示例</b>
1. SIP Trunks → Add SIP Trunk → "Generic SIP Trunk"
2. Main Trunk No.：您的 ${(process.env.CHAT_BOT_BRAND || 'Nomadly')} 号码（如 <code>+18882437690</code>）
3. Registrar / 服务器 / Outbound Proxy：<code>${domain}</code> · 端口 <code>5060</code>
4. 认证：<b>Register/Account based</b>
   Username + Auth ID：您的 SIP 用户名
   密码：您的 SIP 密码
5. 保存 → Inbound Rules → New Inbound Rule → <b>路由到您的分机</b>（而非语音信箱）
6. Outbound Rules → 将分机路由通过此中继
7. 应用并重新加载——拨打测试电话

🧪 <b>免费测试通话：</b>
在此发送 /testsip 获取测试码。

❓ 仍有问题？点击 💬 支持，我们会帮助您。`,
    // 续费
    renewMenu: (number, plan, price, expiry, autoRenewOn) => `🔄 <b>${formatPhone(number)}</b> 的套餐\n\n当前套餐：${plan} — $${price}/月\n续费日期：${shortDate(expiry)}\n自动续费：${autoRenewOn ? '✅ 已开启' : '❌ 已关闭'}`,
    // 删除
    releaseConfirm: (number) => `🗑️ <b>删除 ${formatPhone(number)}？</b>\n\n⚠️ <b>此操作不可撤销。</b>\n\n• 号码将被永久删除\n• 月度套餐立即取消\n• 所有设置（转发、语音信箱、SIP）将被移除\n• 剩余天数不予退款\n\n确定要删除吗？`,
    releaseConfirmDigits: (digits) => `⚠️ <b>最终确认</b>\n\n输入号码的最后 4 位以永久删除：<b>${digits}</b>`,
    released: (number) => `✅ ${formatPhone(number)} 已被永久删除。\n\n套餐已取消。所有设置已移除。`,
    // 实时事件
    inboundSms: (to, from, body, time) => `📩 <b>收到短信</b>\n\n📞 收件人：${formatPhone(to)}\n👤 发件人：${formatPhone(from)}\n🕐 ${time}\n\n💬 "${body}"`,
    missedCall: (to, from, time) => `📞 <b>未接来电</b>\n\n📞 被叫：${formatPhone(to)}\n👤 主叫：${formatPhone(from)}\n🕐 ${time}`,
    callForwarded: (to, from, forwardedTo, duration, time) => `📞 <b>已转接来电</b>\n\n📞 被叫：${formatPhone(to)}\n👤 主叫：${formatPhone(from)}\n📲 转接到：${formatPhone(forwardedTo)}\n⏱️ 时长：${formatDuration(duration)}\n🕐 ${time}`,
    newVoicemail: (to, from, duration, time) => `🎙️ <b>新语音留言</b>\n\n📞 被叫：${formatPhone(to)}\n👤 主叫：${formatPhone(from)}\n⏱️ 时长：${formatDuration(duration)}\n🕐 ${time}`,
    // 到期提醒
    expiryReminder: (number, days, plan, price, balance) => `🔔 <b>续费提醒</b>\n\n您的 Cloud IVR 号码 ${formatPhone(number)}（${plan} 套餐）将在 <b>${days} 天</b>后到期。\n\n钱包余额：$${balance}\n套餐价格：$${price}/月${balance < price ? '\n\n⚠️ 余额不足。请充值。' : ''}`,
    autoRenewed: (number, plan, price, newExpiry, oldBal, newBal) => `✅ <b>自动续费成功</b>\n\n📞 ${formatPhone(number)}\n📦 套餐：${plan}（$${price}/月）\n📅 新到期日：${shortDate(newExpiry)}\n钱包：$${oldBal} → $${newBal}`,
    autoRenewFailed: (number, plan, price, balance) => `❌ <b>自动续费失败</b>\n\n📞 ${formatPhone(number)}\n📦 套餐：${plan}（$${price}/月）\n💰 钱包：$${balance}（需要 $${price}）\n\n⚠️ 您的号码已被暂停。请在 7 天内充值并续费。`,
    // IVR
    ivrMenu: (number, config) => {
      if (!config?.enabled) {
        return `🤖 <b>IVR / 自动应答</b> — <b>${formatPhone(number)}</b>\n\n状态：❌ 已关闭\n\n启用后，来电者将听到问候菜单并可按键到达相应目的地。`
      }
      const hasOptions = config.options && Object.keys(config.options).length > 0
      let text = `🤖 <b>IVR / 自动应答</b> — <b>${formatPhone(number)}</b>\n\n状态：${hasOptions ? '✅ 已启用' : '⚠️ 已启用（不完整）'}\n\n🎤 问候语："${escapeHtml(config.greeting || '默认')}"\n\n📋 <b>菜单选项：</b>\n`
      if (hasOptions) {
        Object.entries(config.options).forEach(([key, opt]) => {
          let desc
          if (opt.action === 'forward') desc = '📲 转接到 ' + formatPhone(opt.forwardTo)
          else if (opt.action === 'voicemail') desc = '🎙️ 语音信箱'
          else if (opt.action === 'submenu') {
            const subCount = Object.keys(opt.subMenu?.options || {}).length
            const lbl = opt.label && opt.label.trim() ? opt.label.trim() : `子菜单 ${key}`
            desc = `📂 <b>${escapeHtml(lbl)}</b> — 子菜单（${subCount} 个选项）`
          } else desc = '🔊 ' + escapeHtml(opt.message || '播放消息')
          text += `  按 <b>${escapeHtml(key)}</b> → ${desc}\n`
        })
      } else {
        text += '  ⚠️ <b>尚未添加任何选项 — IVR 不会运行。</b>\n  来电者将跳过菜单直接进入语音信箱（如果语音信箱已关闭，则听到"不可用"）。\n  请在下方点击 <b>➕ 添加选项</b> 至少添加一个（例如 <code>1 forward +14155551234</code>）。\n'
      }
      return text
    },
    ivrEnabled: (number) => `✅ 已为 ${formatPhone(number)} 启用 IVR / 自动应答！\n\n来电者将听到您的问候语并可按键导航。`,
    ivrDisabled: (number) => `✅ 已为 ${formatPhone(number)} 关闭 IVR / 自动应答。`,
    ivrSetGreeting: '输入 IVR 问候语（来电者将听到的内容）：\n\n示例："感谢来电。按 1 转支持，按 2 转销售，或继续等待。"',
    ivrGreetingSet: (greeting) => `✅ IVR 问候语已更新！\n\n"${greeting}"`,
    ivrAddOption: '输入按键和操作，格式如下：\n\n<code>按键 操作 目标</code>\n\n示例：\n• <code>1 forward +14155551234</code>\n• <code>2 voicemail</code>\n• <code>3 message 我们会回电给您</code>\n• <code>0 forward +14155559999</code>',
    ivrOptionAdded: (key, action, destination) => `✅ IVR 选项已添加！\n\n按 <b>${key}</b> → ${action === 'forward' ? '📲 转接到 ' + formatPhone(destination) : action === 'voicemail' ? '🎙️ 语音信箱' : '🔊 ' + destination}`,
    ivrOptionRemoved: (key) => `✅ 按键 <b>${key}</b> 的 IVR 选项已删除。`,
    ivrInvalidFormat: '❌ 格式无效。请使用：\n<code>按键 操作 目标</code>\n\n示例：<code>1 forward +14155551234</code>',
    ivrAnalyticsReport: (number, data, labels) => {
      let text = `📊 <b>IVR 分析</b> — <b>${formatPhone(number)}</b>\n（最近 30 天）\n\n`
      text += `📞 IVR 总来电：<b>${data.totalCalls}</b>\n`
      const _labelFor = (d) => (labels && labels[d]) ? ` <i>(${escapeHtml(labels[d])})</i>` : ''
      if (data.topOption) text += `🏆 最常按键：<b>${escapeHtml(data.topOption.digit)}</b>${_labelFor(data.topOption.digit)}（${data.topOption.count} 次，${data.topOption.percent}%）\n`
      text += '\n'
      if (data.optionBreakdown.length > 0) {
        text += '📋 <b>选项分布：</b>\n'
        data.optionBreakdown.forEach(o => {
          const bar = '█'.repeat(Math.max(1, Math.round(o.percent / 10))) + '░'.repeat(Math.max(0, 10 - Math.round(o.percent / 10)))
          text += `  按键 <b>${escapeHtml(o.digit)}</b>${_labelFor(o.digit)}：${bar} ${o.count}（${o.percent}%）\n`
        })
        text += '\n'
      }
      if (data.recentCalls.length > 0) {
        text += '📱 <b>最近 IVR 来电：</b>\n'
        data.recentCalls.forEach(c => {
          text += `  ${formatPhone(c.from)} → 按键 <b>${escapeHtml(c.digit)}</b>${_labelFor(c.digit)}（${escapeHtml(c.action)}）${shortDate(c.time)}\n`
        })
      }
      if (data.totalCalls === 0) text += '\n暂无 IVR 通话记录。'
      return text
    },
    // 录音
    recordingMenu: (number, config) => {
      const enabled = config?.recording === true
      return `🔴 <b>通话录音</b> — <b>${formatPhone(number)}</b>\n\n状态：${enabled ? '✅ 已启用' : '❌ 已关闭'}\n\n启用后，所有来电和去电将自动录音。录音将发送到您的 Telegram 聊天。`
    },
    recordingEnabled: (number) => `✅ 已为 ${formatPhone(number)} 启用通话录音！\n\n所有通话将被录音并发送到此聊天。`,
    recordingDisabled: (number) => `✅ 已为 ${formatPhone(number)} 关闭通话录音。`,
    // 短信收件箱
    smsInboxHeader: (number, total) => `📨 <b>短信收件箱</b> — <b>${formatPhone(number)}</b>\n\n${total === 0 ? '暂无收到的消息。' : `收到 ${total} 条消息：`}`,
    smsInboxEntry: (i, from, name, body, time) => {
      const nameDisplay = name && name !== 'None' ? `（${name}）` : ''
      const bodyPreview = body.length > 80 ? body.substring(0, 80) + '...' : body
      return `\n<b>${i}.</b> ${formatPhone(from)}${nameDisplay}\n   💬 "${bodyPreview}"\n   🕐 ${time}\n`
    },
    smsInboxEmpty: '此号码暂未收到来电短信。\n\n<i>当有人给您的号码发短信时，消息将显示在这里。</i>',
    smsInboxFooter: (page, totalPages) => totalPages > 1 ? `\n📄 第 ${page}/${totalPages} 页` : '',
    btnUploadAudio: '📎 上传音频',
    btnConfirm: '✅ 确认',
    btnChangeVoice: '🎤 更换语音',
    btnTransferReport: '🔗 转接 + 报告',
    btnReportOnly: '📊 仅报告',
    btnStopCampaign: '🛑 停止活动',
    btnShowStatus: '📊 显示状态',
    btnUploadNewAudio: '📎 上传新音频',
    btnBack: '↩️ 返回',
    testMyNumber: {
      placing: (phone) => `📞 正在从 ${(process.env.CHAT_BOT_BRAND || 'Nomadly')} 测试线路呼叫 <code>${phone}</code>… 请用您的软电话接听并在响铃时按 <b>1</b>（接听后约 12 秒内有效）。\n\n结果将在 60 秒内显示在这里。`,
      successDtmf: (phone) => `✅ <b>已接通您的 SIP 设备</b> — 拨往 <code>${phone}</code> 的来电端到端畅通。对方已接听并按键。`,
      voicemail: (phone) => `⚠️ <b>进入了语音信箱 / PBX 应答</b> <code>${phone}</code>。\n\n这通常表示 PBX（3CX、FreePBX、Asterisk 等）接管了来电并转到自己的语音信箱，而不是让您的分机振铃。\n\n解决方法：打开 /sipguide 查看 SIP TRUNK 配置指南，或切换到单线软电话（Linphone、Zoiper）即刻解决。`,
      answeredNoDtmf: (phone) => `⚠️ <b>来电已接听，但 12 秒内未按键</b> <code>${phone}</code>。\n\n如果您没接听，您的软电话可能未收到来电。如果您接听了但未按 1，请重试。如使用了 PBX（3CX/FreePBX），请参阅 /sipguide 进行 SIP TRUNK 配置。`,
      noAnswer: (phone) => `❌ <b>无人接听</b> <code>${phone}</code>。\n\n请确认您的软电话（Linphone / Zoiper / 3CX trunk）已注册并在线，然后重新测试。打开 /sipguide 查看配置帮助。`,
      throttled: (max) => `⏳ 24 小时内您已对该号码运行了 ${max} 次测试。请稍后再试。`,
      inactive: (phone) => `❌ 号码 <code>${phone}</code> 未激活 — 测试仅适用于已激活的号码。`,
      placeFailed: (err) => `❌ 无法发起测试呼叫：${err}`,
    },
    testOutboundSip: {
      listening: (phone, sipUser) => `📤 <b>SIP 外呼测试 — 监听 90 秒</b>\n\n📞 号码：<code>${phone}</code>\n🔑 SIP 用户：<code>${sipUser}</code>\n\n请在 90 秒内从您的软电话拨打<b>任意号码</b> — 拨打您自己的手机最理想。\n\n💡 该呼叫将被安全拦截：<b>不扣钱包余额</b>、<b>不建立 PSTN 线路</b>。我们仅验证您软电话的外呼路径是否能以正确的 SIP 凭据到达我们的服务器。\n\n一旦您的呼叫到达，结果将显示在此处。`,
      success: (phone, sipUser, provider, destination, elapsedSec) => `✅ <b>SIP 外呼已验证</b>\n\n您的软电话成功发起了一次外呼。\n\n📞 号码：<code>${phone}</code>\n🔑 SIP 用户：<code>${sipUser}</code>\n🌐 运营商：<code>${provider}</code>\n📍 您拨打了：<code>${destination}</code>\n⏱️ 到我们服务器的延迟：${elapsedSec}秒\n\n💡 该呼叫被拦截 — 不扣余额，不建立 PSTN 线路。您的 SIP 外呼路径运行正常。`,
      timeout: (phone) => `❌ <b>90 秒内未检测到 SIP 外呼</b> <code>${phone}</code>。\n\n可能原因：\n• 软电话未注册 — 检查 Linphone/Zoiper 的注册/状态指示灯\n• SIP 凭据错误 — 通过 <b>🔑 SIP 凭据</b> 核对用户名和密码\n• 防火墙阻止 UDP 5060 / SIP 流量\n• PBX（3CX / FreePBX）配置为分机而非 SIP TRUNK — 请参阅 /sipguide\n\n在软电话显示"已注册"后，再次运行测试。`,
      throttled: (max) => `⏳ 24 小时内您已对该号码运行了 ${max} 次 SIP 外呼测试。请稍后再试。`,
      inactive: (phone) => `❌ 号码 <code>${phone}</code> 未激活 — SIP 外呼测试仅适用于已激活的号码。`,
      noSipConfigured: (phone) => `❌ <code>${phone}</code> 未配置 SIP 凭据。请先通过 <b>🔑 SIP 凭据</b> 设置 SIP，然后重试。`,
    },
  },
  hi: {
    hubWelcome: `📞 <b>Cloud IVR</b> <i>by ${process.env.BRAND_PHONE_NAME || 'Speechcue'}</i>

नोमैड, फ़ाउंडर, छोटे व्यवसाय, रिमोट टीम और सेल्स टीम के लिए बना।

${CLOUD_COUNTRY_COUNT} देशों में वर्चुअल नंबर · अधिकांश मिनटों में सक्रिय हो जाते हैं

📞 कॉल फ़ॉरवर्डिंग · 💬 SMS to Telegram · 🌐 ब्राउज़र कॉल · 🤖 IVR · 🔗 SIP

प्लान <b>$${PHONE_STARTER_PRICE}/mo</b> से शुरू, जिसमें इनकमिंग मिनट और SMS शामिल हैं।

👉 <b>🛒 प्लान लें</b> पर टैप करें और 4 आसान चरणों में अपना प्लान और नंबर पाएं।`,
    howItWorks: `📞 <b>Cloud IVR — कैसे काम करता है</b>

${CLOUD_COUNTRY_COUNT} देशों में अपना वर्चुअल फ़ोन नंबर। कॉल और SMS प्राप्त करें, IVR मेनू बनाएं — सब Telegram से।

<b>🚀 शुरू करें:</b>
1. <b>🛒 प्लान लें</b> दबाएं → देश चुनें → नंबर चुनें
2. वॉलेट से भुगतान करें (क्रिप्टो, बैंक या कार्ड)
3. ज़्यादातर नंबर तुरंत सक्रिय (कुछ देशों में पहले पहचान विवरण चाहिए)

<b>📞 क्या कर सकते हैं:</b>
• <b>कॉल फ़ॉरवर्ड</b> — अपने असली फ़ोन पर
• <b>SMS से Telegram</b> — यहीं मैसेज प्राप्त करें
• <b>ब्राउज़र कॉलिंग</b> — ${CALL_PAGE_URL} पर कॉल करें (कोई ऐप नहीं)
• <b>SIP सॉफ्टफोन</b> — किसी भी SIP ऐप से कनेक्ट
• <b>📢 त्वरित IVR कॉल</b> — कस्टम वॉइस मैसेज से कॉल करें
• <b>📞 बल्क IVR</b> — सैकड़ों नंबर एक साथ कॉल करें
• <b>🤖 IVR ऑटो-अटेंडेंट</b> — "1 दबाएं सेल्स, 2 दबाएं सपोर्ट" मेनू
• <b>🎙️ वॉइसमेल</b> — कस्टम ग्रीटिंग, Telegram/Email पर डिलीवरी

<b>💰 बिलिंग:</b>
• <b>इनबाउंड</b> — SIP/ब्राउज़र पर उठाई गई कॉल और प्राप्त SMS प्लान में शामिल
• <b>आउटबाउंड</b> — वॉलेट से प्रति मिनट चार्ज
• मासिक नवीनीकरण। ऑटो-रिन्यू उपलब्ध।

<b>📋 प्लान:</b>
💡 <b>बेसिक $${PHONE_STARTER_PRICE}/माह</b> — ${plans.starter.minutes} मिनट, फ़ॉरवर्डिंग, वॉइसमेल, SIP, AI रिसेप्शनिस्ट
🧩 <b>Plus $${PHONE_STANDARD_PRICE}/माह</b> — ${plans.standard.minutes} मिनट, + ऑटो-अटेंडेंट (IVR), रिंग ग्रुप, कॉल रिकॉर्डिंग, AI सारांश
⭐ <b>प्रो $${PHONE_PRO_PRICE}/माह</b> — ${plans.pro.minutes} मिनट, + त्वरित व बल्क IVR, AI बातचीत अभियान, OTP, शेड्यूलिंग
👑 <b>बिज़नेस $${PHONE_BUSINESS_PRICE}/माह</b> — ${BUSINESS_MINUTES} मिनट, + कस्टम कॉलर ID, IVR रीडायल, टेक्स्ट ट्रिगर, एन्क्रिप्टेड कॉल, प्राथमिकता समर्थन

🧪 मुफ्त SIP ट्राई करें — <b>🧪 SIP मुफ्त टेस्ट</b> दबाएं`,

    selectCountry: '📍 अपने नए नंबर के लिए देश चुनें:',
    searching: '🔍 उपलब्ध नंबर खोज रहे हैं...',
    noSearchResults: '❌ कोई नंबर उपलब्ध नहीं। कोई और क्षेत्र या देश आज़माएं।',
    noNumbers: '📱 आपके पास अभी तक कोई फ़ोन नंबर नहीं है।\n\nअपना पहला वर्चुअल नंबर पाने के लिए नीचे टैप करें।',
    ivrTrialUsed: (buyLabel) => `📢 <b>IVR आउटबाउंड कॉल</b>\n\nआपने अपना मुफ्त ट्रायल कॉल पहले ही उपयोग कर लिया है।\n\nCloud IVR की सदस्यता लें और अपनी Caller ID से असीमित IVR कॉल करें!\n\n<b>${buyLabel}</b> पर टैप करें।`,
    ivrTrialOffer: (callerId) => `📢 <b>IVR आउटबाउंड कॉल — मुफ्त ट्रायल</b>\n\n🎁 आपके पास <b>1 मुफ्त ट्रायल कॉल है!</b>\n📱 Caller ID: <b>${callerId}</b> (साझा)\n\nकॉल करने के लिए फ़ोन नंबर दर्ज करें (देश कोड के साथ):\n<i>उदाहरण: +919876543210</i>`,
    ivrSelectCallerId: '📢 <b>IVR आउटबाउंड कॉल</b>\n\nकॉल करने के लिए नंबर चुनें (Caller ID):',
    ivrEnterNumber: (phone) => `📱 Caller ID: <b>${phone}</b>\n\nकॉल करने के लिए फ़ोन नंबर दर्ज करें (देश कोड के साथ):\n<i>उदाहरण: +919876543210</i>`,
    ivrFoundCnam: (name) => `📋 मिला: <b>${name}</b>`,
    ivrSelectCategory: (number) => `📞 लक्ष्य: <b>${number}</b>\n\nIVR टेम्पलेट श्रेणी चुनें:`,
    ivrCustomScript: '✍️ <b>कस्टम स्क्रिप्ट</b>\n\nअपना IVR संदेश टाइप करें। वेरिएबल के लिए <b>[कोष्ठक]</b> का उपयोग करें:\n\n<i>उदाहरण: नमस्ते [नाम]। यह [कंपनी] है। $[राशि] का भुगतान चार्ज हुआ। विवाद के लिए 1 दबाएं।</i>\n\nअपनी स्क्रिप्ट टाइप करें:',
    ivrEnterValue: (ph) => `<b>[${ph}]</b> का मान दर्ज करें:`,
    ivrValueSaved: (name, value, nextPh) => `✅ ${name}: <b>${value}</b>\n\n<b>[${nextPh}]</b> का मान दर्ज करें:`,
    ivrSelectVoiceProvider: '🎙 <b>वॉइस प्रोवाइडर चुनें</b>\n\nTTS इंजन चुनें:',
    ivrSelectVoice: '🎤 <b>आवाज़ चुनें</b>\n\nIVR ऑडियो के लिए आवाज़ चुनें:',
    ivrGeneratingPreview: (voice) => `🎤 आवाज़: <b>${voice}</b>\n\n⏳ ऑडियो प्रीव्यू बनाया जा रहा है...`,
    ivrHoldMusicStatus: (on) => `🎵 होल्ड म्यूज़िक: <b>${on ? 'चालू' : 'बंद'}</b>\n${on ? 'लक्ष्य को "कृपया प्रतीक्षा करें" + संगीत सुनाई देगा।' : 'लक्ष्य को स्टैंडर्ड रिंगबैक सुनाई देगी।'}`,
    ivrConfirmPrompt: '<b>✅ पुष्टि करें</b> जारी रखने के लिए, <b>🎤 आवाज़ बदलें</b>, या <b>वापस</b>।',
    ivrTemplatePreview: (icon, name, text, keys) => `📋 <b>${icon} ${name}</b>\n\n<i>"${text}"</i>\n\n🔘 सक्रिय कुंजियाँ: <b>${keys}</b>`,
    bulkCallNoPlan: (buyLabel) => `📞 <b>बल्क IVR अभियान</b>\n\n🔒 इस सुविधा के लिए <b>Pro</b> या उससे ऊपर का प्लान चाहिए।\n\nपहले Cloud IVR नंबर लें!\n\n<b>${buyLabel}</b> पर टैप करें।`,
    bulkCallNoNumber: (buyLabel) => `📞 <b>बल्क IVR अभियान</b>\n\nआपको ☎️ बल्क IVR सक्षम नंबर चाहिए।\n\n<b>${buyLabel}</b> पर टैप करें और ☎️ बैज वाला नंबर चुनें।`,
    bulkCallSelect: '📞 <b>बल्क कॉल अभियान</b>\n\nएकाधिक लीड्स पर ऑटोमेटेड IVR कॉल लॉन्च करें।\n\n☎️ = बल्क IVR सक्षम नंबर\n\n📱 Caller ID चुनें:',
    audioLibEmpty: '🎵 <b>ऑडियो लाइब्रेरी</b>\n\nकोई ऑडियो फ़ाइल नहीं।\n\nIVR अभियानों के लिए ऑडियो फ़ाइल (MP3, WAV, OGG) अपलोड करें।',
    audioLibTitle: (list) => `🎵 <b>ऑडियो लाइब्रेरी</b>\n\n${list}\n\nनया अपलोड करें या मौजूदा हटाएं:`,
    audioUploadPrompt: '🎵 <b>ऑडियो अपलोड</b>\n\nमुझे ऑडियो फ़ाइल (MP3, WAV, OGG) या वॉइस मैसेज भेजें।\n\nIVR अभियानों के लिए आपकी लाइब्रेरी में सेव होगी।',
    audioSaved: (name) => `✅ ऑडियो सेव: <b>${name}</b>\n\nअब आप इसे बल्क कॉल अभियानों में उपयोग कर सकते हैं!`,
    audioDeleted: (name) => `✅ हटाया गया: <b>${name}</b>`,
    audioNamePrompt: () => '✅ ऑडियो प्राप्त!\n\nइसे एक नाम दें:',
    audioNamePromptLib: (size) => `✅ ऑडियो प्राप्त! (${size} KB)\n\nलाइब्रेरी के लिए नाम दें:`,
    audioLibEmptyShort: '🎵 <b>ऑडियो लाइब्रेरी</b>\n\nकोई ऑडियो नहीं। शुरू करने के लिए अपलोड करें।',
    vmRingPrompt: 'वॉइसमेल से पहले फ़ोन कितनी देर बजे?',
    enterValidUrl: 'कृपया http:// या https:// से शुरू होने वाला मान्य URL दर्ज करें।',
    enterAddress: (countryName, addrText) => `✅ भुगतान प्राप्त!\n\n📍 <b>${countryName}</b> में नंबर सक्रिय करने के लिए बिलिंग पता आवश्यक है।\nपता ${addrText || 'आवश्यक'}।\n\nकृपया अपना पता दर्ज करें:\n<code>सड़क, शहर, देश</code>\n\n<i>उदाहरण: 123 मुख्य सड़क, मुंबई, भारत</i>`,
    invalidAddress: '⚠️ कृपया कम से कम दर्ज करें: <code>सड़क, शहर, देश</code>\n\n<i>उदाहरण: 123 मुख्य सड़क, मुंबई, भारत</i>',
    bulkUploadLeads: (phone) => `📱 Caller ID: <b>${phone}</b>\n\n📋 <b>लीड्स अपलोड</b>\n\nएक फ़ाइल (.txt या .csv) भेजें, प्रति पंक्ति एक नंबर।\nवैकल्पिक: <code>नंबर,नाम</code>\n\nया सीधे नंबर पेस्ट करें (प्रति पंक्ति एक):`,
    bulkLeadsLoaded: (count, preview, more, errNote) => `✅ <b>${count} लीड्स लोड!</b>\n\n${preview}${more}${errNote}\n\n🎵 <b>IVR ऑडियो चुनें</b>\n\nलाइब्रेरी से चुनें, नया अपलोड करें, या TTS से बनाएं:`,
    bulkTtsHint: '💡 TTS उपयोग करने के लिए, पहले <b>📢 IVR आउटबाउंड कॉल</b> से ऑडियो बनाएं, या प्री-रिकॉर्डेड अपलोड करें।\n\nलाइब्रेरी से चुनें या अपलोड करें:',
    bulkAudioSelected: (name) => `🎵 ऑडियो: <b>${name}</b>\n\n📋 <b>अभियान मोड</b>\n\n🔗 <b>ट्रांसफर + रिपोर्ट</b> — लीड 1 दबाए तो SIP/फ़ोन पर ब्रिज + रिपोर्ट\n📊 <b>केवल रिपोर्ट</b> — ट्रैकिंग + रिपोर्ट\n\nदोनों मोड पूर्ण परिणाम रिपोर्ट करते हैं।`,
    bulkAudioSavedMode: (name) => `✅ सेव: <b>${name}</b>\n\n📋 <b>अभियान मोड</b>\n\n🔗 <b>ट्रांसफर + रिपोर्ट</b> — 1 दबाने पर आपके फ़ोन पर ब्रिज\n📊 <b>केवल रिपोर्ट</b> — ट्रैकिंग\n\nदोनों मोड रिपोर्ट करते हैं।`,
    bulkTransferPrompt: '🔗 <b>ट्रांसफर मोड</b>\n\nलीड 1 दबाए तो कॉल ट्रांसफर के लिए नंबर दर्ज करें:\n<i>(आपका SIP या कोई भी फ़ोन नंबर)</i>',
    bulkConcurrency: (transferTo) => `${transferTo ? `🔗 ट्रांसफर: <b>${transferTo}</b>\n\n` : '📊 <b>केवल रिपोर्ट</b> — कोई ट्रांसफर नहीं।\n\n'}⚡ <b>कॉनकरेंसी</b>\n\nएक साथ कितने कॉल? (1-20)\nडिफ़ॉल्ट: <b>10</b>`,
    bulkRunning: 'अभियान चल रहा है! आपको यहाँ अपडेट दिखेंगे।\n\n<b>🛑 रोकें</b> पर टैप करें।',
    bulkCancelled: '🛑 <b>अभियान रद्द।</b>\n\nसक्रिय कॉल पूरे होंगे, नए कॉल नहीं होंगे।',
    // ── फ़ोन नंबर चयन और प्रबंधन ──
    selectType: (country, types = ['local', 'toll_free']) => {
      const d = { local: '<b>📍 लोकल</b> — एरिया कोड वाला भौगोलिक नंबर', mobile: '<b>📱 मोबाइल</b> — मोबाइल रेंज का नंबर', national: '<b>🌐 नेशनल</b> — पूरे देश का नंबर, बिना एरिया कोड', toll_free: '<b>📞 टोल-फ्री</b> — कॉल करने वाले के लिए मुफ्त, राष्ट्रीय' }
      return `📱 <b>${country}</b> के लिए नंबर प्रकार चुनें:\n\n${types.map(t => d[t]).filter(Boolean).join('\n')}`
    },
    selectArea: '🏙️ क्षेत्र चुनें या अपना एरिया कोड दर्ज करें:',
    enterAreaCode: 'एरिया कोड दर्ज करें (जैसे 415):',
    showNumbers: (location, numbers) => {
      let text = `📞 <b>${location}</b> में उपलब्ध नंबर:\n\n`
      numbers.forEach((n, i) => {
        const caps = n._capabilities || n.capabilities || {}
        const voice = caps.voice === true || caps.voice === 'True'
        const sms = caps.sms === true || caps.sms === 'True'
        const fax = caps.fax === true || caps.fax === 'True'
        let capLabel = ''
        if (voice) capLabel += '📞'
        if (sms) capLabel += '💬'
        if (fax) capLabel += '📠'
        text += `${i + 1}️⃣  ${formatPhone(n.phone_number)} ${capLabel}\n`
      })
      text += '\n📞 = वॉइस  💬 = SMS  📠 = फैक्स\nचुनने के लिए नंबर पर टैप करें।'
      return text
    },
    selectPlan: (number) => {
      let text = `✅ चयनित: <b>${formatPhone(number)}</b>\n\n📋 अपना प्लान चुनें:\n\n`
      if (PHONE_STARTER_ON) text += `<b>💡 बेसिक — $${PHONE_STARTER_PRICE}/माह</b>\n<i>👤 नोमैड और यात्रियों के लिए बेहतरीन</i>\n📞 ${plans.starter.minutes} इनबाउंड मिनट · ${SMS_BIT()}${plansI18n.hi.starter.features.join(' · ')}\n🛡️ <i>14-दिन अपग्रेड क्रेडिट — 14 दिनों में प्रो/बिज़नेस पर अपग्रेड करें और 25% छूट पाएं</i>\n➕ ${SUB_NUMBER_LIMITS.starter} अतिरिक्त नंबर जोड़ें ($${SUB_NUMBER_BASE_PRICE}/माह प्रत्येक से)\n\n`
      if (PHONE_STANDARD_ON) text += `<b>🧩 Plus — $${PHONE_STANDARD_PRICE}/माह</b>\n<i>👤 फ़ाउंडर के लिए बेहतरीन</i>\n📞 ${plans.standard.minutes} इनकमिंग मिनट · ${SMS_BIT()}${plansI18n.hi.standard.features.join(' · ')}\n\n`
      if (PHONE_PRO_ON) text += `<b>⭐ प्रो — $${PHONE_PRO_PRICE}/माह</b>\n<i>👤 छोटे व्यवसाय और रिमोट टीम के लिए बेहतरीन</i>\n📞 ${plans.pro.minutes} इनबाउंड मिनट · ${SMS_BIT()}${plansI18n.hi.pro.features.join(' · ')}\n<b>🎙 IVR / SIP:</b> ✅ <i>ऑटो-अटेंडेंट + त्वरित IVR + बल्क IVR + OTP</i>\n🛡️ <i>14-दिन अपग्रेड क्रेडिट — 14 दिनों में बिज़नेस पर अपग्रेड करें और 25% छूट पाएं</i>\n➕ ${SUB_NUMBER_LIMITS.pro} अतिरिक्त नंबर जोड़ें ($${SUB_NUMBER_BASE_PRICE}/माह प्रत्येक से)\n\n`
      if (PHONE_BUSINESS_ON) text += `<b>👑 बिज़नेस — $${PHONE_BUSINESS_PRICE}/माह</b>\n<i>👤 सेल्स और आउटरीच टीम के लिए बेहतरीन</i>\n📞 ${plans.business.minutes} इनबाउंड मिनट · ${SMS_BIT()}${plansI18n.hi.business.features.join(' · ')}\n<b>🎙 IVR / SIP:</b> ✅ <i>प्रो + IVR रीडायल + कस्टम OTP संदेश</i>\n➕ ${SUB_NUMBER_LIMITS.business} अतिरिक्त नंबर जोड़ें ($${SUB_NUMBER_BASE_PRICE}/माह प्रत्येक से)\n\n`
      text += `<i>📞 प्लान मिनट केवल इनबाउंड कॉल के लिए हैं।\n💳 आउटबाउंड कॉल और फ़ॉरवर्डिंग वॉलेट से चार्ज होते हैं।\n⚠️ IVR मेनू Plus से · त्वरित IVR, बल्क IVR, AI बातचीत अभियान और OTP Pro से।</i>`
      return text
    },
    orderSummary: (number, country, plan, price) => {
      const planKey = (plan.name || '').toLowerCase()
      const ivrLine = ''
      const creditLine = planKey === 'starter'
        ? `\n<i>🛡️ 14-दिन का अपग्रेड क्रेडिट — यदि आप 14 दिनों के भीतर अपग्रेड करते हैं तो आपकी Basic कीमत का 25% Pro/Business पर मिलेगा</i>`
        : planKey === 'pro'
        ? `\n<i>🛡️ 14-दिन का अपग्रेड क्रेडिट — यदि आप 14 दिनों के भीतर अपग्रेड करते हैं तो आपकी Pro कीमत का 25% Business पर मिलेगा</i>`
        : ''
      return `🧾 <b>चरण 4 का 4 · समीक्षा करें और भुगतान करें</b>\n\n📞 <b>${formatPhone(number)}</b> · ${country}\n📦 <b>${plan.name}</b> — $${price}/माह, मासिक नवीनीकरण\n✅ ${plan.minutes} इनकमिंग मिनट · ${plan.sms} SMS\n\n💰 आज देय: <b>$${price}</b>\n<i>आउटगोइंग कॉल और कॉल फ़ॉरवर्डिंग आपके वॉलेट से भुगतान की जाती है।</i>${creditLine}${ivrLine}`
    },
    paymentPrompt: () => `भुगतान का तरीका चुनें:`,
    activated: (number, plan, price, sipUser, sipDomain, expiry) => `🎉 <b>आप लाइव हैं!</b>

📞 नंबर: <b>${formatPhone(number)}</b>
📦 प्लान: ${plan} ($${price}/माह) · नवीनीकरण ${expiry}
${/starter/i.test(String(plan)) ? `
💬 इस नंबर पर आए SMS इस चैट में दिखेंगे।
📲 कॉल फॉरवर्डिंग सेट करें: 📱 My Numbers → Call Forwarding
<i>SIP सॉफ्टफोन या IVR चाहिए? कभी भी Pro में अपग्रेड करें।</i>` : `
━━━ <b>SIP लॉगिन</b> ━━━
🌐 सर्वर: ${sipDomain}
👤 यूज़रनेम: ${sipUser}
🔑 पासवर्ड: नीचे <b>🔑 SIP Credentials</b> दबाएं और देखें
📡 पोर्ट: 5060 (UDP/TCP) · 5061 (TLS)

━━━ <b>कॉल शुरू करें</b> ━━━
• ब्राउज़र: <a href="${CALL_PAGE_URL}">${CALL_PAGE_URL.replace('https://', '')}</a> — कोई ऐप ज़रूरी नहीं
• सॉफ्टफोन: Zoiper या Linphone इंस्टॉल करें और ऊपर दिया SIP लॉगिन दर्ज करें
• ऑटो-डायलर: Ecsow, VICIdial या कोई भी SIP डायलर — वही SIP लॉगिन, यह नंबर आपकी कॉलर ID है
• SMS: इस नंबर पर आए SMS इस चैट में दिखेंगे
• फॉरवर्डिंग: 📱 My Numbers → Call Forwarding`}`,
    myNumbersList: (numbers) => {
      let text = '📱 <b>आपके Cloud IVR नंबर:</b>\n\n'
      const primaryNumbers = numbers.filter(n => !n.isSubNumber)
      const subNumbers = numbers.filter(n => n.isSubNumber)
      primaryNumbers.forEach((n, i) => {
        const status = n.status === 'active' ? '✅ सक्रिय' : n.status === 'suspended' ? '⚠️ निलंबित' : n.status === 'inactive_released' ? '🚫 निष्क्रिय (प्रदाता द्वारा जारी)' : '🗑️ हटाया गया'
        text += `${i + 1}️⃣  ${formatPhone(n.phoneNumber)}  ${status}\n`
        text += `    ${n.plan.charAt(0).toUpperCase() + n.plan.slice(1)} प्लान · नवीनीकरण ${shortDate(n.expiresAt)}\n`
        if (n.provider === 'twilio' && !isTwilioEnabled() && (n.status === 'active' || n.status === 'suspended')) {
          text += `    🔧 <i>हमारे नए कॉलिंग नेटवर्क पर अपग्रेड हो रहा है — अस्थायी रूप से रुका हुआ</i>\n`
        }
        if (n.status === 'inactive_released') {
          const hoursLeft = n._inactiveSince ? Math.max(0, 48 - Math.round((Date.now() - new Date(n._inactiveSince).getTime()) / 3600000)) : '?'
          text += `    <i>~${hoursLeft} घंटे में स्वतः हटाया जाएगा · त्रुटि होने पर सहायता से संपर्क करें</i>\n`
        }
        const subs = subNumbers.filter(s => s.parentNumber === n.phoneNumber && (s.status === 'active' || s.status === 'suspended'))
        if (subs.length > 0) {
          subs.forEach(s => {
            const subStatus = s.status === 'active' ? '✅' : '⚠️'
            text += `    ├ ${formatPhone(s.phoneNumber)} ${subStatus} (अतिरिक्त · $${s.planPrice}/माह)\n`
          })
        }
        text += '\n'
      })
      return text
    },
    manageNumber: (n, subCount, subLimit, allNumbers) => {
      const pool = require('./plan-lifecycle.js').poolUsage(allNumbers && allNumbers.length ? allNumbers : [n], n)
      const minLimit = pool.minuteLimit === Infinity ? 'असीमित' : pool.minuteLimit
      const smsLimit = pool.smsLimit === Infinity ? 0 : pool.smsLimit
      const minUsed = pool.minutesUsed
      const smsUsed = pool.smsUsed
      const minDisplay = minLimit === 'असीमित' ? `${minUsed} (असीमित)` : `${minUsed} / ${minLimit}`
      const smsDisplay = `${smsUsed} / ${smsLimit}`
      const minWarning = minLimit !== 'असीमित' && minUsed >= minLimit ? `\n💰 <b>अतिरिक्त शुल्क सक्रिय</b> — $${OVERAGE_RATE_MIN}/मिनट (वॉलेट से)` : ''
      const smsWarning = smsUsed >= smsLimit ? `\n💰 <b>अतिरिक्त शुल्क सक्रिय</b> — $${OVERAGE_RATE_SMS}/SMS (वॉलेट से)` : ''
      const hasSms = n.capabilities?.sms !== false && n.features?.sms !== false
      const hasFax = n.capabilities?.fax === true
      const hasVoice = n.capabilities?.voice !== false
      let text = `⚙️ प्रबंधन: <b>${formatPhone(n.phoneNumber)}</b>`
      if (n.isSubNumber) text += ` <i>(अतिरिक्त नंबर)</i>`
      if (n.provider === 'twilio' && !isTwilioEnabled() && n.status !== 'inactive_released') {
        text += `\n\n🔧 <b>यह नंबर अपग्रेड हो रहा है</b>\nहम इसे अपने नए, अधिक विश्वसनीय कॉलिंग नेटवर्क पर ले जा रहे हैं। कॉल और SMS कुछ समय के लिए रुके हुए हैं। कोई कार्रवाई आवश्यक नहीं — तैयार होने पर हम आपको सूचित करेंगे। सवाल? 💬 Support दबाएँ।`
      }
      if (n.status === 'inactive_released') {
        const hoursLeft = n._inactiveSince ? Math.max(0, 48 - Math.round((Date.now() - new Date(n._inactiveSince).getTime()) / 3600000)) : '?'
        text += `\n\n🚫 <b>निष्क्रिय — प्रदाता द्वारा जारी</b>\nयह नंबर टेलीकॉम प्रदाता द्वारा हटा दिया गया है और अब कॉल नहीं कर सकता।\nलगभग ${hoursLeft} घंटे में स्वतः हटाया जाएगा।\n\nगलती होने पर तुरंत सहायता से संपर्क करें।`
        return text
      }
      if (n.isSubNumber) {
        text += `\n\nस्थिति: ${n.status === 'active' ? '✅ सक्रिय' : '⚠️ ' + n.status}\nअतिरिक्त नंबर — $${n.planPrice}/माह (${n.plan.charAt(0).toUpperCase() + n.plan.slice(1)} प्लान के तहत)`
      } else {
        text += `\n\nस्थिति: ${n.status === 'active' ? '✅ सक्रिय' : '⚠️ ' + n.status}\nप्लान: ${n.plan.charAt(0).toUpperCase() + n.plan.slice(1)} ($${n.planPrice}/माह)`
      }
      if (n.isSubNumber && n.parentNumber) text += `\n🔗 मुख्य नंबर: ${formatPhone(n.parentNumber)}`
      if (hasVoice) text += `\n📞 इनबाउंड मिनट: ${minDisplay}${minWarning}`
      if (hasSms) text += `\n📩 प्लान SMS: ${smsDisplay} (प्राप्त + वेब जवाब, अतिरिक्त नंबरों के साथ साझा)${smsWarning}`
      if (hasFax) text += `\n📠 फैक्स: शामिल — इनबाउंड फैक्स Telegram पर फ़ॉरवर्ड`
      if (hasVoice) text += `\n💳 आउटबाउंड कॉल वॉलेट से चार्ज`
      const caps = []
      if (hasVoice) caps.push('वॉइस')
      if (hasSms) caps.push('SMS')
      if (hasFax) caps.push('फैक्स')
      text += `\n📋 क्षमताएँ: ${caps.join(' · ')}`
      if (!n.isSubNumber && subCount !== undefined && subLimit !== undefined) {
        text += `\n➕ अतिरिक्त नंबर: ${subCount} / ${subLimit}`
      }
      if (n.features?.ivr?.enabled && Object.keys(n.features.ivr.options || {}).length === 0) {
        text += `\n\n⚠️ <b>IVR सक्रिय है लेकिन अधूरा</b> — कोई मेनू विकल्प नहीं। कॉलर मेनू को छोड़कर सीधे वॉइसमेल पर चले जाएंगे। विकल्प जोड़ने के लिए <b>🤖 IVR / ऑटो-अटेंडेंट</b> पर टैप करें।`
      }
      if (hasVoice) text += `\n\n🌐 <a href="${CALL_PAGE_URL}">ब्राउज़र में कॉल करें</a>`
      const lastChanged = formatRelativeTime(n.updatedAt, 'hi')
      if (lastChanged) text += `\n<i>🕒 अंतिम बदलाव: ${lastChanged}</i>`
      return text
    },
    // ── अतिरिक्त नंबर ──
    subNumberLimitReached: (plan, limit) => `⚠️ आपने <b>${plan}</b> प्लान की अतिरिक्त नंबर सीमा (${limit} नंबर) पूरी कर ली है।\n\nअधिक नंबरों के लिए उच्च प्लान में अपग्रेड करें।`,
    subNumberOrderSummary: (number, country, parentNumber, price, parentPlan) => `📋 <b>अतिरिक्त नंबर ऑर्डर</b>\n\n📞 नया: ${formatPhone(number)} · ${country}\n🔗 जोड़ा गया: ${formatPhone(parentNumber)} (${parentPlan} प्लान)\n💰 मूल्य: <b>$${typeof price === 'number' ? price.toFixed(2) : price}/माह</b>\n\n⚡ मुख्य प्लान के मिनट और SMS साझा\n🔑 अपने SIP क्रेडेंशियल्स शामिल`,
    subActivated: (number, parentNumber, price, sipUser, sipDomain, expiry) => `🎉 <b>अतिरिक्त नंबर जोड़ा गया!</b>\n\n📞 नंबर: ${formatPhone(number)}\n🔗 जुड़ा हुआ: ${formatPhone(parentNumber)}\n💰 मूल्य: $${typeof price === 'number' ? price.toFixed(2) : price}/माह\n📅 नवीनीकरण: ${expiry}\n\n━━━ <b>SIP क्रेडेंशियल्स</b> ━━━\n🌐 सर्वर: ${sipDomain}\n👤 उपयोगकर्ता: ${sipUser}\n🔑 पासवर्ड: ●●●●●●●● (देखने के लिए 🔑 SIP क्रेडेंशियल्स उपयोग करें)\n📡 पोर्ट: 5060 (UDP/TCP) | 5061 (TLS)\n\n━━━ <b>त्वरित सेटअप</b> ━━━\n• ब्राउज़र: <a href="${CALL_PAGE_URL}">${CALL_PAGE_URL.replace('https://', '')}</a>\n• सॉफ्टफ़ोन: Zoiper/Ooma में SIP सेट करें\n• मिनट और SMS मुख्य नंबर के साथ साझा`,
    adminSubPurchase: (name, number, parentNumber, price, paymentMethod) => `➕ <b>अतिरिक्त नंबर</b>\n👤 ${name}\n📞 ${maskPhone(number)} → ${maskPhone(parentNumber)}\n💰 $${price} · ${paymentMethod}`,
    adminSubPurchasePrivate: (name, number, parentNumber, price, paymentMethod) => `➕ <b>अतिरिक्त नंबर</b>\n👤 ${name}\n📞 नया: ${formatPhone(number)}\n🔗 मुख्य: ${formatPhone(parentNumber)}\n💰 $${price}/माह · ${paymentMethod}`,
    
    // Sub-number flow messages
    subAddNumberHeader: (plan, parentNumber) => `➕ <b>${plan.charAt(0).toUpperCase() + plan.slice(1)} प्लान में नंबर जोड़ें</b>\n📞 मुख्य: ${formatPhone(parentNumber)}\n\n🌍 अपने नए नंबर के लिए देश चुनें:`,
    subNumbersAvailable: '📱 <b>अतिरिक्त नंबर — उपलब्ध</b>',
    subNumberArea: (area) => `📱 <b>अतिरिक्त नंबर — क्षेत्र ${area}</b>`,
    subNumberSelected: (location) => `📱 <b>अतिरिक्त नंबर — ${location}</b>`,
    bulkIvrSupport: '☎️ = बल्क IVR समर्थन',
    tapToSelect: 'चुनने के लिए टैप करें:',
    
    // कॉल फ़ॉरवर्डिंग
    forwardingStatus: (number, config, walletBal) => {
      const status = config?.enabled ? '✅ सक्रिय' : '❌ बंद'
      let text = `📞 <b>कॉल फ़ॉरवर्डिंग</b> — ${formatPhone(number)}\n\nस्थिति: ${status}`
      if (config?.enabled) {
        text += `\n📲 ${formatPhone(config.forwardTo)} · ${config.mode}`
        text += `\n🎵 होल्ड म्यूज़िक: ${config.holdMusic ? 'चालू' : 'बंद'}`
        text += `\n🔁 बैकअप नंबर: ${(config.backups || []).length ? config.backups.map(formatPhone).join(', ') : 'कोई नहीं'}`
      }
      const rate = config?.forwardTo && config.forwardTo.startsWith('+1') ? OVERAGE_RATE_MIN : CALL_FORWARDING_RATE_MIN
      text += `\n💳 वॉलेट से $${rate}/मिनट चार्ज`
      if (walletBal !== undefined) text += ` · 💳 $${walletBal.toFixed(2)}`
      return text
    },
    enterForwardNumber: (walletBal) => {
      let text = `देश कोड के साथ फ़ॉरवर्डिंग नंबर दर्ज करें (जैसे +14155551234)\n💰 दर: <b>$${CALL_FORWARDING_RATE_MIN}/मिनट</b>`
      if (walletBal !== undefined) {
        text += ` · 💳 $${walletBal.toFixed(2)}`
        if (walletBal < CALL_FORWARDING_RATE_MIN) text += `\n⚠️ पहले 👛 वॉलेट से <b>$25</b> रिचार्ज करें।`
      }
      return text
    },
    forwardingUpdated: (number, forwardTo, mode, walletBal) => {
      let text = `✅ <b>फ़ॉरवर्डिंग सक्रिय</b>\n\n📞 ${formatPhone(number)} → ${formatPhone(forwardTo)}\n📋 ${mode} · $${CALL_FORWARDING_RATE_MIN}/मिनट`
      if (walletBal !== undefined) {
        const estMin = Math.floor(walletBal / CALL_FORWARDING_RATE_MIN)
        text += `\n💳 $${walletBal.toFixed(2)} (~${estMin} मिनट)`
        if (walletBal < 25) text += `\n💡 निर्बाध फ़ॉरवर्डिंग के लिए <b>$25</b> तक रिचार्ज करें।`
      }
      return text
    },
    forwardingBlocked: (number) => `🚫 <b>अवरुद्ध</b> — ${formatPhone(number)} प्रीमियम गंतव्य है।\n💬 <b>सहायता प्राप्त करें</b> पर टैप करके सक्रियण का अनुरोध करें।`,
    forwardingNotRoutable: (number) => `⚠️ ${formatPhone(number)} रूट करने योग्य नहीं है। नंबर जाँचें या 💬 <b>सहायता प्राप्त करें</b> पर टैप करें।`,
    forwardingInsufficientBalance: (walletBal) => `🚫 <b>अपर्याप्त बैलेंस</b>\n\n💳 $${(walletBal || 0).toFixed(2)} · आवश्यक $${CALL_FORWARDING_RATE_MIN}/मिनट\n\n👉 फ़ॉरवर्डिंग सक्रिय करने के लिए 👛 वॉलेट से <b>$25</b> रिचार्ज करें।`,
    forwardingDisabled: (number) => `✅ ${formatPhone(number)} के लिए फ़ॉरवर्डिंग बंद।`,
    // SMS सेटिंग्स
    smsSettingsMenu: (number, config, plan) => {
      const tg = config?.toTelegram ? '✅ चालू' : '❌ बंद'
      const em = config?.toEmail ? '✅ ' + config.toEmail : '❌ बंद'
      const wh = config?.webhookUrl ? '✅ सेट' : '❌ सेट नहीं'
      const canEmail = canAccessFeature(plan, 'smsToEmail')
      const canWebhook = canAccessFeature(plan, 'smsWebhook')
      const planName = plan ? plan.charAt(0).toUpperCase() + plan.slice(1) : 'अज्ञात'
      return `📩 <b>इनबाउंड SMS सेटिंग्स</b> — <b>${formatPhone(number)}</b>\n\n📌 SMS <b>केवल इनबाउंड</b> है — आप SMS प्राप्त कर सकते हैं लेकिन भेज नहीं सकते।\n\n📲 Telegram पर फ़ॉरवर्ड: ${tg}\n📧 ईमेल पर फ़ॉरवर्ड: ${canEmail ? em : `🔒 Pro या उच्चतर प्लान आवश्यक (वर्तमान: ${planName})`}\n🔗 Webhook URL: ${canWebhook ? wh : `🔒 Pro या उच्चतर प्लान आवश्यक (वर्तमान: ${planName})`}`
    },
    smsToggled: (channel, state) => `${channel} अब ${state ? '✅ चालू' : '❌ बंद'} है`,
    // फैक्स सेटिंग्स
    faxSettingsMenu: (number, config, provider) => {
      const tg = config?.toTelegram !== false ? '✅ चालू' : '❌ बंद'
      if (provider === 'twilio') {
        return `📠 <b>फैक्स सेटिंग्स</b> — <b>${formatPhone(number)}</b>\n\n⚠️ <b>इस नंबर प्रकार पर फैक्स उपलब्ध नहीं है।</b>\nइस नंबर के प्रदाता ने फैक्स सेवा बंद कर दी है। इस नंबर पर फैक्स प्राप्त नहीं हो सकते।\n\nफैक्स उपयोग के लिए, समर्थित प्रदाता से फैक्स-सक्षम नंबर खरीदें।`
      }
      return `📠 <b>फैक्स सेटिंग्स</b> — <b>${formatPhone(number)}</b>\n\nइनबाउंड फैक्स PDF के रूप में प्राप्त होते हैं और इस Telegram चैट पर फ़ॉरवर्ड होते हैं।\n\n📲 Telegram पर फ़ॉरवर्ड: ${tg}`
    },
    faxToggled: (state) => `📠 Telegram पर फैक्स अब ${state ? '✅ चालू' : '❌ बंद'} है`,
    faxReceived: (from, to, pages) => `📠 <b>फैक्स प्राप्त</b>\nप्रेषक: ${from}\nप्राप्तकर्ता: ${formatPhone(to)}${pages ? `\nपृष्ठ: ${pages}` : ''}`,
    faxFailed: (from, to, reason) => `📠 <b>फैक्स विफल</b>\nप्रेषक: ${from}\nप्राप्तकर्ता: ${formatPhone(to)}\nकारण: ${reason || 'अज्ञात'}`,
    enterEmail: 'SMS फ़ॉरवर्ड करने के लिए ईमेल पता दर्ज करें:',
    emailSet: (email) => `✅ SMS ईमेल पर फ़ॉरवर्ड सक्रिय!\nसभी इनबाउंड SMS <b>${email}</b> पर भी भेजे जाएँगे।`,
    enterWebhook: 'अपना Webhook URL दर्ज करें (इनबाउंड SMS JSON के रूप में POST होंगे):',
    webhookSet: (url) => `✅ Webhook URL कॉन्फ़िगर!\nSMS POST होंगे: ${url}`,
    // वॉइसमेल
    voicemailMenu: (number, config) => {
      if (!config?.enabled) {
        return `🎙️ <b>${formatPhone(number)}</b> का वॉइसमेल\n\nस्थिति: ❌ बंद\n\nसक्रिय होने पर, अनुत्तरित कॉल पर ग्रीटिंग बजेगी और कॉलर मैसेज छोड़ सकते हैं।`
      }
      const tg = config.forwardToTelegram ? '✅ चालू' : '❌ बंद'
      const em = config.forwardToEmail ? '✅ ' + config.forwardToEmail : '❌ बंद'
      let greetInfo = ''
      if (config.greetingType === 'custom' && config.customAudioGreetingUrl) {
        greetInfo = '🎤 कस्टम ऑडियो'
      } else if (config.greetingType === 'custom' && config.customGreetingText) {
        greetInfo = `📝 कस्टम: "${config.customGreetingText}"`
      } else {
        greetInfo = '🔊 डिफ़ॉल्ट: "आप ' + formatPhone(number) + ' से जुड़े हैं। कृपया बीप के बाद मैसेज छोड़ें।"'
      }
      return `🎙️ <b>${formatPhone(number)}</b> का वॉइसमेल\n\nस्थिति: ✅ सक्रिय\n🎤 ग्रीटिंग: ${greetInfo}\n\n📲 Telegram पर भेजें: ${tg}\n📧 ईमेल पर भेजें: ${em}\n⏰ रिंग टाइम: ${config.ringTimeout || 25}s`
    },
    voicemailEnabled: (number) => `✅ ${formatPhone(number)} के लिए वॉइसमेल सक्रिय!\nरिकॉर्डिंग इस Telegram चैट पर भेजी जाएँगी।`,
    voicemailDisabled: (number) => `✅ ${formatPhone(number)} के लिए वॉइसमेल बंद।`,
    vmGreetingMenu: (number, vm) => {
      let current = ''
      if (vm?.greetingType === 'custom' && vm?.customAudioGreetingUrl) {
        current = '🎤 कस्टम ऑडियो\n📎 ऑडियो फ़ाइल अपलोड'
      } else if (vm?.greetingType === 'custom' && vm?.customGreetingText) {
        current = `📝 कस्टम टेक्स्ट: "${vm.customGreetingText}"`
      } else {
        current = `🔊 डिफ़ॉल्ट: "आप ${formatPhone(number)} से जुड़े हैं। कृपया बीप के बाद मैसेज छोड़ें।"`
      }
      return `🔊 <b>वॉइसमेल ग्रीटिंग</b> — <b>${formatPhone(number)}</b>\n\nवर्तमान: ${current}\n\nएक विकल्प चुनें:`
    },
    vmSendAudioPrompt: '🎤 <b>कस्टम ऑडियो ग्रीटिंग</b>\n\nवॉइसमेल ग्रीटिंग के रूप में वॉइस मैसेज या ऑडियो फ़ाइल भेजें।\n\nकॉलर वॉइसमेल पर पहुँचने पर यह ऑडियो सुनेंगे।\n\n<i>सुझाव: प्रोफेशनल ग्रीटिंग रिकॉर्ड करें जैसे "नमस्ते, आप [नाम] से जुड़े हैं। मैं अभी उत्तर नहीं दे सकता। कृपया बीप के बाद मैसेज छोड़ें।"</i>',
    vmAudioSaved: '✅ कस्टम ऑडियो ग्रीटिंग सेव! कॉलर अब आपकी अपलोड की गई ग्रीटिंग सुनेंगे।',
    vmDefaultRestored: '✅ वॉइसमेल ग्रीटिंग डिफ़ॉल्ट पर रीसेट।',
    vmTextGreetingPrompt: 'कस्टम ग्रीटिंग टेक्स्ट दर्ज करें (टेक्स्ट-टू-स्पीच द्वारा पढ़ा जाएगा):',
    vmTextGreetingSet: (text) => `✅ कस्टम टेक्स्ट ग्रीटिंग सेव!\n\n"${text}"`,
    // SIP
    sipCredentialsMsg: (number, username, domain) => `🔑 <b>${formatPhone(number)}</b> के SIP क्रेडेंशियल्स\n\n🌐 SIP सर्वर: ${domain}\n👤 उपयोगकर्ता: <code>${username}</code>\n🔑 पासवर्ड: ●●●●●●●●\n📡 पोर्ट: 5060 (UDP/TCP) · 5061 (TLS)\n🎵 कोडेक: G.711μ, G.711a, Opus`,
    sipRevealed: (password) => `🔑 पासवर्ड: <code>${password}</code>\n\n⚠️ अभी सेव करें — यह मैसेज 30 सेकंड में हटा दिया जाएगा।`,
    sipReset: (password) => `✅ SIP पासवर्ड रीसेट!\n\n🔑 नया पासवर्ड: <code>${password}</code>\n\n⚠️ अभी सेव करें। अपने सभी SIP डिवाइस पर यह पासवर्ड अपडेट करें।`,
    softphoneGuide: (domain) => `📖 <b>SIP सेटअप गाइड</b>

<b>🌐 ब्राउज़र (सबसे आसान)</b>
सीधे ब्राउज़र में कॉल करें:
<a href="${CALL_PAGE_URL}">${CALL_PAGE_URL.replace('https://', '')}</a>
कोई साइन-अप या ऐप इंस्टॉल नहीं।

<b>📱 सॉफ्टफोन ऐप — अनुशंसित</b>
सिंगल-लाइन सॉफ्टफोन का उपयोग करें (प्रति क्रेडेंशियल एक डिवाइस):
• <b>Linphone</b> — iOS / Android / Mac / Windows / Linux (मुफ्त)
• <b>Zoiper</b> — iOS / Android / डेस्कटॉप (मुफ्त)
• <b>MicroSIP</b> — Windows (मुफ्त, हल्का)
• <b>Bria Solo</b> — सशुल्क, बेहतरीन UI

<b>सेटअप चरण</b>
1. ऐप इंस्टॉल करें
2. अकाउंट जोड़ें → SIP / VoIP
3. उपयोगकर्ता नाम + पासवर्ड (🔑 SIP क्रेडेंशियल्स से)
4. डोमेन / SIP सर्वर: <code>${domain}</code>
5. पोर्ट 5060 (UDP/TCP) या 5061 (TLS) · DTMF: RFC 2833 · कोडेक: G.711μ
• STUN: इसे <b>बंद</b> करें (Zoiper: अकाउंट → नेटवर्क सेटिंग्स → STUN → बंद)। Zoiper त्रुटि "STUN server … (57)" = STUN चालू है। यदि ऐप को ज़रूरी हो: <code>${domain}</code> पोर्ट 3478
6. सेव करें और टेस्ट कॉल करें

⚠️ <b>3CX, FreePBX, Asterisk या अन्य PBX का उपयोग कर रहे हैं?</b>
SIP क्रेडेंशियल को "user / extension" के रूप में न जोड़ें — PBX कॉल को उत्तर देता है और सीधे अपने वॉइसमेल पर भेज देता है (आप "Record your message and press pound, or press star to contact the operator" सुनेंगे, फिर स्टार दबाने पर "transfer failed")। इसके बजाय इसे <b>SIP TRUNK</b> के रूप में कॉन्फ़िगर करें:

<b>3CX उदाहरण</b>
1. SIP Trunks → Add SIP Trunk → "Generic SIP Trunk"
2. Main Trunk No.: आपका ${(process.env.CHAT_BOT_BRAND || 'Nomadly')} नंबर (जैसे <code>+18882437690</code>)
3. Registrar / Server / Outbound Proxy: <code>${domain}</code> · पोर्ट <code>5060</code>
4. प्रमाणीकरण: <b>Register/Account based</b>
   Username + Auth ID: आपका SIP उपयोगकर्ता नाम
   पासवर्ड: आपका SIP पासवर्ड
5. सेव → Inbound Rules → New Inbound Rule → <b>अपने एक्सटेंशन पर रूट करें</b> (वॉइसमेल पर नहीं)
6. Outbound Rules → अपने एक्सटेंशन को इस ट्रंक के माध्यम से रूट करें
7. Apply &amp; reload — टेस्ट कॉल करें

🧪 <b>मुफ्त टेस्ट कॉल:</b>
टेस्ट कोड पाने के लिए यहाँ /testsip भेजें।

❓ अभी भी अटके हैं? 💬 Support पर टैप करें, हम सहायता करेंगे।`,
    // नवीनीकरण
    renewMenu: (number, plan, price, expiry, autoRenewOn) => `🔄 <b>${formatPhone(number)}</b> का प्लान\n\nवर्तमान प्लान: ${plan} — $${price}/माह\nनवीनीकरण तिथि: ${shortDate(expiry)}\nऑटो-रिन्यू: ${autoRenewOn ? '✅ चालू' : '❌ बंद'}`,
    // हटाना
    releaseConfirm: (number) => `🗑️ <b>${formatPhone(number)} हटाएं?</b>\n\n⚠️ <b>यह पूर्ववत नहीं किया जा सकता।</b>\n\n• नंबर स्थायी रूप से हटा दिया जाएगा\n• मासिक प्लान तुरंत रद्द\n• सभी सेटिंग्स (फ़ॉरवर्डिंग, वॉइसमेल, SIP) हटा दी जाएँगी\n• शेष दिनों का कोई रिफंड नहीं\n\nक्या आप सुनिश्चित हैं?`,
    releaseConfirmDigits: (digits) => `⚠️ <b>अंतिम पुष्टि</b>\n\nस्थायी रूप से हटाने के लिए नंबर के अंतिम 4 अंक टाइप करें: <b>${digits}</b>`,
    released: (number) => `✅ ${formatPhone(number)} स्थायी रूप से हटा दिया गया।\n\nप्लान रद्द। सभी सेटिंग्स हटाई गईं।`,
    // रियल-टाइम इवेंट
    inboundSms: (to, from, body, time) => `📩 <b>SMS प्राप्त</b>\n\n📞 प्राप्तकर्ता: ${formatPhone(to)}\n👤 प्रेषक: ${formatPhone(from)}\n🕐 ${time}\n\n💬 "${body}"`,
    missedCall: (to, from, time) => `📞 <b>मिस्ड कॉल</b>\n\n📞 प्राप्तकर्ता: ${formatPhone(to)}\n👤 कॉलर: ${formatPhone(from)}\n🕐 ${time}`,
    callForwarded: (to, from, forwardedTo, duration, time) => `📞 <b>कॉल फ़ॉरवर्ड</b>\n\n📞 प्राप्तकर्ता: ${formatPhone(to)}\n👤 कॉलर: ${formatPhone(from)}\n📲 फ़ॉरवर्ड: ${formatPhone(forwardedTo)}\n⏱️ अवधि: ${formatDuration(duration)}\n🕐 ${time}`,
    newVoicemail: (to, from, duration, time) => `🎙️ <b>नया वॉइसमेल</b>\n\n📞 प्राप्तकर्ता: ${formatPhone(to)}\n👤 कॉलर: ${formatPhone(from)}\n⏱️ अवधि: ${formatDuration(duration)}\n🕐 ${time}`,
    // समाप्ति अनुस्मारक
    expiryReminder: (number, days, plan, price, balance) => `🔔 <b>नवीनीकरण अनुस्मारक</b>\n\nआपका Cloud IVR नंबर ${formatPhone(number)} (${plan} प्लान) <b>${days} दिन</b> में समाप्त हो रहा है।\n\nवॉलेट बैलेंस: $${balance}\nप्लान मूल्य: $${price}/माह${balance < price ? '\n\n⚠️ अपर्याप्त बैलेंस। कृपया रिचार्ज करें।' : ''}`,
    autoRenewed: (number, plan, price, newExpiry, oldBal, newBal) => `✅ <b>ऑटो-नवीनीकरण सफल</b>\n\n📞 ${formatPhone(number)}\n📦 प्लान: ${plan} ($${price}/माह)\n📅 नई समाप्ति: ${shortDate(newExpiry)}\nवॉलेट: $${oldBal} → $${newBal}`,
    autoRenewFailed: (number, plan, price, balance) => `❌ <b>ऑटो-नवीनीकरण विफल</b>\n\n📞 ${formatPhone(number)}\n📦 प्लान: ${plan} ($${price}/माह)\n💰 वॉलेट: $${balance} (आवश्यक $${price})\n\n⚠️ आपका नंबर अब निलंबित है। 7 दिनों के भीतर रिचार्ज करें और नवीनीकरण करें।`,
    // IVR
    ivrMenu: (number, config) => {
      if (!config?.enabled) {
        return `🤖 <b>IVR / ऑटो-अटेंडेंट</b> — <b>${formatPhone(number)}</b>\n\nस्थिति: ❌ बंद\n\nसक्रिय होने पर, कॉलर ग्रीटिंग मेनू सुनेंगे और कुंजी दबाकर सही गंतव्य तक पहुँच सकते हैं।`
      }
      const hasOptions = config.options && Object.keys(config.options).length > 0
      let text = `🤖 <b>IVR / ऑटो-अटेंडेंट</b> — <b>${formatPhone(number)}</b>\n\nस्थिति: ${hasOptions ? '✅ सक्रिय' : '⚠️ सक्रिय (अधूरा)'}\n\n🎤 ग्रीटिंग: "${escapeHtml(config.greeting || 'डिफ़ॉल्ट')}"\n\n📋 <b>मेनू विकल्प:</b>\n`
      if (hasOptions) {
        Object.entries(config.options).forEach(([key, opt]) => {
          let desc
          if (opt.action === 'forward') desc = '📲 फ़ॉरवर्ड ' + formatPhone(opt.forwardTo)
          else if (opt.action === 'voicemail') desc = '🎙️ वॉइसमेल'
          else if (opt.action === 'submenu') {
            const subCount = Object.keys(opt.subMenu?.options || {}).length
            const lbl = opt.label && opt.label.trim() ? opt.label.trim() : `सब-मेनू ${key}`
            desc = `📂 <b>${escapeHtml(lbl)}</b> — सब-मेनू (${subCount} विकल्प)`
          } else desc = '🔊 ' + escapeHtml(opt.message || 'मैसेज चलाएं')
          text += `  <b>${escapeHtml(key)}</b> दबाएं → ${desc}\n`
        })
      } else {
        text += '  ⚠️ <b>अभी तक कोई विकल्प नहीं जोड़ा गया — IVR नहीं चलेगा।</b>\n  कॉलर मेनू को छोड़कर सीधे वॉइसमेल पर चले जाएंगे (या वॉइसमेल बंद होने पर "अनुपलब्ध" सुनेंगे)।\n  कम से कम एक विकल्प जोड़ने के लिए नीचे <b>➕ विकल्प जोड़ें</b> टैप करें (जैसे <code>1 forward +14155551234</code>)।\n'
      }
      return text
    },
    ivrEnabled: (number) => `✅ ${formatPhone(number)} के लिए IVR / ऑटो-अटेंडेंट सक्रिय!\n\nकॉलर आपकी ग्रीटिंग सुनेंगे और कुंजी दबाकर नेविगेट कर सकते हैं।`,
    ivrDisabled: (number) => `✅ ${formatPhone(number)} के लिए IVR / ऑटो-अटेंडेंट बंद।`,
    ivrSetGreeting: 'IVR ग्रीटिंग मैसेज दर्ज करें (कॉलर यही सुनेंगे):\n\nउदाहरण: "कॉल करने के लिए धन्यवाद। सहायता के लिए 1 दबाएं, सेल्स के लिए 2, या लाइन पर रहें।"',
    ivrGreetingSet: (greeting) => `✅ IVR ग्रीटिंग अपडेट!\n\n"${greeting}"`,
    ivrAddOption: 'कुंजी और कार्रवाई इस प्रारूप में दर्ज करें:\n\n<code>कुंजी कार्रवाई गंतव्य</code>\n\nउदाहरण:\n• <code>1 forward +14155551234</code>\n• <code>2 voicemail</code>\n• <code>3 message हम आपको वापस कॉल करेंगे</code>\n• <code>0 forward +14155559999</code>',
    ivrOptionAdded: (key, action, destination) => `✅ IVR विकल्प जोड़ा!\n\n<b>${key}</b> दबाएं → ${action === 'forward' ? '📲 फ़ॉरवर्ड ' + formatPhone(destination) : action === 'voicemail' ? '🎙️ वॉइसमेल' : '🔊 ' + destination}`,
    ivrOptionRemoved: (key) => `✅ कुंजी <b>${key}</b> का IVR विकल्प हटाया।`,
    ivrInvalidFormat: '❌ अमान्य प्रारूप। इस्तेमाल करें:\n<code>कुंजी कार्रवाई गंतव्य</code>\n\nउदाहरण: <code>1 forward +14155551234</code>',
    ivrAnalyticsReport: (number, data, labels) => {
      let text = `📊 <b>IVR एनालिटिक्स</b> — <b>${formatPhone(number)}</b>\n(पिछले 30 दिन)\n\n`
      text += `📞 कुल IVR कॉल: <b>${data.totalCalls}</b>\n`
      const _labelFor = (d) => (labels && labels[d]) ? ` <i>(${escapeHtml(labels[d])})</i>` : ''
      if (data.topOption) text += `🏆 सबसे अधिक दबाई: कुंजी <b>${escapeHtml(data.topOption.digit)}</b>${_labelFor(data.topOption.digit)} (${data.topOption.count} बार, ${data.topOption.percent}%)\n`
      text += '\n'
      if (data.optionBreakdown.length > 0) {
        text += '📋 <b>विकल्प विवरण:</b>\n'
        data.optionBreakdown.forEach(o => {
          const bar = '█'.repeat(Math.max(1, Math.round(o.percent / 10))) + '░'.repeat(Math.max(0, 10 - Math.round(o.percent / 10)))
          text += `  कुंजी <b>${escapeHtml(o.digit)}</b>${_labelFor(o.digit)}: ${bar} ${o.count} (${o.percent}%)\n`
        })
        text += '\n'
      }
      if (data.recentCalls.length > 0) {
        text += '📱 <b>हालिया IVR कॉल:</b>\n'
        data.recentCalls.forEach(c => {
          text += `  ${formatPhone(c.from)} → कुंजी <b>${escapeHtml(c.digit)}</b>${_labelFor(c.digit)} (${escapeHtml(c.action)}) ${shortDate(c.time)}\n`
        })
      }
      if (data.totalCalls === 0) text += '\nकोई IVR कॉल रिकॉर्ड नहीं।'
      return text
    },
    // रिकॉर्डिंग
    recordingMenu: (number, config) => {
      const enabled = config?.recording === true
      return `🔴 <b>कॉल रिकॉर्डिंग</b> — <b>${formatPhone(number)}</b>\n\nस्थिति: ${enabled ? '✅ सक्रिय' : '❌ बंद'}\n\nसक्रिय होने पर, सभी इनकमिंग और आउटगोइंग कॉल स्वचालित रूप से रिकॉर्ड होंगे। रिकॉर्डिंग आपके Telegram चैट पर भेजी जाएँगी।`
    },
    recordingEnabled: (number) => `✅ ${formatPhone(number)} के लिए कॉल रिकॉर्डिंग सक्रिय!\n\nसभी कॉल रिकॉर्ड होंगे और इस चैट पर भेजे जाएँगे।`,
    recordingDisabled: (number) => `✅ ${formatPhone(number)} के लिए कॉल रिकॉर्डिंग बंद।`,
    // SMS इनबॉक्स
    smsInboxHeader: (number, total) => `📨 <b>SMS इनबॉक्स</b> — <b>${formatPhone(number)}</b>\n\n${total === 0 ? 'अभी तक कोई मैसेज नहीं।' : `${total} मैसेज प्राप्त:`}`,
    smsInboxEntry: (i, from, name, body, time) => {
      const nameDisplay = name && name !== 'None' ? ` (${name})` : ''
      const bodyPreview = body.length > 80 ? body.substring(0, 80) + '...' : body
      return `\n<b>${i}.</b> ${formatPhone(from)}${nameDisplay}\n   💬 "${bodyPreview}"\n   🕐 ${time}\n`
    },
    smsInboxEmpty: 'इस नंबर पर अभी तक कोई इनबाउंड SMS नहीं।\n\n<i>जब कोई आपके नंबर पर SMS भेजेगा, मैसेज यहाँ दिखेंगे।</i>',
    smsInboxFooter: (page, totalPages) => totalPages > 1 ? `\n📄 पृष्ठ ${page}/${totalPages}` : '',
    btnUploadAudio: '📎 ऑडियो अपलोड',
    btnConfirm: '✅ पुष्टि करें',
    btnChangeVoice: '🎤 आवाज़ बदलें',
    btnTransferReport: '🔗 ट्रांसफर + रिपोर्ट',
    btnReportOnly: '📊 केवल रिपोर्ट',
    btnStopCampaign: '🛑 अभियान रोकें',
    btnShowStatus: '📊 स्थिति दिखाएं',
    btnUploadNewAudio: '📎 नया अपलोड',
    btnBack: '↩️ वापस',
    testMyNumber: {
      placing: (phone) => `📞 ${(process.env.CHAT_BOT_BRAND || 'Nomadly')} टेस्ट लाइन से <code>${phone}</code> पर कॉल कर रहे हैं… अपने सॉफ्टफ़ोन पर उठाएं और घंटी बजने पर <b>1</b> दबाएं (उठाने के बाद ~12 सेकंड का समय है)।\n\nपरिणाम 60 सेकंड के अंदर यहाँ दिखेगा।`,
      successDtmf: (phone) => `✅ <b>आपका SIP डिवाइस चालू है</b> — <code>${phone}</code> पर कॉल एंड-टू-एंड काम कर रही हैं। दूसरे छोर ने कॉल उठाई और एक कुंजी दबाई गई।`,
      voicemail: (phone) => `⚠️ <b>वॉइसमेल / PBX ने कॉल उठाई</b> <code>${phone}</code> पर।\n\nआमतौर पर इसका मतलब है कि कोई PBX (3CX, FreePBX, Asterisk…) कॉल उठा रहा है और आपके एक्सटेंशन को घंटी बजाने के बजाय अपने वॉइसमेल में भेज रहा है।\n\nउपाय: SIP TRUNK सेटअप के लिए /sipguide खोलें, या तुरंत समाधान के लिए सिंगल-लाइन सॉफ्टफ़ोन (Linphone, Zoiper) पर स्विच करें।`,
      answeredNoDtmf: (phone) => `⚠️ <b>कॉल उठी, लेकिन 12 सेकंड में कोई कुंजी नहीं दबाई</b> <code>${phone}</code> पर।\n\nअगर आपने कॉल नहीं उठाई, तो आपके सॉफ्टफ़ोन पर कॉल नहीं पहुंच रही। अगर उठाई पर 1 नहीं दबाया, तो बस फिर से कोशिश करें। अगर PBX (3CX/FreePBX) शामिल है, तो /sipguide देखें।`,
      noAnswer: (phone) => `❌ <b>कोई जवाब नहीं</b> <code>${phone}</code> पर।\n\nसुनिश्चित करें कि आपका सॉफ्टफ़ोन (Linphone / Zoiper / 3CX trunk) रजिस्टर्ड और ऑनलाइन है, फिर दोबारा टेस्ट चलाएं। सेटअप सहायता के लिए /sipguide खोलें।`,
      throttled: (max) => `⏳ आप पिछले 24 घंटों में इस नंबर पर ${max} टेस्ट पहले ही चला चुके हैं। दोबारा टेस्ट करने से पहले कुछ देर रुकें।`,
      inactive: (phone) => `❌ नंबर <code>${phone}</code> सक्रिय नहीं है — टेस्टिंग केवल सक्रिय नंबरों के लिए उपलब्ध है।`,
      placeFailed: (err) => `❌ टेस्ट कॉल नहीं की जा सकी: ${err}`,
    },
    testOutboundSip: {
      listening: (phone, sipUser) => `📤 <b>आउटबाउंड SIP टेस्ट — 90 सेकंड तक सुन रहे हैं</b>\n\n📞 नंबर: <code>${phone}</code>\n🔑 SIP यूज़र: <code>${sipUser}</code>\n\nअपने सॉफ्टफ़ोन से अगले 90 सेकंड में <b>कोई भी नंबर</b> डायल करें — अपना मोबाइल सबसे अच्छा विकल्प है।\n\n💡 कॉल को सुरक्षित रूप से इंटरसेप्ट किया जाएगा: <b>वॉलेट से कोई पैसा नहीं कटेगा</b>, <b>कोई PSTN लेग नहीं बनेगी</b>। हम बस यह सत्यापित करते हैं कि आपके सॉफ्टफ़ोन का आउटबाउंड रास्ता सही SIP क्रेडेंशियल्स के साथ हमारे सर्वर तक पहुंच रहा है।\n\nआपकी कॉल आते ही परिणाम यहाँ दिखेगा।`,
      success: (phone, sipUser, provider, destination, elapsedSec) => `✅ <b>आउटबाउंड SIP सत्यापित</b>\n\nआपके सॉफ्टफ़ोन ने सफलतापूर्वक आउटबाउंड कॉल की।\n\n📞 नंबर: <code>${phone}</code>\n🔑 SIP यूज़र: <code>${sipUser}</code>\n🌐 प्रदाता: <code>${provider}</code>\n📍 आपने डायल किया: <code>${destination}</code>\n⏱️ हमारे सर्वर तक विलंब: ${elapsedSec}s\n\n💡 कॉल को इंटरसेप्ट किया गया — कोई वॉलेट कटौती नहीं, कोई PSTN लेग नहीं। आपका आउटबाउंड SIP रास्ता एंड-टू-एंड काम कर रहा है।`,
      timeout: (phone) => `❌ <b>90 सेकंड में कोई आउटबाउंड SIP कॉल नहीं मिली</b> <code>${phone}</code> पर।\n\nसंभावित कारण:\n• सॉफ्टफ़ोन रजिस्टर नहीं है — Linphone/Zoiper में रजिस्ट्रेशन स्टेटस लाइट जांचें\n• गलत SIP क्रेडेंशियल्स — <b>🔑 SIP क्रेडेंशियल्स</b> के ज़रिए यूज़रनेम + पासवर्ड सत्यापित करें\n• फ़ायरवॉल UDP 5060 / SIP ट्रैफ़िक ब्लॉक कर रहा है\n• PBX (3CX / FreePBX) SIP TRUNK के बजाय यूज़र/एक्सटेंशन के रूप में कॉन्फ़िगर — /sipguide देखें\n\nसॉफ्टफ़ोन में "Registered" दिखने के बाद, दोबारा टेस्ट चलाएं।`,
      throttled: (max) => `⏳ आप पिछले 24 घंटों में इस नंबर पर ${max} आउटबाउंड SIP टेस्ट पहले ही चला चुके हैं। बाद में पुनः प्रयास करें।`,
      inactive: (phone) => `❌ नंबर <code>${phone}</code> सक्रिय नहीं है — आउटबाउंड SIP टेस्ट केवल सक्रिय नंबरों के लिए उपलब्ध है।`,
      noSipConfigured: (phone) => `❌ <code>${phone}</code> पर कोई SIP क्रेडेंशियल्स नहीं। पहले <b>🔑 SIP क्रेडेंशियल्स</b> के ज़रिए SIP सेट करें, फिर पुनः प्रयास करें।`,
    },
  },
  fa: {
    hubWelcome: `📞 <b>Cloud IVR</b> <i>by ${process.env.BRAND_PHONE_NAME || 'Speechcue'}</i>

ساخته‌شده برای دورکارهای مسافر، بنیان‌گذاران، کسب‌وکارهای کوچک، تیم‌های دورکار و تیم‌های فروش.

شماره‌های مجازی در ${CLOUD_COUNTRY_COUNT} کشور · اکثر در چند دقیقه فعال می‌شوند

📞 انتقال تماس · 💬 SMS به تلگرام · 🌐 تماس از مرورگر · 🤖 IVR · 🔗 SIP

پلن‌ها از <b>$${PHONE_STARTER_PRICE}/ماه</b> با دقایق ورودی و SMS شامل.

👉 روی <b>🛒 دریافت پلن</b> ضربه بزنید تا پلن و شماره خود را در ۴ مرحله سریع دریافت کنید.`,
    howItWorks: `📞 <b>Cloud IVR — چطور کار می‌کند</b>

شماره مجازی اختصاصی خودتان در ${CLOUD_COUNTRY_COUNT} کشور. تماس و پیامک دریافت کنید، منوهای IVR بسازید — همه از طریق Telegram.

<b>🚀 برای شروع:</b>
1. روی <b>🛒 دریافت پلن</b> بزنید ← کشور را انتخاب کنید ← شماره را انتخاب کنید
2. از کیف پول خود پرداخت کنید (رمزارز، بانک یا کارت)
3. اکثر شماره‌ها فوری فعال می‌شوند (برخی کشورها به اطلاعات هویتی نیاز دارند)

<b>📞 کارهایی که می‌توانید انجام دهید:</b>
• <b>انتقال تماس</b> به تلفن واقعی‌تان
• <b>پیامک به Telegram</b> — پیام‌ها را اینجا دریافت کنید
• <b>تماس مرورگری</b> — در ${CALL_PAGE_URL} تماس بگیرید/دریافت کنید (بدون برنامه)
• <b>سافت‌فون SIP</b> — با هر برنامه SIP متصل شوید
• <b>📢 تماس IVR سریع</b> — با یک پیام صوتی با شماره‌ای تماس بگیرید
• <b>📞 کمپین IVR انبوه</b> — با صدها شماره تماس بگیرید
• <b>🤖 مرکز تلفن خودکار IVR</b> — منوهای "برای فروش ۱، برای پشتیبانی ۲ را فشار دهید"
• <b>🎙️ پیام‌گیر صوتی</b> — پیام‌های شخصی‌سازی‌شده، تحویل داده‌شده روی Telegram/Email

<b>💰 صورت‌حساب :</b>
• <b>ورودی</b> — تماس‌های پاسخ‌داده‌شده (SIP/مرورگر) و SMS دریافتی در پلن گنجانده شده
• <b>خروجی</b> — تماس‌ها و انتقال‌ها به ازای هر دقیقه از کیف پول محاسبه می‌شوند
• تمدید ماهانه. تمدید خودکار موجود است.

<b>📋 پلن‌ها :</b>
💡 <b>Basic $${PHONE_STARTER_PRICE}/ماه</b> — ${plans.starter.minutes} دقیقه، انتقال، پیغام‌گیر صوتی، SIP، منشی هوش مصنوعی
🧩 <b>Plus $${PHONE_STANDARD_PRICE}/ماه</b> — ${plans.standard.minutes} دقیقه، + مرکز تلفن خودکار (IVR)، گروه زنگ، ضبط تماس، خلاصه هوش مصنوعی
⭐ <b>Pro $${PHONE_PRO_PRICE}/ماه</b> — ${plans.pro.minutes} دقیقه، + IVR سریع و انبوه، کمپین گفتگوی هوش مصنوعی، OTP، زمان‌بندی
👑 <b>Business $${PHONE_BUSINESS_PRICE}/ماه</b> — ${BUSINESS_MINUTES} دقیقه، + شناسه تماس‌گیرنده دلخواه، بازگشت تماس IVR، محرک پیامکی، تماس رمزگذاری‌شده، پشتیبانی ویژه

🧪 SIP را رایگان امتحان کنید — <b>🧪 تست رایگان SIP</b> را فشار دهید`,

    selectCountry: '📍 کشور را برای شماره جدید خود انتخاب کنید :',
    searching: '🔍 در حال جستجوی شماره‌های موجود...',
    noSearchResults: '❌ هیچ شماره‌ای موجود نیست. منطقه یا کشور دیگری را امتحان کنید.',
    noNumbers: '📱 هنوز شماره‌ای ندارید.\n\nبرای دریافت اولین شماره مجازی خود روی دکمه زیر فشار دهید.',
    ivrTrialUsed: (buyLabel) => `📢 <b>تماس IVR خروجی</b>\n\nشما قبلاً از تماس آزمایشی رایگان خود استفاده کرده‌اید.\n\nبرای تماس‌های IVR نامحدود با Caller ID اختصاصی خود، به Cloud IVR مشترک شوید!\n\nبرای شروع <b>${buyLabel}</b> را فشار دهید.`,
    ivrTrialOffer: (callerId) => `📢 <b>تماس IVR خروجی — آزمایش رایگان</b>\n\n🎁 شما <b>۱ تماس آزمایشی رایگان دارید!</b>\n📱 Caller ID: <b>${callerId}</b> (اشتراکی)\n\nشماره‌ای که می‌خواهید با آن تماس بگیرید را وارد کنید (با کد کشور) :\n<i>مثال : +33612345678</i>`,
    ivrSelectCallerId: '📢 <b>تماس IVR خروجی</b>\n\nشماره مورد نظر برای تماس (Caller ID) را انتخاب کنید :',
    ivrEnterNumber: (phone) => `📱 Caller ID: <b>${phone}</b>\n\nشماره‌ای که می‌خواهید با آن تماس بگیرید را وارد کنید (با کد کشور) :\n<i>مثال : +33612345678</i>`,
    ivrFoundCnam: (name) => `📋 یافت شد : <b>${name}</b>`,
    ivrSelectCategory: (number) => `📞 هدف : <b>${number}</b>\n\nیک دسته‌بندی قالب IVR انتخاب کنید :`,
    ivrCustomScript: `✍️ <b>اسکریپت سفارشی</b>\n\nپیام IVR خود را تایپ کنید. برای متغیرها از <b>[براکت]</b> استفاده کنید :\n\n<i>مثال : سلام [نام]. اینجا [شرکت]. پرداختی به مبلغ $[مبلغ] کسر شده. برای اعتراض ۱ را فشار دهید.</i>\n\nاسکریپت خود را تایپ کنید :`,
    ivrEnterValue: (ph) => `مقدار <b>[${ph}]</b> را وارد کنید :`,
    ivrValueSaved: (name, value, nextPh) => `✅ ${name} : <b>${value}</b>\n\nمقدار <b>[${nextPh}]</b> را وارد کنید :`,
ivrSelectVoiceProvider: '🎙 <b>انتخاب ارائه‌دهنده صدا</b>\n\nموتور TTS خود را انتخاب کنید :',
    ivrSelectVoice: '🎤 <b>انتخاب صدا</b>\n\nیک صدا برای صوت IVR انتخاب کنید :',
    ivrGeneratingPreview: (voice) => `🎤 صدا : <b>${voice}</b>\n\n⏳ در حال تولید پیش‌نمایش صوتی...`,
    ivrHoldMusicStatus: (on) => `🎵 موسیقی انتظار : <b>${on ? 'روشن' : 'خاموش'}</b>\n${on ? 'مخاطب قبل از انتقال "لطفاً صبر کنید" + موسیقی می‌شنود.' : 'مخاطب در حین انتقال زنگ استاندارد می‌شنود.'}`,
    ivrConfirmPrompt: 'برای ادامه <b>✅ تأیید</b> را فشار دهید، <b>🎤 تغییر صدا</b>، یا <b>بازگشت</b>.',
    ivrTemplatePreview: (icon, name, text, keys) => `📋 <b>${icon} ${name}</b>\n\n<i>"${text}"</i>\n\n🔘 کلیدهای فعال : <b>${keys}</b>`,
    bulkCallNoPlan: (buyLabel) => `📞 <b>کمپین IVR انبوه</b>\n\n🔒 این قابلیت نیاز به پلن <b>Pro</b> یا بالاتر دارد.\n\nابتدا یک شماره Cloud IVR دریافت کنید !\n\nبرای شروع <b>${buyLabel}</b> را فشار دهید.`,
    bulkCallNoNumber: (buyLabel) => `📞 <b>کمپین IVR انبوه</b>\n\nشما به یک شماره ☎️ با قابلیت IVR انبوه نیاز دارید.\n\n<b>${buyLabel}</b> را فشار دهید و شماره‌ای با نشان ☎️ انتخاب کنید.`,
    bulkCallSelect: '📞 <b>کمپین تماس انبوه</b>\n\nتماس‌های IVR خودکار را به چندین سرنخ ارسال کنید.\n\n☎️ = شماره‌های دارای قابلیت IVR انبوه\n\n📱 شناسه تماس‌گیرنده را انتخاب کنید :',
    audioLibEmpty: '🎵 <b>کتابخانه صوتی</b>\n\nهیچ فایل صوتی ذخیره‌شده‌ای ندارید.\n\nیک فایل صوتی (MP3، WAV، OGG) برای کمپین‌های IVR آپلود کنید.',
    audioLibTitle: (list) => `🎵 <b>کتابخانه صوتی</b>\n\n${list}\n\nیک فایل جدید آپلود کنید یا یکی را حذف کنید :`,
    audioUploadPrompt: '🎵 <b>آپلود صدا</b>\n\nیک فایل صوتی (MP3، WAV، OGG) یا پیام صوتی برای من ارسال کنید.\n\nدر کتابخانه شما برای کمپین‌های IVR ذخیره خواهد شد.',
    audioSaved: (name) => `✅ صدا ذخیره شد : <b>${name}</b>\n\nاکنون می‌توانید از آن در کمپین‌های تماس انبوه استفاده کنید !`,
    audioDeleted: (name) => `✅ حذف شد : <b>${name}</b>`,
    audioNamePrompt: (defaultName) => `✅ صدا دریافت شد !\n\nیک نام برای آن انتخاب کنید :`,
    audioNamePromptLib: (size, defaultName) => `✅ صدا دریافت شد ! (${size} KB)\n\nیک نام برای کتابخانه خود انتخاب کنید :`,
    audioLibEmptyShort: '🎵 <b>کتابخانه صوتی</b>\n\nهیچ فایل صوتی وجود ندارد. برای شروع یکی آپلود کنید.',
    vmRingPrompt: 'تلفن چه مدت باید زنگ بزند قبل از رفتن به پیام‌گیر ؟',
    enterValidUrl: 'یک URL معتبر که با http:// یا https:// شروع می‌شود وارد کنید.',
    enterAddress: (countryName, addrText) => `✅ پرداخت دریافت شد !\n\n📍 <b>${countryName}</b> برای فعال‌سازی شماره نیاز به آدرس صورت‌حساب دارد.\nآدرس ${addrText || 'الزامی'} است.\n\nلطفاً آدرس خود را وارد کنید :\n<code>خیابان، شهر، کشور</code>\n\n<i>مثال : خیابان ولیعصر ۱۲۳، تهران، ایران</i>`,
    invalidAddress: '⚠️ لطفاً حداقل وارد کنید : <code>خیابان، شهر، کشور</code>\n\n<i>مثال : خیابان ولیعصر ۱۲۳، تهران، ایران</i>',
    bulkUploadLeads: (phone) => `📱 Caller ID: <b>${phone}</b>\n\n📋 <b>آپلود سرنخ‌ها</b>\n\nیک فایل (.txt یا .csv) با یک شماره در هر خط ارسال کنید.\nاختیاری : <code>شماره،نام</code> در هر خط.\n\nیا شماره‌ها را مستقیماً جای‌گذاری کنید (یکی در هر خط) :`,
    bulkLeadsLoaded: (count, preview, more, errNote) => `✅ <b>${count} سرنخ بارگذاری شد !</b>\n\n${preview}${more}${errNote}\n\n🎵 <b>انتخاب صدای IVR</b>\n\nیک فایل صوتی انتخاب کنید، آپلود کنید، یا با TTS تولید کنید :`,
    bulkTtsHint: '💡 برای استفاده از TTS، ابتدا صدا را از طریق جریان <b>📢 تماس IVR خروجی</b> تولید کنید، یا یک فایل صوتی آپلود کنید.\n\nاز کتابخانه خود انتخاب کنید یا آپلود کنید :',
    bulkAudioSelected: (name) => `🎵 صدا : <b>${name}</b>\n\n📋 <b>حالت کمپین</b>\n\n🔗 <b>انتقال + گزارش</b> — وقتی سرنخ ۱ را فشار می‌دهد، به SIP/تلفن شما متصل می‌شود + گزارش\n📊 <b>گزارش تنها</b> — فقط ردیابی + گزارش\n\nهر دو حالت نتایج کامل را گزارش می‌دهند.`,
    bulkAudioSavedMode: (name) => `✅ ذخیره شد : <b>${name}</b>\n\n📋 <b>حالت کمپین</b>\n\n🔗 <b>انتقال + گزارش</b> — فشار دادن ۱ به تلفن شما وصل می‌شود\n📊 <b>گزارش تنها</b> — فقط ردیابی\n\nهر دو حالت نتایج را گزارش می‌دهند.`,
    bulkTransferPrompt: '🔗 <b>حالت انتقال</b>\n\nشماره‌ای که وقتی سرنخ ۱ را فشار می‌دهد انتقال داده شود را وارد کنید :\n<i>(شماره SIP یا هر شماره تلفن)</i>',
    bulkConcurrency: (transferTo) => `${transferTo ? `🔗 انتقال به : <b>${transferTo}</b>\n\n` : `📊 <b>گزارش تنها</b> — بدون انتقال.\n\n`}⚡ <b>همزمانی</b>\n\nچند تماس همزمان ؟ (۱-۲۰)\nپیش‌فرض : <b>۱۰</b>`,
    bulkRunning: 'کمپین در حال اجراست ! به‌روزرسانی‌ها را اینجا خواهید دید.\n\nبرای لغو <b>🛑 توقف</b> را فشار دهید.',
    bulkCancelled: '🛑 <b>کمپین لغو شد.</b>\n\nتماس‌های فعال پایان می‌یابند، هیچ تماس جدیدی آغاز نخواهد شد.',
    // ── Phone number selection & management ──
    selectType: (country, types = ['local', 'toll_free']) => {
      const d = { local: '<b>📍 Local</b> — شماره جغرافیایی با پیش‌شماره منطقه', mobile: '<b>📱 Mobile</b> — شماره از محدوده موبایل', national: '<b>🌐 National</b> — شماره ملی، بدون پیش‌شماره منطقه', toll_free: '<b>📞 رایگان</b> — رایگان برای تماس‌گیرنده، ملی' }
      return `📱 نوع شماره را برای <b>${country}</b> انتخاب کنید :\n\n${types.map(t => d[t]).filter(Boolean).join('\n')}`
    },
    selectArea: '🏙️ منطقه را انتخاب کنید یا پیش‌شماره منطقه‌ای خود را وارد کنید :',
    enterAreaCode: 'پیش‌شماره منطقه را وارد کنید (مثال : 415) :',
    showNumbers: (location, numbers) => {
      let text = `📞 شماره‌های موجود در <b>${location}</b> :\n\n`
      numbers.forEach((n, i) => {
        const caps = n._capabilities || n.capabilities || {}
        const voice = caps.voice === true || caps.voice === 'True'
        const sms = caps.sms === true || caps.sms === 'True'
        const fax = caps.fax === true || caps.fax === 'True'
        let capLabel = ''
        if (voice) capLabel += '📞'
        if (sms) capLabel += '💬'
        if (fax) capLabel += '📠'
        text += `${i + 1}️⃣  ${formatPhone(n.phone_number)} ${capLabel}\n`
      })
      text += '\n📞 = صدا  💬 = SMS  📠 = فکس\nروی یک شماره بزنید تا انتخاب شود.'
      return text
    },
    selectPlan: (number) => {
      let text = `✅ انتخاب شده : <b>${formatPhone(number)}</b>\n\n📋 طرح خود را انتخاب کنید :\n\n`
      if (PHONE_STARTER_ON) text += `<b>💡 Basic — $${PHONE_STARTER_PRICE}/ماه</b>\n<i>👤 مناسب دورکارهای مسافر</i>\n📞 ${plans.starter.minutes} دقیقه ورودی · ${SMS_BIT()}${plansI18n.fa.starter.features.join(' · ')}\n🛡️ <i>اعتبار ارتقاء ۱۴ روزه — ۲۵٪ تخفیف روی Pro/Business در صورت ارتقاء در ۱۴ روز</i>\n➕ تا ${SUB_NUMBER_LIMITS.starter} شماره اضافه اضافه کنید (از $${SUB_NUMBER_BASE_PRICE}/ماه هر کدام)\n\n`
      if (PHONE_STANDARD_ON) text += `<b>🧩 Plus — $${PHONE_STANDARD_PRICE}/ماه</b>\n<i>👤 مناسب بنیان‌گذاران</i>\n📞 ${plans.standard.minutes} دقیقه ورودی · ${SMS_BIT()}${plansI18n.fa.standard.features.join(' · ')}\n\n`
      if (PHONE_PRO_ON) text += `<b>⭐ Pro — $${PHONE_PRO_PRICE}/ماه</b>\n<i>👤 مناسب کسب‌وکارهای کوچک و تیم‌های دورکار</i>\n📞 ${plans.pro.minutes} دقیقه ورودی · ${SMS_BIT()}${plansI18n.fa.pro.features.join(' · ')}\n<b>🎙 IVR / SIP :</b> ✅ <i>منشی اتوماتیک + Quick IVR + Bulk IVR + OTP</i>\n🛡️ <i>اعتبار ارتقاء ۱۴ روزه — ۲۵٪ تخفیف روی Business در صورت ارتقاء در ۱۴ روز</i>\n➕ تا ${SUB_NUMBER_LIMITS.pro} شماره اضافه اضافه کنید (از $${SUB_NUMBER_BASE_PRICE}/ماه هر کدام)\n\n`
      if (PHONE_BUSINESS_ON) text += `<b>👑 Business — $${PHONE_BUSINESS_PRICE}/ماه</b>\n<i>👤 مناسب تیم‌های فروش و بازاریابی</i>\n📞 ${plans.business.minutes} دقیقه ورودی · ${SMS_BIT()}${plansI18n.fa.business.features.join(' · ')}\n<b>🎙 IVR / SIP :</b> ✅ <i>Pro + شناسه دلخواه + IVR بازگشتی + پیام‌های OTP سفارشی + تماس رمزگذاری‌شده</i>\n➕ تا ${SUB_NUMBER_LIMITS.business} شماره اضافه اضافه کنید (از $${SUB_NUMBER_BASE_PRICE}/ماه هر کدام)\n\n`
      text += `<i>📞 دقیقه‌های طرح فقط برای تماس‌های ورودی است.\n💳 تماس‌های خروجی و انتقال از کیف پول شما کسر می‌شود.\n⚠️ منوی IVR از Plus · IVR سریع، IVR انبوه، کمپین گفتگوی هوش مصنوعی و OTP از Pro.</i>`
      return text
    },
    orderSummary: (number, country, plan, price) => {
      const planKey = (plan.name || '').toLowerCase()
      const ivrLine = ''
      const creditLine = planKey === 'starter'
        ? `\n<i>🛡️ اعتبار ارتقاء ۱۴ روزه — ۲۵٪ از قیمت Basic شما در صورت ارتقاء به Pro/Business ظرف ۱۴ روز کسر می‌شود</i>`
        : planKey === 'pro'
        ? `\n<i>🛡️ اعتبار ارتقاء ۱۴ روزه — ۲۵٪ از قیمت Pro شما در صورت ارتقاء به Business ظرف ۱۴ روز کسر می‌شود</i>`
        : ''
      return `🧾 <b>مرحله ۴ از ۴ · بررسی و پرداخت</b>\n\n📞 <b>${formatPhone(number)}</b> · ${country}\n📦 <b>${plan.name}</b> — $${price}/ماه، تمدید ماهانه\n✅ ${plan.minutes} دقیقه تماس ورودی · ${plan.sms} SMS\n\n💰 مبلغ امروز: <b>$${price}</b>\n<i>تماس‌های خروجی و انتقال تماس از کیف پول شما پرداخت می‌شود.</i>${creditLine}${ivrLine}`
    },
    paymentPrompt: () => `نحوه پرداخت را انتخاب کنید:`,
    activated: (number, plan, price, sipUser, sipDomain, expiry) => `🎉 <b>شما آنلاین هستید!</b>

📞 شماره: <b>${formatPhone(number)}</b>
📦 پلن: ${plan} ($${price}/ماه) · تمدید در ${expiry}
${/starter/i.test(String(plan)) ? `
💬 پیامک‌های ارسالی به این شماره در این چت نمایش داده می‌شوند.
📲 تنظیم انتقال تماس: 📱 شماره‌های من ← انتقال تماس
<i>آیا به SIP softphone یا IVR نیاز دارید؟ هر زمان به Pro ارتقا دهید.</i>` : `
━━━ <b>ورود SIP</b> ━━━
🌐 سرور: ${sipDomain}
👤 نام کاربری: ${sipUser}
🔑 رمز عبور: روی <b>🔑 SIP Credentials</b> زیر ضربه بزنید تا نمایش داده شود
📡 پورت: 5060 (UDP/TCP) · 5061 (TLS)

━━━ <b>شروع تماس</b> ━━━
• مرورگر: <a href="${CALL_PAGE_URL}">${CALL_PAGE_URL.replace('https://', '')}</a> — بدون نیاز به برنامه
• Softphone: Zoiper یا Linphone را نصب کنید و اطلاعات ورود SIP بالا را وارد کنید
• Auto-dialer: Ecsow، VICIdial یا هر دایلر SIP — همان ورود SIP، این شماره شناسهٔ تماس شماست
• پیامک: پیامک‌های ارسالی به این شماره در این چت نمایش داده می‌شوند
• انتقال: 📱 شماره‌های من ← انتقال تماس`}`,
    myNumbersList: (numbers) => {
      let text = '📱 <b>شماره‌های Cloud IVR شما :</b>\n\n'
      const primaryNumbers = numbers.filter(n => !n.isSubNumber)
      const subNumbers = numbers.filter(n => n.isSubNumber)
      primaryNumbers.forEach((n, i) => {
        const status = n.status === 'active' ? '✅ فعال' : n.status === 'suspended' ? '⚠️ معلق' : n.status === 'inactive_released' ? '🚫 غیرفعال (توسط ارائه‌دهنده آزاد شده)' : '🗑️ حذف شده'
        text += `${i + 1}️⃣  ${formatPhone(n.phoneNumber)}  ${status}\n`
        text += `    پلن ${n.plan.charAt(0).toUpperCase() + n.plan.slice(1)} · تمدید ${shortDate(n.expiresAt)}\n`
        if (n.provider === 'twilio' && !isTwilioEnabled() && (n.status === 'active' || n.status === 'suspended')) {
          text += `    🔧 <i>در حال انتقال به شبکه تماس جدید ما — موقتاً متوقف شده</i>\n`
        }
        if (n.status === 'inactive_released') {
          const hoursLeft = n._inactiveSince ? Math.max(0, 48 - Math.round((Date.now() - new Date(n._inactiveSince).getTime()) / 3600000)) : '?'
          text += `    <i>حذف خودکار در ~${hoursLeft} ساعت · در صورت خطا با پشتیبانی تماس بگیرید</i>\n`
        }
        const subs = subNumbers.filter(s => s.parentNumber === n.phoneNumber && (s.status === 'active' || s.status === 'suspended'))
        if (subs.length > 0) {
          subs.forEach(s => {
            const subStatus = s.status === 'active' ? '✅' : '⚠️'
            text += `    ├ ${formatPhone(s.phoneNumber)} ${subStatus} (اضافه‌شده · $${s.planPrice}/ماه)\n`
          })
        }
        text += '\n'
      })
      return text
    },
    manageNumber: (n, subCount, subLimit, allNumbers) => {
      const pool = require('./plan-lifecycle.js').poolUsage(allNumbers && allNumbers.length ? allNumbers : [n], n)
      const minLimit = pool.minuteLimit === Infinity ? 'نامحدود' : pool.minuteLimit
      const smsLimit = pool.smsLimit === Infinity ? 0 : pool.smsLimit
      const minUsed = pool.minutesUsed
      const smsUsed = pool.smsUsed
      const minDisplay = minLimit === 'نامحدود' ? `${minUsed} (نامحدود)` : `${minUsed} / ${minLimit}`
      const smsDisplay = `${smsUsed} / ${smsLimit}`
      const minWarning = minLimit !== 'نامحدود' && minUsed >= minLimit ? `\n💰 <b>مازاد فعال</b> — $${OVERAGE_RATE_MIN}/دقیقه از کیف پول` : ''
      const smsWarning = smsUsed >= smsLimit ? `\n💰 <b>مازاد فعال</b> — $${OVERAGE_RATE_SMS}/SMS از کیف پول` : ''
      const hasSms = n.capabilities?.sms !== false && n.features?.sms !== false
      const hasFax = n.capabilities?.fax === true
      const hasVoice = n.capabilities?.voice !== false
      let text = `⚙️ مدیریت : <b>${formatPhone(n.phoneNumber)}</b>`
      if (n.isSubNumber) text += ` <i>(شماره اضافه‌شده)</i>`
      if (n.provider === 'twilio' && !isTwilioEnabled() && n.status !== 'inactive_released') {
        text += `\n\n🔧 <b>این شماره در حال ارتقا است</b>\nما آن را به شبکه تماس جدید و قابل‌اعتمادتر خود منتقل می‌کنیم. تماس‌ها و SMS برای مدت کوتاهی متوقف شده‌اند. هیچ اقدامی لازم نیست — به محض آماده شدن به شما اطلاع می‌دهیم. سوالی دارید؟ روی 💬 پشتیبانی بزنید.`
      }
     if (n.status === 'inactive_released') {
        const hoursLeft = n._inactiveSince ? Math.max(0, 48 - Math.round((Date.now() - new Date(n._inactiveSince).getTime()) / 3600000)) : '?'
        text += `\n\n🚫 <b>غیرفعال — توسط ارائه‌دهنده آزاد شده</b>\nاین شماره توسط اپراتور حذف شده و دیگر نمی‌تواند تماس برقرار کند یا دریافت نماید.\nحذف خودکار در ~${hoursLeft} ساعت دیگر.\n\nاگر این یک خطاست، فوراً با پشتیبانی تماس بگیرید.`
        return text
      }
      if (n.isSubNumber) {
        text += `\n\nوضعیت : ${n.status === 'active' ? '✅ فعال' : '⚠️ ' + n.status}\nشماره اضافه‌شده — $${n.planPrice}/ماه (زیر پلن ${n.plan.charAt(0).toUpperCase() + n.plan.slice(1)})`
      } else {
        text += `\n\nوضعیت : ${n.status === 'active' ? '✅ فعال' : '⚠️ ' + n.status}\nپلن : ${n.plan.charAt(0).toUpperCase() + n.plan.slice(1)} ($${n.planPrice}/ماه)`
      }
      if (n.isSubNumber && n.parentNumber) text += `\n🔗 شماره اصلی : ${formatPhone(n.parentNumber)}`
      if (hasVoice) text += `\n📞 دقایق ورودی : ${minDisplay}${minWarning}`
      if (hasSms) text += `\n📩 SMS پلن : ${smsDisplay} (دریافت‌شده + پاسخ‌های وب، مشترک با شماره‌های اضافه‌شده)${smsWarning}`
      if (hasFax) text += `\n📠 فکس : شامل — فکس‌های ورودی به Telegram ارسال می‌شوند`
      if (hasVoice) text += `\n💳 تماس‌های خروجی از کیف پول کسر می‌شوند`
      const caps = []
      if (hasVoice) caps.push('صدا')
      if (hasSms) caps.push('SMS')
      if (hasFax) caps.push('فکس')
      text += `\n📋 قابلیت‌ها : ${caps.join(' · ')}`
      if (!n.isSubNumber && subCount !== undefined && subLimit !== undefined) {
        text += `\n➕ شماره‌های اضافه‌شده : ${subCount} / ${subLimit}`
      }
      if (n.features?.ivr?.enabled && Object.keys(n.features.ivr.options || {}).length === 0) {
        text += `\n\n⚠️ <b>IVR فعال است اما ناقص است</b> — هیچ گزینه منویی وجود ندارد. تماس‌گیرندگان از منو رد می‌شوند و به پیام‌گیر می‌روند. روی <b>🤖 IVR / مرکز تلفن خودکار</b> ضربه بزنید تا گزینه‌ها اضافه کنید.`
      }
      if (hasVoice) text += `\n\n🌐 <a href="${CALL_PAGE_URL}">تماس و دریافت در مرورگر</a>`
      const lastChanged = formatRelativeTime(n.updatedAt, 'fr')
      if (lastChanged) text += `\n<i>🕒 آخرین تغییر : ${lastChanged}</i>`
      return text
},
    // ── Sub-number texts ──
    subNumberLimitReached: (plan, limit) => `⚠️ شما به حداکثر تعداد شماره‌های قابل افزودن در پلن <b>${plan}</b> رسیده‌اید (${limit} شماره).\n\nبرای شماره‌های بیشتر به پلن بالاتر ارتقا دهید.`,
    subNumberOrderSummary: (number, country, parentNumber, price, parentPlan) => `📋 <b>خلاصه سفارش شماره اضافی</b>\n\n📞 جدید : ${formatPhone(number)} · ${country}\n🔗 افزوده‌شده به : ${formatPhone(parentNumber)} (پلن ${parentPlan})\n💰 قیمت : <b>$${typeof price === 'number' ? price.toFixed(2) : price}/ماه</b>\n\n⚡ اشتراک دقیقه و SMS با پلن والد\n🔑 اطلاعات SIP اختصاصی شامل می‌شود`,
    subActivated: (number, parentNumber, price, sipUser, sipDomain, expiry) => `🎉 <b>شماره اضافی افزوده شد!</b>\n\n📞 شماره : ${formatPhone(number)}\n🔗 مرتبط با : ${formatPhone(parentNumber)}\n💰 قیمت : $${typeof price === 'number' ? price.toFixed(2) : price}/ماه\n📅 تمدید : ${expiry}\n\n━━━ <b>اطلاعات SIP</b> ━━━\n🌐 سرور : ${sipDomain}\n👤 کاربر : ${sipUser}\n🔑 رمز عبور : ●●●●●●●● (از 🔑 اطلاعات SIP برای نمایش استفاده کنید)\n📡 پورت : 5060 (UDP/TCP) | 5061 (TLS)\n\n━━━ <b>تنظیمات سریع</b> ━━━\n• مرورگر : <a href="${CALL_PAGE_URL}">${CALL_PAGE_URL.replace('https://', '')}</a>\n• نرم‌افزار تلفن : Zoiper/Ooma با اطلاعات SIP\n• دقیقه و SMS مشترک با پلن والد`,
    adminSubPurchase: (name, number, parentNumber, price, paymentMethod) => `➕ <b>شماره افزوده شد</b>\n👤 ${name}\n📞 ${maskPhone(number)} → ${maskPhone(parentNumber)}\n💰 $${price} · ${paymentMethod}`,
    adminSubPurchasePrivate: (name, number, parentNumber, price, paymentMethod) => `➕ <b>شماره افزوده شد</b>\n👤 ${name}\n📞 جدید : ${formatPhone(number)}\n🔗 والد : ${formatPhone(parentNumber)}\n💰 $${price}/ماه · ${paymentMethod}`,
    
    // Sub-number flow messages
    subAddNumberHeader: (plan, parentNumber) => `➕ <b>افزودن شماره به پلن ${plan.charAt(0).toUpperCase() + plan.slice(1)}</b>\n📞 والد : ${formatPhone(parentNumber)}\n\n🌍 کشور شماره جدید خود را انتخاب کنید :`,
    subNumbersAvailable: '📱 <b>شماره اضافی — موجود</b>',
    subNumberArea: (area) => `📱 <b>شماره اضافی — منطقه ${area}</b>`,
    subNumberSelected: (location) => `📱 <b>شماره اضافی — ${location}</b>`,
    bulkIvrSupport: '☎️ = پشتیبانی از IVR انبوه',
    tapToSelect: 'برای انتخاب ضربه بزنید :',
    
    // Call Forwarding
    forwardingStatus: (number, config, walletBal) => {
      const status = config?.enabled ? '✅ فعال' : '❌ غیرفعال'
      let text = `📞 <b>انتقال تماس</b> — ${formatPhone(number)}\n\nوضعیت : ${status}`
      if (config?.enabled) {
        text += `\n📲 ${formatPhone(config.forwardTo)} · ${config.mode}`
        text += `\n🎵 موسیقی انتظار : ${config.holdMusic ? 'بله' : 'خیر'}`
        text += `\n🔁 شماره‌های پشتیبان : ${(config.backups || []).length ? config.backups.map(formatPhone).join(', ') : 'هیچ‌کدام'}`
      }
      const rate = config?.forwardTo && config.forwardTo.startsWith('+1') ? OVERAGE_RATE_MIN : CALL_FORWARDING_RATE_MIN
      text += `\n💳 از کیف پول با نرخ $${rate}/دقیقه کسر می‌شود`
      if (walletBal !== undefined) text += ` · 💳 $${walletBal.toFixed(2)}`
      return text
    },
   enterForwardNumber: (walletBal) => {
      let text = `شماره انتقال را با کد کشور وارد کنید (مثال: +14155551234)\n💰 نرخ: <b>$${CALL_FORWARDING_RATE_MIN}/دقیقه</b>`
      if (walletBal !== undefined) {
        text += ` · 💳 $${walletBal.toFixed(2)}`
        if (walletBal < CALL_FORWARDING_RATE_MIN) text += `\n⚠️ ابتدا از طریق 👛 کیف پول <b>۲۵$</b> شارژ کنید.`
      }
      return text
    },
    forwardingUpdated: (number, forwardTo, mode, walletBal) => {
      let text = `✅ <b>انتقال فعال</b>\n\n📞 ${formatPhone(number)} → ${formatPhone(forwardTo)}\n📋 ${mode} · $${CALL_FORWARDING_RATE_MIN}/دقیقه`
      if (walletBal !== undefined) {
        const estMin = Math.floor(walletBal / CALL_FORWARDING_RATE_MIN)
        text += `\n💳 $${walletBal.toFixed(2)} (~${estMin} دقیقه)`
        if (walletBal < 25) text += `\n💡 برای انتقال بدون وقفه، موجودی را به <b>۲۵$</b> شارژ کنید.`
      }
      return text
    },
    forwardingBlocked: (number) => `🚫 <b>مسدود شده</b> — ${formatPhone(number)} یک مقصد پریمیوم است.\nبرای درخواست فعال‌سازی روی 💬 <b>پشتیبانی</b> بزنید.`,
    forwardingNotRoutable: (number) => `⚠️ ${formatPhone(number)} قابل مسیریابی نیست. شماره را بررسی کنید یا روی 💬 <b>پشتیبانی</b> بزنید.`,
    forwardingInsufficientBalance: (walletBal) => `🚫 <b>موجودی ناکافی</b>\n\n💳 $${(walletBal || 0).toFixed(2)} · نیاز به $${CALL_FORWARDING_RATE_MIN}/دقیقه\n\n👉 برای فعال‌سازی انتقال، از طریق 👛 کیف پول <b>۲۵$</b> شارژ کنید.`,
    forwardingDisabled: (number) => `✅ انتقال برای ${formatPhone(number)} غیرفعال شد.`,
    // SMS Settings
    smsSettingsMenu: (number, config, plan) => {
      const tg = config?.toTelegram ? '✅ بله' : '❌ خیر'
      const em = config?.toEmail ? '✅ ' + config.toEmail : '❌ خیر'
      const wh = config?.webhookUrl ? '✅ تنظیم شده' : '❌ تنظیم نشده'
      const canEmail = canAccessFeature(plan, 'smsToEmail')
      const canWebhook = canAccessFeature(plan, 'smsWebhook')
      const planName = plan ? plan.charAt(0).toUpperCase() + plan.slice(1) : 'نامشخص'
      return `📩 <b>تنظیمات SMS دریافتی</b> برای <b>${formatPhone(number)}</b>\n\n📌 SMS ها <b>فقط دریافتی</b> هستند — پیام دریافت می‌کنید اما نمی‌توانید ارسال کنید.\n\n📲 ارسال به تلگرام: ${tg}\n📧 ارسال به ایمیل: ${canEmail ? em : `🔒 نیاز به پلن Pro یا بالاتر دارد (فعلی: ${planName})`}\n🔗 آدرس Webhook: ${canWebhook ? wh : `🔒 نیاز به پلن Pro یا بالاتر دارد (فعلی: ${planName})`}`
},
    smsToggled: (channel, state) => `${channel} اکنون ${state ? '✅ فعال' : '❌ غیرفعال'} است`,
    // Fax Settings
    faxSettingsMenu: (number, config, provider) => {
      const tg = config?.toTelegram !== false ? '✅ بله' : '❌ خیر'
      if (provider === 'twilio') {
        return `📠 <b>تنظیمات فکس</b> برای <b>${formatPhone(number)}</b>\n\n⚠️ <b>فکس برای این نوع شماره در دسترس نیست.</b>\nارائه‌دهنده سرویس فکس را متوقف کرده است. فکس‌های ورودی قابل دریافت نیستند.\n\nبرای استفاده از فکس، یک شماره سازگار با فکس از یک ارائه‌دهنده پشتیبانی‌شده خریداری کنید.`
      }
      return `📠 <b>تنظیمات فکس</b> برای <b>${formatPhone(number)}</b>\n\nفکس‌های ورودی به صورت PDF دریافت و به این چت تلگرام ارسال می‌شوند.\n\n📲 ارسال به تلگرام : ${tg}`
    },
    faxToggled: (state) => `📠 فکس به تلگرام اکنون ${state ? '✅ بله' : '❌ خیر'} است`,
    faxReceived: (from, to, pages) => `📠 <b>فکس دریافت شد</b>\nاز : ${from}\nبه : ${formatPhone(to)}${pages ? `\nصفحات : ${pages}` : ''}`,
    faxFailed: (from, to, reason) => `📠 <b>خطا در فکس</b>\nاز : ${from}\nبه : ${formatPhone(to)}\nدلیل : ${reason || 'نامشخص'}`,
    enterEmail: 'آدرس ایمیل برای ارسال SMS را وارد کنید :',
    emailSet: (email) => `✅ SMS از طریق ایمیل فعال شد !\nتمام SMS‌های ورودی همچنین به <b>${email}</b> ارسال خواهند شد.`,
    enterWebhook: 'آدرس webhook خود را وارد کنید (SMS‌های ورودی به صورت JSON ارسال خواهند شد) :',
    webhookSet: (url) => `✅ آدرس Webhook تنظیم شد !\nSMS‌ها به این آدرس ارسال می‌شوند : ${url}`,
    // Voicemail
    voicemailMenu: (number, config) => {
      if (!config?.enabled) {
        return `🎙️ پیام‌گیر برای <b>${formatPhone(number)}</b>\n\nوضعیت : ❌ غیرفعال\n\nوقتی فعال باشد، تماس‌های بی‌پاسخ یک پیام خوش‌آمدگویی می‌شنوند و تماس‌گیرندگان می‌توانند پیام بگذارند.`
      }
      const tg = config.forwardToTelegram ? '✅ بله' : '❌ خیر'
      const em = config.forwardToEmail ? '✅ ' + config.forwardToEmail : '❌ خیر'
      let greetInfo = ''
      if (config.greetingType === 'custom' && config.customAudioGreetingUrl) {
        greetInfo = '🎤 صدای سفارشی'
      } else if (config.greetingType === 'custom' && config.customGreetingText) {
        greetInfo = `📝 سفارشی : "${config.customGreetingText}"`
      } else {
greetInfo = '🔊 پیش‌فرض : "شما با ' + formatPhone(number) + ' تماس گرفته‌اید. لطفاً پس از بوق پیام بگذارید."'
      }
      return `🎙️ پیام‌گیر صوتی برای <b>${formatPhone(number)}</b>\n\nوضعیت : ✅ فعال\n🎤 پیام : ${greetInfo}\n\n📲 ارسال در تلگرام : ${tg}\n📧 ارسال با ایمیل : ${em}\n⏰ زمان زنگ : ${config.ringTimeout || 25}s`
    },
    voicemailEnabled: (number) => `✅ پیام‌گیر صوتی برای ${formatPhone(number)} فعال شد !\nضبط‌ها به این چت تلگرام ارسال خواهند شد.`,
    voicemailDisabled: (number) => `✅ پیام‌گیر صوتی برای ${formatPhone(number)} غیرفعال شد.`,
    vmGreetingMenu: (number, vm) => {
      let current = ''
      if (vm?.greetingType === 'custom' && vm?.customAudioGreetingUrl) {
        current = '🎤 صدای سفارشی\n📎 فایل صوتی بارگذاری شده'
      } else if (vm?.greetingType === 'custom' && vm?.customGreetingText) {
        current = `📝 متن سفارشی : "${vm.customGreetingText}"`
      } else {
        current = `🔊 پیش‌فرض : "شما با ${formatPhone(number)} تماس گرفته‌اید. لطفاً پس از بوق پیام بگذارید."`
      }
      return `🔊 <b>پیام خوش‌آمدگویی</b> برای <b>${formatPhone(number)}</b>\n\nفعلی : ${current}\n\nیک گزینه انتخاب کنید :`
    },
    vmSendAudioPrompt: '🎤 <b>پیام صوتی سفارشی</b>\n\nیک پیام صوتی یا فایل صوتی به عنوان پیام خوش‌آمدگویی ارسال کنید.\n\nتماس‌گیرندگان این صدا را هنگام رسیدن به پیام‌گیر شما می‌شنوند.\n\n<i>نکته : یک پیام حرفه‌ای ضبط کنید مثل "سلام، شما با [نام] تماس گرفته‌اید. در حال حاضر نمی‌توانم پاسخ دهم. پس از بوق پیام بگذارید."</i>',
    vmAudioSaved: '✅ پیام صوتی سفارشی ذخیره شد ! تماس‌گیرندگان اکنون پیام شما را خواهند شنید.',
    vmDefaultRestored: '✅ پیام خوش‌آمدگویی به متن پیش‌فرض بازنشانی شد.',
    vmTextGreetingPrompt: 'یک متن پیام خوش‌آمدگویی سفارشی وارد کنید (با صدای مصنوعی خوانده می‌شود) :',
    vmTextGreetingSet: (text) => `✅ متن سفارشی ذخیره شد !\n\n"${text}"`,
    // SIP
    sipCredentialsMsg: (number, username, domain) => `🔑 اطلاعات SIP برای <b>${formatPhone(number)}</b>\n\n🌐 سرور SIP : ${domain}\n👤 کاربر : <code>${username}</code>\n🔑 رمز عبور : ●●●●●●●●\n📡 پورت‌ها : 5060 (UDP/TCP) · 5061 (TLS)\n🎵 کدک‌ها : G.711μ, G.711a, Opus`,
    sipRevealed: (password) => `🔑 رمز عبور : <code>${password}</code>\n\n⚠️ همین الان ذخیره کنید — این پیام در ۳۰ ثانیه حذف خواهد شد.`,
    sipReset: (password) => `✅ رمز عبور SIP بازنشانی شد !\n\n🔑 رمز عبور جدید : <code>${password}</code>\n\n⚠️ همین الان ذخیره کنید. این رمز را روی تمام دستگاه‌های SIP خود به‌روز کنید.`,
    softphoneGuide: (domain) => `📖 <b>راهنمای پیکربندی SIP</b>

<b>🌐 مرورگر (ساده‌ترین روش)</b>
مستقیماً از مرورگر خود تماس بگیرید :
<a href="${CALL_PAGE_URL}">${CALL_PAGE_URL.replace('https://', '')}</a>
بدون نیاز به ثبت‌نام یا نصب برنامه.

<b>📱 اپ‌های سافت‌فون — پیشنهادی</b>
از یک سافت‌فون تک‌خطی استفاده کنید (یک دستگاه به ازای هر شناسه) :
• <b>Linphone</b> — iOS / Android / Mac / Windows / Linux (رایگان)
• <b>Zoiper</b> — iOS / Android / دسکتاپ (رایگان)
• <b>MicroSIP</b> — Windows (رایگان، سبک)
• <b>Bria Solo</b> — پولی، رابط کاربری شیک

<b>مراحل</b>
1. نصب اپ
2. افزودن حساب ← SIP / VoIP
3. نام کاربری + رمز عبور از 🔑 اطلاعات SIP
4. دامنه / سرور SIP : <code>${domain}</code>
5. پورت 5060 (UDP/TCP) یا 5061 (TLS) · DTMF : RFC 2833 · کدک : G.711μ
• STUN: آن را <b>خاموش</b> کنید (Zoiper: حساب → تنظیمات شبکه → STUN → خاموش). خطای Zoiper «STUN server … (57)» یعنی STUN روشن است. اگر برنامه لازم دارد: <code>${domain}</code> پورت 3478
6. ذخیره کنید و یک تماس آزمایشی بگیرید

⚠️ <b>از 3CX، FreePBX، Asterisk یا PBX دیگری استفاده می‌کنید؟</b>
شناسه SIP را به عنوان "کاربر / داخلی" اضافه نکنید — یک PBX تماس را پاسخ می‌دهد و مستقیماً به پیغام‌گیر خودش می‌فرستد (پیام "Record your message and press pound, or press star to contact the operator" و سپس "transfer failed" را خواهید شنید). آن را به عنوان <b>TRUNK SIP</b> تنظیم کنید :

<b>مثال 3CX</b>
1. SIP Trunks → Add SIP Trunk → "Generic SIP Trunk"
2. Main Trunk No. : شماره ${(process.env.CHAT_BOT_BRAND || 'Nomadly')} شما (مثال <code>+18882437690</code>)
3. Registrar / سرور / Outbound Proxy : <code>${domain}</code> · پورت <code>5060</code>
4. احراز هویت : <b>Register/Account based</b>
   Username + Auth ID : شناسه SIP شما
   رمز عبور : رمز SIP شما
5. ذخیره → Inbound Rules → New Inbound Rule → <b>مسیردهی به داخلی شما</b> (نه پیغام‌گیر)
6. Outbound Rules → داخلی‌های خود را از طریق این ترانک مسیردهی کنید
7. تنظیم و راه‌اندازی &amp; بارگذاری مجدد — یک تماس آزمایشی برقرار کنید

🧪 <b>تماس‌های آزمایشی رایگان :</b>
برای دریافت کد آزمایشی خود /testsip را اینجا ارسال کنید.

❓ گیر کردید؟ روی 💬 پشتیبانی بزنید، کمکتان می‌کنیم.`,
    // Renew
    renewMenu: (number, plan, price, expiry, autoRenewOn) => `🔄 طرح برای <b>${formatPhone(number)}</b>\n\nطرح فعلی : ${plan} — $${price}/ماه\nتاریخ تمدید : ${shortDate(expiry)}\nتمدید خودکار : ${autoRenewOn ? '✅ بله' : '❌ خیر'}`,
    // Delete
    releaseConfirm: (number) => `🗑️ <b>حذف ${formatPhone(number)} ؟</b>\n\n⚠️ <b>این عمل غیرقابل بازگشت است.</b>\n\n• شماره به طور دائمی حذف می‌شود\n• طرح ماهانه فوراً لغو می‌شود\n• تمام تنظیمات حذف می‌شوند\n• هیچ بازپرداختی برای روزهای باقیمانده انجام نمی‌شود\n\nمطمئن هستید؟`,
    releaseConfirmDigits: (digits) => `⚠️ <b>تأیید نهایی</b>\n\n۴ رقم آخر شماره را برای حذف آن تایپ کنید : <b>${digits}</b>`,
    released: (number) => `✅ ${formatPhone(number)} به طور دائمی حذف شد.\n\nطرح لغو شد. تمام تنظیمات حذف شدند.`,
    // Real-time events
    inboundSms: (to, from, body, time) => `📩 <b>پیامک دریافتی</b>\n\n📞 به : ${formatPhone(to)}\n👤 از : ${formatPhone(from)}\n🕐 ${time}\n\n💬 "${body}"`,
    missedCall: (to, from, time) => `📞 <b>تماس از دست رفته</b>\n\n📞 به : ${formatPhone(to)}\n👤 از : ${formatPhone(from)}\n🕐 ${time}`,
    callForwarded: (to, from, forwardedTo, duration, time) => `📞 <b>تماس انتقال‌یافته</b>\n\n📞 به : ${formatPhone(to)}\n👤 از : ${formatPhone(from)}\n📲 انتقال به : ${formatPhone(forwardedTo)}\n⏱️ مدت : ${formatDuration(duration)}\n🕐 ${time}`,
    newVoicemail: (to, from, duration, time) => `🎙️ <b>پیام صوتی جدید</b>\n\n📞 به : ${formatPhone(to)}\n👤 از : ${formatPhone(from)}\n⏱️ مدت : ${formatDuration(duration)}\n🕐 ${time}`,
    // Expiry
    expiryReminder: (number, days, plan, price, balance) => `🔔 <b>یادآوری تمدید</b>\n\nشماره ${formatPhone(number)} (طرح ${plan}) در <b>${days} روز${days !== 1 ? '' : ''}</b> دیگر منقضی می‌شود.\n\nموجودی کیف پول : $${balance}\nقیمت طرح : $${price}/ماه${balance < price ? '\n\n⚠️ موجودی کافی نیست. لطفاً شارژ کنید.' : ''}`,
    autoRenewed: (number, plan, price, newExpiry, oldBal, newBal) => `✅ <b>تمدید خودکار موفق</b>\n\n📞 ${formatPhone(number)}\n📦 طرح : ${plan} ($${price}/ماه)\n📅 انقضای جدید : ${shortDate(newExpiry)}\nکیف پول : $${oldBal} → $${newBal}`,
    autoRenewFailed: (number, plan, price, balance) => `❌ <b>خطا در تمدید خودکار</b>\n\n📞 ${formatPhone(number)}\n📦 طرح : ${plan} ($${price}/ماه)\n💰 کیف پول : $${balance} (نیاز به $${price})\n\n⚠️ شماره شما اکنون تعلیق شده است. ظرف ۷ روز شارژ کرده و تمدید کنید.`,
    // IVR
    ivrMenu: (number, config) => {
      if (!config?.enabled) {
        return `🤖 <b>IVR / منوی خودکار</b> برای <b>${formatPhone(number)}</b>\n\nوضعیت : ❌ غیرفعال\n\nوقتی فعال باشد، تماس‌گیرندگان یک منوی خوشامدگویی می‌شنوند و می‌توانند کلیدی را فشار دهند تا به مقصد مناسب برسند.`
      }
      const hasOptions = config.options && Object.keys(config.options).length > 0
      let text = `🤖 <b>IVR / منوی خودکار</b> برای <b>${formatPhone(number)}</b>\n\nوضعیت : ${hasOptions ? '✅ فعال' : '⚠️ فعال (ناقص)'}\n\n🎤 پیام : "${escapeHtml(config.greeting || 'پیش‌فرض')}"\n\n📋 <b>گزینه‌های منو :</b>\n`
      if (hasOptions) {
        Object.entries(config.options).forEach(([key, opt]) => {
let desc
          if (opt.action === 'forward') desc = '📲 انتقال به ' + formatPhone(opt.forwardTo)
          else if (opt.action === 'voicemail') desc = '🎙️ پیام‌صوتی'
          else if (opt.action === 'submenu') {
            const subCount = Object.keys(opt.subMenu?.options || {}).length
            const lbl = opt.label && opt.label.trim() ? opt.label.trim() : `زیرمنو ${key}`
            desc = `📂 <b>${escapeHtml(lbl)}</b> — زیرمنو (${subCount} گزینه${subCount === 1 ? '' : ''})`
          } else desc = '🔊 ' + escapeHtml(opt.message || 'پخش پیام')
          text += `  دکمه <b>${escapeHtml(key)}</b> → ${desc}\n`
        })
      } else {
        text += '  ⚠️ <b>هیچ گزینه‌ای اضافه نشده — IVR فعال نخواهد شد.</b>\n  تماس‌گیرندگان منو را نادیده می‌گیرند و مستقیماً به پیام‌صوتی می‌روند (یا اگر پیام‌صوتی غیرفعال باشد، «در دسترس نیست» می‌شنوند).\n  روی <b>➕ افزودن گزینه</b> در زیر بزنید تا حداقل یک گزینه اضافه کنید (مثلاً <code>1 forward +14155551234</code>).\n'
      }
      return text
    },
    ivrEnabled: (number) => `✅ IVR / منشی خودکار برای ${formatPhone(number)} فعال شد !\n\nتماس‌گیرندگان پیام خوش‌آمدگویی شما را می‌شنوند و می‌توانند با کلیدها پیمایش کنند.`,
    ivrDisabled: (number) => `✅ IVR / منشی خودکار برای ${formatPhone(number)} غیرفعال شد.`,
    ivrSetGreeting: 'پیام خوش‌آمدگویی IVR را وارد کنید (چیزی که تماس‌گیرندگان می‌شنوند) :\n\nمثال : "ممنون از تماس شما. برای پشتیبانی ۱، برای فروش ۲ را بفشارید، یا در خط بمانید."',
    ivrGreetingSet: (greeting) => `✅ پیام خوش‌آمدگویی IVR به‌روز شد !\n\n"${greeting}"`,
    ivrAddOption: 'کلید و عملکرد را در این قالب وارد کنید :\n\n<code>کلید عملکرد مقصد</code>\n\nمثال‌ها :\n• <code>1 forward +14155551234</code>\n• <code>2 voicemail</code>\n• <code>3 message با شما تماس خواهیم گرفت</code>\n• <code>0 forward +14155559999</code>',
    ivrOptionAdded: (key, action, destination) => `✅ گزینه IVR اضافه شد !\n\nدکمه <b>${key}</b> → ${action === 'forward' ? '📲 انتقال به ' + formatPhone(destination) : action === 'voicemail' ? '🎙️ پیام‌صوتی' : '🔊 ' + destination}`,
    ivrOptionRemoved: (key) => `✅ گزینه IVR برای کلید <b>${key}</b> حذف شد.`,
    ivrInvalidFormat: '❌ قالب نامعتبر. از این استفاده کنید :\n<code>کلید عملکرد مقصد</code>\n\nمثال : <code>1 forward +14155551234</code>',
    ivrAnalyticsReport: (number, data, labels) => {
      let text = `📊 <b>آمار IVR</b> برای <b>${formatPhone(number)}</b>\n(۳۰ روز گذشته)\n\n`
      text += `📞 مجموع تماس‌های IVR : <b>${data.totalCalls}</b>\n`
      const _labelFor = (d) => (labels && labels[d]) ? ` <i>(${escapeHtml(labels[d])})</i>` : ''
      if (data.topOption) text += `🏆 بیشترین فشار داده شده : کلید <b>${escapeHtml(data.topOption.digit)}</b>${_labelFor(data.topOption.digit)} (${data.topOption.count} بار، ${data.topOption.percent}%)\n`
      text += '\n'
      if (data.optionBreakdown.length > 0) {
       text += '📋 <b>توزیع :</b>\n'
        data.optionBreakdown.forEach(o => {
          const bar = '█'.repeat(Math.max(1, Math.round(o.percent / 10))) + '░'.repeat(Math.max(0, 10 - Math.round(o.percent / 10)))
          text += `  دکمه <b>${escapeHtml(o.digit)}</b>${_labelFor(o.digit)} : ${bar} ${o.count} (${o.percent}%)\n`
        })
        text += '\n'
      }
      if (data.recentCalls.length > 0) {
        text += '📱 <b>تماس‌های اخیر IVR :</b>\n'
        data.recentCalls.forEach(c => {
          text += `  ${formatPhone(c.from)} → دکمه <b>${escapeHtml(c.digit)}</b>${_labelFor(c.digit)} (${escapeHtml(c.action)}) ${shortDate(c.time)}\n`
        })
      }
      if (data.totalCalls === 0) text += '\nهیچ تماس IVR ثبت‌شده‌ای وجود ندارد.'
      return text
    },
    // Recording
    recordingMenu: (number, config) => {
      const enabled = config?.recording === true
      return `🔴 <b>ضبط تماس</b> برای <b>${formatPhone(number)}</b>\n\nوضعیت : ${enabled ? '✅ فعال' : '❌ غیرفعال'}\n\nوقتی فعال باشد، تمام تماس‌های ورودی و خروجی به‌صورت خودکار ضبط می‌شوند. ضبط‌ها به چت تلگرام شما ارسال می‌شوند.`
    },
    recordingEnabled: (number) => `✅ ضبط تماس برای ${formatPhone(number)} فعال شد !\n\nتمام تماس‌ها ضبط شده و به این چت ارسال می‌شوند.`,
    recordingDisabled: (number) => `✅ ضبط تماس برای ${formatPhone(number)} غیرفعال شد.`,
    // SMS Inbox
    smsInboxHeader: (number, total) => `📨 <b>صندوق SMS</b> برای <b>${formatPhone(number)}</b>\n\n${total === 0 ? 'هیچ پیامی دریافت نشده.' : `${total} پیام${total > 1 ? '' : ''} دریافت‌شده${total > 1 ? '' : ''} :`}`,
    smsInboxEntry: (i, from, name, body, time) => {
      const nameDisplay = name && name !== 'None' ? ` (${name})` : ''
      const bodyPreview = body.length > 80 ? body.substring(0, 80) + '...' : body
      return `\n<b>${i}.</b> ${formatPhone(from)}${nameDisplay}\n   💬 "${bodyPreview}"\n   🕐 ${time}\n`
    },
   smsInboxEmpty: 'هیچ پیامک ورودی برای این شماره دریافت نشده است.\n\n<i>وقتی کسی به شماره شما پیامک می‌فرستد، پیام‌ها اینجا نمایش داده می‌شوند.</i>',
    smsInboxFooter: (page, totalPages) => totalPages > 1 ? `\n📄 صفحه ${page}/${totalPages}` : '',
    btnUploadAudio: '📎 آپلود صدا',
    btnConfirm: '✅ تأیید',
    btnChangeVoice: '🎤 تغییر صدا',
    btnTransferReport: '🔗 انتقال + گزارش',
    btnReportOnly: '📊 فقط گزارش',
    btnStopCampaign: '🛑 توقف کمپین',
    btnShowStatus: '📊 نمایش وضعیت',
    btnUploadNewAudio: '📎 آپلود جدید',
    btnBack: '↩️ بازگشت',
    testMyNumber: {
      placing: (phone) => `📞 تماس با <code>${phone}</code> از یک خط آزمایشی ${(process.env.CHAT_BOT_BRAND || 'Nomadly')}… گوشی را روی سافت‌فون خود بردارید و وقتی زنگ خورد <b>1</b> را فشار دهید (حدود ۱۲ ثانیه پس از برداشتن گوشی فرصت دارید).\n\nنتیجه در ۶۰ ثانیه اینجا نمایش داده می‌شود.`,
      successDtmf: (phone) => `✅ <b>دستگاه SIP شما پاسخ داد</b> — تماس‌ها به <code>${phone}</code> از ابتدا تا انتها کار می‌کنند. گیرنده پاسخ داد و یک کلید فشرده شد.`,
      voicemail: (phone) => `⚠️ <b>پست صوتی / PBX پاسخ داد</b> روی <code>${phone}</code>.\n\nاین معمولاً به این معنی است که یک PBX (3CX، FreePBX، Asterisk…) پاسخ می‌دهد و تماس را به جای زنگ زدن داخلی شما به پست صوتی خودش هدایت می‌کند.\n\nراه‌حل: /sipguide را برای پیکربندی SIP TRUNK باز کنید، یا برای راه‌حل فوری به یک سافت‌فون تک‌خطی (Linphone، Zoiper) بروید.`,
      answeredNoDtmf: (phone) => `⚠️ <b>تماس پاسخ داده شد، اما هیچ کلیدی فشرده نشد</b> روی <code>${phone}</code> در ۱۲ ثانیه.\n\nاگر گوشی برنداشتید، شاید سافت‌فون شما تماس را دریافت نمی‌کند. اگر گوشی برداشتید اما 1 را فشار ندادید، دوباره امتحان کنید. اگر یک PBX (3CX/FreePBX) درگیر است، برای پیکربندی SIP TRUNK به /sipguide مراجعه کنید.`,
      noAnswer: (phone) => `❌ <b>بدون پاسخ</b> روی <code>${phone}</code>.\n\nمطمئن شوید سافت‌فون شما (Linphone / Zoiper / trunk 3CX) ثبت‌نام شده و آنلاین است، سپس تست را مجدداً اجرا کنید. برای کمک در پیکربندی /sipguide را باز کنید.`,
      throttled: (max) => `⏳ شما قبلاً ${max} تست روی این شماره در ۲۴ ساعت گذشته انجام داده‌اید. قبل از تست مجدد صبر کنید.`,
      inactive: (phone) => `❌ شماره <code>${phone}</code> فعال نیست — تست فقط برای شماره‌های فعال در دسترس است.`,
      placeFailed: (err) => `❌ امکان برقراری تماس آزمایشی وجود ندارد: ${err}`,
    },
    testOutboundSip: {
      listening: (phone, sipUser) => `📤 <b>تست SIP خروجی — گوش دادن به مدت ۹۰ ثانیه</b>\n\n📞 شماره: <code>${phone}</code>\n🔑 کاربر SIP: <code>${sipUser}</code>\n\nاز سافت‌فون خود، <b>هر شماره‌ای</b> را در ۹۰ ثانیه آینده شماره‌گیری کنید — موبایل خودتان ایده‌آل است.\n\n💡 تماس به صورت ایمن رهگیری می‌شود: <b>هیچ کسری از کیف پول</b>، <b>هیچ شاخه PSTN</b> برقرار نخواهد شد. ما فقط بررسی می‌کنیم که مسیر خروجی سافت‌فون شما با اطلاعات SIP صحیح به سرورهای ما می‌رسد.\n\nنتیجه به محض رسیدن تماس شما نمایش داده می‌شود.`,
      success: (phone, sipUser, provider, destination, elapsedSec) => `✅ <b>SIP خروجی تأیید شد</b>\n\nسافت‌فون شما با موفقیت یک تماس خروجی برقرار کرد.\n\n📞 شماره: <code>${phone}</code>\n🔑 کاربر SIP: <code>${sipUser}</code>\n🌐 اپراتور: <code>${provider}</code>\n📍 شماره‌گیری کردید: <code>${destination}</code>\n⏱️ تأخیر تا سرورهای ما: ${elapsedSec}s\n\n💡 تماس رهگیری شد — بدون کسر، بدون شاخه PSTN. مسیر SIP خروجی شما از ابتدا تا انتها کار می‌کند.`,
      timeout: (phone) => `❌ <b>هیچ تماس SIP خروجی شناسایی نشد</b> روی <code>${phone}</code> در ۹۰ ثانیه.\n\nدلایل احتمالی:\n• سافت‌فون ثبت‌نام نشده — چراغ ثبت‌نام را در Linphone/Zoiper بررسی کنید\n• اطلاعات SIP اشتباه — نام کاربری + رمز عبور را از طریق <b>🔑 اطلاعات SIP</b> بررسی کنید\n• فایروال که UDP 5060 / ترافیک SIP را مسدود می‌کند\n• PBX (3CX / FreePBX) که به اشتباه به جای SIP TRUNK به عنوان کاربر/داخلی پیکربندی شده — به /sipguide مراجعه کنید\n\nپس از مشاهده "ثبت‌نام شده" در سافت‌فون، تست را مجدداً اجرا کنید.`,
      throttled: (max) => `⏳ شما قبلاً ${max} تست SIP خروجی روی این شماره در ۲۴ ساعت گذشته انجام داده‌اید. بعداً دوباره امتحان کنید.`,
      inactive: (phone) => `❌ شماره <code>${phone}</code> فعال نیست — تست SIP خروجی فقط برای شماره‌های فعال در دسترس است.`,
      noSipConfigured: (phone) => `❌ هیچ اطلاعات SIP روی <code>${phone}</code> وجود ندارد. ابتدا SIP را از طریق <b>🔑 اطلاعات SIP</b> پیکربندی کنید، سپس دوباره امتحان کنید.`,
    },
  },
}

/** Get translated txt object for a language (falls back to English for missing keys) */
function getTxt(lang) {
  if (!lang || lang === 'en') return txt
  const translations = txtI18n[lang]
  if (!translations) return txt
  // Return a proxy-like merged object: translated values override English
  return new Proxy(txt, {
    get(target, prop) {
      if (Object.prototype.hasOwnProperty.call(translations, prop)) return translations[prop]
      return target[prop]
    }
  })
}

function getMsg(lang) {
  return msg[lang] || msg.en
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// Call-flow summary — single source of truth for "what happens when someone calls?"
// Mirrors the priority order in voice-service.js → handleCallAnswered():
//   1. Forwarding(always) — overrides everything (IVR, SIP, VM all skipped)
//   2. IVR — runs if enabled (with options) and forwarding is not "always"
//   3. Forwarding(busy/no_answer) — only reached when IVR is NOT primary
//   4. SIP ring — only reached when IVR is NOT primary
//   5. Voicemail — only reached when nothing else handled the call
//   6. Missed
// Returns: { primary, secondary, skippedFeatures, dormantFeatures, ... }
//   primary    — dominant routing action ('forward_always','ivr','forward_busy',
//                'forward_no_answer','sip_ring','voicemail','missed')
//   secondary  — deterministic fall-throughs after primary (e.g. SIP→Voicemail)
//   skippedFeatures — features ENABLED but FULLY OVERRIDDEN by primary (e.g. IVR while
//                     Always-Forward is on — they are pre-empted by an unconditional override)
//   dormantFeatures — features ENABLED but PRE-EMPTED by primary's routing logic so their
//                     trigger conditions never get checked (e.g. forward(busy) while IVR is on —
//                     IVR returns first, the busy check is never reached). These are softer
//                     warnings than 'skipped' — the user might still want to keep them for
//                     when they later toggle off the primary.
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
function getCallRouteSummary(num) {
  const f = num?.features || {}
  const fwd = f.callForwarding || {}
  const ivr = f.ivr || {}
  const vm = f.voicemail || {}
  const plan = num?.plan || 'starter'
  const hasFwd = !!(fwd.enabled && fwd.forwardTo)
  const fwdMode = fwd.mode || 'always'
  const ivrOptionCount = ivr.options ? Object.keys(ivr.options).length : 0
  const hasIvr = !!(ivr.enabled && canAccessFeature(plan, 'ivr') && ivrOptionCount > 0)
  // IVR is "broken" if enabled but has no options — it's a misconfig, not a primary action
  const hasBrokenIvr = !!(ivr.enabled && canAccessFeature(plan, 'ivr') && ivrOptionCount === 0)
  const hasSip = !!num?.sipUsername && !num?.sipDisabled
  const hasVm = !!(vm.enabled && canAccessFeature(plan, 'voicemail'))

  const skipped = []
  const dormant = []
  let primary, secondary = []

  if (hasFwd && fwdMode === 'always') {
    primary = { action: 'forward_always', forwardTo: fwd.forwardTo }
    if (hasIvr || hasBrokenIvr) skipped.push('ivr')
    if (hasSip) skipped.push('sip_ring')
    if (hasVm) skipped.push('voicemail')
  } else if (hasIvr) {
    primary = { action: 'ivr', options: ivr.options, optionCount: ivrOptionCount }
    // Top-level forward(busy/no_answer) — DORMANT under IVR (IVR returns before the busy/no-answer
    // check is reached in handleCallAnswered). Surface as dormant so user knows it doesn't fire.
    if (hasFwd && fwdMode === 'busy') dormant.push({ feature: 'forward_busy', forwardTo: fwd.forwardTo })
    if (hasFwd && fwdMode === 'no_answer') dormant.push({ feature: 'forward_no_answer', forwardTo: fwd.forwardTo, ringTimeout: fwd.ringTimeout || 25 })
    // SIP ring & voicemail — also dormant under IVR (IVR returns; they only fire if user later disables IVR)
    if (hasSip) dormant.push({ feature: 'sip_ring' })
    if (hasVm) dormant.push({ feature: 'voicemail' })
  } else if (hasFwd && fwdMode === 'busy') {
    primary = { action: 'forward_busy', forwardTo: fwd.forwardTo }
    if (hasSip) secondary.push({ action: 'sip_ring' })
    if (hasVm) secondary.push({ action: 'voicemail' })
  } else if (hasFwd && fwdMode === 'no_answer') {
    primary = { action: 'forward_no_answer', forwardTo: fwd.forwardTo, ringTimeout: fwd.ringTimeout || 25 }
    if (hasSip) secondary.push({ action: 'sip_ring' })
    if (hasVm) secondary.push({ action: 'voicemail' })
  } else if (hasSip) {
    primary = { action: 'sip_ring' }
    if (hasVm) secondary.push({ action: 'voicemail' })
  } else if (hasVm) {
    primary = { action: 'voicemail' }
  } else {
    primary = { action: 'missed' }
  }

  return {
    primary, secondary,
    skippedFeatures: skipped,
    dormantFeatures: dormant,
    hasFwd, hasIvr, hasBrokenIvr, hasSip, hasVm, fwdMode,
    ivrOptionCount,
  }
}

// Short label for a single IVR option's action — used inline in the call-flow preview.
// Example: { '1': {action:'forward', forwardTo:'+1...'} } → "Forward"
function _ivrOptionShortLabel(opt, lang) {
  const labels = {
    en: { forward: 'Forward', message: 'Message', voicemail: 'Voicemail' },
    fr: { forward: 'Transfert', message: 'Message', voicemail: 'Messagerie' },
    zh: { forward: '转接', message: '消息', voicemail: '语音信箱' },
    hi: { forward: 'फ़ॉरवर्ड', message: 'मैसेज', voicemail: 'वॉइसमेल' },
  }
  const tr = labels[lang] || labels.en
  return tr[opt?.action] || opt?.action || '?'
}

// "Press 1→Forward, Press 2→Message, Press 3→Voicemail" — used inside the IVR preview line.
// Caps at 3 enumerated options when there are more, e.g. "Press 1→Forward, Press 2→Message, +3 more"
function formatIvrOptionsInline(options, lang = 'en') {
  if (!options || typeof options !== 'object') return ''
  const keys = Object.keys(options).sort()
  if (keys.length === 0) return ''
  const verbs = { en: 'Press', fr: 'Touche', zh: '按', hi: 'दबाएँ' }
  const press = verbs[lang] || verbs.en
  const more = { en: 'more', fr: 'autres', zh: '更多', hi: 'और' }
  const moreLabel = more[lang] || more.en
  const cap = 3
  const shown = keys.slice(0, cap).map(k => `${press} <b>${k}</b>→${_ivrOptionShortLabel(options[k], lang)}`).join(', ')
  if (keys.length > cap) return `${shown}, +${keys.length - cap} ${moreLabel}`
  return shown
}

// Plain-English (or localized) one-liner preview of the call flow.
// Used at the top of Forwarding/IVR/Voicemail screens so users see exactly what callers experience.
function formatCallFlowPreview(num, lang = 'en') {
  const summary = getCallRouteSummary(num)
  const p = summary.primary
  const fmt = formatPhone

  const L = {
    en: {
      forwardAlways: (n) => `🧭 <b>Currently:</b> All calls auto-forward to <b>${fmt(n)}</b>. IVR & voicemail won't play.`,
      ivrFirst: () => `🧭 <b>Currently:</b> Callers hear your IVR menu first.`,
      ivrWithOptions: (opts) => `🧭 <b>Currently:</b> Callers hear your IVR menu (${opts}).`,
      ivrBroken: () => `🧭 <b>Currently:</b> IVR is enabled but has no menu options yet — callers will hang up. Add options or disable IVR.`,
      fwdBusy: (n) => `🧭 <b>Currently:</b> Calls forward to <b>${fmt(n)}</b> only when busy.`,
      fwdNoAns: (n, t) => `🧭 <b>Currently:</b> Calls forward to <b>${fmt(n)}</b> if no answer in ${t}s.`,
      sipRing: () => `🧭 <b>Currently:</b> Calls ring your SIP/softphone device.`,
      voicemail: () => `🧭 <b>Currently:</b> Callers go straight to voicemail.`,
      missed: () => `🧭 <b>Currently:</b> No features enabled — callers hear "number unavailable".`,
      skippedLabels: { ivr: 'IVR', sip_ring: 'SIP', voicemail: 'voicemail' },
      skipsLine: (labels) => `\n⚠️ ${labels.join(', ')} ${labels.length === 1 ? 'is' : 'are'} enabled but skipped.`,
      dormantLabels: { forward_busy: 'Forward-when-busy', forward_no_answer: 'Forward-on-no-answer', sip_ring: 'SIP ring', voicemail: 'Voicemail' },
      dormantLine: (labels) => `\n💤 ${labels.join(', ')} ${labels.length === 1 ? 'is' : 'are'} dormant — IVR catches every call first.`,
    },
    fr: {
      forwardAlways: (n) => `🧭 <b>Actuellement :</b> Tous les appels sont transférés vers <b>${fmt(n)}</b>. SVI et messagerie ne se déclenchent pas.`,
      ivrFirst: () => `🧭 <b>Actuellement :</b> Les appelants entendent votre menu SVI en premier.`,
      ivrWithOptions: (opts) => `🧭 <b>Actuellement :</b> Les appelants entendent votre menu SVI (${opts}).`,
      ivrBroken: () => `🧭 <b>Actuellement :</b> SVI activé mais sans option — les appelants raccrocheront. Ajoutez des options ou désactivez le SVI.`,
      fwdBusy: (n) => `🧭 <b>Actuellement :</b> Transfert vers <b>${fmt(n)}</b> en cas d'occupation.`,
      fwdNoAns: (n, t) => `🧭 <b>Actuellement :</b> Transfert vers <b>${fmt(n)}</b> sans réponse en ${t}s.`,
      sipRing: () => `🧭 <b>Actuellement :</b> Les appels font sonner votre poste SIP.`,
      voicemail: () => `🧭 <b>Actuellement :</b> Les appelants tombent directement sur la messagerie.`,
      missed: () => `🧭 <b>Actuellement :</b> Aucune fonction activée — les appelants entendent « numéro indisponible ».`,
      skippedLabels: { ivr: 'SVI', sip_ring: 'SIP', voicemail: 'messagerie' },
      skipsLine: (labels) => `\n⚠️ ${labels.join(', ')} activé(e) mais ignoré(e).`,
      dormantLabels: { forward_busy: 'Transfert-si-occupé', forward_no_answer: 'Transfert-sans-réponse', sip_ring: 'Sonnerie SIP', voicemail: 'Messagerie' },
      dormantLine: (labels) => `\n💤 ${labels.join(', ')} dormant — le SVI intercepte tous les appels.`,
    },
    zh: {
      forwardAlways: (n) => `🧭 <b>当前：</b>所有来电自动转接至 <b>${fmt(n)}</b>。IVR 与语音信箱不会播放。`,
      ivrFirst: () => `🧭 <b>当前：</b>来电首先听到您的 IVR 菜单。`,
      ivrWithOptions: (opts) => `🧭 <b>当前：</b>来电听到您的 IVR 菜单（${opts}）。`,
      ivrBroken: () => `🧭 <b>当前：</b>IVR 已启用但没有菜单选项 — 来电会直接挂断。请添加选项或关闭 IVR。`,
      fwdBusy: (n) => `🧭 <b>当前：</b>占线时转接至 <b>${fmt(n)}</b>。`,
      fwdNoAns: (n, t) => `🧭 <b>当前：</b>${t}秒未接听则转接至 <b>${fmt(n)}</b>。`,
      sipRing: () => `🧭 <b>当前：</b>来电响铃您的 SIP/软电话。`,
      voicemail: () => `🧭 <b>当前：</b>来电直接进入语音信箱。`,
      missed: () => `🧭 <b>当前：</b>未启用任何功能 — 来电将听到 "号码不可用"。`,
      skippedLabels: { ivr: 'IVR', sip_ring: 'SIP', voicemail: '语音信箱' },
      skipsLine: (labels) => `\n⚠️ 已启用但被跳过：${labels.join('、')}。`,
      dormantLabels: { forward_busy: '占线转接', forward_no_answer: '无应答转接', sip_ring: 'SIP 振铃', voicemail: '语音信箱' },
      dormantLine: (labels) => `\n💤 ${labels.join('、')}处于休眠 — IVR 拦截所有来电。`,
    },
    hi: {
      forwardAlways: (n) => `🧭 <b>अभी:</b> सभी कॉल <b>${fmt(n)}</b> पर ऑटो-फ़ॉरवर्ड होंगे। IVR और वॉइसमेल नहीं चलेंगे।`,
      ivrFirst: () => `🧭 <b>अभी:</b> कॉलर पहले आपका IVR मेनू सुनेंगे।`,
      ivrWithOptions: (opts) => `🧭 <b>अभी:</b> कॉलर आपका IVR मेनू सुनेंगे (${opts})।`,
      ivrBroken: () => `🧭 <b>अभी:</b> IVR चालू पर कोई विकल्प नहीं — कॉलर कट जाएंगे। विकल्प जोड़ें या IVR बंद करें।`,
      fwdBusy: (n) => `🧭 <b>अभी:</b> व्यस्त होने पर <b>${fmt(n)}</b> पर फ़ॉरवर्ड।`,
      fwdNoAns: (n, t) => `🧭 <b>अभी:</b> ${t}s तक उत्तर न मिले तो <b>${fmt(n)}</b> पर फ़ॉरवर्ड।`,
      sipRing: () => `🧭 <b>अभी:</b> कॉल आपके SIP/सॉफ्टफ़ोन पर बजेगा।`,
      voicemail: () => `🧭 <b>अभी:</b> कॉलर सीधे वॉइसमेल पर जाएंगे।`,
      missed: () => `🧭 <b>अभी:</b> कोई फीचर सक्रिय नहीं — "नंबर अनुपलब्ध" सुनाई देगा।`,
      skippedLabels: { ivr: 'IVR', sip_ring: 'SIP', voicemail: 'वॉइसमेल' },
      skipsLine: (labels) => `\n⚠️ चालू है पर छोड़ा जाएगा: ${labels.join(', ')}।`,
      dormantLabels: { forward_busy: 'Forward-व्यस्त', forward_no_answer: 'Forward-no-answer', sip_ring: 'SIP रिंग', voicemail: 'वॉइसमेल' },
      dormantLine: (labels) => `\n💤 ${labels.join(', ')} सुप्त — IVR सभी कॉल पहले पकड़ता है।`,
    },
  }
  const tr = L[lang] || L.en

  let line
  switch (p.action) {
    case 'forward_always': line = tr.forwardAlways(p.forwardTo); break
    case 'ivr': {
      const optsInline = formatIvrOptionsInline(p.options, lang)
      line = optsInline ? tr.ivrWithOptions(optsInline) : tr.ivrFirst()
      break
    }
    case 'forward_busy': line = tr.fwdBusy(p.forwardTo); break
    case 'forward_no_answer': line = tr.fwdNoAns(p.forwardTo, p.ringTimeout); break
    case 'sip_ring': line = tr.sipRing(); break
    case 'voicemail': line = tr.voicemail(); break
    default: line = summary.hasBrokenIvr ? tr.ivrBroken() : tr.missed()
  }

  // Skipped features (fully overridden — Always-Forward case)
  if (summary.skippedFeatures.length > 0) {
    const labels = summary.skippedFeatures.map(s => tr.skippedLabels[s] || s)
    line += tr.skipsLine(labels)
  }
  // Dormant features (pre-empted by IVR — softer warning, doesn't fire but isn't a misconfig)
  if (summary.dormantFeatures.length > 0) {
    const labels = summary.dormantFeatures.map(d => tr.dormantLabels[d.feature] || d.feature)
    line += tr.dormantLine(labels)
  }
  return line
}

module.exports = {
  btn,
  txt,
  msg,
  getMsg,
  getBtn,
  getTxt,
  getBtnLabel,
  isBtnMatch,
  btnKeyOf,
  escapeHtml,
  plans,
  plansI18n,
  planByButton,
  planFeatureAccess,
  canAccessFeature,
  planNeed,
  minPlanFor,
  PLAN_ORDER,
  bulkIvrMaintenance,
  bulkMaintenanceMsg,
  numberSearchUsCaOnly,
  setTelnyxNumbersOk,
  upgradeMessage,
  isPlanAvailable,
  comingSoonText,
  planAvailability,
  isTwilioEnabled,
  isTelnyxIntlEnabled,
  telnyxIntlCountries,
  CLOUD_COUNTRY_COUNT,
  telnyxIntlMore: _telnyxIntlMore,
  isHeldTwilioNumber,
  twilioUpgradeHoldMsg,
  countries,
  twilioCountries,
  get allCountries() { return getAllCountries() },
  get moreCountries() { return getMoreCountries() },
  includedCountries, includedTier, includedIssue, planAddon, planNumberIssue, instantNoId, botPlanCountries, botExtraCountries, botExtraOrMore, BOT_CATALOG, INCLUDED_ALL, INCLUDED_BUSINESS, PLAN_TEXTING,
  countryByName,
  botNeedsAddress,
  botUsesFixedAddress,
  BOT_END_USER_ADDRESS,
  botEndUserName,
  usAreaCodes,
  areaByLabel,
  formatPhone,
  maskPhone,
  maskPhonesInText,
  formatDuration,
  shortDate,
  generateSipUsername,
  generateSipPassword,
  PHONE_STARTER_PRICE,
  PHONE_STANDARD_PRICE,
  ENTERPRISE_PRICE,
  PHONE_PRO_PRICE,
  PHONE_BUSINESS_PRICE,
  SIP_DOMAIN,
  WEB_SIP_DOMAIN,
  getSipDomainForNumber,
  OVERAGE_RATE_SMS,
  OVERAGE_RATE_MIN,
  CALL_FORWARDING_RATE_MIN,
  CALL_CONNECTION_FEE,
  BLOCKED_FORWARDING_PREFIXES,
  isBlockedPrefix,
  SUB_NUMBER_BASE_PRICE,
  SUB_NUMBER_MARKUP,
  SUB_NUMBER_LIMITS,
  getSubNumberLimit,
  subSlotsLeft,
  getCallRouteSummary,
  formatCallFlowPreview,
  formatIvrOptionsInline,
  computeUpgradeQuote,
  callerIdUpgradeQuote,
  nextUpgradePlan,
  PLAN_UPGRADE_CREDIT_AGE_DAYS,
  PLAN_UPGRADE_CREDIT_PCT,
}
