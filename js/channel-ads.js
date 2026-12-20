'use strict'
// Automatic posts to Telegram channels, 2/day each (10:00 + 16:00 UTC), each channel's own brand.
// @Hostbay: Nomadlybot ads. @CloudIVRNet: CloudIVR ads.
// Every post gets a new visual (live screens, AI artwork, phone clips) and a punchy caption.
const fs = require('fs')
const crypto = require('crypto')
const axios = require('axios')
const studio = require('./channel-ads-studio')

// Canonical schedule (UTC). "HH:MM/brand" picks the ad brand for a slot; no suffix = the channel's own brand.
// CHANNEL_ADS_TARGETS can override, but any override is logged loudly on startup (see init).
const DEFAULT_TARGETS = '@Hostbay=10:00/nomadly,16:00/nomadly;@CloudIVRNet=10:00/cloudivr,16:00/cloudivr'
const homeBrand = (chat) => (/hostbay/i.test(chat) ? 'nomadly' : 'cloudivr')
const parseTargets = (str) => String(str).split(';')
  .map(s => { const [chat, slots = ''] = s.split('='); return { chat: chat.trim(), slots: slots.split(',').map(x => x.trim()).filter(Boolean).map(x => { const [hm, b] = x.split('/'); return { hm, brand: b === 'nomadly' || b === 'cloudivr' ? b : homeBrand(chat) } }) } })
  .filter(t => t.chat && t.slots.length)
const usingOverride = () => !!process.env.CHANNEL_ADS_TARGETS && process.env.CHANNEL_ADS_TARGETS !== DEFAULT_TARGETS
const TARGETS = () => parseTargets(process.env.CHANNEL_ADS_TARGETS || DEFAULT_TARGETS)
const POSTER_BOT = () => String(process.env.CHANNEL_ADS_BOT || 'Nomadlybot').toLowerCase()
const SITE = () => String(process.env.CLOUDIVR_PUBLIC_URL || 'https://cloudivr.net').replace(/\/+$/, '')
const BOT_LINK = () => `https://t.me/${process.env.BOT_USERNAME || 'Nomadlybot'}`
const dryRun = () => process.env.WEB_CLOUDIVR_DRY_RUN === 'true' || process.env.CHANNEL_ADS_DRY_RUN === 'true'
const PILLARS = ['how', 'feature', 'usecase', 'tip', 'new']

// CloudIVR-specific use cases (for @CloudIVRNet)
const USE_CASES = ['dental or medical clinic', 'real estate agent', 'online shop', 'small call center', 'law office', 'restaurant taking bookings', 'home services (plumber, cleaner)', 'recruiting agency', 'freelancer or consultant', 'car dealership']
// Nomadly-wide use cases (for @Hostbay — covers all products)
const NOMADLY_USE_CASES = ['affiliate marketer needing bulletproof hosting', 'startup founder who needs a business number and domain', 'digital nomad traveling the US with eSIM', 'agency managing multiple client domains', 'cold-call sales team buying phone leads', 'dropshipper running SMS campaigns', 'remote team needing VPS and cloud phones', 'freelancer building an online presence', 'small business owner who needs everything in one place', 'reseller white-labeling hosting for clients']

const WHATS_NEW = [['Emily sets up menus, calls and campaigns just by chatting', 'landing-ai'], ['AI conversation campaigns: an AI talks with each lead, then hands the interested ones to you', 'ai-campaign'], ['Free "Call me now" test call to hear your AI agent before going live', 'ai-conversations'], ['Ask Emily which plan fits your business', 'pricing'], ['Live "signed in" badges for your softphones and desk phones', 'sip'], ['Renewal dates synced to Google or Apple Calendar', 'renewals'], ['Number search answers in a second or two', 'buy']]
const NOMADLY_WHATS_NEW = [['X-Red Offshore Hosting that keeps your site clean and online', 'nm-hosting'], ['Bulletproof domains with privacy and DNS management', 'nm-domains'], ['USA eSIM for $50/month — data, calls and texts', 'nm-esim'], ['VPS and RDP servers in minutes, worldwide', 'nm-vps'], ['Targeted phone leads by area code and industry', 'nm-leads'], ['BulkSMS campaigns to US and Canada numbers', 'nm-sms'], ['Digital products: Google Workspace, Cloud accounts, SMTP', 'nm-digital'], ['URL shortener with custom domains and analytics', 'nm-shortener']]


let col = null, token = null, log = console.log, timer = null, busy = false

