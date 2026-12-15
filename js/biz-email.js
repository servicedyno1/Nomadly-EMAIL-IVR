'use strict'
// Admin "📧 Create business email": admin types a word (and optionally a TLD), picks one of the cheapest domains, buy it (auto-renew off, Cloudflare DNS),
// add it to Resend for receiving only, and forward every email to any address @domain into the admin chat.
const axios = require('axios')
const log = (...a) => console.log('[BizEmail]', ...a)

// Name ideas around the admin's word, e.g. swiftpay → swiftpay, getswiftpay, swiftpayhq…
const variants = (w) => [w, `get${w}`, `${w}hq`, `my${w}`, `go${w}`, `${w}hub`, `${w}app`, `try${w}`, `${w}now`, `${w}pro`, `the${w}`, `${w}online`]
const TLDS = ['xyz', 'sbs', 'site', 'online', 'store', 'shop', 'click', 'top', 'icu', 'cfd', 'space', 'fun', 'website', 'info', 'live', 'biz', 'pro']
const LOCAL_RE = /^[a-z0-9][a-z0-9._-]{0,31}$/
const WORD_RE = /^[a-z0-9][a-z0-9-]{1,40}$/
const TLD_RE = /^[a-z]{2,24}$/
const ANY = '💸 Cheapest (any ending)'
const TLD_BTNS = [ANY, '.com', '.net', '.org', '.io', '.co', '.xyz', '.online']
const SHOW = 5
const S = { db: null, bot: null, admin: null }
const col = () => S.db.collection('bizEmailDomains')
const drafts = () => S.db.collection('bizEmailDrafts')
const resend = (method, path, data) => axios({ method, url: `https://api.resend.com${path}`, data, timeout: 20000, headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}` } }).then(r => r.data)
const kb = (rows) => ({ parse_mode: 'HTML', reply_markup: { keyboard: rows.map(r => [r]), resize_keyboard: true } })
const esc = (t) => String(t ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const CANCEL = '❌ Cancel'
const usd = (n) => `$${Number(n).toFixed(2)}`

// Cheapest available domains from the admin's word; `tld` limits them to one ending (null = any cheap ending).
// A typed full domain (swiftpay.com) is checked first.
async function suggest(word, tld = null, exact = null, sell = false) {
  const ds = require('./domain-service')
  const found = []
  const ends = tld ? [tld] : TLDS
  const names = [...new Set([...(exact ? [exact] : []), ...variants(word).flatMap(w => ends.map(t => `${w}.${t}`))])]
  // Registrars refuse bursts (HTTP 500), so 4 checks at a time; `originalPrice` is our registrar cost.
  for (let i = 0; i < names.length && found.length < SHOW * 2; i += 4) {
    const rs = await Promise.all(names.slice(i, i + 4).map(d => ds.checkDomainPrice(d, S.db).then(r => ({ domain: d, ...r })).catch(() => null)))
    for (const r of rs) { const cost = Number(sell ? r?.price : (r?.originalPrice || r?.price)); if (r?.available && cost > 0) found.push({ domain: r.domain, price: cost, registrar: r.registrar }) }
  }
  const top = found.sort((a, b) => a.price - b.price).slice(0, SHOW)
  const mine = exact && found.find(f => f.domain === exact)
  return mine && !top.includes(mine) ? [mine, ...top.slice(0, SHOW - 1)] : top
}

const fqdn = (name, domain) => (!name || name === '@' || name === domain ? domain : name.endsWith(`.${domain}`) ? name : `${name}.${domain}`)

// Resend receiving-only domain + its DNS records in the Cloudflare zone, then ask Resend to verify.
async function setupReceiving(domain, zoneId, sending = false) {
  const cf = require('./cf-service')
  const d = await resend('post', '/domains', { name: domain, capabilities: { sending: sending ? 'enabled' : 'disabled', receiving: 'enabled' } })
  for (const r of d.records || []) {
    const res = await cf.createDNSRecord(zoneId, r.type, fqdn(r.name, domain), r.value, 300, false, r.priority != null ? Number(r.priority) : undefined).catch(e => ({ success: false, errors: [{ message: e.message }] }))
    if (res?.success === false) log(`DNS ${r.type} ${r.name} for ${domain}: ${JSON.stringify(res.errors || res).slice(0, 200)}`)
  }
  await resend('post', `/domains/${d.id}/verify`).catch(e => log(`verify ${domain}: ${e.message}`))
  return d.id
}

async function buy(chatId, pick, local) {
  const ds = require('./domain-service')
  const fresh = await ds.checkDomainPrice(pick.domain, S.db).catch(() => null)
  if (!fresh?.available) return `⚠️ ${pick.domain} was just taken. Tap 📧 Create business email to see new suggestions.`
  const reg = await ds.registerDomain(pick.domain, fresh.registrar, 'cloudflare', S.db, chatId)
  if (!reg?.success) return `❌ Couldn't register ${pick.domain}: ${esc(reg?.error || reg?.message || 'registrar refused')}. Nothing was set up.`
  if (!reg.dryRun) await ds.postRegistrationNSUpdate(pick.domain, reg.registrar || fresh.registrar, 'cloudflare', reg.nameservers || [], S.db).catch(e => log(`NS update ${pick.domain}: ${e.message}`))
  const doc = { _id: pick.domain, local, chatId: String(chatId), registrar: reg.registrar || fresh.registrar, price: Number(fresh.originalPrice || fresh.price), zoneId: reg.cfZoneId || null, status: 'verifying', createdAt: new Date(), dryRun: !!reg.dryRun }
  await col().insertOne(doc)
  if (reg.dryRun) { await col().updateOne({ _id: doc._id }, { $set: { status: 'ready' } }); return `🧪 Test mode: ${pick.domain} was not really bought. <b>${local}@${pick.domain}</b> is saved as a sample.` }
  if (!doc.zoneId) return `⚠️ ${pick.domain} is registered, but its Cloudflare zone is missing, so email couldn't be set up. Ask support to finish it.`
  try { await col().updateOne({ _id: doc._id }, { $set: { resendId: await setupReceiving(pick.domain, doc.zoneId) } }) } catch (e) {
    await col().updateOne({ _id: doc._id }, { $set: { status: 'email_failed', error: e.response?.data?.message || e.message } })
    return `⚠️ ${pick.domain} is registered, but email setup failed: ${esc(e.response?.data?.message || e.message)}`
  }
  return `✅ <b>${pick.domain}</b> registered (${usd(fresh.originalPrice || fresh.price)}, auto-renew off).\n📬 Email setup started for <b>${local}@${pick.domain}</b> — any address @${pick.domain} will arrive here. I'll message you when it's live (usually 5–30 minutes).`
}

