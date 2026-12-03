import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import { ArrowUpRight, Clock, CheckCircle2, XCircle } from 'lucide-react';
import { api, useApi, money } from '../../api';
import { CoinSelect } from '../../Pickers';
import { cp } from '../../paths';

const when = (d) => d ? new Date(d).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';
const ST = { pending: ['Waiting for review', Clock, 'text-amber-600'], paid: ['Sent', CheckCircle2, 'text-emerald-600'], rejected: ['Not approved', XCircle, 'text-red-600'], cancelled: ['Cancelled', XCircle, 'text-[var(--c-muted)]'] };

// Wallet page: set-aside amount + link to cash out.
export function CashoutNote({ hold }) {
  return (
    <div className="mt-2 text-[13px]" data-testid="wallet-cashout-note">
      {hold > 0 && <div className="text-amber-600" data-testid="wallet-cashout-hold">{money(hold)} set aside for a cash-out</div>}
      <div className="flex flex-wrap gap-x-4 gap-y-1">
        <Link to={cp('/app/keypad-payments#cashout')} className="inline-flex items-center gap-1 underline text-[var(--c-accent)]" data-testid="wallet-cashout-link">Cash out earnings<ArrowUpRight className="w-3.5 h-3.5" /></Link>
        <Link to={cp('/app/gift-card')} className="inline-flex items-center gap-1 underline text-[var(--c-accent)]" data-testid="wallet-giftcard-link">Gift card to wallet<ArrowUpRight className="w-3.5 h-3.5" /></Link>
      </div>
    </div>
  );
}

function Item({ c }) {
  const [label, Icon, tone] = ST[c.status] || ST.pending;
  return (
    <li className="flex flex-wrap items-start justify-between gap-2 py-2.5 border-t border-[var(--c-line,#e4e4e7)] text-sm" data-testid={`cashout-item-${c.id}`}>
      <div className="min-w-0">
        <div className="font-mono">{money(c.amountUsd)} <span className="text-xs text-[var(--c-muted)]">→ {money(c.netUsd)} in {c.coin}</span></div>
        <div className="text-xs text-[var(--c-muted)] break-all">{c.address}</div>
        {c.reference && <div className="text-xs break-all">Reference: <span className="font-mono">{c.reference}</span></div>}
        {c.note && <div className="text-xs text-red-600">{c.note}</div>}
      </div>
      <div className="text-right shrink-0"><span className={`inline-flex items-center gap-1 ${tone}`} data-testid={`cashout-status-${c.id}`}><Icon className="w-4 h-4" />{label}</span><div className="text-xs text-[var(--c-muted)]">{when(c.decidedAt || c.createdAt)}</div></div>
    </li>
  );
}

