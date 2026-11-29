import React from 'react';
import { Activity, Cpu, HardDrive, MemoryStick, PhoneCall, Radio, Smartphone, Server, ScrollText } from 'lucide-react';
import { fmtDur, fmtBytes } from './model';

const Panel = ({ title, icon: Icon, children, testid, className = '' }) => (
  <section className={`pointer-events-auto rounded-xl border border-white/10 bg-[#0b0d14]/70 backdrop-blur-xl p-3 text-[12px] text-zinc-300 ${className}`} data-testid={testid}>
    <h3 className="flex items-center gap-2 text-[11px] uppercase tracking-[.18em] text-zinc-400 mb-2"><Icon className="w-3.5 h-3.5" />{title}</h3>
    {children}
  </section>
);
const Dot = ({ ok }) => <span className={`inline-block w-2 h-2 rounded-full mr-2 ${ok ? 'bg-emerald-400 shadow-[0_0_8px_#34d399]' : 'bg-red-400 shadow-[0_0_8px_#f87171]'}`} />;
const Bar = ({ pct, testid }) => <div className="h-1.5 rounded-full bg-white/10 overflow-hidden" data-testid={testid}><div className="h-full rounded-full bg-indigo-400 transition-[width] duration-700" style={{ width: `${Math.min(100, Math.max(0, pct))}%`, background: pct > 85 ? '#f87171' : pct > 65 ? '#fbbf24' : '#818cf8' }} /></div>;

export function Health({ sys }) {
  if (!sys) return null;
  const memPct = sys.mem ? 100 * (1 - sys.mem.available / sys.mem.total) : 0;
  const diskPct = sys.disk ? 100 * (1 - sys.disk.free / sys.disk.total) : 0;
  return (
    <Panel title={`Server · ${sys.host}`} icon={Server} testid="voice-health">
      <div className="space-y-2">
        <div><div className="flex justify-between"><span className="flex items-center gap-1"><Cpu className="w-3 h-3" />CPU ({sys.cpus})</span><b data-testid="voice-cpu">{sys.cpu}%</b></div><Bar pct={sys.cpu} /></div>
        <div><div className="flex justify-between"><span className="flex items-center gap-1"><MemoryStick className="w-3 h-3" />Memory</span><b>{fmtBytes(sys.mem.total - sys.mem.available)} / {fmtBytes(sys.mem.total)}</b></div><Bar pct={memPct} /></div>
        <div><div className="flex justify-between"><span className="flex items-center gap-1"><HardDrive className="w-3 h-3" />Disk</span><b>{fmtBytes(sys.disk.total - sys.disk.free)} / {fmtBytes(sys.disk.total)}</b></div><Bar pct={diskPct} /></div>
        <div className="flex justify-between text-zinc-400"><span>Load {sys.load?.map(x => x.toFixed(2)).join(' · ')}</span><span>Up {fmtDur(sys.uptime)}</span></div>
        <div className="pt-1 border-t border-white/5 space-y-1">{Object.entries(sys.services || {}).map(([k, v]) => (
          <div key={k} className="flex justify-between" data-testid={`voice-svc-${k}`}><span><Dot ok={v.state === 'active'} />{k}</span><span className="text-zinc-500">{v.state}{v.restarts ? ` · ${v.restarts} restarts` : ''}</span></div>
        ))}</div>
      </div>
    </Panel>
  );
}

export function Trunks({ endpoints }) {
  return (
    <Panel title="Trunks & providers" icon={Radio} testid="voice-trunks">
      {endpoints.length ? endpoints.map(e => (
        <div key={e.name} className="flex justify-between py-0.5" data-testid={`voice-trunk-${e.name}`}><span><Dot ok={e.state === 'online'} />{e.name}</span><span className="text-zinc-500">{e.state}{e.channels ? ` · ${e.channels} live` : ''}</span></div>
      )) : <p className="text-zinc-500">No trunks reported.</p>}
    </Panel>
  );
}

export function Phones({ regs }) {
  return (
    <Panel title={`Softphones online · ${regs.length}`} icon={Smartphone} testid="voice-phones" className="max-h-56 overflow-auto">
      {regs.length ? regs.map((r, i) => (
        <div key={`${r.user}${i}`} className="py-0.5 flex justify-between gap-3" data-testid={`voice-phone-${i}`}><span className="text-cyan-300 font-mono">{r.user}</span><span className="text-zinc-500 truncate" title={r.ua}>{String(r.ua || '').slice(0, 24)} · {String(r.socket || '').split(':')[0]}</span></div>
      )) : <p className="text-zinc-500">No phones signed in right now.</p>}
    </Panel>
  );
}

