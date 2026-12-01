import { useCallback, useEffect, useState } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { Show, useAuth, useClerk } from '@clerk/react';
import ClerkAuthProvider from '../../components/auth/ClerkAuthProvider';
import { pp, API } from '../paths';
import Inbox from './Inbox';
import ContentEditor from './ContentEditor';
import Access from './Access';

const TABS = [['inbox', 'Enquiries'], ['content', 'Content'], ['access', 'Access']];

const useApi = () => {
  const { getToken } = useAuth();
  return useCallback(async (path, options = {}) => {
    const res = await fetch(`${API}${path}`, {
      ...options,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${await getToken()}` },
      body: options.body ? JSON.stringify(options.body) : undefined,
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      const d = data?.detail;
      throw new Error(typeof d === 'string' ? d : d?.[0]?.msg?.replace(/^Value error, /, '') || 'Request failed');
    }
    return data;
  }, [getToken]);
};

const OwnerArea = () => {
  const api = useApi();
  const { signOut } = useClerk();
  const navigate = useNavigate();
  const [me, setMe] = useState(null);
  const [error, setError] = useState('');
  const [tab, setTab] = useState('inbox');

  useEffect(() => { api('/me').then(setMe).catch((e) => setError(e.message)); }, [api]);
  const out = () => { navigate(pp('/')); signOut({ redirectUrl: pp('/') }); };

  if (error) return <p className="pf-form__error" data-testid="pf-owner-error">{error}</p>;
  if (!me) return <p className="pf-mono" data-testid="pf-owner-loading">Loading…</p>;
  if (me.role !== 'admin') return (
    <div data-testid="pf-owner-denied">
      <h1 className="pf-h1">This area is for the site owner.</h1>
      <p className="pf-lead">You're signed in as {me.email || 'an account'} that doesn't have access.</p>
      <button className="pf-btn pf-btn--dark" onClick={out} data-testid="pf-owner-denied-signout-btn">Sign out</button>
    </div>
  );

  return (
    <div data-testid="pf-owner-area">
      <div className="pf-owner__top">
        <div>
          <p className="pf-eyebrow">Owner area</p>
          <p className="pf-mono" data-testid="pf-owner-email">{me.email}</p>
        </div>
        <button className="pf-btn pf-btn--ghost" onClick={out} data-testid="pf-owner-signout-btn">Sign out</button>
      </div>
      <div className="pf-tabs" role="tablist">
        {TABS.map(([id, label]) => (
          <button key={id} role="tab" aria-selected={tab === id} className={tab === id ? 'is-active' : ''} onClick={() => setTab(id)} data-testid={`pf-owner-tab-${id}`}>{label}</button>
        ))}
      </div>
      {tab === 'inbox' && <Inbox api={api} />}
      {tab === 'content' && <ContentEditor api={api} />}
      {tab === 'access' && <Access api={api} me={me} />}
    </div>
  );
};

export default function Owner() {
  return (
    <div className="pf-wrap pf-page pf-owner">
      <ClerkAuthProvider>
        <Show when="signed-in"><OwnerArea /></Show>
        <Show when="signed-out"><Navigate to="/sign-in" replace /></Show>
      </ClerkAuthProvider>
    </div>
  );
}
