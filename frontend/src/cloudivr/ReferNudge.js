import React, { useState } from 'react';
import { toast } from 'sonner';
import { Gift, Copy, X } from 'lucide-react';
import { useApi, money } from './api';
import { cp } from './paths';
import { track } from './track';

const KEY = 'civr.referNudgeOff';
const hidden = () => { try { return Date.now() - Number(localStorage.getItem(KEY) || 0) < 30 * 864e5; } catch { return false; } };

// Invite link shown right after a win (number live, campaign finished); hidden for 30 days when closed.
export function ReferNudge({ where, title = 'Know someone who needs a business number?' }) {
  const [off, setOff] = useState(hidden);
  const { data } = useApi(off ? null : '/referrals');
  if (off || !data?.code) return null;
  const link = `${window.location.origin}${cp('/signup')}?ref=${data.code}`;
  const copy = async () => { try { await navigator.clipboard.writeText(link); toast.success('Invite link copied'); track('referral_copied', { where }); } catch { toast.error('Couldn’t copy — open Settings → Rewards instead.'); } };
  const hide = () => { try { localStorage.setItem(KEY, String(Date.now())); } catch { /* private mode */ } setOff(true); };
  return (
    <div className="civr-card civr-rise p-5 flex flex-col sm:flex-row sm:items-center gap-4 border border-[#fbbf24]/35" data-testid={`refer-nudge-${where}`}>
      <span className="w-11 h-11 rounded-xl grid place-items-center bg-[#fbbf24]/15 shrink-0"><Gift className="w-5 h-5 text-[#fbbf24]" /></span>
      <div className="flex-1 min-w-0">
        <div className="font-semibold">{title}</div>
        <p className="text-sm text-[var(--c-muted)] mt-1" data-testid={`refer-nudge-${where}-offer`}>{`Share your link: you get ${money(data.rewardUsd)} in your wallet and they get ${money(data.friendUsd)} when they buy their first number.`}</p>
      </div>
      <button type="button" onClick={copy} className="civr-btn civr-btn-primary shrink-0" data-testid={`refer-nudge-${where}-copy`}><Copy className="w-4 h-4" />Copy invite link</button>
      <button type="button" onClick={hide} className="civr-btn civr-btn-ghost civr-btn-sm shrink-0 self-start sm:self-center" aria-label="Hide" data-testid={`refer-nudge-${where}-close`}><X className="w-4 h-4" /></button>
    </div>
  );
}
