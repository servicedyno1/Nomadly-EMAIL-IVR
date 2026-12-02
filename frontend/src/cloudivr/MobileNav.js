import React, { useEffect, useState } from 'react';
import { useTheme } from './theme';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Eye, EyeOff, Globe, Lightbulb, LogOut, MoreHorizontal, Send, Sun, Moon } from 'lucide-react';
import { NAV, SIDE_ITEMS, appPath, isSideActive } from './nav';
import { useShell, NavRow } from './Shell';
import { useCivrAuth } from './AuthContext';
import { usePrivacy } from './privacy';
import { LangSwitcher, useLang } from './i18n';
import { cp } from './paths';
import { confirmLeave } from './guard';

const SHORT = { 'nav-dashboard': 'Home', 'nav-numbers': 'Numbers', 'nav-calls': 'Call', 'nav-messages': 'Messages' };
// Tab labels whose translation is too long for a 5-column phone bar.
const NARROW = {};
// Wallet lives in More (the balance pill in the top bar opens it too); "Call" keeps the main action one tap away.
const MAIN = ['nav-dashboard', 'nav-numbers', 'nav-calls', 'nav-messages'].map(id => SIDE_ITEMS.find(x => x[3] === id));
// "More" sheet: everything not on the bar, under the same group headings as the desktop menu.
const MORE_GROUPS = NAV.map(([gid, label, items]) => [gid, label, items.filter(([, , , id]) => !SHORT[id])]).filter(g => g[2].length);
const MORE = MORE_GROUPS.flatMap(g => g[2]);
const tab = (active) => `relative min-w-0 flex flex-col items-center justify-center gap-1 h-16 text-xs font-medium transition-colors ${active ? 'text-[var(--c-accent,#818cf8)]' : 'text-[var(--c-muted,#a1a1aa)]'}`;

const Badge = ({ n }) => (n > 0 ? <span className="absolute top-2 left-1/2 ml-1.5 min-w-[18px] h-[18px] px-1 rounded-full bg-[var(--c-accent-strong,#6366f1)] text-white text-xs font-bold flex items-center justify-center" data-testid="mobile-messages-unread">{n > 99 ? '99+' : n}</span> : null);

// Language, private mode and sign-out (kept out of the slim phone top bar).
function MoreSettings() {
  const { on, toggle } = usePrivacy();
  const { logout } = useCivrAuth();
  const nav = useNavigate();
  const EyeIcon = on ? EyeOff : Eye;
  const { pref, theme, setPref } = useTheme();
  const light = theme === 'light';
  const SunIcon = light ? Sun : Moon;
  return (
    <div className="mt-2 pt-2 border-t border-[var(--c-border,#1f1f1f)] space-y-1" data-testid="mobile-more-settings">
      <div className="flex items-center justify-between gap-3 pl-3 min-h-[44px] text-sm font-medium text-[var(--c-text-2,#d4d4d8)]"><span className="flex items-center gap-3"><Globe className="w-4 h-4" />Language</span><LangSwitcher testid="mobile-lang-switcher" /></div>
      <button type="button" role="switch" aria-checked={on} onClick={toggle} className="civr-nav-link w-full justify-between" data-testid="mobile-private-mode-button" data-private={on ? 'on' : 'off'}>
        <span className="flex items-center gap-3 text-left"><EyeIcon className={`w-4 h-4 shrink-0 ${on ? 'text-[var(--c-accent)]' : ''}`} /><span>Private mode<span className="block text-xs font-normal text-[var(--c-muted,#a1a1aa)]">Hide numbers and messages</span></span></span>
        <span className={`relative w-11 h-6 shrink-0 rounded-full transition-colors ${on ? 'bg-[var(--c-accent)]' : 'bg-[var(--c-surface-2,#2a2a2a)]'}`}><span className={`absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-white transition-transform ${on ? 'translate-x-5' : ''}`} /></span>
      </button>
      <button type="button" role="switch" aria-checked={light} onClick={() => setPref(light ? 'dark' : 'light')} className="civr-nav-link w-full justify-between" data-testid="mobile-theme-button" data-theme={theme}>
        <span className="flex items-center gap-3 text-left"><SunIcon className="w-4 h-4 shrink-0" /><span>Light mode<span className="block text-xs font-normal text-[var(--c-muted,#a1a1aa)]">{pref === 'system' ? 'Following your device' : 'Set on this device'}</span></span></span>
        <span className={`relative w-11 h-6 shrink-0 rounded-full transition-colors ${light ? 'bg-[var(--c-accent-strong,#6366f1)]' : 'bg-[var(--c-surface-2,#2a2a2a)]'}`}><span className={`absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-white transition-transform ${light ? 'translate-x-5' : ''}`} /></span>
      </button>
      <button type="button" onClick={async () => { if (!(await confirmLeave())) return; nav(cp(), { replace: true }); await logout(); }} className="civr-nav-link w-full !text-[var(--c-danger,#fb7185)]" data-testid="mobile-logout-button"><LogOut className="w-4 h-4" />Sign out</button>
    </div>
  );
}

