import React, { useState } from 'react';
import { toast } from 'sonner';
import { api } from '../../api';
import { Load, fmt, dt, Pill } from './common';

const TABS = [['pending', 'Waiting for QR'], ['delivered', 'Delivered']];

function SendQr({ o, done }) {
  const [file, setFile] = useState(null);
  const [note, setNote] = useState('');
  const [phone, setPhone] = useState('');
  const phoneOk = phone.replace(/\D/g, '').length >= 8;
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    try {
      const form = new FormData(); form.append('file', file); form.append('note', note.trim()); form.append('phone', phone.trim());
      await api(`/admin/intl-esim/${o.id}/qr`, { method: 'POST', form });
      toast.success(`QR sent — order ${o.id} delivered`); done();
    } catch (e) { toast.error(e.message); }
    setBusy(false);
  };
  return (
    <div className="flex flex-wrap items-center gap-2 w-full" data-testid={`admin-intl-esim-send-${o.id}`}>
      <input type="file" accept="image/*" onChange={e => setFile(e.target.files?.[0] || null)} className="text-xs max-w-[15rem]" data-testid={`admin-intl-esim-file-${o.id}`} />
      <input className="civr-input !py-1.5 text-sm font-mono w-[12rem]" inputMode="tel" value={phone} onChange={e => setPhone(e.target.value)} placeholder="eSIM number, e.g. +44 7700 900123" data-testid={`admin-intl-esim-phone-${o.id}`} />
      <input className="civr-input !py-1.5 text-sm flex-1 min-w-[12rem]" value={note} onChange={e => setNote(e.target.value)} placeholder="Note for the buyer (optional)" data-testid={`admin-intl-esim-note-${o.id}`} />
      <button type="button" className="civr-btn civr-btn-primary civr-btn-sm" disabled={busy || !file || !phoneOk} onClick={go} data-testid={`admin-intl-esim-deliver-${o.id}`}>{busy ? 'Sending…' : 'Send QR & mark delivered'}</button>
    </div>
  );
}

export default function IntlEsimAdmin() {
  const [status, setStatus] = useState('pending');
  const [tick, setTick] = useState(0);
  return (
    <div className="space-y-4" data-testid="admin-intl-esim">
      <p className="text-sm text-[#a1a1aa]">UK and Netherlands eSIM orders ($100 one-time) from CloudIVR web and the bots. Enter the eSIM phone number and upload the QR code image: the buyer gets both right away (web buyers also by email) (web: on their eSIM page and inbox · bot: in their chat) and the order is marked delivered. You can also deliver from Telegram with the 📷 Send QR button on the order alert (photo with the number as caption).</p>
      <div className="flex flex-wrap gap-1.5">
        {TABS.map(([v, l]) => <button key={v} type="button" onClick={() => setStatus(v)} className={`civr-pill cursor-pointer !normal-case !tracking-normal ${status === v ? 'civr-pill-on' : ''}`} data-testid={`admin-intl-esim-tab-${v}`}>{l}</button>)}
      </div>
      <Load key={`${status}-${tick}`} path={`/admin/intl-esim?status=${status}`} testid="admin-intl-esim-list">{(d) => (
        <div className="civr-card divide-y divide-[var(--c-border)]">
          <div className="p-4 text-sm text-[#a1a1aa]" data-testid="admin-intl-esim-count">{d.items.length} {TABS.find(t => t[0] === status)[1].toLowerCase()}{d.pending ? ` · ${d.pending} waiting in total` : ''}</div>
          {!d.items.length && <div className="p-4 text-sm" data-testid="admin-intl-esim-empty">Nothing here.</div>}
          {d.items.map(o => (
            <div key={o.id} className="p-4 space-y-2 text-sm" data-testid={`admin-intl-esim-row-${o.id}`}>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="font-medium">{o.flag} {o.name} <span className="text-xs text-[#a1a1aa] font-mono">#{o.id}</span> <Pill tone={o.source === 'web' ? 'on' : ''}>{o.source === 'web' ? 'CloudIVR web' : 'Bot'}</Pill></div>
                  <div className="text-xs text-[#a1a1aa]">{o.who || 'Account'} · <span className="font-mono">{o.chatId}</span> · {dt(o.createdAt)}{o.deliveredAt ? ` · delivered ${dt(o.deliveredAt)}` : ''}</div>
                </div>
                <div className="font-mono">{fmt(o.price)}</div>
              </div>
              {o.phoneNumber && <div className="text-xs">Number: <span className="font-mono">{o.phoneNumber}</span></div>}
              {o.note && <div className="text-xs">Note: {o.note}</div>}
              {status === 'pending' && <SendQr o={o} done={() => setTick(t => t + 1)} />}
            </div>
          ))}
        </div>
      )}</Load>
    </div>
  );
}
