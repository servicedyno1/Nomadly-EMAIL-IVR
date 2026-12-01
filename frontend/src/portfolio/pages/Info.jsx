import { Link } from 'react-router-dom';
import { ArrowRight } from 'lucide-react';
import { pp } from '../paths';
import { useContent, SERVICES, STEPS } from '../content';

const Quote = ({ id }) => (
  <div className="pf-quote">
    <p className="pf-h2">No price list. Every project gets its own quote.</p>
    <Link to={pp('/start')} className="pf-btn pf-btn--accent pf-btn--lg" data-testid={`pf-${id}-quote-btn`}>Request a quote <ArrowRight size={18} /></Link>
  </div>
);

export const Services = () => (
  <div className="pf-wrap pf-page" data-testid="pf-services-page">
    <p className="pf-eyebrow pf-rise">What I build</p>
    <h1 className="pf-h1 pf-rise">The kinds of work I take on, each one already shipped.</h1>
    <div className="pf-rows">
      {SERVICES.map((s, i) => (
        <section key={s.id} className="pf-row" data-testid={`pf-service-${s.id}`}>
          <span className="pf-mono">0{i + 1}</span>
          <h2>{s.title}</h2>
          <div><p>{s.text}</p><p className="pf-mono pf-row__seen">Seen in: {s.seen}</p></div>
        </section>
      ))}
    </div>
    <Quote id="services" />
  </div>
);

export const Process = () => (
  <div className="pf-wrap pf-page" data-testid="pf-process-page">
    <p className="pf-eyebrow pf-rise">How I work</p>
    <h1 className="pf-h1 pf-rise">From first call to launch, in five steps.</h1>
    <div className="pf-rows">
      {STEPS.map((s, i) => (
        <section key={s.title} className="pf-row" data-testid={`pf-step-${i + 1}`}>
          <span className="pf-mono">Step {i + 1}</span>
          <h2>{s.title}</h2>
          <div><p>{s.text}</p></div>
        </section>
      ))}
    </div>
    <Quote id="process" />
  </div>
);

export const About = () => {
  const c = useContent();
  return (
    <div className="pf-wrap pf-page" data-testid="pf-about-page">
      <p className="pf-eyebrow pf-rise">About</p>
      <h1 className="pf-h1 pf-rise" data-testid="pf-about-title">{c.owner_name ? `I'm ${c.owner_name}.` : 'One developer, start to finish.'}</h1>
      <div className="pf-about" data-testid="pf-about-text">
        {c.about.split(/\n\s*\n/).map((para) => <p key={para}>{para}</p>)}
      </div>
      <Quote id="about" />
    </div>
  );
};
