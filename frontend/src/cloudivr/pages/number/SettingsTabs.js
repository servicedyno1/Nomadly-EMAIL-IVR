import React, { useState } from 'react';
import { TenDlcCard } from '../../compliance/TenDlc';
import { TollFreeCard } from '../../compliance/TollFree';
import { toast } from 'sonner';
import { Link } from 'react-router-dom';
import { api, enc, money, useApi } from '../../api';
import { cp } from '../../paths';
import { Field, Toggle, BackupsField, InstantToggle, AudioSelect } from '../../ui';
import { PlanLock } from '../../Upgrade';
import { useShell } from '../../Shell';
import { RouteSummary } from './RouteSummary';
import { TestRing } from './TestRing';
import { SipCredentials } from './SipTab';
import { VoiceMaker } from '../../VoiceMaker';
import { useUnsaved, SaveRow } from '../../guard';
import { Assist } from '../../Assist';
import { FormFold } from '../../Emily';

const FWD_LABELS = { mode: 'When to forward', forwardTo: 'Forward to', ringTimeout: 'Ring time', backups: 'Backups', holdMusic: 'Hold music', showCallerId: 'Caller ID shown', announceCaller: 'Announce the caller' };
const FWD_EXAMPLES = ['Forward to my cell +14155550100 if I don’t answer in 20 seconds', 'Always forward to the office, show who is calling', 'Turn forwarding off'];
const VM_LABELS = { greetingScript: 'Greeting text', language: 'Language', forwardToEmail: 'Email copy', ringTimeout: 'Ring time' };
// Facts about a number the setup assistant uses to suggest settings that work on it.
export const numContext = (num, extra) => ({ number: num.phoneNumber, plan: num.planName || num.plan, voicemailAvailable: !!num.access?.voicemail, answeredNowBy: num.routeSummary?.primary || null, aiAgentOn: !!num.features?.aiAgent?.enabled, ringGroupOn: !!num.features?.ringGroup?.enabled, keypadMenuOn: !!num.features?.ivr?.enabled, textingOn: !!num.features?.texting?.enabled, ...extra });
const VM_EXAMPLES = ['Write a friendly greeting for Bella’s Bakery', 'Email voicemails to me@example.com', 'Ring 30 seconds before voicemail'];

const VM_TEMPLATES = [
  ['Standard', 'Hi, you have reached [Name]. I can’t take your call right now. Please leave a message after the tone.'],
  ['Business', 'Thank you for calling [Business]. All of our team members are busy. Please leave your name, number and a short message and we will call you back.'],
  ['After hours', 'Thanks for calling [Business]. We are closed right now. Please leave a message and we will return your call on the next business day.'],
];

// Shared save helper for the simple PATCH settings forms.
// okText (optional): the success message, or a function of the server reply — e.g. to say what else the save switched off.
export function useSave(num, path, reload) {
  const [busy, setBusy] = useState(false);
  const save = async (body, method = 'PATCH', okText) => {
    setBusy(true);
    try {
      const res = await api(`/numbers/${enc(num.phoneNumber)}/${path}`, { method, body });
      toast.success((typeof okText === 'function' ? okText(res) : okText) || 'Saved');
      reload(); return true;
    } catch (e) { toast.error(e.message); return false; } finally { setBusy(false); }
  };
  return [save, busy];
}

export const Card = ({ title, sub, children, bind }) => (
  <div className="civr-card p-6 max-w-2xl" {...bind}>
    <div className="font-display text-2xl font-bold">{title}</div>
    {sub && <p className="text-sm text-[#a1a1aa] mt-1 mb-6">{sub}</p>}
    <div className="space-y-6">{children}</div>
  </div>
);

function Meter({ label, used, total, testid }) {
  const unlimited = total === 'Unlimited' || total === null || total === undefined;
  const pct = unlimited ? 0 : Math.min(100, (Number(used) / Number(total || 1)) * 100);
  return (
    <div data-testid={testid}>
      <div className="flex justify-between text-sm"><span className="text-[#d4d4d8]">{label}</span><span className="font-mono">{used} / {unlimited ? '∞' : total}</span></div>
      <div className="h-2 rounded-full bg-[#1c1c1c] mt-2 overflow-hidden"><div className="h-full bg-[#818cf8] rounded-full transition-[width] duration-700" style={{ width: `${pct}%` }} /></div>
    </div>
  );
}

