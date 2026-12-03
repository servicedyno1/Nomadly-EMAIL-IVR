import React from 'react';
import { Plus, Trash2, PhoneForwarded, MessageSquare, Mail, Bell, Printer, Ban, PhoneOff, ListTree, Volume2, CreditCard } from 'lucide-react';
import { IvrSms } from '../number/IvrSms';
import { useApi } from '../../api';
import { FaxFields } from '../number/IvrMore';
import { EmailDomain } from './EmailDomain';

// One key-action model for Quick calls and Bulk campaigns (same choices as "When they press a key" everywhere).
const DIGITS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'];
export const ACTIONS = [
  ['forward', 'Connect to a phone', PhoneForwarded, 'Talk'], ['message', 'Play a message, then hang up', Volume2, 'Talk'],
  ['sms', 'Text them', MessageSquare, 'Send'], ['pay', 'Text them a payment link', CreditCard, 'Send'], ['email', 'Email', Mail, 'Send'], ['notify', 'Notify me (lead alert)', Bell, 'Send'], ['fax', 'Fax them a document', Printer, 'Send'],
  ['stop', 'Stop calling them', Ban, 'End'], ['hangup', 'Hang up', PhoneOff, 'End'], ['submenu', 'Open a sub-menu', ListTree, 'Menu'],
];
export const actionLabel = (a) => (ACTIONS.find(x => x[0] === a) || [])[1] || a;
export const actionIcon = (a) => (ACTIONS.find(x => x[0] === a) || [])[2] || Volume2;

const strip = ({ digit, options, ...rest }) => rest;
export const menuToApi = (rows) => Object.fromEntries((rows || []).map(r => [r.digit, r.action === 'submenu' ? { ...strip(r), options: menuToApi(r.options) } : strip(r)]));
export const menuFromApi = (m) => Object.entries(m || {}).map(([digit, o]) => ({ digit, ...o, options: o.options ? menuFromApi(o.options) : [] }));

const SAY = { sms: 'We have sent you a text message. Goodbye.', pay: 'We have sent you a text with a secure payment link. Goodbye.', email: 'Thank you. We have sent you an email. Goodbye.', notify: 'Thank you. Someone from our team will get back to you shortly. Goodbye.' };
function SayAfter({ o, set, prefix }) {
  return (
    <div className="grid md:grid-cols-2 gap-2">
      <input className="civr-input" value={o.message || ''} onChange={e => set({ message: e.target.value })} placeholder={`They hear (default: ${SAY[o.action] || 'Goodbye.'})`} data-testid={`${prefix}-say`} />
      <select className="civr-input" value={o.after || 'hangup'} onChange={e => set({ after: e.target.value })} aria-label="Then" data-testid={`${prefix}-after`}><option value="hangup">Then hang up</option><option value="menu">Then play the menu again</option></select>
    </div>
  );
}
const Hint = ({ children }) => <p className="text-xs text-[var(--c-muted,#71717a)]">{children}</p>;

function EmailFields({ o, set, prefix }) {
  const to = o.emailTo || 'both';
  return (
    <div className="space-y-2" data-testid={`${prefix}-email`}>
      <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Send the email to">
        {[['recipient', 'Them'], ['owner', 'Me (lead alert)'], ['both', 'Both']].map(([v, l]) => <button key={v} type="button" role="radio" aria-checked={to === v} onClick={() => set({ emailTo: v })} className={`civr-pill cursor-pointer !normal-case !tracking-normal ${to === v ? 'civr-pill-on' : ''}`} data-testid={`${prefix}-email-to-${v}`}>{l}</button>)}
      </div>
      <input className="civr-input" value={o.subject || ''} onChange={e => set({ subject: e.target.value })} placeholder="Subject, e.g. The details you asked for" data-testid={`${prefix}-email-subject`} />
      <textarea rows={3} className="civr-input" value={o.body || ''} onChange={e => set({ body: e.target.value })} placeholder="Hi [Name], here are the details…" data-testid={`${prefix}-email-body`} />
      {to !== 'owner' && <EmailDomain prefix={prefix} />}
      <Hint>{to === 'owner' ? 'You get their number, name and the key they pressed, plus this text.' : 'Their email comes from the Email column of your list (or the email typed next to the number). [Name] and [Phone] are filled in.'}</Hint>
      <SayAfter o={o} set={set} prefix={prefix} />
    </div>
  );
}

