import React, { useEffect, useState } from 'react';
import { ask } from '../i18n';
import { Link, useParams } from 'react-router-dom';
import { toast } from 'sonner';
import { ArrowLeft, Play, Pause, RotateCcw, XCircle, Download, Pencil, Check, Loader2 } from 'lucide-react';
import { api, useApi, when, secs, downloadFile } from '../api';
import { useShell } from '../Shell';
import { SkeletonPage, ErrorNote, statusPill, ShowMore, useIsPhone, usePaged } from '../ui';
import { cp } from '../paths';
import { usePrivacy } from '../privacy';
import { outcomeLabel } from './ai/AiCalls';
import { RunPlan, LiveNow, FeedAndAreas } from './campaign/DetailLive';
import { Results } from './campaign/Results';
import { ActionChips, ActionSummary, KeySetup } from './campaign/ActionChips';
import { useBalance, ShortNote } from '../WalletPay';
import { ReferNudge } from '../ReferNudge';

const STATS = [['total', 'Numbers'], ['completed', 'Called'], ['answered', 'Answered'], ['keyPressed', 'Pressed a key'], ['transferred', 'Transferred'], ['noAnswer', 'No answer']];
const VM_STATS = [['voicemail', 'Voicemail'], ['voicemailLeft', 'Messages left']];
const AI_STATS = [['total', 'Numbers'], ['completed', 'Called'], ['answered', 'Talked'], ['booked', 'Booked'], ['interested', 'Interested'], ['callback', 'Call back'], ['skipped', 'Do-not-call']];
// Headline for the voicemail drop: how many people will hear the message later even though they never picked up.
function VoicemailWin({ c, hasVm }) {
  const left = c.stats?.voicemailLeft || 0, reached = c.stats?.voicemail || 0;
  if (!hasVm || !c.voicemailAudioName || (!left && !reached)) return null;
  const share = reached ? Math.round((left / reached) * 100) : 0;
  return (
    <div className="mt-5 rounded-xl border border-[#22c55e]/40 bg-[#22c55e]/10 p-4 flex flex-wrap items-center gap-x-4 gap-y-1" data-testid="campaign-voicemail-win">
      <div className="font-display text-3xl font-bold civr-vm-green" data-testid="campaign-voicemail-win-count">{left === 1 ? '📩 1 voicemail left' : `📩 ${left} voicemails left`}</div>
      <div className="text-sm text-[#a1a1aa]" data-testid="campaign-voicemail-win-text">{!left ? (reached === 1 ? '1 voicemail reached so far — messages are left after the beep.' : `${reached} voicemails reached so far — messages are left after the beep.`)
        : left === 1 ? `Someone who didn’t pick up will hear “${c.voicemailAudioName}” later.` : `${left} people who didn’t pick up will hear “${c.voicemailAudioName}” later.`}
        {left > 0 && reached > left && <span>{` ${share}% of the ${reached} voicemails reached.`}</span>}</div>
    </div>
  );
}

const GRID = (n) => (n > 7 ? 'grid-cols-4 md:grid-cols-8' : n > 6 ? 'grid-cols-4 md:grid-cols-7' : 'grid-cols-3 md:grid-cols-6');
const LIVE = ['running', 'scheduled'];

// Title with a Rename button (any status — the name is only a label).
function CampaignName({ c, onSaved }) {
  const [edit, setEdit] = useState(false);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async (e) => {
    e.preventDefault(); setBusy(true);
    try { const d = await api(`/campaigns/${c.id}`, { method: 'PATCH', body: { name } }); onSaved(d.campaign.name); setEdit(false); toast.success('Campaign renamed'); } catch (err) { toast.error(err.message); } finally { setBusy(false); }
  };
  if (edit) return (
    <form onSubmit={save} className="flex flex-wrap items-center gap-2 mt-2" data-testid="campaign-rename-form">
      <input autoFocus maxLength={80} className="civr-input !h-12 text-lg font-semibold sm:w-96" value={name} onChange={e => setName(e.target.value)} aria-label="Campaign name" data-testid="campaign-rename-input" />
      <button className="civr-btn civr-btn-primary civr-btn-sm" disabled={busy || !name.trim()} data-testid="campaign-rename-save">{busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />}Save</button>
      <button type="button" className="civr-btn civr-btn-ghost civr-btn-sm" onClick={() => setEdit(false)} data-testid="campaign-rename-cancel">Cancel</button>
    </form>
  );
  return (
    <div className="flex flex-wrap items-center gap-3 mt-2">
      <h1 className="font-display text-4xl sm:text-5xl font-extrabold min-w-0 break-words" data-testid="campaign-title">{c.name || c.audioName || 'Campaign'}</h1>
      <button type="button" className="civr-btn civr-btn-ghost civr-btn-sm" onClick={() => { setName(c.name || c.audioName || ''); setEdit(true); }} data-testid="campaign-rename-button"><Pencil className="w-4 h-4" />Rename</button>
    </div>
  );
}