// Search + list the cheapest matches as buttons.
async function show(chatId, d, word, tld, exact, setAction, say) {
  if (!word) { await setAction('bizEmail:word'); await say('Type the name for the domain:'); return true }
  await say(`🔎 Finding the cheapest ${tld ? `<b>.${esc(tld)}</b> ` : ''}domains for <b>${esc(word)}</b>…`)
  const options = await suggest(word, tld, exact)
  if (!options.length) { await setAction('bizEmail:word'); await say(`Nothing available${tld ? ` with .${esc(tld)}` : ''} for “${esc(word)}”. Type another name:`, kb([CANCEL])); return true }
  const local = d?.local
  await drafts().updateOne({ _id: String(chatId) }, { $set: { word, tld, options } })
  await setAction('bizEmail:pick')
  const taken = exact && !options.some(o => o.domain === exact) ? `⚠️ ${esc(exact)} isn't available.\n\n` : ''
  await say(`${taken}Cheapest available domains (first year, auto-renew off):\n\n${options.map(o => `• <b>${o.domain}</b> — ${usd(o.price)} → ${esc(local)}@${o.domain}`).join('\n')}\n\nTap one, or type another name to search again:`, kb([...options.map(o => `🌐 ${o.domain} — ${usd(o.price)}`), CANCEL]))
  return true
}

