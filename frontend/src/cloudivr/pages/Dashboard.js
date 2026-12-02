import { BulkSmsBanner } from './dashboard/BulkSmsBanner';
import React from 'react';
import { Link } from 'react-router-dom';
import { Wallet, Hash, Clock, MessageSquare, ShieldCheck, ArrowRight, PlusCircle, Radio, ChevronDown } from 'lucide-react';
import { useApi, money } from '../api';
import { useShell } from '../Shell';
import { useCivrAuth } from '../AuthContext';
import { PageHeader, SkeletonPage } from '../ui';
import { cp } from '../paths';
import { YourNumbers } from './dashboard/Widgets';
import { TopBanner, TrialCard, CallerIdUpsellCard } from './dashboard/Banners';
import { ProductGrid } from './dashboard/ProductGrid';
import { ForYou, ReviewPrompt } from './dashboard/ForYou';
import { PurposeHome } from './dashboard/PurposeHome';
import { TextingHome } from './dashboard/TextingHome';
import { TaskCards, SetupChecklist } from './dashboard/GuidedHome';
import { NextStep } from './dashboard/NextStep';
import { TodayPanel } from './dashboard/TodayPanel';
import { FirstValue } from './dashboard/FirstValue';
import { ReferNudge } from '../ReferNudge';
import { CallingPausedBanner } from '../CallingPausedBanner';

function Stat({ icon: Icon, label, value, to, testid, title }) {
  const body = (
    <>
      <span className="flex items-center gap-1.5 text-[13px] text-[var(--c-muted)]"><Icon className="w-3.5 h-3.5 shrink-0" />{label}</span>
      <span className="civr-stat-value" data-testid={`${testid}-value`}>{value}</span>
    </>
  );
  return to ? <Link to={to} className="civr-stat" data-testid={testid} title={title}>{body}</Link> : <div className="civr-stat" data-testid={testid} title={title}>{body}</div>;
}

// One strip instead of a row of boxes.
function Stats({ s }) {
  const live = (s.liveCampaigns || 0) > 0;
  const total = s.numbers?.total ?? 0, active = s.numbers?.active ?? 0;
  return (
    <div className="civr-stats civr-rise" style={{ '--n': live ? 5 : 4 }} data-testid="home-overview">
      <Stat icon={Wallet} label="Wallet" value={money(s.balance)} to={cp('/app/wallet')} testid="stat-balance" />
      <Stat icon={Hash} label={active === total ? 'Numbers' : 'Active numbers'} title={`${active} active of ${total} numbers`} value={active === total ? total : `${active} of ${total}`} to={cp('/app/numbers')} testid="stat-numbers" />
      {live && <Stat icon={Radio} label="Calling now" value={s.liveCampaigns} to={cp('/app/live')} testid="stat-live" />}
      <Stat icon={MessageSquare} label="Unread texts" value={s.messagesUnread ?? 0} to={cp('/app/messages')} testid="stat-unread" />
      <Stat icon={Clock} label="Minutes this month" title="Minutes used this month" value={s.minutesUsed ?? '—'} testid="stat-minutes" />
    </div>
  );
}

// Secondary content stays one tap away instead of filling the home screen.
function More({ children }) {
  return (
    <details className="civr-more mt-10" data-testid="dashboard-more">
      <summary className="flex items-center justify-between gap-3 py-3 border-t border-[var(--c-border)]" data-testid="dashboard-more-toggle">
        <span><span className="font-semibold">Do more with CloudIVR</span><span className="block text-sm text-[var(--c-muted)]">Setup checklist, guides, ideas and every product you can add</span></span>
        <ChevronDown className="civr-more-chevron w-5 h-5 text-[var(--c-muted)] transition-transform" />
      </summary>
      <div className="pt-4 space-y-6">{children}</div>
    </details>
  );
}

// At most one promotion on Home, below the account's own activity (first that applies wins).
function Promo({ fresh }) {
  return <div className="civr-promo-slot mt-8" data-testid="dashboard-promo-slot">{!fresh && <TrialCard />}<TopBanner /><CallerIdUpsellCard /><BulkSmsBanner /></div>;
}

export default function Dashboard() {
  const { summary: s } = useShell();
  const { account } = useCivrAuth();
  // Texting-only accounts (Landline to Texting, no calling/mobile number) keep the texting home.
  const fresh = !!s && !((s.numbers?.total || 0) - (s.numbers?.texting || 0));
  const { data: nums } = useApi(s && !fresh ? '/numbers' : null);
  const { data: hosted } = useApi(fresh ? '/hosted-sms' : null);
  const textingOnly = fresh && hosted?.items?.some(x => !['rejected', 'cancelled'].includes(x.status));
  const live = (nums?.numbers || []).some(n => n.status === 'active');
  const firstName = account?.name?.split(' ')[0] || (account?.email ? account.email.split('@')[0].split(/[._+-]/)[0].replace(/^\w/, c => c.toUpperCase()) : '') || 'there';
  return (
    <div data-testid="dashboard-page">
      <PageHeader label="Home" title={`Hi ${firstName}`} sub={textingOnly ? 'Your texting numbers and the latest texts from your customers.' : fresh ? 'Four short steps and your business line is answering calls.' : 'What happened today, and the one thing to do next.'} testid="dashboard-header">
        {s && !fresh && <Link to={cp('/app/buy')} className="civr-btn civr-btn-primary" data-testid="dashboard-buy-number-button"><PlusCircle className="w-4 h-4" />Get a number</Link>}
        {textingOnly && <Link to={cp('/app/texting?add=1')} className="civr-btn civr-btn-primary" data-testid="dashboard-add-texting-button">Add a number</Link>}
      </PageHeader>
      <CallingPausedBanner />
      {s?.pendingVerification > 0 && (
        <Link to={cp('/app/verification')} className="civr-card civr-trace p-6 mb-6 flex items-center gap-4" data-testid="dashboard-verification-alert">
          <ShieldCheck className="w-6 h-6 text-[#fbbf24]" />
          <div className="flex-1"><div className="font-semibold">Finish your number verification</div><div className="text-sm text-[#a1a1aa]">Your payment is held until the carrier gets your details.</div></div>
          <ArrowRight className="w-4 h-4" />
        </Link>
      )}
      {!s || (fresh && !hosted) ? <SkeletonPage header={false} cards={3} rows={3} /> : textingOnly ? <TextingHome items={hosted.items} balance={s.balance} /> : fresh ? (
        <>
          <FirstValue s={s} />
          <More><PurposeHome /><TaskCards nums={[]} /><ProductGrid /></More>
        </>
      ) : (
        <>
          <NextStep s={s} nums={nums?.numbers} />
          <div className="mt-4"><TodayPanel /></div>
          <div className="mt-4"><Stats s={s} /></div>
          <div className="mt-8"><YourNumbers nums={nums?.numbers} balance={s.balance} /></div>
          {live && <div className="mt-8"><ReferNudge where="home" /></div>}
          <Promo fresh={fresh} />
          <More>
            <div className="max-w-xl"><SetupChecklist nums={nums?.numbers} /></div>
            <TaskCards nums={nums?.numbers} />
            <ForYou />
            <ProductGrid />
            <ReviewPrompt />
          </More>
        </>
      )}
    </div>
  );
}
