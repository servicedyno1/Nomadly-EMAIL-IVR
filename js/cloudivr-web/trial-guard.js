'use strict'
// Free-call abuse guard: one free Quick IVR call per person, not per account. Blocks a new account's free call when its
// network, email alias or called number already had one from another account (or belongs to a suspended account).
const WINDOW_MS = 30 * 86400000
const MAX_ATTEMPTS = 2 // unanswered tries keep the free call, but only this many dials in total
const TRIAL_MAX_SEC = 120 // hard length cap of a free call, transfer included

// Same inbox → same key: lower-case, drop "+tag", and for Gmail drop the dots.
function canonEmail(email) {
  const [user, dom] = String(email || '').trim().toLowerCase().split('@')
  if (!user || !dom) return null
  const domain = dom === 'googlemail.com' ? 'gmail.com' : dom
  const base = user.split('+')[0]
  return `${domain === 'gmail.com' ? base.replace(/\./g, '') : base}@${domain}`
}

const MESSAGES = {
  used: 'The free call on this account is used up. Get your own number to keep calling.',
  shared: 'A free call was already made from this network, email or phone number. Get your own number to keep calling.',
}

// null when the free call may go ahead, else 'used' | 'shared'.
async function trialBlock(db, { chatId, ip, numbers = [], account = null }) {
  const calls = db.collection('webQuickCalls')
  if (await calls.countDocuments({ chatId, trial: true }) >= MAX_ATTEMPTS) return 'used'
  const canon = account?.emailCanon || canonEmail(account?.email)
  const or = [...(ip ? [{ signupIp: ip }, { lastIp: ip }] : []), ...(canon ? [{ emailCanon: canon }] : [])]
  const peers = or.length ? await db.collection('webAccounts').find({ _id: { $ne: Number(chatId) }, $or: or }, { projection: { _id: 1, disabled: 1 } }).toArray() : []
  if (peers.some(p => p.disabled)) return 'shared'
  const nums = [...new Set(numbers.filter(Boolean))]
  const q = [...(ip ? [{ ip }] : []), ...(peers.length ? [{ chatId: { $in: peers.map(p => String(p._id)) } }] : []), ...(nums.length ? [{ 'cfg.targets': { $in: nums } }, { 'cfg.transferTo': { $in: nums } }] : [])]
  if (!q.length) return null
  const hit = await calls.findOne({ trial: true, chatId: { $ne: chatId }, at: { $gt: new Date(Date.now() - WINDOW_MS) }, $or: q }, { projection: { _id: 1 } })
  return hit ? 'shared' : null
}

module.exports = { canonEmail, trialBlock, MESSAGES, MAX_ATTEMPTS, TRIAL_MAX_SEC }
