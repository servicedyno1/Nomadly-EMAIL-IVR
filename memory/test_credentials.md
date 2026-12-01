# Test / Setup Credentials

## CloudIVR web QA (this fork, local preview DB)
- `civr.uxtest@example.com` / `UxTest#2026` — has a dry-run Business number `+13341112222` and one extra/sub-number `+13343334444` (seeded for the "add number to existing plan" UX test). Also has AI agent "Sales AI" (`b0059c9f-cca0-4cd2-aaee-79d77f223f3b`) with +13341112222 assigned as its dedicated number. Numbers set to provider `telnyx`, preview wallet $1000, audio clip `aud-split-test` ("Split test clip") for Bulk IVR campaign tests; a preview "Split test" campaign (2 parts) exists. App mounts under `/cloudivr` on preview; login path `/cloudivr/login`, dismiss cookie banner (`Allow all`) first.


- Setup assistant tests (2026-11-17): Alice owns local test Texting Number `mn_ab01` (+12025550111, row in `esimLines`) so IVR "send the caller a text" keys can be saved.

## Secrets Vault (Nomadly)
- The full `/app/backend/.env` credential set is stored encrypted at `/app/memory/nomadly.vault.enc`.
- **Vault passphrase:** `Katiekendra123@`
- Restore on a fresh pod:
  ```bash
  VAULT_PASSWORD='Katiekendra123@' bash /app/scripts/vault.sh unlock
  bash /app/scripts/setup-nodejs.sh
  ```
- `frontend/.env` is gitignored — create it with the current pod's `REACT_APP_BACKEND_URL` if missing.
- Fresh-pod gotchas (2026-10-13): if `/app` is empty except `.git`, extract code with `git archive HEAD | tar -x -C /app`.
  Run root `yarn install --ignore-engines` and `frontend/ yarn install` SEQUENTIALLY (parallel runs corrupt the shared
  yarn cache → `Cannot find module 'es-abstract/...'`; fix = `yarn cache clean` + delete node_modules + reinstall).
  Also `pip install -r backend/requirements.txt` and `apt-get install ffmpeg` (.emergent/system_deps.txt).
  Local Mongo starts empty → run `node scripts/seed_panel_apps_test.js` for the panel test account.
- Dev Telegram bot is `@Nomadlytestbot` (`TELEGRAM_BOT_TOKEN_DEV`). Because `SKIP_WEBHOOK_SYNC=true`, the bot does NOT
  auto-repoint its webhook — on a fresh pod call Telegram `setWebhook` for the DEV token only, with
  `<REACT_APP_BACKEND_URL>/api/telegram/webhook`. NEVER touch `TELEGRAM_BOT_TOKEN_PROD` (@NomadlyBot → 2.speechcue.com).
- ✅ 2026-10-26 (late) re-setup (fresh pod, `/app` populated by platform mid-session, no `.env` files, no ffmpeg/node_modules):
  pod alias `https://vault-setup-30--5ddhk04r.preview.emergentagent.com` (platform rewrote frontend/.env to it; UUID
  `9e15b42a-2af8-4aa6-8f9d-2c4f9084bd6e.preview.emergentagent.com` → same pod, verified via access-log marker). Same runbook:
  vault unlock (275 lines) → apt ffmpeg/whois/netcat + pip (parallel) → root yarn → frontend yarn (sequential, no pin needed) →
  `frontend/.env` → dev-only flags appended (NOT in vault, vault NOT re-locked): `WEB_CLOUDIVR_DRY_RUN=true`,
  `TWILIO_ENABLED=false`, `CLOUDIVR_WEB_ON=true`, `WEB_TRYCALL_LIVE=false`, `CLOUDIVR_CHANNEL_LINK=https://t.me/CloudIVRNET` →
  `setup-nodejs.sh` (re-run after the alias switch) → restart → DEV bot setWebhook (was on old `setup-vault-app` pod) → seeds.
  Owner skipped setup questions → defaults: preview SIMULATED, DEV bot moved here, infra SSH keys NOT restored, sample accounts.
  Fresh DB: Alice `civr.alice@example.com` / `AliceTest#2026` = Business dry-run numbers (2026-11-06: `+13346972125`, `+18037534921`; old `+15156445901` is gone), $380, audio library has
  2 uploaded 50 s clips ("VM test vm50.wav", "VM test vm50.mp3"). Bob `civr.bob@example.com` / `BobTest#2026`, $500, no numbers.
  Panel `wpapps01`/`246810`. Login UI: dismiss the cookie banner first (`cookie-allow-all`) or it blocks the Sign in button.

