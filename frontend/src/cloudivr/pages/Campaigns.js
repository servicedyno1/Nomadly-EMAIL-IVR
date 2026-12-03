import React, { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import { Megaphone, Plus, Loader2, Calculator, FileUp, ChevronRight, Pause, Play, Contact, Repeat, Radio, Check } from 'lucide-react';
import { TextCountryFix } from '../CountryFix';
import { api, useApi, when, money } from '../api';
import { PageHeader, Field, SkeletonRows, SkeletonPage, Empty, AudioSelect, KeyPicker, Toggle, ErrorNote, statusPill, BackupsField, SeePricing } from '../ui';
import { useCallerNumbers } from './QuickCall';
import { CampaignUpgradeNudge } from './campaign/UpgradeNudge';
import { DateTimePicker } from '../DateTimePicker';
import { cp } from '../paths';
import { usePrivacy } from '../privacy';
import { MenuBuilder, menuToApi } from './quick/MenuBuilder';
import { Recipes, FallbackRow, needsRecipientEmail } from './quick/CallRows';
import { TestCall } from './campaign/TestCall';
import { ScriptBox, fillScript, placeholdersOf } from './quick/ScriptBox';
import { useVoices } from '../VoiceMaker';
import { CampaignKind } from './ai/AiCampaignFields';
import { AiAssist, AgentPanel, AiLoading, useAiSetup, draftOf, agentChanged, agentBody, NEW_AGENT } from './campaign/AiSetup';
import { useSearch, SearchBox, NoMatches } from '../search';
import { useUnsaved, UnsavedPill } from '../guard';
import { TrialLink } from './dashboard/Banners';
import { useShell } from '../Shell';
import { showUpgrade } from '../Upgrade';
import { planFor } from '../PlanFeatures';
import { LeadCheck } from '../LeadCheck';
import { ShowAsSelect, RotateCallerIds } from '../CallerIdPick';
import { useBalance, ShortNote } from '../WalletPay';
import { VoicemailScript } from './VoicemailScript';
import { Assist } from '../Assist';
import { FormFold, emilyEvent, missingFields } from '../Emily';
import { OutboundFlow } from './number/IvrFlow';

const CAMPAIGN_LABELS = { name: 'Name', script: 'Script', mode: 'Key press action', transferNumber: 'Transfer to', transferBackups: 'Backups', activeKeys: 'Keys', stopKey: 'Stop-calls key', menu: 'Key menu', noPress: 'If they press nothing', onVoicemail: 'If voicemail answers', concurrency: 'Calls at once', holdMusic: 'Hold music', repeat: 'Repeat', dailyLimit: 'Daily limit' };
const CAMPAIGN_EXAMPLES = ['Remind my patients about their appointment tomorrow, press 1 to reach the front desk', 'Announce our weekend sale, press 1 to talk to sales at +14155550100', 'Call every Monday, max 200 calls a day'];

function CampaignAssist({ f, setF, script, setScript }) {
  const current = { name: f.name, script: script?.text || '', mode: f.mode, transferNumber: f.transferNumber, transferBackups: f.transferBackups, activeKeys: f.activeKeys, stopKey: f.stopKey || '', menu: f.menu, noPress: f.noPress, onVoicemail: f.onVoicemail, concurrency: f.concurrency, holdMusic: f.holdMusic, repeat: f.repeat, dailyLimit: f.dailyLimit };
  const apply = ({ script: s, ...p }) => {
    if (s !== undefined) setScript(s ? (x) => ({ values: {}, ...(x || {}), templateKey: '', text: s }) : null);
    setF(x => ({ ...x, ...p, ...(s ? { audioId: '' } : {}) }));
  };
  const ed = useApi('/email-domain');
  return <div className="lg:col-span-2"><Assist screen="campaign" context={{ emailDomain: !!ed.data?.sending }} title="Plan this campaign by chatting" hello="Tell me who you’re calling and why — I’ll write the message and set what happens when they press a key." examples={CAMPAIGN_EXAMPLES} current={current} onApply={apply} labels={CAMPAIGN_LABELS} saveLabel="Save campaign" testid="campaign-assist" /></div>;
}

const pct = (c) => (c.stats?.total ? Math.round(((c.stats.completed || 0) / c.stats.total) * 100) : 0);

// Pause / Resume right on the row (Cancel stays on the detail page — it needs a confirmation).
function RowAction({ c, i, onChange }) {
  const [busy, setBusy] = useState(false);
  const action = c.status === 'running' ? 'pause' : c.status === 'paused' ? 'resume' : c.status === 'series_ready' ? 'start' : null;
  if (!action) return null;
  const run = async (e) => {
    e.preventDefault(); e.stopPropagation(); setBusy(true);
    try {
      const d = await api(`/campaigns/${c.id}/${action}`, { method: 'POST' });
      if (d.dryRun) toast.message(d.message); else toast.success(action === 'pause' ? 'Campaign paused' : action === 'start' ? `Part ${c.part} started` : 'Campaign resumed');
      if (d.campaign) onChange(d.campaign); else if (action === 'start') onChange({ ...c, status: 'running' });
    } catch (err) { toast.error(err.message); } finally { setBusy(false); }
  };
  const Icon = action === 'pause' ? Pause : Play;
  return <button type="button" className={`civr-btn civr-btn-sm relative z-10 ${action === 'resume' ? 'civr-btn-primary' : 'civr-btn-ghost'}`} disabled={busy} onClick={run} data-testid={`campaign-row-${i}-${action}`}>{busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Icon className="w-4 h-4" />}{action === 'pause' ? 'Pause' : action === 'start' ? (c.payPerPart ? `Start & pay part ${c.part}` : `Start part ${c.part}`) : 'Resume'}</button>;
}

function CampaignRow({ c, i, pv, onChange }) {
  const live = ['running', 'paused', 'scheduled', 'created'].includes(c.status);
  return (
    <div className="civr-card relative px-4 py-3.5 sm:px-5" data-testid={`campaign-row-${i}`}>
      <Link to={cp(`/app/campaigns/${c.id}`)} className="absolute inset-0" aria-label={`Open campaign ${c.name || c.audioName || ''}`} data-testid={`campaign-row-${i}-link`} />
      <div className="flex flex-wrap md:flex-nowrap items-center gap-x-3 gap-y-2">
        <div className="basis-full md:basis-auto md:flex-1 min-w-0"><div className="font-semibold truncate" data-testid={`campaign-row-${i}-name`}>{c.name || c.audioName || 'Campaign'}</div><div className="text-xs text-[#a1a1aa] font-mono">{pv.phone(c.callerId)} · {when(c.createdAt)}</div></div>
        <div className="font-mono text-sm text-[#d4d4d8]" data-testid={`campaign-row-${i}-progress-text`}>{c.stats?.completed || 0}/{c.stats?.total || 0} called</div>
        {c.voicemailAudioName && c.startedAt && <span className={`civr-pill ${c.stats?.voicemailLeft ? '!bg-[#22c55e]/15 civr-vm-green !border-[#22c55e]/40' : ''}`} data-testid={`campaign-row-${i}-voicemail-left`}>{c.stats?.voicemailLeft === 1 ? '📩 1 voicemail left' : `📩 ${c.stats?.voicemailLeft || 0} voicemails left`}</span>}
        {c.repeat && <span className="civr-pill civr-pill-on" data-testid={`campaign-row-${i}-repeat`}><Repeat className="w-3 h-3" />{c.repeat === 'weekly' ? 'weekly' : 'daily'}{c.runNumber > 1 ? ` · run ${c.runNumber}` : ''}</span>}
        {c.waitingForDailyLimit && c.status === 'running' && <span className="civr-pill civr-pill-warn" data-testid={`campaign-row-${i}-daily-limit`}>daily limit reached</span>}
        {c.splitId && <span className="civr-pill" data-testid={`campaign-row-${i}-part`}>{`Part ${c.part} of ${c.parts}${c.payPerPart ? ' · pay per part' : ''}`}</span>}
        {c.trimmedFrom && <span className="civr-pill" data-testid={`campaign-row-${i}-trimmed`}>{`first 500 of ${c.trimmedFrom.toLocaleString()}`}</span>}
        <span className={statusPill(c.status)} data-testid={`campaign-row-${i}-status`}>{c.status === 'series_waiting' ? `waits for part ${c.part - 1}` : c.status === 'series_ready' ? 'ready to start' : c.status}</span>
        {c.dryRun && <span className="civr-pill civr-pill-warn">preview</span>}
        <RowAction c={c} i={i} onChange={onChange} />
        <ChevronRight className="w-4 h-4 text-[#a1a1aa] hidden md:block" />
      </div>
      {live && (
        <div className="mt-4 h-1.5 rounded-full bg-[#262626] overflow-hidden" role="progressbar" aria-valuenow={pct(c)} aria-valuemin={0} aria-valuemax={100} aria-label="Calls made" data-testid={`campaign-row-${i}-progress`}>
          <div className={`h-full rounded-full transition-[width] duration-700 ${c.status === 'running' ? 'bg-[#6366f1]' : 'bg-[#52525b]'}`} style={{ width: `${pct(c)}%` }} />
        </div>
      )}
    </div>
  );
}

export function Campaigns() {
  const { data, loading, error, reload, setData } = useApi('/campaigns');
  const pv = usePrivacy();
  const list = data?.campaigns || [];
  const s = useSearch(list, c => [c.name || '', c.audioName || 'Campaign', c.callerId, c.status, c.mode === 'ai' ? 'AI conversation' : '']);
  const onChange = (c) => setData(x => ({ ...x, campaigns: (x?.campaigns || []).map(k => (k.id === c.id ? c : k)) }));
  // Live numbers while something is dialing.
  const running = list.some(c => c.status === 'running');
  useEffect(() => { if (!running) return undefined; const t = setInterval(reload, 8000); return () => clearInterval(t); }, [running, reload]);
  return (
    <div data-testid="campaigns-page">
      <PageHeader label="Make calls · IVR" title="Bulk campaigns" sub="Call a whole list with one message and see who answered." testid="campaigns-header">
        {running && <Link to={cp('/app/live')} className="civr-btn civr-btn-ghost" data-testid="campaigns-live-button"><Radio className="w-4 h-4 text-[#34d399]" />Watch live</Link>}
        <Link to={cp('/app/campaigns/new')} className="civr-btn civr-btn-primary" data-testid="campaigns-new-button"><Plus className="w-4 h-4" />New campaign</Link>
      </PageHeader>
      <ErrorNote error={error} onRetry={reload} className="mb-4" />
      {error && !data ? null : loading && !data ? <SkeletonRows rows={3} /> : !list.length ? (
        <Empty icon={Megaphone} title="No campaigns yet" sub="Paste your numbers, pick a message and go. You see every answer and key press live." testid="campaigns-empty">
          <Link to={cp('/app/campaigns/new')} className="civr-btn civr-btn-primary" data-testid="campaigns-empty-create-button"><Plus className="w-4 h-4" />Create your first campaign</Link>
        </Empty>
      ) : (
        <div className="flex flex-col gap-4">
          <SearchBox s={s} placeholder="Search campaigns" testid="campaigns-search" className="max-w-md" />
          <NoMatches s={s} testid="campaigns-no-matches" />
          {s.list.length > 0 && <div className="civr-list" data-testid="campaigns-list">{s.list.map((c, i) => <CampaignRow key={c.id} c={c} i={i} pv={pv} onChange={onChange} />)}</div>}
        </div>
      )}
    </div>
  );
}

const SourcePill = ({ on, onClick, children, testid }) => <button type="button" onClick={onClick} aria-pressed={on} className={`civr-pill cursor-pointer !normal-case !tracking-normal !text-sm h-9 ${on ? 'civr-pill-on' : ''}`} data-testid={testid}>{children}</button>;

// Excel / CSV / TXT → "number,name" lines; the server finds the phone and name columns.
function LoadFile({ onChange }) {
  const ref = useRef(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const load = async (e) => {
    const file = e.target.files?.[0]; e.target.value = ''; if (!file) return;
    setBusy(true); setNote('');
    try {
      const form = new FormData(); form.append('file', file);
      const d = await api('/contacts/leads-file', { method: 'POST', form });
      if (!d.count && !d.noCode) { toast.error(d.errors[0] || 'No phone numbers found in that file.'); return; }
      onChange(d.text);
      const cols = d.columns?.phone ? ` · phone from “${d.columns.phone}”${d.columns.name ? `, names from “${d.columns.name}”` : ''}` : '';
      setNote(`${d.count === 1 ? '1 number' : `${d.count} numbers`} loaded${cols}${d.noCode ? ` · ${d.noCode} without a country code` : ''}${d.errors.length === 1 ? ' · 1 row without a valid number skipped' : d.errors.length ? ` · ${d.errors.length} rows without a valid number skipped` : ''}`);
    } catch (err) { toast.error(err.message); } finally { setBusy(false); }
  };
  return (
    <div className="mt-2">
      <input ref={ref} type="file" accept=".xlsx,.xlsm,.csv,.tsv,.txt,text/plain,text/csv" className="hidden" onChange={load} data-testid="campaign-leads-file-input" />
      <button type="button" className="civr-btn civr-btn-ghost civr-btn-sm" disabled={busy} onClick={() => ref.current?.click()} data-testid="campaign-leads-file-button">{busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileUp className="w-4 h-4" />}Load Excel / CSV / TXT</button>
      {note && <div className="text-xs text-[#a5b4fc] mt-2" data-testid="campaign-leads-file-note">{note}</div>}
    </div>
  );
}

function SavedList({ value, onChange }) {
  const { data, loading } = useApi('/contacts/lists');
  const lists = (data?.lists || []).filter(l => l.count > 0);
  if (loading && !data) return <div className="text-sm text-[#a1a1aa]">Loading your lists…</div>;
  if (!lists.length) return <div className="rounded-xl border border-[#262626] p-4 text-sm text-[#a1a1aa]" data-testid="campaign-no-lists">No saved contact lists yet. <Link to={cp('/app/contacts')} className="text-[#818cf8]" data-testid="campaign-contacts-link">Upload contacts</Link> to call a saved list.</div>;
  const cur = lists.find(l => l.id === value);
  return (
    <Field label="Contact list" hint={cur && cur.count > 500 ? 'Campaigns can call up to 500 numbers — split this list first.' : 'Everyone in the list is called, up to 500 numbers per campaign.'}>
      <select className="civr-input" value={value} onChange={e => onChange(e.target.value)} data-testid="campaign-list-select">
        <option value="">Pick a list…</option>
        {lists.map(l => <option key={l.id} value={l.id}>{`${l.name} · ${l.count} contacts`}</option>)}
      </select>
    </Field>
  );
}

const VM_OPTS = [['main', 'Leave my message', 'Waits for the beep, then leaves the message above.'], ['script', 'Write a voicemail script', 'A shorter message, turned into audio in one tap.'], ['other', 'Leave a different clip', 'Pick another recording to leave in the mailbox.'], ['hangup', 'Hang up', 'Ends the call — nothing is left.']];
function VoicemailChoice({ mode, onMode, children }) {
  return (
    <Field label="When voicemail answers" hint="Answered → they hear your message · Voicemail → what you pick here · No answer → marked “no answer”. Calls end just before 1 minute unless connected to you; a voicemail message that has started always plays to the end.">
      <div className="grid sm:grid-cols-2 xl:grid-cols-4 gap-2" role="radiogroup" aria-label="When voicemail answers" data-testid="campaign-voicemail-choice">
        {VM_OPTS.map(([v, label, sub]) => (
          <button key={v} type="button" role="radio" aria-checked={mode === v} onClick={() => onMode(v)} data-testid={`campaign-voicemail-${v}`}
            className={`text-left rounded-xl border px-3 py-2.5 transition-colors ${mode === v ? 'border-[var(--civr-accent,#22c55e)] bg-[#22c55e]/10' : 'border-[#262626] hover:border-[#3f3f46]'}`}>
            <div className="text-sm font-medium">{label}{v === 'main' && <span className="ml-1.5 text-[10px] uppercase tracking-wide font-semibold civr-vm-green">Recommended</span>}</div>
            <div className="text-xs text-[#a1a1aa] mt-0.5">{sub}</div>
          </button>
        ))}
      </div>
      {children && <div className="mt-2">{children}</div>}
    </Field>
  );
}

const MAX_LEADS = 500;
const MAX_SPLIT = 5000;
const MAX_UPLOAD = 50000;
// Unique numbers — the server drops repeats, so the split plan counts each number once.
const uniqCount = (text) => new Set(text.split('\n').map(l => l.replace(/\D/g, '')).filter(d => d.length >= 7)).size;
// Over 500 numbers: all parts (auto or ask), pay per part, or the first 500 only. Over 5,000: only the last two.
const SPLIT_MODES = [
  ['auto', 'All parts — start each one automatically', 'Wallet must cover every part now.'],
  ['ask', 'All parts — ask me before each one', 'Wallet must cover every part now.'],
  ['part', 'First 500 now, keep the rest for later', 'Wallet covers part 1 only. You start (and pay for) each next part yourself, or drop it.'],
  ['first', 'Only the first 500 — drop the rest', 'Wallet covers 500 numbers. The other numbers are not saved or called.'],
];
function SplitNote({ n, mode, onMode }) {
  const huge = n > MAX_SPLIT, modes = huge ? SPLIT_MODES.slice(2) : SPLIT_MODES;
  useEffect(() => { if (huge && !['part', 'first'].includes(mode)) onMode('part'); }, [huge, mode, onMode]);
  if (!n || n <= MAX_LEADS || n > MAX_UPLOAD) return null;
  const kept = Math.min(n, MAX_SPLIT), parts = Math.ceil(kept / MAX_LEADS), last = kept - (parts - 1) * MAX_LEADS;
  const detail = mode === 'first' ? `The first 500 in your list order are called. The other ${(n - MAX_LEADS).toLocaleString()} are dropped.`
    : `${parts - 1 === 1 ? 'Part 1' : `Parts 1–${parts - 1}`}: 500 numbers each · Part ${parts}: ${last}. Only one part calls at a time, with the same message and settings.${huge ? ` Up to ${MAX_SPLIT.toLocaleString()} numbers can be kept as parts — the last ${(n - MAX_SPLIT).toLocaleString()} are dropped.` : ''}`;
  return (
    <div className="civr-card p-4 !border-[var(--c-accent)]/40" data-testid="campaign-split-note">
      <div className="font-semibold text-sm" data-testid="campaign-split-summary">{mode === 'first' ? `${n.toLocaleString()} numbers → only the first 500 are called` : `${n.toLocaleString()} numbers → ${parts} parts, called one after another`}</div>
      <div className="text-xs text-[#a1a1aa] mt-1" data-testid="campaign-split-detail">{detail}</div>
      <div className="grid sm:grid-cols-2 gap-2 mt-3" role="radiogroup" aria-label="How to run this list">
        {modes.map(([k, label, sub]) => (
          <button key={k} type="button" role="radio" aria-checked={mode === k} onClick={() => onMode(k)} className={`text-left rounded-xl border-2 p-3 transition-colors ${mode === k ? 'border-[var(--c-accent)] bg-[var(--c-accent)]/20' : 'border-[#71717a]/40 hover:border-[#71717a]'}`} data-testid={`campaign-split-${k}`}>
            <div className="text-sm font-medium flex items-start gap-2"><span className={`mt-0.5 w-4 h-4 shrink-0 rounded-full border-2 flex items-center justify-center ${mode === k ? 'border-[var(--c-accent)] bg-[var(--c-accent)]' : 'border-[#71717a]'}`}>{mode === k && <Check className="w-3 h-3 text-white" />}</span>{label}</div><div className="text-xs text-[#a1a1aa] mt-0.5 pl-6">{sub}</div>
          </button>
        ))}
      </div>
    </div>
  );
}
function LeadCount({ text, onChange }) {
  const n = uniqCount(text);
  if (!n) return null;
  return (<>
    <div className={`text-xs mt-1 ${n > MAX_UPLOAD ? 'text-[#f87171]' : 'text-[#a1a1aa]'}`} data-testid="campaign-leads-count">{n > MAX_UPLOAD ? `${n.toLocaleString()} numbers — up to ${MAX_UPLOAD.toLocaleString()} per list. Use a smaller list.` : n > MAX_LEADS ? `${n.toLocaleString()} numbers` : `${n} of ${MAX_LEADS} numbers`}</div>
    <TextCountryFix text={text} onChange={onChange} testid="campaign-leads-nocc" />
  </>);
}

function LeadsField({ value, onChange, source, onSource, listId, onList }) {
  return (
    <div className="space-y-3">
      <div className="text-[13px] font-medium text-[#d4d4d8]">Who to call</div>
      <div className="flex flex-wrap gap-2">
        <SourcePill on={source !== 'list'} onClick={() => onSource('numbers')} testid="campaign-source-numbers">Type or upload numbers</SourcePill>
        <SourcePill on={source === 'list'} onClick={() => onSource('list')} testid="campaign-source-list"><Contact className="w-3.5 h-3.5" />Saved contact list</SourcePill>
      </div>
      {source === 'list' ? <SavedList value={listId} onChange={onList} /> : (
        <div>
          <Field label="Numbers to call" hint="One per line with country code. Optional name and email after commas: +14155550100,Jane,jane@example.com. Lists over 500 run as parts of 500, one after another (up to 5,000), or you can call just the first 500 (lists up to 50,000). Or load an Excel (.xlsx), .csv or .txt file — we find the phone and name columns.">
            <textarea rows={7} className="civr-input font-mono text-xs" value={value} onChange={e => onChange(e.target.value)} placeholder={'+14155550100,Jane\n+14155550101'} data-testid="campaign-leads-input" />
          </Field>
          <LeadCount text={value} onChange={onChange} />
          <LoadFile onChange={onChange} />
        </div>
      )}
    </div>
  );
}

function Estimate({ est }) {
  const funds = useBalance(est ? Math.max(est.minWallet || 0, est.estimate?.total || 0) : 0, false);
  if (!est) return null;
  return (
    <div className="civr-card p-4 text-sm space-y-1" data-testid="campaign-estimate">
      <div><span className="font-mono text-lg">{est.count}</span> valid numbers (max {est.max}) · about <span className="font-mono">{money(est.estimate.total)}</span> for 1 minute each</div>
      <div className="text-xs text-[#a1a1aa]">Wallet needs at least {money(est.minWallet)} to start. <SeePricing testid="campaign-estimate-see-pricing" /></div>
      {!funds.enough && <ShortNote balance={funds.balance} short={funds.short} testid="campaign-estimate-short" />}
      {est.actions?.lines?.length > 0 && <ul className="text-xs text-[#a1a1aa] list-disc pl-4" data-testid="campaign-estimate-actions">{est.actions.lines.map(l => <li key={l}>{l}</li>)}</ul>}
      {est.actions?.needsEmail && <div className={`text-xs ${est.actions.withEmail < est.count ? 'text-[#fbbf24]' : 'text-[#34d399]'}`} data-testid="campaign-estimate-emails">{`${est.actions.withEmail} of ${est.count} numbers have an email for your “Email them” key.`}</div>}
      {est.estimate.blockedLine && <div className="text-xs text-[#fbbf24]">{est.estimate.blockedLine.replace(/^\W+/, '')}</div>}
      {est.errors?.length > 0 && <div className="text-xs text-[#fb7185]" data-testid="campaign-estimate-errors">{est.fromList ? `${est.badCount} number(s) will be skipped` : `${est.errors.length} number(s) to fix before starting`}: {est.errors.slice(0, 3).join(' · ')}</div>}
    </div>
  );
}

const TZ = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

// Repeat every day / week + daily call limit.
function RunPlanFields({ f, set }) {
  return (
    <>
      <Field label="Repeat" hint={f.repeat ? 'Calls the same numbers again at the same time. A new run starts only after the previous one has finished.' : 'Run once, or call the same list again every day or every week.'}>
        <select className="civr-input" value={f.repeat} onChange={set('repeat')} data-testid="campaign-repeat-select">
          <option value="">Don’t repeat</option><option value="daily">Every day</option><option value="weekly">Every week</option>
        </select>
      </Field>
      <Field label="Daily call limit (optional)" hint="Stops dialing for the day after this many calls and carries on after midnight your time. Leave empty for no limit.">
        <input type="number" min={1} max={10000} className="civr-input" value={f.dailyLimit} onChange={set('dailyLimit')} placeholder="No limit" data-testid="campaign-daily-limit-input" />
      </Field>
    </>
  );
}

export function CampaignNew() {
  const nav = useNavigate();
  const [params] = useSearchParams();
  const [kind, setKind] = useState(() => (params.get('kind') === 'ai' ? 'ai' : 'audio'));
  const { numbers, all, loading, reload: reloadNums } = useCallerNumbers(kind === 'ai' ? 'aiCampaigns' : 'bulkCall');
  const { catalog } = useShell();
  const aiLocked = !all.some(n => n.status === 'active' && n.access?.aiCampaigns);
  const { data: au, reload: reloadAudio } = useApi('/audio');
  // Contacts → "Start a campaign" opens this page with ?list=<id>.
  const [f, setF] = useState(() => ({ name: '', callerId: params.get('callerId') || '', showAs: '', audioId: '', voicemailAudioId: '', vmMode: 'main', leads: '', source: params.get('list') ? 'list' : 'numbers', listId: params.get('list') || '', mode: 'report_only', transferNumber: '', transferBackups: '', activeKeys: ['1'], menu: [], concurrency: 20, scheduledFor: '', holdMusic: false, agentId: '', repeat: '', dailyLimit: '', noPress: null, onVoicemail: null }));
  const [script, setScript] = useState(null);
  const [vmScript, setVmScript] = useState({ text: '' });
  const [madeTexts, setMadeTexts] = useState({}); // audioId → script text, so the voicemail can start from it after the voice is made
  const [est, setEst] = useState(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState(null);
  const u = useUnsaved({ f, kind, script });
  const voiceDef = useVoices().def;
  const [agentDraft, setAgentDraft] = useState(() => draftOf(NEW_AGENT));
  const ai = useAiSetup(kind === 'ai', f, setF, setAgentDraft);
  const set = (k) => (v) => setF({ ...f, [k]: v?.target ? v.target.value : v });
  if (loading) return <SkeletonPage cards={2} rows={0} />;
  if (!numbers.length) return (
    <div data-testid="campaign-new-page">
      <PageHeader label="Make calls" title="New campaign" testid="campaign-new-header" />
      <CampaignKind value={kind} onChange={setKind} aiLocked={aiLocked} />
      <Empty icon={Megaphone} title={kind === 'ai' ? 'No number can run AI conversation campaigns' : 'No number can run campaigns'} sub={kind === 'ai' ? 'AI conversation campaigns need an active number on the Pro plan or higher.' : 'Bulk IVR needs an active number on the Pro plan or higher.'} testid="campaign-new-empty">
        {all.some(n => n.status === 'active') ? <div className="mt-6 w-full"><CampaignUpgradeNudge numbers={all} need={planFor(catalog?.plans, kind === 'ai' ? 'aiCampaigns' : 'bulkCall')?.id || 'business'} feature={kind === 'ai' ? 'AI conversation campaigns' : 'Calling campaigns'} onDone={reloadNums} /><button type="button" onClick={() => showUpgrade({ feature: kind === 'ai' ? 'AI conversation campaigns' : 'Bulk IVR campaigns', need: planFor(catalog?.plans, kind === 'ai' ? 'aiAgent' : 'bulkCall')?.id || 'business' })} className="civr-btn civr-btn-ghost civr-btn-sm mt-3" data-testid="campaign-new-empty-action">See what you get</button></div>
          : <Link to={cp('/app/buy?purpose=voice')} className="civr-btn civr-btn-primary" data-testid="campaign-new-empty-action">Get a Business Line</Link>}
        {kind !== 'ai' && <TrialLink testid="campaign-new-trial-link" />}
      </Empty>
    </div>
  );
  const callerId = numbers.some(n => n.phoneNumber === f.callerId) ? f.callerId : numbers[0].phoneNumber;
  const isAi = kind === 'ai';

  const fromList = f.source === 'list';
  const audience = fromList ? { listId: f.listId, leads: '' } : { listId: undefined, leads: f.leads };
  const keyRows = { menu: f.mode === 'menu' ? menuToApi(f.menu) : undefined, noPress: f.noPress || undefined, onVoicemail: f.onVoicemail || undefined };
  const estimate = async () => { setBusy('est'); try { setEst(await api('/campaigns/estimate', { method: 'POST', body: { ...audience, ...keyRows } })); } catch (e) { toast.error(e.message); } finally { setBusy(''); } };
  // A written script whose "Make AI voice" was never pressed: make the voice now so Save just works.
  const scriptAudio = async (check) => {
    const text = fillScript(script.text, script.values).trim();
    const left = placeholdersOf(text);
    if (left.length) throw new Error(`Fill in ${left.map(n => `[${n}]`).join(', ')} in your script first.`);
    if (text.length < 3) throw new Error('Pick a message from your audio library, or write a script for the AI voice to read.');
    await check();
    setBusy('voice');
    const d = await api('/audio/tts', { method: 'POST', body: { text, voice: script.voice || voiceDef.voice, speed: script.speed || voiceDef.speed, name: f.name.trim() || (script.templateName ? `${script.templateName} · ${text.slice(0, 24)}…` : text.slice(0, 40)) } });
    reloadAudio(); setMadeTexts(m => ({ ...m, [d.audio.id]: text })); setF(x => ({ ...x, audioId: d.audio.id })); setScript(null);
    setBusy('create');
    return d.audio.id;
  };
  // Saves the AI agent on its own (new, or edits to a saved one) and returns its id — for Save campaign and test calls.
  const saveAgent = async () => {
    if (f.agentId === 'new') {
      const d = await api('/ai-agents', { method: 'POST', body: agentBody(agentDraft) });
      setF(x => ({ ...x, agentId: d.agent.id })); setAgentDraft(draftOf(d.agent)); ai.reload();
      return d.agent.id;
    }
    if (agentChanged(agentDraft)) {
      const d = await api(`/ai-agents/${f.agentId}`, { method: 'PUT', body: { ...ai.agents.find(a => a.id === f.agentId), ...agentBody(agentDraft) } });
      setAgentDraft(draftOf(d.agent)); ai.reload();
    }
    return f.agentId;
  };
  const testAgent = () => (missingFields('aicampaign', [[!!String(agentDraft.name || '').trim(), 'a name for the AI agent', 'aicampaign-agent-name-input'], [String(agentDraft.goal || '').trim().length >= 10, 'what the agent does on each call', 'aicampaign-agent-goal-input']]) || saveAgent);
  const create = async (e) => {
    e.preventDefault(); setError(null);
    const miss = missingFields(isAi ? 'aicampaign' : 'campaign', [
      ...(isAi ? [[!!String(agentDraft.name || '').trim(), 'a name for the AI agent', 'aicampaign-agent-name-input'], [String(agentDraft.goal || '').trim().length >= 10, 'what the agent does on each call', 'aicampaign-agent-goal-input']] : []),
      [fromList ? !!f.listId : !!f.leads.trim(), fromList ? 'the contact list to call' : 'the numbers to call', fromList ? 'campaign-list-select' : 'campaign-leads-input'],
      ...(isAi ? [] : [[!!f.audioId || !!String(script?.text || '').trim(), 'the message they hear', script ? 'campaign-script-text' : 'campaign-audio-select'],
        [f.mode !== 'transfer' || !!f.transferNumber.trim(), 'the number to transfer to', 'campaign-transfer-input'],
        [f.mode !== 'menu' || (f.menu || []).length > 0, 'at least one menu key', 'campaign-menu']]),
    ]);
    if (miss) { setError(miss); toast.error(miss.message); return; }
    setBusy('create');
    try {
      if (!isAi && f.vmMode === 'script' && !vmScript.audioId) throw new Error('Create the voicemail audio first, or pick another option.');
      if (!isAi && f.vmMode === 'other' && !f.voicemailAudioId) throw new Error('Pick the clip to leave on voicemail, or choose “Leave my message”.');
      const scheduledFor = f.scheduledFor ? new Date(f.scheduledFor).toISOString() : null;
      const agentId = isAi ? await saveAgent() : f.agentId;
      const plan = { repeat: f.repeat || null, dailyLimit: f.dailyLimit === '' ? null : Number(f.dailyLimit), tz: TZ };
      const base = { ...f, stopKey: f.mode === 'menu' ? undefined : (f.stopKey || undefined), ...audience, source: undefined, callerId, callerIds: f.callerIds?.length ? f.callerIds : undefined, showAs: f.showAs || undefined, ...keyRows, scheduledFor, ...plan };
      const audioId = !isAi && !f.audioId && script ? await scriptAudio(() => api('/campaigns', { method: 'POST', body: { ...base, validateOnly: true, audioPending: true } })) : f.audioId;
      const body = isAi ? { mode: 'ai', name: f.name, agentId, callerId, callerIds: f.callerIds?.length ? f.callerIds : undefined, showAs: f.showAs || undefined, ...audience, concurrency: f.concurrency, scheduledFor, ...plan }
        : { ...base, vmMode: undefined, audioId, voicemailAudioId: f.vmMode === 'main' ? audioId : f.vmMode === 'other' ? f.voicemailAudioId : f.vmMode === 'script' ? vmScript.audioId : '' };
      const d = await api('/campaigns', { method: 'POST', body });
      toast.success(d.skipped ? `Campaign saved · ${d.skipped} line(s) skipped` : 'Campaign saved');
      if (scheduledFor) toast.message('Scheduled — we’ll notify you in Inbox when calling starts and when it finishes.');
      if (d.doNotCall) toast.message(`${d.doNotCall} number(s) are on your do-not-call list and will be skipped`);
      u.reset();
      nav(cp(`/app/campaigns/${d.campaign.id}`));
    } catch (err) { setError(err); emilyEvent('applied', isAi ? 'aicampaign' : 'campaign'); } finally { setBusy(''); }
  };

  return (
    <div data-testid="campaign-new-page">
      <PageHeader label="Make calls" title="New campaign" testid="campaign-new-header" />
      <CampaignKind value={kind} onChange={setKind} aiLocked={aiLocked} />
      <form onSubmit={create} className="grid lg:grid-cols-2 gap-4" {...u.bind}>
        {isAi ? <div className="lg:col-span-2">{ai.ready ? <AiAssist f={f} setF={setF} draft={agentDraft} setDraft={setAgentDraft} agents={ai.agents} numbers={numbers} lists={ai.lists} /> : <AiLoading />}</div> : <CampaignAssist f={f} setF={setF} script={script} setScript={setScript} />}
        {!isAi && <div className="lg:col-span-2"><OutboundFlow kind="campaign" testid="campaign-flow" readyLabel="Ready to save" config={{ name: f.name, script: script?.text || '', mode: f.mode, transferNumber: f.transferNumber, activeKeys: f.activeKeys, stopKey: f.stopKey || '', menu: f.menu, holdMusic: f.holdMusic }} context={{ hasAudio: !!f.audioId, ...(est ? { contacts: est.count } : {}) }} /></div>}
        <div className="lg:col-span-2">
        <FormFold key={kind} screen={isAi ? 'aicampaign' : 'campaign'} open={!!(f.listId || f.leads)} label={isAi ? 'Fill in the campaign yourself: the AI agent, who to call and when' : 'Fill in the campaign yourself: who to call, message, keys and schedule'} testid="campaign-fold">
        <div className="grid lg:grid-cols-2 gap-4">
        <div className="civr-card p-6 space-y-6">
          <Field label="Campaign name (optional)" hint="Shown in your campaign list and reports. Leave empty to use the message name."><input className="civr-input" maxLength={80} value={f.name} onChange={set('name')} placeholder="e.g. June follow-ups" data-testid="campaign-name-input" /></Field>
          <Field label="Caller ID"><select className="civr-input font-mono" value={callerId} onChange={set('callerId')} data-testid="campaign-caller-select">{numbers.map(n => <option key={n.phoneNumber} value={n.phoneNumber}>{n.phoneNumber}</option>)}</select></Field>
          <ShowAsSelect value={f.showAs} onChange={set('showAs')} from={callerId} testid="campaign-show-as-select" />
          <RotateCallerIds numbers={numbers} primary={callerId} value={f.callerIds || []} onChange={(v) => setF(x => ({ ...x, callerIds: v }))} />
          {isAi ? (ai.ready ? <AgentPanel agentId={f.agentId || 'new'} onAgent={ai.onAgent} draft={agentDraft} setDraft={setAgentDraft} agents={ai.agents} voices={ai.voices} callerId={callerId} onTest={testAgent} /> : <AiLoading />) : <>
          <Field label="Message"><AudioSelect value={f.audioId} onChange={set('audioId')} audios={au?.audios} by="id" onAdded={reloadAudio} testid="campaign-audio-select" /></Field>
          {script ? <div className="border border-[#262626] rounded-xl p-4"><ScriptBox value={script} onChange={setScript} onAudio={(a) => { reloadAudio(); setMadeTexts(m => ({ ...m, [a.id]: fillScript(script.text, script.values) })); setF(x => ({ ...x, audioId: a.id })); setScript(null); }} testid="campaign-script" /></div>
            : <button type="button" className="civr-btn civr-btn-ghost civr-btn-sm" onClick={() => setScript({ text: '', values: {} })} data-testid="campaign-write-script-button">Write a script with a template instead</button>}
          <VoicemailChoice mode={f.vmMode} onMode={(v) => { setError(null); set('vmMode')(v); }}>
            {f.vmMode === 'script' && <VoicemailScript value={vmScript} onChange={setVmScript} mainText={script ? fillScript(script.text, script.values) : madeTexts[f.audioId]}
              onMade={(a) => { reloadAudio(); setVmScript(x => ({ ...x, audioId: a.id, audioUrl: a.audioUrl })); }} madeName={`${f.name.trim() || 'Campaign'} · voicemail`} />}
            {f.vmMode === 'other' && <AudioSelect value={f.voicemailAudioId} onChange={set('voicemailAudioId')} audios={au?.audios} by="id" placeholder="Pick the clip to leave" onAdded={reloadAudio} compact testid="campaign-voicemail-audio-select" />}
          </VoicemailChoice>
          </>}
          <LeadsField value={f.leads} onChange={(v) => { set('leads')(v); setEst(null); }} source={f.source} onSource={(v) => { setF(x => ({ ...x, source: v })); setEst(null); }} listId={f.listId} onList={(v) => { setF(x => ({ ...x, listId: v })); setEst(null); }} />
          {!isAi && <SplitNote n={fromList ? est?.count : uniqCount(f.leads)} mode={f.splitMode || 'auto'} onMode={(v) => setF(x => ({ ...x, splitMode: v }))} />}
          {fromList ? (f.listId && <LeadCheck source={{ listId: f.listId }} testid="campaign-lead-check" />)
            : <LeadCheck numbers={f.leads} onClean={(keep, dead) => { const gone = new Set(dead.map(r => r.phone.replace(/\D/g, '').slice(-10))); set('leads')(f.leads.split('\n').filter(line => { const d = (line.split(/[,;\t]/)[0] || '').replace(/\D/g, ''); return !d || !gone.has(d.slice(-10)); }).join('\n')); setEst(null); toast.success(`${dead.length} dead number${dead.length === 1 ? '' : 's'} removed from this campaign`); }} testid="campaign-lead-check" />}
          <button type="button" className="civr-btn civr-btn-ghost civr-btn-sm" disabled={(fromList ? !f.listId : !f.leads.trim()) || busy === 'est'} onClick={estimate} data-testid="campaign-estimate-button">{busy === 'est' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Calculator className="w-4 h-4" />}Check numbers &amp; cost</button>
          <Estimate est={est} />
        </div>
        <div className="civr-card p-6 space-y-6 h-fit">
          {!isAi && <>
          <Field label="When someone presses a key">
            <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="When someone presses a key" data-testid="campaign-mode-select">{[['report_only', 'Just report it'], ['transfer', 'Transfer the call to me'], ['menu', 'Route each key: text, pay, email, fax…']].map(([m, l]) => <button key={m} type="button" role="radio" aria-checked={f.mode === m} onClick={() => setF(x => ({ ...x, mode: m }))} className={`civr-pill cursor-pointer !normal-case !tracking-normal !text-sm h-9 ${f.mode === m ? 'civr-pill-on' : ''}`} data-testid={`campaign-mode-${m}`}>{l}</button>)}</div>
          </Field>
          {f.mode !== 'menu' && <p className="text-xs text-[var(--c-muted)] -mt-3" data-testid="campaign-mode-hint">Want a key to text them, send a payment link, email, fax, alert you or stop calls? Choose <button type="button" className="underline font-medium" onClick={() => setF(x => ({ ...x, mode: 'menu' }))} data-testid="campaign-mode-hint-menu">Route each key</button>.</p>}
          {f.mode === 'transfer' && <Field label="Transfer to"><input className="civr-input font-mono" value={f.transferNumber} onChange={set('transferNumber')} placeholder="+14155550199" data-testid="campaign-transfer-input" /></Field>}
          {f.mode === 'transfer' && <BackupsField value={f.transferBackups} onChange={set('transferBackups')} testid="campaign-backups-input" />}
          {f.mode === 'menu' ? <div className="space-y-3"><Recipes testid="campaign-recipe" onPick={(rows, text) => { setF(x => ({ ...x, menu: rows })); if (script && !String(script.text || '').trim()) setScript({ ...script, text }); }} /><MenuBuilder value={f.menu} onChange={set('menu')} testid="campaign-menu" /></div> : <><Field label="Keys that count"><KeyPicker value={f.activeKeys} onChange={set('activeKeys')} testid="campaign-keys" /></Field><Field label="Stop-calls key" hint="If someone presses it, they go on your do-not-call list and are told they won't be called again."><select className="civr-input" value={f.stopKey || ''} onChange={e => setF(x => ({ ...x, stopKey: e.target.value }))} data-testid="campaign-stop-key"><option value="">None</option>{['9', '8', '7', '6', '5', '4', '3', '2', '1', '0'].filter(k => k === f.stopKey || !(f.activeKeys || []).map(String).includes(k)).map(k => <option key={k} value={k}>Key {k}</option>)}</select></Field></>}
          <div className="space-y-2" data-testid="campaign-rows">
            <FallbackRow kind="none" value={f.noPress} onChange={(v) => setF(x => ({ ...x, noPress: v }))} testid="campaign-no-press" />
            <FallbackRow kind="voicemail" value={f.onVoicemail} onChange={(v) => setF(x => ({ ...x, onVoicemail: v }))} testid="campaign-on-voicemail" />
            {needsRecipientEmail(f.mode === 'menu' ? f.menu : [], f.noPress, f.onVoicemail) && <p className="text-xs text-[#a5b4fc]" data-testid="campaign-email-hint">Emails to people use the Email column of your list or file (e.g. +14155550100,Jane,jane@example.com). People without an email are skipped and shown in results.</p>}
          </div>
          <TestCall body={() => ({ ...f, ...keyRows, callerId, stopKey: f.mode === 'menu' ? undefined : (f.stopKey || undefined) })} audioId={f.audioId} needsEmail={needsRecipientEmail(f.mode === 'menu' ? f.menu : [], f.noPress, f.onVoicemail)} />
          </>}
          <ConcurrencyField ids={f.callerIds?.length ? f.callerIds.length + 1 : 0} value={f.concurrency} onChange={set('concurrency')} />
          <Field label="Schedule (optional)" hint={f.repeat ? 'First run. Leave empty to start it yourself — the next runs follow at the same time. You’re notified in Inbox when each run starts and when it finishes.' : 'Leave empty to start manually. Scheduled campaigns start by themselves — you’re notified in Inbox when calling starts and when it finishes.'}><DateTimePicker value={f.scheduledFor} onChange={set("scheduledFor")} minMinutes={2} testid="campaign-schedule" /></Field>
          <RunPlanFields f={f} set={set} />
          {!isAi && f.mode !== 'report_only' && <div className="flex items-center justify-between"><span className="text-sm">Hold music during transfer</span><Toggle checked={f.holdMusic} onChange={set('holdMusic')} testid="campaign-hold-music-toggle" label="Hold music during transfer" /></div>}
        </div>
        </div>
        </FormFold>
        </div>
        <div className="lg:col-span-2 civr-card p-4 sm:p-6 space-y-3" data-testid="campaign-save-bar">
          <ErrorNote error={error} testid="campaign-create-error" />
          <div className="flex flex-wrap items-center gap-3">
            <button className="civr-btn civr-btn-primary" disabled={!!busy && busy !== 'est'} data-testid="campaign-create-button">{(busy === 'create' || busy === 'voice') && <Loader2 className="w-4 h-4 animate-spin" />}{busy === 'voice' ? 'Making AI voice…' : 'Save campaign'}</button>
            <UnsavedPill show={u.dirty} testid="campaign-unsaved-pill" />
          </div>
        </div>
      </form>
    </div>
  );
}

// Calls at once: 1–20; with rotation they are shared across the caller IDs (up to one per ID past 20, max 50).
function ConcurrencyField({ ids, value, onChange }) {
  const max = ids ? Math.min(50, Math.max(30, ids)) : 30;
  const each = ids ? Math.ceil((parseInt(value, 10) || 1) / ids) : 0;
  const hint = ids ? `1 to ${max} calls at once, shared across your ${ids} caller IDs — about ${each} at a time on each.` : '1 to 30 calls at once. Rotating caller IDs spreads them across several numbers.';
  return <Field label="Calls at the same time" hint={hint}><input type="number" min={1} max={max} className="civr-input" value={value} onChange={onChange} data-testid="campaign-concurrency-input" /></Field>;
}
