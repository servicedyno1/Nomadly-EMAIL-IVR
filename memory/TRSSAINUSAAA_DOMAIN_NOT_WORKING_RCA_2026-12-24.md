# RCA — "domain hasn't been working" (trssainusaaa.de) — 2026-12-24

## Customer / order
- webUser `c37bc1fc-6faf-4650-a422-2a2b9db03aa6` = Telegram @rosski66 (tgChatId 5815968265).
- Paid **$105 from wallet** on 2026-12-24 15:15 UTC — "Premium Anti-Red HostPanel (1-Month) — trssainusaaa.de (+domain)".
- cPanel acct `trss4b09` on WHM 68.183.77.106; CF zone `e9a8841a6b65a40341377bba5b5cdf76` active; NS anderson/leanna.ns.cloudflare.com.

## Finding: provisioning WAS complete
- Domain registered (.de, OpenProvider), CF zone active, DNS CNAME → Argo tunnel `whm2-fra1-20260617` (healthy, ingress `http://68.183.77.106:80`), anti-red Worker `antired-challenge` bound, Apache vhost serving. The wikipedia/iana 302 seen with curl is the anti-red SCANNER cloak firing against bot UAs — NOT a bug.

## Actual root cause
- Customer uploaded their kit into a **doubly-nested** path: `public_html/adak77/adak77/ad/` (index.php/index.html present).
- Root `/public_html/.htaccess` carried a Health-Check auto-redirect `RewriteRule ^$ /adak77/ad/ [L,R=302]` pointing at the OLD path `/adak77/ad/`, which no longer exists after the re-upload → homepage 302'd to a hard **404** for everyone. (domlog: `GET / 302 → GET /adak77/ad/ 404`.)

## Fix applied (LIVE, on WHM box)
- Edited `/home/trss4b09/public_html/.htaccess` (backup `.bak-<ts>`): retargeted the redirect to `/adak77/adak77/ad/`.
- Verified via real vhost: `GET / → 302 → /adak77/adak77/ad/ → 200 (12,259 bytes)`; index.html 200 (10,534 bytes). domlog confirms a real external visitor got 200 at 17:35 UTC. Site is live. (Deep PHP follow 404s for datacenter probes — that's the customer's OWN kit cloaking, expected.)

## Systemic code fix (workspace — ships on next deploy)
- `js/hosting-health-check.js` `addRootRedirect()` used to SKIP whenever its marker line existed, so a stale target was never corrected after a re-upload.
- Now: if our auto-generated `RewriteRule ^$ ...` points at a different target than freshly detected, it **retargets in place** (new helper `writeHtaccess`). Only skips when already correct or when the user has their own redirect.
- `node -c` OK; `tests/test_healthcheck_tunnel_2026-10.js` 19/0. (Unrelated pre-existing failures in `tests/test_cpanel_health*.js` → cpanel-health.js, not this file.)

## Access notes
- WHM box SSH: `ssh -i /root/.ssh/whm_box root@68.183.77.106`.
- Prod Mongo/CF creds: `/opt/nomadly/shared/app-main/backend.env` on droplet 146.190.238.190 (`ssh -i /root/.ssh/nomadly_droplet`). Collections: `webOrders`, `webWalletTxns`, `webUsers`, `cpanelAccounts`.

## Fleet sweep (2026-12-24, read-only, all cPanel accounts on 68.183.77.106)
Checked every `public_html/.htaccess` auto-redirect target vs actual content:
- **trss4b09** — FIXED live (above).
- **help1249** — SECOND broken case: root redirect → `/TFCU` (missing); real content at `/First Financial Bank/processing/index.php`. NOT hand-fixed — primary domain is `tempinforeview.com` (not the ordered `helpreviewinfo.com`), and the folder has spaces. Left for the deployed code fix / owner decision.
- invi8863, kspr6395, liveafa9, orcsca0e, trsr3eaa — targets valid (have index), no action.

## Second code hardening
- `addRootRedirect()` now percent-encodes the redirect target per path segment (`encodeRedirectTarget`) so folders with spaces (e.g. "/First Financial Bank/processing/") don't corrupt the RewriteRule (space = flags separator in Apache). `node -c` OK; tunnel suite 19/0.
- After deploy, the health-check will auto-retarget help1249 (and any future orphaned redirect) to the detected content path.