// Admin chat steps. Returns true when the message was handled.
async function handle({ chatId, message, action, setAction, label }) {
  const say = (t, o = { parse_mode: 'HTML' }) => S.bot.sendMessage(chatId, t, o)
  if (message === label || message === '/bizemail') {
    await setAction('bizEmail:local')
    await say('📧 <b>New business email</b>\n\nType the main address name (the part before @), or tap one:', kb(['hi', 'hello', 'support', 'info', CANCEL]))
    return true
  }
  if (message === '/bizemails') return say(await listText(), { parse_mode: 'HTML', ...(await listKb()) }).then(() => true)
  if (!String(action || '').startsWith('bizEmail:')) return false
  if (message === CANCEL || /^(cancel|back)$/i.test(message)) { await setAction('none'); await drafts().updateOne({ _id: String(chatId) }, { $set: { options: [], pick: null, doneAt: new Date() } }); await say('Cancelled.', { reply_markup: { remove_keyboard: true } }); return true }
  const d = await drafts().findOne({ _id: String(chatId) })
  if (action === 'bizEmail:local') {
    const local = String(message || '').trim().toLowerCase()
    if (!LOCAL_RE.test(local)) { await say('Use letters, numbers, dots or dashes only (e.g. hi, hello, support). Try again:'); return true }
    await drafts().updateOne({ _id: String(chatId) }, { $set: { local, at: new Date() } }, { upsert: true })
    await setAction('bizEmail:word')
    await say(`Now type the <b>name for the domain</b> — a word or brand (e.g. <code>swiftpay</code>), or a full domain you want (e.g. <code>swiftpay.com</code>):`, kb([CANCEL]))
    return true
  }
  if (action === 'bizEmail:word') {
    const raw = String(message || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\s+/g, '')
    const [word, ...rest] = raw.split('.'), tld = rest.join('.')
    if (!WORD_RE.test(word) || (tld && !/^[a-z]{2,24}(\.[a-z]{2,3})?$/.test(tld))) { await say('Use letters, numbers or dashes (e.g. swiftpay or swiftpay.com). Try again:'); return true }
    if (tld) return show(chatId, d, word, tld, `${word}.${tld}`, setAction, say)
    await drafts().updateOne({ _id: String(chatId) }, { $set: { word } })
    await setAction('bizEmail:tld')
    await say(`Which ending do you prefer for <b>${esc(word)}</b>? Tap one, type another (e.g. <code>.shop</code>), or let me find the cheapest:`, kb([...TLD_BTNS, CANCEL]))
    return true
  }
  if (action === 'bizEmail:tld') {
    const t = message === ANY ? null : String(message || '').trim().toLowerCase().replace(/^\./, '')
    if (t !== null && !TLD_RE.test(t)) { await say(`Type an ending like .com or .shop, or tap ${ANY}.`); return true }
    return show(chatId, d, d?.word, t, null, setAction, say)
  }
  if (action === 'bizEmail:pick') {
    const pick = d?.options?.find(o => message.startsWith(`🌐 ${o.domain} `))
    if (!pick) { await setAction('bizEmail:word'); return handle({ chatId, message, action: 'bizEmail:word', setAction, label }) }
    await drafts().updateOne({ _id: String(chatId) }, { $set: { pick } })
    await setAction('bizEmail:confirm')
    await say(`<b>${pick.domain}</b>\nPrice: ${usd(pick.price)} for the first year · auto-renew off (it expires after a year)\nAddress: <b>${esc(d.local)}@${pick.domain}</b> — every address @${pick.domain} comes to this chat (receive only).\n\nBuy it?`, kb([`✅ Buy ${pick.domain} (${usd(pick.price)})`, CANCEL]))
    return true
  }
  if (action === 'bizEmail:confirm') {
    if (!d?.pick || message !== `✅ Buy ${d.pick.domain} (${usd(d.pick.price)})`) { await say('Tap ✅ Buy or ❌ Cancel.'); return true }
    await setAction('none'); await drafts().updateOne({ _id: String(chatId) }, { $set: { options: [], pick: null, doneAt: new Date() } })
    await say(`⏳ Buying ${d.pick.domain}…`, { reply_markup: { remove_keyboard: true } })
    await say(await buy(chatId, d.pick, d.local).catch(e => `❌ ${esc(e.message)}`))
    return true
  }
  return false
}