function Waiting({ c }) {
  if (c.status !== 'running' || (!c.waitingForHours && !c.waitingForLine && !c.waitingForDailyLimit)) return null;
  const text = c.waitingForDailyLimit ? 'Today’s call limit is reached — the remaining numbers are called after midnight your time.'
    : c.waitingForLine ? 'All your lines are busy — waiting numbers are redialed automatically as soon as a line frees up.' : 'Waiting for calling hours — the remaining numbers are called between 8am and 9pm their local time.';
  return <div className="text-xs text-[#fbbf24] mt-3" data-testid="campaign-waiting-note">{text}</div>;
}

// Same minimum the server enforces before a campaign starts (bulk-call-service BULK_CALL_MIN_WALLET).
const CAMPAIGN_MIN_WALLET = 20;
function SeriesNote({ c }) {
  if (!c.splitId && !c.trimmedFrom) return null;
  const how = c.payPerPart ? 'Pay per part: each next part waits for you to start it, and your wallet is checked for that part only.' : c.autoNext ? 'Each next part starts by itself when the one before finishes.' : 'Each next part waits for you to start it.';
  const dropped = c.status === 'cancelled' && !c.startedAt;
  const text = c.trimmedFrom ? `Only the first 500 of your ${c.trimmedFrom.toLocaleString()} numbers are in this campaign. The rest were dropped.`
    : `Part ${c.part} of ${c.parts} · ${(c.splitTotal || 0).toLocaleString()} numbers in total${c.seriesDropped ? ` (the last ${c.seriesDropped.toLocaleString()} of your list were dropped)` : ''}. ${dropped ? 'This part was dropped — its numbers were not called or charged.' : how}${c.status === 'series_waiting' ? ` This part waits for part ${c.part - 1} to finish.` : ''}`;
  return <div className="text-sm text-[#a1a1aa] mt-1" data-testid="campaign-series-note">{text}</div>;
}

function Controls({ c, act, busy }) {
  const funds = useBalance(['created', 'paused'].includes(c.status) ? CAMPAIGN_MIN_WALLET : 0);
  const btn = (action, label, Icon, cls = 'civr-btn-ghost') => <button className={`civr-btn ${cls} civr-btn-sm`} disabled={busy || (['start', 'resume'].includes(action) && !funds.enough)} onClick={() => act(action)} data-testid={`campaign-${action}-button`}><Icon className="w-4 h-4" />{label}</button>;
  return (
    <div className="flex flex-wrap gap-2 items-center">
      {!funds.enough && <div className="basis-full"><ShortNote balance={funds.balance} short={funds.short} testid="campaign-start-short" /></div>}
      {c.status === 'created' && btn('start', 'Start calling', Play, 'civr-btn-primary')}
      {c.status === 'running' && btn('pause', 'Pause', Pause)}
      {c.status === 'paused' && btn('resume', 'Resume', RotateCcw, 'civr-btn-primary')}
      {['created', 'running', 'paused', 'scheduled'].includes(c.status) && btn('cancel', 'Cancel', XCircle, 'civr-btn-danger')}
      {c.status === 'series_ready' && btn('start', c.payPerPart ? `Start & pay part ${c.part}` : `Start part ${c.part}`, Play, 'civr-btn-primary')}
      {['series_ready', 'series_waiting'].includes(c.status) && btn('drop', c.part === c.parts ? 'Drop this part' : `Drop parts ${c.part}–${c.parts}`, XCircle, 'civr-btn-danger')}
    </div>
  );
}