export function OverviewTab({ num, reload }) {
  const caps = num.capabilities || {};
  return (
    <div className="grid lg:grid-cols-3 gap-4">
      <RouteSummary num={num} reload={reload} />
      {!num.features.fax?.line && !['needs_details', 'pending'].includes(num.registration?.status) && <TestRing num={num} />}
      {num.access?.sipCredentials && <SipCredentials num={num} prefix="overview-sip" heading="SIP login" />}
      <div className="civr-card p-6 lg:col-span-2 space-y-6">
        <div className="font-display text-2xl font-bold">This month</div>
        <Meter label="Inbound minutes" used={num.usage.minutesUsed} total={num.usage.minutesIncluded} testid="overview-minutes-meter" />
        {num.usage.smsIncluded ? <Meter label="SMS" used={num.usage.smsUsed} total={num.usage.smsIncluded} testid="overview-sms-meter" /> : <div className="text-sm" data-testid="overview-sms-meter">Texts sent this month: <b>{num.usage.smsUsed || 0}</b> <span className="text-[var(--c-muted)]">· $0.05 per text sent, receiving is free</span></div>}
        {num.usage.shared && <div className="text-xs text-[#a1a1aa]" data-testid="overview-usage-shared-note">Shared allowance — totals include your main number and all its extra numbers.</div>}
      </div>
      <div className="civr-card p-6 space-y-3 text-sm" data-testid="overview-capabilities">
        <div className="font-display text-2xl font-bold mb-2">Capabilities</div>
        {[['voice', 'Voice'], ['sms', 'SMS'], ['fax', 'Fax']].map(([c, l]) => <div key={c} className="flex justify-between"><span className="text-[#d4d4d8]">{l}</span><span className={caps[c] ? 'text-[#818cf8]' : 'text-[#a1a1aa]'} data-testid={`overview-capability-${c}`}>{caps[c] ? 'Yes' : 'No'}</span></div>)}
        <div className="flex justify-between"><span className="text-[#d4d4d8]">SIP domain</span><span className="font-mono text-xs">{num.sipDomain}</span></div>
      </div>
    </div>
  );
}

export function ForwardingTab({ num, reload }) {
  const cf = num.features.callForwarding;
  const [f, setF] = useState({ mode: cf.mode || 'disabled', forwardTo: cf.forwardTo || '', ringTimeout: cf.ringTimeout || 25, holdMusic: !!cf.holdMusic, backups: cf.backups || [], announceCaller: !!cf.announceCaller, showCallerId: !!cf.showCallerId });
  const [save, busy] = useSave(num, 'forwarding', reload);
  const u = useUnsaved(f);
  const cidState = num.callerIdForwarding || 'unsupported';
  const canShowCaller = cidState === 'ok';
  const cidOff = cidState === 'upgrade' ? "The phone you forward to sees your CloudIVR number. Showing the caller's number is part of the Business Plan — upgrade this number's plan to turn it on." : "The phone you forward to sees your CloudIVR number. Numbers bought with a new Business plan can show the caller's number.";
  return (
    <Card title="Call forwarding" sub="Send calls to any phone. Forwarded minutes bill from your wallet." bind={u.bind}>
      <Assist screen="forwarding" hello="Tell me where calls should go and when — I’ll set the options below." examples={FWD_EXAMPLES} current={f} context={numContext(num)} onApply={(p) => { u.touch(); setF(x => ({ ...x, ...p })); }} labels={FWD_LABELS} testid="forwarding-assist" />
      <FormFold screen="forwarding" open={cf.mode && cf.mode !== 'disabled'}>
      <Field label="When to forward">
        <select className="civr-input" value={f.mode} onChange={e => setF({ ...f, mode: e.target.value })} data-testid="forwarding-mode-select">
          <option value="disabled">Off</option><option value="always">Always</option><option value="busy">When busy</option><option value="no_answer">When not answered</option>
        </select>
      </Field>
      {f.mode !== 'disabled' && <>
        <Field label="Forward to" hint="Include the country code, e.g. +14155550100."><input className="civr-input font-mono" value={f.forwardTo} onChange={e => setF({ ...f, forwardTo: e.target.value })} placeholder="+14155550100" data-testid="forwarding-number-input" /></Field>
        <Field label="Ring time before forwarding (seconds)"><input type="number" min={10} max={60} className="civr-input" value={f.ringTimeout} onChange={e => setF({ ...f, ringTimeout: e.target.value })} data-testid="forwarding-ring-timeout-input" /></Field>
        {f.mode !== 'disabled' && <BackupsField value={f.backups} onChange={v => setF({ ...f, backups: v })} testid="forwarding-backups-input" />}
        <div className="flex items-center justify-between"><span className="text-sm">Play hold music while connecting</span><Toggle checked={f.holdMusic} onChange={v => setF({ ...f, holdMusic: v })} testid="forwarding-hold-music-toggle" label="Play hold music while connecting" /></div>
        <Field label="Caller ID on forwarded calls" hint={!canShowCaller ? cidOff : (f.showCallerId ? "Shows who is calling on US numbers. Other countries, or if the carrier refuses, show your business number." : "The phone you forward to sees your CloudIVR number.") + " What the other phone displays can vary by its carrier."}>
          <select className="civr-input" value={f.showCallerId && canShowCaller ? 'caller' : 'business'} onChange={e => setF({ ...f, showCallerId: e.target.value === 'caller' })} data-testid="forwarding-caller-id-select">
            <option value="business">My business number</option><option value="caller" disabled={!canShowCaller} data-testid="forwarding-caller-id-caller-option">{canShowCaller ? "The caller's number (US only)" : cidState === 'upgrade' ? "The caller's number — Business Plan" : "The caller's number — not on this number"}</option>
          </select>
        </Field>
      </>}
      <div className="flex items-center justify-between gap-4"><span className="text-sm">Announce the caller when you answer<span className="block text-xs opacity-60" data-testid="forwarding-announce-caller-hint">Before connecting, your phone hears who is calling and for which number, Also used when a keypad menu option forwards the call. E.g. “Call from 9 0 8, 6 5 2, 4 8 2 9, to your number ending 1 5 2 8.”</span></span><Toggle checked={f.announceCaller} onChange={v => setF({ ...f, announceCaller: v })} testid="forwarding-announce-caller-toggle" label="Announce the caller when you answer" /></div>
      </FormFold>
      <SaveRow dirty={u.dirty} testid="forwarding-unsaved-pill"><button className="civr-btn civr-btn-primary" disabled={busy} onClick={async () => { if (await save(f, 'PATCH', (r) => (r?.aiAgentTurnedOff ? 'Saved. The AI agent is now off — every call rings your phone.' : 'Saved'))) u.reset(); }} data-testid="forwarding-save-button">Save forwarding</button></SaveRow>
    </Card>
  );
}

