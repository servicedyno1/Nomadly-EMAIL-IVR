// RDP live check + auto-repair: agent reports RDP state, rdpLive tests the real port, repairRdp queues the in-guest
// repair and re-tests, the restart watcher only says "back" when RDP answers, and the AI support sees the live state.
// Run: cd /app/js && node tests/test_rdp_live_repair.js
require('dotenv').config({ path: require('path').join(__dirname, '../../backend/.env') })
const { MongoClient } = require('mongodb')
const net = require('net')
let pass = 0, fail = 0
const ok = (c, m, x = '') => { c ? pass++ : fail++; console.log(`${c ? '✅' : '❌'} ${m}${c || !x ? '' : ` — ${x}`}`) }
;(async () => {
  const cli = await MongoClient.connect(process.env.MONGO_URL), db = cli.db('test_rdp_live_repair'); await db.dropDatabase()
  const svc = require('../digitalocean-rdp-service'); svc.init(db, { notifyAdmin: () => {} })
  const S = db.collection('doRdpServers'), SID = 'aaaa1111-2222-3333-4444-555566667777', IID = `rdp-${SID}`
  const srv = net.createServer(c => c.end()).listen(0), port = srv.address().port
  await S.insertOne({ server_id: SID, ip_address: '127.0.0.1', status: 'active', label: 'nomadly-test', commands: [], agent_seen_at: new Date(), agent_rdp: { listening: true, port, at: new Date() }, expires_at: new Date(Date.now() + 20 * 86400e3) })

  // Agent query parsing
  const pr = svc.parseAgentRdp({ rdp: '0', rdp_port: '3390', rdp_svc: 'Stopped', rdp_deny: '1' })
  ok(pr && pr.listening === false && pr.port === 3390 && pr.svc === 'Stopped' && pr.deny === true, 'agent RDP state is parsed from the poll', JSON.stringify(pr))
  ok(svc.parseAgentRdp({}) === null, 'old agents (no rdp field) report nothing')

  let live = await svc.rdpLive(IID)
  ok(live.state === 'ok' && live.open && live.port === port, 'open RDP port → ok', JSON.stringify(live))
  await S.updateOne({ server_id: SID }, { $set: { 'agent_rdp.port': 1 } })
  live = await svc.rdpLive(IID)
  ok(live.state === 'down' && !live.open && live.agentUp, 'closed port while Windows reports in → down', JSON.stringify(live))
  await S.updateOne({ server_id: SID }, { $set: { agent_seen_at: new Date(Date.now() - 3600e3) } })
  ok((await svc.rdpLive(IID)).state === 'no_agent', 'closed port and silent agent → no_agent')
  ok((await svc.rdpLive('rdp-nope')).state === 'unknown', 'unknown server → unknown')
  await S.updateOne({ server_id: SID }, { $set: { agent_seen_at: new Date() } })

  // repairRdp: the "agent" completes the command and the port opens
  const agent = setInterval(async () => {
    const s = await S.findOne({ server_id: SID }); const c = (s.commands || []).find(x => x.type === 'rdp_repair' && x.status === 'pending')
    if (c) await S.updateOne({ server_id: SID, 'commands.id': c.id }, { $set: { 'commands.$.status': 'done', 'commands.$.result': 'before: listen=False | after: listen=True', 'agent_rdp.port': port } })
  }, 300)
  const r = await svc.repairRdp(IID, { waitMs: 15000 })
  ok(r.ok && r.ran && /after: listen=True/.test(r.result), 'repair runs in Windows and the port is open afterwards', JSON.stringify(r))
  clearInterval(agent)
  await svc.repairRdp(IID, { waitMs: 0 }); await svc.repairRdp(IID, { waitMs: 0 })
  ok((await S.findOne({ server_id: SID })).commands.filter(c => c.type === 'rdp_repair' && c.status === 'pending').length === 1, 'repeat requests reuse one pending repair')

  // Restart watcher (fake service)
  const { watchRdp } = require('../rdp-restart-watch')
  const msgs = [], admin = [], fake = (seq, rep) => ({ i: 0, rdpLive() { return seq[Math.min(this.i++, seq.length - 1)] }, repairRdp: async () => rep })
  const L = (open, state = open ? 'ok' : 'down') => ({ open, state, ip: '1.2.3.4', port: 3389, agentUp: true })
  let w = await watchRdp({ instanceId: IID, name: 'srv', send: m => msgs.push(m), alertAdmin: m => admin.push(m), svc: fake([L(false), L(true)]), sleep: async () => {} })
  ok(w.state === 'back' && /is back/.test(msgs.pop()), 'restart: "back" only once Remote Desktop answers')
  w = await watchRdp({ instanceId: IID, name: 'srv', send: m => msgs.push(m), alertAdmin: m => admin.push(m), svc: fake([L(false)], { ok: true, ran: true, live: L(true), result: 'fixed' }), sleep: async () => {} })
  ok(w.state === 'fixed' && /repaired it automatically/.test(msgs.pop()) && /auto-repaired/.test(admin.pop()), 'restart: still closed → auto-repair → customer told it is fixed')
  w = await watchRdp({ instanceId: IID, name: 'srv', lang: 'fr', send: m => msgs.push(m), alertAdmin: m => admin.push(m), svc: fake([L(false)], { ok: false, ran: false, live: L(false), result: null }), sleep: async () => {} })
  ok(w.state === 'still_down' && /technique/.test(msgs.pop()) && /still closed/.test(admin.pop()), 'restart: repair fails → customer told the team is on it (in their language), admin alerted')

  // AI support context: live state + not-expired, and a repair is queued when RDP is down
  const ai = require('../ai-support.js'); ai.initAiSupport(db)
  await db.collection('vpsPlansOf').insertOne({ chatId: '911', name: 'nomadly-test', host: '127.0.0.1', isRDP: true, status: 'RUNNING', provider: 'digitalocean-rdp', vpsId: IID, contaboInstanceId: IID, end_time: new Date(Date.now() + 20 * 86400e3) })
  await S.updateOne({ server_id: SID }, { $set: { 'agent_rdp.port': 1, commands: [] } })
  let ctx = await ai.getUserContext?.('911', 'my rdp is not letting me login') ?? null
  if (ctx === null) { const m = await ai.__test?.getUserContext?.('911', 'my rdp is not letting me login'); ctx = m }
  ok(typeof ctx === 'string' && /NOT expired/.test(ctx) && /Remote Desktop port 1 is CLOSED/.test(ctx), 'AI sees the server, that it is not expired, and that RDP is closed', String(ctx).slice(-500))
  await new Promise(r => setTimeout(r, 800))
  ok((await S.findOne({ server_id: SID })).commands.some(c => c.type === 'rdp_repair'), 'AI support starts the automatic repair')
  await S.updateOne({ server_id: SID }, { $set: { 'agent_rdp.port': port } })
  ctx = await ai.getUserContext('911', 'rdp help')
  ok(/is OPEN and answering/.test(ctx), 'AI sees an open port → points to the password instead')

  srv.close(); await db.dropDatabase(); await cli.close()
  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0)
})().catch(e => { console.error(e); process.exit(1) })
