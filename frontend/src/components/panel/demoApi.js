// HostPanel demo: a password-less tour of the real dashboard with sample data. Nothing reaches the server;
// anything that would change something answers with DEMO_BLOCKED (the panel shows it like any other notice).
export const DEMO_DOMAIN = 'sunrise-bakery.com';
export const DEMO_ADDONS = ['sunrise-catering.com'];
export const DEMO_BLOCKED = 'This is the demo — nothing can be changed here. Get your own hosting to use this feature.';
export const demoSession = () => ({ token: 'demo', demo: true, username: 'demo', domain: DEMO_DOMAIN, isGold: true, plan: 'Premium Anti-Red HostPanel (30 Days)' });

const day = (n) => new Date(Date.now() - n * 86400000);
const iso = (n) => day(n).toISOString().split('T')[0];
const ts = (n) => Math.floor(day(n).getTime() / 1000);
const file = (name, type, size, ago) => ({ file: name, type, size, rawsize: size, mtime: ts(ago), fullpath: `/home/demo/public_html/${name}`, humansize: type === 'dir' ? '4 KB' : `${Math.max(1, Math.round(size / 1024))} KB` });
const COUNTRIES = [['US', 1240, 18920], ['GB', 386, 4210], ['NG', 302, 3880], ['CA', 214, 2650], ['DE', 157, 1490], ['FR', 98, 1120], ['IN', 76, 940], ['AU', 54, 610], ['NL', 41, 520], ['BR', 29, 330]];

function analytics(days) {
  const n = Math.max(1, Math.min(Number(days) || 7, 30));
  const series = Array.from({ length: n }, (_, i) => { const v = 90 + Math.round(60 * Math.sin(i / 2) + (i % 3) * 25); return { date: iso(n - 1 - i), requests: v * 14, uniqueVisitors: v, bandwidth: v * 1.9e6, threats: i % 4, pageviews: v * 3 }; });
  const k = n / 30;
  return {
    success: true,
    totals: series.reduce((t, s) => ({ requests: t.requests + s.requests, uniqueVisitors: t.uniqueVisitors + s.uniqueVisitors, bandwidth: t.bandwidth + s.bandwidth, threats: t.threats + s.threats, pageviews: t.pageviews + s.pageviews }), { requests: 0, uniqueVisitors: 0, bandwidth: 0, threats: 0, pageviews: 0 }),
    timeseries: series,
    byCountry: COUNTRIES.map(([country, v, r]) => ({ country, visitors: Math.round(v * k), requests: Math.round(r * k), threats: country === 'NL' ? 3 : 0 })),
    byDevice: [{ device: 'mobile', requests: Math.round(21400 * k) }, { device: 'desktop', requests: Math.round(11800 * k) }, { device: 'tablet', requests: Math.round(1450 * k) }],
    byHost: [{ host: DEMO_DOMAIN, requests: Math.round(30100 * k) }, { host: `www.${DEMO_DOMAIN}`, requests: Math.round(4600 * k) }],
    byStatus: [{ status: 200, requests: Math.round(31800 * k) }, { status: 304, requests: Math.round(2100 * k) }, { status: 404, requests: Math.round(640 * k) }],
    topPaths: [{ path: '/', status: 200, requests: 9800 }, { path: '/menu', status: 200, requests: 4100 }, { path: '/order', status: 200, requests: 2600 }, { path: '/contact', status: 200, requests: 1200 }],
    topUserAgents: [{ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) Safari/604.1', requests: 12400 }, { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0', requests: 8300 }],
  };
}

