# eSIM infinite re-check loop on a conclusively-dead line — 2026-12-25

## Symptom (prod logs, app-main-a)
ESIM-1002 +19176652078 (gw-GW-PIXEL7-7IMQH4-17) cycled every ~10 min since 03:55:
`testing → failed ("pre-use check failed twice") → testing ("account re-connected") → …` (13+ cycles),
firing a ❌ Bird-fail admin alert + a ♻️ "is back" alert each round and burning 2 Bird check SMS per cycle.

## Root cause
`core.js` `syncAccount()` revive gate (was line ~455):
`const back = e.status === 'retired' || (P.isGw(account) && e.status === 'failed' && (e.campaignSent||0) < phoneLineBudget)`
A dead SIM that stays physically in the phone is `status:'failed'`, gw, campaignSent 0 → `back=true` on EVERY sync.
The revive (line 459) marks prior pre_use fail tests `superseded`, resetting the 2-strike counter, so `preUse` re-tests,
fails twice, sets `failed`, next sync revives again → infinite loop. Genuine SIM removal→return is a different path
(`retireMissing` → `status:'retired'`), so the `failed` clause only ever matched dead-in-phone lines.

## Fix (workspace — js/bulk-esim/core.js)
- New const `REVIVE_MAX = 1`.
- Failed-line revive now gated on `(e.reviveTries||0) < REVIVE_MAX`; each auto-revive does `reviveTries: +1`.
  After the cap the line stays `failed` (conclusively dead) and is only retestable via explicit admin /bulkdc.
- A genuine `retired→back` (real re-insert) resets `reviveTries: 0` → fresh automatic chances.
- Regression test `tests/test_bulk_dead_line_revive_cap.js` (6/0). Engine suite 60/0; dead_line_budget 12/0;
  two_step 15/0; sim_swap 7/0; bird_checks 29/0; not_arrived_suspect 20/0; admin_run_report 25/0.
  (Pre-existing unrelated failure: tests/test_bird_routing.js 12/7 — fails identically on clean code.)

## Prod intervention
- Pre-capped the live doc: `bsEsims.ESIM-1002.reviveTries = 2` (DB `bulkesim`). Harmless on current prod code;
  the moment the fix deploys the loop halts on the next failure with zero further revives. ESIM-1002 was the only looper
  (only line with >20 history entries). NOTE: the fix only takes full effect after deploy of app-main.

## Other log anomalies observed (NOT fixed — flagged to owner)
- `[CR-Whitelist] API test failed (attempt #30): status 401` — ConnectReseller SearchDomainList rejects the droplet
  (IP not whitelisted or `API_KEY_CONNECT_RESELLER` wrong/expired). Domain ops via ConnectReseller may be impaired.
- `[CF] ORIGIN CA API REJECTED … set CLOUDFLARE_ORIGIN_CA_KEY` — new addon domains ship without an origin CA cert
  (weaker CF↔origin TLS); also a `*.onlineinvite.stream` zone-access error.
- `[ProtectionEnforcer] SSL DEFERRED … origin not ready` — frequent; appears to be grace-period behavior, likely benign.

## DB / access
- bulk-esim collections live in Mongo DB **`bulkesim`** (NOT `test` from DB_NAME env). Web store uses `DB_NAME`.
- Droplet 146.190.238.190 `ssh -i /root/.ssh/nomadly_droplet`; env `/opt/nomadly/shared/app-main/backend.env`; app dir `/opt/nomadly/current/app-main`.