function facts() {
  try {
    const pc = require('./phone-config.js')
    const plans = pc.PLAN_ORDER.map(k => `${pc.plans[k].name} $${pc.plans[k].price}/mo`).join(', ')
    return `Plans: ${plans}. Keypad menu from Plus; Quick IVR, bulk and AI conversation campaigns from Pro; custom caller ID on Business. AI receptionist $0.10/min on every plan; AI conversation campaigns $0.30/min. Numbers in the US, Canada and more countries; month to month, no contract.`
  } catch (_) { return 'Plans from $50/month, month to month.' }
}

function nomadlyFacts() {
  return [
    facts(),
    'X-Red Offshore Hosting: Premium 1-week or HostPanel 30-day plans with scanner cloaking, honeypots, IP bans, WAF. Golden plan adds visitor captcha and geo-blocking.',
    'Bulletproof Domains: register and manage domains with full DNS control, privacy protection, and branded nameservers.',
    'VPS / RDP: deploy servers worldwide with SSD, choice of OS, cPanel optional. From $5/month.',
    'Phone Leads: buy targeted US phone leads by area code and niche.',
    ...(require('./bulk-esim/core').closedCached() ? [] : ['BulkSMS: send SMS campaigns to US and Canada. Upload a list, write a message, send.']),
    'USA eSIM: $50/month, data + calls + texts on T-Mobile, activate on your phone.',
    'Digital Products: Google Workspace, Google Cloud, Zoho Mail, IONOS SMTP accounts.',
    'URL Shortener: shorten links with custom domains and analytics.',
    'Payment: services can be paid in crypto (background detail only, never the subject of a post).',
    'All services managed from one Telegram bot: @Nomadlybot. Also available on the web.',
  ].join(' ')
}

const smsOpen = () => !require('./bulk-esim/core').closedCached()
const SMS_FACT = 'BulkSMS (in the web app): text US and Canada mobiles from the browser — upload a list, write once, send in minutes; free test SMS; replies come back to you; $50 per 500 SMS, 10% off when booked a day ahead.'
// BulkSMS is the featured product: while its promo is on, these channel slots carry a BulkSMS ad ('all' = every slot,
// otherwise the listed HH:MM slots). It stops by itself when BulkSMS is closed (/bulkoff) or BULK_ESIM_PROMO=false.
const SMS_SLOTS = { '@hostbay': 'all', '@cloudivrnet': ['16:00'] }
const smsSlot = (chat, hm) => { const s = SMS_SLOTS[String(chat).toLowerCase()]; return !!s && require('./promo-copy').themeEnabled('bulksms_esim') && (s === 'all' || s.includes(hm)) }
const SMS_USES = ['online shop announcing a flash sale', 'real estate agent texting new listings', 'clinic sending appointment reminders', 'restaurant texting tonight\'s special', 'agency running SMS campaigns for clients', 'sales team following up US leads', 'event organiser texting ticket holders', 'dropshipper re-engaging past buyers']

