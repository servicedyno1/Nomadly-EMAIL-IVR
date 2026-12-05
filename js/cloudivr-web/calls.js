'use strict'
// Outbound IVR: one-off Quick IVR calls and Bulk IVR campaigns, run by the bot's voice + bulk-call engines.
const phoneConfig = require('../phone-config')
const { walletOps } = require('./wallet')
const callerIds = require('./caller-ids')
const { normPhone, E164, parseBackups } = require('./numbers')
const { dialIssue } = require('../dial-check')
const { spokenNumber } = require('../voicemail-greeting')
const { cleanMenu, firstForward, cleanRows } = require('./outbound')
const obActions = require('../ob-actions')
const { listLeads } = require('./contacts')
const live = require('./campaign-live')
const sched = require('../campaign-schedule')
const sim = require('./campaign-sim')

const dryRun = () => process.env.WEB_CLOUDIVR_DRY_RUN === 'true'
const QUICK_MIN_WALLET = 1
const { notInService } = require('../bulk-call-service')
const KEYS = /^[0-9*#]$/

const publicCampaign = (c, withLeads = false) => ({
  id: c.id, name: c.name || null, callerId: c.callerId, showAs: c.showAs || null, audioName: c.audioName, mode: c.menu ? 'menu' : c.mode, menu: c.menu || null, noPress: c.noPress || null, onVoicemail: c.onVoicemail || null, stopKey: c.stopKey || null, transferNumber: c.transferNumber, transferBackups: c.transferBackups || [], activeKeys: c.activeKeys,
  concurrency: c.concurrency, callerPool: c.callerPool || null, status: c.status, stats: c.stats, scheduledFor: c.scheduledFor, startedAt: c.startedAt, completedAt: c.completedAt,
  createdAt: c.createdAt, cancelledReason: c.cancelledReason || null, pausedReason: c.pausedReason || null, dryRun: !!c.dryRun,
  agentId: c.agentId || null, agentName: c.agentName || null, waitingForHours: !!c.waitingForHours,
  waitingForLine: (c.leads || []).some(l => l.status === 'pending' && l.waitingForLine),
  repeat: c.repeat || null, runNumber: c.runNumber || null, seriesId: c.seriesId || null, autoRun: !!c.autoRun, nextRunId: c.nextRunId || null,
  splitId: c.splitId || null, part: c.part || null, parts: c.parts || null, autoNext: c.splitId ? !!c.autoNext : null, splitTotal: c.seriesTotal || null, payPerPart: !!c.payPerPart, trimmedFrom: c.trimmedFrom || null, seriesDropped: c.seriesDropped || null,
  dailyLimit: c.dailyLimit || null, callsToday: c.dailyLimit ? sched.callsToday(c) : null, waitingForDailyLimit: !!c.waitingForDailyLimit,
  voicemailAudioName: c.voicemailAudioUrl ? (c.voicemailAudioName || 'Voicemail message') : null,
  notInService: notInService(c).length, badNumbersCleanedAt: c.badNumbersCleanedAt || null, badNumbersRemoved: c.badNumbersRemoved ?? null,
  ...(withLeads ? { leads: (c.leads || []).slice(0, 500).map(l => ({ number: l.number, name: l.name, status: l.status, digitPressed: l.digitPressed, transferred: !!l.transferred, duration: l.duration || 0, hangupCause: l.hangupCause || null, waitingForLine: !!l.waitingForLine, voicemailDropped: !!l.voicemailDropped, ai: l.ai || null, email: l.email || null, actions: (l.actions || []).slice(-10) })) } : {}),
})

function routes(router, { db, h, numbersApi, audioLibraryService, voiceService, bulkCallService, log = console.log }) {
  const w = walletOps(db)
  const bad = (res, status, error, message, extra) => res.status(status).json({ error, message, ...extra })
  // Campaign audience: a saved contact list, or the pasted / uploaded numbers.
  const leadsOf = (chatId, b) => (b.listId ? listLeads(db, chatId, b.listId) : bulkCallService.parseLeadsFile(String(b.leads || '')))

  // Caller ID must be one of the account's active numbers (SignalWire, or legacy Telnyx) on a plan with the feature.
  async function caller(chatId, phone, feature, label) {
    const n = await numbersApi.findMine(chatId, phone)
    if (!n || n.status !== 'active') return { err: [400, 'invalid_caller', 'Pick one of your active numbers as caller ID.'] }
    if (!['telnyx', 'signalwire', 'multitel', 'infobip', 'retell', '2chat', 'plivo'].includes(n.provider) || n.provider === 'signalwire_fax') return { err: [400, 'invalid_caller', 'This number cannot place outbound IVR calls.'] }
    if (!phoneConfig.canAccessFeature(n.plan, feature)) return { err: [403, 'plan_upgrade_required', `${label} need ${phoneConfig.planNeed(feature)} on the caller number.`] }
    return { n }
  }
  // Extra caller IDs to rotate through (own numbers, or verified caller IDs shown on calls from the primary number).
  async function rotation(chatId, b, primary, feature, label) {
    const list = Array.isArray(b.callerIds) ? [...new Set(b.callerIds.map(x => String(x || '').trim()).filter(Boolean))] : []
    if (list.length > bulkCallService.MAX_CALLER_POOL) return { err: [400, 'too_many_callers', `Pick up to ${bulkCallService.MAX_CALLER_POOL} caller IDs.`] }
    const pool = []
    for (const x of list) {
      if (normPhone(x) === normPhone(primary)) continue
      if (await numbersApi.findMine(chatId, x)) { const c = await caller(chatId, x, feature, label); if (c.err) return { err: c.err }; pool.push({ callerId: c.n.phoneNumber }); continue }
      const v = await callerIds.resolve(chatId, x).catch(() => null)
      if (!v) return { err: [400, 'invalid_caller', `${x} isn't one of your numbers or verified caller IDs.`] }
      pool.push({ callerId: primary, showAs: v })
    }
    return { pool }
  }
  async function ownAudio(chatId, id) {
    const a = id ? await audioLibraryService.getAudio(String(id)) : null
    return a && a.chatId === String(chatId) ? a : null
  }
  function keysOf(body) {
    const keys = [...new Set((Array.isArray(body.activeKeys) ? body.activeKeys : ['1']).map(String))].filter(k => KEYS.test(k))
    return keys.length ? keys : ['1']
  }
  function transferTo(body, num) {
    const to = normPhone(body.transferTo)
    if (!E164.test(to)) return { err: 'Enter the transfer number with country code, e.g. +14155550100.' }
    if (dialIssue(to)) return { err: dialIssue(to) }
    if (phoneConfig.isBlockedPrefix(to)) return { err: `${to} is a blocked premium/satellite destination.` }
    if (to === num) return { err: 'The transfer number must differ from the caller ID.' }
    return { to }
  }
  // Start time, repeat (daily / weekly) and daily call limit of a new campaign.
  function runPlan(b) {
    let scheduledFor = null
    if (b.scheduledFor) {
      const d = new Date(b.scheduledFor)
      if (isNaN(d.getTime()) || d.getTime() < Date.now() + 60000 || d.getTime() > Date.now() + 30 * 86400000) return { err: [400, 'invalid_schedule', 'Schedule between 1 minute and 30 days from now.'] }
      scheduledFor = d
    }
    const repeat = b.repeat ? String(b.repeat) : null
    if (repeat && !sched.REPEATS.includes(repeat)) return { err: [400, 'invalid_repeat', 'Pick how often the campaign repeats: every day or every week.'] }
    let dailyLimit = null
    if (b.dailyLimit !== undefined && b.dailyLimit !== null && b.dailyLimit !== '') {
      dailyLimit = Number(b.dailyLimit)
      if (!Number.isInteger(dailyLimit) || dailyLimit < 1 || dailyLimit > 10000) return { err: [400, 'invalid_daily_limit', 'The daily call limit must be a whole number from 1 to 10,000.'] }
    }
    return { scheduledFor, repeat, dailyLimit, tz: b.tz ? String(b.tz).slice(0, 64) : null }
  }
  const dncCount = (chatId, leads) => require('../ai-agent').store.countDnc(chatId, leads.map(l => l.number)).catch(() => 0)

  // Quick IVR calls live in outbound.js. Call me first: we ring the owner's own phone from their CloudIVR number; pressing 1 connects them to `to`, who
  // sees the CloudIVR number. Runs on the outbound IVR engine; both legs bill per minute (plan minutes first).
  const prefs = db.collection('webPrefs')
  router.get('/calls/callback', h(async (req, res) => {
    const p = await prefs.findOne({ _id: req.webChatId })
    res.json({ myPhone: p?.callbackPhone || '' })
  }))
  router.post('/calls/callback', h(async (req, res) => {
    const chatId = req.webChatId
    const c = await caller(chatId, req.body.callerId, 'ivrOutbound', 'Call me first')
    if (c.err) return bad(res, ...c.err)
    const me = normPhone(req.body.myPhone), to = normPhone(req.body.to)
    if (!E164.test(me)) return bad(res, 400, 'invalid_my_phone', 'Enter your mobile number with country code, e.g. +14155550100.')
    if (!E164.test(to)) return bad(res, 400, 'invalid_number', 'Enter the number to call with country code, e.g. +14155550100.')
    if (dialIssue(me)) return bad(res, 400, 'invalid_my_phone', dialIssue(me))
    if (dialIssue(to)) return bad(res, 400, 'invalid_number', dialIssue(to))
    for (const [n, label] of [[me, 'Your mobile'], [to, 'The number to call']]) {
      if (phoneConfig.isBlockedPrefix(n)) return bad(res, 400, 'blocked_destination', `${label} (${n}) is a blocked premium/satellite destination.`)
    }
    if (me === c.n.phoneNumber || to === c.n.phoneNumber) return bad(res, 400, 'same_number', 'Use numbers other than your CloudIVR number.')
    if (me === to) return bad(res, 400, 'same_number', 'Your mobile and the number to call must be different.')
    const showAs = await callerIds.resolve(chatId, req.body.showAs).catch(e => e)
    if (showAs instanceof Error) return bad(res, 400, 'invalid_show_as', showAs.message)
    const rateMe = voiceService.getIvrCallRate(me), rateTo = voiceService.getIvrCallRate(to)
    const rate = Math.round((rateMe + rateTo) * 100) / 100
    const bal = await w.balance(chatId)
    if (bal < Math.max(QUICK_MIN_WALLET, rate)) return bad(res, 402, 'insufficient_balance', `Call me first bills both calls from your wallet and needs at least $${Math.max(QUICK_MIN_WALLET, rate).toFixed(2)} in it. Your balance is $${bal.toFixed(2)}.`, { cost: Math.max(QUICK_MIN_WALLET, rate) })
    await prefs.updateOne({ _id: chatId }, { $set: { callbackPhone: me, updatedAt: new Date() } }, { upsert: true })
    if (dryRun()) callerIds.rememberLast(chatId, c.n.phoneNumber, showAs)
    if (dryRun()) return res.status(202).json({ dryRun: true, rate, message: `Preview mode: we would ring ${me}, and after you press 1 connect you to ${to} showing ${showAs || c.n.phoneNumber}. Nothing was dialed.` })
    const greetingText = `This is your CloudIVR line. Press 1 to call ${spokenNumber(to)}. To cancel, just hang up.`
    const r = await voiceService.initiateOutboundIvrCall({ chatId, callerId: c.n.phoneNumber, transferCallerId: showAs, targetNumber: me, ivrNumber: to, greetingText, activeKeys: ['1'], ivrMode: 'transfer', templateName: 'Call me first', holdMusic: false, provider: 'telnyx' })
    if (r?.error) return bad(res, 424, 'call_failed', String(r.error).replace(/<[^>]+>/g, '').slice(0, 200))
    log(`[CloudIVR-Web] call-me-first ${c.n.phoneNumber}: ${me} → ${to} by ${chatId}`)
    res.status(201).json({ started: true, callId: r?.callControlId || null, rate })
  }))

  router.post('/campaigns/estimate', h(async (req, res) => {
    const { leads, errors, badCount } = await leadsOf(req.webChatId, req.body)
    const b = req.body, need = obActions.needs(b.menu, b.noPress, b.onVoicemail)
    const actions = { ...obActions.costNote(b.menu, b.noPress, b.onVoicemail), needsEmail: need.recipientEmail, withEmail: leads.filter(l => l.email).length }
    res.json({ actions, count: leads.length, errors: errors.slice(0, 20), badCount: badCount ?? errors.length, fromList: !!req.body.listId, max: bulkCallService.MAX_BULK_LEADS, maxSplit: bulkCallService.MAX_SERIES_LEADS, maxUpload: bulkCallService.MAX_UPLOAD_LEADS, minWallet: bulkCallService.BULK_CALL_MIN_WALLET, estimate: bulkCallService.estimateLeadsCost(leads) })
  }))

  router.get('/campaigns', h(async (req, res) => {
    res.json({ campaigns: (await bulkCallService.getUserCampaigns(req.webChatId, 50)).map(c => publicCampaign(c)) })
  }))
  live.routes(router, { db, h, voiceService, publicCampaign })

  router.post('/campaigns', h(async (req, res) => {
    const chatId = req.webChatId, b = req.body
    if (b.mode === 'ai') return createAiCampaign(req, res)
    const c = await caller(chatId, b.callerId, 'bulkCall', 'Bulk IVR campaigns')
    if (c.err) return bad(res, ...c.err)
    const rot = await rotation(chatId, b, c.n.phoneNumber, 'bulkCall', 'Bulk IVR campaigns')
    if (rot.err) return bad(res, ...rot.err)
    const showAs = await callerIds.resolve(chatId, b.showAs).catch(e => e)
    if (showAs instanceof Error) return bad(res, 400, 'invalid_show_as', showAs.message)
    // validateOnly + audioPending: check everything before the browser pays for the AI voice of a written script.
    const audio = b.validateOnly && b.audioPending ? {} : await ownAudio(chatId, b.audioId)
    if (!audio) return bad(res, 400, 'invalid_audio', 'Pick a message from your audio library, or write a script and press “Make AI voice”.')
    const vm = b.voicemailAudioId ? await ownAudio(chatId, b.voicemailAudioId) : null
    if (b.voicemailAudioId && !vm) return bad(res, 400, 'invalid_audio', 'Pick the voicemail drop from your audio library.')
    const { leads, errors, badCount } = await leadsOf(chatId, b)
    if (!leads.length) return bad(res, 400, 'no_leads', (!b.listId && !String(b.leads || '').trim() ? '' : errors[0]) || 'Add at least one number to call (one per line, optional ",name").')
    if (!b.listId && errors.length) return bad(res, 400, 'invalid_leads', `${errors.length === 1 ? '1 number needs' : `${errors.length} numbers need`} fixing before the campaign can start. ${errors.slice(0, 3).join(' · ')}`)
    if (leads.length > bulkCallService.MAX_UPLOAD_LEADS) return bad(res, 400, 'too_many_leads', `Up to ${bulkCallService.MAX_UPLOAD_LEADS.toLocaleString()} numbers per list.`)
    // 'menu' = route each key (forward / message / sub-menu); the engine runs it as a transfer campaign.
    const mode = ['transfer', 'menu'].includes(b.mode) ? 'transfer' : 'report_only'
    let transferNumber = null, menu = null, activeKeys = keysOf(b)
    if (b.mode === 'menu') {
      try { menu = cleanMenu(b.menu, c.n.phoneNumber) } catch (e) { return bad(res, 400, 'invalid_menu', e.message) }
      if (!Object.keys(menu).length) return bad(res, 400, 'invalid_menu', 'Add at least one key to the menu.')
      transferNumber = firstForward(menu)
      activeKeys = Object.keys(menu)
    } else if (mode === 'transfer') {
      const t = transferTo({ transferTo: b.transferNumber }, c.n.phoneNumber)
      if (t.err) return bad(res, 400, 'invalid_transfer', t.err)
      transferNumber = t.to
    }
    const bk = mode === 'transfer' ? parseBackups(b.transferBackups, [transferNumber, c.n.phoneNumber]) : { list: [] }
    if (bk.error) return bad(res, 400, 'invalid_backup', bk.error)
    const stopKey = /^[0-9]$/.test(String(b.stopKey ?? '')) && !menu ? String(b.stopKey) : null
    if (stopKey && activeKeys.includes(stopKey)) return bad(res, 400, 'invalid_stop_key', `Key ${stopKey} is already used for something else — pick a different stop key.`)
    let rows
    try { rows = cleanRows(b); await obActions.checkOwned(db, chatId, menu, rows.noPress, rows.onVoicemail) } catch (e) { return bad(res, 400, 'invalid_menu', e.message) }
    const plan = runPlan(b)
    if (plan.err) return bad(res, ...plan.err)
    if (b.validateOnly) return res.json({ ok: true })
    const params = {
      chatId, callerId: c.n.phoneNumber, showAs, callerPool: rot.pool, audioUrl: audio.audioUrl, audioName: audio.name, name: b.name, mode, transferNumber, transferBackups: bk.list, menu,
      activeKeys, stopKey, concurrency: Math.max(1, parseInt(b.concurrency, 10) || 20), poolShare: true, holdMusic: !!b.holdMusic,
      leads, noPress: rows.noPress, onVoicemail: rows.onVoicemail, scheduledFor: plan.scheduledFor, repeat: plan.repeat, dailyLimit: plan.dailyLimit, tz: plan.tz, provider: showAs ? 'multitel' : 'telnyx', voicemailAudioUrl: vm?.audioUrl || null, voicemailAudioName: vm?.name || null,
    }
    // Over 500 numbers → parts of 500 run one after another (no repeat for split lists).
    const splitMode = ['auto', 'ask', 'part', 'first'].includes(b.splitMode) ? b.splitMode : (b.autoNext === false ? 'ask' : 'auto')
    const big = leads.length > bulkCallService.MAX_BULK_LEADS, split = big && splitMode !== 'first'
    if (split && plan.repeat) return bad(res, 400, 'split_no_repeat', `Repeat isn’t available for lists over ${bulkCallService.MAX_BULK_LEADS} numbers. Turn off repeat, or use a smaller list.`)
    const campaign = big ? await bulkCallService.createSeries(params, { mode: splitMode }) : await bulkCallService.createCampaign(params)
    if (campaign.maintenance) return bad(res, 503, 'bulk_maintenance', 'Bulk IVR is temporarily under maintenance. Quick IVR and test calls still work — please try bulk campaigns again later.')
    if (campaign.error) return bad(res, campaign.code === 'series_funds' ? 402 : 400, campaign.code || 'create_failed', campaign.error)
    if (dryRun() || showAs) await db.collection('bulkCallCampaigns').updateMany(split ? { splitId: campaign.splitId } : { id: campaign.id }, { $set: { ...(dryRun() ? { dryRun: true } : {}), ...(showAs ? { showAs } : {}) } })
    callerIds.rememberLast(chatId, c.n.phoneNumber, showAs)
    res.status(201).json({ campaign: publicCampaign({ ...campaign, showAs, dryRun: dryRun() }), skipped: badCount ?? errors.length, doNotCall: await dncCount(chatId, leads) })
  }))

  // Test call: one call to the owner's own phone with the campaign's message, keys and rows — nothing is saved.
  router.post('/campaigns/test-call', h(async (req, res) => {
    const chatId = req.webChatId, b = req.body
    const c = await caller(chatId, b.callerId, 'bulkCall', 'Bulk IVR campaigns')
    if (c.err) return bad(res, ...c.err)
    const to = normPhone(b.to)
    if (!E164.test(to)) return bad(res, 400, 'invalid_number', 'Enter your phone with country code, e.g. +14155550100.')
    if (dialIssue(to)) return bad(res, 400, 'invalid_number', dialIssue(to))
    if (to === c.n.phoneNumber) return bad(res, 400, 'same_number', 'Use a phone other than the caller ID.')
    const audio = await ownAudio(chatId, b.audioId)
    if (!audio) return bad(res, 400, 'invalid_audio', 'Pick the message first (or press “Make AI voice” on your script).')
    let menu = null, rows
    try { menu = b.mode === 'menu' ? cleanMenu(b.menu, c.n.phoneNumber) : null; rows = cleanRows(b); await obActions.checkOwned(db, chatId, menu, rows.noPress, rows.onVoicemail) } catch (e) { return bad(res, 400, 'invalid_menu', e.message) }
    if (b.mode === 'menu' && !Object.keys(menu || {}).length) return bad(res, 400, 'invalid_menu', 'Add at least one key to the menu.')
    let transferNumber = null
    if (b.mode === 'transfer') { const t = transferTo({ transferTo: b.transferNumber }, c.n.phoneNumber); if (t.err) return bad(res, 400, 'invalid_transfer', t.err); transferNumber = t.to }
    const rate = voiceService.getIvrCallRate(to)
    const bal = await w.balance(chatId)
    if (bal < Math.max(QUICK_MIN_WALLET, rate)) return bad(res, 402, 'insufficient_balance', `A test call bills about $${rate.toFixed(2)}/min and needs at least $${Math.max(QUICK_MIN_WALLET, rate).toFixed(2)} in your wallet.`)
    if (dryRun()) return res.status(202).json({ dryRun: true, rate, message: `Preview mode: we would call ${to} with “${audio.name}”${menu ? ` and keys ${Object.keys(menu).join(', ')}` : ''}. Nothing was dialed.` })
    const testEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(b.testEmail || '').trim()) ? String(b.testEmail).trim() : null
    const r = await voiceService.initiateOutboundIvrCall({
      chatId, callerId: c.n.phoneNumber, targetNumber: to, ivrNumber: menu ? firstForward(menu) : transferNumber, menu, audioUrl: audio.audioUrl,
      activeKeys: menu ? Object.keys(menu) : keysOf(b), stopKey: !menu && /^[0-9]$/.test(String(b.stopKey ?? '')) ? String(b.stopKey) : null,
      templateName: `Test: ${audio.name}`, holdMusic: !!b.holdMusic, provider: 'telnyx', ivrMode: 'transfer', noPress: rows.noPress, onVoicemail: rows.onVoicemail,
      leadName: 'Test', leadEmail: testEmail, campaignName: b.name || 'Test call',
    }).catch(e => ({ error: e.message }))
    if (r?.error) return bad(res, 424, 'call_failed', String(r.error).replace(/<[^>]+>/g, '').slice(0, 200))
    log(`[CloudIVR-Web] campaign test call ${c.n.phoneNumber} → ${to} by ${chatId}`)
    res.status(201).json({ started: true, rate, callId: r.callControlId || null })
  }))

  // AI agent campaign: the agent talks to every lead (8am–9pm lead's local time, do-not-call list skipped).
  async function createAiCampaign(req, res) {
    const chatId = req.webChatId, b = req.body
    const c = await caller(chatId, b.callerId, 'aiCampaigns', 'AI conversation campaigns')
    if (c.err) return bad(res, ...c.err)
    const rot = await rotation(chatId, b, c.n.phoneNumber, 'aiCampaigns', 'AI conversation campaigns')
    if (rot.err) return bad(res, ...rot.err)
    const showAs = await callerIds.resolve(chatId, b.showAs).catch(e => e)
    if (showAs instanceof Error) return bad(res, 400, 'invalid_show_as', showAs.message)
    const ai = require('../ai-agent')
    const agent = await ai.store.getAgent(b.agentId, chatId)
    if (!agent) return bad(res, 400, 'invalid_agent', 'Pick one of your AI agents.')
    if (agent.disabled) return bad(res, 403, 'agent_stopped', 'This AI agent was stopped by CloudIVR. Contact support.')
    const { leads, errors, badCount } = await leadsOf(chatId, b)
    if (!leads.length) return bad(res, 400, 'no_leads', (!b.listId && !String(b.leads || '').trim() ? '' : errors[0]) || 'Add at least one number to call (one per line, optional ",name").')
    if (!b.listId && errors.length) return bad(res, 400, 'invalid_leads', `${errors.length === 1 ? '1 number needs' : `${errors.length} numbers need`} fixing before the campaign can start. ${errors.slice(0, 3).join(' · ')}`)
    if (leads.length > bulkCallService.MAX_BULK_LEADS) return bad(res, 400, 'too_many_leads', `Maximum ${bulkCallService.MAX_BULK_LEADS} numbers per campaign.`)
    const plan = runPlan(b)
    if (plan.err) return bad(res, ...plan.err)
    const dnc = await dncCount(chatId, leads)
    const campaign = await bulkCallService.createCampaign({
      chatId, callerId: c.n.phoneNumber, showAs, callerPool: rot.pool, audioUrl: null, audioName: `AI agent: ${agent.name}`, name: b.name, mode: 'ai', agentId: agent.id, agentName: agent.name,
      concurrency: Math.max(1, parseInt(b.concurrency, 10) || 20), poolShare: true, leads, scheduledFor: plan.scheduledFor, repeat: plan.repeat, dailyLimit: plan.dailyLimit, tz: plan.tz, provider: 'telnyx',
    })
    if (campaign.maintenance) return bad(res, 503, 'bulk_maintenance', 'Bulk IVR is temporarily under maintenance. Quick IVR and test calls still work — please try bulk campaigns again later.')
    if (campaign.error) return bad(res, 400, 'create_failed', campaign.error)
    await db.collection('bulkCallCampaigns').updateOne({ id: campaign.id }, { $set: { aiRecord: agent.record !== false, ...(showAs ? { showAs } : {}), ...(dryRun() ? { dryRun: true } : {}) } })
    callerIds.rememberLast(chatId, c.n.phoneNumber, showAs)
    res.status(201).json({ campaign: publicCampaign({ ...campaign, showAs, dryRun: dryRun() }), skipped: badCount ?? errors.length, doNotCall: dnc, rate: ai.RATE(), recordRate: agent.record !== false ? ai.RECORD_RATE() : 0 })
  }

  const withCampaign = (fn) => h(async (req, res) => {
    const c = await bulkCallService.getCampaign(String(req.params.id))
    if (!c || c.chatId !== String(req.webChatId)) return bad(res, 404, 'not_found', 'Campaign not found.')
    req.campaign = c
    return fn(req, res)
  })

  router.patch('/campaigns/:id', withCampaign(async (req, res) => {
    const name = String(req.body.name || '').trim().slice(0, 80)
    if (!name) return bad(res, 400, 'invalid_name', 'Give the campaign a name.')
    await db.collection('bulkCallCampaigns').updateOne({ id: req.campaign.id }, { $set: { name } })
    res.json({ campaign: publicCampaign({ ...req.campaign, name }) })
  }))

  router.get('/campaigns/:id', withCampaign(async (req, res) => {
    const c = req.campaign
    const nextRun = c.nextRunId ? await db.collection('bulkCallCampaigns').findOne({ id: c.nextRunId, chatId: c.chatId }, { projection: { _id: 0, id: 1, scheduledFor: 1, status: 1 } }) : null
    const engagement = await bulkCallService.campaignEngagement(c).catch(() => null)
    res.json({ campaign: { ...publicCampaign(c, true), live: live.liveView(c, voiceService), feed: live.feedOf([c], voiceService, 25), areas: live.areasOf(c), nextRun, engagement } })
  }))

  // One tap follow-up: kind = unanswered | listeners; when = now | best (tomorrow at the best hour).
  router.post('/campaigns/:id/followup', withCampaign(async (req, res) => {
    const kind = req.body?.kind === 'listeners' ? 'listeners' : 'unanswered', best = req.body?.when === 'best'
    const r = await bulkCallService.createFollowup(req.campaign.id, req.webChatId, kind, { at: best ? 'best' : null })
    if (r.error) return bad(res, 400, 'followup_failed', r.error)
    res.status(201).json({ campaign: publicCampaign(r), leadsCount: r.leadsCount, scheduledFor: r.scheduledFor || null })
  }))

  // One tap: delete the numbers the carrier said aren't in service from the saved contacts.
  router.post('/campaigns/:id/remove-bad-numbers', withCampaign(async (req, res) => {
    const r = await bulkCallService.removeNotInService(req.campaign.id, req.webChatId)
    if (!r) return bad(res, 404, 'not_found', 'Campaign not found.')
    if (!r.numbers.length || r.alreadyCleaned) return bad(res, 400, 'nothing_to_remove', r.alreadyCleaned ? 'These numbers were already removed.' : 'This campaign has no not-in-service numbers.')
    res.json({ ok: true, numbers: r.numbers.length, removed: r.removed, cleanList: r.cleanLeads.map(l => (l.name ? `${l.number},${l.name}` : l.number)).join('\n') })
  }))

  router.post('/campaigns/:id/stop-repeat', withCampaign(async (req, res) => {
    const r = await bulkCallService.stopRepeat(req.campaign.id)
    if (r?.error) return bad(res, 400, 'stop_repeat_failed', r.error)
    res.json({ ok: true, cancelledRuns: r.cancelledRuns, campaign: publicCampaign(await bulkCallService.getCampaign(req.campaign.id)) })
  }))

  // A saved campaign that never started needs the feature on the caller's plan now (running ones finish after a downgrade).
  router.post('/campaigns/:id/start', withCampaign(async (req, res) => {
    const ai = req.campaign.mode === 'ai'
    const c = await caller(req.webChatId, req.campaign.callerId, ai ? 'aiCampaigns' : 'bulkCall', ai ? 'AI conversation campaigns' : 'Bulk IVR campaigns')
    if (c.err) return bad(res, ...c.err)
    if (req.campaign.dryRun || dryRun()) {
      const low = req.campaign.status === 'series_ready' && await bulkCallService.partFundsError(req.campaign, req.webChatId)
      if (low) return bad(res, 402, 'start_failed', low.error)
      if (req.campaign.status === 'series_ready') await db.collection('bulkCallCampaigns').updateOne({ id: req.campaign.id, status: 'series_ready' }, { $set: { status: 'created' } })
      if (!req.campaign.dryRun || !(await sim.run(db.collection('bulkCallCampaigns'), req.campaign.id))) return bad(res, 400, 'start_failed', 'This campaign is not waiting to start.')
      return res.status(202).json({ dryRun: true, message: 'Preview mode: simulating the calls with made-up results. Nobody is dialed.' })
    }
    const r = req.campaign.status === 'series_ready' ? await bulkCallService.startSeriesPart(req.campaign.id, req.webChatId) : await bulkCallService.startCampaign(req.campaign.id)
    if (r?.maintenance) return bad(res, 503, 'bulk_maintenance', 'Bulk IVR is temporarily under maintenance — please try again later.')
    if (r?.error) return bad(res, r.lowBalance ? 402 : 400, 'start_failed', String(r.error).replace(/<[^>]+>/g, ''))
    res.json({ started: true })
  }))

  for (const [action, fn] of [['pause', 'pauseCampaign'], ['resume', 'resumeCampaign'], ['cancel', 'cancelCampaign']]) {
    router.post(`/campaigns/:id/${action}`, withCampaign(async (req, res) => {
      if (action === 'resume' && (req.campaign.dryRun || dryRun())) {
        if (req.campaign.dryRun) await sim.run(db.collection('bulkCallCampaigns'), req.campaign.id)
        return res.status(202).json({ dryRun: true, message: 'Preview mode: simulating the rest of the calls. Nobody is dialed.' })
      }
      const waiting = action === 'cancel' && ['series_waiting', 'series_ready'].includes(req.campaign.status)
      const r = waiting ? await bulkCallService.dropSeriesRest(req.campaign.id, req.webChatId) : await bulkCallService[fn](req.campaign.id, ...(action === 'cancel' ? ['Cancelled by user'] : []))
      if (r?.error) return bad(res, r.lowBalance ? 402 : 400, `${action}_failed`, String(r.error).replace(/<[^>]+>/g, ''))
      res.json({ ok: true, campaign: publicCampaign(await bulkCallService.getCampaign(req.campaign.id)) })
    }))
  }
}

module.exports = { routes }
