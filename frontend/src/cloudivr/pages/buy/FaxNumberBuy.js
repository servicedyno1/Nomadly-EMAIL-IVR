import React, { useEffect, useState } from 'react';
import { FlagSelect } from '../../Pickers';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { Printer, Search, Loader2, Check } from 'lucide-react';
import { api, money, useApi } from '../../api';
import { cp } from '../../paths';
import { track } from '../../track';
import { Field, ErrorNote } from '../../ui';
import { WalletPay } from '../../WalletPay';
import { FaxSuggest } from './FaxSuggest';

function FaxResults({ numbers, pick, setPick }) {
  if (!numbers.length) return <div className="text-sm text-[#a1a1aa] mt-4" data-testid="fax-buy-no-results">No fax numbers for that search. Try another area code.</div>;
  return (
    <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3 mt-4" data-testid="fax-buy-results">
      {numbers.map((n, i) => (
        <button key={n.phoneNumber} type="button" onClick={() => setPick(n)} data-testid={`fax-buy-result-${i}`} className={`civr-card text-left p-4 ${pick?.phoneNumber === n.phoneNumber ? 'civr-trace' : ''}`}>
          <div className="flex items-center justify-between"><span className="font-mono text-lg">{n.assigned ? `${n.phoneNumber} …` : n.phoneNumber}</span>{pick?.phoneNumber === n.phoneNumber && <Check className="w-4 h-4 text-[#818cf8]" />}</div>
          <div className="text-xs text-[#a1a1aa] mt-1 break-words">{n.region && n.region.length > 2 ? n.region : 'Any area'}</div>
          <div className="flex gap-2 mt-3"><span className="civr-pill whitespace-nowrap shrink-0">Fax only</span>{n.assigned && <span className="civr-pill" data-testid={`fax-buy-assigned-${i}`}>Exact number assigned when you buy</span>}</div>
        </button>
      ))}
    </div>
  );
}

