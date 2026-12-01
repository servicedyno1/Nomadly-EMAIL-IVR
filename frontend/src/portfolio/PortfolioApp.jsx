import { useEffect, useState, lazy, Suspense } from 'react';
import { Routes, Route, Link, NavLink, useLocation } from 'react-router-dom';
import { Menu, X, ArrowUpRight } from 'lucide-react';
import { Toaster } from 'sonner';
import { pp, API } from './paths';
import { ContentContext } from './content';
import Home from './pages/Home';
import CaseStudy from './pages/CaseStudy';
import { Services, Process, About } from './pages/Info';
import Start from './pages/Start';
import './portfolio.css';

const Owner = lazy(() => import('./owner/Owner'));

const NAV = [
  ['/', 'Work'],
  ['/what-i-build', 'What I build'],
  ['/how-i-work', 'How I work'],
  ['/about', 'About'],
];

const Header = ({ name }) => {
  const [open, setOpen] = useState(false);
  const { pathname } = useLocation();
  useEffect(() => setOpen(false), [pathname]);
  return (
    <header className="pf-header" data-testid="pf-header">
      <div className="pf-wrap pf-header__row">
        <Link to={pp('/')} className="pf-brand" data-testid="pf-brand"><span className="pf-brand__dot" />{name}</Link>
        <nav className={`pf-nav ${open ? 'is-open' : ''}`} data-testid="pf-nav">
          {NAV.map(([to, label]) => (
            <NavLink key={to} to={pp(to)} end className="pf-nav__link" data-testid={`pf-nav-${label.toLowerCase().replace(/ /g, '-')}`}>{label}</NavLink>
          ))}
        </nav>
        <Link to={pp('/start')} className="pf-btn pf-btn--accent pf-header__cta" data-testid="pf-header-start-btn">Start a project</Link>
        <button className="pf-menu" onClick={() => setOpen(!open)} aria-label="Menu" data-testid="pf-menu-btn">{open ? <X size={20} /> : <Menu size={20} />}</button>
      </div>
    </header>
  );
};

const Footer = ({ name }) => (
  <footer className="pf-footer" data-testid="pf-footer">
    <div className="pf-wrap pf-footer__row">
      <div>
        <p className="pf-footer__big">Have something to build?</p>
        <Link to={pp('/start')} className="pf-link-arrow" data-testid="pf-footer-quote-link">Request a quote <ArrowUpRight size={18} /></Link>
      </div>
      <div className="pf-footer__meta">
        <span>© {new Date().getFullYear()} {name}</span>
        <Link to={pp('/owner')} data-testid="pf-footer-owner-link">Owner sign-in</Link>
      </div>
    </div>
  </footer>
);

export default function PortfolioApp() {
  const [content, setContent] = useState(null);
  const [failed, setFailed] = useState(false);
  const { pathname } = useLocation();

  const load = () => fetch(`${API}/content`).then((r) => r.json()).then(setContent).catch(() => setFailed(true));
  useEffect(() => { load(); }, []);
  useEffect(() => { window.scrollTo(0, 0); }, [pathname]);
  useEffect(() => { if (content) document.title = `${content.site_name} — developer for hire`; }, [content]);

  if (failed) return <div className="pf"><p className="pf-wrap pf-pad" data-testid="pf-load-error">The site could not load. Please refresh the page.</p></div>;
  if (!content) return <div className="pf pf-loading" data-testid="pf-loading" />;

  return (
    <ContentContext.Provider value={{ ...content, reload: load }}>
      <div className="pf" data-testid="pf-root">
        <Header name={content.site_name} />
        <main>
          <Suspense fallback={null}>
            <Routes>
              <Route index element={<Home />} />
              <Route path="work/:slug" element={<CaseStudy />} />
              <Route path="what-i-build" element={<Services />} />
              <Route path="how-i-work" element={<Process />} />
              <Route path="about" element={<About />} />
              <Route path="start" element={<Start />} />
              <Route path="owner" element={<Owner />} />
              <Route path="*" element={<Home />} />
            </Routes>
          </Suspense>
        </main>
        <Footer name={content.site_name} />
        <Toaster position="bottom-right" richColors />
      </div>
    </ContentContext.Provider>
  );
}
