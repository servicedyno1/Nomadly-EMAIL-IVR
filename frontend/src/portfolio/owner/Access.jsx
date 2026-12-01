import { useEffect, useState } from 'react';
import { toast } from 'sonner';

const LABEL = { admin: 'Owner', member: 'No access' };

export default function Access({ api, me }) {
  const [data, setData] = useState(null);
  const load = () => api('/admin/users').then(setData).catch((e) => toast.error(e.message));
  useEffect(() => { load(); }, [api]); // eslint-disable-line react-hooks/exhaustive-deps

  const setRole = async (user_id, role) => {
    try { await api(`/admin/users/${user_id}/role`, { method: 'PATCH', body: { role } }); toast.success('Access updated'); }
    catch (e) { toast.error(e.message); }
    load();
  };

  if (!data) return <p className="pf-mono">Loading…</p>;
  return (
    <div data-testid="pf-access">
      <p className="pf-lead">Everyone who has signed in. Only owners can open this area; anyone else sees nothing.</p>
      {data.users.map((u) => (
        <div key={u.user_id} className="pf-access__row" data-testid={`pf-access-user-${u.user_id}`}>
          <span>{u.email || u.user_id}{u.user_id === me.user_id && <em> (you)</em>}</span>
          <select value={u.role} onChange={(e) => setRole(u.user_id, e.target.value)} data-testid="pf-access-role-select">
            {data.roles.map((r) => <option key={r} value={r}>{LABEL[r] || r}</option>)}
          </select>
        </div>
      ))}
    </div>
  );
}