// Headline (also printed on the visual) + 1–2 short lines + an artwork scene, from the owner's OpenAI keys.
// brand 'nomadly' = a Nomadlybot ad (bot products only); 'cloudivr' = a CloudIVR ad.
async function caption(pillar, topic, extra, brand) {
  const hb = brand === 'nomadly'
  const brandName = hb ? 'Nomadly' : 'CloudIVR'
  const product = topic.product || 'cloudivr'
  const brief = { how: topic.run ? `an end-to-end "watch Emily set it up" post: ${topic.title}. The visual shows the whole flow — you ask Emily in plain words, she suggests the setup, the form is filled in, you press Save` : `"how it works" — the screen: "${topic.title}"`, feature: `a feature spotlight on "${topic.title}"`, usecase: `why a ${extra} would use ${brandName} (focus on: "${topic.title}")`, tip: `a quick tip about "${topic.title}"`, new: `"What's new": ${extra}` }[pillar]
  const productCtx = hb ? `All services run from one Telegram bot (@Nomadlybot). The post is about: ${topic.title}. Premium, confident tone.` : ''
  const fallback = { headline: (pillar === 'new' ? extra : topic.title).slice(0, 70), line: hb ? `Everything your business needs — hosting, domains, numbers, VPS — in one bot. Start on @Nomadlybot.` : 'Business numbers, keypad menus and AI calling — set up in minutes by chatting with Emily. From $50/month.', scene: hb ? `a person confidently managing their online business from a phone, ${extra || topic.title}` : `a small business owner relaxed while calls are handled for them, ${extra || topic.title}` }
  const keys = [...new Set([process.env.APP_OPEN_API_KEY, process.env.OPEN_API_KEY].filter(Boolean))]
  const systemPrompt = hb
    ? `You write short premium ad posts for the Nomadly Telegram bot @Nomadlybot (an all-in-one bot for online businesses — X-Red Offshore Hosting, bulletproof domains, VPS/RDP, phone leads, ${require('./bulk-esim/core').closedCached() ? '' : 'BulkSMS, '}digital products, USA eSIM, URL shortener). Every post is about one of these services.${require('./bulk-esim/core').closedCached() ? ' Never mention SMS, texting or BulkSMS — it is unavailable.' : ''} Never make the wallet, balance or deposits the subject — paying in crypto may be mentioned in passing at most. Do not mention CloudIVR. English. Return JSON {"headline","line","scene"}. headline: punchy hook, max 7 words, no emoji, no trailing period. line: 1–2 short sentences, max 150 characters total, concrete benefit, may end with a tiny call to action, at most 1 emoji. scene: one sentence describing an illustration for this post (people/objects/mood, no text, no screens). Never invent prices, numbers, customers or features beyond: ${nomadlyFacts()} ${productCtx} No hashtags, no links. Always call the hosting product "X-Red Offshore Hosting"; never write "anti-red", "anti red" or "antired".`
    : `You write short ad posts for the CloudIVR Telegram channel (cloud phone system for businesses: virtual numbers, keypad menus, AI receptionist, AI conversation campaigns, softphones, texting, fax${smsOpen() ? ', BulkSMS to US & Canada mobiles' : ''}). English. Return JSON {"headline","line","scene"}. headline: punchy hook, max 7 words, no emoji, no trailing period. line: 1–2 short sentences, max 150 characters total, concrete benefit, may end with a tiny call to action, at most 1 emoji. scene: one sentence describing an illustration for this post (people/objects/mood, no text, no screens). Never invent prices, numbers, customers or features beyond: ${facts()}${smsOpen() ? ` ${SMS_FACT}` : ''} Mention Emily (the in-app setup assistant) only when it fits. No hashtags, no links.`
  for (const key of keys) {
    try {
      const r = await axios.post('https://api.openai.com/v1/chat/completions', {
        model: process.env.AI_AGENT_DRAFT_MODEL || 'gpt-4.1-mini', temperature: 0.9, max_tokens: 300, response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: `Write ${brief}. Be fresh — avoid generic phrases like "game changer" or "revolutionize".` },
        ],
      }, { headers: { Authorization: `Bearer ${key}` }, timeout: 25000 })
      const j = JSON.parse(r.data.choices[0].message.content)
      const clean = (s, n) => String(s || '').replace(/<[^>]*>/g, '').trim().slice(0, n)
      if (clean(j.headline, 80).length > 5 && clean(j.line, 220).length > 10) return { headline: clean(j.headline, 80).replace(/\.$/, ''), line: clean(j.line, 220), scene: clean(j.scene, 300) || fallback.scene }
    } catch (e) { log(`[ChannelAds] caption attempt failed: ${e.message}`) }
  }
  return fallback
}

// Nomadlybot ads use the Nomadly support handle — never CloudIVR's.
const SUPPORT = (brand) => (brand === 'nomadly' ? String(process.env.CHANNEL_ADS_NOMADLY_SUPPORT || 'onarrival1') : String(process.env.CHANNEL_ADS_SUPPORT || 'CloudIVRhelp')).replace('@', '')
// Bot deep link opens the right menu (handled by "/start open_<hub>" in _index.js).
const HUB = { hosting: 'hosting', reseller: 'hosting', domains: 'domains', vps: 'vps', leads: 'leads', sms: 'bulksms', esim: 'esim', digital: 'digital', shortener: 'shortener' }
const ctaUrl = (chat, topic, brand) => brand === 'nomadly'
  ? `${BOT_LINK()}${HUB[topic?.product] ? `?start=open_${HUB[topic.product]}` : ''}`
  : `${SITE()}${topic?.cta || '/'}?utm_source=telegram&utm_medium=channel&utm_campaign=${encodeURIComponent(chat.replace('@', ''))}&utm_content=${topic?.id || ''}`
