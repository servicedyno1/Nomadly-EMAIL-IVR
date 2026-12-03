import React, { useState } from 'react';
import { toast } from 'sonner';
import { Copy } from 'lucide-react';
import { api } from '../../api';
import { Load, fmt, dt, Pill } from './common';

const TABS = [['pending', 'Waiting'], ['paid', 'Sent'], ['rejected', 'Rejected'], ['cancelled', 'Cancelled']];

// Pending request: admin sends the crypto by hand, pastes the tx hash, presses Accept (wallet debited then) — or rejects.
function Decide({ c, done }) {
  const [mode, setMode] = useState('');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    try {
      await api(`/admin/cashouts/${c.id}/${mode}`, { method: 'POST', body: mode === 'accept' ? { reference: text.trim() } : { reason: text.trim() } });
      toast.success(mode === 'accept' ? 'Marked as sent — wallet debited' : 'Rejected — amount returned to the wallet'); done();
    } catch (e) { toast.error(e.message); }
    setBusy(false);
  };
  if (!mode) return (
    <div className="flex gap-2">
      <button type="button" className="civr-btn civr-btn-primary civr-btn-sm" onClick={() => setMode('accept')} data-testid={`admin-cashout-accept-${c.id}`}>Accept (I sent it)</button>
      <button type="button" className="civr-btn civr-btn-danger civr-btn-sm" onClick={() => setMode('reject')} data-testid={`admin-cashout-reject-${c.id}`}>Reject</button>
    </div>
  );
  return (
    <div className="flex flex-wrap items-center gap-2 w-full" data-testid={`admin-cashout-${mode}-box-${c.id}`}>
      <input className="civr-input !py-1.5 text-sm flex-1 min-w-[14rem]" autoFocus value={text} onChange={e => setText(e.target.value)} placeholder={mode === 'accept' ? 'Transaction hash / reference of the payment you sent' : 'Why (the user sees this)'} data-testid={`admin-cashout-${mode}-input-${c.id}`} />
      <button type="button" className={`civr-btn civr-btn-sm ${mode === 'accept' ? 'civr-btn-primary' : 'civr-btn-danger'}`} disabled={busy || text.trim().length < (mode === 'accept' ? 6 : 3)} onClick={go} data-testid={`admin-cashout-${mode}-confirm-${c.id}`}>{mode === 'accept' ? `Confirm — debit ${fmt(c.amountUsd)}` : 'Confirm reject'}</button>
      <button type="button" className="text-xs text-[#a1a1aa] hover:underline" onClick={() => { setMode(''); setText(''); }} data-testid={`admin-cashout-${mode}-cancel-${c.id}`}>Cancel</button>
    </div>
  );
}

export default function CashoutsAdmin() {
  const [status, setStatus] = useState('pending');
  const [tick, setTick] = useState(0);
  const copy = async (t) => { try { await navigator.clipboard.writeText(t); toast.success('Copied'); } catch (_) { toast.error('Could not copy — select the address and copy it by hand'); } };
  return (
    <div className="space-y-4" data-testid="admin-cashouts">
      <p className="text-sm text-[#a1a1aa]">Users cash out keypad-payment earnings and accepted gift card credit in crypto. Send the net amount from the company wallet, then press Accept with the transaction hash: only then is their wallet debited. Reject returns the set-aside amount to their balance.</p>
      <div className="flex flex-wrap gap-1.5">
        {TABS.map(([v, l]) => <button key={v} type="button" onClick={() => setStatus(v)} className={`civr-pill cursor-pointer !normal-case !tracking-normal ${status === v ? 'civr-pill-on' : ''}`} data-testid={`admin-cashouts-tab-${v}`}>{l}</button>)}
      </div>
      <Load key={`${status}-${tick}`} path={`/admin/cashouts?status=${status}`} testid="admin-cashouts-list">{(d) => (
        <div className="civr-card divide-y divide-[var(--c-border)]">
          <div className="p-4 text-sm text-[#a1a1aa]" data-testid="admin-cashouts-count">{d.items.length} {TABS.find(t => t[0] === status)[1].toLowerCase()}{d.counts?.pending ? ` · ${d.counts.pending} waiting in total` : ''}</div>
          {!d.items.length && <div className="p-4 text-sm" data-testid="admin-cashouts-empty">Nothing here.</div>}
          {d.items.map(c => (
            <div key={c.id} className="p-4 space-y-2 text-sm" data-testid={`admin-cashout-row-${c.id}`}>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="font-medium">{c.email || c.name || `Account ${c.chatId}`} <span className="text-xs text-[#a1a1aa] font-mono">#{c.chatId}</span></div>
                  <div className="text-xs text-[#a1a1aa]">{dt(c.createdAt)}{c.decidedBy ? ` · ${c.decidedBy} ${dt(c.decidedAt)}` : ''}</div>
                </div>
                <div className="text-right">
                  <div className="font-mono">Send <b>{fmt(c.netUsd)}</b> in {c.coin}</div>
                  <div className="text-xs text-[#a1a1aa]">Wallet {fmt(c.amountUsd)} · fee {fmt(c.feeUsd)}</div>
                </div>
              </div>
              <button type="button" onClick={() => copy(c.address)} className="w-full text-left font-mono text-xs break-all rounded-md border border-[var(--c-border)] px-2 py-1.5 inline-flex items-center gap-2 hover:border-[#71717a]" data-testid={`admin-cashout-address-${c.id}`}><Copy className="w-3.5 h-3.5 shrink-0" />{c.address}</button>
              {c.reference && <div className="text-xs break-all">Ref: <span className="font-mono">{c.reference}</span></div>}
              {c.adminReason && status === 'rejected' && <div className="text-xs"><Pill tone="bad">Rejected</Pill> {c.adminReason}</div>}
              {status === 'pending' && <Decide c={c} done={() => setTick(t => t + 1)} />}
            </div>
          ))}
        </div>
      )}</Load>
    </div>
  );
}
