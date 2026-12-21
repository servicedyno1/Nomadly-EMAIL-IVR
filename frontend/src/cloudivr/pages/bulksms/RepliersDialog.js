import React, { useState } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '../../../components/ui/dialog';

const OPT = 'Reply STOP to opt out';

// Write the text for "Text the N who replied": live character count and a preview with the opt-out line.
export function RepliersDialog({ campaign, onClose, onSend, busy }) {
  const [text, setText] = useState('');
  const opt = campaign?.optOut !== false, max = opt ? 160 - OPT.length - 1 : 160, left = max - text.length;
  return (
    <Dialog open={!!campaign} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="civr !min-h-0 content-start max-w-lg" data-testid="bulksms-repliers-dialog">
        <DialogHeader>
          <DialogTitle>Text the {campaign?.repliers} who replied</DialogTitle>
          <DialogDescription>They answered “{campaign?.name}”. Keep it short and personal.</DialogDescription>
        </DialogHeader>
        <textarea className="civr-input w-full min-h-[110px]" value={text} onChange={(e) => setText(e.target.value)} placeholder="Thanks for your reply! …" data-testid="bulksms-repliers-text" autoFocus />
        <div className={`text-xs text-right ${left < 0 ? 'text-red-500' : 'text-[var(--c-muted)]'}`} data-testid="bulksms-repliers-count">{left < 0 ? `${-left} over — it will go as more than one SMS` : `${left} characters left in one SMS`}</div>
        {text.trim() && <div className="rounded-lg border border-[var(--c-line)] p-3 text-sm whitespace-pre-wrap" data-testid="bulksms-repliers-preview">{text}{opt && <span className="text-[var(--c-muted)]">{`\n${OPT}`}</span>}</div>}
        <div className="flex justify-end gap-2">
          <button type="button" className="civr-btn civr-btn-ghost" onClick={onClose} data-testid="bulksms-repliers-cancel">Cancel</button>
          <button type="button" className="civr-btn civr-btn-primary" disabled={busy || !text.trim()} onClick={() => onSend(text.trim())} data-testid="bulksms-repliers-continue">Continue to test & schedule</button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
