// On its own domain (REACT_APP_ESIMPORTAR_DOMAINS) the site owns the root; on shared hosts and preview it lives under /esimportar.
const norm = (h) => String(h || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').split(':')[0].replace(/^www\./, '');
const DOMAINS = new Set(String(process.env.REACT_APP_ESIMPORTAR_DOMAINS || '').split(',').map(norm).filter(Boolean));

export const IS_ESP_DOMAIN = DOMAINS.has(norm(window.location.hostname));
export const ESP_BASE = IS_ESP_DOMAIN ? '' : '/esimportar';
