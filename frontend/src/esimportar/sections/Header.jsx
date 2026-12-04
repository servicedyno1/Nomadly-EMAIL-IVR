import React, { useEffect, useState } from 'react';
import { Menu, X } from 'lucide-react';
import { BRAND, NAV } from '../content';

export const scrollToId = (id) => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });

export const Logo = () => (
  <span className="flex items-center gap-2.5" data-testid="esp-logo">
    <span className="relative h-8 w-8 rounded-full bg-[radial-gradient(circle_at_30%_30%,#8ba1ff,#4262ea_60%,#1e2b4d)] shadow-[0_0_20px_rgba(93,123,248,0.5)]">
      <span className="absolute inset-[9px] rounded-full border-2 border-white/80" />
    </span>
    <span className="text-lg font-extrabold tracking-tight">ESIM<span className="text-[#8ba1ff]">PORTAR</span></span>
  </span>
);

export const Header = () => {
  const [open, setOpen] = useState(false);
  const [solid, setSolid] = useState(false);
  useEffect(() => {
    const onScroll = () => setSolid(window.scrollY > 24);
    window.addEventListener('scroll', onScroll);
    return () => window.removeEventListener('scroll', onScroll);
  }, []);
  const go = (id) => { setOpen(false); scrollToId(id); };
  return (
    <header data-testid="esp-header" className={`fixed inset-x-0 top-0 z-50 transition-[background-color,border-color] duration-300 border-b ${solid || open ? 'bg-[#080c18]/85 backdrop-blur-xl border-[#1e2b4d]/70' : 'bg-transparent border-transparent'}`}>
      <div className="mx-auto flex max-w-7xl items-center justify-between px-5 py-4 lg:px-10">
        <button onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })} aria-label={BRAND.name} data-testid="esp-logo-btn"><Logo /></button>
        <nav className="hidden items-center gap-8 md:flex">
          {NAV.map((n) => (
            <button key={n.id} onClick={() => go(n.id)} data-testid={`esp-nav-${n.id}`} className="text-sm font-semibold text-[#94a3b8] transition-colors hover:text-white">{n.label}</button>
          ))}
          <button onClick={() => go('plans')} className="esp-btn esp-btn-primary !py-2.5 !px-5 !text-sm" data-testid="esp-nav-get-esim">Get an eSIM</button>
        </nav>
        <button className="md:hidden p-2" onClick={() => setOpen(!open)} data-testid="esp-mobile-menu-toggle" aria-label="Menu">{open ? <X size={22} /> : <Menu size={22} />}</button>
      </div>
      {open && (
        <div className="md:hidden border-t border-[#1e2b4d] px-5 pb-6 pt-2" data-testid="esp-mobile-menu">
          {NAV.map((n) => (
            <button key={n.id} onClick={() => go(n.id)} data-testid={`esp-mobile-nav-${n.id}`} className="block w-full py-3 text-left text-base font-semibold text-[#cbd5e1]">{n.label}</button>
          ))}
          <button onClick={() => go('plans')} className="esp-btn esp-btn-primary mt-3 w-full" data-testid="esp-mobile-get-esim">Get an eSIM</button>
        </div>
      )}
    </header>
  );
};
