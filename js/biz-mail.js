'use strict'
// Business email for every bot user: buy a domain (normal price) or use one they own, $20/month from the wallet,
// receive + send through Resend, read and write in the Telegram mini inbox (biz-mail-app.html).
const crypto = require('crypto')
const path = require('path')
const express = require('express')
const E = require('./biz-email')
const log = (...a) => console.log('[BizMail]', ...a)

const MONTHLY = 20
const MONTH = 30 * 864e5
const GRACE = 7 * 864e5
const RESEND_DOMAIN_CAP = Number(process.env.RESEND_DOMAIN_CAP || 10)
const MAX_SEND_BYTES = 20 * 1024 * 1024
const S = { db: null, bot: null, admin: null, wallet: null, deduct: null, refund: null, ownDomains: null, onBought: null, selfUrl: '' }
const boxes = () => E.col()
const mails = () => S.db.collection('bizMail')
const drafts = () => S.db.collection('bizEmailDrafts')
const appUrl = (q = '') => `${S.selfUrl}/api/mail/app${q}`
const openBtn = (q = '', text = '📬 Open inbox') => ({ reply_markup: { inline_keyboard: [[{ text, web_app: { url: appUrl(q) } }]] } })
const NEW = '🆕 New domain + email', OWN = '🌐 Use a domain I own'
const { esc, usd, kb, CANCEL, ANY, TLD_BTNS, LOCAL_RE, WORD_RE, TLD_RE } = E
const id = () => crypto.randomBytes(9).toString('hex')

