import React, { useState } from 'react';
import { toast } from 'sonner';
import { api } from '../../api';
import { Load, fmt, dt } from './common';

const TABS = [['review', 'Not a gift card'], ['credited', 'Credited'], ['refunded', 'Refunded']];

// Card payments on the gift-card page that turned out not to be prepaid: refund by hand, or approve anyway.
function Decide({ g, done }) {
  const [busy, setBusy] = useState('');
  const go = async (act) => {
    if (act === 'approve' && !window.confirm(`Credit ${fmt(g.creditUsd)} to this wallet even though the card is ${g.funding || 'not prepaid'}?`)) return;
    setBusy(act);
    try { await api(`/admin/gift-cards/${g.ref}/${act}`, { method: 'POST', body: { reason: act === 'refund' ? 'not a gift card' : 'approved by admin' } }); toast.success(act === 'refund' ? 'Refunded to the card' : 'Credited to the wallet'); done(); } catch (e) { toast.error(e.message); }
    setBusy('');
  };
  return (
    <div className="flex flex-wrap gap-2">
      <button type="button" className="civr-btn civr-btn-danger civr-btn-sm" disabled={!!busy} onClick={() => go('refund')} data-testid={`admin-gift-refund-${g.ref}`}>{busy === 'refund' ? 'Refunding…' : `Refund ${g.amount} ${g.currency}`}</button>
      <button type="button" className="civr-btn civr-btn-ghost civr-btn-sm" disabled={!!busy} onClick={() => go('approve')} data-testid={`admin-gift-approve-${g.ref}`}>Approve anyway</button>
    </div>
  );
}

export default function GiftCardsAdmin() {
  const [status, setStatus] = useState('review');
  const [tick, setTick] = useState(0);
  return (
    <div className="space-y-4" data-testid="admin-gift-cards">
      <p className="text-sm text-[#a1a1aa]">Gift card top-ups are credited automatically when the card is prepaid. Any other card lands here: refund it to the card (or approve it if you checked it is a gift card).</p>
      <div className="flex flex-wrap gap-1.5">{TABS.map(([v, l]) => <button key={v} type="button" onClick={() => setStatus(v)} className={`civr-pill cursor-pointer !normal-case !tracking-normal ${status === v ? 'civr-pill-on' : ''}`} data-testid={`admin-gift-tab-${v}`}>{l}</button>)}</div>
      <Load key={`${status}-${tick}`} path={`/admin/gift-cards?status=${status}`} testid="admin-gift-list">{(d) => (
        <div className="civr-card divide-y divide-[var(--c-border)]">
          {!d.items.length && <div className="p-4 text-sm" data-testid="admin-gift-empty">Nothing here.</div>}
          {d.items.map(g => (
            <div key={g.ref} className="p-4 space-y-2 text-sm" data-testid={`admin-gift-row-${g.ref}`}>
              <div className="flex flex-wrap justify-between gap-2">
                <div><div className="font-medium">Account <span className="font-mono">#{g.chatId}</span>{g.cardHolder ? ` · ${g.cardHolder}` : ''}</div><div className="text-xs text-[#a1a1aa]">{dt(g.createdAt)} · {g.card || 'Card'} · {g.funding || 'type unknown'} · <span className="font-mono">{g.paymentId}</span></div></div>
                <div className="text-right font-mono">{g.amount} {g.currency}<div className="text-xs text-[#a1a1aa]">credit {fmt(g.creditUsd)}</div></div>
              </div>
              {g.decidedBy && <div className="text-xs text-[#a1a1aa]">{g.decidedBy}{g.note ? ` · ${g.note}` : ''}</div>}
              {status === 'review' && <Decide g={g} done={() => setTick(t => t + 1)} />}
            </div>
          ))}
        </div>
      )}</Load>
    </div>
  );
}