async function listText() {
  const l = await col().find({}).sort({ createdAt: -1 }).limit(30).toArray()
  if (!l.length) return 'No business email domains yet. Tap 📧 Create business email.'
  const st = { ready: '✅ live', verifying: '⏳ setting up', email_failed: '⚠️ email setup failed', expired: '⌛ expired', paused: '⏸ paused (unpaid)', stopped: '🛑 off' }
  return `📧 <b>Business email domains</b>\n\n${l.map(x => `• <b>${x.local}@${x._id}</b>${x.kind === 'customer' ? ` (customer ${x.chatId})` : ''} — ${st[x.status] || x.status} · bought ${x.createdAt.toISOString().slice(0, 10)} · expires ${new Date(x.createdAt.getTime() + 365 * 864e5).toISOString().slice(0, 10)}`).join('\n')}\n\nAny address @ your own domains comes to this chat.`
}

const ON = ['ready', 'verifying', 'paused', 'email_failed']
// One row per active domain: 🔍 check setup · 🛑 turn email off (frees its Resend slot).
async function listKb() {
  const l = await col().find({ status: { $in: ON } }).sort({ createdAt: -1 }).limit(30).toArray()
  const rows = l.filter(x => x._id.length <= 56).map(x => [{ text: `🔍 Check ${x._id}`, callback_data: `bem:c:${x._id}` }, { text: '🛑 Turn off', callback_data: `bem:x:${x._id}` }])
  if (l.some(x => x.status === 'ready' && String(x.chatId) === String(S.admin))) rows.unshift(...require('./biz-mail').openBtn('', '📬 Open inbox (read & reply)').reply_markup.inline_keyboard)
  return rows.length ? { reply_markup: { inline_keyboard: rows } } : {}
}

const doh = (name, type) => axios.get('https://dns.google/resolve', { params: { name, type }, timeout: 10000 }).then(r => r.data).catch(() => null)
// Walks the setup steps in order and says which one the domain is waiting on.
async function checkText(x) {
  const mark = (ok) => (ok === null ? '❔' : ok ? '✅' : '⏳')
  const ns = await doh(x._id, 'NS'), mx = await doh(x._id, 'MX')
  const published = ns ? ns.Status === 0 : null
  const mxOk = mx ? (mx.Answer || []).some(a => /receive\.forge\.rmta\.net\.?$/i.test(a.data)) : null
  let d = null
  if (x.resendId) d = await resend('get', `/domains/${x.resendId}`).catch(e => (e.response?.status === 404 ? { gone: true } : null))
  const recs = d?.records || []
  const rxRec = recs.find(r => r.record === 'Receiving')
  const verified = d?.status === 'verified' || rxRec?.status === 'verified'
  const lines = [
    `✅ Domain bought · ${x.createdAt.toISOString().slice(0, 16).replace('T', ' ')} UTC`,
    `${mark(published)} Registry has published it${published === false ? ' — not yet; the internet still says the domain doesn\'t exist' : ''}`,
    `${mark(mxOk)} Email (MX) record visible worldwide${mxOk === false && published ? ' — not yet; check the MX record in Cloudflare' : ''}`,
    !x.resendId ? '⚠️ Not added to Resend — email setup failed' + (x.error ? `: ${esc(x.error)}` : '')
      : d?.gone ? '⚠️ Missing from Resend (removed) — turn it off here to tidy up'
        : `${mark(d ? verified : null)} Resend verified it${d && !verified ? ` — status: ${esc(d.status)}${recs.length ? ` (${recs.map(r => `${r.record} ${r.status}`).join(', ')})` : ''}` : ''}`,
  ]
  const next = !x.resendId || d?.gone ? 'Needs attention.' : verified ? '🎉 Live — any address @' + x._id + ' is received.' : published === false ? 'Waiting on the domain registry (can take a few hours). Nothing to do.' : mxOk === false ? 'Waiting for the DNS record to spread.' : 'Waiting for Resend to confirm — I just asked it to check again.'
  if (x.resendId && !d?.gone && !verified) {
    await resend('post', `/domains/${x.resendId}/verify`).catch(() => {})
    await col().updateOne({ _id: x._id }, { $set: { verifyAskedAt: new Date() } })
  }
  if (verified && x.status === 'verifying') await col().updateOne({ _id: x._id }, { $set: { status: 'ready', readyAt: new Date() } })
  return `🔍 <b>${esc(x.local)}@${esc(x._id)}</b>\n\n${lines.join('\n')}\n\n${next}`
}

