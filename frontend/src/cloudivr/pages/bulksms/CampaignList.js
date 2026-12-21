import React, { useState } from 'react';
import { toast } from 'sonner';
import { Megaphone, XCircle, Unlock, Repeat, MessageCircleReply } from 'lucide-react';
import { ask } from '../../confirm';
import { RepliersDialog } from './RepliersDialog';
import { api, money } from '../../api';
import { Empty } from '../../ui';

const TONE = { done: 'civr-pill-ok', completed: 'civr-pill-ok', running: 'civr-pill-on', sending: 'civr-pill-on', cancelled: 'civr-pill-bad', blocked: 'civr-pill-bad', failed: 'civr-pill-bad' };

// Campaigns with live progress (sent / failed / waiting / replies) and cancel before they start.
export function CampaignList({ campaigns, onNew, onChange, newLabel, onAgain, replyFee, camps }) {
  const [busy, setBusy] = useState(null);
  const [compose, setCompose] = useState(null);
  if (!campaigns?.length) return (
    <Empty icon={Megaphone} title="No campaigns yet" sub="Paste your numbers, write one text, and we send it from real mobile numbers." testid="bulksms-campaigns-empty">
      <button type="button" className="civr-btn civr-btn-primary" onClick={onNew} data-testid="bulksms-campaigns-new">{newLabel || 'Create your first campaign'}</button>
    </Empty>
  );
  const cancel = async (b) => { if (!window.confirm('Cancel this campaign? Unsent texts are refunded to your wallet.')) return; setBusy(b.id); try { await api(`/bulksms/bookings/${b.id}/cancel`, { method: 'POST' }); toast.success('Cancelled — refund on its way to your wallet'); onChange(); } catch (e) { toast.error(e.message); } finally { setBusy(null); } };
  const unlock = async (c) => {
    if (!(await ask(`Unlock all ${c.kept} held ${c.kept === 1 ? 'reply' : 'replies'} to “${c.name}” for ${money(replyFee)}? New replies to this campaign will come straight to your inbox.`, { ok: `Unlock · ${money(replyFee)}`, title: 'Unlock replies' }))) return;
    setBusy(c.id); try { const r = await api(`/bulksms/campaigns/${c.id}/unlock-replies`, { method: 'POST' }); toast.success(`Replies unlocked — ${r.unlocked} in your inbox`); window.dispatchEvent(new Event('civr:wallet-changed')); onChange(); } catch (e) { toast.error(e.message); } finally { setBusy(null); }
  };
  const again = async (c, kind, text = null) => {
    setBusy(c.id); try { const r = await api(`/bulksms/campaigns/${c.id}/again`, { method: 'POST', body: { kind, text } }); setCompose(null); onAgain?.(r); } catch (e) { toast.error(e.message); } finally { setBusy(null); }
  };
  return (
    <div className="space-y-3" data-testid="bulksms-campaigns">
      {campaigns.map(c => {
        const r = c.report || {}, total = c.parts || c.volume || 1, sent = r.sent || 0, pct = Math.min(100, Math.round((sent / total) * 100)), status = c.booking?.status || c.status;
        return (
          <div key={c.id} className="civr-card p-5" data-testid={`bulksms-campaign-${c.id}`}>
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0"><div className="font-semibold truncate">{c.name}</div><div className="text-xs text-[var(--c-muted)] mt-0.5">{c.volume.toLocaleString()} numbers{c.booking ? ` · #${c.booking.code} · ${c.booking.mode === 'now' ? 'sent now' : `${c.booking.date} ${String(c.booking.hour).padStart(2, '0')}:00 ET`} · ${money(c.booking.price)}` : ''}</div></div>
              <span className={`civr-pill ${TONE[status] || ''}`} data-testid={`bulksms-campaign-status-${c.id}`}>{String(status).replace(/_/g, ' ')}</span>
            </div>
            <div className="h-2 rounded-full bg-[#1f1f1f] mt-4 overflow-hidden"><div className="h-full bg-[#818cf8] transition-[width] duration-700" style={{ width: `${pct}%` }} /></div>
            <div className="flex flex-wrap gap-x-5 gap-y-1 text-sm mt-3" data-testid={`bulksms-campaign-report-${c.id}`}>
              <span><b>{sent.toLocaleString()}</b> sent</span><span><b>{(r.failed || 0).toLocaleString()}</b> failed</span><span><b>{Math.max(0, total - sent - (r.failed || 0)).toLocaleString()}</b> waiting</span>{(c.replies || (r.replies || 0) + (r.kept || 0) > 0) && <span data-testid={`bulksms-campaign-replies-${c.id}`}><b>{((r.replies || 0) + (r.kept || 0)).toLocaleString()}</b> replies{!c.replies && r.kept > 0 ? ` (${r.kept} locked)` : ''}</span>}
            </div>
            {c.status === 'completed' && <div className="flex flex-wrap gap-2 mt-3" data-testid={`bulksms-campaign-next-${c.id}`}>
              {c.kept > 0 && !c.replies && <button type="button" className="civr-btn civr-btn-sm civr-btn-primary" disabled={busy === c.id} onClick={() => unlock(c)} data-testid={`bulksms-campaign-unlock-${c.id}`}><Unlock className="w-4 h-4" />Unlock {c.kept} {c.kept === 1 ? 'reply' : 'replies'} · {money(replyFee)}</button>}
              {camps && <button type="button" className="civr-btn civr-btn-sm civr-btn-ghost" disabled={busy === c.id} onClick={() => again(c, 'again')} data-testid={`bulksms-campaign-again-${c.id}`}><Repeat className="w-4 h-4" />Send again</button>}
              {camps && c.repliers > 0 && <button type="button" className="civr-btn civr-btn-sm civr-btn-ghost" disabled={busy === c.id} onClick={() => setCompose(c)} data-testid={`bulksms-campaign-repliers-${c.id}`}><MessageCircleReply className="w-4 h-4" />Text the {c.repliers} who replied</button>}
            </div>}
            {c.booking && ['pending', 'confirmed', 'awaiting_payment'].includes(c.booking.status) && <button type="button" className="civr-btn civr-btn-sm civr-btn-ghost mt-3" disabled={busy === c.booking.id} onClick={() => cancel(c.booking)} data-testid={`bulksms-campaign-cancel-${c.id}`}><XCircle className="w-4 h-4" />Cancel</button>}
          </div>
        );
      })}
      <RepliersDialog key={compose?.id || 'none'} campaign={compose} busy={!!busy} onClose={() => setCompose(null)} onSend={(text) => again(compose, 'repliers', text)} />
    </div>
  );
}