const LEAD_LABEL = { pending: 'waiting', calling: 'calling', ringing: 'ringing', answered: 'talking', completed: 'answered', no_answer: 'no answer', busy: 'busy', failed: 'failed', voicemail: 'voicemail', skipped: 'skipped' };
function LeadStatus({ l, i, ended }) {
  return (
    <>
      <span className={statusPill(l.status)}>{ended && l.status === 'pending' ? 'not called' : (LEAD_LABEL[l.status] || String(l.status).replace(/_/g, ' '))}</span>
      {l.transferred && <span className="civr-pill civr-pill-on ml-1">transferred</span>}
      {l.voicemailDropped && <span className="civr-pill civr-pill-on ml-1" data-testid={`campaign-lead-${i}-message-left`}>message left</span>}
      {l.waitingForLine && l.status === 'pending' && <span className="civr-pill civr-pill-warn ml-1" data-testid={`campaign-lead-${i}-waiting-line`}>waiting for a line</span>}
    </>
  );
}

function LeadResult({ l, i, isAi }) {
  const pv = usePrivacy();
  if (!isAi) return <>{l.digitPressed || '—'}<ActionChips actions={l.actions} testid={`campaign-lead-${i}-actions`} /></>;
  if (!l.ai) return l.hangupCause && l.status === 'skipped' ? l.hangupCause : '—';
  return (
    <>
      <span className="civr-pill">{outcomeLabel(l.ai.outcome)}</span>
      {l.ai.booking && <div className="text-[#e4e4e7] mt-1" data-testid={`campaign-lead-${i}-booking`}>{`Booked ${l.ai.booking.day} at ${l.ai.booking.time}`}</div>}
      {l.ai.summary && <div className="text-[#a1a1aa] mt-1">{pv.text(l.ai.summary, 'Summary hidden')}</div>}
    </>
  );
}

