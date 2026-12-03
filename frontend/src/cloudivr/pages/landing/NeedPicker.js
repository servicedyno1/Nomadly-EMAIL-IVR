import React, { useState } from 'react';
import { Headphones, Bot, PhoneForwarded } from 'lucide-react';

// "What is the number for?" → cheapest plan that fits (same rules as the Telegram bot's plan picker).
const NEEDS = [
  ['soft', Headphones, 'Softphone calls', 'sipCredentials'],
  ['dial', Bot, 'Auto-dialer', 'sipCredentials'],
  ['fwd', PhoneForwarded, 'Call forwarding', 'callForwarding'],
];
const cheapest = (plans, f) => plans.filter(p => p.access?.[f]).sort((a, b) => a.price - b.price)[0];

const Result = ({ need, main, built }) => {
  if (need === 'soft') return <><b>{main.name} (${main.price}/mo)</b> is enough: SIP login included for Zoiper, Linphone or the browser phone.</>;
  if (need === 'fwd') return <><b>{main.name} (${main.price}/mo)</b> is enough: calls ring through to your own phone.</>;
  return <>Your own dialer (Ecsow, VICIdial…): <b>{main.name} (${main.price}/mo)</b> is enough. SIP login included, your number is the caller ID.{built && built.id !== main.id && <> Our built-in dialer (Bulk IVR campaigns, no software): <b>{built.name} (${built.price}/mo)</b>.</>} Outgoing minutes are paid from your wallet.</>;
};

export function NeedPicker({ plans, onPlan }) {
  const [need, setNeed] = useState(null);
  const main = need && cheapest(plans, NEEDS.find(n => n[0] === need)[3]);
  const built = need === 'dial' ? cheapest(plans, 'bulkCall') : null;
  const pick = (id) => { setNeed(id); const p = cheapest(plans, NEEDS.find(n => n[0] === id)[3]); if (p) onPlan(p.id); };
  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 mb-4" data-testid="pricing-need-picker">
      <div className="text-sm font-semibold text-slate-900">What do you need the number for?</div>
      <div className="mt-3 flex flex-wrap gap-2">
        {NEEDS.map(([id, I, label]) => (
          <button key={id} type="button" onClick={() => pick(id)} aria-pressed={need === id}
            className={`inline-flex items-center gap-2 rounded-full border px-4 min-h-[44px] text-sm font-semibold transition-colors ${need === id ? 'bg-slate-950 text-white border-slate-950' : 'border-slate-200 text-slate-700 hover:border-slate-900'}`}
            data-testid={`pricing-need-${id}`}><I className="w-4 h-4" aria-hidden="true" />{label}</button>
        ))}
      </div>
      {main && <p className="mt-3 text-sm text-slate-700" data-testid="pricing-need-result" data-plan={main.id}><Result need={need} main={main} built={built} /> <span className="text-slate-500">Highlighted below.</span></p>}
    </div>
  );
}
