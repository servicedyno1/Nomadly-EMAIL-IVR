import React, { useState } from 'react';
import { toast } from 'sonner';
import { PhoneCall, Loader2 } from 'lucide-react';
import { api } from '../../api';
import { menuToApi } from '../quick/MenuBuilder';

// Ring your own phone with this campaign's message, keys and rows before calling the whole list.
export function TestCall({ body, audioId, needsEmail }) {
  const [to, setTo] = useState('');
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const go = async () => {
    if (!audioId) { toast.error('Pick the message (or press “Make AI voice” on your script) first.'); return; }
    if (!to.trim()) { toast.error('Enter your phone number to test with.'); return; }
    setBusy(true);
    try {
      const b = body();
      const d = await api('/campaigns/test-call', { method: 'POST', body: { ...b, menu: b.mode === 'menu' ? (b.menu || menuToApi(b.menu)) : undefined, audioId, to, testEmail: email || undefined } });
      toast.success(d.dryRun ? d.message : 'Calling your phone now — try each key.');
    } catch (e) { toast.error(e.message); } finally { setBusy(false); }
  };
  return (
    <div className="rounded-xl border border-[#262626] p-3 space-y-2" data-testid="campaign-test-call">
      <div className="text-sm font-medium">Test it on your phone first</div>
      <div className="flex flex-wrap gap-2">
        <input className="civr-input font-mono flex-1 min-w-[10rem]" value={to} onChange={e => setTo(e.target.value)} placeholder="Your phone, +14155550100" data-testid="campaign-test-call-phone" />
        {needsEmail && <input type="email" className="civr-input flex-1 min-w-[10rem]" value={email} onChange={e => setEmail(e.target.value)} placeholder="Email for the test (optional)" data-testid="campaign-test-call-email" />}
        <button type="button" className="civr-btn civr-btn-ghost civr-btn-sm" disabled={busy} onClick={go} data-testid="campaign-test-call-button">{busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <PhoneCall className="w-4 h-4" />}Call me</button>
      </div>
      <p className="text-xs text-[#71717a]">One call to you at the normal per-minute rate. Texts, emails and alerts really go out, so you see exactly what people get.</p>
    </div>
  );
}
