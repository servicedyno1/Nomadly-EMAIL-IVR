'use strict'
// "Email them" keys send from a domain the account bought from us: the domain is added to Brevo (no domain limit there),
// its DKIM / Brevo code / DMARC records are written into the domain's Cloudflare DNS, then Brevo verifies it.
const axios = require('axios')
const BREVO = 'https://api.brevo.com/v3'
const brevo = (method, path, data) => axios({ method, url: `${BREVO}${path}`, data, timeout: 20000, headers: { 'api-key': String(process.env.BREVO_API_KEY || ''), accept: 'application/json' } }).then(r => r.data)
const ids = (chatId) => [String(chatId), ...(/^\d+$/.test(String(chatId)) ? [Number(chatId)] : [])]
const col = (db) => db.collection('obEmailDomains')

// Domains this account bought from us (domainsOf keeps them as "example@com": true).
async function owned(db, chatId) {
  const d = await db.collection('domainsOf').findOne({ _id: { $in: ids(chatId) } })
  return Object.keys(d || {}).filter(k => k !== '_id' && d[k]).map(k => k.replace(/@/g, '.'))
}

async function status(db, chatId) {
  const cur = await col(db).findOne({ _id: String(chatId) })
  return { domains: await owned(db, chatId), sending: cur ? { domain: cur.domain, from: `${cur.local}@${cur.domain}`, status: cur.status } : null }
}

async function writeDns(domain, records) {
  const cf = require('../cf-service')
  const zone = await cf.getZoneByName(domain).catch(() => null)
  const zoneId = zone?.id || zone?.zoneId || (typeof zone === 'string' ? zone : null)
  if (!zoneId) return false
  for (const r of records) {
    const host = String(r.host_name || '@').replace(/\.$/, '')
    const name = host === '@' || host === domain ? domain : host.endsWith(`.${domain}`) ? host : `${host}.${domain}`
    await cf.createDNSRecord(zoneId, String(r.type || 'TXT'), name, String(r.value)).catch(() => {})
  }
  return true
}

async function connect(db, chatId, domain, local) {
  domain = String(domain || '').toLowerCase().trim()
  local = String(local || 'hello').toLowerCase().replace(/[^a-z0-9._-]/g, '').slice(0, 40) || 'hello'
  if (!(await owned(db, chatId)).includes(domain)) throw new Error('Pick a domain you bought from us.')
  if (!process.env.BREVO_API_KEY) throw new Error('Email sending is not set up yet. Please contact support.')
  let created = null
  try { created = await brevo('post', '/senders/domains', { name: domain }) } catch (e) { if (e.response?.status !== 400) throw new Error('Our email service did not answer. Try again in a minute.') }
  const recs = Object.values(created?.dns_records || {}).filter(r => r && r.value)
  const dnsOk = recs.length ? await writeDns(domain, recs) : true
  await brevo('put', `/senders/domains/${encodeURIComponent(domain)}/authenticate`).catch(() => {})
  const st = await check(domain)
  await col(db).updateOne({ _id: String(chatId) }, { $set: { domain, local, status: st, dnsWritten: dnsOk, updatedAt: new Date() }, $setOnInsert: { createdAt: new Date() } }, { upsert: true })
  return status(db, chatId)
}

async function check(domain) {
  const d = await brevo('get', `/senders/domains/${encodeURIComponent(domain)}`).catch(() => null)
  return d?.authenticated || d?.verified ? 'verified' : 'pending'
}

// The address recipient emails go from; re-checks a pending domain at most every 10 minutes.
async function senderOf(db, chatId) {
  const cur = await col(db).findOne({ _id: String(chatId) })
  if (!cur) return null
  if (cur.status !== 'verified' && Date.now() - new Date(cur.updatedAt || 0).getTime() > 600000) {
    cur.status = await check(cur.domain)
    await col(db).updateOne({ _id: cur._id }, { $set: { status: cur.status, updatedAt: new Date() } })
  }
  return cur.status === 'verified' ? { email: `${cur.local}@${cur.domain}`, domain: cur.domain } : null
}

function routes(router, { db, h }) {
  router.get('/email-domain', h(async (req, res) => res.json(await status(db, req.webChatId))))
  router.post('/email-domain', h(async (req, res) => {
    try { res.json(await connect(db, req.webChatId, req.body?.domain, req.body?.local)) } catch (e) { res.status(400).json({ error: 'email_domain', message: e.message }) }
  }))
}

module.exports = { routes, senderOf, status, connect, owned }
