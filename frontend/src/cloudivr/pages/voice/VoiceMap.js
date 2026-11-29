import React, { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../api';
import { Spinner } from '../../ui';
import AdminLogin from '../admin/AdminLogin';
import { buildModel } from './model';
import { Health, Trunks, Phones, Calls, EventLog, NodeInfo } from './Hud';

const Scene = lazy(() => import('./Scene'));

function useVoiceFeed(on) {
  const [snap, setSnap] = useState(null);
  const [events, setEvents] = useState([]);
  const [err, setErr] = useState(null);
  const after = useRef(0);
  useEffect(() => {
    if (!on) return undefined;
    let stop = false, t;
    const tick = async () => {
      try {
        const d = await api(`/admin/voice-map?after=${after.current}`);
        if (d.events?.length) { after.current = d.events[d.events.length - 1].id; setEvents(e => [...e, ...d.events].slice(-200)); }
        if (d.ok) { setSnap(d); setErr(null); } else { setErr(d.error || 'unavailable'); if (d.stale) setSnap(d.stale); }
      } catch (e) { setErr(e.message); }
      if (!stop) t = setTimeout(tick, document.hidden ? 8000 : 2000);
    };
    tick();
    return () => { stop = true; clearTimeout(t); };
  }, [on]);
  return { snap, events, err };
}

// cloudivr.net/voice — live 3D map of the SIP server (Asterisk + Kamailio), admin only, view only.
export default function VoiceMap() {
  const [me, setMe] = useState(undefined);
  const check = () => api('/admin/me').then(setMe).catch(() => setMe(null));
  useEffect(() => { check(); document.title = 'CloudIVR · Voice map'; }, []);
  const { snap, events, err } = useVoiceFeed(!!me);
  const model = useMemo(() => buildModel(snap), [snap]);
  const [picked, setPicked] = useState(null);
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);

  if (me === undefined) return <div className="civr min-h-screen flex items-center justify-center"><Spinner /></div>;
  if (!me) return <div className="civr" data-testid="voice-login"><AdminLogin onIn={check} /></div>;
  return (
    <div className="fixed inset-0 z-[80] bg-[#05060a] text-white overflow-hidden" data-testid="voice-map">
      <Suspense fallback={<div className="absolute inset-0 flex items-center justify-center"><Spinner /></div>}>
        {snap ? <Scene nodes={model.nodes} links={model.links} calls={model.calls} onPick={setPicked} picked={picked} /> : null}
      </Suspense>
      <div className="pointer-events-none absolute inset-0 p-4 flex flex-col">
        <header className="flex items-center gap-3">
          <div>
            <h1 className="text-lg font-semibold tracking-[.2em]" data-testid="voice-title">VOICE · LIVE</h1>
            <p className="text-[11px] text-zinc-500">Asterisk + Kamailio on {snap?.system?.host || '…'} · view only · drag to orbit, click a node</p>
          </div>
          <span className={`ml-auto pointer-events-auto text-[11px] px-2.5 py-1 rounded-full border ${err ? 'border-red-400/40 text-red-300' : 'border-emerald-400/30 text-emerald-300'}`} data-testid="voice-status">{err ? `offline: ${err}` : `live · ${model.calls.length} calls · ${model.regs.length} phones`}</span>
        </header>
        {!snap && !err ? <div className="m-auto"><Spinner /></div> : null}
        {snap ? (
          <div className="flex-1 min-h-0 mt-4 grid grid-cols-1 md:grid-cols-[300px_1fr_320px] gap-4">
            <div className="space-y-3 overflow-auto"><Health sys={snap.system} /><Trunks endpoints={model.endpoints} /></div>
            <div />
            <div className="space-y-3 overflow-auto"><Calls calls={model.calls} now={now} /><Phones regs={model.regs} /><EventLog events={events} /></div>
          </div>
        ) : null}
        <NodeInfo id={picked} model={model} snap={snap} onClose={() => setPicked(null)} />
      </div>
    </div>
  );
}
