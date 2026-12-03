import React, { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import { PhoneOutgoing, Loader2, Lock, Phone } from 'lucide-react';
import { api, useApi, playUrl } from '../api';
import { TextCountryFix } from '../CountryFix';
import { useBalance, ShortNote } from '../WalletPay';
import { useShell } from '../Shell';
import { PageHeader, Field, SkeletonPage, Empty, AudioSelect, KeyPicker, Toggle, ErrorNote, BackupsField } from '../ui';
import { cp } from '../paths';
import { usePrivacy } from '../privacy';
import { DateTimePicker } from '../DateTimePicker';
import { useVoices, VoiceSelect } from '../VoiceMaker';
import { ScriptBox, fillScript } from './quick/ScriptBox';
import { MenuBuilder, menuToApi } from './quick/MenuBuilder';
import { Recipes, FallbackRow, RecipientEmails, needsRecipientEmail } from './quick/CallRows';
import { RecentCalls, ScheduledCalls, MenuStats, Presets } from './quick/Side';
import { TrialCall } from './quick/Trial';
import { useDraft, DraftBanner } from './quick/Draft';
import { OtpLive, OtpHowTo } from './quick/Otp';
import { PlanLock, LockedNote, showUpgrade } from '../Upgrade';
import { planFor } from '../PlanFeatures';
import { OwnerName } from './quick/OwnerName';
import { ShowAsSelect } from '../CallerIdPick';
import { Assist } from '../Assist';
import { FormFold, emilyEvent, missingFields } from '../Emily';
import { OutboundFlow } from './number/IvrFlow';

const QUICK_LABELS = { targets: 'Numbers to call', script: 'Script', mode: 'Key press action', transferTo: 'Connect to', transferBackups: 'Backups', activeKeys: 'Keys', stopKey: 'Stop-calls key', otp: 'Code settings', menu: 'Key menu', noPress: 'If they press nothing', onVoicemail: 'If voicemail answers', holdMusic: 'Hold music' };
const QUICK_EXAMPLES = ['Remind Sarah at +14155550123 about her 3pm appointment, press 1 to reach me at +14155550100', 'Ask customers to confirm their delivery with a 6-digit code', 'Press 1 for sales, 2 for support'];

function QuickAssist({ f, setF, can, caller }) {
  const current = { targets: f.targets, script: f.script.text, mode: f.mode, transferTo: f.transferTo, transferBackups: f.transferBackups, activeKeys: f.activeKeys, stopKey: f.stopKey || '', otp: f.otp, menu: f.menu, noPress: f.noPress, onVoicemail: f.onVoicemail, holdMusic: f.holdMusic };
  const apply = ({ script, ...p }) => setF(x => ({ ...x, ...p, ...(script !== undefined ? { source: 'script', script: { ...x.script, templateKey: '', text: script } } : {}) }));
  const ed = useApi('/email-domain');
  return <Assist screen="quick" title="Set up this call by chatting" hello="Tell me who to call and what the call should do — I’ll write the script and set the keys. You still press Place call yourself." examples={QUICK_EXAMPLES} current={current} context={{ emailDomain: !!ed.data?.sending, callFrom: caller?.phoneNumber, plan: caller?.planName, ownConfirmRejectMessages: !!can.otpCustomMessages, canSchedule: !!can.ivrSchedule }} onApply={apply} labels={QUICK_LABELS} saveLabel={f.scheduleAt ? 'Schedule call' : 'Place call'} testid="quick-assist" />;
}

// Active numbers allowed to place outbound IVR calls for `feature`.
export function useCallerNumbers(feature) {
  const { data, loading, reload } = useApi('/numbers');
  return { loading, reload, all: data?.numbers || [], numbers: (data?.numbers || []).filter(n => n.status === 'active' && n.access[feature]) };
}

const EMPTY = { callerId: '', showAs: '', targets: '', source: 'script', script: { templateKey: '', text: '', values: {} }, audioId: '', voice: '', mode: 'transfer', transferTo: '', transferBackups: '', activeKeys: ['1'], otp: { length: 6, confirmMsg: '', rejectMsg: '' }, menu: [], holdMusic: false, scheduleAt: '', noPress: null, onVoicemail: null, emails: {} };
const MODES = [['transfer', 'Connect on a key'], ['otp', 'Collect a code (OTP)'], ['menu', 'Route each key']];
const Pill = ({ on, onClick, children, testid, locked }) => <button type="button" onClick={onClick} className={`civr-pill cursor-pointer !normal-case !tracking-normal !text-sm h-9 ${on ? 'civr-pill-on' : ''}`} data-testid={testid}>{locked && <Lock className="w-3 h-3" />}{children}</button>;

function toBody(f, callerId) {
  const msg = f.source === 'audio' ? { audioId: f.audioId } : { text: fillScript(f.script.text, f.script.values), voice: f.voice || undefined, templateName: f.script.templateName || 'Custom script' };
  const action = f.mode === 'otp' ? { otp: f.otp, transferTo: f.transferTo } : f.mode === 'menu' ? { menu: menuToApi(f.menu) } : { transferTo: f.transferTo, transferBackups: f.transferBackups, activeKeys: f.activeKeys, stopKey: f.stopKey || undefined };
  const rows = f.mode === 'otp' ? {} : { noPress: f.noPress || undefined, onVoicemail: f.onVoicemail || undefined, emails: needsRecipientEmail(f.mode === 'menu' ? f.menu : [], f.noPress, f.onVoicemail) ? f.emails : undefined };
  return { ...rows, callerId, showAs: f.showAs || undefined, targets: f.targets, holdMusic: f.holdMusic, mode: f.mode === 'otp' ? 'otp' : 'transfer', ...msg, ...action, ...(f.scheduleAt ? { scheduleAt: new Date(f.scheduleAt).toISOString() } : {}) };
}

function Recent({ onPick }) {
  const { data } = useApi('/calls/recent');
  const pv = usePrivacy();
  if (!data?.numbers?.length) return null;
  return <div className="flex flex-wrap gap-1.5 mt-2" data-testid="quick-recent-numbers">{data.numbers.map((n, i) => <button key={n} type="button" onClick={() => onPick(n)} className="civr-pill cursor-pointer font-mono !normal-case" data-testid={`quick-recent-${i}`}>{pv.phone(n)}</button>)}</div>;
}

function Message({ f, set, audios, reloadAudio }) {
  const { voices, def, ready } = useVoices();
  useEffect(() => { if (ready && !f.voice) set({ voice: def.voice }); }, [ready]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="space-y-4">
      <div className="flex gap-2"><Pill on={f.source === 'script'} onClick={() => set({ source: 'script' })} testid="quick-source-script">Script / template</Pill><Pill on={f.source === 'audio'} onClick={() => set({ source: 'audio' })} testid="quick-source-audio">Audio library</Pill></div>
      {f.source === 'script' ? <>
        <ScriptBox value={f.script} onChange={(s) => set({ script: s, ...(s.activeKeys ? { activeKeys: s.activeKeys } : {}) })} onAudio={(a) => { reloadAudio(); set({ source: 'audio', audioId: a.id }); }} testid="quick-script" />
        <Field label="Read out with" hint="Or make an AI voice file above for the most natural sound."><VoiceSelect value={f.voice || def.voice} onChange={(v) => set({ voice: v })} voices={voices} testid="quick-voice-select" /></Field>
      </> : <Field label="Message to play">
        <AudioSelect value={f.audioId} onChange={(v) => set({ audioId: v })} audios={audios} by="id" onAdded={reloadAudio} testid="quick-call-audio-select" />
        {f.audioId && <audio controls preload="none" src={playUrl(audios?.find(a => a.id === f.audioId)?.audioUrl)} className="h-9 mt-2" data-testid="quick-audio-preview" />}
      </Field>}
    </div>
  );
}

// Business-only "your own accept / decline messages": shown read-only with the upgrade pill on other plans.
function OtpMessages({ f, set, can, phone }) {
  const feature = 'Your own accept / decline messages';
  const box = (k, label, ph, testid) => <Field label={label}><input className="civr-input" readOnly={!can} value={can ? f.otp[k] : ''} onChange={e => set({ otp: { ...f.otp, [k]: e.target.value } })} placeholder={ph} data-testid={testid} /></Field>;
  return (
    <div className="space-y-2" data-testid={can ? 'quick-otp-custom' : 'quick-otp-custom-locked'}>
      {!can && <div className="flex flex-wrap items-center gap-2 text-sm">{feature}<PlanLock feature={feature} phone={phone} testid="quick-otp-custom-lock" /></div>}
      <div className={`grid sm:grid-cols-2 gap-3 ${can ? '' : 'opacity-50 cursor-pointer [&_input]:pointer-events-none'}`} onClick={can ? undefined : () => showUpgrade({ feature, need: 'business', phone })}>
        {box('confirmMsg', 'Said after a valid code (optional)', 'Thank you, your code is confirmed.', can ? 'quick-otp-confirm' : 'quick-otp-confirm-locked')}
        {box('rejectMsg', 'Said after a wrong code — on Replay or Decline (optional)', 'That code was not valid.', can ? 'quick-otp-reject' : 'quick-otp-reject-locked')}
      </div>
    </div>
  );
}

function Answer({ f, set, can, phone }) {
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">{MODES.map(([m, l]) => <Pill key={m} on={f.mode === m} onClick={() => set({ mode: m })} testid={`quick-mode-${m}`}>{l}</Pill>)}</div>
      {f.mode === 'transfer' && <>
        <Field label="Connect to (when they press a key)"><input className="civr-input font-mono" value={f.transferTo} onChange={e => set({ transferTo: e.target.value })} placeholder="+14155550199" data-testid="quick-call-transfer-input" /></Field>
        <BackupsField value={f.transferBackups} onChange={(v) => set({ transferBackups: v })} testid="quick-call-backups-input" />
        <Field label="Keys that connect"><KeyPicker value={f.activeKeys} onChange={(v) => set({ activeKeys: v })} testid="quick-call-keys" /></Field>
        <Field label="Stop-calls key" hint="If someone presses it, they go on your do-not-call list and are told they won't be called again."><select className="civr-input" value={f.stopKey || ''} onChange={e => set({ stopKey: e.target.value })} data-testid="quick-call-stop-key"><option value="">None</option>{['9', '8', '7', '6', '5', '4', '3', '2', '1', '0'].filter(k => k === f.stopKey || !(f.activeKeys || []).map(String).includes(k)).map(k => <option key={k} value={k}>Key {k}</option>)}</select></Field>
        <div className="flex items-center justify-between"><span className="text-sm">Hold music while connecting</span><Toggle checked={f.holdMusic} onChange={(v) => set({ holdMusic: v })} testid="quick-call-hold-music-toggle" label="Hold music while connecting" /></div>
      </>}
      {f.mode === 'otp' && <div className="space-y-4" data-testid="quick-otp-fields">
        <OtpHowTo />
        <Field label="Code length" hint="They get 3 tries."><select className="civr-input !w-40" value={f.otp.length} onChange={e => set({ otp: { ...f.otp, length: Number(e.target.value) } })} data-testid="quick-otp-length">{[4, 5, 6, 8].map(n => <option key={n} value={n}>{`${n} digits`}</option>)}</select></Field>
        <OtpMessages f={f} set={set} can={!!can.otpCustomMessages} phone={phone} />
        <Field label="Connect them after you accept (optional)" hint="Leave empty to end the call after the confirmation."><input className="civr-input font-mono" value={f.transferTo} onChange={e => set({ transferTo: e.target.value })} placeholder="+14155550199" data-testid="quick-otp-connect-input" /></Field>
        <div className="flex items-center justify-between"><span className="text-sm">Hold music while you verify the code</span><Toggle checked={f.holdMusic} onChange={(v) => set({ holdMusic: v })} testid="quick-otp-hold-music-toggle" label="Hold music while you verify the code" /></div>
      </div>}
      {f.mode === 'menu' && <>
        <Recipes testid="quick-recipe" onPick={(rows, script) => set({ menu: rows, ...(f.source === 'script' && !String(f.script.text || '').trim() ? { script: { ...f.script, text: script } } : {}) })} />
        <MenuBuilder value={f.menu} onChange={(v) => set({ menu: v })} testid="quick-menu" />
      </>}
      {f.mode !== 'otp' && <div className="space-y-2" data-testid="quick-rows">
        <FallbackRow kind="none" value={f.noPress} onChange={(v) => set({ noPress: v })} testid="quick-no-press" />
        <FallbackRow kind="voicemail" value={f.onVoicemail} onChange={(v) => set({ onVoicemail: v })} testid="quick-on-voicemail" />
      </div>}
      {f.mode !== 'otp' && needsRecipientEmail(f.mode === 'menu' ? f.menu : [], f.noPress, f.onVoicemail) && <RecipientEmails targets={f.targets} value={f.emails} onChange={(v) => set({ emails: v })} testid="quick-emails" />}
    </div>
  );
}

