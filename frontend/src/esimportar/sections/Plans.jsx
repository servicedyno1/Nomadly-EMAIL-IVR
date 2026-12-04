import React from 'react';
import { Check, Globe2 } from 'lucide-react';
import 'flag-icons/css/flag-icons.min.css';
import { ART, EVERYDAY, TRAVEL } from '../content';

const PlanCard = ({ plan, onSelect }) => (
  <div className={`esp-card relative flex flex-col p-7 ${plan.popular ? '!border-2 !border-[#5d7bf8] shadow-[0_0_40px_rgba(93,123,248,0.22)]' : ''}`} data-testid={`esp-plan-${plan.id}`}>
    {plan.popular && <span className="absolute -top-3.5 left-7 rounded-full bg-[#fbbf24] px-3.5 py-1 text-[11px] font-extrabold uppercase tracking-wider text-[#080c18]">Most popular</span>}
    <h3 className="text-xl font-bold">{plan.name}</h3>
    <p className="mt-1.5 text-sm text-[#94a3b8]">{plan.blurb}</p>
    <p className="mt-6 flex items-baseline gap-1"><span className="text-5xl font-extrabold tracking-tight" data-testid={`esp-plan-${plan.id}-price`}>${plan.price}</span><span className="text-sm text-[#64748b]">/{plan.per}</span></p>
    <ul className="mt-6 flex-1 space-y-3">
      {plan.features.map((f) => (
        <li key={f} className="flex items-start gap-2.5 text-sm text-[#cbd5e1]"><Check size={16} className="mt-0.5 shrink-0 text-[#2dd4bf]" />{f}</li>
      ))}
    </ul>
    <button onClick={() => onSelect(plan)} className={`esp-btn mt-8 w-full ${plan.popular ? 'esp-btn-primary' : 'esp-btn-ghost'}`} data-testid={`esp-plan-${plan.id}-select`}>Choose {plan.name}</button>
  </div>
);

const TravelCard = ({ plan, onSelect }) => (
  <button onClick={() => onSelect({ ...plan, per: `${plan.days} days` })} className="esp-card group flex items-center gap-4 p-5 text-left" data-testid={`esp-travel-${plan.id}`}>
    <span className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-full border border-[#1e2b4d] bg-[#16203c]">
      {plan.flag ? <span className={`fi fi-${plan.flag} fis !h-12 !w-12 scale-110`} />
        : plan.flags ? <span className="grid h-full w-full grid-cols-2" data-testid={`esp-travel-${plan.id}-flags`}>{plan.flags.map((f) => <span key={f} className={`fi fi-${f} fis !h-6 !w-6`} />)}</span>
        : <Globe2 size={22} className="text-[#8ba1ff]" />}
    </span>
    <span className="flex-1">
      <span className="block font-bold">{plan.name}</span>
      <span className="block text-sm text-[#94a3b8]">{plan.data} · {plan.days} days</span>
    </span>
    <span className="text-right">
      <span className="block text-2xl font-extrabold" data-testid={`esp-travel-${plan.id}-price`}>${plan.price}</span>
      <span className="block text-xs font-semibold text-[#8ba1ff] opacity-70 transition-opacity group-hover:opacity-100">Choose →</span>
    </span>
  </button>
);

export const Plans = ({ onSelect }) => (
  <section id="plans" className="relative scroll-mt-20 py-20 lg:py-28" data-testid="esp-plans">
    <div className="mx-auto max-w-7xl px-5 lg:px-10">
      <p className="esp-label">Plans</p>
      <h2 className="mt-3 max-w-2xl text-3xl font-bold tracking-tight sm:text-4xl">Plans for home <span className="esp-serif text-[#c7d2ff]">and away.</span></h2>
      <p className="mt-4 max-w-xl text-[#94a3b8]">Everyday mobile plans</p>
      <div className="mt-10 grid gap-6 md:grid-cols-3">
        {EVERYDAY.map((p) => <PlanCard key={p.id} plan={p} onSelect={onSelect} />)}
      </div>
    </div>
    <div id="travel" className="mx-auto mt-24 max-w-7xl scroll-mt-24 px-5 lg:px-10">
      <div className="grid items-stretch gap-8 lg:grid-cols-[0.95fr_1.05fr]">
        <div className="esp-frame min-h-[260px] -rotate-[0.8deg]" data-testid="esp-travel-art">
          <img src={ART.travel} alt="Coastal towns at blue hour, painted in gouache" />
        </div>
        <div>
          <p className="esp-label">Travel eSIM</p>
          <h3 className="mt-3 text-2xl font-bold tracking-tight sm:text-3xl">Travel data, ready before you land.</h3>
          <p className="mt-3 text-[#94a3b8]">Keep your home line for calls and texts; let a travel eSIM handle the data.</p>
          <div className="mt-7 grid gap-4 sm:grid-cols-2">
            {TRAVEL.map((p) => <TravelCard key={p.id} plan={p} onSelect={onSelect} />)}
          </div>
        </div>
      </div>
      <p className="mt-8 text-xs text-[#64748b]" data-testid="esp-pricing-note">Sample plans and pricing shown. Final plans, coverage and prices are confirmed at launch.</p>
    </div>
  </section>
);