// Removes the domain from Resend (frees the slot) and marks it off; a customer mailbox owner is told.
async function turnOff(x) {
  if (x.resendId) await resend('delete', `/domains/${x.resendId}`).catch(e => { if (e.response?.status !== 404) throw e })
  await col().updateOne({ _id: x._id }, { $set: { status: 'stopped', stoppedAt: new Date(), stoppedBy: 'admin' } })
  if (x.kind === 'customer') S.bot.sendMessage(x.chatId, `🛑 Email for ${x.local}@${x._id} has been turned off. New emails are no longer received. Contact support if you have questions.`).catch(() => {})
}

async function onCallback(q) {
  const data = q?.data || ''
  if (!data.startsWith('bem:')) return
  const ack = (text) => S.bot.answerCallbackQuery(q.id, text ? { text } : undefined).catch(() => {})
  if (String(q.from?.id) !== String(S.admin)) return ack('⛔ Admin only.')
  const [, op, ...rest] = data.split(':'), domain = rest.join(':')
  const x = await col().findOne({ _id: domain })
  if (!x) return ack('Domain not found')
  const say = (t, o = {}) => S.bot.sendMessage(S.admin, t, { parse_mode: 'HTML', ...o })
  if (op === 'c') { await ack('Checking…'); return say(await checkText(x).catch(e => `⚠️ Check failed: ${esc(e.message)}`)) }
  if (!ON.includes(x.status)) return ack('Already off')
  if (op === 'x') {
    await ack()
    return say(`🛑 Turn off email for <b>${esc(x.local)}@${esc(x._id)}</b>?\n\nIt's removed from Resend (frees a slot) and emails to @${esc(x._id)} stop arriving. The domain itself stays registered.${x.kind === 'customer' ? `\n\n⚠️ This is customer ${esc(x.chatId)}'s paid mailbox — they'll be told; no automatic refund.` : ''}`,
      { reply_markup: { inline_keyboard: [[{ text: '✅ Yes, turn off', callback_data: `bem:y:${x._id}` }, { text: '❌ Keep', callback_data: `bem:n:${x._id}` }]] } })
  }
  if (op === 'n') return ack('Kept')
  if (op === 'y') {
    await ack('Turning off…')
    try { await turnOff(x) } catch (e) { return say(`⚠️ Couldn't remove ${esc(x._id)} from Resend: ${esc(e.response?.data?.message || e.message)}`) }
    const slots = await resend('get', '/domains').then(r => (r.data || []).length).catch(() => null)
    return say(`✅ Email for <b>${esc(x._id)}</b> is off.${slots != null ? ` Resend now uses ${slots} of 10 domain slots.` : ''}`)
  }
}

