import React, { useEffect, useState } from 'react';
import { Routes, Route } from 'react-router-dom';
import { LegalPage } from './sections/Legal';
import { Mail } from 'lucide-react';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '../components/ui/dialog';
import './esimportar.css';
import { BRAND } from './content';
import { Header } from './sections/Header';
import { Hero } from './sections/Hero';
import { Plans } from './sections/Plans';
import { Steps, Why } from './sections/Steps';
import { Faq, Cta, Footer } from './sections/Faq';

// Online checkout arrives in phase 2; until then a plan pick leads to contact.
const PlanDialog = ({ plan, onClose }) => (
  <Dialog open={!!plan} onOpenChange={(o) => !o && onClose()}>
    <DialogContent style={{ fontFamily: "'Plus Jakarta Sans', sans-serif" }} className="esp-vars border-[#1e2b4d] bg-[#0f1629] text-white sm:max-w-md" data-testid="esp-plan-dialog">
      {plan && (
        <>
          <DialogHeader>
            <DialogTitle className="text-2xl font-extrabold" data-testid="esp-plan-dialog-title">{plan.name}</DialogTitle>
            <DialogDescription className="text-[#94a3b8]">${plan.price} / {plan.per}</DialogDescription>
          </DialogHeader>
          <p className="text-sm leading-relaxed text-[#cbd5e1]">Online checkout is opening soon. Send us a note and we'll set this plan up for you.</p>
          <a href={`mailto:${BRAND.email}?subject=${encodeURIComponent(`${plan.name} eSIM plan`)}`} className="esp-btn esp-btn-primary w-full" data-testid="esp-plan-dialog-email"><Mail size={17} /> Email us about {plan.name}</a>
        </>
      )}
    </DialogContent>
  </Dialog>
);

const Landing = () => {
  const [plan, setPlan] = useState(null);
  useEffect(() => { document.title = `${BRAND.name} — Your mobile plan, as an eSIM`; }, []);
  return (
    <>
      <Header />
      <main>
        <Hero />
        <Plans onSelect={setPlan} />
        <Steps />
        <Why />
        <Faq />
        <Cta />
      </main>
      <Footer />
      <PlanDialog plan={plan} onClose={() => setPlan(null)} />
    </>
  );
};

export default function EsimportarApp() {
  useEffect(() => {
    const B = '/esimportar';
    const links = [
      ['icon', `${B}/favicon.svg`, 'image/svg+xml'],
      ['icon', `${B}/favicon.ico`, 'image/x-icon'],
      ['apple-touch-icon', `${B}/apple-touch-icon.png`, null],
      ['manifest', `${B}/site.webmanifest`, null],
    ];
    const added = [];
    links.forEach(([rel, href, type]) => {
      document.querySelectorAll(`link[rel="${rel}"]`).forEach((l) => l.remove());
      const l = document.createElement('link');
      l.rel = rel; l.href = href; if (type) l.type = type;
      document.head.appendChild(l); added.push(l);
    });
    let theme = document.querySelector('meta[name="theme-color"]');
    const prevTheme = theme?.getAttribute('content');
    if (theme) theme.setAttribute('content', '#080c18');
    return () => { added.forEach((l) => l.remove()); if (theme && prevTheme) theme.setAttribute('content', prevTheme); };
  }, []);
  return (
    <div className="esp" data-testid="esimportar-site">
      <Routes>
        {['privacy', 'terms', 'refund'].map((d) => <Route key={d} path={d} element={<LegalPage doc={d} />} />)}
        <Route path="*" element={<Landing />} />
      </Routes>
    </div>
  );
}