// ── Bot flow ─────────────────────────────────────────────────────────────
async function handleUser({ chatId, message, action, setAction, label }) {
  const cid = String(chatId)
  const say = (t, o = { parse_mode: 'HTML' }) => S.bot.sendMessage(chatId, t, o)
  if (message === '/inbox') {
    const mine = await boxes().find({ chatId: cid, kind: 'customer', status: { $nin: ['stopped', 'expired', 'failed'] } }).toArray()
    if (!mine.length) { await say("You don't have a business email yet. Tap 📧 Business email to set one up."); return true }
    await say(`📧 <b>Your business email</b>\n\n${mine.map(b => `• <b>${b.local}@${b._id}</b> — ${stateOf(b)}`).join('\n')}`, { parse_mode: 'HTML', ...openBtn() })
    return true
  }
  if (message === label || message === '/email') {
    const mine = await boxes().find({ chatId: cid, kind: 'customer', status: { $nin: ['stopped', 'expired', 'failed'] } }).toArray()
    await setAction('bizMail:menu')
    if (mine.length) await say(`📧 <b>Your business email</b>\n\n${mine.map(b => `• <b>${b.local}@${b._id}</b> — ${stateOf(b)}`).join('\n')}`, { parse_mode: 'HTML', ...openBtn() })
    await say(`${mine.length ? 'Add another address' : '📧 <b>Business email</b> — your own address like hello@yourbrand.com, with a full inbox inside Telegram.'}\n\n📥 <b>Catch-all inbox:</b> every address at your domain works — hello@, sales@, john@, anything@ — with no setup. All of it lands in one inbox here in Telegram.\n📤 <b>Send as any name:</b> reply from hello@, support@ or any other name at your domain.\n📬 Read, reply, forward and attach files from the 📬 Inbox button.\n\n💵 Domain at its normal price + <b>${usd(MONTHLY)}/month</b> for email (from your wallet).`, kb([NEW, OWN, CANCEL]))
    return true
  }
  if (!String(action || '').startsWith('bizMail:')) return false
  if (message === CANCEL || /^(cancel|back)$/i.test(message)) { await setAction('none'); await say('Cancelled.', { reply_markup: { remove_keyboard: true } }); return true }
  const d = await drafts().findOne({ _id: `u:${cid}` }) || {}
  const save = (x) => drafts().updateOne({ _id: `u:${cid}` }, { $set: { ...x, at: new Date() } }, { upsert: true })
  if (action === 'bizMail:menu') {
    if (message === NEW) { await save({ mode: 'new', domain: null }); await setAction('bizMail:local'); await say('Type the name before @ (e.g. hello, info, support), or tap one:', kb(['hello', 'info', 'support', 'contact', CANCEL])); return true }
    if (message === OWN) {
      const used = new Set((await boxes().find({ status: { $nin: ['stopped', 'expired', 'failed'] } }, { projection: { _id: 1 } }).toArray()).map(x => x._id))
      const own = (await S.ownDomains(chatId)).filter(x => !used.has(x))
      if (!own.length) { await say('You have no domains with us yet that could take email. Tap 🆕 New domain + email instead.'); return true }
      await setAction('bizMail:own')
      await say('Pick the domain for your email:', kb([...own.slice(0, 20).map(x => `🌐 ${x}`), CANCEL]))
      return true
    }
    await say('Tap one of the options below.'); return true
  }
  if (action === 'bizMail:own') {
    const dom = message.replace(/^🌐 /, '').trim().toLowerCase()
    if (!(await S.ownDomains(chatId)).includes(dom)) { await say('Tap one of your domains below.'); return true }
    await save({ mode: 'own', domain: dom }); await setAction('bizMail:local')
    await say(`Type the name before @${dom} (e.g. hello, info), or tap one:`, kb(['hello', 'info', 'support', 'contact', CANCEL]))
    return true
  }
  if (action === 'bizMail:local') {
    const local = String(message || '').trim().toLowerCase()
    if (!LOCAL_RE.test(local)) { await say('Use letters, numbers, dots or dashes only (e.g. hello). Try again:'); return true }
    await save({ local })
    if (d.mode === 'own') return confirmOwn(chatId, { ...d, local }, setAction, say)
    await setAction('bizMail:word')
    await say('Type the <b>name for your domain</b> — a word or brand (e.g. <code>swiftpay</code>) or a full domain (e.g. <code>swiftpay.com</code>):', kb([CANCEL]))
    return true
  }
  if (action === 'bizMail:word' || (action === 'bizMail:pick' && !message.startsWith('🌐 '))) {
    const raw = String(message || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\s+/g, '')
    const [word, ...rest] = raw.split('.'), tld = rest.join('.')
    if (!WORD_RE.test(word) || (tld && !/^[a-z]{2,24}(\.[a-z]{2,3})?$/.test(tld))) { await say('Use letters, numbers or dashes (e.g. swiftpay or swiftpay.com). Try again:'); return true }
    if (tld) return showNew(chatId, d, word, tld, `${word}.${tld}`, setAction, say, save)
    await save({ word }); await setAction('bizMail:tld')
    await say(`Which ending do you prefer for <b>${esc(word)}</b>? Tap one, type another (e.g. <code>.shop</code>), or find the cheapest:`, kb([...TLD_BTNS, CANCEL]))
    return true
  }
  if (action === 'bizMail:tld') {
    const t = message === ANY ? null : String(message || '').trim().toLowerCase().replace(/^\./, '')
    if (t !== null && !TLD_RE.test(t)) { await say(`Type an ending like .com or .shop, or tap ${ANY}.`); return true }
    return showNew(chatId, d, d.word, t, null, setAction, say, save)
  }
  if (action === 'bizMail:pick') {
    const pick = (d.options || []).find(o => message.startsWith(`🌐 ${o.domain} `))
    if (!pick) { await say('Tap one of the domains below.'); return true }
    await save({ pick }); await setAction('bizMail:confirm')
    await say(`<b>${pick.domain}</b>\n• Domain: ${usd(pick.price)} for the first year (no auto-renew)\n• Email: ${usd(MONTHLY)}/month from your wallet\n• Address: <b>${esc(d.local)}@${pick.domain}</b> \n• <b>Catch-all:</b> mail to <i>any</i> name @${pick.domain} (sales@, info@, you@…) arrives in the same inbox, and you can send as any name\n\n<b>Pay ${usd(pick.price + MONTHLY)} now</b>?`, kb([payLabel(pick.price + MONTHLY), CANCEL]))
    return true
  }
  if (action === 'bizMail:confirm') {
    const total = d.mode === 'own' ? MONTHLY : (d.pick?.price || 0) + MONTHLY
    if (message !== payLabel(total)) { await say('Tap the Pay button or ❌ Cancel.'); return true }
    await setAction('none')
    await say('⏳ Setting up your business email…', { reply_markup: { remove_keyboard: true } })
    await say(await (d.mode === 'own' ? buyOwn(chatId, d) : buyNew(chatId, d)).catch(e => { log(`buy ${cid}: ${e.message}`); return '❌ Something went wrong. If you were charged, it has been refunded.' }), { parse_mode: 'HTML' })
    return true
  }
  return false
}
const payLabel = (n) => `✅ Pay ${usd(n)}`
const stateOf = (b) => ({ ready: '✅ live', verifying: '⏳ setting up', paused: '⏸ paused — top up your wallet', email_failed: '⚠️ setup problem' })[b.status] || b.status

