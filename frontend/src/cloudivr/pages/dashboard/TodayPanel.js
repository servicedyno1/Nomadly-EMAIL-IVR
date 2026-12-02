import React from 'react';
import { Link } from 'react-router-dom';
import { PhoneMissed, Voicemail, MessageSquare, Megaphone, ChevronRight, PhoneOutgoing } from 'lucide-react';
import { useApi, when } from '../../api';
import { cp } from '../../paths';
import { usePrivacy } from '../../privacy';

const KINDS = [['call', 'Calls', PhoneMissed], ['voicemail', 'Voicemails', Voicemail], ['sms', 'Texts', MessageSquare], ['campaign', 'Campaigns', Megaphone]];
const isToday = (d) => new Date(d).toDateString() === new Date().toDateString();

// What happened on the account today: counts + the latest few items, each one tap from where to act on it.
export function TodayPanel() {
  const { data } = useApi('/notifications?limit=100');
  const pv = usePrivacy();
  if (!data) return null;
  const today = (data.notifications || []).filter(n => isToday(n.createdAt) && KINDS.some(([k]) => k === n.kind));
  const count = (k) => today.filter(n => n.kind === k).length;
  return (
    <section className="civr-card p-5 sm:p-6 civr-rise" aria-label="Today" data-testid="home-today">
      <div className="flex items-center justify-between gap-3">
        <div><div className="civr-label">Today</div><div className="font-semibold text-[17px] mt-0.5" data-testid="home-today-title">{today.length ? `${today.length} thing${today.length === 1 ? '' : 's'} happened on your numbers` : 'Quiet so far today'}</div></div>
        <Link to={cp('/app/inbox')} className="text-sm text-[var(--c-muted)] hover:text-[var(--c-text)] inline-flex items-center gap-1 py-2" data-testid="home-today-all">All alerts<ChevronRight className="w-4 h-4" /></Link>
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mt-4">
        {KINDS.map(([k, label, Icon]) => (
          <div key={k} className="rounded-xl border border-[var(--c-border)] p-3 flex flex-col justify-between min-h-[84px]" data-testid={`home-today-${k}`}>
            <div className="flex items-start gap-1.5 text-xs text-[var(--c-muted)] leading-tight min-h-[2rem]"><Icon className="w-3.5 h-3.5 shrink-0 mt-px" />{label}</div>
            <div className="font-mono text-2xl mt-1" data-testid={`home-today-${k}-count`}>{count(k)}</div>
          </div>
        ))}
      </div>
      {today.length > 0 ? (
        <ul className="mt-4 divide-y divide-[var(--c-hairline)]" data-testid="home-today-list">
          {today.slice(0, 3).map((n, i) => (
            <li key={n.id}>
              <Link to={cp(n.link || '/app/inbox')} className="flex items-center gap-3 py-3 min-h-[44px] hover:text-[var(--c-accent)] transition-colors" data-testid={`home-today-item-${i}`}>
                <span className="flex-1 min-w-0 text-sm truncate">{pv.text(n.text.split('\n')[0], 'Message hidden')}</span>
                <span className="text-xs text-[var(--c-muted)] shrink-0">{when(n.createdAt)}</span><ChevronRight className="w-4 h-4 text-[var(--c-muted)] shrink-0" />
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <div className="mt-4 flex flex-wrap items-center gap-3 text-sm text-[var(--c-muted)]" data-testid="home-today-empty">
          <span className="flex-1 min-w-[12rem]">Reach out to a customer or a whole list — results show up here as they come in.</span>
          <Link to={cp('/app/quick-call')} className="civr-btn civr-btn-ghost civr-btn-sm" data-testid="home-today-make-call"><PhoneOutgoing className="w-4 h-4" />Make a call</Link>
        </div>
      )}
    </section>
  );
}