// Every 5 min: tell the admin when Resend has verified a new domain (give up after 48 h).
async function tick() {
  for (const x of await col().find({ status: 'verifying', resendId: { $ne: null } }).toArray()) {
    const to = x.kind === 'customer' ? x.chatId : S.admin
    const d = await resend('get', `/domains/${x.resendId}`).catch(() => null)
    const rx = d?.capabilities?.receiving, ok = d?.status === 'verified' || (d?.records || []).some(r => r.record === 'Receiving' && r.status === 'verified')
    if (ok) { await col().updateOne({ _id: x._id }, { $set: { status: 'ready', readyAt: new Date() } }); S.bot.sendMessage(to, `✅ <b>${x.local}@${x._id}</b> is live.\n\n📥 It's a <b>catch-all</b>: email to <i>any</i> name @${x._id} (sales@, info@, yourname@…) arrives here — no need to create addresses.${x.kind === 'customer' ? '\n📤 When you write or reply, you can send as any name @' + x._id + '.\n\nOpen 📬 Inbox to read and reply.' : '\n\nOpen 📬 Inbox to read and reply, or /bizinbox anytime.'}`, { parse_mode: 'HTML', ...require('./biz-mail').openBtn() }).catch(() => {}) }
    else if (Date.now() - x.createdAt.getTime() > 48 * 3600e3) { await col().updateOne({ _id: x._id }, { $set: { status: 'email_failed', error: 'not verified in 48 h' } }); S.bot.sendMessage(S.admin, `⚠️ Email for ${x._id}${x.kind === 'customer' ? ` (customer ${x.chatId})` : ''} wasn't verified by Resend within 48 h. Check its DNS records in Cloudflare.`).catch(() => {}) }
    else if (!x.slowNotified && Date.now() - x.createdAt.getTime() > 3600e3) { await col().updateOne({ _id: x._id }, { $set: { slowNotified: true } }); S.bot.sendMessage(to, `⏳ ${x._id} is still being set up — the domain registry hasn't published it yet. This can take a few hours; I'll message you as soon as ${x.local}@${x._id} is live.`).catch(() => {}) }
    else if (Date.now() - (x.verifyAskedAt?.getTime?.() || 0) > 30 * 60e3) { await resend('post', `/domains/${x.resendId}/verify`).catch(() => {}); await col().updateOne({ _id: x._id }, { $set: { verifyAskedAt: new Date() } }) }
  }
}