function FaxPick({ o, set, prefix }) {
  const fx = useApi('/fax');
  const faxNumbers = fx.data ? (fx.data.numbers || []).filter(n => n.eligible).map(n => n.phoneNumber) : null;
  return <FaxFields o={o} set={set} prefix={prefix} faxNumbers={faxNumbers} />;
}

export function ActionFields({ o, set, prefix, depth = 0 }) {
  const a = o.action;
  if (a === 'forward') return <input className="civr-input font-mono" value={o.forwardTo || ''} onChange={e => set({ forwardTo: e.target.value })} placeholder="+14155550100" data-testid={`${prefix}-forward`} />;
  if (a === 'message') return <input className="civr-input" value={o.message || ''} onChange={e => set({ message: e.target.value })} placeholder="Text to read out, then hang up" data-testid={`${prefix}-message`} />;
  if (a === 'sms') return <IvrSms o={o} set={set} prefix={prefix} />;
  if (a === 'pay') return (
    <div className="space-y-2" data-testid={`${prefix}-pay`}>
      <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Payment link">
        {[['mollie', 'CloudIVR payment link'], ['own', 'My own link']].map(([v, l]) => <button key={v} type="button" role="radio" aria-checked={(o.payVia || 'mollie') === v} onClick={() => set({ payVia: v })} className={`civr-pill cursor-pointer !normal-case !tracking-normal ${(o.payVia || 'mollie') === v ? 'civr-pill-on' : ''}`} data-testid={`${prefix}-pay-via-${v}`}>{l}</button>)}
      </div>
      {(o.payVia || 'mollie') === 'mollie' ? <>
        <div className="grid grid-cols-[1fr_auto] gap-2">
          <input type="number" min="1" max="5000" step="0.01" className="civr-input" value={o.amount || ''} onChange={e => set({ amount: e.target.value })} placeholder="Amount, e.g. 49.00" data-testid={`${prefix}-pay-amount`} />
          <select className="civr-input !w-24" value={o.currency || 'EUR'} onChange={e => set({ currency: e.target.value })} aria-label="Currency" data-testid={`${prefix}-pay-currency`}>{['EUR', 'USD', 'GBP', 'CAD', 'CHF', 'PLN', 'SEK', 'DKK', 'NOK'].map(c => <option key={c}>{c}</option>)}</select>
        </div>
        <input className="civr-input" value={o.description || ''} onChange={e => set({ description: e.target.value })} placeholder="What it is for, e.g. Invoice 1042" data-testid={`${prefix}-pay-description`} />
        <Hint>They pay with Apple Pay, Google Pay, instant bank payment (SEPA Instant), iDEAL, Bancontact and other local bank methods — no card form. The money is added to your wallet once paid.</Hint>
      </> : <input className="civr-input font-mono" value={o.payUrl || ''} onChange={e => set({ payUrl: e.target.value })} placeholder="https://your-payment-link" data-testid={`${prefix}-pay-url`} />}
      <input className="civr-input" value={o.payNote || ''} onChange={e => set({ payNote: e.target.value })} placeholder="Text before the link (optional)" data-testid={`${prefix}-pay-note`} />
      <IvrSms o={o} set={set} prefix={prefix} hideText />
    </div>
  );
  if (a === 'email') return <EmailFields o={o} set={set} prefix={prefix} />;
  if (a === 'notify') return (
    <div className="space-y-2" data-testid={`${prefix}-notify`}>
      <Hint>You get an Inbox / Telegram alert with their number and the key they pressed.</Hint>
      <input className="civr-input font-mono" value={o.url || ''} onChange={e => set({ url: e.target.value })} placeholder="Also send it to your system: https://… (optional)" data-testid={`${prefix}-notify-url`} />
      <SayAfter o={o} set={set} prefix={prefix} />
    </div>
  );
  if (a === 'fax') return <><FaxPick o={o} set={set} prefix={prefix} /><Hint>If your list has a Fax column, the document goes straight to that number. Otherwise they type their fax number on the keypad.</Hint></>;
  if (a === 'stop') return <><input className="civr-input" value={o.message || ''} onChange={e => set({ message: e.target.value })} placeholder="They hear (default: You will not receive these calls again. Goodbye.)" data-testid={`${prefix}-stop-message`} /><Hint>Their number goes on your do-not-call list. Every campaign skips it.</Hint></>;
  if (a === 'hangup') return <input className="civr-input" value={o.message || ''} onChange={e => set({ message: e.target.value })} placeholder="Say before hanging up (optional)" data-testid={`${prefix}-hangup-message`} />;
  if (a === 'submenu') return (
    <div className="pl-3 border-l-2 border-[#818cf8]/30 space-y-2">
      <input className="civr-input" value={o.greeting || ''} onChange={e => set({ greeting: e.target.value })} placeholder="Sub-menu prompt, e.g. Press 1 for a text, 2 for an email" data-testid={`${prefix}-greeting`} />
      <MenuBuilder value={o.options || []} onChange={(v) => set({ options: v })} depth={depth + 1} testid={`${prefix}-sub`} />
    </div>
  );
  return null;
}

