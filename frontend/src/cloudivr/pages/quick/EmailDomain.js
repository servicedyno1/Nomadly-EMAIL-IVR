import React, { useState } from 'react';
import { CheckCircle2, Clock, Globe, Search } from 'lucide-react';
import { api, useApi } from '../../api';

// Recipient emails go from a domain the account bought from us; this connects it (sets up the email records).
export function EmailDomain({ prefix }) {
  const s = useApi('/email-domain');
  const [domain, setDomain] = useState('');
  const [local, setLocal] = useState('hello');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const d = s.data || {};
  if (s.loading && !s.data) return null;
  if (d.sending) {
    const ok = d.sending.status === 'verified';
    return (
      <p className="text-xs flex items-center gap-1.5" data-testid={`${prefix}-email-domain-status`}>
        {ok ? <CheckCircle2 size={13} className="text-emerald-600" /> : <Clock size={13} className="text-amber-600" />}
        Emails go from <b>{d.sending.from}</b>{ok ? '' : ' — checking the domain, this can take up to an hour.'}
      </p>
    );
  }
  if (!(d.domains || []).length) return <DomainShop prefix={prefix} onDone={() => s.reload && s.reload()} />;
  const connect = async () => {
    setBusy(true); setErr('');
    try { await api('/email-domain', { method: 'POST', body: { domain: domain || d.domains[0], local } }); s.reload && s.reload(); } catch (e) { setErr(e.message || 'Could not connect the domain'); }
    setBusy(false);
  };
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-xs" data-testid={`${prefix}-email-domain-connect`}>
      <Globe size={13} /> Send from
      <input className="civr-input !w-24 !py-1" value={local} onChange={e => setLocal(e.target.value)} aria-label="Email name" data-testid={`${prefix}-email-domain-local`} />@
      <select className="civr-input !w-auto !py-1" value={domain || d.domains[0]} onChange={e => setDomain(e.target.value)} aria-label="Domain" data-testid={`${prefix}-email-domain-select`}>
        {d.domains.map(x => <option key={x} value={x}>{x}</option>)}
      </select>
      <button type="button" className="civr-btn civr-btn-sm" onClick={connect} disabled={busy} data-testid={`${prefix}-email-domain-save`}>{busy ? 'Connecting…' : 'Use this domain'}</button>
      {err && <span className="text-red-600 w-full" data-testid={`${prefix}-email-domain-error`}>{err}</span>}
    </div>
  );
}

// Search a name, see prices, buy one in a tap: it is paid from the wallet and set up for email right away.
function DomainShop({ prefix, onDone }) {
  const [q, setQ] = useState('');
  const [res, setRes] = useState(null);
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState('');
  const find = async () => {
    if (!q.trim()) return;
    setBusy('search'); setMsg(''); setRes(null);
    try { setRes((await api(`/email-domain/search?q=${encodeURIComponent(q.trim())}`)).results); } catch (e) { setMsg(e.message); }
    setBusy('');
  };
  const buy = async (r) => {
    setBusy(r.domain); setMsg('');
    try { const out = await api('/email-domain/buy', { method: 'POST', body: { domain: r.domain } }); setMsg(out.warning || `${r.domain} is yours. Emails will go from hello@${r.domain}.`); onDone(); } catch (e) { setMsg(e.message); }
    setBusy('');
  };
  return (
    <div className="text-xs rounded-md border border-amber-300 bg-amber-50 p-2 space-y-2" data-testid={`${prefix}-email-domain-none`}>
      <p>To email people, emails must come from your own domain. Get one here, paid from your wallet, and we set it up for email for you.</p>
      <div className="flex gap-1.5">
        <input className="civr-input !py-1" value={q} onChange={e => setQ(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); find(); } }} placeholder="mybusiness" aria-label="Domain name" data-testid={`${prefix}-domain-search-input`} />
        <button type="button" className="civr-btn civr-btn-sm inline-flex items-center gap-1" onClick={find} disabled={!!busy} data-testid={`${prefix}-domain-search-btn`}><Search size={13} />{busy === 'search' ? 'Checking…' : 'Find'}</button>
      </div>
      {res && (
        <ul className="space-y-1" data-testid={`${prefix}-domain-results`}>
          {res.map(r => (
            <li key={r.domain} className="flex items-center justify-between gap-2" data-testid={`${prefix}-domain-${r.domain}`}>
              <span className={r.available ? 'font-medium' : 'line-through text-[#71717a]'}>{r.domain}</span>
              {r.available
                ? <button type="button" className="civr-btn civr-btn-sm" onClick={() => buy(r)} disabled={!!busy} data-testid={`${prefix}-domain-buy-${r.domain}`}>{busy === r.domain ? 'Buying…' : `Buy $${r.price.toFixed(2)}/yr`}</button>
                : <span className="text-[#71717a]">Taken</span>}
            </li>
          ))}
        </ul>
      )}
      {msg && <p className="font-medium" data-testid={`${prefix}-domain-msg`}>{msg}</p>}
    </div>
  );
}
