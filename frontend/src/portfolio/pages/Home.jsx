import { Link } from 'react-router-dom';
import { ArrowRight, ArrowUpRight } from 'lucide-react';
import { pp } from '../paths';
import { useContent, SERVICES, STEPS } from '../content';

export const Shot = ({ src, alt, url }) => (
  <figure className="pf-shot">
    <div className="pf-shot__bar"><i /><i /><i /><span>{url.replace(/^https?:\/\//, '')}</span></div>
    <img src={src} alt={alt} loading="lazy" />
  </figure>
);

const ProjectRow = ({ p, i }) => (
  <article className={`pf-project ${i % 2 ? 'pf-project--flip' : ''}`} data-testid={`pf-project-${p.slug}`}>
    <div className="pf-project__text">
      <span className="pf-mono">0{i + 1} / {p.role}</span>
      <h3 className="pf-project__name">{p.name}</h3>
      <p className="pf-project__tag">{p.tagline}</p>
      <div className="pf-project__links">
        <Link to={pp(`/work/${p.slug}`)} className="pf-link-arrow" data-testid={`pf-project-${p.slug}-case-link`}>Read the case study <ArrowRight size={18} /></Link>
        <a href={p.url} target="_blank" rel="noreferrer" className="pf-link-quiet" data-testid={`pf-project-${p.slug}-live-link`}>Visit live site <ArrowUpRight size={15} /></a>
      </div>
    </div>
    <Link to={pp(`/work/${p.slug}`)} className="pf-project__shot" aria-label={`${p.name} case study`}>
      <Shot src={p.screenshots[0]} alt={`${p.name} home page`} url={p.url} />
    </Link>
  </article>
);

export default function Home() {
  const c = useContent();
  return (
    <div data-testid="pf-home">
      <section className="pf-wrap pf-hero">
        <div className="pf-hero__main">
          <p className="pf-eyebrow pf-rise" style={{ animationDelay: '0ms' }}>Solo developer for hire</p>
          <h1 className="pf-h1 pf-rise" style={{ animationDelay: '80ms' }} data-testid="pf-hero-headline">{c.headline}</h1>
          <p className="pf-lead pf-rise" style={{ animationDelay: '160ms' }} data-testid="pf-hero-intro">{c.intro}</p>
          <div className="pf-hero__cta pf-rise" style={{ animationDelay: '240ms' }}>
            <Link to={pp('/start')} className="pf-btn pf-btn--accent pf-btn--lg" data-testid="pf-hero-start-btn">Start a project <ArrowRight size={18} /></Link>
            <a href="#work" className="pf-btn pf-btn--ghost pf-btn--lg" data-testid="pf-hero-work-btn">See the work</a>
          </div>
        </div>
        <ol className="pf-index pf-rise" style={{ animationDelay: '320ms' }} data-testid="pf-hero-index">
          {c.projects.map((p, i) => (
            <li key={p.slug}>
              <Link to={pp(`/work/${p.slug}`)} data-testid={`pf-index-${p.slug}`}>
                <span className="pf-mono">0{i + 1}</span><b>{p.name}</b><em>{p.tagline}</em>
              </Link>
            </li>
          ))}
        </ol>
      </section>

      <section id="work" className="pf-wrap pf-section">
        <p className="pf-eyebrow">The work</p>
        <h2 className="pf-h2">Four products, all live. Open any of them and try it.</h2>
        {c.projects.map((p, i) => <ProjectRow key={p.slug} p={p} i={i} />)}
      </section>

      <section className="pf-band">
        <div className="pf-wrap pf-split">
          <div>
            <p className="pf-eyebrow">What I build</p>
            <ul className="pf-plainlist" data-testid="pf-home-services">
              {SERVICES.map((s) => <li key={s.id}>{s.title}</li>)}
            </ul>
            <Link to={pp('/what-i-build')} className="pf-link-arrow" data-testid="pf-home-services-link">More on each <ArrowRight size={18} /></Link>
          </div>
          <div>
            <p className="pf-eyebrow">How I work</p>
            <ol className="pf-plainlist pf-plainlist--num" data-testid="pf-home-steps">
              {STEPS.map((s) => <li key={s.title}>{s.title}</li>)}
            </ol>
            <Link to={pp('/how-i-work')} className="pf-link-arrow" data-testid="pf-home-process-link">Step by step <ArrowRight size={18} /></Link>
          </div>
        </div>
      </section>
    </div>
  );
}
