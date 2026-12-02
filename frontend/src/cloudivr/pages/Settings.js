import React, { useEffect, useRef, useState } from 'react';
import { useTheme, THEME_OPTIONS } from '../theme';
import { useLocation, useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { Loader2, LogOut, Send, LifeBuoy, Cookie } from 'lucide-react';
import { api, day } from '../api';
import { useCivrAuth } from '../AuthContext';
import { PageHeader, Field } from '../ui';
import { LANGS, useLang } from '../i18n';
import { useVoices, VoiceSelect } from '../VoiceMaker';
import { cp } from '../paths';
import { useShell } from '../Shell';
import { LockedNote } from '../Upgrade';
import { openCookieSettings } from '../consent';
import { Security } from './settings/Security';
import { Referral, Suggest } from './settings/Rewards';
import { Webhooks } from './settings/Webhooks';
import { ApiAccess } from './settings/ApiAccess';
import { InstallApp } from './settings/InstallApp';
import { EmailPrefs } from './settings/EmailPrefs';
import { useUnsaved, SaveRow } from '../guard';
import { SenderName } from './settings/SenderName';
import { SignInMethods } from './settings/SignIn';
import { ProfileDetailsCard } from '../profile/ProfilePrompts';
import { ComplianceCard } from '../compliance/Compliance';
import { TenDlcCard } from '../compliance/TenDlc';

function Profile({ account, setAccount }) {
  const [name, setName] = useState(account.name || '');
  const [busy, setBusy] = useState(false);
  const u = useUnsaved(name);
  const save = async (e) => { e.preventDefault(); setBusy(true); try { const d = await api('/auth/profile', { method: 'PATCH', body: { name } }); setAccount(d.account); u.reset(); toast.success('Profile saved'); } catch (err) { toast.error(err.message); } finally { setBusy(false); } };
  return (
    <form onSubmit={save} className="civr-card p-6 space-y-6" data-testid="settings-profile-form" {...u.bind}>
      <div className="font-display text-2xl font-bold">Profile</div>
      <Field label="Name"><input className="civr-input" value={name} onChange={e => setName(e.target.value)} data-testid="settings-name-input" /></Field>
      <div className="flex flex-wrap gap-2 text-xs">
        <span className="civr-pill" data-testid="settings-member-since">member since {day(account.createdAt)}</span>
        {account.google && <span className="civr-pill civr-pill-on" data-testid="settings-google-linked">Google linked</span>}
        {account.hasPassword && <span className="civr-pill" data-testid="settings-password-set">password set</span>}
      </div>
      <SaveRow dirty={u.dirty} testid="settings-profile-unsaved-pill"><button className="civr-btn civr-btn-primary" disabled={busy} data-testid="settings-profile-save-button">{busy && <Loader2 className="w-4 h-4 animate-spin" />}Save profile</button></SaveRow>
    </form>
  );
}

function Password({ account, refresh }) {
  const [f, setF] = useState({ currentPassword: '', newPassword: '' });
  const [busy, setBusy] = useState(false);
  const u = useUnsaved(f);
  const save = async (e) => {
    e.preventDefault(); setBusy(true);
    try { await api('/auth/change-password', { method: 'POST', body: f }); toast.success('Password updated — other sessions were signed out'); setF({ currentPassword: '', newPassword: '' }); u.reset(); refresh(); } catch (err) { toast.error(err.message); } finally { setBusy(false); }
  };
  return (
    <form onSubmit={save} className="civr-card p-6 space-y-6" data-testid="settings-password-form" {...u.bind}>
      <div className="font-display text-2xl font-bold">{account.hasPassword ? 'Change password' : 'Set a password'}</div>
      {account.hasPassword && <Field label="Current password"><input type="password" required className="civr-input" value={f.currentPassword} onChange={e => setF({ ...f, currentPassword: e.target.value })} data-testid="settings-current-password-input" /></Field>}
      <Field label="New password" hint="At least 8 characters."><input type="password" required minLength={8} className="civr-input" value={f.newPassword} onChange={e => setF({ ...f, newPassword: e.target.value })} data-testid="settings-new-password-input" /></Field>
      <SaveRow dirty={u.dirty} testid="settings-password-unsaved-pill"><button className="civr-btn civr-btn-primary" disabled={busy} data-testid="settings-password-save-button">{busy && <Loader2 className="w-4 h-4 animate-spin" />}Save password</button></SaveRow>
    </form>
  );
}

function Appearance() {
  const { pref, setPref } = useTheme();
  return (
    <div className="civr-card p-6 space-y-4" data-testid="settings-appearance-card">
      <div className="font-display text-2xl font-bold">Appearance</div>
      <p className="text-sm text-[#a1a1aa]">Light or dark for the app on this device. “Match my device” switches with your phone or computer.</p>
      <div className="flex flex-wrap gap-2">{THEME_OPTIONS.map(([v, label]) => <button key={v} type="button" onClick={() => setPref(v)} aria-pressed={pref === v} className={`civr-pill cursor-pointer !normal-case !tracking-normal !text-sm h-10 ${pref === v ? 'civr-pill-on' : ''}`} data-testid={`settings-theme-${v}`}>{label}</button>)}</div>
      <SuggestionsPref />
    </div>
  );
}


// Brings back (or hides) the "Suggested" line on Overview.
function SuggestionsPref() {
  const { onboarding, setOnboarding } = useShell();
  if (!onboarding) return null;
  const hidden = !!onboarding.suggestionsHidden;
  const flip = () => api('/prefs/suggestions', { method: 'PUT', body: { hidden: !hidden } }).then(d => { setOnboarding({ ...onboarding, ...d }); toast.success(d.suggestionsHidden ? 'Suggestions hidden' : 'Suggestions will show on Home'); }).catch(e => toast.error(e.message));
  return (
    <div className="flex items-center justify-between gap-3 pt-4 border-t border-[#1f1f1f]" data-testid="settings-suggestions">
      <div className="text-sm"><div className="font-semibold">Suggestions on Home</div><div className="text-[#a1a1aa]">{hidden ? 'Hidden.' : 'A short line of next steps at the top of Home.'}</div></div>
      <button type="button" role="switch" aria-checked={!hidden} onClick={flip} className="civr-btn civr-btn-ghost civr-btn-sm" data-testid="settings-suggestions-toggle">{hidden ? 'Show' : 'Hide'}</button>
    </div>
  );
}

function Language() {
  const { lang, setLang } = useLang();
  return (
    <div className="civr-card p-6 space-y-4" data-testid="settings-language-card">
      <div className="font-display text-2xl font-bold">Language</div>
      <p className="text-sm text-[#a1a1aa]">The whole app, including the home page. We start with your browser’s language.</p>
      <div className="flex flex-wrap gap-2" data-no-translate>{LANGS.map(([c, name]) => <button key={c} type="button" onClick={() => setLang(c)} aria-pressed={lang === c} className={`civr-pill cursor-pointer !normal-case !tracking-normal !text-sm h-10 ${lang === c ? 'civr-pill-on' : ''}`} data-testid={`settings-lang-${c}`}>{name}</button>)}</div>
      <div className="border-t border-[#1a1a1a] pt-4 flex flex-wrap items-center justify-between gap-3">
        <span className="text-sm text-[#a1a1aa]">Choose which optional cookies this browser keeps.</span>
        <button type="button" className="civr-btn civr-btn-ghost civr-btn-sm" onClick={openCookieSettings} data-testid="settings-cookie-settings-button"><Cookie className="w-4 h-4" />Cookie settings</button>
      </div>
    </div>
  );
}

function DefaultVoice() {
  const { voices, speeds, def, canSave } = useVoices();
  const [v, setV] = useState(null);
  const [busy, setBusy] = useState(false);
  const cur = v || def;
  const save = async () => { setBusy(true); try { await api('/prefs/voice', { method: 'PUT', body: cur }); toast.success('Default voice saved'); } catch (e) { toast.error(e.message); } finally { setBusy(false); } };
  return (
    <div className="civr-card p-6 space-y-4" data-testid="settings-voice-card">
      <div className="font-display text-2xl font-bold">Default AI voice</div>
      <p className="text-sm text-[#a1a1aa]">Used for every new script and AI voice message so your calls always sound the same.</p>
      {canSave ? <>
        <div className="flex flex-wrap gap-2"><VoiceSelect value={cur.voice} onChange={(x) => setV({ ...cur, voice: x })} voices={voices} testid="settings-voice-select" />
          <select className="civr-input !w-24" value={cur.speed} onChange={e => setV({ ...cur, speed: Number(e.target.value) })} data-testid="settings-speed-select" aria-label="Speed">{speeds.map(s => <option key={s} value={s}>{`${s}×`}</option>)}</select></div>
        <button className="civr-btn civr-btn-primary" disabled={busy} onClick={save} data-testid="settings-voice-save-button">{busy && <Loader2 className="w-4 h-4 animate-spin" />}Save voice</button>
      </> : <div className="space-y-3" data-testid="settings-voice-locked">
        <div className="flex flex-wrap gap-2 opacity-50 pointer-events-none" aria-hidden="true"><VoiceSelect value={cur.voice} onChange={() => {}} voices={voices} testid="settings-voice-select-locked" /></div>
        <LockedNote text="Keep one voice for every call and message on the Pro plan and up." feature="A saved default voice" testid="settings-voice-lock" />
      </div>}
    </div>
  );
}

function Community() {
  const { catalog } = useShell();
  if (!catalog?.channelLink && !catalog?.supportLink) return null;
  return (
    <div className="civr-card p-6 space-y-4" data-testid="settings-community">
      <div className="font-display text-2xl font-bold">Community & help</div>
      <p className="text-sm text-[#a1a1aa]">News, new countries and daily coupons on our Telegram channel. Questions? Our team answers on Telegram.</p>
      <div className="flex flex-wrap gap-2">
        {catalog.channelLink && <a href={catalog.channelLink} target="_blank" rel="noopener noreferrer" className="civr-btn civr-btn-ghost civr-btn-sm" data-testid="settings-channel-link"><Send className="w-4 h-4" />Telegram channel</a>}
        {catalog.supportLink && <a href={catalog.supportLink} target="_blank" rel="noopener noreferrer" className="civr-btn civr-btn-ghost civr-btn-sm" data-testid="settings-support-link"><LifeBuoy className="w-4 h-4" />Message support</a>}
      </div>
    </div>
  );
}

// /app/settings#webhooks or #install (links from "What's new") scroll to that card — and keep it in place while the cards
// above it finish loading (the page grows under it), until it stops moving or the user scrolls.
function useHashScroll() {
  const { hash } = useLocation();
  useEffect(() => {
    if (!hash) return undefined;
    const id = `settings-${hash.slice(1)}`; // only the loaded card has this id (not its loading placeholder)
    let lastTop = null, lastH = null, still = 0, ticks = 0;
    const t = setInterval(() => {
      ticks += 1;
      const el = document.getElementById(id);
      const h = document.documentElement.scrollHeight;
      if (el) {
        const top = Math.round(el.getBoundingClientRect().top + window.scrollY);
        const busy = document.querySelector('[data-testid="settings-page"] [aria-busy="true"]');
        if (top !== lastTop || h !== lastH) { lastTop = top; lastH = h; still = 0; el.scrollIntoView({ block: 'start' }); } else if (!busy) still += 1;
      }
      if (still >= 10 || ticks > 60) clearInterval(t); // settled for ~1.5 s with nothing loading, or 9 s cap
    }, 150);
    const stop = () => clearInterval(t);
    const opts = { passive: true };
    window.addEventListener('wheel', stop, opts);
    window.addEventListener('touchstart', stop, opts);
    window.addEventListener('keydown', stop);
    return () => { clearInterval(t); window.removeEventListener('wheel', stop, opts); window.removeEventListener('touchstart', stop, opts); window.removeEventListener('keydown', stop); };
  }, [hash]);
}

const SECTIONS = [
  ['account', 'Account', 'Who you are and how you sign in.'],
  ['preferences', 'Preferences', 'Language, look and defaults for your calls.'],
  ['notifications', 'Notifications & integrations', 'Emails we send you, the CRM calling API and webhooks for your own tools.'],
  ['community', 'Community & rewards', 'Earn credit, suggest features, reach the team.'],
];

function SectionIndex({ active, pick }) {
  return (
    <nav aria-label="Settings sections" className="lg:sticky lg:top-24 lg:self-start flex lg:flex-col gap-1 overflow-x-auto civr-scroll-x -mx-4 px-4 lg:mx-0 lg:px-0 mb-6 lg:mb-0" data-testid="settings-index">
      {SECTIONS.map(([id, label]) => (
        <a key={id} href={`#section-${id}`} onClick={() => pick(id)} aria-current={active === id ? 'location' : undefined} className={`civr-seg-btn shrink-0 inline-flex items-center min-h-[40px] px-4 rounded-full lg:rounded-lg text-sm font-medium transition-colors ${active === id ? 'civr-seg-on' : 'text-[#a1a1aa] hover:text-[var(--c-text,#f4f4f5)]'}`} data-testid={`settings-index-${id}`}>{label}</a>
      ))}
    </nav>
  );
}

function Section({ id, children }) {
  const [, title, sub] = SECTIONS.find(s => s[0] === id);
  return (
    <section id={`settings-section-${id}`} aria-labelledby={`settings-section-${id}-title`} className="scroll-mt-24" data-section={id} data-testid={`settings-section-${id}`}>
      <div className="mb-4"><h2 id={`settings-section-${id}-title`} className="font-display text-xl font-bold">{title}</h2><p className="text-sm text-[#a1a1aa] mt-1">{sub}</p></div>
      <div className="grid lg:grid-cols-2 gap-4">{children}</div>
    </section>
  );
}

// Highlights the section currently in view in the side index.
function useActiveSection() {
  const [active, setActive] = useState('account');
  const pinned = useRef(0);
  useEffect(() => {
    // The section whose heading most recently passed 30% down the screen is the one being read.
    const onScroll = () => {
      if (Date.now() < pinned.current) return;
      const els = Array.from(document.querySelectorAll('[data-section]'));
      if (!els.length) return;
      const atEnd = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4;
      const line = window.innerHeight * 0.3;
      const cur = atEnd ? els[els.length - 1] : els.filter(el => el.getBoundingClientRect().top <= line).pop() || els[0];
      setActive(cur.dataset.section);
    };
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);
  const pick = (id) => { pinned.current = Date.now() + 1200; setActive(id); };
  return [active, pick];
}

export default function Settings() {
  const { account, setAccount, refresh, logout } = useCivrAuth();
  const nav = useNavigate();
  useHashScroll();
  const [active, pick] = useActiveSection();
  return (
    <div data-testid="settings-page">
      <PageHeader label="Account" title="Settings" sub="Your login, language, alerts and security." testid="settings-header">
        <button className="civr-btn civr-btn-ghost civr-btn-sm" onClick={async () => { nav(cp(), { replace: true }); await logout(); }} data-testid="settings-logout-button"><LogOut className="w-4 h-4" />Sign out</button>
      </PageHeader>
      <div className="lg:grid lg:grid-cols-[13rem_minmax(0,1fr)] lg:gap-10 max-w-6xl min-[1800px]:max-w-7xl">
        <SectionIndex active={active} pick={pick} />
        <div className="space-y-12">
          <Section id="account"><Profile account={account} setAccount={setAccount} /><SignInMethods account={account} /><ProfileDetailsCard /><ComplianceCard /><TenDlcCard /><Password account={account} refresh={refresh} /><Security account={account} refresh={refresh} /></Section>
          <Section id="preferences"><Language /><Appearance /><DefaultVoice /><SenderName /><InstallApp /></Section>
          <Section id="notifications"><EmailPrefs /><ApiAccess /><Webhooks /></Section>
          <Section id="community"><Referral /><Suggest admin={account.admin} /><Community /></Section>
        </div>
      </div>
    </div>
  );
}