// Every post ends with the CTA link and the support handle.
const htmlText = (c, url, brand) => {
  const hb = brand === 'nomadly'
  const ctaLabel = hb ? '@Nomadlybot' : new URL(SITE()).host
  return `<b>${c.headline.replace(/[<>&]/g, '')}</b>\n${c.line.replace(/[<>&]/g, '')}\n\n👉 <a href="${url}">${ctaLabel}</a>\n💬 Support: @${SUPPORT(brand)}`
}

// Next post: rotate the 5 kinds, least-recently-used topic, random visual.
// Nomadlybot ads draw only from bot products (animated bot-chat videos + AI art); CloudIVR ads from CloudIVR screens/demos/clips.
async function plan(chat, brand = homeBrand(chat), { sms = false } = {}) {
  const hb = brand === 'nomadly'
  const done = { chat, ...(brand === homeBrand(chat) ? { brand: { $ne: hb ? 'cloudivr' : 'nomadly' } } : { brand }), status: { $in: ['posted', 'simulated'] } }
  const n = await col.countDocuments(done)
  const ti = Math.max(0, TARGETS().findIndex(t => t.chat === chat))
  const pillar = PILLARS[(n + ti * 2) % PILLARS.length]
  const recent = await col.find({ status: { $in: ['posted', 'simulated'] } }).sort({ at: -1 }).limit(40).project({ topicId: 1, sig: 1 }).toArray()
  const lastUse = (id) => { const i = recent.findIndex(r => r.topicId === id); return i < 0 ? 999 : i }
  const r = crypto.randomInt(100)

  // Screen pools: @Hostbay uses all screens (CloudIVR + Nomadly products); @CloudIVRNet uses CloudIVR only.
  const smsOff = await require('./bulk-esim/core').closed().catch(() => false)
  const noSms = (x) => !smsOff || !/sms/i.test(Array.isArray(x) ? x[1] : x.id || x)
  const allScreens = (hb ? studio.NOMADLY_SCREENS : studio.SCREENS).filter(noSms)
  const whatsNew = (hb ? NOMADLY_WHATS_NEW : WHATS_NEW).filter(noSms)
  const useCases = (hb ? NOMADLY_USE_CASES : USE_CASES).filter(u => !smsOff || !/sms/i.test(u))
  // Featured BulkSMS slot: always the BulkSMS creative; pillar, visual style and AI copy still rotate so posts stay fresh.
  const smsScreen = sms && !smsOff && allScreens.find(s => s.id === (hb ? 'nm-sms' : 'bulk-sms'))
  if (smsScreen) {
    const extra = pillar === 'usecase' ? SMS_USES[(n + ti) % SMS_USES.length] : pillar === 'new' ? (hb ? 'BulkSMS campaigns to US and Canada numbers' : 'BulkSMS: text US and Canada mobiles right from your browser') : null
    const kind = hb ? (r < 65 ? 'botclip' : 'art') : (r < 60 ? 'screen' : 'art')
    return { pillar, kind, screen: smsScreen, clip: null, demo: null, extra, topic: smsScreen, recentSigs: new Set(recent.map(x => x.sig).filter(Boolean)) }
  }

 // Nomadlybot: mostly animated bot-chat videos, some AI artwork.
  const kind = hb
    ? (r < 65 ? 'botclip' : 'art')
    : (r < 30 ? 'demo' : r < 55 ? 'series' : r < 75 ? 'screen' : r < 90 ? 'art' : 'clip')

  let extra = null, screen, clip = null, demo = null
  if (pillar === 'new') {
    const [what, id] = whatsNew[n % whatsNew.length]
    extra = what; screen = allScreens.find(s => s.id === id) || allScreens[0]
  } else {
    const pool = allScreens.filter(s => (pillar === 'usecase' || (hb && pillar === 'how') ? [pillar, 'feature'] : [pillar]).includes(s.pillar))
    screen = [...(pool.length ? pool : allScreens)].sort((a, b) => lastUse(b.id) - lastUse(a.id) || crypto.randomInt(3) - 1)[0]
    if (pillar === 'usecase') extra = useCases[(n + ti * 3) % useCases.length]
  }
  // Demos and clips only available for CloudIVR screens (they need live browser interaction)
  if (kind === 'clip') clip = [...studio.CLIPS].sort((a, b) => lastUse(b.id) - lastUse(a.id))[0]
  if (kind === 'demo' || kind === 'series') demo = [...studio.DEMOS].sort((a, b) => lastUse(b.id) - lastUse(a.id) || crypto.randomInt(3) - 1)[0]
  // If screen is a Nomadly product (no web page), force art layout
  const nomadlyProduct = screen.product && screen.product !== 'cloudivr'
  const effectiveKind = (nomadlyProduct && kind !== 'botclip' && (kind === 'screen' || kind === 'clip' || kind === 'demo' || kind === 'series') && !screen.path) ? 'art' : kind
  return { pillar: demo && effectiveKind !== 'art' ? 'how' : pillar, kind: effectiveKind, screen, clip: effectiveKind === 'clip' ? clip : null, demo: (effectiveKind === 'demo' || effectiveKind === 'series') ? demo : null, extra: demo && effectiveKind !== 'art' ? null : extra, topic: (effectiveKind === 'demo' || effectiveKind === 'series') ? (demo || screen) : (effectiveKind === 'clip' ? (clip || screen) : screen), recentSigs: new Set(recent.map(x => x.sig).filter(Boolean)) }
}