async function showNew(chatId, d, word, tld, exact, setAction, say, save) {
  if (!word) { await setAction('bizMail:word'); await say('Type the name for your domain:'); return true }
  await say(`🔎 Finding domains for <b>${esc(word)}</b>${tld ? ` ending in <b>.${esc(tld)}</b>` : ''}…`)
  const options = await E.suggest(word, tld, exact, true)
  if (!options.length) { await setAction('bizMail:word'); await say(`Nothing available${tld ? ` with .${esc(tld)}` : ''} for “${esc(word)}”. Type another name:`, kb([CANCEL])); return true }
  await save({ word, tld, options }); await setAction('bizMail:pick')
  const taken = exact && !options.some(o => o.domain === exact) ? `⚠️ ${esc(exact)} isn't available.\n\n` : ''
  await say(`${taken}Available domains (first-year price, + ${usd(MONTHLY)}/month email):\n\n${options.map(o => `• <b>${o.domain}</b> — ${usd(o.price)}`).join('\n')}\n\nTap one, or type another name:`, kb([...options.map(o => `🌐 ${o.domain} — ${usd(o.price)}`), CANCEL]))
  return true
}

async function confirmOwn(chatId, d, setAction, say) {
  await setAction('bizMail:confirm')
  await say(`<b>${esc(d.local)}@${d.domain}</b>\n• Email: ${usd(MONTHLY)}/month from your wallet\n• <b>Catch-all:</b> mail to <i>any</i> name @${d.domain} (sales@, info@, you@…) arrives in the same inbox, and you can send as any name\n⚠️ If ${d.domain} already receives email somewhere else, that stops — its mail records are replaced.\n\n<b>Pay ${usd(MONTHLY)} now</b>?`, kb([payLabel(MONTHLY), CANCEL]))
  return true
}

const full = async () => {
  const r = await E.resend('get', '/domains').catch(() => null)
  return (r?.data?.length || 0) >= RESEND_DOMAIN_CAP
}
async function charge(chatId, amount, what) {
  const r = await S.deduct(chatId, amount, { type: 'business-email', what })
  return !!r?.success
}
// Sales record (wallet history + reseller Sales dashboard): written only once the purchase went through.
const sale = (chatId, type, amount, metadata) => require('./transaction-id.js').logTransaction(S.db, { chatId, type, amount: Number(amount), currency: 'USD', status: 'completed', metadata: { product: 'business-email', ...metadata } }).catch(e => log(`sale ${type}: ${e.message}`))
const capacityNote = async () => { S.bot.sendMessage(S.admin, `⚠️ A customer tried to set up business email but the Resend plan's ${RESEND_DOMAIN_CAP} domain slots are full. Upgrade Resend or set RESEND_DOMAIN_CAP.`).catch(() => {}) }
const FULL_MSG = '😔 Business email is full right now — we are adding capacity. You were not charged; please try again later.'