// Phones: one stacked card per number.
function LeadCard({ l, i, isAi, ended }) {
  const pv = usePrivacy();
  return (
    <li className="py-3 first:pt-0 last:pb-0" data-testid={`campaign-lead-${i}`}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0"><div className="font-mono text-sm break-all">{pv.phone(l.number)}</div>{l.name && <div className="text-xs text-[#a1a1aa] mt-0.5">{pv.text(l.name, '•••')}</div>}</div>
        {l.duration ? <span className="font-mono text-xs text-[#a1a1aa] shrink-0 pt-0.5">{secs(l.duration)}</span> : null}
      </div>
      <div className="flex flex-wrap items-center gap-y-1 mt-2"><LeadStatus l={l} i={i} ended={ended} /></div>
      <div className="text-xs mt-2"><span className="text-[#a1a1aa] mr-2">{isAi ? 'AI result' : 'Key'}</span><span className={isAi ? '' : 'font-mono'} data-testid={`campaign-lead-${i}-result`}><LeadResult l={l} i={i} isAi={isAi} /></span></div>
    </li>
  );
}

function Leads({ leads, isAi, ended }) {
  const pv = usePrivacy();
  const phone = useIsPhone();
  const { shown, rest, more } = usePaged(leads, 50);
  return (
    <>
      {phone ? <ul className="divide-y divide-[#1f1f1f]" data-testid="campaign-leads-table">{shown.map((l, i) => <LeadCard key={`${l.number}-${i}`} l={l} i={i} isAi={isAi} ended={ended} />)}</ul> : (
        <table className="civr-table" data-testid="campaign-leads-table">
          <thead><tr><th>Number</th><th>Name</th><th>Status</th><th>{isAi ? 'AI result' : 'Key'}</th><th>Length</th></tr></thead>
          <tbody>{shown.map((l, i) => (
            <tr key={`${l.number}-${i}`} data-testid={`campaign-lead-${i}`}><td className="font-mono text-xs">{pv.phone(l.number)}</td><td>{pv.text(l.name, '•••') || '—'}</td><td><LeadStatus l={l} i={i} ended={ended} /></td><td className={isAi ? 'text-xs max-w-xs' : 'font-mono'} data-testid={`campaign-lead-${i}-result`}><LeadResult l={l} i={i} isAi={isAi} /></td><td className="font-mono text-xs">{l.duration ? secs(l.duration) : '—'}</td></tr>
          ))}</tbody>
        </table>
      )}
      <ShowMore rest={rest} onClick={more} testid="campaign-leads-show-more" />
    </>
  );
}


// One tap: drop the numbers the carrier said aren't in service from saved contacts; offer the clean list.
function BadNumbers({ c, id, onDone }) {
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(null);
  if (!c.notInService) return null;
  const n = c.notInService;
  const go = async () => {
    setBusy(true);
    try {
      const d = await api(`/campaigns/${id}/remove-bad-numbers`, { method: 'POST' });
      setDone(d); toast.success(`Removed ${d.numbers} not-in-service number${d.numbers === 1 ? '' : 's'}`); onDone();
    } catch (e) { toast.error(e.message); } finally { setBusy(false); }
  };
  const saveList = () => {
    const bad = /not an in-service number|unallocated_number|^(404|604)$/i;
    const list = done?.cleanList ?? (c.leads || []).filter(l => !bad.test(String(l.hangupCause || ''))).map(l => (l.name ? `${l.number},${l.name}` : l.number)).join('\n');
    const url = URL.createObjectURL(new Blob([list], { type: 'text/plain' }));
    const a = Object.assign(document.createElement('a'), { href: url, download: `clean-list-${String(id).slice(0, 8)}.txt` });
    a.click(); URL.revokeObjectURL(url);
  };
  const cleaned = done || c.badNumbersCleanedAt;
  return (
    <div className="mt-4 rounded-xl border border-[#fbbf24]/40 bg-[#fbbf24]/5 p-4 text-sm flex flex-wrap items-center gap-3" data-testid="campaign-bad-numbers">
      <span className="flex-1 min-w-[220px]" data-testid="campaign-bad-numbers-text">{cleaned
        ? `${n} not-in-service number${n === 1 ? '' : 's'} removed from your contacts${(done?.removed ?? c.badNumbersRemoved) ? ` (${done?.removed ?? c.badNumbersRemoved} saved contact${(done?.removed ?? c.badNumbersRemoved) === 1 ? '' : 's'} deleted)` : ''}.`
        : `${n} number${n === 1 ? ' is' : 's are'} not in service — skipped and not charged. Removing deletes them from all your contact lists.`}</span>
      {!cleaned && <button className="civr-btn civr-btn-primary civr-btn-sm" onClick={go} disabled={busy} data-testid="campaign-remove-bad-numbers-button">{busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <XCircle className="w-4 h-4" />}Remove {n} from my contacts</button>}
      {cleaned && <button className="civr-btn civr-btn-ghost civr-btn-sm" onClick={saveList} data-testid="campaign-download-clean-list-button"><Download className="w-4 h-4" />Download clean list</button>}
    </div>
  );
}

export default function CampaignDetail() {
  const { id } = useParams();
  const { refreshSummary } = useShell();
  const pv = usePrivacy();
  const { data, error, loading, reload, setData } = useApi(`/campaigns/${id}`);
  const [busy, setBusy] = useState(false);
  const c = data?.campaign;
  useEffect(() => { if (!c || !LIVE.includes(c.status)) return undefined; const t = setInterval(reload, 5000); return () => clearInterval(t); }, [c, reload]);

  const act = async (action) => {
    const started = !['created', 'scheduled'].includes(c.status);
    if (action === 'drop') {
      if (!(await ask(`Drop ${c.part === c.parts ? 'this part' : `parts ${c.part}–${c.parts}`}? These numbers will not be called and nothing is charged for them.`, { danger: true, ok: 'Drop', cancel: 'Keep them' }))) return;
      setBusy(true);
      try { await api(`/campaigns/${id}/cancel`, { method: 'POST' }); toast.success('Remaining parts dropped'); reload(); refreshSummary(); } catch (e) { toast.error(e.message); } finally { setBusy(false); }
      return;
    }
    if (action === 'cancel' && !(await ask(started ? 'Cancel this campaign? No more numbers are dialed. Calls still ringing or playing the message end now; calls already transferred to you keep going.' : 'Cancel this campaign? It will never dial anyone.', { danger: true, ok: 'Cancel campaign', cancel: started ? 'Keep it running' : 'Keep it' }))) return;
    setBusy(true);
    try {
      const d = await api(`/campaigns/${id}/${action}`, { method: 'POST' });
      if (d.dryRun) toast.message(d.message); else toast.success(`Campaign ${action === 'start' ? 'started' : action === 'cancel' ? 'cancelled' : `${action}d`}`);
      if (d.campaign) setData(p => ({ campaign: { ...p.campaign, ...d.campaign } })); else reload();
      refreshSummary();
    } catch (e) { toast.error(e.message); } finally { setBusy(false); }
  };

  const back = <Link to={cp('/app/campaigns')} className="inline-flex items-center gap-2 min-h-[44px] text-sm text-[#a1a1aa] hover:text-[#818cf8] mb-3" data-testid="campaign-back-link"><ArrowLeft className="w-4 h-4" />All campaigns</Link>;
  if (loading && !c) return <div>{back}<SkeletonPage cards={0} rows={4} /></div>;
  if (error && !c) return <div data-testid="campaign-detail-page">{back}<ErrorNote error={error} onRetry={reload} /></div>;
  const isAi = c.mode === 'ai';
  const pct = c.stats?.total ? Math.round(((c.stats.completed || 0) / c.stats.total) * 100) : 0;
  const hasVm = !isAi && !!(c.voicemailAudioName || c.stats?.voicemail);
  const stats = isAi ? AI_STATS : [...STATS, ...(hasVm ? VM_STATS : []), ...(c.stats?.skipped ? [['skipped', 'Skipped']] : [])];
  return (
    <div data-testid="campaign-detail-page">
      {back}
      <div className="flex flex-col md:flex-row md:items-end gap-4 justify-between mb-8">
        <div>
          <div className="civr-label">{isAi ? `AI conversation · ${c.agentName || ''}` : `${c.mode === 'menu' ? 'Menu' : c.mode === 'transfer' ? `Transfer to ${pv.phone(c.transferNumber)}` : 'Report key presses'} · keys ${c.activeKeys?.join(' ')}`}</div>
          {!isAi && <KeySetup c={c} />}
          <CampaignName c={c} onSaved={(name) => setData(p => ({ campaign: { ...p.campaign, name } }))} />
          <div className="text-sm text-[#a1a1aa] font-mono mt-1">from {pv.phone(c.callerId)} · created {when(c.createdAt)}{c.scheduledFor ? ` · scheduled ${when(c.scheduledFor)}` : ''}</div>
          {c.voicemailAudioName && <div className="text-sm text-[#a1a1aa] mt-1" data-testid="campaign-voicemail-drop">{`Voicemail drop: ${c.voicemailAudioName}`}</div>}
          <SeriesNote c={c} />
          <RunPlan c={c} onChanged={reload} />
        </div>
        <div className="flex items-center gap-2"><span className={statusPill(c.status)} data-testid="campaign-status">{c.status === 'series_waiting' ? `waits for part ${c.part - 1}` : c.status === 'series_ready' ? 'ready to start' : c.status}</span>{c.dryRun && <span className="civr-pill civr-pill-warn">preview</span>}</div>
      </div>
      <Results c={c} />
      <div className="civr-card p-6 mb-4">
        <div className="flex items-center justify-between mb-3"><span className="text-sm text-[#d4d4d8]">Progress</span><span className="font-mono text-sm" data-testid="campaign-progress">{pct}%</span></div>
        <div className="h-2 rounded-full bg-[#262626] overflow-hidden"><div className={`h-full bg-[#818cf8] transition-[width] duration-700 ${c.status === 'running' ? 'civr-pulse' : ''}`} style={{ width: `${pct}%` }} /></div>
        <LiveNow c={c} />
        <VoicemailWin c={c} hasVm={hasVm} />
        <div className={`grid gap-4 mt-6 ${GRID(stats.length)}`}>{stats.map(([k, l]) => <div key={k} data-testid={`campaign-stat-${k}`}><div className="font-mono text-2xl">{c.stats?.[k] || 0}</div><div className="text-xs text-[#a1a1aa]">{l}</div></div>)}</div>
        <div className="mt-6 flex flex-wrap gap-2"><Controls c={c} act={act} busy={busy} />
          <button className="civr-btn civr-btn-ghost civr-btn-sm" onClick={() => downloadFile(`/campaigns/${id}/report.csv`, `campaign-${String(id).slice(0, 8)}.csv`).catch(e => toast.error(e.message))} data-testid="campaign-report-download-button"><Download className="w-4 h-4" />Download CSV report</button></div>
        <Waiting c={c} />
        <BadNumbers c={c} id={id} onDone={reload} />
        {(c.cancelledReason || c.pausedReason) && <div className="text-xs text-[#a1a1aa] mt-3" data-testid="campaign-reason">{c.cancelledReason || (c.pausedReason === "wallet" ? "Paused — wallet ran low. Top up and it continues by itself within a minute." : c.pausedReason === "user" ? "Paused by you." : c.pausedReason)}</div>}
      </div>
      <FeedAndAreas c={c} isAi={isAi} />
      {c.status === 'completed' && <ReferNudge where="campaign" title="Campaign done — know another business that should try this?" />}
      <div className="civr-card p-5 sm:p-6 overflow-x-auto">
        <div className="font-display text-2xl font-bold mb-3">Numbers</div>
        {!isAi && <ActionSummary leads={c.leads} />}
        <Leads leads={c.leads} isAi={isAi} ended={['completed', 'cancelled'].includes(c.status)} />
      </div>
    </div>
  );
}