- ✅ 2026-10-26 re-setup (fresh pod, `/app` populated by platform, no `.env` files): pod
  `https://vault-setup-30--5ddhk04r.preview.emergentagent.com` (UUID alias `a792a8d1-6141-4bf0-b8de-5ef146484714.preview.emergentagent.com`
  → same pod, verified via access-log marker). Vault → 275-line `backend/.env` (dev mode, local Mongo) + appended dev-only flags
  `WEB_CLOUDIVR_DRY_RUN=true TWILIO_ENABLED=false CLOUDIVR_WEB_ON=true WEB_TRYCALL_LIVE=false CLOUDIVR_CHANNEL_LINK`. apt
  ffmpeg/whois/netcat installed. Owner choices: preview SIMULATED; DEV bot webhook moved from old `vault-app-61` pod → this pod.
  Seeds: panel `wpapps01`/`246810`; CloudIVR Alice (Business dry-run +17377031678, $380), Bob ($500, no numbers), QA trial
  `qa.trial1793002485@example.com` / `QaTest#2026x`; testing-agent sign-up `qa.sipfunnel1793027826@example.com` / `QaTest#2026x`.
  Egress IP `35.225.230.28`: ConnectReseller whitelist FAILS (401 / "Login failed" — stale CR creds, known). Alerts: EdenAI $4.43,
  Twilio 401 (known). Untracked root + frontend `yarn.lock` deleted after install.

- ⚠️ 2026-10-20 re-setup (pod `https://vault-setup-30--5ddhk04r.preview.emergentagent.com`, egress IP `34.170.12.145`, CR whitelist PASSED):
  upstream `webpack-dev-server` 6.1.0 + `webpack-dev-middleware` 8.4/8.5 (released 2026-10-17/18) break `yarn start`
  ("Can't import the named export 'Logger' … webpack-dev-middleware/client/utils/log.js"). Local-only workaround (no tracked
  change): temporarily set frontend `resolutions` → `"webpack-dev-server": "6.0.0"`, `"webpack-dev-middleware": "8.3.0"`,
  `yarn install --ignore-engines`, then restore the original package.json. Vault `DIGITALOCEAN_API_TOKEN` returns 401
  (stale/revoked in vault) → DO size/catalog/RDP sync fail on the dev pod only.
- ✅ 2026-10-22 re-setup (fresh pod, `/app` populated by platform): pod `https://vault-setup-30--5ddhk04r.preview.emergentagent.com`
  (alias `https://vault-setup-30--5ddhk04r.preview.emergentagent.com` routes to the same pod — both verified). Egress IP `34.170.12.145`
  (CR whitelist PASSED, WHM cPHulk whitelisted). Steps: vault unlock → `frontend/.env` (REACT_APP_BACKEND_URL=pod, WDS_SOCKET_PORT=443)
  → apt ffmpeg/whois/netcat + pip (parallel) → root yarn → frontend yarn (sequential, wds 6.0.0 / wdm 8.3.0 pin still required —
  upstream still 6.1.0/8.5.0; package.json restored after) → `setup-nodejs.sh` → restart backend+frontend → DEV bot (@Nomadlytestbot)
  setWebhook → `<pod>/api/telegram/webhook` → seed panel test account → deleted untracked yarn.lock files.
  Twilio READ-ONLY init reports "account AC754f… status 4 is not active" (vault Twilio creds — account inactive).
- ✅ 2026-10-22 (later) re-setup on pod `https://vault-setup-30--5ddhk04r.preview.emergentagent.com`
  (alias `app-vault-setup-1.preview.emergentagent.com` also routes here — both verified /api/health 200). Same steps as above
  (wds 6.0.0 / wdm 8.3.0 pin still required). Egress IP now `35.193.209.116`: WHM cPHulk + Host Access whitelisted OK, but
  ConnectReseller whitelist FAILS (API 401 + browser automation "Login failed" → CR panel creds in vault likely stale;
  CR domain calls from this dev pod will fail). DEV bot webhook → `<pod>/api/telegram/webhook` (verified, no errors).
  Panel test account re-seeded (`wpapps01` / `246810`, login verified). `TWILIO_ENABLED` is NOT in the vault (unset = Twilio on).
- ✅ 2026-10-22 (3rd) re-setup on pod `https://vault-setup-30--5ddhk04r.preview.emergentagent.com` (UUID alias
  `5ed988f7-3278-4d80-bc3c-55e8d98d9d26.preview.emergentagent.com` routes to the same pod — both /api/health 200).
  Same runbook steps; wds 6.0.0 / wdm 8.3.0 local pin STILL required (upstream 6.1.0 / 8.5.0), package.json restored.
  Egress IP back to `34.170.12.145`: CR whitelist PASSED, WHM cPHulk + Host Access OK. DEV bot webhook repointed from old
  `ac76aa2f…` pod → `<pod>/api/telegram/webhook` (no errors). Panel `wpapps01`/`246810` re-seeded + UI login verified.
  Startup alerts: Telnyx balance $7.38 (warn <$10), EdenAI $4.98 (warn <$5), Twilio 401 (account inactive — known).
