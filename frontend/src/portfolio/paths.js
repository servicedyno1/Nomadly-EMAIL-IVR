// On its own domain (REACT_APP_PORTFOLIO_DOMAINS) the site owns the root; on shared hosts and preview it lives under /portfolio.
const norm = (h) => String(h || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').split(':')[0].replace(/^www\./, '');
const DOMAINS = new Set(String(process.env.REACT_APP_PORTFOLIO_DOMAINS || '').split(',').map(norm).filter(Boolean));

export const IS_PF_DOMAIN = DOMAINS.has(norm(window.location.hostname));
export const PF_BASE = IS_PF_DOMAIN ? '' : '/portfolio';
export const pp = (sub = '') => `${PF_BASE}${sub}` || '/';

export const API = `${process.env.REACT_APP_BACKEND_URL}/api/portfolio`;