async function send(chat, media, text, url, brand) {
  const hb = brand === 'nomadly'
  const button = { inline_keyboard: [[{ text: hb ? 'Open @Nomadlybot' : 'Try CloudIVR', url }, { text: 'Support', url: `https://t.me/${SUPPORT(brand)}` }]] }
  if (media.type === 'album') {
    const fd = new FormData()
    fd.append('chat_id', chat)
    fd.append('media', JSON.stringify(media.files.map((_, i) => ({ type: 'photo', media: `attach://s${i}`, ...(i === 0 ? { caption: text, parse_mode: 'HTML' } : {}) }))))
    media.files.forEach((f, i) => fd.append(`s${i}`, new Blob([fs.readFileSync(f)]), `step-${i + 1}.jpg`))
    const r = await axios.post(`https://api.telegram.org/bot${token}/sendMediaGroup`, fd, { timeout: 120000, maxBodyLength: Infinity })
    return r.data.result[0].message_id
  }
  const video = media.type === 'video'
  const fd = new FormData()
  fd.append('chat_id', chat); fd.append('caption', text); fd.append('parse_mode', 'HTML'); fd.append('reply_markup', JSON.stringify(button))
  if (video) { fd.append('supports_streaming', 'true'); fd.append('width', '1080'); fd.append('height', '1350') }
  const fname = hb ? 'nomadly' : 'cloudivr'
  fd.append(video ? 'video' : 'photo', new Blob([fs.readFileSync(media.file)]), video ? `${fname}.mp4` : `${fname}.jpg`)
  const r = await axios.post(`https://api.telegram.org/bot${token}/${video ? 'sendVideo' : 'sendPhoto'}`, fd, { timeout: 120000, maxBodyLength: Infinity })
  return r.data.result.message_id
}

// Tells the admin a scheduled channel post did not go out.
let adminBot = null
const alertFail = (chat, slot, msg) => {
  const admin = process.env.TELEGRAM_ADMIN_CHAT_ID
  if (!adminBot || !admin || dryRun()) return
  const t = String(msg || 'unknown error').replace(/[<>&]/g, '').slice(0, 300)
  adminBot.sendMessage(admin, `⚠️ <b>Channel ad not posted</b>\n${chat} · ${String(slot).replace(/^.*?(\d{4}-\d\d-\d\dT\d\d:\d\d)$/, '$1 UTC')}\nReason: ${t}`, { parse_mode: 'HTML' }).catch(() => {})
}