- ✅ 2026-10-23 re-setup (fresh pod, `/app` populated by platform): pod `https://vault-setup-30--5ddhk04r.preview.emergentagent.com`
  (UUID alias `839d2a0b-800d-4b9c-8cbb-5b901c2bf000.preview.emergentagent.com` → same pod, both /api/health 200).
  Egress IP `34.16.56.64`: CR whitelist PASSED, WHM cPHulk + Host Access OK. Frontend now resolves wds 5.2.7 / wdm 7.4.6
  (package.json resolution `~5.2.1`) → the old 6.0.0/8.3.0 local pin is NO LONGER needed. `WEB_CLOUDIVR_DRY_RUN` is NOT in
  the vault → appended `WEB_CLOUDIVR_DRY_RUN=true` to dev `backend/.env` (vault NOT re-locked — do this on every fresh pod
  until it is). DEV bot webhook repointed from old `vault-app-setup-3` pod → `<pod>/api/telegram/webhook` (no errors).
  Panel `wpapps01`/`246810` + CloudIVR Alice/Bob re-created (Alice dry-run number +13807100346, $380). TTS step of the smoke
  script skipped (spends provider credits). Startup alerts: Telnyx $5.01, EdenAI $4.81, Twilio 401 (known).
- ✅ 2026-10-23 (2nd) re-setup (fresh pod, `/app` populated by platform, no `.env` files): pod
  `https://vault-setup-30--5ddhk04r.preview.emergentagent.com` (UUID alias `09487ecd-b7df-4e50-8814-23c73fce34e2.preview.emergentagent.com`
  → same pod, verified via access-log marker). Egress IP `35.193.209.116`: WHM cPHulk + Host Access OK; ConnectReseller whitelist
  FAILS (API 401 + browser "Login failed" — CR panel creds in vault stale; CR domain calls from this dev pod fail). Frontend resolves
  wds 5.2.7 / wdm 7.4.6 (no pin needed). NOT in the vault → appended to dev `backend/.env` (vault NOT re-locked on purpose so
  dev-only flags never reach prod via `railway_setup_prod.js`): `WEB_CLOUDIVR_DRY_RUN=true`, `TWILIO_ENABLED=false`,
  `CLOUDIVR_WEB_ON=true` (without it `/cloudivr` + `/api/cloudivr-web/*` return 404), `WEB_TRYCALL_LIVE=false`.
  `WEB_DYNO_PAY_API_KEY` is NOT in vault or secret store → preview top-ups show the PREVIEW placeholder address.
  DEV bot webhook repointed from old `vault-launch-6` pod → `<pod>/api/telegram/webhook` (no errors). Panel `wpapps01`/`246810`
  + CloudIVR Alice (dry-run +15156442785, Business, $380) / Bob ($500) re-created; UI logins verified on admin, /panel, /cloudivr.
  Seeded with a safe variant of cloudivr_web_smoke.sh (no TTS / top-up / campaigns). Startup alerts: Telnyx $14.99 ok,
  EdenAI $4.81 (warn), Twilio 401 (known).
- ✅ 2026-10-23 (3rd) re-setup (fresh pod, `/app` populated by platform, no `.env` files): pod
  `https://vault-setup-30--5ddhk04r.preview.emergentagent.com` (UUID alias `bb9196c5-6b8c-411b-ba7f-ced8cddbd322.preview.emergentagent.com`
  → same pod, both /api/health 200). Same runbook; wds 5.2.7 / wdm 7.4.6 (no pin needed). Dev-only flags appended to
  `backend/.env` again (NOT in vault, vault NOT re-locked): `WEB_CLOUDIVR_DRY_RUN=true`, `TWILIO_ENABLED=false`,
  `CLOUDIVR_WEB_ON=true`, `WEB_TRYCALL_LIVE=false`. DEV bot webhook repointed from old `app-vault-launch-1` pod →
  `<pod>/api/telegram/webhook` (no errors). `APP_OPEN_API_KEY` verified (OpenAI /v1/models 200, `whisper-1` listed; a real
  transcription call returned status `empty` for a tone = code path OK). Panel `wpapps01`/`246810` + CloudIVR Alice/Bob re-created
  (see CloudIVR section). Startup alerts: Telnyx $14.99 ok, EdenAI $4.81 (warn), Twilio 401 (known).





