import React from 'react';
import { Sparkles, Mail } from 'lucide-react';
import { ActionFields, ActionSelect } from './MenuBuilder';

// Ready-made key menus: one tap fills the keys, then you fill in the details.
const RECIPES = [
  ['talk', 'Talk to us or stop', 'Press 1 to talk to us. Press 9 to stop these calls.', [{ digit: '1', action: 'forward' }, { digit: '9', action: 'stop' }]],
  ['text', 'Send details by text', 'Press 1 and we text you the details. Press 2 to talk to us. Press 9 to stop these calls.', [{ digit: '1', action: 'sms' }, { digit: '2', action: 'forward' }, { digit: '9', action: 'stop' }]],
  ['pay', 'Collect a payment', 'Press 1 and we text you a secure payment link. Press 2 to talk to us. Press 9 to stop these calls.', [{ digit: '1', action: 'pay' }, { digit: '2', action: 'forward' }, { digit: '9', action: 'stop' }]],
  ['lead', 'Interested? Alert me', 'Press 1 if you are interested and we will be in touch. Press 2 to get the details by email. Press 9 to stop these calls.', [{ digit: '1', action: 'notify' }, { digit: '2', action: 'email', emailTo: 'both' }, { digit: '9', action: 'stop' }]],
];
export function Recipes({ onPick, testid }) {
  return (
    <div className="space-y-2" data-testid={testid}>
      <div className="flex items-center gap-1.5 text-xs text-[#a1a1aa]"><Sparkles className="w-3.5 h-3.5 text-[#f59e0b]" />Start from a recipe</div>
      <div className="flex flex-wrap gap-1.5">{RECIPES.map(([k, l, script, rows]) => <button key={k} type="button" onClick={() => onPick(rows.map(r => ({ options: [], ...r })), script)} className="civr-pill cursor-pointer !normal-case !tracking-normal hover:border-[#818cf8]" data-testid={`${testid}-${k}`}>{l}</button>)}</div>
    </div>
  );
}

const FALLBACK = ['hangup', 'message', 'sms', 'email', 'notify'];
const VOICEMAIL = ['hangup', 'sms', 'email', 'notify'];
// "If they press nothing" / "If voicemail answers": fixed rows under the keys.
export function FallbackRow({ kind, value, onChange, testid }) {
  const o = value || { action: 'default' };
  const allow = kind === 'voicemail' ? VOICEMAIL : FALLBACK;
  const label = kind === 'voicemail' ? 'If voicemail answers' : 'If they press nothing';
  const def = kind === 'voicemail' ? 'Nothing extra' : 'Play it once more, then say goodbye';
  return (
    <div className="border border-dashed border-[#2a2a2a] rounded-xl p-3 space-y-2" data-testid={testid}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-medium w-full sm:w-auto sm:min-w-[9rem]">{label}</span>
        <select className="civr-input sm:!w-auto flex-1 min-w-0" value={o.action === 'default' ? 'default' : ''} onChange={e => onChange(e.target.value === 'default' ? null : { action: 'notify' })} aria-label={label} data-testid={`${testid}-mode`}><option value="default">{def}</option><option value="">Do something…</option></select>
        {o.action !== 'default' && <ActionSelect value={o.action} onChange={(v) => onChange({ action: v })} allow={allow} testid={`${testid}-action`} />}
      </div>
      {o.action !== 'default' && <ActionFields o={o} set={(p) => onChange({ ...o, ...p })} prefix={testid} />}
      {kind === 'voicemail' && <p className="text-xs text-[#71717a]">Runs once when a mailbox picks up (texts and emails go to that person).</p>}
    </div>
  );
}

const walk = (rows, fn) => (rows || []).forEach(r => { fn(r); if (r.action === 'submenu') walk(r.options, fn); });
export const needsRecipientEmail = (rows, ...more) => { let n = false; walk([...(rows || []), ...more.filter(Boolean)], r => { if (r.action === 'email' && r.emailTo !== 'owner') n = true; }); return n; };

// Quick call: an email next to each number, for "Email them" keys.
export function RecipientEmails({ targets, value, onChange, testid }) {
  const list = String(targets || '').split(/[,;\s]+/).map(x => x.trim()).filter(x => /\d{7,}/.test(x)).slice(0, 10);
  if (!list.length) return null;
  return (
    <div className="space-y-2" data-testid={testid}>
      <div className="flex items-center gap-1.5 text-sm"><Mail className="w-4 h-4 text-[#a5b4fc]" />Their email (for “Email them”)</div>
      {list.map((n, i) => (
        <div key={n} className="flex flex-wrap gap-2 items-center">
          <span className="font-mono text-xs w-36 text-[#a1a1aa]">{n}</span>
          <input type="email" className="civr-input flex-1 min-w-[12rem]" value={value?.[n] || ''} onChange={e => onChange({ ...(value || {}), [n]: e.target.value })} placeholder="name@example.com (optional)" data-testid={`${testid}-${i}`} />
        </div>
      ))}
    </div>
  );
}
