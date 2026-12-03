import React, { useEffect, useState } from 'react';
import { useSearchParams, Link } from 'react-router-dom';
import { cp } from '../../paths';
import { toast } from 'sonner';
import { Gift, CheckCircle2, XCircle, Clock, ShieldAlert, Wallet, ArrowUpRight, RotateCcw } from 'lucide-react';
import { api, useApi, money } from '../../api';
import { PageHeader, SkeletonRows } from '../../ui';

const when = (d) => d ? new Date(d).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';
const ST = {
  credited: ['Added to wallet', CheckCircle2, 'text-emerald-600'],
  review: ['Not a gift card — will be refunded', ShieldAlert, 'text-red-600'],
  refunded: ['Refunded to the card', RotateCcw, 'text-[var(--c-muted)]'],
  open: ['Waiting for payment', Clock, 'text-amber-600'],
  expired: ['Not paid', XCircle, 'text-[var(--c-muted)]'], canceled: ['Cancelled', XCircle, 'text-[var(--c-muted)]'], failed: ['Card declined', XCircle, 'text-red-600'],
};
const BRANDS = ['Visa', 'Mastercard', 'Amex'];

// Wallet page: a visible way in to the gift card page.
export function GiftCardPromo() {
  return (
    <Link to={cp('/app/gift-card')} className="civr-card p-4 flex items-center gap-3 hover:border-[var(--c-accent)] transition-colors" data-testid="wallet-giftcard-promo">
      <span className="w-10 h-10 rounded-xl bg-[var(--c-accent)]/15 text-[var(--c-accent)] grid place-items-center shrink-0"><Gift className="w-5 h-5" /></span>
      <span className="min-w-0 flex-1"><span className="block font-semibold">Have a Visa, Mastercard or Amex gift card?</span><span className="block text-sm text-[var(--c-muted)]">Turn it into wallet credit you can spend or cash out. Gift cards only.</span></span>
      <ArrowUpRight className="w-5 h-5 text-[var(--c-accent)] shrink-0" />
    </Link>
  );
}

function Rules({ fee }) {
  return (
    <ul className="grid sm:grid-cols-2 gap-2.5 text-sm" data-testid="gift-card-rules">
      <li className="civr-card p-3.5 flex gap-2.5"><CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" /><span><b>Gift cards only.</b> Prepaid Visa, Mastercard or American Express gift cards.</span></li>
      <li className="civr-card p-3.5 flex gap-2.5 !border-red-500/40"><XCircle className="w-5 h-5 text-red-600 shrink-0" /><span><b>Bank debit and credit cards are not approved.</b> Nothing is added to your wallet, and our team refunds the payment to the card (5–10 days).</span></li>
      <li className="civr-card p-3.5 flex gap-2.5"><Wallet className="w-5 h-5 text-[var(--c-accent)] shrink-0" /><span><b>{fee}% fee.</b> The rest is added to your wallet as soon as the card is accepted.</span></li>
      <li className="civr-card p-3.5 flex gap-2.5"><ArrowUpRight className="w-5 h-5 text-[var(--c-accent)] shrink-0" /><span><b>Spend it or cash it out.</b> Use it for calls, numbers and texts, or cash it out in crypto (minimum $50, 20% cash-out fee).</span></li>
    </ul>
  );
}

function History({ items }) {
  if (!items.length) return null;
  return (
    <section className="civr-card p-4 mt-5" data-testid="gift-card-history">
      <h2 className="font-semibold mb-1">Your gift cards</h2>
      <ul>{items.map(g => {
        const [label, Icon, tone] = ST[g.status] || ST.open;
        return (
          <li key={g.ref} className="flex flex-wrap items-start justify-between gap-2 py-2.5 border-t border-[var(--c-border)] text-sm" data-testid={`gift-card-item-${g.ref}`}>
            <div className="min-w-0"><div className="font-mono">{g.amount} {g.currency}</div><div className="text-xs text-[var(--c-muted)]">{g.card ? `${g.card}${g.funding ? ` · ${g.funding}` : ''} · ` : ''}{when(g.createdAt)}</div></div>
            <div className="text-right"><span className={`inline-flex items-center gap-1 ${tone}`} data-testid={`gift-card-status-${g.ref}`}><Icon className="w-4 h-4" />{label}</span>{g.status === 'credited' && <div className="font-mono text-xs text-emerald-600">+{money(g.creditUsd)}</div>}</div>
          </li>
        );
      })}</ul>
    </section>
  );
}

