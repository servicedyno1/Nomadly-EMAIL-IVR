import React, { useState } from 'react';
import { CheckCircle2, Clock, Globe } from 'lucide-react';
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
  if (!(d.domains || []).length) {
    return (
      <div className="text-xs rounded-md border border-amber-300 bg-amber-50 p-2" data-testid={`${prefix}-email-domain-none`}>
        To email people, emails must come from a domain you bought from us. <b data-testid={`${prefix}-email-domain-buy`}>Buy one in our Telegram bot (Domains)</b>, then come back here.
        <span className="block mt-0.5">Until then, only the lead alert to you is sent.</span>
      </div>
    );
  }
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