export function VoicemailTab({ num, reload }) {
  const vm = num.features.voicemail;
  const { data, reload: reloadAudio } = useApi('/audio');
  const { catalog } = useShell();
  const [script, setScript] = useState('');
  const langs = catalog?.voicemailLanguages || [{ code: 'en', label: 'English' }];
  const [f, setF] = useState({ greetingType: vm.greetingType === 'custom' ? 'custom' : 'default', customGreetingUrl: vm.customGreetingUrl || '', forwardToEmail: vm.forwardToEmail || '', ringTimeout: vm.ringTimeout || 25, language: vm.language || 'en' });
  const [save, busy] = useSave(num, 'voicemail', reload);
  const u = useUnsaved({ f, script });
  const sample = langs.find(l => l.code === f.language)?.sample;
  return (
    <Card title="Voicemail" sub="Unanswered callers can leave a message. Recordings land in your inbox." bind={u.bind}>
      <Assist screen="voicemail" hello="Tell me about your business — I’ll write a greeting and set the voicemail options." examples={VM_EXAMPLES} context={numContext(num)} current={{ greetingScript: script, language: f.language, forwardToEmail: f.forwardToEmail, ringTimeout: f.ringTimeout }}
        onApply={({ greetingScript, ...p }) => { u.touch(); if (greetingScript !== undefined) setScript(greetingScript); setF(x => ({ ...x, ...p })); }} labels={VM_LABELS} testid="voicemail-assist" />
      <div className="flex items-center justify-between"><span className="text-sm">Voicemail on</span><InstantToggle num={num} feature="voicemail" label="Voicemail" checked={!!vm.enabled} reload={reload} testid="voicemail-enabled-toggle" /></div>
      <FormFold screen="voicemail" open={!!vm.enabled}>
      <Field label="Greeting">
        <select className="civr-input" value={f.greetingType} onChange={e => setF({ ...f, greetingType: e.target.value })} data-testid="voicemail-greeting-type-select">
          <option value="default">Standard greeting</option><option value="custom">From my audio library</option>
        </select>
      </Field>
      <Field label="Greeting language" hint={f.greetingType === 'custom' ? 'Your own audio plays as recorded. The language is still used for the after-hours message.' : 'Also used for the after-hours message (Hours tab).'}>
        <select className="civr-input" value={f.language} onChange={e => setF({ ...f, language: e.target.value })} data-testid="voicemail-language-select">
          {langs.map(l => <option key={l.code} value={l.code}>{l.label}</option>)}
        </select>
        {f.greetingType === 'default' && sample && <span className="block text-sm text-[#e4e4e7] italic mt-2" dir="auto" data-no-translate data-testid="voicemail-language-sample">“{sample}”</span>}
      </Field>
      {f.greetingType === 'custom' && (
        <Field label="Greeting audio">
          <AudioSelect value={f.customGreetingUrl} onChange={v => setF(x => ({ ...x, customGreetingUrl: v }))} audios={data?.audios} onAdded={reloadAudio} testid="voicemail-greeting-audio-select" />
        </Field>
      )}
      <div className="border border-[#222] rounded-xl p-4 space-y-3" data-testid="voicemail-tts-box">
        <div className="text-sm font-medium">Make a greeting from text</div>
        <div className="flex flex-wrap gap-1.5">{VM_TEMPLATES.map(([l, t], i) => <button key={l} type="button" onClick={() => setScript(t)} className="civr-pill cursor-pointer" data-testid={`voicemail-template-${i}`}>{l}</button>)}</div>
        <textarea rows={3} className="civr-input" value={script} onChange={e => setScript(e.target.value)} placeholder="Type what callers hear before the beep" data-testid="voicemail-tts-text-input" />
        <VoiceMaker text={script} name="Voicemail greeting" onMade={(a) => { reloadAudio(); setF(x => ({ ...x, greetingType: 'custom', customGreetingUrl: a.audioUrl })); }} testid="voicemail-tts" />
        <p className="text-xs text-[#a1a1aa]">Replace [Name] / [Business] before making the voice. The new audio is picked as your greeting — press Save voicemail.</p>
      </div>
      <Field label="Also email voicemails to (optional)"><input className="civr-input" type="email" value={f.forwardToEmail} onChange={e => setF({ ...f, forwardToEmail: e.target.value })} data-testid="voicemail-email-input" /></Field>
      <Field label="Ring time before voicemail (seconds)"><input type="number" min={10} max={60} className="civr-input" value={f.ringTimeout} onChange={e => setF({ ...f, ringTimeout: e.target.value })} data-testid="voicemail-ring-timeout-input" /></Field>
      <div className="flex items-start justify-between gap-4">
        <div><div className="text-sm">Transcribe voicemails</div><div className="text-xs text-[#a1a1aa] mt-1">The message as text in your inbox, email and call logs.</div></div>
        <InstantToggle num={num} feature="transcribe" label="Voicemail transcripts" checked={vm.transcribe !== false} reload={reload} testid="voicemail-transcribe-toggle" />
      </div>
      </FormFold>
      <SaveRow dirty={u.dirty} testid="voicemail-unsaved-pill"><button className="civr-btn civr-btn-primary" disabled={busy} onClick={async () => { if (await save({ ...f, enabled: !!vm.enabled, transcribe: vm.transcribe !== false })) u.reset(); }} data-testid="voicemail-save-button">Save voicemail</button></SaveRow>
    </Card>
  );
}