const Section = ({ n, title, children }) => <div className="civr-card p-6 space-y-4"><div className="font-display text-xl font-bold"><span className="text-[#818cf8] font-mono mr-2">{n}</span>{title}</div>{children}</div>;

export default function QuickCall() {
  const { refreshSummary, catalog, openPhone } = useShell();
  const { numbers, all, loading } = useCallerNumbers('ivrOutbound');
  const { data: au, reload: reloadAudio } = useApi('/audio');
  const { data: trial, reload: reloadTrial, stale: trialStale } = useApi('/calls/trial');
  const [params] = useSearchParams();
  // Contacts → "Set up IVR call" opens this page with ?to=<number>&from=<caller>.
  const [f, setF] = useState(() => ({ ...EMPTY, targets: params.get('to') || '', callerId: params.get('from') || '' }));
  const [busy, setBusy] = useState(false);
  const funds = useBalance(1);
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);
  const [stamp, setStamp] = useState(0);
  const [trialShown, setTrialShown] = useState(false);
  const draft = useDraft(f);
  const set = (p) => setF(x => ({ ...x, ...p }));
  if (loading || (!numbers.length && trialStale)) return <SkeletonPage cards={2} rows={0} />;
  const caller = numbers.find(n => n.phoneNumber === f.callerId) || numbers[0];
  const can = caller?.access || {};
  const audios = au?.audios;
  const scheduleAt = can.ivrSchedule ? f.scheduleAt : '';

  const go = async (e) => {
    e.preventDefault(); setError(null); setResult(null);
    const miss = missingFields('quick', [
      [String(f.targets || '').trim(), 'the number(s) to call', 'quick-call-to-input'],
      [f.source === 'audio' ? !!f.audioId : !!String(f.script.text || '').trim(), f.source === 'audio' ? 'the recording they hear' : 'the message they hear', f.source === 'audio' ? 'quick-call-audio-select' : 'quick-script-text'],
      [f.mode !== 'transfer' || !!String(f.transferTo || '').trim(), 'the number to connect them to', 'quick-call-transfer-input'],
      [f.mode !== 'menu' || (f.menu || []).length > 0, 'at least one menu key', 'quick-menu'],
    ]);
    if (miss) { setError(miss); toast.error(miss.message); return; }
    setBusy(true);
    try {
      const d = await api('/calls/quick', { method: 'POST', body: toBody({ ...f, scheduleAt }, caller.phoneNumber) });
      setResult(d); setStamp(s => s + 1); draft.clear();
      toast.success(d.scheduled ? 'Call scheduled' : d.dryRun ? 'Validated (preview — not dialed)' : 'Calling now');
      if (d.notice) toast.info(d.notice, { duration: 10000 });
      refreshSummary();
    } catch (err) { setError(err); emilyEvent('applied', 'quick'); } finally { setBusy(false); }
  };
  const loadPreset = (p) => { setF({ ...EMPTY, ...(p.setup.ui || {}), targets: f.targets, callerId: p.setup.callerId || f.callerId }); toast.success(`Loaded “${p.name}”`); };

  return (
    <div data-testid="quick-call-page">
      <PageHeader label="Make calls" title="Quick call" sub={numbers.length ? 'Automated calls to up to 10 people. They hear your message, then press a key.' : 'Call one person from our number for free: play your script, then connect them on key 1 or collect a code you accept or decline.'} testid="quick-call-header"><button type="button" onClick={openPhone} className="civr-btn civr-btn-ghost civr-btn-sm" title="A normal call you talk on yourself, from any of your numbers" data-testid="quick-call-open-phone"><Phone className="w-4 h-4" />Talk yourself: browser phone</button></PageHeader>
      {!numbers.length ? (trial?.available || trialShown ? <TrialCall status={trial} onUsed={() => { setTrialShown(true); reloadTrial(); refreshSummary(); }} /> : (
        <Empty icon={PhoneOutgoing} title="No number can place IVR calls yet" sub={all.length ? 'Quick IVR calls need an active number on the Pro plan or higher. Upgrade one in its Billing tab.' : 'Buy a number on the Pro plan or higher to place IVR calls.'} testid="quick-call-empty">
          {all.length ? <button type="button" onClick={() => showUpgrade({ feature: 'Quick IVR calls', need: planFor(catalog?.plans, 'ivrOutbound')?.id || 'pro' })} className="civr-btn civr-btn-primary" data-testid="quick-call-empty-action">See what you get</button>
            : <Link to={cp('/app/buy?purpose=voice')} className="civr-btn civr-btn-primary" data-testid="quick-call-empty-action">Get a Business Line</Link>}
        </Empty>
      )) : (
        <div className="grid xl:grid-cols-3 gap-4 items-start">
          <form onSubmit={go} className="xl:col-span-2 space-y-4" data-testid="quick-call-form">
            <DraftBanner draft={draft} onResume={(d) => { setF({ ...EMPTY, ...d }); toast.success('Draft restored'); }} />
            <QuickAssist f={f} setF={setF} can={can} caller={caller} />
            <OutboundFlow kind="quick" testid="quick-flow" readyLabel="Ready to place" config={{ targets: f.targets, script: f.script.text, mode: f.mode, transferTo: f.transferTo, activeKeys: f.activeKeys, stopKey: f.stopKey || '', otp: f.otp, menu: f.menu, holdMusic: f.holdMusic }} context={{ hasAudio: f.source === 'audio' && !!f.audioId }} />
            <FormFold screen="quick" open={!!f.targets} label="Fill in the call yourself: who, message and keys">
            <div className="space-y-4">
            <Section n="1" title="Who to call">
              <Field label="Call from"><select className="civr-input font-mono" value={caller.phoneNumber} onChange={e => set({ callerId: e.target.value })} data-testid="quick-call-caller-select">{numbers.map(n => <option key={n.phoneNumber} value={n.phoneNumber}>{`${n.phoneNumber} · ${n.planName}`}</option>)}</select></Field>
              <ShowAsSelect value={f.showAs} onChange={(v) => set({ showAs: v })} from={caller?.phoneNumber} testid="quick-call-show-as-select" />
              <Field label="Number(s) to call" hint="With country code. Up to 10, separated by commas.">
                <input className="civr-input font-mono" value={f.targets} onChange={e => set({ targets: e.target.value })} placeholder="+14155550100, +14155550101" data-testid="quick-call-to-input" />
                <TextCountryFix text={f.targets} onChange={(v) => set({ targets: v })} testid="quick-call-nocc" />
                <Recent onPick={(n) => set({ targets: f.targets.includes(n) ? f.targets : [f.targets, n].filter(Boolean).join(', ') })} />
                <OwnerName targets={f.targets} onUse={(name) => { set({ script: { ...f.script, values: { ...(f.script.values || {}), Name: name } } }); toast.success(String(f.script.text || '').includes('[Name]') ? `[Name] set to ${name}` : `Saved — type [Name] in your message and the call will say “${name}”`); }} />
              </Field>
            </Section>
            <Section n="2" title="What they hear"><Message f={f} set={set} audios={audios} reloadAudio={reloadAudio} /></Section>
            <Section n="3" title="When they press a key"><Answer f={f} set={set} can={can} phone={caller.phoneNumber} /></Section>
            </div>
            </FormFold>
            <Section n="4" title="When to call">
              <Field label="Schedule (optional)" hint={can.ivrSchedule ? '5 minutes to 30 days from now. Leave empty to call now.' : null}>{can.ivrSchedule
                ? <DateTimePicker value={f.scheduleAt} onChange={(v) => set({ scheduleAt: v })} maxDays={30} testid="quick-schedule" />
                : <LockedNote text="Schedule calls from 5 minutes to 30 days ahead." feature="Scheduling Quick IVR calls" phone={caller.phoneNumber} testid="quick-schedule-locked" />}</Field>
              <ErrorNote error={error} testid="quick-call-error" />
              {result && <div className="civr-card p-4 text-sm" data-testid="quick-call-result">{result.message || (result.scheduled ? `Scheduled ${result.scheduled} call(s).` : `Started ${result.started} call(s).`)}</div>}
              {result?.mode === 'otp' && (result.results || []).filter(r => r.callControlId).map((r, i) => <OtpLive key={r.callControlId} ccid={r.callControlId} testid={`quick-otp-live-${i}`} />)}
              {!funds.enough && <ShortNote balance={funds.balance} short={funds.short} testid="quick-call-short" />}
              <button className="civr-btn civr-btn-primary" disabled={busy || !funds.enough} data-testid="quick-call-submit-button">{busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <PhoneOutgoing className="w-4 h-4" />}{scheduleAt ? 'Schedule call' : 'Place call'}</button>
            </Section>
          </form>
          <div className="space-y-4">
            <Presets stamp={stamp} onLoad={loadPreset} locked={!can.ivrPresets} phone={caller.phoneNumber} current={() => ({ ...toBody({ ...f, scheduleAt: '' }, caller.phoneNumber), targets: undefined, ui: { ...f, targets: '', scheduleAt: '' } })} />
            <ScheduledCalls stamp={stamp} />
            <RecentCalls callers={numbers} stamp={stamp} onDone={() => setStamp(s => s + 1)} />
            <MenuStats />
          </div>
        </div>
      )}
    </div>
  );
}