export function Calls({ calls, now }) {
  return (
    <Panel title={`Live calls · ${calls.length}`} icon={PhoneCall} testid="voice-calls" className="max-h-60 overflow-auto">
      {calls.length ? calls.map((c, i) => (
        <div key={c.id} className="py-1 border-b border-white/5 last:border-0" data-testid={`voice-call-${i}`}>
          <div className="flex justify-between"><span className="font-mono">{c.from || '?'} → {c.to || '?'}</span><b className={c.up ? 'text-emerald-400' : 'text-amber-300'}>{c.up ? 'talking' : 'ringing'}</b></div>
          <div className="text-zinc-500">{c.via} · {c.legs.length} leg{c.legs.length > 1 ? 's' : ''}{c.since ? ` · ${fmtDur((now - Date.parse(c.since)) / 1000)}` : ''}</div>
        </div>
      )) : <p className="text-zinc-500">No calls right now. They appear here and fly across the map as they happen.</p>}
    </Panel>
  );
}

const KIND = { 'call-start': 'text-amber-300', 'call-answer': 'text-emerald-400', 'call-end': 'text-zinc-400', 'reg-on': 'text-cyan-300', 'reg-off': 'text-zinc-500', 'trunk-up': 'text-emerald-400', 'trunk-down': 'text-red-400', 'svc-up': 'text-emerald-400', 'svc-down': 'text-red-400', fail: 'text-red-400', error: 'text-red-400', info: 'text-indigo-300' };
export function EventLog({ events }) {
  return (
    <Panel title="Live event log" icon={ScrollText} testid="voice-events" className="max-h-64 overflow-auto">
      {events.length ? [...events].reverse().map(e => (
        <div key={e.id} className="py-0.5 flex gap-2" data-testid="voice-event"><span className="text-zinc-600 font-mono shrink-0">{new Date(e.at).toLocaleTimeString([], { hour12: false })}</span>{e.brand && e.brand !== 'Nomadly' ? <span className="shrink-0 px-1.5 rounded bg-violet-500/15 text-violet-300" data-testid="voice-event-brand">{e.brand}</span> : null}<span className={KIND[e.kind] || ''}>{e.text}</span></div>
      )) : <p className="text-zinc-500">Waiting for activity…</p>}
    </Panel>
  );
}

export function NodeInfo({ id, model, snap, onClose }) {
  if (!id) return null;
  const n = model.nodes.find(x => x.id === id);
  if (!n) return null;
  const sys = snap?.system || {}, kam = snap?.kamailio || {};
  const rows = id === 'asterisk' ? [['Version', sys.versions?.asterisk], ['Channels', snap?.asterisk?.channels?.length], ['Bridges', snap?.asterisk?.bridges?.length], ['Up since', sys.services?.asterisk?.since]]
    : id === 'kamailio' ? [['Version', sys.versions?.kamailio], ['Phones signed in', kam.registrations?.length], ['Requests received', kam.stats?.['core:rcv_requests']], ['Forwarded', kam.stats?.['core:fwd_requests']], ['Dropped', kam.stats?.['core:drop_requests']], ['4xx replies', kam.stats?.['sl:4xx_replies']], ['Uptime', kam.uptime ? fmtDur(kam.uptime) : '']]
      : id === 'rtpengine' ? [['Media sessions', snap?.rtpengine?.sessions], ['State', sys.services?.rtpengine?.state]]
        : id.startsWith('trunk:') ? [['State', n.sub], ['Live calls', model.calls.filter(c => c.path.includes(id)).length]]
          : id.startsWith('phone:') ? (() => { const r = model.regs.find(x => x.user === n.user) || {}; return [['Login', r.user], ['App', r.ua], ['From', r.received], ['Transport', r.socket]]; })()
            : [['Role', n.sub]];
  return (
    <div className="pointer-events-auto absolute left-1/2 -translate-x-1/2 bottom-6 w-[min(420px,92vw)] rounded-xl border border-indigo-400/30 bg-[#0b0d14]/85 backdrop-blur-xl p-4 text-[12px] text-zinc-300" data-testid="voice-node-info">
      <div className="flex justify-between items-center mb-2"><b className="tracking-[.15em] text-indigo-300 flex items-center gap-2"><Activity className="w-4 h-4" />{n.label || n.user}</b><button type="button" onClick={onClose} className="text-zinc-500 hover:text-white transition-colors" data-testid="voice-node-close">close</button></div>
      {rows.map(([k, v]) => <div key={k} className="flex justify-between gap-4 py-0.5"><span className="text-zinc-500">{k}</span><span className="font-mono truncate">{v ?? '—'}</span></div>)}
    </div>
  );
}
