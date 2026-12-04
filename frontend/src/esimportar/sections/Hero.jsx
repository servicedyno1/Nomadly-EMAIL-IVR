import React from 'react';
import { ArrowRight, Signal } from 'lucide-react';
import { ART, STATS } from '../content';
import { scrollToId } from './Header';

export const Hero = () => (
  <section className="relative pt-32 pb-20 lg:pt-40 lg:pb-28" data-testid="esp-hero">
    <div className="esp-bloom h-[420px] w-[420px] bg-[#5d7bf8] -left-32 top-10" />
    <div className="esp-bloom h-[360px] w-[360px] bg-[#2dd4bf] right-0 top-40" />
    <div className="relative mx-auto grid max-w-7xl items-center gap-14 px-5 lg:grid-cols-[1.1fr_0.9fr] lg:px-10">
      <div>
        <span className="esp-rise inline-flex items-center gap-2 rounded-full border border-[#5d7bf8]/40 bg-[#0f1629]/80 px-4 py-2 text-xs font-bold tracking-wide text-[#8ba1ff] backdrop-blur" data-testid="esp-hero-badge">
          <Signal size={14} /> Voice · Text · Data · Travel eSIM
        </span>
        <h1 className="esp-rise mt-7 text-4xl font-extrabold leading-[1.05] tracking-tight sm:text-5xl lg:text-6xl" style={{ animationDelay: '0.1s' }} data-testid="esp-hero-title">
          Your mobile plan,<br />as an <span className="esp-brush esp-serif text-[#c7d2ff]">eSIM.</span>
        </h1>
        <p className="esp-rise mt-6 max-w-xl text-base leading-relaxed text-[#94a3b8] sm:text-lg" style={{ animationDelay: '0.2s' }}>
          Everyday plans with talk, text and data — plus travel data for 180+ countries. Buy online, scan a QR code and you're connected in minutes.
        </p>
        <div className="esp-rise mt-9 flex flex-wrap gap-3" style={{ animationDelay: '0.3s' }}>
          <button onClick={() => scrollToId('plans')} className="esp-btn esp-btn-primary" data-testid="esp-hero-see-plans">See plans <ArrowRight size={17} /></button>
          <button onClick={() => scrollToId('how')} className="esp-btn esp-btn-ghost" data-testid="esp-hero-how">How it works</button>
        </div>
        <dl className="esp-rise mt-12 grid max-w-md grid-cols-3 gap-6 border-t border-[#1e2b4d] pt-7" style={{ animationDelay: '0.4s' }} data-testid="esp-hero-stats">
          {STATS.map((s) => (
            <div key={s.label}>
              <dt className="text-2xl font-extrabold text-white sm:text-3xl">{s.value}</dt>
              <dd className="mt-1 text-xs text-[#64748b] sm:text-sm">{s.label}</dd>
            </div>
          ))}
        </dl>
      </div>
      <div className="esp-rise relative mx-auto w-full max-w-md" style={{ animationDelay: '0.25s' }}>
        <div className="esp-frame esp-float aspect-[848/1264] rotate-[1.5deg]" data-testid="esp-hero-art">
          <img src={ART.hero} alt="Traveler holding a phone by an airplane window, painted in gouache" />
        </div>
        <div className="esp-card absolute -left-6 bottom-12 flex items-center gap-3 px-4 py-3 !rounded-2xl sm:-left-12" data-testid="esp-hero-chip">
          <span className="h-2.5 w-2.5 rounded-full bg-[#2dd4bf] shadow-[0_0_12px_#2dd4bf]" />
          <span className="text-sm font-semibold">eSIM active · 5G</span>
        </div>
      </div>
    </div>
  </section>
);