export function ActionSelect({ value, onChange, allow, testid }) {
  const groups = [...new Set(ACTIONS.filter(([x]) => allow.includes(x)).map(x => x[3]))];
  return (
    <select className="civr-input !w-auto flex-1 min-w-0 max-w-full" value={value} onChange={e => onChange(e.target.value)} data-testid={testid} aria-label="Action">
      {groups.map(g => <optgroup key={g} label={g}>{ACTIONS.filter(([x, , , gg]) => gg === g && allow.includes(x)).map(([x, l]) => <option key={x} value={x}>{l}</option>)}</optgroup>)}
    </select>
  );
}

function Row({ r, set, remove, used, depth, testid }) {
  const Icon = actionIcon(r.action);
  const allow = ACTIONS.map(x => x[0]).filter(x => depth === 0 || x !== 'submenu');
  return (
    <div className="border border-[#222] rounded-xl p-3 space-y-2 transition-colors hover:border-[#3f3f46]" data-testid={testid}>
      <div className="flex gap-2 items-center">
        <span className="hidden sm:flex w-8 h-8 rounded-lg bg-[#818cf8]/10 text-[#a5b4fc] items-center justify-center shrink-0"><Icon className="w-4 h-4" /></span>
        <select className="civr-input !w-20 font-mono" value={r.digit} onChange={e => set({ digit: e.target.value })} data-testid={`${testid}-digit`} aria-label="Key">{DIGITS.filter(d => d === r.digit || !used.includes(d)).map(d => <option key={d}>{d}</option>)}</select>
        <ActionSelect value={r.action} onChange={(v) => set({ action: v }, true)} allow={allow} testid={`${testid}-action`} />
        <button type="button" onClick={remove} className="w-11 h-11 -mr-1 inline-flex items-center justify-center rounded-lg text-[#a1a1aa] hover:text-[#fb7185] active:bg-white/5" data-testid={`${testid}-remove`} aria-label="Remove key"><Trash2 className="w-4 h-4" /></button>
      </div>
      <ActionFields o={r} set={set} prefix={testid} depth={depth} />
    </div>
  );
}

export function MenuBuilder({ value, onChange, depth = 0, testid = 'menu' }) {
  const rows = value || [];
  const used = rows.map(r => r.digit);
  const free = DIGITS.find(d => !used.includes(d));
  return (
    <div className="space-y-2" data-testid={testid}>
      {rows.map((r, i) => <Row key={i} r={r} used={used} depth={depth} testid={`${testid}-key-${i}`} set={(p, fresh) => onChange(rows.map((x, j) => (j !== i ? x : fresh ? { digit: x.digit, label: x.label, options: [], ...p } : { ...x, ...p })))} remove={() => onChange(rows.filter((_, j) => j !== i))} />)}
      {free && <button type="button" className="civr-btn civr-btn-ghost civr-btn-sm" onClick={() => onChange([...rows, { digit: free, action: depth ? 'message' : 'forward', options: [] }])} data-testid={`${testid}-add`}><Plus className="w-4 h-4" />Add key {free}</button>}
    </div>
  );
}
