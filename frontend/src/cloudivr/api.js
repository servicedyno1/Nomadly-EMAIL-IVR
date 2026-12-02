import { useCallback, useEffect, useRef, useState } from 'react';
import { IS_CIVR_DOMAIN } from './paths';

// Same-origin on CloudIVR's own domain and when REACT_APP_BACKEND_URL is unset (production droplet build:
// Express serves UI + API on one host). Shared preview hosts use REACT_APP_BACKEND_URL.
const API_ROOT = IS_CIVR_DOMAIN ? '' : (process.env.REACT_APP_BACKEND_URL || '');
const BASE = `${API_ROOT}/api/cloudivr-web`;

// What went wrong + what to do, when the server sent no message of its own (proxy errors, restarts, limits).
function fallbackMessage(status) {
  if (status === 401) return 'Please sign in again.';
  if (status === 403) return 'You don’t have access to this.';
  if (status === 404) return 'We couldn’t find that. It may have been deleted — go back and refresh the page.';
  if (status === 413) return 'That file is too big. Try a smaller one.';
  if (status === 429) return 'Too many tries in a short time. Wait a minute, then try again.';
  if (status === 500) return 'Something went wrong on our side. Please try again — if it keeps happening, message support.';
  if (status > 500) return 'CloudIVR is busy or restarting. Wait a minute, then try again.';
  return `Request failed (${status}). Please try again.`;
}

export class ApiError extends Error {
  constructor(status, body) {
    super(body?.message || fallbackMessage(status));
    this.status = status;
    this.code = body?.error;
    this.body = body;
  }
}

// fetch() only throws when the request never reached the server (offline, DNS, connection reset).
const networkError = () => new ApiError(0, {
  error: 'network',
  message: typeof navigator !== 'undefined' && navigator.onLine === false
    ? 'You’re offline. Check your internet connection, then try again.'
    : 'Can’t reach CloudIVR right now. Check your connection, then try again.',
});

// Order placed right after a card payment that's held for the ID check: the next order request carries the
// payment ref (+ the wallet part to set aside) so the server saves it and runs it once the ID check passes.
let cardHold = null;
export const holdNextOrder = (ref, reserveUsd = 0) => { cardHold = { ref, reserveUsd, until: Date.now() + 120000 }; };
const takeHold = (method, path) => {
  if (!cardHold || !['POST', 'PUT', 'PATCH'].includes(method) || /^\/(wallet|compliance|card-check)/.test(path)) return null;
  const h = cardHold; cardHold = null;
  return h.until > Date.now() ? { 'x-card-hold-ref': h.ref, 'x-card-hold-reserve': String(h.reserveUsd || 0) } : null;
};
// Wallet + card checkout: catch the order request a checkout is about to send (instead of sending it), so it can go
// with the card payment and run on the server once paid. The caller's promise settles with the order's real result.
let capture = null;
export const captureNextOrder = () => new Promise((ok) => { capture = ok; });
export const cancelCapture = () => { capture = null; };
const takeCapture = (method, path, body, form) => {
  if (!capture || form || !['POST', 'PUT', 'PATCH'].includes(method) || /^\/(wallet|compliance|card-check)/.test(path)) return null;
  const ok = capture; capture = null;
  let settle;
  const result = new Promise((res, rej) => { settle = { res, rej }; });
  ok({ method, path, body: body || {}, settle });
  return result;
};

export async function api(path, { method = 'GET', body, form } = {}) {
  let res;
  const captured = takeCapture(method, path, body, form);
  if (captured) return captured;
  const hold = takeHold(method, path);
  try {
    res = await fetch(`${BASE}${path}`, {
      method,
      credentials: 'include',
      headers: body || hold ? { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(hold || {}) } : undefined,
      body: form || (body ? JSON.stringify(body) : undefined),
      // Deletes waiting behind an Undo toast are sent while the tab closes (see undo.js).
      keepalive: method === 'DELETE',
    });
  } catch (_) { throw networkError(); }
  const data = await res.json().catch(() => ({}));
  // Number orders need the customer's details first: ask for them (form opens), then send the same order once more.
  if (res.status === 428 && data?.error === 'profile_required' && profileAsker) {
    if (await profileAsker().catch(() => false)) return api(path, { method, body, form });
  }
  // Calls to a list need "I have permission to call these numbers" (every campaign; once for Quick IVR).
  if (res.status === 428 && data?.error === 'permission_required' && permissionAsker && body && !form) {
    if (await permissionAsker(data).catch(() => false)) return api(path, { method, body: { ...body, permissionConfirmed: true }, form });
  }
  // Not enough in the wallet for an action: pay the difference (crypto or Mollie), then the same action runs again.
  if (res.status === 402 && data?.need > 0 && fundsAsker && method !== 'GET' && !form && !/^\/wallet/.test(path)) {
    if (await fundsAsker(data).catch(() => false)) return api(path, { method, body, form });
  }
  if (!res.ok) throw new ApiError(res.status, data);
  if (res.status === 202 && data?.queued) throw new ApiError(202, { error: 'queued', message: data.message });
  return data;
}