- ✅ 2026-10-24 re-setup (fresh pod, `/app` populated by platform, no `.env` files): pod
  `https://vault-setup-30--5ddhk04r.preview.emergentagent.com`. Same runbook (vault unlock → frontend/.env →
  apt ffmpeg/whois/netcat + pip → root yarn → frontend yarn sequential, wds 5.2.7 → `setup-nodejs.sh` → restart → DEV bot
  setWebhook → seeds). Dev-only flags appended to `backend/.env` (NOT in vault, vault NOT re-locked): `WEB_CLOUDIVR_DRY_RUN=true`,
  `TWILIO_ENABLED=false`, `CLOUDIVR_WEB_ON=true`, `WEB_TRYCALL_LIVE=false`, `CLOUDIVR_CHANNEL_LINK=https://t.me/CloudIVRNET`
  (CLOUDIVR_CHANNEL_LINK is NOT in the vault either — owner must confirm it is set in production backend.env).
  Egress IP `136.70.105.25`. Panel `wpapps01`/`246810` re-seeded. CloudIVR (local DB, fresh):
  Alice = Business `+19786001640` + Pro `+15674050075` (both SIP), AI agent **Ava** id `6155bd1b-e392-4566-83a8-2a229bf3a34e`
  (Sunrise Dental, recording ON), one real recorded browser test call in Call history. Bob = Starter `+17858810036`.
  Alice + Bob `createdAt` back-dated 45 days (so they do NOT get the 30-day welcome card); register a new account to see it.
  Google Calendar: `GOOGLE_OAUTH_CLIENT_ID` / `GOOGLE_OAUTH_CLIENT_SECRET` NOT set yet → booking UI shows "not switched on yet".
- ✅ 2026-10-25 re-setup (fresh pod, `/app` populated by platform, no `.env` files): pod
  `https://vault-setup-30--5ddhk04r.preview.emergentagent.com` (UUID alias `816bc220-0ce3-45a8-9e80-4062058560e8.preview.emergentagent.com`
  → same pod, verified via access-log marker). Same runbook (vault unlock 275 lines → `frontend/.env` → pip + root yarn → frontend
  yarn sequential → `setup-nodejs.sh` → restart → DEV bot setWebhook (was on old `subscription-check-20` pod) → seeds). The platform
  installed ffmpeg/whois/netcat itself. Dev-only flags appended again (NOT in vault, vault NOT re-locked): `WEB_CLOUDIVR_DRY_RUN=true`,
  `TWILIO_ENABLED=false`, `CLOUDIVR_WEB_ON=true`, `WEB_TRYCALL_LIVE=false`, `CLOUDIVR_CHANNEL_LINK=https://t.me/CloudIVRNET`.
  Egress IP `34.170.12.145`. Startup alerts: Telnyx $6.66 (warn), EdenAI $4.49 (warn), Twilio 401 (known).
  Owner choice this session: preview stays SIMULATED (dry-run); DEV bot moved to this pod.
  JS sandbox harnesses need a throwaway mongod: `mongod --port 27999 --dbpath /tmp/mongo27999 --fork --logpath /tmp/m.log`.
  Old pytest suites with hard-coded numbers from earlier pods (test_cloudivr_bot_parity A_NUM/B_NUM, …) fail on a fresh DB — and
  they BUY dry-run numbers on Alice when run; release them afterwards.
- ✅ 2026-10-25 (2nd) re-setup (fresh pod, `/app` populated by platform, no `.env` files, services STOPPED, no node_modules, no
  ffmpeg): pod `https://vault-setup-30--5ddhk04r.preview.emergentagent.com` (UUID alias `b56562f6-e24b-4457-ab69-a16081d46cf2.preview.emergentagent.com`
  → same pod, verified via access-log marker). Same runbook: vault unlock (275 lines) → apt ffmpeg/whois/netcat + pip (parallel) →
  root yarn → frontend yarn (sequential, `--ignore-engines`) → `frontend/.env` → dev-only flags appended (NOT in vault, vault NOT
  re-locked): `WEB_CLOUDIVR_DRY_RUN=true`, `TWILIO_ENABLED=false`, `CLOUDIVR_WEB_ON=true`, `WEB_TRYCALL_LIVE=false`,
  `CLOUDIVR_CHANNEL_LINK=https://t.me/CloudIVRNET` → `setup-nodejs.sh` → restart backend (it auto-starts before pip finishes →
  `No module named 'apscheduler'`) + frontend (auto-started before yarn → `craco: not found`, FATAL) → DEV bot setWebhook (was on old
  `secure-vault-app-59` pod) → seeds → deleted untracked yarn.lock files. The platform rewrote `secure-vault-app-59` → `vault-app-61`
  in 44 tracked docs/tests (left as-is). Egress IP `136.108.30.124`: ConnectReseller whitelist FAILS (CR panel creds stale — known).
  Startup alerts: Telnyx $6.66 (warn), EdenAI $4.47 (warn), Twilio 401 (known). Owner choice: preview SIMULATED; DEV bot moved here.
  Fresh local DB: Alice = Business `+16692098449` (dryRun, keypad menu ON), wallet $380. Bob = Starter `+18482549748` (dryRun), $450.
  Both back-dated 45 days. No Carol / AI agent / call history this time. Panel `wpapps01`/`246810` re-seeded; UI logins verified.
  Later same session (3CX test round, iteration_135): Alice also has Pro `+14179247738`, AI agent **Ava** id
  `7a5fcad8-2523-4366-8267-2b30a3183f1d`, voicemail log `6ade2df3f74a7e050f46a259` (summarised), wallet ~$304.90. Tester left Alice's
  Text Triggers / ring group / AI summaries / webhook OFF (rules kept). SSH keys restored via `scripts/restore_infra_keys.sh` (read-only prod checks).