async function buyNew(chatId, d) {
  if (await full()) { capacityNote(); return FULL_MSG }
  const ds = require('./domain-service')
  const fresh = await ds.checkDomainPrice(d.pick.domain, S.db).catch(() => null)
  if (!fresh?.available) return `⚠️ ${d.pick.domain} was just taken. Tap 📧 Business email to search again.`
  const total = Number(fresh.price) + MONTHLY
  if (!(await charge(chatId, total, `${d.local}@${d.pick.domain}`))) return `💰 Your wallet doesn't have ${usd(total)}. Top up and try again — you were not charged.`
  const reg = await ds.registerDomain(d.pick.domain, fresh.registrar, 'cloudflare', S.db, chatId).catch(e => ({ error: e.message }))
  if (!reg?.success) { await S.refund(chatId, total); return `❌ Couldn't register ${d.pick.domain}. ${usd(total)} was refunded to your wallet.` }
  await S.onBought(chatId, d.pick.domain)
  await sale(chatId, 'domain', fresh.price, { domain: d.pick.domain, via: 'business-email' })
  await sale(chatId, 'business-email', MONTHLY, { domain: d.pick.domain, address: `${d.local}@${d.pick.domain}` })
  if (!reg.dryRun) await ds.postRegistrationNSUpdate(d.pick.domain, reg.registrar || fresh.registrar, 'cloudflare', reg.nameservers || [], S.db).catch(e => log(`NS ${d.pick.domain}: ${e.message}`))
  return activate(chatId, d.pick.domain, d.local, reg.cfZoneId, { domainPrice: Number(fresh.price), registrar: reg.registrar || fresh.registrar, dryRun: !!reg.dryRun, origin: 'new' })
}

async function buyOwn(chatId, d) {
  if (await full()) { capacityNote(); return FULL_MSG }
  if (!(await S.ownDomains(chatId)).includes(d.domain)) return '⚠️ That domain is no longer in your account.'
  const cf = await require('./domain-service').ensureCloudflare(d.domain, S.db).catch(e => ({ error: e.message }))
  if (!cf?.cfZoneId) return `⚠️ ${d.domain} isn't on our DNS, so email can't be added. Switch it to our nameservers in 🔧 DNS Management first. You were not charged.`
  if (!(await charge(chatId, MONTHLY, `${d.local}@${d.domain}`))) return `💰 Your wallet doesn't have ${usd(MONTHLY)}. Top up and try again — you were not charged.`
  await sale(chatId, 'business-email', MONTHLY, { domain: d.domain, address: `${d.local}@${d.domain}` })
  return activate(chatId, d.domain, d.local, cf.cfZoneId, { domainPrice: 0, origin: 'own' })
}

async function activate(chatId, domain, local, zoneId, extra) {
  const now = new Date()
  const doc = { _id: domain, kind: 'customer', chatId: String(chatId), local, zoneId, status: 'verifying', createdAt: now, expiresAt: extra.origin === 'new' ? new Date(now.getTime() + 365 * 864e5) : null, billing: { monthly: MONTHLY, nextChargeAt: new Date(now.getTime() + MONTH), paidMonths: 1 }, ...extra }
  await boxes().updateOne({ _id: domain }, { $set: doc }, { upsert: true })
  if (extra.dryRun) { await boxes().updateOne({ _id: domain }, { $set: { status: 'ready' } }); return `🧪 Test mode: <b>${local}@${domain}</b> was saved as a sample (nothing really bought).` }
  try { await boxes().updateOne({ _id: domain }, { $set: { resendId: await E.setupReceiving(domain, zoneId, true) } }) } catch (e) {
    await boxes().updateOne({ _id: domain }, { $set: { status: 'email_failed', error: e.response?.data?.message || e.message } })
    S.bot.sendMessage(S.admin, `⚠️ Business email setup failed for customer ${chatId}: ${domain} — ${e.response?.data?.message || e.message}`).catch(() => {})
    return `⚠️ ${domain} is ready, but email setup hit a problem. Our team has been told and will finish it — you won't be billed again until it works.`
  }
  return `✅ <b>${local}@${domain}</b> is being set up${extra.origin === 'new' ? ` (domain ${usd(extra.domainPrice)} + first month ${usd(MONTHLY)})` : ` (first month ${usd(MONTHLY)})`}.\nI'll message you when it's live — usually 5–30 minutes. Any address @${domain} will reach your inbox.`
}