// Picture-book eSIM posters (marketing/book/ads_esim.py): one in every 4 posts per channel, least recently used first.
const BOOK_ADS = [
  { id: 'book-esim-usa', headline: 'USA eSIM, instant QR code', line: 'A USA number on your own phone: unlimited calls, texts and data for $50 a month. Pay, scan, done.', web: '/app/esim', hub: 'esim' },
  { id: 'book-esim-uk', headline: 'UK eSIM, instant QR code', line: 'A UK number on your own phone: unlimited calls, texts and data. $100 one time, no renewals.', web: '/app/intl-esim', hub: 'esim' },
  { id: 'book-esim-nl', headline: 'Netherlands eSIM, instant QR code', line: 'A Dutch number on your own phone: unlimited calls, texts and data. $100 one time, no renewals.', web: '/app/intl-esim', hub: 'esim' },
  { id: 'book-bizmail', only: '@Hostbay', headline: 'Business email with a catch-all inbox', line: 'Your own address like hello@yourbrand.com. Mail to any name at your domain (sales@, info@, anything@) lands in one inbox in Telegram, and you can reply as any name. $20 a month + your domain.', hub: 'bizmail' },
]
const SRC = require('path').join(__dirname, 'channel-ads-src')
async function pickBook(chat, any = false) {
  const recent = await col.find({ chat, status: { $in: ['posted', 'simulated', 'prepared'] } }).sort({ at: -1 }).limit(30).project({ topicId: 1 }).toArray()
  if (!any && (recent.slice(0, 3).some(r => /^book-/.test(r.topicId || '')) || recent.length < 3)) return null
  const last = (id) => { const i = recent.findIndex(r => r.topicId === id); return i < 0 ? 999 : i }
  return BOOK_ADS.filter(a => !a.only || a.only.toLowerCase() === chat.toLowerCase()).sort((a, b) => last(b.id) - last(a.id))[0]
}
function bookMedia(ad) {
  const file = require('path').join(require('os').tmpdir(), `${ad.id}-${Date.now()}.jpg`)
  fs.copyFileSync(`${SRC}/${ad.id}.jpg`, file)
  return { type: 'photo', file, v: { layout: 'book', theme: 'book', font: 'book' }, live: false, thumb: fs.readFileSync(`${SRC}/${ad.id}-thumb.jpg`) }
}
const bookUrl = (chat, ad, brand) => brand === 'nomadly' || !ad.web ? `${BOT_LINK()}?start=open_${ad.hub}` : `${SITE()}${ad.web}?utm_source=telegram&utm_medium=channel&utm_campaign=${encodeURIComponent(chat.replace('@', ''))}&utm_content=${ad.id}`

async function postBook(chat, slotKey, book, brand, media, prepare) {
  const url = bookUrl(chat, book, brand)
  const text = htmlText(book, url, brand)
  const rec = { chat, brand, url, pillar: 'feature', topicId: book.id, mediaId: book.id, visual: 'book', steps: null, live: false, fallback: null, sig: sigOf(book.id, media.v), extra: null, text, thumb: media.thumb.toString('base64') }
  if (prepare) { await col.updateOne({ _id: slotKey }, { $set: { status: 'prepared', ...rec, media: { type: 'photo', file: media.file, files: null } } }); log(`[ChannelAds] prepared ${brand} ${book.id} (book) for ${chat}`); return { prepared: true } }
  if (dryRun()) { await col.updateOne({ _id: slotKey }, { $set: { status: 'simulated', ...rec } }); log(`[ChannelAds] (preview) would post ${book.id} (book) to ${chat}`); return { simulated: true, chat, pillar: 'feature', topicId: book.id, visual: 'book', text } }
  const messageId = await send(chat, media, text, url, brand)
  await col.updateOne({ _id: slotKey }, { $set: { status: 'posted', ...rec, messageId } })
  log(`[ChannelAds] posted ${brand} ${book.id} (book) to ${chat} (#${messageId})`)
  return { posted: true, chat, pillar: 'feature', topicId: book.id, visual: 'book', messageId }
}

const sigOf = (topicId, v) => `${topicId}|${v.layout}|${v.theme}|${v.font}`

