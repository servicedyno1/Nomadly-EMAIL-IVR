'use strict'
// After a Restart (or when Remote Desktop is found closed): wait for Windows, test the RDP port, repair it
// automatically if Windows is up but RDP is closed, and tell the customer the real outcome.
const { rdpText } = require('./rdp-live-text')

async function watchRdp({ instanceId, name, lang = 'en', send, alertAdmin = () => {}, chatId = null, firstWaitMs = 45000, pollMs = 15000, maxWaitMs = 240000, svc = require('./digitalocean-rdp-service'), sleep = (ms) => new Promise(r => setTimeout(r, ms)) }) {
  const t = rdpText(lang)
  await sleep(firstWaitMs)
  let live = await svc.rdpLive(instanceId)
  for (let waited = firstWaitMs; !live.open && waited < maxWaitMs; waited += pollMs) { await sleep(pollMs); live = await svc.rdpLive(instanceId) }
  if (live.open) return send(t.back(name, live.ip, live.port)), { state: 'back' }
  if (live.state === 'unknown') return { state: 'unknown' }
  const r = await svc.repairRdp(instanceId)
  if (r.ok) { send(t.fixed(name, r.live.ip, r.live.port)); alertAdmin(`🛠️ RDP auto-repaired after restart — ${name} (${chatId || '?'}) ${r.live.ip}:${r.live.port}\n${r.result || ''}`); return { state: 'fixed' } }
  send(t.still(name))
  alertAdmin(`🚨 RDP still closed after restart + auto-repair — ${name} (${chatId || '?'}) ${r.live?.ip || live.ip}:${r.live?.port || live.port}\nWindows agent: ${r.live?.agentUp ? 'online' : 'NOT reporting'} · repair ${r.ran ? 'ran' : 'did not run (agent did not pick it up)'}\n${r.result || ''}`)
  return { state: 'still_down', repair: r }
}
module.exports = { watchRdp }