// Phone-sized screens: bottom tab bar with Home, Numbers, Call, Messages + a "More" menu for the rest.
export default function MobileNav({ onPhone }) {
  const [open, setOpen] = useState(false);
  const { pathname, search } = useLocation();
  const shell = useShell();
  const channelLink = shell?.catalog?.channelLink;
  const unread = shell?.summary?.messagesUnread || 0;
  const { lang } = useLang();
  useEffect(() => { setOpen(false); }, [pathname]);
  useEffect(() => {
    if (!open) return undefined;
    const esc = (e) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [open]);
  const moreActive = MORE.some((it) => isSideActive(it, pathname, search));
  return (
    <>
      {open && <button type="button" aria-label="Close menu" className="lg:hidden fixed inset-0 z-40 bg-black/60" onClick={() => setOpen(false)} data-testid="mobile-more-backdrop" />}
      {open && (
        <div className="lg:hidden fixed inset-x-4 bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-50 civr-card p-2 civr-rise max-h-[calc(100dvh-9rem)] overflow-y-auto overscroll-contain" data-testid="mobile-more-menu">
          {MORE_GROUPS.map(([gid, glabel, items]) => (
            <div key={gid} className="mb-1" data-testid={`mobile-group-${gid}`}>
              {glabel && <div className="px-3 pt-2 pb-1 text-[11px] font-semibold uppercase tracking-wider text-[#a1a1aa]">{glabel}</div>}
              {items.map((item) => <NavRow key={item[3]} item={item} active={isSideActive(item, pathname, search)} onPhone={() => { setOpen(false); onPhone?.(); }} testid={`mobile-${item[3]}`} />)}
            </div>
          ))}
          {channelLink && <a href={channelLink} target="_blank" rel="noopener noreferrer" className="civr-nav-link" data-testid="mobile-channel-link"><Send className="w-4 h-4" />Telegram channel</a>}
          <Link to={appPath('settings#suggest')} className="civr-nav-link" data-testid="mobile-suggest-link"><Lightbulb className="w-4 h-4" />Suggest a feature</Link>
          <MoreSettings />
        </div>
      )}
      <nav className="lg:hidden fixed bottom-0 inset-x-0 z-40 grid grid-cols-5 bg-[#0a0a0a]/90 backdrop-blur-xl border-t border-white/10 pb-[env(safe-area-inset-bottom)]" data-testid="mobile-bottom-nav">
        {MAIN.map((item) => {
          const [to, , Icon, id] = item;
          const narrow = NARROW[lang]?.[id];
          return (
            <Link key={id} to={appPath(to)} aria-current={isSideActive(item, pathname) ? 'page' : undefined} className={tab(isSideActive(item, pathname) && !open)} data-testid={`mobile-${id}`}>
              <Icon className="w-5 h-5" />{id === 'nav-messages' && <Badge n={unread} />}
              {narrow ? <span key={lang} className="max-w-full truncate px-1" data-no-translate>{narrow}</span> : <span className="max-w-full truncate px-1">{SHORT[id]}</span>}
            </Link>
          );
        })}
        <button type="button" onClick={() => setOpen(o => !o)} aria-expanded={open} className={tab(open || moreActive)} data-testid="mobile-nav-more"><MoreHorizontal className="w-5 h-5" />More</button>
      </nav>
    </>
  );
}