## CloudIVR free Quick IVR call (2026-10-26)
- QA account with NO numbers (free-call eligible): `qa.trial1793002485@example.com` / `QaTest#2026x` (webChatId `5000000000000003`, DB `test`).
- Reset its free call: `mongosh test --eval 'db.webPrefs.updateOne({_id:"5000000000000003"},{$set:{ivrTrialUsed:false},$unset:{ivrTrialPendingAt:""}}); db.state.deleteOne({_id:"ivrTrialUsed_5000000000000003"})'`
- Preview OTP calls are SIMULATED (callControlId `sim-…`): ringing → playing → code after ~11 s; Accept / Decline / Hang up on the Quick IVR page or Inbox.
- Alice (current pod) numbers: Business `+13313039039`, Pro `+13313039077` (seeded copy), Starter `+13313039088` (seeded copy — Quick IVR/OTP refused with 403 plan_upgrade_required).
- Bob login (`civr.bob@example.com` / `BobTest#2026`) was rejected on this pod (2026-10-26) — use Alice / the QA account instead.

## Environment notes
- Linkly (Shortit "Random" link provider since 2026-10-22): `LINKLY_API_KEY` (secret, in vault + all 4 droplet
  backend.env), `LINKLY_WORKSPACE_ID="414714"`. FREE plan = 100 links total across ALL bots — tests must create as few
  links as possible and delete them (DELETE /api/v1/workspace/414714/links/{id}); never delete linkly.link/2y2V3.
  Do NOT call Linkly analytics endpoints (/clicks, /counters: 100/month). list_links can 429 if called repeatedly.
- `BOT_ENVIRONMENT=development`, `SKIP_WEBHOOK_SYNC=true` (dev sandbox — does NOT touch production Telegram/Telnyx/Twilio).
- `TWILIO_ENABLED` (added 2026-10-22): reversible Twilio kill-switch. unset/`true` = current dual-provider
  behavior; `false` = Twilio hidden, purchases steered to Telnyx. Sandbox is set to `false` (Twilio account
  AC754fb3… is suspended). To restore Twilio when reactivated: set back to `true` (+ restart). PROD rollout:
  set in Railway `production` env AND droplet `/opt/nomadly/shared/{app-main,app-wl}/backend.env`.
  See memory/TWILIO_TO_TELNYX_MIGRATION_2026-10-22.md.

## Namecheap API (hosta.sh — vanity NS pilot)
- `NAMECHEAP_USERNAME=richbayo`, `NAMECHEAP_API_KEY` in backend/.env (vault). Whitelisted ClientIp: 136.108.30.124 (OLD pod).
- 2026-10-15 re-setup (fresh pod): vault unlock → `frontend/.env` created (`REACT_APP_BACKEND_URL=https://vault-setup-30--5ddhk04r.preview.emergentagent.com`)
  → pip/ffmpeg/root yarn → frontend yarn (sequential) → `setup-nodejs.sh` → `supervisorctl restart backend` (it starts before
  pip finishes → `No module named 'apscheduler'`) → DEV bot setWebhook. Egress IP now `136.108.30.124` (CR whitelist check failing).
- ⚠️ 2026-10-14 re-setup: pod `https://vault-setup-30--5ddhk04r.preview.emergentagent.com`, egress IP
  `136.70.105.25` — ConnectReseller startup check says it NEEDS whitelisting (Namecheap too). Dev bot webhook →
  `<pod>/api/telegram/webhook`. Pod has Node 20 → frontend needs `yarn install --ignore-engines` (webpack-dev-server 6
  wants Node ≥22.15). Delete the generated untracked `yarn.lock` files after install (avoid a needless prod deploy).
  Prod droplet SSH key restore: `VAULT_PASSWORD=... bash scripts/restore_infra_keys.sh`.
- ⚠️ 2026-10-13 re-setup: current pod egress IP is `34.170.12.145` — ConnectReseller startup check PASSED (already
  whitelisted); Namecheap API whitelist must include it for the hosta.sh pilot
  (previous pods: `35.196.223.235`, `136.108.30.124`). Dev bot webhook now → `https://vault-setup-30--5ddhk04r.preview.emergentagent.com/api/telegram/webhook`.
