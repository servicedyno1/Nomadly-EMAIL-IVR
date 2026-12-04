import React, { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { BRAND } from '../content';
import { LEGAL, UPDATED } from '../legal';
import { ESP_BASE } from '../paths';
import { Logo } from './Header';

export const LegalPage = ({ doc }) => {
  const d = LEGAL[doc];
  useEffect(() => { window.scrollTo(0, 0); document.title = `${d.title} — ${BRAND.name}`; }, [d]);
  return (
    <div className="relative min-h-screen" data-testid={`esp-legal-${doc}`}>
      <div className="esp-bloom h-[380px] w-[380px] bg-[#5d7bf8] -left-32 top-0" />
      <header className="relative mx-auto flex max-w-3xl items-center justify-between px-5 py-6">
        <Link to={ESP_BASE || '/'} data-testid="esp-legal-logo"><Logo /></Link>
        <Link to={ESP_BASE || '/'} className="esp-btn esp-btn-ghost !py-2 !px-4 !text-sm" data-testid="esp-legal-back"><ArrowLeft size={15} /> Home</Link>
      </header>
      <main className="relative mx-auto max-w-3xl px-5 pb-20 pt-8">
        <p className="esp-label">Last updated {UPDATED}</p>
        <h1 className="mt-3 text-4xl font-extrabold tracking-tight sm:text-5xl" data-testid="esp-legal-title">{d.title}</h1>
        <p className="mt-6 leading-relaxed text-[#cbd5e1]">{d.intro}</p>
        <div className="mt-10 space-y-8">
          {d.sections.map(([h, t]) => (
            <section key={h}>
              <h2 className="text-lg font-bold">{h}</h2>
              <p className="mt-2 leading-relaxed text-[#94a3b8]">{t}</p>
            </section>
          ))}
        </div>
        <div className="esp-card mt-12 p-6 hover:!translate-y-0">
          <h2 className="font-bold">Contact</h2>
          <p className="mt-2 text-sm leading-relaxed text-[#94a3b8]">
            {BRAND.legal}, {BRAND.address.join(', ')}<br />
            <a href={`mailto:${BRAND.email}`} className="text-[#8ba1ff] hover:underline" data-testid="esp-legal-email">{BRAND.email}</a>
          </p>
        </div>
      </main>
    </div>
  );
};