// Keypad payments page: cash out earnings (minimum, fee, set aside until the admin pays it).
export function Cashout() {
  const { data, reload } = useApi('/cashouts');
  const [amount, setAmount] = useState('');
  const [coin, setCoin] = useState('');
  const [address, setAddress] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!data) return null;
  const amt = Number(amount) || 0, fee = Math.round(amt * data.feePct) / 100, open = data.items.find(i => i.status === 'pending');
  const pickedCoin = coin || data.coins[0] || '';
  const err = amt && amt < data.minUsd ? `Minimum is ${money(data.minUsd)}.` : amt > data.available ? `You can cash out up to ${money(data.available)}.` : '';
  const ready = amt >= data.minUsd && amt <= data.available && address.trim().length >= 20 && pickedCoin;
  const send = async () => {
    setBusy(true);
    try { await api('/cashouts', { method: 'POST', body: { amountUsd: amt, coin: pickedCoin, address: address.trim() } }); toast.success('Cash-out requested — the amount is set aside until it is sent'); setAmount(''); setAddress(''); setConfirm(false); reload(); window.dispatchEvent(new Event('civr:wallet-changed')); } catch (e) { toast.error(e.message); }
    setBusy(false);
  };
  const cancel = async (id) => {
    try { await api(`/cashouts/${id}/cancel`, { method: 'POST' }); toast.success('Cash-out cancelled — the amount is back in your wallet'); reload(); window.dispatchEvent(new Event('civr:wallet-changed')); } catch (e) { toast.error(e.message); }
  };
  return (
    <section id="cashout" className="civr-card p-4 sm:p-5 mb-5 space-y-3" data-testid="cashout-card">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-semibold">Cash out earnings</h2>
        <span className="text-sm">Available: <b className="font-mono" data-testid="cashout-available">{money(data.available)}</b></span>
      </div>
      <p className="text-xs text-[var(--c-muted)]">Only money paid to you through keypad payment links and gift card credit can be cashed out, in crypto. Minimum {money(data.minUsd)}, {data.feePct}% fee. The amount is set aside right away and taken from your wallet once we send it (usually within 1–2 business days).</p>
      {open ? (
        <div className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm flex flex-wrap items-center justify-between gap-2" data-testid="cashout-open">
          <span>{money(open.amountUsd)} in {open.coin} is waiting for review.</span>
          <button type="button" className="civr-btn civr-btn-ghost civr-btn-sm" onClick={() => cancel(open.id)} data-testid="cashout-cancel">Cancel request</button>
        </div>
      ) : data.available < data.minUsd ? (
        <p className="text-sm" data-testid="cashout-not-enough">You need at least {money(data.minUsd)} of keypad payment or gift card credit to cash out.</p>
      ) : (
        <div className="space-y-2.5">
          <div className="grid sm:grid-cols-2 gap-2.5">
            <div>
              <input type="number" inputMode="decimal" min={data.minUsd} max={data.available} step="0.01" className="civr-input font-mono" value={amount} onChange={e => { setAmount(e.target.value); setConfirm(false); }} placeholder={`Amount in USD (${data.minUsd}–${data.available})`} aria-label="Amount" data-testid="cashout-amount" />
              <button type="button" className="text-xs underline mt-1 text-[var(--c-accent)]" onClick={() => setAmount(String(data.available))} data-testid="cashout-max">Use all {money(data.available)}</button>
            </div>
            <CoinSelect coins={data.coins} value={pickedCoin} onChange={(v) => { setCoin(v); setConfirm(false); }} amountUsd={amt - fee} testid="cashout-coin" />
          </div>
          <input className="civr-input font-mono" value={address} onChange={e => { setAddress(e.target.value); setConfirm(false); }} placeholder={`Your ${pickedCoin} wallet address`} autoCapitalize="off" autoCorrect="off" spellCheck={false} aria-label="Wallet address" data-testid="cashout-address" />
          {err && <p className="text-xs text-red-600" data-testid="cashout-error">{err}</p>}
          {amt > 0 && !err && <p className="text-sm" data-testid="cashout-breakdown">You get <b>{money(amt - fee)}</b> in {pickedCoin} · fee {money(fee)} · {money(amt)} taken from your wallet</p>}
          {!confirm
            ? <button type="button" className="civr-btn civr-btn-primary w-full sm:w-auto" disabled={!ready} onClick={() => setConfirm(true)} data-testid="cashout-continue">Continue</button>
            : <div className="rounded-md border border-[var(--c-line,#e4e4e7)] p-3 space-y-2 text-sm" data-testid="cashout-confirm">
                <p>Send <b>{money(amt - fee)}</b> in <b>{pickedCoin}</b> to <span className="font-mono break-all">{address.trim()}</span>? Check the address — crypto sent to a wrong address can't be recovered.</p>
                <div className="flex flex-col sm:flex-row gap-2">
                  <button type="button" className="civr-btn civr-btn-primary" disabled={busy} onClick={send} data-testid="cashout-submit">{busy ? 'Sending…' : 'Request cash-out'}</button>
                  <button type="button" className="civr-btn civr-btn-ghost" disabled={busy} onClick={() => setConfirm(false)} data-testid="cashout-back">Back</button>
                </div>
              </div>}
        </div>
      )}
      {data.items.length > 0 && <ul data-testid="cashout-history">{data.items.map(c => <Item key={c.id} c={c} />)}</ul>}
    </section>
  );
}