- Pilot admin endpoints: `GET /api/admin/ns-pilot/status?key=<SESSION_SECRET first 16 chars>` (also start|tick|revert|switch|stop).
- Cron endpoint: `POST /api/cron/ns-pilot-tick` with `Authorization: Bearer $WEBHOOK_CRON_SECRET`.

## HostPanel test account (Phase 4 Apps tab, local sandbox DB)
- `{REACT_APP_BACKEND_URL}/panel` → username `wpapps01`, PIN `246810` (weekly plan, fake account not on WHM, installs are dry-run).
- Re-seed: `node scripts/seed_panel_apps_test.js` (ready app "Demo Site" admin `admin_demo` / `Demo-Admin-Pass-2026!` + failed app /shop).
- Reseller API on this pod points at the LIVE prod reseller DB — test it only via `js/tests/*_2026-10.js` harnesses.

## Voodoo Land (app-voodoo, production droplet) — 2026-10-14
- Bot @Voodoo_landbot, panel https://panel.voodoohost.xyz, call page https://voodooivr.xyz/call. No test user accounts created.
- All secrets (bot token, Mongo URL, Dynopay key, SESSION_SECRET, SALES_DASHBOARD_PASSWORD) live ONLY in
  /opt/nomadly/shared/app-voodoo/backend.env on the droplet — never copied into the repo. Setup: memory/VOODOO_LAND_SETUP_2026-10-14.md
- Voodoo Sales & Profit dashboard: https://voodooivr.xyz/sales (API /api/admin/sales/*). Password = owner-chosen value in
  SALES_DASHBOARD_PASSWORD of /opt/nomadly/shared/app-voodoo/backend.env (set 2026-10-14; not written here — this file is in git).

## CloudIVR web app (preview, local DB) — 2026-10-23
- 2026-10-26 Live page demo data: `cd /app && node scripts/seed_civr_live_demo.js` seeds 3 dryRun campaigns for Alice (seed-live-running,
  seed-live-limited, seed-live-next); `--clean` removes them. Re-run ~20s after any `nodejs` restart (startup recovery resets in-flight demo leads).
- URL: `{REACT_APP_BACKEND_URL}/cloudivr` (login `/cloudivr/login`). Web-only accounts, separate from Telegram users.
- 2026-10-26 (e2e pass) pod setup-vault-app: Alice = Business dry-run `+17377031678` (~$380 → spent by tests), Bob = **Starter** `+19103709316`
  ($450), Carol = `civr.carol@example.com` / `CarolTest#2026` **Pro** `+15512619698` ($225). Dev-only env added: `CLOUDIVR_SUPPORT_LINK`,
  `WEB_APP_URL`. Sign-up is rate-limited per network — clear `db.webLoginAttempts` between QA runs.
- Account A: `civr.alice@example.com` / `AliceTest#2026` (owns dry-run US number, Business plan, ~$380 test wallet)
- Account B: `civr.bob@example.com` / `BobTest#2026` (no numbers, ~$500 test wallet) — use for isolation checks.
- 2026-10-23 (3rd) pod: Alice = `+15156445205` (Business, $380) with 6 seeded log rows (`phoneLogs.seed='civr-features-2026-10'`:
  2 voicemails — one transcript `done`, one `failed` — forwarded, SMS, off_hours, missed from +14155550122 + a peer-matched note).
  Bob = `+19565971129` (**Starter** — no voicemail / Call me first / SIP; use for plan-gating checks), ~$450.
- Re-create/fund: `bash scripts/cloudivr_web_smoke.sh` (registers both, tops wallets up to ≥$300 in the LOCAL DB, buys a dry-run number for A).
- Preview runs `WEB_CLOUDIVR_DRY_RUN=true`: purchases/calls/SIP are simulated; crypto top-ups are live only when `WEB_DYNO_PAY_API_KEY` is set.
- Free test call (landing): preview shows the OTP on screen (dry run). `WEB_TRYCALL_LIVE=true` in backend/.env (+ restart nodejs) = real calls
  and real emailed codes. Limits are per IP: clear `webTryCalls`/`webTryCodes` for qa.* emails between test runs. Owner's real test number
  +13025141000 is used for 30 days (records ip set to `owner-real-test`).
- 2026-10-24: Alice wallet ~$82.50 (Business, recording on); Bob trial reset (`db.webPrefs.updateOne({_id:'5000000000000002'},{$set:{ivrTrialUsed:false}})`, DB `test`).
  Extra QA accounts (password `QaTest#2026x`): qa.cpn1792774767@example.com (Pro dry-run number), qa.coupon1792775586@example.com.
