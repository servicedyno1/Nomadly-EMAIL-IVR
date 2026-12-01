import { Link, useParams, Navigate } from 'react-router-dom';
import { ArrowRight, ArrowUpRight, Check } from 'lucide-react';
import { pp } from '../paths';
import { useContent } from '../content';
import { Shot } from './Home';

export default function CaseStudy() {
  const { slug } = useParams();
  const { projects } = useContent();
  const i = projects.findIndex((p) => p.slug === slug);
  if (i < 0) return <Navigate to={pp('/')} replace />;
  const p = projects[i];
  const next = projects[(i + 1) % projects.length];

  return (
    <article className="pf-wrap pf-case" data-testid={`pf-case-${p.slug}`}>
      <header className="pf-case__head pf-rise">
        <p className="pf-eyebrow">Case study 0{i + 1} · {p.role}</p>
        <h1 className="pf-h1" data-testid="pf-case-title">{p.name}</h1>
        <p className="pf-lead">{p.tagline}</p>
        <a href={p.url} target="_blank" rel="noreferrer" className="pf-btn pf-btn--ghost" data-testid="pf-case-live-link">
          {p.url.replace(/^https?:\/\//, '')} <ArrowUpRight size={16} />
        </a>
      </header>

      <Shot src={p.screenshots[0]} alt={`${p.name} home page`} url={p.url} />

      <div className="pf-case__body">
        <section>
          <h2 className="pf-mono">The problem</h2>
          <p data-testid="pf-case-problem">{p.problem}</p>
        </section>
        <section>
          <h2 className="pf-mono">What was built</h2>
          <p data-testid="pf-case-built">{p.built}</p>
        </section>
        <section className="pf-case__features">
          <h2 className="pf-mono">Main features</h2>
          <ul data-testid="pf-case-features">
            {p.features.map((f) => <li key={f}><Check size={16} />{f}</li>)}
          </ul>
        </section>
      </div>

      {p.screenshots[1] && <Shot src={p.screenshots[1]} alt={`${p.name} public page`} url={p.url} />}

      <div className="pf-case__end">
        <div>
          <p className="pf-h2">Need something like {p.name}?</p>
          <Link to={pp('/start')} className="pf-btn pf-btn--accent pf-btn--lg" data-testid="pf-case-quote-btn">Request a quote <ArrowRight size={18} /></Link>
        </div>
        <Link to={pp(`/work/${next.slug}`)} className="pf-case__next" data-testid="pf-case-next-link">
          <span className="pf-mono">Next case study</span>
          <b>{next.name} <ArrowRight size={22} /></b>
        </Link>
      </div>
    </article>
  );
}