const GET = {
  '/session': () => ({ username: 'demo', domain: DEMO_DOMAIN, isGold: true, plan: demoSession().plan, addonDomains: DEMO_ADDONS }),
  '/files': () => ({ status: 1, errors: null, data: [file('assets', 'dir', 4096, 3), file('images', 'dir', 4096, 2), file('index.html', 'file', 18432, 1), file('menu.html', 'file', 9216, 4), file('order.php', 'file', 6144, 6), file('style.css', 'file', 12288, 1), file('robots.txt', 'file', 120, 20), file('.htaccess', 'file', 640, 9)] }),
  '/files/content': () => ({ status: 1, errors: null, data: { content: '<!doctype html>\n<html>\n  <head><title>Sunrise Bakery</title></head>\n  <body>\n    <h1>Fresh bread every morning</h1>\n  </body>\n</html>\n' } }),
  '/domains': () => ({ status: 1, errors: null, data: { main_domain: DEMO_DOMAIN, addon_domains: DEMO_ADDONS, sub_domains: [`shop.${DEMO_DOMAIN}`], parked_domains: [] } }),
  '/domains/docroot-modes': () => ({ modes: { [DEMO_DOMAIN]: 'own', [DEMO_ADDONS[0]]: 'own' }, primary: DEMO_DOMAIN }),
  '/domains/flagged-primary': () => ({ blocked: false }),
  '/domains/ns-status': () => ({ status: 'active', nameservers: ['ada.ns.cloudflare.com', 'bob.ns.cloudflare.com'], autoManaged: true }),
  '/domains/ssl': () => ({ success: true, cfSSLMode: 'full', enabled: true, mode: 'full', status: 'active' }),
  '/account/site-status': () => ({ success: true, domain: DEMO_DOMAIN, status: 'online', plan: demoSession().plan, expiryDate: day(-24).toISOString(), autoRenew: true }),
  '/email': () => ({ status: 1, errors: null, data: [{ email: `hello@${DEMO_DOMAIN}`, user: 'hello', domain: DEMO_DOMAIN, _diskused: 44040192, _diskquota: 1073741824 }, { email: `orders@${DEMO_DOMAIN}`, user: 'orders', domain: DEMO_DOMAIN, _diskused: 123731968, _diskquota: 1073741824 }, { email: `events@${DEMO_ADDONS[0]}`, user: 'events', domain: DEMO_ADDONS[0], _diskused: 9437184, _diskquota: 536870912 }] }),
  '/stats': () => ({ quota: { used: 312, limit: 10240 }, bandwidth: { used: 18400, limit: 102400 } }),
  '/mysql/databases': () => ({ databases: [{ database: 'demo_shop', name: 'demo_shop', users: ['demo_admin'] }, { database: 'demo_blog', name: 'demo_blog', users: ['demo_admin'] }], users: [{ user: 'demo_admin', name: 'demo_admin' }] }),
  '/mysql/users': () => ({ users: [{ user: 'demo_admin', name: 'demo_admin' }] }),
  '/mysql/remote-hosts': () => ({ status: 1, data: [], errors: null }),
  '/apps': () => ({ domain: DEMO_DOMAIN, catalog: [], apps: [], live: true }),
  '/subdomains': () => ({ status: 1, errors: null, data: [{ domain: `shop.${DEMO_DOMAIN}`, fullDomain: `shop.${DEMO_DOMAIN}`, subdomain: 'shop', rootdomain: DEMO_DOMAIN }] }),
  '/geo': () => ({ rules: [{ id: 'g1', countries: ['RU', 'KP'], mode: 'block', description: 'Block high-risk countries' }] }),
  '/ip-rules': () => ({ domain: DEMO_DOMAIN, rules: [{ id: 'r1', kind: 'block', target: '203.0.113.7', note: 'Spam bot' }] }),
  '/ip-logs': () => ({ domain: DEMO_DOMAIN, hours: 24, events: [{ at: day(0).toISOString(), ip: '203.0.113.7', country: 'NL', asn: 'Example Hosting', rayId: 'demo1', action: 'block', source: 'firewall', method: 'GET', path: '/wp-login.php' }] }),
  '/anti-red/status': () => ({ success: true, status: 'active', domain: DEMO_DOMAIN }),
  '/security/status': () => ({ success: true, domain: DEMO_DOMAIN, hasCloudflare: true, isGold: true, plan: demoSession().plan, antiRed: { enabled: true }, honeypotEnabled: true, jsChallengeEnabled: false, protectionLayers: 6, stats: { blockedToday: 37, challengedToday: 112 } }),
  '/security/captcha/status': () => ({ success: true, enabled: false }),
  '/security/js-challenge/status': () => ({ success: true, enabled: false }),
  '/security/safe-browsing': () => ({ success: true, safe: true }),
  '/security/blacklist': () => ({ success: true, listed: false }),
};

export async function demoApi(path, options = {}) {
  const method = String(options.method || 'GET').toUpperCase();
  const [p, q = ''] = String(path).split('?');
  const qs = new URLSearchParams(q);
  if (method !== 'GET') throw new Error(DEMO_BLOCKED);
  if (p === '/analytics') return analytics(qs.get('days'));
  if (p === '/visitors') { const d = qs.get('domain') || DEMO_DOMAIN; return { success: true, domain: d, is_main: d === DEMO_DOMAIN, plan_domains: [DEMO_DOMAIN, ...DEMO_ADDONS], since: day(118).toISOString(), total_visitors: d === DEMO_DOMAIN ? 18342 : 2971 }; }
  if (p === '/visitors/recent') return { success: true, domain: qs.get('domain') || DEMO_DOMAIN, visitors: [['US', '/', 'mobile', 'Safari', 3], ['GB', '/menu', 'desktop', 'Chrome', 9], ['NG', '/order', 'mobile', 'Chrome', 14], ['CA', '/', 'tablet', 'Safari', 22], ['DE', '/contact', 'desktop', 'Firefox', 31]].map(([country, path, device, browser, m], i) => ({ at: new Date(Date.now() - m * 60000).toISOString(), ip: `198.51.100.${20 + i * 7}`, country, path, device, browser })) };
  if (p === '/mysql/phpmyadmin' || /^\/apps\/[^/]+\/admin-password$/.test(p)) throw new Error(DEMO_BLOCKED);
  if (/^\/apps\/[^/]+$/.test(p)) return { app: null };
  const fn = GET[p];
  await new Promise(r => setTimeout(r, 150));
  return fn ? fn(qs) : { success: true, status: 1, errors: null, data: [] };
}
