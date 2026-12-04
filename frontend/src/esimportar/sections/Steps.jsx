import React from 'react';
import { Receipt, Zap, Smartphone, LifeBuoy } from 'lucide-react';
import { ART, STEPS, WHY } from '../content';

const ICONS = { receipt: Receipt, zap: Zap, phone: Smartphone, support: LifeBuoy };

export const Steps = () => (
  <section id="how" className="relative scroll-mt-20 py-20 lg:py-28" data-testid="esp-how">
    <div className="esp-bloom h-[380px] w-[380px] bg-[#a78bfa] right-10 top-20" />
    <div className="relative mx-auto grid max-w-7xl gap-12 px-5 lg:grid-cols-[1fr_0.85fr] lg:px-10">
      <div>
        <p className="esp-label">How it works</p>
        <h2 className="mt-3 text-3xl font-bold tracking-tight sm:text-4xl">Connected in <span className="esp-serif text-[#c7d2ff]">three steps.</span></h2>
        <ol className="mt-10 space-y-5">
          {STEPS.map((s) => (
            <li key={s.n} className="esp-card flex gap-5 p-6" data-testid={`esp-step-${s.n}`}>
              <span className="esp-serif text-4xl leading-none text-[#5d7bf8]">{s.n}</span>
              <span>
                <span className="block text-lg font-bold">{s.title}</span>
                <span className="mt-1.5 block text-sm leading-relaxed text-[#94a3b8]">{s.text}</span>
              </span>
            </li>
          ))}
        </ol>
      </div>
      <div className="esp-frame aspect-square self-center rotate-[1deg]" data-testid="esp-how-art">
        <img src={ART.qr} alt="Phone, passport and boarding pass on a desk, painted in gouache" />
      </div>
    </div>
  </section>
);

export const Why = () => (
  <section className="py-20 lg:py-28" data-testid="esp-why">
    <div className="mx-auto max-w-7xl px-5 lg:px-10">
      <p className="esp-label">Why ESIMPORTAR</p>
      <h2 className="mt-3 max-w-2xl text-3xl font-bold tracking-tight sm:text-4xl">Why people choose us.</h2>
      <div className="mt-10 grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
        {WHY.map((w, i) => {
          const Icon = ICONS[w.icon];
          return (
            <div key={w.title} className={`esp-card p-7 ${i % 2 ? 'lg:translate-y-8' : ''}`} data-testid={`esp-why-${w.icon}`}>
              <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-[#5d7bf8]/15 text-[#8ba1ff]"><Icon size={20} /></span>
              <h3 className="mt-5 text-lg font-bold">{w.title}</h3>
              <p className="mt-2 text-sm leading-relaxed text-[#94a3b8]">{w.text}</p>
            </div>
          );
        })}
      </div>
    </div>
  </section>
);