- Google sign-in: hidden until `GOOGLE_OAUTH_CLIENT_ID` (owner's own Google app) is set. No Google test identities yet.
- 2026-10-25 pod (fresh local DB): Alice = Business `+18582696527` (keypad menu ON, AI agent off) + Pro `+13465372632` (AI agent flag
  forced ON in the DB to simulate a legacy Pro line → must fall back to normal handling), agent **Ava** (Sunrise Dental) id
  `746dbcba-5c13-43ff-8d39-6dea530f66bb`, wallet $305. Bob = Starter `+13362969163`, $450.
  Carol = `civr.carol@example.com` / `CarolTest#2026` — ONE Pro number `+15703399558`, no Business line (use for "AI campaign with no
  eligible number"), $300 minus the Pro price. All three back-dated 45 days (no welcome card). Panel `wpapps01`/`246810` re-seeded.
- 2026-10-25 (late) pod b3710235…: dev flags appended to backend/.env (CLOUDIVR_WEB_ON, WEB_CLOUDIVR_DRY_RUN, WEB_TRYCALL_LIVE=false,
  TWILIO_ENABLED=false). Fresh DB: Alice = Business dry-run `+13313039039`, $380. Bob = no numbers, $500. (Carol not re-created.)

- ✅ 2026-10-27 re-setup (pod `https://c4ea8f4e-6caa-4734-adf8-0f01a828b5c7.preview.emergentagent.com`): code copied from GitHub main, vault
  unlocked (252 lines) + dev-only flags appended (WEB_CLOUDIVR_DRY_RUN=true etc.), setup-nodejs.sh run. Local DB seeded:
  Alice `civr.alice@example.com` / `AliceTest#2026` ($380 after a dry-run Business number `+13346972125`), Bob `civr.bob@example.com` /
  `BobTest#2026` ($500). Alice has AI agent "Ava · Sunrise Dental". Production read-only access: SSH droplet key from
  `DROPLET_SSH_KEY_B64` → `/root/.ssh/nomadly_droplet`, prod Mongo only via scripts run ON the droplet.

## CloudIVR admin dashboard (owner) — added 2026-10-29
- URL: preview `<REACT_APP_BACKEND_URL>/cloudivr/admin`, production `https://cloudivr.net/admin`
- Email: moxxcompany@gmail.com  Password: Katiekendra123@
- Second step: 6-digit code emailed to that address. In preview (WEB_CLOUDIVR_DRY_RUN=true) POST /api/cloudivr-web/admin/login also returns `devCode` and the login form pre-fills it.
- Env: CIVR_ADMIN_EMAIL, CIVR_ADMIN_PASSWORD_HASH_B64 (base64 of bcrypt hash) in backend/.env
- Testing agent (iter 181) sign-up via /signup?plan=texting: `qa.texting582973@example.com` / `QaTest#2026x` (no wallet, no numbers).
- iter182 testing-agent sign-up (via /signup?plan=texting): `qa.texting572785@example.com` / `QaTest#2026x` (onboarded with purposes=['texting']).
- iter188 testing-agent landing-checkout sign-up (no balance): `qa.crypto1793567668@example.com` / `QaTest#2026x`.

## Messages + Replace number (iter189, preview)
- Alice `civr.alice@example.com` / `AliceTest#2026` (chatId 5000000000000001): calling number +13346972125 (dry-run), eSIM lines incl. protected real line es_69fcb8db0c34 (+16462556424 — never replace/cancel it). Seeded Messages logs (phoneLogs.seedMsgs=true): +15125550199 (missed + voicemail + inbound text; US→US sends are blocked by the 10DLC rule), +14165550188 (Canadian, inbound text; sending works incl. pictures).
- Bob `civr.bob@example.com` / `BobTest#2026` (chatId 5000000000000002): +13093051619 replaced by +14062358695 (old one "keeps working" 7 days). Wallet topped up +$200 for tests.

- 2026-11-01 iter189 tester: Bob now has replaced pairs +13093051619→+14062358695, +13526551296→+16813810070→+17162659055 (+16813810070 is "Old number" until 2026-11-08). Alice sim eSIM es_9e5b0dd81f37 now +15550138054 (former +15558255540, +15559823054). Wallets restored (Alice $624.94, Bob $174.55). Regression: backend/tests/test_messages_replace_iter189.py (buys + replaces one Bob number per run).

## Phone sign-in (Telesign, added 2026-06)
- Preview (WEB_CLOUDIVR_DRY_RUN=true): any `+1555xxxxxxx` number is SIMULATED — no SMS is sent, and `/auth/phone/start` returns `previewCode`; the UI shows it as "Preview test number: code ######".
- Real numbers use Telesign SMS (`/v1/verify/sms`). Telesign voice is NOT enabled on the account, so real "Call me" requests return `voice_unavailable`.
- Endpoints: POST /api/cloudivr-web/auth/phone/start {phone, channel:'sms'|'voice'}, then POST /api/cloudivr-web/auth/phone/verify {challenge, code, remember, name?, ref?}.
- Account linking: POST /api/cloudivr-web/account/phone/start|verify and /account/email/start|verify (need a signed-in session). In preview, emails @example.com are simulated and return previewCode. Alice may have the test phone +15550177002 linked (preview only).

## 2026-11-10 — Preview test accounts REMOVED (owner request)
- All CloudIVR web test accounts (Alice/Bob/QA/TEST_*, every @example.com) and their data were deleted from the PREVIEW DB only.
  Production untouched. For future UI tests, sign up a fresh @example.com account (dry-run) and delete it afterwards,
  or re-seed with `node scripts/seed_landing_shots.js` / `scripts/seed_e2e_sandbox.js` and clean up after.

## Note 2026-11-12
- In the current pod DB, Alice/Bob accounts were NOT present (testing agent iteration_252). Use `civr.uxtest@example.com` / `UxTest#2026` (chatId 5000000000000077, number +13341112222, audio aud-split-test) for CloudIVR web tests.

- Testing agent (iteration 262, fax landing signup): `qa.fax1794590207@example.com` / `QaTest#2026x` ($0 wallet, no numbers).

## Production live QA (scripts/live_feature_test.js, run ON the droplet from the app-main release dir)
- QA chatId 990000111 (DB test, record flagged qaTest), number now Telnyx SIP trunk +12075037294 (Bird-verified caller ID). Run with `QA_Y=+12075037294 QA_PROVIDER=telnyx node /tmp/lft.js --env backend/.env --pm2 <app-main-a|b> <setup|voicemail|aiin|ai|vmdrop>`.
- For bulk/vmdrop audio use a reachable URL (QA_AUDIO_URL); the old railway default 404s.

## Legal profile QA (2026-11-14)
- civr.uxtest@example.com / UxTest#2026 — legal profile may be filled by tests; clear with db.webAccounts.updateOne({email:"civr.uxtest@example.com"},{$unset:{legalProfile:"",profileDue:""}})
- New sign-ups get profileDue:true (dialog after onboarding).

## 2026-11-14 re-seed (preview)
- civr.alice@example.com / AliceTest#2026 — chatId 5000000000000900, wallet $380, numbers: +13346970100 (Business, dry-run), +13346970101 (Starter/standard, dry-run)
- civr.bob@example.com / BobTest#2026 — chatId 5000000000000901, wallet $500, no numbers
- civr.uxtest@example.com / UxTest#2026 still works

## Real provider test numbers (2026-11-14) — never release without owner OK
- MultiTEL NL mobile +3197010278502 — PROD on onarrival21@gmail.com (chat 5000000000000002); preview copy on civr.uxtest (5000000000000077).
- Infobip GB SMS-only +447860089499 — preview civr.uxtest. Infobip CA +16479457172 + MultiTEL US +18648308599 = system caller rotation.
- Owner's test phone for texts: +31684448264 (corrected 2026-11-15; old +316844448264 was wrong) (as given; looks 1 digit long for NL).

## 2026-11-17 note
- Alice (civr.alice@example.com / AliceTest#2026) now has a legal profile in the preview DB, so campaign validateOnly / outgoing-call routes no longer return 428. Emily harness: `node scripts/emily_e2e.js all 1` (restores +13346970100 menu).
- Production live keypad probe: copy scripts/ivr_live_probe.js to the app droplet, run from the app-main release dir (see file header). Uses owner's +18667977419 (restores its menu) and caller ID +18648308599.

## PRODUCTION CloudIVR API test account (2026-11-24)
- `api-test@cloudivr.net` (chatId 5999999999999102, `qa: true`) — complimentary API access (`apiAccess.grant: true`, 30 days), $25 admin test credit.
- Password + API key were sent ONLY to the admin Telegram chat (not stored here). Re-run `node scripts/setup_api_test_account.js` from the live app-main release to rotate both (revokes old keys; credit is not re-added).

## Portfolio site (`/portfolio` on preview) — owner area uses Emergent-managed Clerk
- Real owner (ADMIN_EMAIL): `hi@richbayo.com` — signs up themselves; no password is seeded.
- Clerk test users (preview instance), roles set in `portfolio_users`:
  - `owner+clerk_test@example.com` / `Test-pass-12345!` — role `admin`
  - `visitor+clerk_test@example.com` / `Test-pass-12345!` — role `member` (no access)
- Headless browsers cannot pass Clerk's bot check. Run `python3 /app/backend/tests/portfolio_clerk_tokens.py`
  → writes `/tmp/clerk_out.json` with `{admin,member}: {id, jwt (API bearer, 1h), ticket}`.
  UI sign-in: open `<preview>/sign-in?__clerk_ticket=<ticket>` (lands on `/portfolio/owner`).
- Email testing: set "Send enquiry emails to" = `delivered@resend.dev`; never leave it as the saved value.