// ── Mail storage, notices, sending ───────────────────────────────────────
const hdr = (h, k) => { if (!h) return ''; if (Array.isArray(h)) return h.find(x => String(x.name).toLowerCase() === k)?.value || ''; const key = Object.keys(h).find(x => x.toLowerCase() === k); return key ? String(h[key]) : '' }
const snippet = (html, text) => String(text || String(html || '').replace(/<(style|script|head)[\s\S]*?<\/\1>/gi, '').replace(/<[^>]+>/g, ' ')).replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160)

async function store(box, doc, attachments = []) {
  const msgId = hdr(doc.headers, 'message-id'), irt = hdr(doc.headers, 'in-reply-to'), refs = hdr(doc.headers, 'references')
  const parent = irt ? await mails().findOne({ domain: box._id, messageId: irt }, { projection: { threadId: 1 } }) : null
  const m = { _id: id(), domain: box._id, chatId: box.chatId, folder: 'inbox', from: doc.from, to: doc.to || [], cc: doc.cc || [], subject: doc.subject || '(no subject)', html: doc.html || '', text: doc.text || '', snippet: snippet(doc.html, doc.text),
    attachments: (attachments || []).map(a => ({ id: a.id, filename: a.filename, contentType: a.content_type || a.contentType, size: a.size })), resendEmailId: doc.resendEmailId || null,
    messageId: msgId || null, threadId: parent?.threadId || (refs ? refs.split(/\s+/)[0] : null) || msgId || null, read: false, starred: false, createdAt: new Date() }
  await mails().insertOne(m)
  return m
}

async function notify(box, m) {
  if (box.status === 'paused') return S.bot.sendMessage(box.chatId, `📨 New email for ${box._id} is waiting, but your mailbox is paused. Top up ${usd(MONTHLY)} in your wallet to read it.`).catch(() => {})
  return S.bot.sendMessage(box.chatId, `📨 <b>${esc(m.subject)}</b>\nFrom: ${esc(m.from)}\nTo: ${esc((m.to || []).join(', '))}\n\n${esc(m.snippet || '')}`, { parse_mode: 'HTML', ...openBtn(`?m=${m._id || ''}`, '📬 Open email') }).catch(() => {})
}

// data: images in the editor → inline (cid:) attachments so they show in Gmail/Outlook.
function inlineImages(html) {
  const att = []
  const out = String(html || '').replace(/<img([^>]*?)src=["']data:(image\/[a-z+]+);base64,([^"']+)["']/gi, (m, pre, type, b64) => {
    const cid = `img${att.length + 1}`
    att.push({ filename: `${cid}.${type.split('/')[1].replace('+xml', '')}`, content: b64, content_id: cid })
    return `<img${pre}src="cid:${cid}"`
  })
  return { html: out, att }
}
const list = (v) => (Array.isArray(v) ? v : String(v || '').split(/[,;]/)).map(x => String(x).trim()).filter(Boolean)
const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[a-z]{2,}$/i