let fundsAsker = null;
export const setFundsAsker = (fn) => { fundsAsker = fn; };
let permissionAsker = null;
export const setPermissionAsker = (fn) => { permissionAsker = fn; };
let profileAsker = null;
export const setProfileAsker = (fn) => { profileAsker = fn; };
export const askProfile = () => (profileAsker ? profileAsker().catch(() => false) : Promise.resolve(false));

export const enc = (s) => encodeURIComponent(s);
export const apiUrl = (path) => `${BASE}${path}`;
// Saves an API file (e.g. a CSV report) with the session cookie.
export async function downloadFile(path, name) {
  let res;
  try { res = await fetch(`${BASE}${path}`, { credentials: 'include' }); } catch (_) { throw networkError(); }
  if (!res.ok) throw new ApiError(res.status, await res.json().catch(() => ({})));
  const url = URL.createObjectURL(await res.blob());
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
// Library audio is served by this app's own API host, so playback works on every environment.
// `v=2`: Cloudflare cached the HTML that production wrongly returned for these .mp3 URLs (max-age 4 h) before the
// /api/assets fix in js/_index.js — a new cache key makes every player fetch the real audio straight away.
export const playUrl = (u) => { const f = String(u || '').split('/assets/user-audio/')[1]; return f ? `${API_ROOT}/api/assets/user-audio/${f}${f.includes('?') ? '&' : '?'}v=2` : u; };
// Cents normally; 3 decimals only for small sub-cent prices like $0.015.
export const money = (n) => { const v = Math.round(Number(n || 0) * 1000) / 1000; return `$${Math.abs(v) < 1 && Math.abs(v * 100 - Math.round(v * 100)) > 1e-6 ? v.toFixed(3) : v.toFixed(2)}`; };
// Display format for E.164 numbers: '+13341112222' → '+1 (334) 111-2222', '+447860089499' → '+44 7860 089499'.
// Masked numbers and countries without a rule are returned as is.
const PHONE_RULES = [
  [/^\+1(\d{3})(\d{3})(\d{4})$/, '+1 ($1) $2-$3'],
  [/^\+44(20)(\d{4})(\d{4})$/, '+44 $1 $2 $3'],
  [/^\+44(\d{4})(\d{6})$/, '+44 $1 $2'],
  [/^\+31(6)(\d{4})(\d{4})$/, '+31 $1 $2 $3'],
  [/^\+31(\d{3})(\d{4})(\d{4})$/, '+31 $1 $2 $3'],
  [/^\+31(\d{2})(\d{3})(\d{4})$/, '+31 $1 $2 $3'],
  [/^\+55(\d{2})(\d{5})(\d{4})$/, '+55 $1 $2-$3'],
  [/^\+55(\d{2})(\d{4})(\d{4})$/, '+55 $1 $2-$3'],
];
export const fmtPhone = (p) => { const s = String(p || ''); const r = PHONE_RULES.find(([re]) => re.test(s)); return r ? s.replace(r[0], r[1]) : p; };
export const usd = (n) => (Number.isInteger(Number(n)) ? `$${Number(n)}` : money(n));
export const startPrice = (c) => (c?.plans?.length ? usd(Math.min(...c.plans.map(p => p.price))) : null);
const locale = () => (typeof document !== 'undefined' && document.documentElement.lang) || undefined;
export const when = (d) => (d ? new Date(d).toLocaleString(locale(), { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—');
export const day = (d) => (d ? new Date(d).toLocaleDateString(locale(), { year: 'numeric', month: 'short', day: 'numeric' }) : '—');
export const secs = (s) => { const n = Number(s || 0); return n >= 60 ? `${Math.floor(n / 60)}m ${n % 60}s` : `${n}s`; };

// Loads `path` (null = skip); returns { data, error, loading, reload, setData }.
export function useApi(path) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(!!path);
  const [loadedPath, setLoadedPath] = useState(null);
  const dataPath = useRef(null);
  const reload = useCallback(async () => {
    if (!path) return null;
    setLoading(true);
    // A failed load for a new path drops the old path's data, so an error never sits on top of another filter's list.
    try { const d = await api(path); setData(d); dataPath.current = path; setError(null); return d; } catch (e) { setError(e); if (dataPath.current !== path) setData(null); return null; } finally { setLoading(false); setLoadedPath(path); }
  }, [path]);
  useEffect(() => { reload(); }, [reload]);
  // A plan change elsewhere on the page (e.g. the caller-ID upgrade) refreshes every number list.
  useEffect(() => {
    if (!path?.startsWith('/numbers')) return undefined;
    window.addEventListener('civr:numbers-changed', reload);
    return () => window.removeEventListener('civr:numbers-changed', reload);
  }, [path, reload]);
  // `stale` = the data on hand belongs to a previous path (e.g. another filter) and the new one is still loading.
  return { data, error, loading, reload, setData, stale: !!path && loadedPath !== path };
}
