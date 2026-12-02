import React from 'react';
import { Link } from 'react-router-dom';
import { Check, ArrowRight, Lock } from 'lucide-react';
import { startPrice } from '../../api';
import { useShell } from '../../Shell';
import { cp } from '../../paths';

// New accounts: one path to the first "it works" moment — free call, number, answering, ring test.
export function FirstValue({ s }) {
  const { catalog } = useShell();
  const from = startPrice(catalog);
  const steps = [
    { id: 'free-call', done: !s?.ivrTrial, title: 'Hear it work with a free call', sub: 'We call your phone with an automated message. No number or payment needed.', to: '/app/quick-call', cta: 'Make my free call' },
    { id: 'number', done: false, title: 'Get your business number', sub: `USA, Canada, UK and more${from ? ` · plans from ${from}/month` : ''}. Most numbers are live in about a minute.`, to: '/app/buy', cta: 'Get a number' },
    { id: 'answer', done: false, locked: true, title: 'Choose how it answers', sub: 'Forward to your phone, a keypad menu, voicemail or an AI receptionist.' },
    { id: 'ring', done: false, locked: true, title: 'Ring it to test', sub: 'Call your new number and hear exactly what your customers will.' },
  ];
  const current = steps.findIndex(x => !x.done);
  return (
    <section className="civr-card p-6 md:p-8 civr-rise" aria-label="Get started" data-testid="home-first-value">
      <div className="civr-label">Get started · about 5 minutes</div>
      <div className="font-display text-2xl font-bold mt-1">From sign-up to your first call</div>
      <ol className="mt-6 flex flex-col gap-3">
        {steps.map((x, i) => {
          const active = i === current;
          return (
            <li key={x.id} className={`flex flex-wrap sm:flex-nowrap items-center gap-4 rounded-xl border p-4 md:p-5 transition-colors ${active ? 'border-[#818cf8]/50 bg-[#818cf8]/5' : 'border-[var(--c-border)]'}`} data-testid={`first-value-step-${x.id}`} data-state={x.done ? 'done' : active ? 'current' : 'todo'}>
              <span className={`w-9 h-9 rounded-full grid place-items-center font-mono text-sm shrink-0 ${x.done ? 'bg-[#34d399] text-[#052e1f]' : active ? 'border-2 border-[#818cf8] text-[#818cf8]' : 'border border-[var(--c-border-hover,#333)] text-[var(--c-muted)]'}`}>{x.done ? <Check className="w-4 h-4" /> : i + 1}</span>
              <div className="flex-1 min-w-0"><div className={`font-semibold ${x.done ? 'text-[var(--c-muted)] line-through decoration-1' : ''}`}>{x.title}</div><div className="text-sm text-[var(--c-muted)] mt-0.5">{x.sub}</div></div>
              {x.to && !x.done && <Link to={cp(x.to)} className={`civr-btn w-full sm:w-auto ${active ? 'civr-btn-primary' : 'civr-btn-ghost'}`} data-testid={`first-value-${x.id}-button`}>{x.cta}<ArrowRight className="w-4 h-4" /></Link>}
              {x.locked && <span className="text-xs text-[var(--c-muted)] inline-flex items-center gap-1" data-testid={`first-value-${x.id}-locked`}><Lock className="w-3.5 h-3.5" />After your number</span>}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
