import { useEffect, useState } from 'react';
import { toast } from 'sonner';

const STATUSES = [['new', 'New'], ['replied', 'Replied'], ['closed', 'Closed']];
const when = (iso) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

const emailNote = (s) => {
  if (s === 'sent') return ['Emailed to you', 'ok'];
  if (s === 'sending') return ['Sending email…', ''];
  if (s === 'not set up') return ['No email sent: no notification address set', 'warn'];
  if (s?.startsWith('paused')) return ['Email paused: check credits or the email switch in Emergent', 'warn'];
  return ['Email was not sent', 'warn'];
};

export default function Inbox({ api }) {
  const [items, setItems] = useState(null);
  const [filter, setFilter] = useState('all');

  useEffect(() => { api('/admin/enquiries').then(setItems).catch((e) => toast.error(e.message)); }, [api]);

  const setStatus = async (id, status) => {
    try {
      await api(`/admin/enquiries/${id}`, { method: 'PATCH', body: { status } });
      setItems((list) => list.map((x) => (x.id === id ? { ...x, status } : x)));
    } catch (e) { toast.error(e.message); }
  };

  if (!items) return <p className="pf-mono">Loading…</p>;
  const shown = items.filter((x) => filter === 'all' || x.status === filter);

  return (
    <div data-testid="pf-inbox">
      <div className="pf-chips">
        {[['all', 'All'], ...STATUSES].map(([id, label]) => (
          <button key={id} className={filter === id ? 'is-active' : ''} onClick={() => setFilter(id)} data-testid={`pf-inbox-filter-${id}`}>
            {label} <span>{id === 'all' ? items.length : items.filter((x) => x.status === id).length}</span>
          </button>
        ))}
      </div>
      {shown.length === 0 && <p className="pf-empty" data-testid="pf-inbox-empty">No enquiries here yet.</p>}
      {shown.map((x) => {
        const [note, tone] = emailNote(x.email_status);
        return (
          <article key={x.id} className={`pf-enquiry pf-enquiry--${x.status}`} data-testid={`pf-enquiry-${x.id}`}>
            <header>
              <div>
                <b data-testid="pf-enquiry-name">{x.name}</b>
                <a href={`mailto:${x.email}`} data-testid="pf-enquiry-email-link">{x.email}</a>
              </div>
              <select value={x.status} onChange={(e) => setStatus(x.id, e.target.value)} data-testid="pf-enquiry-status-select">
                {STATUSES.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
              </select>
            </header>
            <p className="pf-enquiry__msg" data-testid="pf-enquiry-message">{x.message}</p>
            <footer className="pf-mono">
              <span>{x.budget}</span><span>{x.timeline}</span><span>{when(x.created_at)}</span>
              <span className={`pf-tone-${tone}`} data-testid="pf-enquiry-email-status">{note}</span>
            </footer>
          </article>
        );
      })}
    </div>
  );
}