// Posts one (slotKey makes it once-only across the app slots and restarts).
// prepare=true builds the visual ahead of the slot and keeps it on disk; publish() sends it on time.
async function postNow(chat = TARGETS()[0]?.chat, slotKey = `manual:${chat}:${Date.now()}`, { prepare = false, brand = homeBrand(chat), book: bookId = null, sms = false, reclaimed = false } = {}) {
  const forceBook = bookId ? BOOK_ADS.find(x => x.id === bookId) : null
  if (bookId && !forceBook) return { error: `unknown poster ${bookId}` }
  if (!reclaimed) try { await col.insertOne({ _id: slotKey, chat, brand, sms, at: new Date(), status: 'claimed' }) } catch (e) { if (e.code === 11000) return { skipped: 'already posted' }; throw e }
  let media = null, keep = false
  try {
    const book = forceBook || (sms ? null : await pickBook(chat))
    if (book) {
      media = bookMedia(book)
      const r = await postBook(chat, slotKey, book, brand, media, prepare)
      keep = !!r.prepared
      return r
    }
    const p = await plan(chat, brand, { sms })
    const cap = await caption(p.pillar, p.topic, p.extra, brand)
    for (let i = 0; i < 4; i++) {
      media = await makeRetry({ kind: p.kind, screen: p.screen, clip: p.clip, demo: p.demo, headline: cap.headline, sub: cap.line, scene: cap.scene, brand })
      if (media.type !== 'photo' || media.v.layout === 'art' || !p.recentSigs.has(sigOf(p.screen.id, media.v))) break
      fs.rmSync(media.file, { force: true })
    }
    const topicId = media.type === 'photo' ? p.screen.id : (p.demo && !media.v.fallback ? p.demo.id : (p.clip || p.screen).id)
    const url = ctaUrl(chat, p.kind === 'botclip' || brand === 'nomadly' ? p.screen : { id: topicId }, brand)
    const text = htmlText(cap, url, brand)
    const rec = { chat, brand, url, pillar: p.pillar, topicId, mediaId: topicId, visual: media.type === 'album' ? 'series' : media.type === 'video' ? (p.kind === 'demo' ? 'demo' : p.kind === 'botclip' ? 'botclip' : 'clip') : media.v.layout, steps: media.files?.length || null, live: media.live, fallback: media.v.fallback || null, sig: sigOf(topicId, media.v), extra: p.extra, text, thumb: media.thumb.toString('base64') }
    if (prepare) {
      await col.updateOne({ _id: slotKey }, { $set: { status: 'prepared', ...rec, media: { type: media.type, file: media.file || null, files: media.files || null } } })
      keep = true
      log(`[ChannelAds] prepared ${brand} ${p.pillar}/${topicId} (${rec.visual}) for ${chat}`)
      return { prepared: true }
    }
    if (dryRun()) {
      await col.updateOne({ _id: slotKey }, { $set: { status: 'simulated', ...rec } })
      log(`[ChannelAds] (preview) would post ${p.pillar}/${topicId} (${rec.visual}) to ${chat}`)
      return { simulated: true, chat, pillar: p.pillar, topicId, visual: rec.visual, text }
    }
    const messageId = await send(chat, media, text, url, brand)
    await col.updateOne({ _id: slotKey }, { $set: { status: 'posted', ...rec, messageId } })
    log(`[ChannelAds] posted ${brand} ${p.pillar}/${topicId} (${rec.visual}) to ${chat} (#${messageId})`)
    return { posted: true, chat, pillar: p.pillar, topicId, visual: rec.visual, messageId }
  } catch (e) {
    const msg = e.response?.data?.description || e.message
    // The slot still goes out: a ready-made picture-book poster instead of the failed render.
    const alt = !forceBook && media?.v?.layout !== 'book' ? await pickBook(chat, true).catch(() => null) : null
    if (alt) {
      log(`[ChannelAds] ${chat} render failed (${msg}) — posting poster ${alt.id} instead`)
      const am = bookMedia(alt)
      try {
        const r = await postBook(chat, slotKey, alt, brand, am, prepare)
        if (r.prepared) keep = true, media = am
        else fs.rmSync(am.file, { force: true })
        return r
      } catch (e2) { fs.rmSync(am.file, { force: true }); log(`[ChannelAds] poster fallback failed: ${e2.message}`) }
    }
    await col.updateOne({ _id: slotKey }, { $set: { status: 'failed', error: msg } }).catch(() => {})
    log(`[ChannelAds] post to ${chat} failed: ${msg}`)
    alertFail(chat, slotKey, msg)
    return { error: msg }
  } finally { if (!keep) for (const f of [media?.file, ...(media?.files || [])].filter(Boolean)) fs.rmSync(f, { force: true }) }
}

// Chrome sometimes dies mid-screenshot ("Session closed", "Target closed"): one fresh try before giving up.
async function makeRetry(o) {
  try { return await studio.make(o) } catch (e) {
    if (!/session closed|target closed|protocol error|browser has disconnected|connection closed/i.test(e.message || '')) throw e
    log(`[ChannelAds] render crashed (${e.message}) — retrying once`)
    await new Promise(r => setTimeout(r, 3000))
    return studio.make(o)
  }
}

