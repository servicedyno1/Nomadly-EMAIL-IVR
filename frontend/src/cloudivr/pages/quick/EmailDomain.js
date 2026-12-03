import React, { useEffect, useState } from 'react';
import { CheckCircle2, Clock, Globe, Search } from 'lucide-react';
import { api, useApi, money } from '../../api';

const CHANGED = 'civr:email-domain-changed';
let lastNote = '';

// Recipient emails go from a domain the account bought from us; this connects it (sets up the email records).
export function EmailDomain({ prefix }) {
  const s = useApi('/email-domain');
  const [domain, setDomain] = useState('');
  const [local, setLocal] = useState('hello');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [note, setNote] = useState(lastNote);
  const { reload } = s;
  // Every Email key on the page follows a buy / connect made in any one of them.
  useEffect(() => {
    const on = () => { setNote(lastNote); reload && reload(); };
    window.addEventListener(CHANGED, on);
    return () => window.removeEventListener(CHANGED, on);
  }, [reload]);
  // The note shows on every Email key for a minute after the buy, then goes away.
  const changed = (msg) => { lastNote = msg || ''; window.dispatchEvent(new Event(CHANGED)); if (msg) setTimeout(() => { if (lastNote === msg) { lastNote = ''; window.dispatchEvent(new Event(CHANGED)); } }, 60000); };
  const d = s.data || {};
  if (s.loading && !s.data) return null;
  if (d.sending) {
    const ok = d.sending.status === 'verified';
    return (
      <div className="text-xs space-y-0.5">
        {note && <p className="font-medium text-emerald-500" data-testid={`${prefix}-domain-msg`}>{note}</p>}
        <p className="flex items-center gap-1.5" data-testid={`${prefix}-email-domain-status`}>
          {ok ? <CheckCircle2 size={13} className="text-emerald-600" /> : <Clock size={13} className="text-amber-600" />}
          Emails go from <b>{d.sending.from}</b>{ok ? '' : ' — checking the domain, this can take up to an hour.'}
        </p>
      </div>
    );
  }
  if (!(d.domains || []).length) return <DomainShop prefix={prefix} onDone={changed} />;
  const connect = async () => {
    setBusy(true); setErr('');
    try { await api('/email-domain', { method: 'POST', body: { domain: domain || d.domains[0], local } }); changed(''); } catch (e) { setErr(e.message || 'Could not connect the domain'); }
    setBusy(false);
  };
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-xs" data-testid={`${prefix}-email-domain-connect`}>
      <Globe size={13} /> Send from
      <input className="civr-input !w-24 !py-1" value={local} onChange={e => setLocal(e.target.value)} aria-label="Email name" data-testid={`${prefix}-email-domain-local`} />@
      <select className="civr-input !w-auto !py-1" value={domain || d.domains[0]} onChange={e => setDomain(e.target.value)} aria-label="Domain" data-testid={`${prefix}-email-domain-select`}>
        {d.domains.map(x => <option key={x} value={x}>{x}</option>)}
      </select>
      <button type="button" className="civr-btn civr-btn-primary civr-btn-sm" onClick={connect} disabled={busy} data-testid={`${prefix}-email-domain-save`}>{busy ? 'Connecting…' : 'Use this domain'}</button>
      {err && <span className="text-red-600 w-full" data-testid={`${prefix}-email-domain-error`}>{err}</span>}
    </div>
  );
}

