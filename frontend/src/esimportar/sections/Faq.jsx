import React from 'react';
import { Mail } from 'lucide-react';
import { Accordion, AccordionItem, AccordionTrigger, AccordionContent } from '../../components/ui/accordion';
import { BRAND, FAQ } from '../content';
import { Link } from 'react-router-dom';
import { ESP_BASE } from '../paths';
import { Logo } from './Header';

export const Faq = () => (
  <section id="faq" className="scroll-mt-20 py-20 lg:py-28" data-testid="esp-faq">
    <div className="mx-auto grid max-w-7xl gap-10 px-5 lg:grid-cols-[0.7fr_1.3fr] lg:px-10">
      <div>
        <p className="esp-label">FAQ</p>
        <h2 className="mt-3 text-3xl font-bold tracking-tight sm:text-4xl">Questions, <span className="esp-serif text-[#c7d2ff]">answered.</span></h2>
      </div>
      <Accordion type="single" collapsible className="space-y-3">
        {FAQ.map((f, i) => (
          <AccordionItem key={f.q} value={`q${i}`} className="esp-card !border-b border-[#1e2b4d] px-6 hover:!translate-y-0" data-testid={`esp-faq-item-${i}`}>
            <AccordionTrigger className="py-5 text-left text-base font-semibold hover:no-underline" data-testid={`esp-faq-trigger-${i}`}>{f.q}</AccordionTrigger>
            <AccordionContent className="pb-5 text-sm leading-relaxed text-[#94a3b8]">{f.a}</AccordionContent>
          </AccordionItem>
        ))}
      </Accordion>
    </div>
  </section>
);

export const Cta = () => (
  <section className="mx-auto max-w-7xl px-5 pb-20 lg:px-10" data-testid="esp-cta">
    <div className="relative overflow-hidden rounded-[1.75rem] bg-[#4262ea] px-8 py-14 sm:px-14">
      <div className="esp-bloom !opacity-40 h-[340px] w-[340px] bg-[#8ba1ff] -right-20 -top-24" />
      <div className="esp-bloom !opacity-30 h-[260px] w-[260px] bg-[#2dd4bf] left-1/3 -bottom-32" />
      <div className="relative flex flex-col gap-8 md:flex-row md:items-center md:justify-between">
        <div>
          <h2 className="text-3xl font-extrabold tracking-tight sm:text-4xl">Ready for your <span className="esp-serif">next trip?</span></h2>
          <p className="mt-3 max-w-md text-[#dbe3ff]">Questions about plans, coverage or your phone? Write to us and a real person will reply.</p>
        </div>
        <a href={`mailto:${BRAND.email}`} className="esp-btn bg-white text-[#1e2b8f] hover:bg-[#eef1ff] shrink-0" data-testid="esp-cta-email"><Mail size={17} /> {BRAND.email}</a>
      </div>
    </div>
  </section>
);

export const Footer = () => (
  <footer className="border-t border-[#1e2b4d] py-12" data-testid="esp-footer">
    <div className="mx-auto flex max-w-7xl px-5 lg:px-10 flex-col gap-8 md:flex-row md:items-start md:justify-between">
      <div>
        <Logo />
        <address className="mt-4 not-italic text-sm leading-relaxed text-[#64748b]" data-testid="esp-footer-address">
          {BRAND.legal}<br />{BRAND.address[0]}<br />{BRAND.address[1]}
        </address>
      </div>
      <div className="flex flex-col gap-3 text-sm md:items-end">
        <nav className="flex flex-wrap gap-5 text-[#94a3b8]">
          <Link to={`${ESP_BASE}/privacy`} className="hover:text-white" data-testid="esp-footer-privacy">Privacy Policy</Link>
          <Link to={`${ESP_BASE}/terms`} className="hover:text-white" data-testid="esp-footer-terms">Terms of Service</Link>
          <Link to={`${ESP_BASE}/refund`} className="hover:text-white" data-testid="esp-footer-refund">Refund Policy</Link>
        </nav>
        <p className="text-[#64748b]">© {new Date().getFullYear()} {BRAND.legal}. All rights reserved.</p>
      </div>
    </div>
  </footer>
);