// Texting on a calling number is an optional add-on: off until the owner switches it on.
function TextingSwitchCard({ num, reload }) {
  const t = num.features.texting || {};
  if (t.mode === 'tollfree') return (
    <div className="space-y-4" data-testid="texting-tollfree">
      <Card title="Texting on this number" sub={`Toll-free numbers need a one-time texting verification before they can send or receive texts. Once it’s approved, switch texting on here. ${money(t.textPrice || 0.05)} per text sent; receiving is free.`}>
        <div className="flex items-center justify-between gap-4"><span className="text-sm">Send and receive texts</span><InstantToggle num={num} feature="texting" label="Texting" checked={!!t.enabled} reload={reload} testid="texting-addon-toggle" /></div>
        <p className="text-xs text-[var(--c-muted)]" data-testid="texting-addon-note">{t.enabled ? 'Texts to and from this number are in Messages.' : 'While it’s off, this number doesn’t send or receive texts.'}</p>
      </Card>
      {!t.enabled && <TollFreeCard num={num} />}
    </div>
  );
  if (t.mode === 'tendlc') return (
    <div className="space-y-4" data-testid="texting-tendlc">
      <Card title="Texting on this number" sub={`US carriers require a 10DLC texting registration before a local number can send or receive texts. Once it’s approved, switch texting on here. ${money(t.textPrice || 0.05)} per text sent; receiving is free.`}>
        <div className="flex items-center justify-between gap-4"><span className="text-sm">Send and receive texts</span><InstantToggle num={num} feature="texting" label="Texting" checked={!!t.enabled} reload={reload} testid="texting-addon-toggle" /></div>
        <p className="text-xs text-[var(--c-muted)]" data-testid="texting-addon-note">{t.enabled ? 'Texts to and from this number are in Messages.' : 'While it’s off, this number doesn’t send or receive texts.'}</p>
      </Card>
      {!t.enabled && <TenDlcCard />}
    </div>
  );
  if (!num.capabilities?.sms) return (
    <Card title="Texting" sub="This number is for calls only. It can’t send or receive texts.">
      <Link to={cp('/app/buy?purpose=texting')} className="civr-btn civr-btn-ghost" data-testid="texting-addon-get-number">Get a Calls + texting number</Link>
    </Card>
  );
  return (
    <Card title="Texting on this number" sub={`Optional add-on with no monthly fee. ${money(t.textPrice || 0.05)} per text sent, paid from your wallet. Receiving is free.`}>
      <div className="flex items-center justify-between gap-4"><span className="text-sm">Send and receive texts</span><InstantToggle num={num} feature="texting" label="Texting" checked={!!t.enabled} reload={reload} testid="texting-addon-toggle" /></div>
      <p className="text-xs text-[var(--c-muted)]" data-testid="texting-addon-note">{t.enabled ? 'Texts to and from this number are in Messages.' : 'While it’s off, this number doesn’t send or receive texts.'}</p>
    </Card>
  );
}