// Price and wallet balance, then an explicit confirm before any money moves.
function ConfirmBuy({ r, prefix, busy, onConfirm, onCancel }) {
  const w = useApi('/wallet');
  const bal = w.data?.balance;
  const short = typeof bal === 'number' && bal < r.price;
  return (
    <div className="rounded-md border border-[var(--c-border)] bg-[var(--c-card)] p-2 space-y-1.5" data-testid={`${prefix}-domain-confirm`}>
      <p>Buy <b>{r.domain}</b> for 1 year?</p>
      <div className="flex flex-wrap gap-x-4 gap-y-0.5">
        <span>Price: <b data-testid={`${prefix}-domain-confirm-price`}>{money(r.price)}</b></span>
        <span>Your wallet: <b data-testid={`${prefix}-domain-confirm-balance`}>{typeof bal === 'number' ? money(bal) : '…'}</b></span>
        {typeof bal === 'number' && !short && <span className="text-[var(--c-muted,#71717a)]">After: {money(bal - r.price)}</span>}
      </div>
      {short && <p className="text-red-600" data-testid={`${prefix}-domain-confirm-short`}>Not enough in your wallet. Add {money(r.price - bal)} or more, then come back.</p>}
      <div className="flex flex-col sm:flex-row gap-1.5">
        <button type="button" className="civr-btn civr-btn-primary civr-btn-sm" onClick={onConfirm} disabled={busy || short || typeof bal !== 'number'} data-testid={`${prefix}-domain-confirm-btn`}>{busy ? 'Buying…' : `Confirm & pay ${money(r.price)}`}</button>
        <button type="button" className="civr-btn civr-btn-ghost civr-btn-sm" onClick={onCancel} disabled={busy} data-testid={`${prefix}-domain-confirm-cancel`}>Cancel</button>
      </div>
    </div>
  );
}

// Search a name, see prices, pick one, confirm: paid from the wallet and set up for email right away.
function DomainShop({ prefix, onDone }) {
  const [q, setQ] = useState('');
  const [res, setRes] = useState(null);
  const [pick, setPick] = useState(null);
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState('');
  const find = async () => {
    if (!q.trim()) return;
    setBusy('search'); setMsg(''); setRes(null); setPick(null);
    try { setRes((await api(`/email-domain/search?q=${encodeURIComponent(q.trim())}`)).results); } catch (e) { setMsg(e.message); }
    setBusy('');
  };
  const buy = async () => {
    setBusy(pick.domain); setMsg('');
    try {
      const out = await api('/email-domain/buy', { method: 'POST', body: { domain: pick.domain } });
      window.dispatchEvent(new Event('civr:wallet-changed'));
      onDone(out.warning || `${pick.domain} is yours — ${money(out.price)} was paid from your wallet.`);
    } catch (e) { setMsg(e.message); window.dispatchEvent(new Event('civr:wallet-changed')); }
    setBusy('');
  };
  return (
    <div className="text-xs rounded-md border border-[#fbbf24]/40 bg-[#fbbf24]/5 p-2 space-y-2" data-testid={`${prefix}-email-domain-none`}>
      <p>To email people, emails must come from your own domain. Get one here, paid from your wallet, and we set it up for email for you.</p>
      <div className="flex gap-1.5">
        <input className="civr-input !py-1" value={q} onChange={e => setQ(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); find(); } }} placeholder="mybusiness" aria-label="Domain name" data-testid={`${prefix}-domain-search-input`} />
        <button type="button" className="civr-btn civr-btn-primary civr-btn-sm inline-flex items-center gap-1 shrink-0" onClick={find} disabled={!!busy} data-testid={`${prefix}-domain-search-btn`}><Search size={13} />{busy === 'search' ? 'Checking…' : 'Find'}</button>
      </div>
      {res && (
        <ul className="space-y-1" data-testid={`${prefix}-domain-results`}>
          {res.map(r => (
            <li key={r.domain} className="flex items-center justify-between gap-2 min-h-[44px]" data-testid={`${prefix}-domain-${r.domain}`}>
              <span className={`min-w-0 break-words ${r.available ? 'font-medium' : 'line-through text-[#71717a]'}`}>{r.domain}</span>
              {r.available
                ? <button type="button" className={`civr-btn civr-btn-sm whitespace-nowrap shrink-0 ${pick?.domain === r.domain ? 'civr-btn-primary' : 'civr-btn-ghost'}`} onClick={() => setPick(r)} disabled={!!busy} data-testid={`${prefix}-domain-buy-${r.domain}`}>{money(r.price)}/yr<span className="hidden sm:inline"> · Choose</span></button>
                : <span className="text-[#71717a]">Taken</span>}
            </li>
          ))}
        </ul>
      )}
      {pick && <ConfirmBuy r={pick} prefix={prefix} busy={!!busy} onConfirm={buy} onCancel={() => setPick(null)} />}
      {msg && <p className="font-medium text-red-600" data-testid={`${prefix}-domain-msg`}>{msg}</p>}
    </div>
  );
}