const ENT = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'", zwnj: '', zwj: '', mdash: '—', ndash: '–', hellip: '…', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', copy: '©', reg: '®', trade: '™', bull: '•' }
const decode = (t) => String(t).replace(/&(#x[0-9a-f]+|#\d+|[a-z0-9]+);/gi, (m, e) => (e[0] === '#' ? String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : ENT[e.toLowerCase()] ?? m))
const LINK = /^https?:\/\//i
// Email HTML → tidy Telegram HTML: paragraphs and lists kept, layout tables flattened, links stay clickable.
function readable(html, text) {
  const links = []
  if (!html) return { body: esc(String(text || '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()), links }
  let h = String(html).replace(/<!--[\s\S]*?-->/g, '').replace(/<(head|style|script|title)[\s\S]*?<\/\1>/gi, '')
  h = h.replace(/<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (m, href, inner) => {
    const url = decode(href).trim(), label = decode(inner.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim()
    if (!LINK.test(url)) return label
    links.push({ url, label })
    return `\u0001${links.length - 1}\u0002`
  })
  h = h.replace(/<li\b[^>]*>/gi, '\n• ').replace(/<(br|hr)\b[^>]*>/gi, '\n').replace(/<\/(p|div|tr|h[1-6]|li|table|ul|ol|blockquote|section)>/gi, '\n').replace(/<\/t[dh]>/gi, ' ')
  const plain = decode(h.replace(/<[^>]+>/g, '')).split('\n').map(l => l.replace(/[ \t\u00a0]+/g, ' ').trim()).filter((l, k, a) => l || (a[k - 1] && a[k - 1].trim())).join('\n').replace(/\n{3,}/g, '\n\n').trim()
    .replace(/^(\d{1,2}|[•·\-–])\n+(?=\S)/gm, '$1 ').replace(/\n+[·|]\n+/g, ' · ')
  const body = esc(plain).replace(/\u0001(\d+)\u0002/g, (m, n) => { const l = links[n]; return `<a href="${esc(l.url)}">${esc(l.label || l.url.replace(LINK, '').split(/[/?#]/)[0])}</a>` })
  return { body, links }
}
// The first few distinct links become buttons (verify / activate / login…).
const buttons = (links) => {
  const seen = new Set(), rows = []
  for (const l of links) {
    if (seen.has(l.url) || /unsubscribe|preferences|privacy|facebook|twitter|linkedin|instagram/i.test(l.url + l.label)) continue
    seen.add(l.url)
    const label = (l.label || l.url.replace(LINK, '').split(/[?#]/)[0]).slice(0, 40)
    rows.push([{ text: `🔗 ${label}`, url: l.url }])
    if (rows.length === 3) break
  }
  return rows
}

// Inbound email (Resend webhook) for one of these domains → admin chat: tidy text, clickable links, link buttons, full email as a file.
async function forward(doc, attachments = []) {
  const doms = (doc.to || []).map(a => String(a).toLowerCase().match(/@([^>\s]+)/)?.[1]).filter(Boolean)
  const box = doms.length ? await col().findOne({ _id: { $in: doms } }) : null
  if (!box) return
  const mail = require('./biz-mail')
  const saved = await mail.store(box, doc, attachments).catch(e => log(`store: ${e.message}`))
  if (box.kind === 'customer') return mail.notify(box, saved || doc)
  const { body, links } = readable(doc.html, doc.text)
  const head = `📨 <b>${esc(doc.subject || '(no subject)')}</b>\nFrom: ${esc(doc.from)}\nTo: ${esc((doc.to || []).join(', '))}\n━━━━━━━━━━━━\n\n`
  const room = 4000 - head.length
  let text = body || '<i>(no text)</i>'
  if (text.length > room) text = `${text.slice(0, room - 40).replace(/<[^>]*$/, '').replace(/<a [^>]*>[^<]*$/, '')}…\n\n<i>(cut — full email attached)</i>`
  const rows = [...(saved?._id && box.status === 'ready' ? mail.openBtn(`?m=${saved._id}`, '↩️ Reply / open in inbox').reply_markup.inline_keyboard : []), ...buttons(links)]
  await S.bot.sendMessage(S.admin, head + text, { parse_mode: 'HTML', disable_web_page_preview: true, ...(rows.length ? { reply_markup: { inline_keyboard: rows } } : {}) })
    .catch(() => S.bot.sendMessage(S.admin, `📨 ${doc.subject || '(no subject)'}\nFrom: ${doc.from}\n\n${String(doc.text || '').slice(0, 3500)}`, rows.length ? { reply_markup: { inline_keyboard: rows } } : {}))
  if (doc.html) await S.bot.sendDocument(S.admin, Buffer.from(String(doc.html)), { caption: '📄 Full email — open to see it exactly as sent' }, { filename: 'email.html', contentType: 'text/html' }).catch(e => log(`html doc: ${e.message}`))
  for (const a of attachments.slice(0, 10)) {
    if (a.download_url) await S.bot.sendDocument(S.admin, a.download_url, { caption: `📎 ${a.filename || 'attachment'}` }).catch(() => S.bot.sendMessage(S.admin, `📎 ${a.filename || 'attachment'} (couldn't attach — open the email in Resend)`).catch(() => {}))
  }
}

function init({ db, bot, adminChatId }) {
  Object.assign(S, { db, bot, admin: adminChatId })
  col().createIndex({ status: 1 }).catch(() => {})
  bot?.on?.('callback_query', (q) => onCallback(q).catch(e => log(`callback: ${e.message}`)))
  require('./cloudivr-web/inbound-email').setForward((doc, att) => forward(doc, att).catch(e => log(`forward: ${e.message}`)))
  require('./active-slot').singletonInterval('biz-email-verify', () => tick().catch(e => log(`tick: ${e.message}`)), 5 * 60000)
}

module.exports = { init, handle, suggest, forward, tick, listText, listKb, checkText, onCallback, turnOff, variants, TLDS, readable, setupReceiving, resend, kb, esc, usd, CANCEL, ANY, TLD_BTNS, LOCAL_RE, WORD_RE, TLD_RE, col }