// Fax purpose: search fax-only numbers (15 countries) and pay monthly from the wallet.
export function FaxNumberBuy({ balance, onBought, onStage }) {
  const { data: offer } = useApi('/fax-numbers');
  const nav = useNavigate();
  const [pick, setPick] = useState(() => {
    try { const p = JSON.parse(sessionStorage.getItem('civr.faxPick') || 'null'); return p && Date.now() - p.at < 2 * 3600000 ? p : null; } catch (_) { return null; }
  });
  const [q, setQ] = useState({ country: pick?.country || 'US', type: pick?.type || 'local', areaCode: '' });
  const [res, setRes] = useState(null);
  const [autoRenew, setAutoRenew] = useState(true);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState(null);
  useEffect(() => { onStage?.(pick ? 3 : 2); }, [pick, onStage]);
  const price = offer?.price || 0;
  const country = offer?.countries?.find(c => c.code === q.country);
  const types = country?.types || [];
  const t = types.find(x => x.type === q.type) || types[0];
  if (offer && !offer.available) return <div className="civr-card p-5 mb-6 text-sm text-[#a1a1aa]" data-testid="fax-buy-unavailable">Fax numbers are not available right now. Please check back soon.</div>;
  const run = async (cc, type, areaCode) => {
    setBusy('search'); setError(null); setPick(null);
    try { setRes(await api(`/fax-numbers/search?country=${cc}&type=${type}${areaCode ? `&areaCode=${areaCode}` : ''}`)); } catch (err) { setError(err); setRes(null); } finally { setBusy(''); }
  };
  const search = (e) => { e.preventDefault(); run(q.country, t?.type || 'local', country?.areaCodes && q.areaCode ? q.areaCode : ''); };
  // Emily's pick: switch the country and search it straight away.
  const fromEmily = (cc) => {
    const type = offer?.countries?.find(c => c.code === cc)?.types?.[0]?.type || 'local';
    setQ({ country: cc, type, areaCode: '' }); run(cc, type, '');
    setTimeout(() => document.querySelector('[data-testid="fax-buy-search-form"]')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 80);
  };
  const buy = async () => {
    setBusy('buy'); setError(null); track('checkout_started', { kind: 'fax', method: 'wallet' });
    try {
      const d = await api('/fax-numbers', { method: 'POST', body: { phoneNumber: pick.phoneNumber, autoRenew } });
      track('paid', { kind: 'fax', method: 'wallet' });
      sessionStorage.removeItem('civr.faxPick');
      toast.success(d.pending ? `Payment received — we're setting up ${d.number.phoneNumber} and will message you when it's ready` : d.number.registration?.needsDetails ? `${d.number.phoneNumber} is paid and reserved — one quick step left to switch it on` : d.number.status === 'pending_registration' ? `${d.number.phoneNumber} is waiting for the carrier’s approval` : `${d.number.phoneNumber} is your fax number`);
      onBought?.(); nav(cp('/app/fax'));
    } catch (err) { setError(err); toast.error(err.message); track('checkout_failed', { kind: 'fax', error: err.code || err.message }); } finally { setBusy(''); }
  };
  return (
    <>{offer?.countries?.length > 1 && <FaxSuggest onPick={fromEmily} />}
    <div className="civr-card p-6" data-testid="fax-buy-card">
      <p className="text-sm text-[#a1a1aa] flex gap-2" data-testid="fax-buy-price"><Printer className="w-4 h-4 mt-0.5 shrink-0 text-[#818cf8]" />{!offer ? 'Loading fax prices…' : `${offer.countries?.length || 15} countries. Sends and receives faxes only — it can't take calls or texts. ${money(price)}/month, ${offer.freePages} free pages a month, then ${money(offer.pagePrice)} a page.`}</p>
      <form onSubmit={search} className="grid sm:grid-cols-3 gap-4 items-end mt-4" data-testid="fax-buy-search-form">
        <Field label="Country">
          <FlagSelect code={q.country}><select className="civr-input w-full" value={q.country} onChange={e => { setQ({ country: e.target.value, type: 'local', areaCode: '' }); setRes(null); setPick(null); }} data-testid="fax-buy-country-select">
            {(offer?.countries || []).map(c => <option key={c.code} value={c.code}>{c.name}</option>)}
          </select></FlagSelect>
        </Field>
        {types.length > 1 ? (
          <Field label="Number type">
            <select className="civr-input w-full" value={t?.type} onChange={e => { setQ({ ...q, type: e.target.value }); setRes(null); setPick(null); }} data-testid="fax-buy-type-select">
              {types.map(x => <option key={x.type} value={x.type}>{x.label}</option>)}
            </select>
          </Field>
        ) : country?.areaCodes ? (
          <Field label="Area code (optional)">
            <input className="civr-input font-mono" maxLength={3} value={q.areaCode} onChange={e => setQ({ ...q, areaCode: e.target.value.replace(/\D/g, '') })} placeholder="Any (e.g. 212)" data-testid="fax-buy-area-code-input" />
          </Field>
        ) : <div />}
        <button className="civr-btn civr-btn-primary" disabled={busy === 'search'} data-testid="fax-buy-search-button">{busy === 'search' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Search className="w-4 h-4" />}Search fax numbers</button>
      </form>
      <div className="mt-4"><ErrorNote error={error} testid="fax-buy-error" /></div>
      {res?.nearbyOnly && <div className="text-sm text-[#a1a1aa] mt-4" data-testid="fax-buy-nearby-note">{`No fax numbers in area code ${res.areaCode} right now — these are nearby numbers.`}</div>}
      {pick && !res && <div className="civr-card p-4 mt-4 text-sm flex items-center gap-2" data-testid="fax-buy-picked-note"><Check className="w-4 h-4 text-[#818cf8]" />{`${pick.phoneNumber} from your search is selected.`}</div>}
      {res && <FaxResults numbers={res.numbers} pick={pick} setPick={setPick} />}
      {pick && (
        <div className="mt-5 flex flex-wrap items-center gap-4 civr-rise" data-testid="fax-buy-checkout">
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={autoRenew} onChange={e => setAutoRenew(e.target.checked)} data-testid="fax-buy-autorenew" />Renew monthly from my wallet</label>
          <div className="flex-1" />
          <div className="basis-full"><WalletPay price={price} onWallet={buy} busy={busy === 'buy'} testid="fax-buy-paybox" walletTestid="fax-buy-pay" /></div>
        </div>
      )}
    </div></>
  );
}