// Shown on text features (missed-call text, triggers) while texting is off on the number.
export function TextingOffNote({ num, testid }) {
  if (num.features?.texting?.enabled) return null;
  return <p className="text-sm text-[#fbbf24]" data-testid={testid}>Texting is off on this number, so this can’t run. <Link to={cp(`/app/numbers/${encodeURIComponent(num.phoneNumber)}?tab=sms`)} className="underline font-semibold" data-testid={`${testid}-link`}>Turn texting on</Link></p>;
}

export function SmsTab({ num, reload }) {
  return <div className="space-y-4"><TextingSwitchCard num={num} reload={reload} />{num.features.texting?.enabled && <SmsCard num={num} reload={reload} />}</div>;
}


function SmsCard({ num, reload }) {
  const s = num.features.smsForwarding;
  const [f, setF] = useState({ toEmail: s.toEmail || '', webhookUrl: s.webhookUrl || '' });
  const [save, busy] = useSave(num, 'sms', reload);
  const u = useUnsaved(f);
  return (
    <Card title="SMS delivery" sub="Inbound texts always appear in your inbox. Add email or a webhook too (Pro and up)." bind={u.bind}>
      <Field label="Email copy (optional)"><input className="civr-input" type="email" value={f.toEmail} disabled={!num.access.smsToEmail} onChange={e => setF({ ...f, toEmail: e.target.value })} data-testid="sms-email-input" /></Field>
      <Field label="Webhook URL (optional)" hint="We POST each message as JSON."><input className="civr-input font-mono" value={f.webhookUrl} disabled={!num.access.smsWebhook} onChange={e => setF({ ...f, webhookUrl: e.target.value })} placeholder="https://" data-testid="sms-webhook-input" /></Field>
      {!num.access.smsToEmail && <div className="text-xs text-[#fbbf24] flex flex-wrap items-center gap-2" data-testid="sms-upgrade-note">Email and webhook delivery are on the Pro plan and up. <PlanLock feature="SMS to email and webhooks" need="pro" phone={num.phoneNumber} testid="sms-upgrade-link" /></div>}
      <SaveRow dirty={u.dirty} testid="sms-unsaved-pill"><button className="civr-btn civr-btn-primary" disabled={busy} onClick={async () => { if (await save(f)) u.reset(); }} data-testid="sms-save-button">Save SMS settings</button></SaveRow>
    </Card>
  );
}

export function RecordingTab({ num, reload }) {
  return (
    <Card title="Call recording" sub="Record incoming calls and calls you make from the browser phone or a softphone. Recordings show up in the Logs tab.">
      <div className="flex items-center justify-between"><span className="text-sm">Record calls</span><InstantToggle num={num} feature="recording" label="Call recording" checked={!!num.features.recording} reload={reload} testid="recording-toggle" /></div>
    </Card>
  );
}
