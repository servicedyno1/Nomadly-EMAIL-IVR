# CF Origin CA "ORIGIN CA API REJECTED" + "SSL DEFERRED" — 2026-12-25

## Symptom
app-main logs: `[CF] ⚠️ ORIGIN CA API REJECTED (... not part of your account ...)` → every new addon
domain shipped WITHOUT an origin CA cert; downstream `[ProtectionEnforcer] SSL DEFERRED ... origin not ready`
(origin can't terminate TLS → zone stuck on 'flexible').

## Root cause
Cloudflare **deprecated** Origin CA Key / `X-Auth-User-Service-Key` auth on 2026-03-19 (EOL 2026-09-30).
`cf-service.js generateOriginCACert()` used the service-key header when `CLOUDFLARE_ORIGIN_CA_KEY` was set,
else fell back to the Global API Key (`cfHeaders()`), which the Origin CA endpoint rejects as
"zone not part of your account". The droplet had no origin-CA credential at all → always fell back → always failed.
Verified live: service-key auth now returns HTTP 403 "User service key authentication is no longer supported.
Use an API token instead."

## Fix
- Code (`js/cf-service.js`): Origin CA request now prefers `Authorization: Bearer ${CLOUDFLARE_API_TOKEN}`;
  legacy `X-Auth-User-Service-Key` kept only as fallback; warning text + error match updated to the new 403.
  Committed aebcdb655, pushed to servicedyno1/Nomadly-EMAIL-IVR main, auto-deployed (blue-green → app-main-b).
- Credential: `CLOUDFLARE_API_TOKEN` (Cloudflare API Token, **Zone → SSL and Certificates → Edit**,
  **Zone Resources: All zones**) added to droplet `/opt/nomadly/shared/app-main/backend.env`.
  NOTE: first token the user supplied was read-only → create returned 1016; replaced with an Edit-scoped token.
  The earlier mistaken value (a 37-char Global API Key) was removed from the droplet env.

## Verified
- Token end-to-end from both this container and the droplet: Origin CA **CREATE 200** (real cert issued) + **DELETE 200**.
- backend.env mtime 06:16:52 < app-main-b start 06:18:17 → active slot loaded the correct token.
- Since deploy: 0 "ORIGIN CA API REJECTED", 0 ESIM-1002 loop lines.

## Cleanup / notes
- A stale `CLOUDFLARE_ORIGIN_CA_KEY` (the 37-char Global API Key) may still sit in the Emergent secret store.
  It is NOT written to the droplet (shared/backend.env is hand-managed, not synced from the store) and the code
  now prefers CLOUDFLARE_API_TOKEN, so it's inert. User can delete it from the secrets card if desired.
- The app loads CLOUDFLARE_API_TOKEN via dotenv from shared/backend.env at startup (pm2 env shows len 0 — expected).
- Access: droplet `ssh -i /root/.ssh/nomadly_droplet root@146.190.238.190`; env `/opt/nomadly/shared/app-main/backend.env`.
