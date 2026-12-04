import React, { useState } from 'react';
import { toast } from 'sonner';
import { Smartphone, Download, QrCode } from 'lucide-react';
import { api, apiUrl, useApi } from '../api';
import { PageHeader, Spinner, ErrorNote } from '../ui';
import { WalletPay } from '../WalletPay';
import { useShell } from '../Shell';
import { Flag } from '../Pickers';

const CC = { esim_uk: 'GB', esim_nl: 'NL' };

function Order({ o }) {
  const [open, setOpen] = useState(true);
  const src = apiUrl(`/intl-esim/${o.id}/qr`);
  return (
    <div className="civr-card p-5 space-y-3" data-testid={`intl-esim-order-${o.id}`}>
      <div className="flex flex-wrap items-center gap-3">
        <Flag code={CC[o.key]} className="text-xl" /><span className="font-semibold">{o.name}</span>
        <span className="font-mono text-xs text-[var(--c-muted)]" data-no-translate>{`#${o.id}`}</span>
        <span className={`text-sm ml-auto ${o.status === 'delivered' ? 'text-[#34d399]' : 'text-[#fbbf24]'}`} data-testid={`intl-esim-status-${o.id}`}>{o.status === 'delivered' ? 'Ready to install' : 'Setting up · your QR code arrives here within 10 minutes'}</span>
      </div>
      {o.phoneNumber && <p className="text-sm" data-testid={`intl-esim-number-${o.id}`}>Your number: <span className="font-mono text-base font-semibold" data-no-translate>{o.phoneNumber}</span></p>}
      {o.note && <p className="text-sm whitespace-pre-line" data-testid={`intl-esim-note-${o.id}`}>{o.note}</p>}
      {o.hasQr && <>
        <button type="button" onClick={() => setOpen(!open)} className="civr-btn civr-btn-ghost civr-btn-sm" data-testid={`intl-esim-qr-toggle-${o.id}`}><QrCode className="w-4 h-4" />{open ? 'Hide install QR' : 'Show install QR'}</button>
        {open && <div className="flex flex-col sm:flex-row gap-4 items-start" data-testid={`intl-esim-qr-${o.id}`}>
          <div className="bg-white p-3 rounded-xl"><img src={src} alt={`${o.name} install QR code`} className="w-[200px] h-auto" /></div>
          <div className="space-y-3"><p className="text-sm text-[var(--c-muted)]">On your phone open Settings → Mobile data (or Cellular) → Add eSIM → Use QR code, and scan this. Keep it private: the code installs your line.</p>
            <a href={src} download={`cloudivr-${o.key}-${o.id}.jpg`} className="civr-btn civr-btn-ghost civr-btn-sm" data-testid={`intl-esim-qr-download-${o.id}`}><Download className="w-4 h-4" />Download QR code</a></div>
        </div>}
      </>}
    </div>
  );
}

function Buy({ products, price, onDone }) {
  const [key, setKey] = useState(products[0]?.key);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const { refreshSummary } = useShell();
  const p = products.find(x => x.key === key);
  const go = async () => { setBusy(true); setErr(null); try { await api('/intl-esim', { method: 'POST', body: { key } }); toast.success(`Paid $${price}. Your ${p.name} QR code arrives within 10 minutes.`); refreshSummary(); onDone(); } catch (e) { setErr(e); } finally { setBusy(false); } };
  return (
    <div className="civr-card p-6 space-y-5" data-testid="intl-esim-buy">
      <div role="radiogroup" aria-label="Country" className="grid sm:grid-cols-2 gap-3">
        {products.map(x => (
          <button key={x.key} type="button" role="radio" aria-checked={key === x.key} onClick={() => setKey(x.key)} className={`civr-card p-5 text-left flex items-center gap-4 min-h-[44px] transition-[box-shadow,border-color] ${key === x.key ? '!border-[var(--c-accent)] ring-2 ring-[var(--c-accent)]' : ''}`} data-testid={`intl-esim-pick-${x.key}`}>
            <Flag code={CC[x.key]} className="text-3xl" />
            <span className="flex-1"><span className="block font-semibold">{x.name}</span><span className="block text-sm text-[var(--c-muted)] mt-1">{`A ${x.country} mobile number`}</span></span>
            <span className="font-display text-2xl font-bold">{`$${price}`}</span>
          </button>
        ))}
      </div>
      <ul className="text-sm text-[var(--c-muted)] space-y-1 list-disc pl-5" data-testid="intl-esim-features">
        <li>Unlimited calls, texts and data</li>
        <li>Install by scanning a QR code (iPhone and Android with eSIM)</li>
        <li>One-time payment, no renewals</li>
      </ul>
      <WalletPay price={price} onWallet={go} busy={busy} disabled={!p} crypto={false} label={`Pay $${price} from wallet`} testid="intl-esim-pay" walletTestid="intl-esim-pay-button" />
      <ErrorNote error={err} testid="intl-esim-error" />
    </div>
  );
}

export default function IntlEsim() {
  const { data, error, reload } = useApi('/intl-esim');
  const preparing = !!data?.items?.some(x => x.status !== 'delivered');
  React.useEffect(() => { if (!preparing) return undefined; const t = setInterval(reload, 15000); return () => clearInterval(t); }, [preparing, reload]);
  if (error) return <ErrorNote error={error} onRetry={reload} />;
  if (!data) return <Spinner />;
  return (
    <div className="space-y-8" data-testid="intl-esim-page">
      <PageHeader label="Phone numbers · eSIM" title="UK & Netherlands eSIM" sub="A UK or Dutch mobile number on your own phone, with unlimited calls, texts and data." testid="intl-esim-header" />
      {data.items.length > 0 && <div className="space-y-4">{data.items.map(o => <Order key={o.id} o={o} />)}</div>}
      <Buy products={data.products} price={data.price} onDone={reload} />
      <p className="text-xs text-[var(--c-muted)] flex items-center gap-2"><Smartphone className="w-4 h-4" />Need a USA number instead? See USA eSIM.</p>
    </div>
  );
}
