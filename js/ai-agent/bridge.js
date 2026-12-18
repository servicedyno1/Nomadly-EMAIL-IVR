'use strict'
// One live AI conversation: phone audio in the Telnyx media-stream protocol (μ-law 8 kHz) ⇄ OpenAI Realtime speech-to-speech.
// The phone side is a Telnyx stream or the browser tester; `actions` does hangup/transfer for that side.
const WebSocket = require('ws')
const { LANG_NAMES, LANGUAGES: OPENING } = require('./languages')
const { Recorder } = require('./recorder')
const { opening, prepare } = require('./opening')
const { createAmd } = require('./amd')

const MODEL = () => process.env.AI_AGENT_MODEL || 'gpt-realtime'
// Call screeners (Google Voice, iPhone "Screen Unknown Callers", carrier screening) and voicemail greetings.
const SCREENER = /(state your name|say your name|record your name|(name and )?reason for (your|the) call|screening (service|this call|your call)|call screen|google (voice )?(assistant|is screening)|see if (this person|they|he|she) (is|are) available|person you('| a)re calling is using)/i
const VOICEMAIL = /(leave (me |us )?(a |your )?(message|name and number)|after the (tone|beep)|voice ?mail (box|service|system)|mailbox (is full|of)|reached the (voicemail|mailbox)|record your message|at the tone)/i
// "Wait for them to say hello": if nobody speaks this long after the call connects, the agent opens anyway.
const HELLO_WAIT_MS = () => parseInt(process.env.AI_AGENT_HELLO_WAIT_MS || '4000', 10)
// The opening (owner's first message or the standard one, always with the AI disclosure and — when recorded — the
// recording notice) is spoken first and cannot be interrupted.

function bookingRules(cal) {
  if (!cal) return ''
  return [
    '# Booking appointments',
    `- You can book ${cal.minutes}-minute appointments straight into the business calendar. Today is ${cal.today()}. Business time zone: ${cal.timeZone}. Bookable hours: ${cal.hours()}.`,
    '- To find free times, call check_availability with the date as YYYY-MM-DD (work out "tomorrow", "next Tuesday" and so on from today). Right before you call it, say a short line such as "One moment while I check."',
    '- Only offer times that check_availability returned, at most three at a time. Never guess or invent free times. If the day is full, offer nextAvailable.',
    '- Times are in the business time zone. If a time has callerTime, the caller is in another time zone: say both, e.g. "2 PM our time, that is 11 AM for you".',
    "- Before booking, get the caller's name (and a callback number if they want one other than the number they are calling from). Then call book_appointment with the exact start value of the chosen time.",
    '- When book_appointment succeeds, repeat the day, date and time back to confirm. If it fails, say so briefly and offer the other times or take a message.',
    '- Book at most one appointment per call.',
  ].join('\n')
}

function instructions(agent, ctx) {
  const who = ctx.direction === 'outbound' ? `You are calling ${ctx.leadName || 'a contact'} on behalf of the business.` : 'You are answering an incoming phone call for the business.'
  const opened = opening(agent, ctx.direction, !!ctx.record, ctx.leadName)
  const knowledge = agent.knowledge ? prepare(agent.knowledge, agent, ctx.leadName) : ''
  return [
    `You are ${agent.name}, an AI phone assistant for ${agent.businessName || 'a business'}. ${who}`,
    `# How the call started\nThe call has already been opened for you with exactly these words: "${opened}"\nYou have already greeted and introduced yourself; never greet or introduce yourself again. Do not repeat the AI or recording notice. Continue from the person's reply. If your script below starts with a greeting or an introduction, skip that part and go on from what comes after it.`,
    `# Your goal\n${prepare(agent.goal, agent, ctx.leadName)}`,
    ctx.reason ? `# Why you are calling\n${ctx.reason}` : '',
    knowledge ? `# What you know (use only this; never invent prices, policies or facts)\n${knowledge}` : '# Facts\nDo not invent prices, policies or facts. If you do not know, say someone will follow up.',
    '# Rules',
    '- Speak naturally. Never read stage directions, notes or anything written in brackets aloud.',
    '- This is a phone call: keep each reply to one or two short sentences and ask one question at a time.',
    `- Speak ${LANG_NAMES[agent.language] || 'English'}. If the person clearly speaks another language, switch to it and keep using it.`,
    agent.discloseAi !== false ? '- Never claim to be human. If asked, say you are an AI assistant.' : '- Do not announce that you are an AI unless the person asks; if they directly ask, answer honestly and never claim to be human.',
    '- Never ask for card numbers, passwords or one-time codes.',
    '- If the person asks not to be called again or to be removed from the list, apologise, call opt_out, then say goodbye.',
    ctx.afterHours ? '# Business hours\nThe business is closed right now. Say so briefly, offer to take a message (name, callback number and the message) and say someone will call back when it opens. You can still answer questions from what you know.' : '',
    agent.transferTo && !ctx.afterHours ? '- If the person wants to talk to a human, or is ready to go ahead, call transfer_call.' : '- You cannot transfer calls. If someone wants a human, offer to take a message.',
    keysLine(agent, ctx),
    agent.takeMessages || ctx.afterHours ? '- If they want to leave a message, get their name, a callback number and the message, then call take_message.' : '',
    '- As soon as you know how it went (interested, not interested, call back later), call record_outcome.',
    '- When the conversation is over, say a short goodbye and call end_call.',
    bookingRules(ctx.calendar),
  ].filter(Boolean).join('\n')
}

const KEY_SAYS = { transfer: 'to be connected to a person', message: 'to leave a message', hangup: 'to end the call', repeat: 'to hear that again' }
// Keypad options: the phone system acts on the key itself; the AI only offers them.
function keysLine(agent, ctx) {
  const keys = (agent.keys || []).filter(k => !(ctx.afterHours && k.action === 'transfer'))
  if (!keys.length) return ''
  const list = keys.map(k => `press ${k.key} ${k.label || KEY_SAYS[k.action]}`).join('; ')
  return `- Keypad options (the phone system handles the key press itself): ${list}. ${ctx.direction === 'outbound' ? 'Right after the person first responds, clearly tell them these keypad options in one sentence.' : 'The greeting already listed them; repeat them whenever the person is unsure what to do.'}`
}

const fn = (name, description, properties = {}, required = []) => ({ type: 'function', name, description, parameters: { type: 'object', properties, required } })
const SLOW = new Set(['check_availability', 'book_appointment']) // answered when the calendar replies
function tools(agent, ctx = {}) {
  const t = [
    fn('end_call', 'Hang up. Use after saying goodbye.'),
    fn('record_outcome', 'Save how the conversation went.', { outcome: { type: 'string', enum: ['interested', 'not_interested', 'callback'] }, note: { type: 'string', description: 'One short sentence, e.g. a good time to call back.' } }, ['outcome']),
    fn('opt_out', 'The person asked not to be called again.'),
  ]
  if (agent.transferTo && !ctx.afterHours) t.push(fn('transfer_call', 'Connect the person to a human at the business now.'))
  if (agent.takeMessages || ctx.afterHours) t.push(fn('take_message', 'Save a message for the business.', { name: { type: 'string' }, callback_number: { type: 'string' }, message: { type: 'string' } }, ['message']))
  if (ctx.calendar) {
    t.push(fn('check_availability', 'Free appointment times on one day of the business calendar.', { date: { type: 'string', description: 'The day, YYYY-MM-DD.' } }, ['date']))
    t.push(fn('book_appointment', 'Book an appointment in the business calendar at one of the free times.', {
      start: { type: 'string', description: 'The exact start value of a free time from check_availability.' }, name: { type: 'string', description: "The caller's full name." },
      phone: { type: 'string', description: 'Callback number, only if different from the number they call from.' }, note: { type: 'string', description: 'What the appointment is for, in a few words.' },
    }, ['start', 'name']))
  }
  return t
}

// 'low' eagerness = most patient turn detection (waits for a natural pause, up to ~8 s) so callers can think
// and pause after a question without being talked over. Barge-in (interrupt) and the idle check-in are unchanged.
const vad = (interrupt, respond = true) => ({ type: 'semantic_vad', eagerness: 'low', create_response: respond, interrupt_response: interrupt })
// Silence after the agent's turn before we check the person is still there, and again before we give up.
const IDLE_MS = () => parseInt(process.env.AI_AGENT_IDLE_MS || '7000', 10)

class Bridge {
  constructor({ agent, ctx, media, actions, log = console.log }) {
    Object.assign(this, { agent, ctx, media, actions, log })
    this.result = { transcript: [], outcome: null, note: null, message: null, optedOut: false, transferredTo: null, voicemail: false, booking: null, usage: { input: 0, output: 0 } }
    this.rec = ctx.record ? new Recorder() : null
    this.responding = false // a response is being generated
    this.creating = false // response.create sent, response.created not seen yet
    this.queued = null // response.create waiting for the current response to finish
    this.closed = false
    this.interruptible = false
    this.ending = null // 'hangup' | 'transfer' once the last words are queued
    // Outbound calls never speak until the far end is answered (call.answered / answering-machine result), and then
    // wait for the person to speak first ("Hello?"). Inbound and browser tests are live from the start.
    this.callLive = ctx.direction !== 'outbound' || !!ctx.test
    this.liveAt = this.callLive ? Date.now() : null
    this.waitHello = ctx.direction === 'outbound' && agent.waitForHello !== false
    this.machine = false // answering machine / voicemail reached
    this.nudged = 0 // "Are you still there?" prompts sent this silence
    this.opened = false
    // Machine detection from the far end's own audio (long recorded greeting, then the beep).
    this.amd = ctx.direction === 'outbound' && !ctx.test ? createAmd({
      onMachine: ({ greetingMs }) => { this.log(`[AIAgent] answering machine detected on the call (greeting ${greetingMs} ms)`); this.onMachine() },
      onBeep: (hz) => { this.log(`[AIAgent] voicemail beep heard (${hz} Hz)`); this.beep() },
    }) : null
  }

  start() {
    this.ai = new WebSocket(`wss://api.openai.com/v1/realtime?model=${MODEL()}`, { headers: { Authorization: `Bearer ${process.env.APP_OPEN_API_KEY}` } })
    this.ai.on('open', () => this.send({ type: 'session.update', session: {
      type: 'realtime', instructions: instructions(this.agent, this.ctx), output_modalities: ['audio'], tools: tools(this.agent, this.ctx), tool_choice: 'auto',
      audio: { input: { format: { type: 'audio/pcmu' }, transcription: { model: 'gpt-4o-mini-transcribe' }, noise_reduction: { type: 'near_field' }, turn_detection: vad(false, !this.waitHello) }, output: { format: { type: 'audio/pcmu' }, voice: this.agent.voice, speed: this.agent.speed || 1 } },
    } }))
    this.ai.on('message', (m) => { try { this.onAi(JSON.parse(m)) } catch (e) { this.log(`[AIAgent] event error: ${e.message}`) } })
    this.ai.on('close', () => { if (!this.closed) this.actions.hangup('ai_closed') })
    this.ai.on('error', (e) => this.log(`[AIAgent] OpenAI socket error: ${e.message}`))
    const max = this.agent.maxMinutes * 60000
    this.timers = [setTimeout(() => this.wrapUp('The call time limit is reached.'), Math.max(30000, max - 25000)), setTimeout(() => this.actions.hangup('max_duration'), max + 5000)]
  }

  // Speaks the opening once the call is live (right away, or after the person's "Hello?" when waiting for it).
  open(why) {
    if (this.opened || this.closed || this.machine || !this.callLive) return
    this.opened = true
    clearTimeout(this.helloTimer)
    if (why) this.log(`[AIAgent] opening after ${why}`)
    // From now on the person's turns get answers again (they were held back only while waiting for "Hello?").
    if (this.waitHello) this.send({ type: 'session.update', session: { type: 'realtime', audio: { input: { turn_detection: vad(false) } } } })
    this.createResponse({ instructions: `Start the call now. Say exactly this, then stop and listen: "${opening(this.agent, this.ctx.direction, !!this.rec, this.ctx.leadName)}"`, tool_choice: 'none' })
  }

  // Both must hold before the agent may speak: the OpenAI session is ready and the far end answered a human.
  maybeStart() {
    if (!this.sessionReady || !this.callLive || this.opened || this.machine || this.started) return
    this.started = true
    if (this.waitHello) this.helloTimer = setTimeout(() => this.open('no hello'), HELLO_WAIT_MS())
    else this.open()
  }

  // Telnyx told us the far end picked up (a person). Lets the opening run.
  answered() { if (this.callLive || this.machine) return; this.callLive = true; this.liveAt = Date.now(); this.maybeStart() }

  // Answering machine / voicemail reached: stop talking, don't converse. Wait for the beep, then leave one message.
  onMachine() {
    if (this.machine || this.screened || this.ending) return
    this.machine = true
    this.callLive = true
    this.opened = true
    clearTimeout(this.helloTimer)
    clearTimeout(this.idleTimer)
    this.cutPlayback()
    this.send({ type: 'session.update', session: { type: 'realtime', audio: { input: { turn_detection: vad(false, false) } } } })
    this.vmTimer = setTimeout(() => this.voicemail(), 9000) // fallback if no beep event arrives
  }
  beep() { if (this.machine && !this.result.voicemail) { clearTimeout(this.vmTimer); this.voicemail() } }

  // Quiet after the agent spoke: nudge once, then wrap up.
  // Start the silence watch only once the agent's audio has finished playing (Telnyx echoes the mark).
  markIdle() { if (!this.closed && !this.ending && this.opened && !this.machine && !this.responding && !this.queued) this.toPhone({ event: 'mark', mark: { name: 'idle' } }) }
  armIdle() {
    clearTimeout(this.idleTimer)
    if (this.closed || this.ending || !this.opened || this.machine || !this.interruptible) return
    this.idleTimer = setTimeout(() => this.nudge(), this.screened ? 20000 : IDLE_MS())
  }
  nudge() {
    if (this.closed || this.ending || this.responding || this.creating) return
    if (this.nudged >= 1) return this.wrapUp('No response from the caller.')
    this.nudged += 1
    const o = OPENING[this.agent.language] || OPENING.en
    this.createResponse({ instructions: `Say only this, warmly: "${o.stillThere || 'Are you still there?'}"`, tool_choice: 'none' })
    this.idleTimer = setTimeout(() => this.nudge(), IDLE_MS())
  }

  send(o) { if (this.ai?.readyState === WebSocket.OPEN) this.ai.send(JSON.stringify(o)) }
  // Only one response can run at a time: a create sent while one is running waits for its response.done.
  createResponse(response) {
    if (this.closed) return
    if (this.responding || this.creating) { this.queued = response || {}; return }
    this.creating = true
    this.lastCreate = response || {}
    this.send({ type: 'response.create', ...(response && Object.keys(response).length ? { response } : {}) })
  }
  flush() {
    if (!this.queued || this.responding || this.creating) return
    const r = this.queued
    this.queued = null
    this.createResponse(r)
  }
  toPhone(o) { if (this.media.readyState === WebSocket.OPEN) this.media.send(JSON.stringify(o)) }
  say(role, text) {
    const t = String(text || '').trim()
    if (!t) return
    this.result.transcript.push({ role, text: t, at: new Date() })
    if (this.ctx.test) this.toPhone({ event: 'transcript', role, text: t })
    if (role === 'caller' && this.ctx.direction === 'outbound' && !this.ending) this.heard(t)
  }

  // What the far end said tells us who answered: a call screener (Google Voice, iPhone, carrier) or a voicemail box.
  heard(t) {
    if (!this.screened && !this.machine && Date.now() - (this.liveAt || Date.now()) < 20000 && SCREENER.test(t)) {
      this.screened = true
      this.result.screened = true
      clearTimeout(this.helloTimer)
      this.log('[AIAgent] call screener detected')
      this.opened = true
      this.cutPlayback()
      this.send({ type: 'session.update', session: { type: 'realtime', audio: { input: { turn_detection: vad(false) } } } })
      this.createResponse({ instructions: `An automated call-screening assistant answered (not the person yet). Reply to it in ONE short sentence: your name,${this.agent.discloseAi !== false ? ' that you are an AI assistant' : ''} calling${this.agent.businessName ? ` for ${this.agent.businessName}` : ''}, and the reason for the call. Then stop and wait silently — the person may pick up next; when they do, greet them and continue normally.`, tool_choice: 'none' })
      return
    }
    if (!this.machine && !this.screened && Date.now() - (this.liveAt || Date.now()) < 25000 && VOICEMAIL.test(t)) { this.log('[AIAgent] voicemail greeting heard'); this.onMachine() }
  }
  cutPlayback() {
    this.toPhone({ event: 'clear' })
    this.rec?.cut()
    if (this.responding || this.creating) this.send({ type: 'response.cancel' })
    this.queued = null
  }

  // Phone side → OpenAI.
  onMedia(msg) {
    if (msg.event === 'media' && msg.media?.payload && msg.media.track !== 'outbound') {
      this.rec?.addCaller(msg.media.payload)
      if (this.amd && this.callLive && !this.result.voicemail) this.amd.feed(Buffer.from(msg.media.payload, 'base64'))
      this.send({ type: 'input_audio_buffer.append', audio: msg.media.payload })
    }
    else if (msg.event === 'mark') this.onMark(msg.mark?.name)
    else if (msg.event === 'stop') this.stop()
  }

  onMark(name) {
    if (name === 'idle') return this.armIdle()
    if (name === 'greeted' && !this.interruptible) {
      this.interruptible = true
      this.send({ type: 'session.update', session: { type: 'realtime', audio: { input: { turn_detection: vad(true) } } } })
    } else if (name === 'end' && this.ending) {
      const how = this.ending
      this.ending = 'done'
      if (how === 'transfer') this.actions.transfer(this.agent.transferTo)
      else if (how === 'hangup') this.actions.hangup('goodbye')
    }
  }

  onAi(e) {
    switch (e.type) {
      case 'session.updated':
        if (this.sessionReady) break
        this.sessionReady = true
        this.maybeStart()
        break
      case 'input_audio_buffer.speech_stopped':
        if (this.waitHello && !this.opened) this.open('hello')
        break
      case 'response.created': this.creating = false; this.responding = true; break
      case 'response.output_audio.delta':
        if (this.item !== e.item_id) { this.item = e.item_id; this.itemStart = Date.now(); this.itemMs = 0 }
        this.itemMs += Buffer.byteLength(e.delta, 'base64') / 8
        this.toPhone({ event: 'media', media: { payload: e.delta } })
        this.rec?.addAgent(e.delta)
        break
      case 'input_audio_buffer.speech_started':
        // Any speech from the caller resets the "still there?" silence watch.
        this.nudged = 0
        clearTimeout(this.idleTimer)
        // Waiting for "Hello?": the person is talking → hold the 4 s fallback; speech_stopped opens the call
        // (a long safety timer still opens it if the end of speech is never detected).
        if (this.waitHello && !this.opened) { clearTimeout(this.helloTimer); this.helloTimer = setTimeout(() => this.open('long hello'), 10000); break }
        // Caller talks over the agent: stop playback and cut the agent's turn to what was heard.
        if (this.interruptible && !this.ending && this.item) {
          this.toPhone({ event: 'clear' })
          this.rec?.cut()
          this.send({ type: 'conversation.item.truncate', item_id: this.item, content_index: 0, audio_end_ms: Math.max(0, Math.round(Math.min(this.itemMs, Date.now() - this.itemStart))) })
          this.item = null
        }
        break
      case 'response.output_audio_transcript.done': this.say('agent', e.transcript); break
      case 'conversation.item.input_audio_transcription.completed': this.say('caller', e.transcript); break
      case 'response.done': this.responding = false; this.onResponseDone(e.response || {}); this.flush(); this.markIdle(); break
      case 'error':
        if (e.error?.code !== 'response_cancel_not_active') this.creating = false
        // Our create collided with a response the server started itself (caller spoke): retry after it ends.
        if (e.error?.code === 'conversation_already_has_active_response' && this.lastCreate && !this.queued) this.queued = this.lastCreate
        this.log(`[AIAgent] OpenAI error: ${JSON.stringify(e.error || {}).slice(0, 300)}`)
        require('../provider-health').openaiRefused(e.error)
        this.flush()
        break
      default: break
    }
  }

  onResponseDone(r) {
    this.item = null
    this.result.usage.input += r.usage?.input_tokens || 0
    this.result.usage.output += r.usage?.output_tokens || 0
    if (!this.interruptible && !this.greetMarked) { this.greetMarked = true; this.toPhone({ event: 'mark', mark: { name: 'greeted' } }) }
    if (r.status === 'cancelled') return
    const out = r.output || []
    const calls = out.filter(o => o.type === 'function_call')
    const spoke = out.some(o => o.type === 'message')
    if (this.ending === 'hangup' || this.ending === 'transfer') { if (calls.length) this.reply(calls); this.toPhone({ event: 'mark', mark: { name: 'end' } }); return }
    if (calls.length) this.runTools(calls, spoke).catch(e => this.log(`[AIAgent] tool error: ${e.message}`))
  }

  // Answers every tool call, then either ends the call after the spoken words play, or lets the agent continue.
  // Calendar tools are answered when Google replies; a short filler line covers the wait if the agent said nothing.
  async runTools(calls, spoke) {
    let end = null, note = null
    const outputs = {}
    if (!spoke && calls.some(c => SLOW.has(c.name))) this.filler()
    for (const c of calls) {
      let args = {}
      try { args = JSON.parse(c.arguments || '{}') } catch (_) { /* ignore */ }
      if (SLOW.has(c.name)) outputs[c.call_id] = await this.slowTool(c.name, args)
      else if (c.name === 'end_call') end = end || 'hangup'
      else if (c.name === 'transfer_call' && this.agent.transferTo) { end = 'transfer'; this.result.transferredTo = this.agent.transferTo }
      else if (c.name === 'opt_out') { this.result.optedOut = true; this.result.outcome = 'opted_out'; note = 'Removed from the list. Apologise briefly, say goodbye and call end_call.' }
      else if (c.name === 'record_outcome') { if (!this.result.optedOut && !this.result.booking) this.result.outcome = args.outcome || null; this.result.note = String(args.note || '').slice(0, 300) || null }
      else if (c.name === 'take_message') { this.result.message = { name: String(args.name || '').slice(0, 80), callback: String(args.callback_number || '').slice(0, 30), text: String(args.message || '').slice(0, 1000) }; if (!this.result.optedOut) this.result.outcome = this.result.outcome || 'message' }
    }
    if (this.closed) return
    this.reply(calls, note, outputs)
    if (!end) return this.createResponse()
    this.ending = end
    if (spoke) this.toPhone({ event: 'mark', mark: { name: 'end' } })
    else this.createResponse({ instructions: end === 'transfer' ? 'Tell them in one short sentence that you are connecting them now.' : 'Say a short, friendly goodbye.', tool_choice: 'none' })
  }

  async slowTool(name, args) {
    const cal = this.ctx.calendar
    if (!cal) return { ok: false, error: 'Booking is not available on this call. Offer to take a message instead.' }
    try {
      if (name === 'check_availability') return await cal.check(args)
      const r = await cal.book({ ...args, phone: args.phone || this.ctx.callerNumber || null }, this.result.booking)
      if (!r.ok) return r
      this.result.booking = r.booking
      if (!this.result.optedOut) this.result.outcome = 'booked'
      this.log(`[AIAgent] booked ${r.booking.start} (${r.booking.timeZone}) event=${r.booking.eventId}`)
      return r.reply
    } catch (e) {
      this.log(`[AIAgent] ${name} failed: ${e.code || ''} ${e.message}`)
      return { ok: false, error: 'The calendar could not be reached right now. Apologise and offer to take a message so the business can confirm a time.' }
    }
  }

  // Out-of-band line so the caller doesn't hear silence while the calendar answers (not added to the conversation).
  filler() {
    const o = OPENING[this.agent.language] || OPENING.en
    this.createResponse({ conversation: 'none', input: [], output_modalities: ['audio'], tool_choice: 'none', metadata: { kind: 'filler' }, instructions: `Say only this, warmly and briefly: "${o.wait}"` })
  }

  reply(calls, note, outputs = {}) {
    for (const c of calls) {
      const out = outputs[c.call_id] || { ok: true, ...(note && c.name === 'opt_out' ? { next: note } : {}) }
      this.send({ type: 'conversation.item.create', item: { type: 'function_call_output', call_id: c.call_id, output: JSON.stringify(out) } })
    }
  }

  // Ends the conversation politely (time limit, empty wallet…).
  // The caller pressed a keypad option the AI has to handle (message, repeat).
  keyPressed(digit, k) {
    if (this.closed || this.ending) return
    if (this.responding) this.send({ type: 'response.cancel' })
    const what = k.action === 'message' ? 'Ask for their name, a callback number and their message, then call take_message.' : 'Briefly repeat the key information you just gave.'
    this.createResponse({ instructions: `The caller pressed ${digit}${k.label ? ` (${k.label})` : ''}. ${what}` })
  }

  wrapUp(why) {
    if (this.closed || this.ending) return
    this.ending = 'hangup'
    this.send({ type: 'response.cancel' })
    this.createResponse({ instructions: `${why} Politely wrap up in one sentence and say goodbye now.`, tool_choice: 'none' })
  }

  // Outbound call reached an answering machine: leave one short voicemail, then hang up.
  voicemail() {
    if (this.closed || this.ending) return
    clearTimeout(this.vmTimer)
    this.result.voicemail = true
    this.ending = 'hangup'
    this.opened = true
    clearTimeout(this.helloTimer)
    this.toPhone({ event: 'clear' })
    this.rec?.cut()
    this.send({ type: 'response.cancel' })
    this.createResponse({ instructions: 'You reached voicemail, not a person. Leave one short message (under 20 seconds): who you are, who you are calling for, why, and that they can call back this number. Then say goodbye.', tool_choice: 'none' })
  }

  stop() {
    if (this.closed) return
    this.closed = true
    clearTimeout(this.helloTimer)
    clearTimeout(this.idleTimer)
    clearTimeout(this.vmTimer)
    for (const t of this.timers || []) clearTimeout(t)
    try { this.ai?.close() } catch (_) { /* ignore */ }
  }
}

module.exports = { Bridge, opening, instructions, tools }
