import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { useContent } from '../content';

const Field = ({ label, hint, id, area, rows = 3, ...props }) => (
  <label>{label}
    {area ? <textarea rows={rows} data-testid={id} {...props} /> : <input data-testid={id} {...props} />}
    {hint && <small>{hint}</small>}
  </label>
);

const ProjectFields = ({ p, onChange }) => {
  const set = (k) => (e) => onChange({ ...p, [k]: e.target.value });
  const id = (k) => `pf-edit-${p.slug}-${k}`;
  return (
    <details className="pf-edit__project" data-testid={`pf-edit-project-${p.slug}`}>
      <summary>{p.name}</summary>
      <Field label="Name" id={id('name')} value={p.name} onChange={set('name')} />
      <Field label="Live site link" id={id('url')} value={p.url} onChange={set('url')} />
      <Field label="One-line summary" id={id('tagline')} value={p.tagline} onChange={set('tagline')} />
      <Field label="Your role" id={id('role')} value={p.role} onChange={set('role')} />
      <Field area label="The problem" id={id('problem')} value={p.problem} onChange={set('problem')} />
      <Field area label="What was built" id={id('built')} value={p.built} onChange={set('built')} />
      <Field area rows={8} label="Main features" hint="One per line." id={id('features')}
        value={p.features.join('\n')} onChange={(e) => onChange({ ...p, features: e.target.value.split('\n') })} />
    </details>
  );
};

export default function ContentEditor({ api }) {
  const { reload } = useContent();
  const [c, setC] = useState(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => { api('/admin/content').then(setC).catch((e) => toast.error(e.message)); }, [api]);
  if (!c) return <p className="pf-mono">Loading…</p>;
  const set = (k) => (e) => setC({ ...c, [k]: e.target.value });

  const save = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      const { site_name, owner_name, headline, intro, about, book_call_url, notify_email, projects } = c;
      await api('/admin/content', { method: 'PUT', body: {
        site_name, owner_name, headline, intro, about, book_call_url, notify_email,
        projects: projects.map(({ screenshots, ...p }) => p),
      } });
      await reload();
      toast.success('Saved. The site is updated.');
    } catch (err) { toast.error(err.message); }
    setSaving(false);
  };

  return (
    <form className="pf-form pf-edit" onSubmit={save} data-testid="pf-content-editor">
      <h2 className="pf-mono">Site</h2>
      <div className="pf-form__two">
        <Field label="Site name" id="pf-edit-site-name" required value={c.site_name} onChange={set('site_name')} />
        <Field label="Your name" hint="Shown on the About page. Leave empty to hide." id="pf-edit-owner-name" value={c.owner_name} onChange={set('owner_name')} />
      </div>
      <Field area label="Home headline" id="pf-edit-headline" required value={c.headline} onChange={set('headline')} />
      <Field area label="Home introduction" id="pf-edit-intro" value={c.intro} onChange={set('intro')} />
      <Field area rows={8} label="About text" hint="Leave an empty line between paragraphs." id="pf-edit-about" value={c.about} onChange={set('about')} />

      <h2 className="pf-mono">Hiring</h2>
      <Field label="Book-a-call link" hint="Your scheduling page, starting with https://. The button stays hidden while this is empty." id="pf-edit-book-call" value={c.book_call_url} onChange={set('book_call_url')} placeholder="https://" />
      <Field label="Send enquiry emails to" type="email" hint={`Leave empty to use ${c.default_notify_email || 'the owner address'}.`} id="pf-edit-notify-email" value={c.notify_email} onChange={set('notify_email')} />

      <h2 className="pf-mono">Projects</h2>
      {c.projects.map((p, i) => (
        <ProjectFields key={p.slug} p={p} onChange={(np) => setC({ ...c, projects: c.projects.map((x, j) => (j === i ? np : x)) })} />
      ))}

      <div className="pf-edit__save">
        <button className="pf-btn pf-btn--accent pf-btn--lg" disabled={saving} data-testid="pf-edit-save-btn">{saving ? 'Saving…' : 'Save changes'}</button>
      </div>
    </form>
  );
}
