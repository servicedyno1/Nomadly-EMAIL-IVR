// Destination answers vs trunk refusals, backup trunk, playback retry. Run: cd /app && node js/tests/test_callengine_dest_causes.js
process.env.ASTERISK_ARI_URL = 'https://x:8089'; process.env.ASTERISK_ARI_PASSWORD = 'p'; process.env.BIRD_API_KEY = 'k'; process.env.CALLER_ID_PASSTHROUGH_TRUNK = 'multitel-out'
process.env.BIRD_MAX_CPS = '1000'; process.env.CALL_ENGINE_EARLY_MS = '300'; delete process.env.CALL_ENGINE_TRUNK; delete process.env.CALL_ENGINE_BACKUP_TRUNK
const ce = require('/app/js/callengine')
const FO = ce.failover
let pass = 0, fail = 0
const ok = (n, c) => { c ? pass++ : fail++; console.log(`${c ? '✅' : '❌'} ${n}`) }
const wait = (ms = 20) => new Promise(r => setTimeout(r, ms))
FO.setAlert(() => {})
const posts = []
ce.ari = () => ({ request: async (o) => { posts.push({ u: o.url, b: o.data, o: { params: o.params } }); return { data: {} } }, post: async (u, b, o) => { posts.push({ u, b, o }); return { data: {} } }, get: async () => ({ data: [] }), delete: async () => ({}) })
const E = (type, extra) => ce._onEvent({ type, ...extra })
const dials = () => posts.filter(p => /^\/channels\/[^/]+$/.test(p.u))
const lastId = () => dials()[dials().length - 1].u.split('/').pop()
const hang = (id, cause) => { E('ChannelHangupRequest', { channel: { id }, cause }); E('ChannelDestroyed', { channel: { id } }) }
async function dial(cause) {
  const before = dials().length
  const p = ce.createOutboundCall('+18555260730', '+19732073849', null, null, {})
  await wait(30); hang(lastId(), cause)
  await wait(60); if (dials().length > before + 1) hang(lastId(), cause)
  const r = await p
  return { r, n: dials().length - before, backup: dials().slice(before).some(d => /@multitel-out$/.test(d.o.params.endpoint)) }
}
;(async () => {
  ce._setConnected(true)
  for (const c of [19, 18, 20, 27, 1]) {
    const { r, n } = await dial(c)
    ok(`cause ${c} (destination answer): one dial, not "refused", no backup`, n === 1 && !r.refused)
  }
  ok('destination answers never mark Bird down', !FO.isDown('bird'))
  FO.reset()
  let x = await dial(34)
  ok(`cause 34 (Bird congestion): backup through MultiTEL once (${JSON.stringify({ n: x.n, b: x.backup, r: x.r.refused })})`, x.n === 2 && x.backup)
  FO.reset(); for (let i = 0; i < 5; i++) { await ce.originate({}, '+1', '+15551230001', 30, 'multitel-out'); hang(lastId(), 21); await wait(5) }
  ok('MultiTEL marked down', FO.isDown('multitel-out'))
  x = await dial(34)
  ok('MultiTEL down: no "backup" back through Bird (one dial only)', x.n === 1 && !x.backup && x.r.refused)

  FO.reset(); process.env.BIRD_ONLY = 'true'
  x = await dial(34)
  ok('BIRD_ONLY: a Bird refusal is not redialed through any backup (one dial)', x.n === 1 && !x.backup && x.r.refused)
  delete process.env.BIRD_ONLY
  // Failed playback is retried once; a second failure is not.
  FO.reset()
  const l = await ce.originate({}, '+18555260730', '+15551239999'); const id = l.id.slice(3)
  E('ChannelStateChange', { channel: { id, state: 'Up' } }); await wait()
  await ce.playbackStart(l.id, 'https://x/a.mp3')
  const plays = () => posts.filter(p => /\/play\//.test(p.u))
  const pid = () => plays()[plays().length - 1].u.split('/').pop()
  const n0 = plays().length
  E('PlaybackFinished', { playback: { id: pid(), state: 'failed', media_uri: 'sound:x' } }); await wait(700)
  ok('failed playback retried once', plays().length === n0 + 1)
  E('PlaybackFinished', { playback: { id: pid(), state: 'failed', media_uri: 'sound:x' } }); await wait(700)
  ok('second failure not retried again', plays().length === n0 + 1)
  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0)
})()