async function send(box, b) {
  if (box.status !== 'ready') throw Object.assign(new Error(box.status === 'paused' ? 'Your mailbox is paused — top up your wallet to send.' : 'This mailbox is still being set up.'), { status: 409 })
  const to = list(b.to), cc = list(b.cc), bcc = list(b.bcc)
  const bad = [...to, ...cc, ...bcc].find(x => !EMAIL_RE.test(x.replace(/^.*<|>$/g, '')))
  if (!to.length || bad) throw Object.assign(new Error(bad ? `Not a valid address: ${bad}` : 'Add at least one recipient.'), { status: 400 })
  const local = LOCAL_RE.test(String(b.fromLocal || '').toLowerCase()) ? String(b.fromLocal).toLowerCase() : box.local
  const name = String(b.fromName || box.fromName || '').replace(/[<>"]/g, '').slice(0, 60)
  const { html, att } = inlineImages(`${b.html || ''}${box.signature ? `<br><div>${box.signature}</div>` : ''}`)
  const files = (b.attachments || []).slice(0, 10).map(a => ({ filename: String(a.filename || 'file').slice(0, 120), content: String(a.content || '') }))
  const bytes = [...att, ...files].reduce((n, a) => n + a.content.length * 0.75, 0) + html.length
  if (bytes > MAX_SEND_BYTES) throw Object.assign(new Error('Attachments are too large (20 MB max).'), { status: 400 })
  const parent = b.replyTo ? await mails().findOne({ _id: b.replyTo, domain: box._id }) : null
  const headers = parent?.messageId ? { 'In-Reply-To': parent.messageId, References: parent.messageId } : undefined
  const r = await E.resend('post', '/emails', { from: name ? `${name} <${local}@${box._id}>` : `${local}@${box._id}`, to, ...(cc.length ? { cc } : {}), ...(bcc.length ? { bcc } : {}), subject: String(b.subject || '(no subject)').slice(0, 300), html, ...(att.length || files.length ? { attachments: [...att, ...files] } : {}), ...(headers ? { headers } : {}) })
  const m = { _id: id(), domain: box._id, chatId: box.chatId, folder: 'sent', from: `${local}@${box._id}`, to, cc, bcc, subject: String(b.subject || '(no subject)'), html, text: '', snippet: snippet(html), attachments: files.map(f => ({ filename: f.filename, size: Math.round(f.content.length * 0.75) })), resendSentId: r?.id || null, messageId: null, threadId: parent?.threadId || parent?.messageId || null, read: true, starred: false, createdAt: new Date() }
  await mails().insertOne(m)
  return m
}

// Resend events for mail we sent: delivery/bounce recorded; first open and any bounce alert the sender's chat.
const EV = { 'email.delivered': 'delivered', 'email.opened': 'opened', 'email.bounced': 'bounced', 'email.complained': 'complained', 'email.delivery_delayed': 'delayed' }
async function track(event) {
  const st = EV[event?.type], rid = event?.data?.email_id
  if (!st || !rid) return
  const m = await mails().findOne({ resendSentId: rid, folder: { $ne: 'inbox' } })
  if (!m) return
  const at = new Date(event.created_at || Date.now())
  // Opens within 2 min of delivery are usually the recipient's mail scanner, not a person: recorded, not alerted.
  const scan = st === 'opened' && m.deliveredAt && at - new Date(m.deliveredAt) < 120e3
  const first = st === 'opened' ? !scan && !m.openAlertedAt : !m[`${st}At`]
  await mails().updateOne({ _id: m._id }, { $set: { [`${st}At`]: at, status: st, ...(st === 'opened' && first ? { openAlertedAt: at } : {}) }, ...(st === 'opened' ? { $inc: { opens: 1 } } : {}) })
  if (!first || !['opened', 'bounced', 'complained'].includes(st)) return
  const icon = { opened: '👀 Opened', bounced: '⚠️ Bounced (not delivered)', complained: '🚫 Marked as spam' }[st]
  S.bot.sendMessage(m.chatId, `${icon}: <b>${esc(m.subject)}</b>
To: ${esc((m.to || []).join(', '))}
From: ${esc(m.from)}`, { parse_mode: 'HTML', ...openBtn(`?m=${m._id}`, '📬 Open email') }).catch(() => {})
}

// ── Monthly billing: $20 from the wallet; short → paused, reminders for 7 days, then stopped. ──
async function bill(now = new Date()) {
  for (const b of await boxes().find({ kind: 'customer', status: { $in: ['ready', 'verifying', 'paused'] }, 'billing.nextChargeAt': { $lte: now } }).toArray()) {
    if (b.expiresAt && new Date(b.expiresAt) <= now) { await stop(b, 'expired', `⌛ ${b._id} has expired (it wasn't renewed), so ${b.local}@${b._id} has stopped.`); continue }
    if (await charge(b.chatId, MONTHLY, `${b.local}@${b._id} monthly`)) {
      await sale(b.chatId, 'business-email-renewal', MONTHLY, { domain: b._id, address: `${b.local}@${b._id}` })
      await boxes().updateOne({ _id: b._id }, { $set: { 'billing.nextChargeAt': new Date(new Date(b.billing.nextChargeAt).getTime() + MONTH), status: b.status === 'paused' ? 'ready' : b.status, pausedAt: null }, $inc: { 'billing.paidMonths': 1 } })
      S.bot.sendMessage(b.chatId, b.status === 'paused' ? `✅ ${b.local}@${b._id} is active again — ${usd(MONTHLY)} paid.` : `🧾 ${usd(MONTHLY)} paid for ${b.local}@${b._id} (next month).`).catch(() => {})
      continue
    }
    if (b.status !== 'paused') {
      await boxes().updateOne({ _id: b._id }, { $set: { status: 'paused', pausedAt: now, remindedAt: now } })
      S.bot.sendMessage(b.chatId, `⏸ ${b.local}@${b._id} is paused — your wallet doesn't have ${usd(MONTHLY)} for this month. Top up within 7 days to keep it; new emails are kept until then.`).catch(() => {})
    } else if (now - new Date(b.pausedAt) > GRACE) {
      await stop(b, 'stopped', `🛑 ${b.local}@${b._id} has stopped after 7 days without payment. New emails are no longer received.`)
    } else if (now - new Date(b.remindedAt || 0) > 864e5) {
      await boxes().updateOne({ _id: b._id }, { $set: { remindedAt: now } })
      S.bot.sendMessage(b.chatId, `⏸ Reminder: top up ${usd(MONTHLY)} to keep ${b.local}@${b._id}. It stops ${new Date(new Date(b.pausedAt).getTime() + GRACE).toISOString().slice(0, 10)}.`).catch(() => {})
    }
  }
}
async function stop(b, status, msg) {
  if (b.resendId) await E.resend('delete', `/domains/${b.resendId}`).catch(e => log(`remove ${b._id}: ${e.message}`))
  await boxes().updateOne({ _id: b._id }, { $set: { status, stoppedAt: new Date() } })
  S.bot.sendMessage(b.chatId, msg).catch(() => {})
}

// ── Mini app API (Telegram WebApp initData auth) ──────────────────────────
function tgUser(initData) {
  const p = new URLSearchParams(initData || ''), hash = p.get('hash')
  if (!hash) return null
  p.delete('hash')
  const check = [...p.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${v}`).join('\n')
  const secret = crypto.createHmac('sha256', 'WebAppData').update(S.bot.token).digest()
  const sig = crypto.createHmac('sha256', secret).update(check).digest('hex')
  if (sig.length !== hash.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(hash))) return null
  if (Date.now() / 1000 - Number(p.get('auth_date') || 0) > 86400) return null
  try { return JSON.parse(p.get('user') || 'null') } catch { return null }
}
const pubBox = (b) => ({ domain: b._id, local: b.local, status: b.status, signature: b.signature || '', fromName: b.fromName || '', nextChargeAt: b.billing?.nextChargeAt || null, expiresAt: b.expiresAt || null, admin: b.kind !== 'customer' })
const pubMail = (m, fullBody) => ({ id: m._id, domain: m.domain, folder: m.folder, from: m.from, to: m.to, cc: m.cc, subject: m.subject, snippet: m.snippet, attachments: m.attachments || [], read: m.read, starred: m.starred, createdAt: m.createdAt, threadId: m.threadId, ...(fullBody ? { html: m.html, text: m.text } : {}) })

function router() {
  const r = express.Router()
  r.get('/app', (req, res) => res.sendFile(path.join(__dirname, 'biz-mail-app.html')))
  const h = (fn) => async (req, res) => {
    const u = tgUser(req.get('X-Tg-Init'))
    if (!u?.id) return res.status(401).json({ error: 'Open this inbox from the Telegram bot.' })
    try { await fn(req, res, String(u.id)) } catch (e) { res.status(e.status || 500).json({ error: e.status ? e.message : 'Something went wrong' }); if (!e.status) log(`api: ${e.message}`) }
  }
  const myBox = async (cid, domain) => { const b = await boxes().findOne({ _id: String(domain || ''), chatId: cid, status: { $nin: ['stopped', 'expired'] } }); if (!b) throw Object.assign(new Error('Mailbox not found'), { status: 404 }); return b }
  r.get('/api/boxes', h(async (req, res, cid) => res.json({ boxes: (await boxes().find({ chatId: cid, status: { $nin: ['stopped', 'expired', 'failed'] } }).toArray()).map(pubBox), monthly: MONTHLY })))
  r.get('/api/messages', h(async (req, res, cid) => {
    const box = await myBox(cid, req.query.box)
    if (box.status === 'paused') return res.json({ paused: true, messages: [] })
    const q = { domain: box._id }, f = String(req.query.folder || 'inbox')
    if (f === 'starred') q.starred = true; else q.folder = f
    if (req.query.q) { const rx = new RegExp(String(req.query.q).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').slice(0, 80), 'i'); q.$or = [{ subject: rx }, { from: rx }, { snippet: rx }, { to: rx }] }
    const page = Math.max(0, Number(req.query.page) || 0)
    const l = await mails().find(q, { projection: { html: 0, text: 0 } }).sort({ createdAt: -1 }).skip(page * 50).limit(51).toArray()
    res.json({ messages: l.slice(0, 50).map(m => pubMail(m)), more: l.length > 50, unread: await mails().countDocuments({ domain: box._id, folder: 'inbox', read: false }) })
  }))
  r.get('/api/messages/:id', h(async (req, res, cid) => {
    const m = await mails().findOne({ _id: req.params.id, chatId: cid })
    if (!m) return res.status(404).json({ error: 'Not found' })
    const box = await myBox(cid, m.domain)
    if (box.status === 'paused') return res.status(402).json({ error: 'Mailbox paused — top up your wallet.' })
    if (!m.read) await mails().updateOne({ _id: m._id }, { $set: { read: true } })
    const thread = m.threadId ? await mails().find({ domain: m.domain, threadId: m.threadId, _id: { $ne: m._id }, folder: { $ne: 'trash' } }, { projection: { html: 0, text: 0 } }).sort({ createdAt: 1 }).limit(30).toArray() : []
    res.json({ message: pubMail({ ...m, read: true }, true), thread: thread.map(x => pubMail(x)) })
  }))
  r.post('/api/messages/:id', h(async (req, res, cid) => {
    const set = {}
    if (typeof req.body.read === 'boolean') set.read = req.body.read
    if (typeof req.body.starred === 'boolean') set.starred = req.body.starred
    if (['inbox', 'trash', 'sent'].includes(req.body.folder)) set.folder = req.body.folder
    await mails().updateOne({ _id: req.params.id, chatId: cid }, { $set: set })
    res.json({ ok: true })
  }))
  r.get('/api/messages/:id/attachments/:n', h(async (req, res, cid) => {
    const m = await mails().findOne({ _id: req.params.id, chatId: cid }), a = m?.attachments?.[Number(req.params.n)]
    if (!a?.id || !m.resendEmailId) return res.status(404).json({ error: 'Attachment not available' })
    const d = await E.resend('get', `/emails/receiving/${m.resendEmailId}/attachments/${a.id}`)
    res.json({ url: d?.download_url || null, filename: a.filename })
  }))
  r.post('/api/send', h(async (req, res, cid) => res.json({ message: pubMail(await send(await myBox(cid, req.body.box), req.body)) })))
  r.post('/api/boxes/:domain', h(async (req, res, cid) => {
    const box = await myBox(cid, req.params.domain)
    await boxes().updateOne({ _id: box._id }, { $set: { signature: String(req.body.signature || '').slice(0, 5000), fromName: String(req.body.fromName || '').replace(/[<>"]/g, '').slice(0, 60) } })
    res.json({ ok: true })
  }))
  return r
}

function init({ db, bot, adminChatId, app, selfUrl, deduct, refund, ownDomains, onBought }) {
  Object.assign(S, { db, bot, admin: adminChatId, selfUrl: String(selfUrl || '').replace(/\/$/, ''), deduct, refund, ownDomains, onBought })
  mails().createIndex({ domain: 1, folder: 1, createdAt: -1 }).catch(() => {})
  mails().createIndex({ domain: 1, messageId: 1 }).catch(() => {})
  if (app) app.use('/mail', router())
  require('./cloudivr-web/inbound-email').setOnEvent((e) => track(e).catch(err => log(`track: ${err.message}`)))
  require('./active-slot').singletonInterval('biz-mail-billing', () => bill().catch(e => log(`billing: ${e.message}`)), 60 * 60000)
}

module.exports = { init, handleUser, store, notify, send, track, bill, tgUser, openBtn, router, inlineImages, MONTHLY }