export default function GiftCard() {
  const { data, reload } = useApi('/gift-card');
  const [params] = useSearchParams();
  const [amount, setAmount] = useState('');
  const [currency, setCurrency] = useState('USD');
  const [ok, setOk] = useState(false);
  const [busy, setBusy] = useState(false);
  const back = params.get('ref');
  // Back from the card page: refresh until the payment is settled.
  useEffect(() => {
    if (!back) return undefined;
    let n = 0;
    const t = setInterval(() => { n += 1; reload(); window.dispatchEvent(new Event('civr:wallet-changed')); if (n > 10) clearInterval(t); }, 4000);
    return () => clearInterval(t);
  }, [back, reload]);
  if (!data) return <div><PageHeader title="Gift card to wallet" testid="gift-card-header" /><SkeletonRows /></div>;
  const amt = Number(amount) || 0, get = Math.round(amt * (100 - data.feePct)) / 100;
  const pay = async () => {
    setBusy(true);
    try {
      const r = await api('/gift-card', { method: 'POST', body: { amount: amt, currency, returnUrl: `${window.location.origin}${window.location.pathname}` } });
      window.location.href = r.url;
    } catch (e) { toast.error(e.message); setBusy(false); }
  };
  const recent = back && data.items.find(i => i.ref === back);
  return (
    <div data-testid="gift-card-page">
      <PageHeader title="Gift card to wallet" sub="Turn a Visa, Mastercard or Amex gift card into CloudIVR wallet credit." testid="gift-card-header" />
      {recent && <div className="civr-card p-3.5 mb-4 text-sm" data-testid="gift-card-return">{(() => { const [l, I, t] = ST[recent.status] || ST.open; return <span className={`inline-flex items-center gap-1.5 ${t}`}><I className="w-4 h-4" />{recent.amount} {recent.currency}: {l}</span>; })()}</div>}
      <Rules fee={data.feePct} />
      <section className="civr-card p-4 sm:p-5 mt-5 space-y-3" data-testid="gift-card-form">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5"><Gift className="w-5 h-5 text-[var(--c-accent)]" /><h2 className="font-semibold whitespace-nowrap">Add a gift card</h2><span className="w-full sm:w-auto sm:ml-auto flex gap-1" data-testid="gift-card-brands">{BRANDS.map(b => <span key={b} className="civr-pill !text-[11px]">{b}</span>)}</span></div>
        <div className="grid grid-cols-[1fr_auto] gap-2">
          <input type="number" inputMode="decimal" min="1" max="10000" step="0.01" className="civr-input font-mono" value={amount} onChange={e => setAmount(e.target.value)} placeholder="Amount on the card" aria-label="Amount on the gift card" data-testid="gift-card-amount" />
          <select className="civr-input !w-24" value={currency} onChange={e => setCurrency(e.target.value)} aria-label="Currency" data-testid="gift-card-currency">{data.currencies.map(c => <option key={c}>{c}</option>)}</select>
        </div>
        <p className="text-xs text-[var(--c-muted)]" data-testid="gift-card-limits">Enter the full balance on the card, from 1 to 10,000 per card. If the card has less, the payment is declined and nothing is charged.</p>
        {amt > 10000 && <p className="text-xs text-red-600" data-testid="gift-card-max-error">The most per card is 10,000 {currency}. Use one payment per card.</p>}
        {amt > 0 && amt <= 10000 && <p className="text-sm" data-testid="gift-card-breakdown">You get about <b>{get.toFixed(2)} {currency}</b> in wallet credit ({data.feePct}% fee {(amt - get).toFixed(2)} {currency}){currency !== 'USD' ? ', converted to USD' : ''}.</p>}
        <label className="flex items-start gap-2.5 text-sm cursor-pointer rounded-md border border-[#fbbf24]/40 bg-[#fbbf24]/5 p-3" data-testid="gift-card-confirm-label">
          <input type="checkbox" className="mt-0.5 w-5 h-5 shrink-0 accent-[var(--c-accent)]" checked={ok} onChange={e => setOk(e.target.checked)} data-testid="gift-card-confirm" />
          <span>I confirm this is a <b>Visa, Mastercard or Amex gift card</b>. I understand that a bank debit or credit card will not be approved and will be refunded.</span>
        </label>
        <button type="button" className="civr-btn civr-btn-primary w-full sm:w-auto" disabled={!ok || !(amt >= 1) || amt > 10000 || busy} onClick={pay} data-testid="gift-card-pay">{busy ? 'Opening the card page…' : 'Continue to card payment'}</button>
      </section>
      <History items={data.items} />
    </div>
  );
}
