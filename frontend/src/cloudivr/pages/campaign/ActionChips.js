import React from 'react';
import { CheckCircle2, XCircle } from 'lucide-react';

// Results of key actions (text, email, fax, notify, stop) on one call: green = done, red = did not go through.
export function ActionChips({ actions, testid }) {
  if (!actions?.length) return null;
  return (
    <div className="flex flex-wrap gap-1 mt-1" data-testid={testid}>
      {actions.map((a, i) => (
        <span key={i} title={a.detail || ''} className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-sans border ${a.ok ? 'border-[#22c55e]/40 text-[#34d399] bg-[#22c55e]/10' : 'border-[#f43f5e]/40 text-[#fb7185] bg-[#f43f5e]/10'}`} data-testid={`${testid}-${i}`}>
          {a.ok ? <CheckCircle2 className="w-3 h-3" /> : <XCircle className="w-3 h-3" />}{a.type}{a.ok ? '' : ' failed'}
        </span>
      ))}
    </div>
  );
}

// Whole campaign: how many texts, emails, faxes, alerts and opt-outs went out (and how many failed).
export function ActionSummary({ leads, testid = 'campaign-action-summary' }) {
  const by = {};
  for (const l of leads || []) for (const a of l.actions || []) { const t = (by[a.type] = by[a.type] || { ok: 0, bad: 0 }); a.ok ? t.ok++ : t.bad++; }
  const types = Object.keys(by);
  if (!types.length) return null;
  return (
    <div className="flex flex-wrap gap-2 mb-3" data-testid={testid}>
      {types.map(t => <span key={t} className="civr-pill !normal-case !tracking-normal" data-testid={`${testid}-${t.replace(/\s+/g, '-').toLowerCase()}`}>{`${t}: ${by[t].ok}`}{by[t].bad ? <span className="text-[#fb7185] ml-1">{`· ${by[t].bad} failed`}</span> : null}</span>)}
    </div>
  );
}
