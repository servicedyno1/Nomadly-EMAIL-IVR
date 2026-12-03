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

const ROW_LABEL = { hangup: 'Hang up', message: 'Play a message', sms: 'Text them', pay: 'Text a payment link', email: 'Email', notify: 'Notify me', fax: 'Fax a document', stop: 'Stop calling them', forward: 'Connect', submenu: 'Sub-menu' };
const detail = (o) => (o.action === 'forward' ? o.forwardTo : o.action === 'email' ? ({ recipient: 'to them', owner: 'to you', both: 'to them and you' }[o.emailTo] || '') : o.action === 'pay' ? (o.payVia === 'own' ? 'your link' : `${o.amount} ${o.currency}`) : o.action === 'fax' ? (o.docName || '') : o.action === 'message' ? o.message : '');
function KeyLine({ k, o, testid, depth = 0 }) {
  return (
    <>
      <li className="flex flex-wrap gap-2 text-sm" style={{ paddingLeft: depth * 16 }} data-testid={testid}><span className="font-mono text-[#a5b4fc] w-14 shrink-0">{k}</span><span>{ROW_LABEL[o.action] || o.action}</span>{detail(o) && <span className="text-[#a1a1aa] truncate max-w-xs">{detail(o)}</span>}</li>
      {o.action === 'submenu' && Object.entries(o.options || {}).map(([d, so]) => <KeyLine key={d} k={`${k}.${d}`} o={so} depth={depth + 1} testid={`${testid}-${d}`} />)}
    </>
  );
}

// Campaign page: what every key does, plus the "pressed nothing" and "voicemail" rows.
export function KeySetup({ c, testid = 'campaign-key-setup' }) {
  if (!c.menu && !c.noPress && !c.onVoicemail) return null;
  return (
    <ul className="mt-3 space-y-1" data-testid={testid}>
      {Object.entries(c.menu || {}).map(([k, o]) => <KeyLine key={k} k={`Key ${k}`} o={o} testid={`${testid}-key-${k}`} />)}
      {c.noPress && <KeyLine k="No key" o={c.noPress} testid={`${testid}-no-press`} />}
      {c.onVoicemail && <KeyLine k="Voicemail" o={c.onVoicemail} testid={`${testid}-voicemail`} />}
    </ul>
  );
}