// Sends a prepared post; if its files are gone (e.g. server moved), it is rebuilt and sent now.
async function publish(doc) {
  const m = doc.media || {}, files = [m.file, ...(m.files || [])].filter(Boolean)
  if (!files.length || !files.every(f => fs.existsSync(f))) { await col.deleteOne({ _id: doc._id }); return postNow(doc.chat, doc._id, { brand: doc.brand || homeBrand(doc.chat), sms: !!doc.sms }) }
  try {
    if (dryRun()) { await col.updateOne({ _id: doc._id }, { $set: { status: 'simulated' }, $unset: { media: '' } }); log(`[ChannelAds] (preview) would post prepared ${doc.topicId} to ${doc.chat}`); return { simulated: true } }
    const brand = doc.brand || homeBrand(doc.chat)
    const messageId = await send(doc.chat, m, doc.text, doc.url || ctaUrl(doc.chat, { id: doc.topicId }, brand), brand)
    await col.updateOne({ _id: doc._id }, { $set: { status: 'posted', messageId, postedAt: new Date() }, $unset: { media: '' } })
    log(`[ChannelAds] posted ${doc.pillar}/${doc.topicId} (${doc.visual}) to ${doc.chat} (#${messageId})`)
    return { posted: true, messageId }
  } catch (e) {
    const msg = e.response?.data?.description || e.message
    await col.updateOne({ _id: doc._id }, { $set: { status: 'failed', error: msg } }).catch(() => {})
    log(`[ChannelAds] post to ${doc.chat} failed: ${msg}`)
    alertFail(doc.chat, doc._id, msg)
    return { error: msg }
  } finally { for (const f of files) fs.rmSync(f, { force: true }) }
}

const STALE_CLAIM_MS = 20 * 60e3
async function tick() {
  if (busy) return
  busy = true
  try {
    const now = new Date(), day = now.toISOString().slice(0, 10)
    await require('./bulk-esim/core').closed().catch(() => {})
    for (const { chat, slots } of TARGETS()) {
      for (const { hm, brand } of slots) {
        const [h, m] = hm.split(':').map(Number)
        const at = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), h, m || 0)
        const key = chat === '@CloudIVRNet' ? `${day}T${hm}` : `${chat}:${day}T${hm}`
        const sms = smsSlot(chat, hm)
        let doc = await col.findOne({ _id: key }), reclaimed = false
        // A claim left behind by a restart/deploy mid-post (never prepared or posted) is taken over so the slot still goes out.
        if (doc?.status === 'claimed' && now - new Date(doc.at) > STALE_CLAIM_MS && (await col.updateOne({ _id: key, status: 'claimed', at: doc.at }, { $set: { at: now, reclaimedFrom: doc.at } })).modifiedCount) {
          log(`[ChannelAds] ${chat} ${hm}: stale claim from ${new Date(doc.at).toISOString()} taken over — retrying the slot`)
          doc = null; reclaimed = true
        }
        // Built up to 25 min early so it goes out on the minute; due and not more than 3 h late (a long outage skips the slot).
        if (!doc && now < at && at - now <= 25 * 60e3) await postNow(chat, key, { prepare: true, brand, sms, reclaimed })
        else if (now >= at && now - at < 3 * 3600e3) {
          if (!doc) await postNow(chat, key, { brand, sms, reclaimed })
          else if (doc.status === 'prepared') await publish(doc)
        }
      }
    }
  } catch (e) { log(`[ChannelAds] tick error: ${e.message}`) } finally { busy = false }
}

async function init({ db, bot, logger } = {}) {
  if (logger) log = logger
  col = db.collection('channelAdPosts')
  token = bot?.token || process.env.TELEGRAM_BOT_TOKEN_PROD
  adminBot = bot || null
  if (process.env.CHANNEL_ADS_ON === 'false' || !token) return false
  let me = null
  try { me = (await axios.get(`https://api.telegram.org/bot${token}/getMe`, { timeout: 15000 })).data.result } catch (_) { /* offline */ }
  if (!dryRun() && String(me?.username || '').toLowerCase() !== POSTER_BOT()) return false
  log(`[ChannelAds] ${dryRun() ? 'preview (simulated)' : 'live'} — ${TARGETS().map(t => `${t.chat} at ${t.slots.map(x => `${x.hm} ${x.brand}`).join(' & ')}`).join('; ')} UTC via @${me?.username || '?'}`)
  if (usingOverride()) log(`[ChannelAds] ⚠️ CUSTOM schedule from CHANNEL_ADS_TARGETS overrides the default (${DEFAULT_TARGETS}) — remove it to restore 4/day per channel (3 own brand + 1 crossover)`)
  if (timer) clearInterval(timer)
  timer = setInterval(tick, 60000); timer.unref?.()
  setTimeout(tick, 60000).unref?.()
  return true
}

const recentPosts = (limit = 20) => (col ? col.find({ _id: { $not: /^file:/ } }).sort({ at: -1 }).limit(limit).toArray() : [])
const targets = () => TARGETS()

module.exports = { BOOK_ADS, pickBook, init, postNow, tick, plan, caption, recentPosts, targets, smsSlot, ctaUrl }
