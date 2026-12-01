import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { CalendarClock, CheckCircle2, ArrowRight } from 'lucide-react';
import { pp, API } from '../paths';
import { useContent } from '../content';

const EMPTY = { name: '', email: '', message: '', budget: '', timeline: '', website: '' };

const errorText = (data) => {
  if (typeof data?.detail === 'string') return data.detail;
  const first = data?.detail?.[0];
  if (first?.loc?.includes('email')) return 'That email address does not look right.';
  if (first?.loc?.includes('message')) return 'Please describe the project in a sentence or two.';
  return 'Something went wrong. Please try again.';
};

export default function Start() {
  const c = useContent();
  const opened = useRef(Date.now());
  const [form, setForm] = useState(EMPTY);
  const [state, setState] = useState('idle');
  const [error, setError] = useState('');
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  const submit = async (e) => {
    e.preventDefault();
    setState('sending'); setError('');
    try {
      const res = await fetch(`${API}/enquiries`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...form, elapsed_ms: Date.now() - opened.current }),
      });
      if (res.ok) return setState('done');
      setError(errorText(await res.json().catch(() => null)));
    } catch { setError('Could not reach the server. Please try again.'); }
    setState('idle');
  };

  if (state === 'done') return (
    <div className="pf-wrap pf-page" data-testid="pf-enquiry-success">
      <CheckCircle2 size={44} className="pf-accent" />
      <h1 className="pf-h1">Got it. Your enquiry is in.</h1>
      <p className="pf-lead">I read every enquiry myself and will reply to {form.email} with questions or a quote.</p>
      <Link to={pp('/')} className="pf-link-arrow" data-testid="pf-enquiry-success-home-link">Back to the work <ArrowRight size={18} /></Link>
    </div>
  );

  return (
    <div className="pf-wrap pf-page pf-start" data-testid="pf-start-page">
      <div>
        <p className="pf-eyebrow pf-rise">Start a project</p>
        <h1 className="pf-h1 pf-rise">Tell me what you want built.</h1>
        <form className="pf-form" onSubmit={submit} data-testid="pf-enquiry-form">
          <label>Your name<input required maxLength={100} value={form.name} onChange={set('name')} data-testid="pf-enquiry-name-input" /></label>
          <label>Email<input required type="email" value={form.email} onChange={set('email')} data-testid="pf-enquiry-email-input" /></label>
          <label>What do you want built?
            <textarea required minLength={10} maxLength={4000} rows={6} value={form.message} onChange={set('message')} placeholder="What it does, who it's for, anything already in place." data-testid="pf-enquiry-message-input" />
          </label>
          <div className="pf-form__two">
            <label>Budget range
              <select required value={form.budget} onChange={set('budget')} data-testid="pf-enquiry-budget-select">
                <option value="" disabled>Choose one</option>
                {c.budgets.map((b) => <option key={b}>{b}</option>)}
              </select>
            </label>
            <label>Timeline
              <select required value={form.timeline} onChange={set('timeline')} data-testid="pf-enquiry-timeline-select">
                <option value="" disabled>Choose one</option>
                {c.timelines.map((t) => <option key={t}>{t}</option>)}
              </select>
            </label>
          </div>
          <input className="pf-hp" tabIndex={-1} autoComplete="off" aria-hidden="true" value={form.website} onChange={set('website')} name="website" />
          {error && <p className="pf-form__error" role="alert" data-testid="pf-enquiry-error">{error}</p>}
          <button className="pf-btn pf-btn--accent pf-btn--lg" disabled={state === 'sending'} data-testid="pf-enquiry-submit-btn">
            {state === 'sending' ? 'Sending…' : 'Request a quote'} <ArrowRight size={18} />
          </button>
        </form>
      </div>
      <aside className="pf-aside">
        {c.book_call_url && (
          <div className="pf-aside__card" data-testid="pf-book-call-card">
            <CalendarClock size={26} />
            <h2>Rather talk it through?</h2>
            <p>Pick a time that suits you and we'll go over it on a call.</p>
            <a href={c.book_call_url} target="_blank" rel="noreferrer" className="pf-btn pf-btn--dark" data-testid="pf-book-call-btn">Book a call</a>
          </div>
        )}
        <div className="pf-aside__plain">
          <p className="pf-mono">What happens next</p>
          <ol>
            <li>I read your enquiry and reply by email.</li>
            <li>We have a short call if it helps.</li>
            <li>You get a written scope and a quote.</li>
          </ol>
        </div>
      </aside>
    </div>
  );
}
