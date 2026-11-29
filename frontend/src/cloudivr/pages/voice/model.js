export const C = { ok: '#34d399', bad: '#f87171', warn: '#fbbf24', core: '#818cf8', kam: '#22d3ee', media: '#f472b6', bot: '#a78bfa', idle: '#52525b' };

const TRUNK_EPS = /^(bird|multitel|multitel-out|telnyx|twilio|infobip|retell)$/i;
export const epOf = (name = '') => (String(name).match(/^PJSIP\/(.+)-[0-9a-f]+$/i) || [])[1] || String(name).split('/')[0];
export const fmtDur = (s) => { s = Math.max(0, Math.round(s)); const hh = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60; return hh ? `${hh}h ${m}m` : m ? `${m}m ${x}s` : `${x}s`; };
export const fmtBytes = (b) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.round(b / 1e6)} MB`);

// Snapshot from the SIP server → 3D nodes, links and live call paths.
export function buildModel(snap) {
  const sys = snap?.system || {}, ast = snap?.asterisk || {}, kam = snap?.kamailio || {};
  const svc = sys.services || {};
  const st = (s) => (svc[s]?.state === 'active' ? C.ok : svc[s] ? C.bad : C.idle);
  const endpoints = (ast.endpoints || []).filter(e => TRUNK_EPS.test(e.name));
  const regs = kam.registrations || [];
  const chans = ast.channels || [];
  const cpu = (sys.cpu || 0) / 100;

  const nodes = [
    { id: 'asterisk', label: 'ASTERISK', sub: `${sys.versions?.asterisk || ''} · ${chans.length} ch`, shape: 'core', pos: [-1, 0.4, 0], color: svc.asterisk?.state === 'active' ? C.core : C.bad, wire: true, pulse: cpu },
    { id: 'kamailio', label: 'KAMAILIO', sub: `${regs.length} phones · ${kam.stats?.['tmx:active_transactions'] ?? 0} tx`, shape: 'kam', pos: [4, 0.4, 0], color: svc.kamailio?.state === 'active' ? C.kam : C.bad },
    { id: 'rtpengine', label: 'RTPENGINE', sub: `${snap?.rtpengine?.sessions ?? 0} media sessions`, shape: 'media', pos: [4, -3.2, 0.5], color: svc.rtpengine?.state === 'active' ? C.media : C.bad },
    { id: 'engine', label: 'IVR / MEDIA', sub: 'callengine-media', shape: 'media', pos: [-1, -3.4, 0.5], color: st('callengine-media') === C.ok ? C.warn : C.bad },
    { id: 'bots', label: 'BOTS · CALLENGINE', sub: 'ARI control', shape: 'bot', pos: [-1, 4, -0.5], color: C.bot },
  ];
  const n = Math.max(endpoints.length, 1);
  endpoints.forEach((e, i) => nodes.push({ id: `trunk:${e.name}`, label: e.name.toUpperCase(), sub: `${e.state}${e.channels ? ` · ${e.channels} ch` : ''}`, shape: 'trunk', pos: [-7.5, 3 - (i * 6) / Math.max(n - 1, 1), Math.sin(i) * 1.2], color: e.state === 'online' ? C.ok : C.bad, dim: e.state !== 'online' }));
  const shown = regs.slice(0, 24);
  shown.forEach((r, i) => {
    const a = (i / Math.max(shown.length, 1)) * Math.PI * 1.2 - Math.PI * 0.6;
    nodes.push({ id: `phone:${r.user}:${i}`, user: r.user, label: shown.length <= 12 ? r.user : '', sub: '', shape: 'phone', pos: [8.5 + Math.cos(a) * 0.8, 0.4 + Math.sin(a) * 4, Math.cos(a * 2) * 1.5], color: C.kam });
  });

  const phoneId = (u) => nodes.find(x => x.user && u && String(u).includes(x.user))?.id;
  const legs = chans.map(c => ({ ...c, ep: epOf(c.name) }));
  const byId = Object.fromEntries(legs.map(l => [l.id, l]));
  const groups = [];
  const used = new Set();
  for (const b of ast.bridges || []) {
    const ls = (b.channels || []).map(id => byId[id]).filter(Boolean);
    if (ls.length) { groups.push(ls); ls.forEach(l => used.add(l.id)); }
  }
  legs.filter(l => !used.has(l.id)).forEach(l => groups.push([l]));
  const calls = groups.map((ls) => {
    const trunk = ls.find(l => TRUNK_EPS.test(l.ep)), soft = ls.find(l => l.ep === 'kamailio');
    const path = [];
    if (trunk) path.push(`trunk:${trunk.ep}`);
    path.push('asterisk');
    if (soft) { path.push('kamailio'); const p = phoneId(soft.exten) || phoneId(soft.connected); if (p) path.push(p); } else path.push('engine');
    if (!trunk && !soft) path.unshift('bots');
    const first = ls.reduce((m, l) => (l.created && (!m || l.created < m) ? l.created : m), null);
    return { id: ls.map(l => l.id).sort().join('+'), legs: ls, path, up: ls.some(l => l.state === 'Up'), from: (trunk || ls[0]).caller, to: (trunk || ls[0]).connected || (trunk || ls[0]).exten, via: trunk?.ep || soft?.ep || ls[0].ep, since: first };
  });

  const activeTrunks = new Set(calls.flatMap(c => c.path));
  const links = [
    ...endpoints.map(e => [`trunk:${e.name}`, 'asterisk', activeTrunks.has(`trunk:${e.name}`)]),
    ['asterisk', 'kamailio', calls.some(c => c.path.includes('kamailio'))],
    ['kamailio', 'rtpengine', (snap?.rtpengine?.sessions || 0) > 0],
    ['asterisk', 'engine', calls.some(c => c.path.includes('engine'))],
    ['bots', 'asterisk', chans.length > 0],
    ...shown.map((r, i) => ['kamailio', `phone:${r.user}:${i}`, false]),
  ];
  return { nodes, links, calls, endpoints, regs };
}
