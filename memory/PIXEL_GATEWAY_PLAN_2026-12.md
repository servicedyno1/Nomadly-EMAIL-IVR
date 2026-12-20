# Pixel 7a SMS gateway — research + task list (2026-12-16)

Status: RESEARCH ONLY. No code written, nothing tested on a real device. Not approved to build yet.

## Why
Spenza account suspended (403 ACCOUNT_SUSPENDED). BulkSMS is closed on all bots + web. Idea: send BulkSMS from our own
Pixel 7a phones, two eSIM lines per phone.

## Production volume to replace (bulkesim DB, read-only query, campaign texts 11 Nov – 16 Dec 2026)
- 18,476 sent on 15 active days (~1,230 per active day). Busy days: 3,742 (14 Dec), 2,912 (15 Dec).
- 7–10 lines in use on busy days; max ~500 texts per line per day (cfg textsPerSim 500).
- 436 campaign texts blocked, 32 lines replaced.
- Days grouped by queue time (history[0].at), so the daily split is approximate.
- On paper: 2 phones for an average day, 4 for the peak day, 5 to match the 10 lines used at peak.
  Real number depends on how many texts/day a consumer line survives — UNKNOWN until tested.

## Research findings (web, unverified on device)
- Pixel 7a: two eSIM profiles active at once (MEP, Android 13+), physical SIM slot must be empty. DSDS = one radio,
  lines alternate when sending; not truly simultaneous.
- Android outgoing SMS limit: global settings `sms_outgoing_check_max_count` / `sms_outgoing_check_interval_ms`,
  settable with `adb shell settings put global ...` (no root). An app granted WRITE_SECURE_SETTINGS over adb should be
  able to set them itself — verify. Default value quoted from memory (~30 per window) — verify.
- US carriers prohibit bulk/automated texting from consumer SIMs; silent filtering ("sent" but not delivered) and
  line/account termination are the documented outcomes. No published safe daily limit.
- Remote eSIM install:
  1. Company-owned (device owner) phone on Android 15+: silent download + activation from an activation code
     (`LPA:1$<SM-DP+>$<matching id>`), via Android Management API `ADD_ESIM` or `EuiccManager.downloadSubscription`
     called by the device-owner app. Phone needs internet (Wi-Fi) at that moment. Space successive installs by minutes.
  2. Ordinary app (not device owner): download can be started remotely but the phone shows a consent prompt someone must tap.
  3. Fallback: remote screen control (adb over network) to tap through.
  To verify: our own app as device owner (`dpm set-device-owner`, phone must have no accounts / be freshly reset),
  two managed eSIMs active together on a 7a, remote delete of a dead profile.

## What we already have
- `/app/sms-app` — Nomadly SMS, Capacitor 6 Android app. `DirectSmsPlugin.java` (SmsManager, multipart, per-subscription
  send, SIM list, `subscriptionIds` rotation in `startBackgroundSending`), `SmsBackgroundService.java` (foreground service).
  Manifest has SEND_SMS, READ_SMS, RECEIVE_SMS, READ_PHONE_STATE, FOREGROUND_SERVICE.
- BulkSMS engine sends through one adapter: `js/bulk-esim/core.js` → `P = require('./provider-spenza')` → `P.sendSms({from,to,text,key,account})`.

## Tasks (in order; each independently testable)

### Phase 0 — one-phone proof (blocks everything else)
- [ ] T0.1 Buy 1 Pixel 7a + 2 US eSIM lines from a non-Spenza source. Record the source's texting terms.
- [ ] T0.2 Confirm both eSIMs active together; `adb shell pm has-feature android.hardware.telephony.euicc.mep`.
- [ ] T0.3 Read current SMS limit settings, raise them via adb, confirm no "allow app to send" prompt at 200+ texts.
- [ ] T0.4 Measure texts/hour per line and with both lines alternating.
- [ ] T0.5 Measure line survival: real delivery (to our own handsets on several carriers) at 50 / 100 / 250 / 500 per day.
      This number sets the fleet size and decides go / no-go.

### Phase 1 — app gateway mode (`/app/sms-app`)
- [ ] T1.1 Device login: phone registers as a gateway device with a device token (not a customer account).
- [ ] T1.2 Job loop in the foreground service: pull queued texts, send on the requested subscription, post result
      (sent / failed + Android result code, incl. limit-exceeded).
- [ ] T1.3 Inbound: forward received SMS (from, to-line, body, time) to the server.
- [ ] T1.4 Heartbeat: lines (number, subscriptionId, carrier), signal, battery, app version, send counters.
- [ ] T1.5 Keep-alive: battery-optimisation exemption, restart on boot, wake lock.
- [ ] T1.6 Self-set the SMS limit when WRITE_SECURE_SETTINGS is granted.
- Test: one phone, 20 texts across both lines, statuses and one reply visible on the server.

### Phase 2 — server (`js/bulk-esim/`)
- [ ] T2.1 `provider-gateway.js` with the same interface as `provider-spenza.js`; provider chosen per line/account.
- [ ] T2.2 Device API: register, pull jobs, post result, post inbound, heartbeat (device-token auth, idempotent by message key).
- [ ] T2.3 Lines from phones recorded in `bsEsims` (provider gateway, deviceId, subscriptionId); pacing per line and per device.
- [ ] T2.4 Inbound → existing reply / STOP / HELP handling (`onWebhook` path).
- [ ] T2.5 Device offline or line failing → rest line, requeue unsent, admin alert; unsent refund rules unchanged.
- [ ] T2.6 Admin bot: fleet status, pause/resume a device or line.
- Test: engine tests with a fake gateway device; then a 100-text internal campaign on the real phone.

### Phase 3 — remote eSIM management (only if Phase 0 passes)
- [ ] T3.1 Phone set up as company-owned with our app as device owner (Android 15+).
- [ ] T3.2 Server command "install eSIM" (activation code) → silent download + activate; report result.
- [ ] T3.3 Server command "remove eSIM"; automatic swap of a dead line.
- [ ] T3.4 Fallback path documented: consent prompt / remote screen control.

### Phase 4 — rollout
- [ ] T4.1 Fleet size from T0.5; buy phones, power + Wi-Fi + charging-heat setup.
- [ ] T4.2 Reopen BulkSMS (`/bulkon`) with daily capacity capped to the fleet.
- [ ] T4.3 Decide whether USA texting number comes back on gateway lines.

## Open decisions for the owner
- eSIM source for the lines (and its terms on bulk texting).
- Whether BulkSMS reopens on phones at all, or phones are kept for low-volume texting and bulk moves to registered 10DLC.

## Spenza alternatives (docs research 2026-12-16, nothing signed up or tested)
Spenza endpoints we use: POST /esim, GET /esim/{iccid}/qr, plans, sim-products, sims (usage, service-state, renew-number, assign),
subscriptions cancel, POST /sms (30/min/account), webhooks, register-sip, credit-balance.
- MeiSIM USA (api.meisimusa.com, docs meisimusa.com/api-docs.html) — closest shape: real T-Mobile mobile numbers, order by API,
  POST /api/v1/sms/lines/:number/send, signed inbound webhook, SIP per line (trunk mode), prepaid wallet, test keys.
  Limits: sending switched on per account on request; same text to >3 numbers/hour per line = 429 SAME_TEXT_FAN_OUT;
  bulk/marketing banned ("closes the account"); 2-month first term; no cancel/refund. Handset (Talk & Text) order section not read (page truncated).
- Telnyx (we already have TELNYX_* keys): POST /v2/actions/purchase/esims, GET /sim_cards/{id}/activation_code, real +1 mobile number,
  VoLTE via enable_voice ($5/mo/SIM, best effort, no SLA, live Nov 2026). API SMS from the SIM number: docs have a Messaging tab, not read; verify.
- eSIM.tech: POST /v1/esims/usa → LPA + number in response, 6 US carriers. No SMS-send or SIP API seen. Rate card on request.
- Gigs (developers.gigs.com): plans/subscriptions/sims credentials (QR, activation code), porting, webhooks. No SMS-send API. Sales contract.
- Reach, OXIO, Atomic Mobile, Telegent: white-label MVNO platforms, partner/contract access; not read in depth.
Conclusion: eSIM product replaceable (MeiSIM or Telnyx first). No provider documents bulk SMS from mobile lines; MeiSIM blocks it explicitly.

## White-label platforms read in depth (2026-12-16) — all five sell voice + SMS plans
- Telegent mPaaS (docs.telegent.com, api.telegent.com/v1.0): CLOSEST TO SPENZA. POST /numbers/provision returns number + eSIM QR
  (sample LPA host T-MOBILE.IDEMIA.IO); ProductType Sms-Only | Data-Only | Sms+Data | Sms+Data+Voice; NumberType mvno (a2p or p2p) / iot (p2p only);
  POST /message/outbound (send SMS by API), message route = inbound webhook, voice route = Trunk(SIP) | URL | Forward; port-in/out, webhooks,
  products/packages/subscriptions, distributor sub-accounts. 120 req/min, provision 1/s. Onboarding tab + pricing not read. Send limits/AUP not read.
- Reach (docs.reachplatform.com): talk/text/data plans, pSIM/eSIM activation, MNO choice T-Mobile/AT&T/Verizon, staging env, "outbound SMS" listed under Support
  use cases (looks like notifications to subscribers, verify). Full managed MVNO (storefront, billing, KYC); platform fee per commercial agreement. No SIP seen.
- Gigs: plans carry voiceSeconds + smsMessages allowances, eSIM credentials (QR/activation code), porting. No SMS-send or voice-routing API. Contract.
- OXIO: lines, numbers, plans, porting, webhooks; US + Mexico; API keys only for authorized customers. SMS-send endpoint not confirmed (search summary only).
- Atomic Mobile: AT&T, eSIM subscriptions, plans with voice/SMS/data usage. No SMS-send or SIP shown. Access only with partnership.

## Telegent deeper read (2026-12-17; onboarding index, send-message spec, resources/reference)
- Onboarding is partner-led, not self-serve: POC kickoff + NDA + scope + Slack -> credentials -> webhooks/CDR/SIP -> sandbox testing -> prod cutover -> 30-day review.
  Contact support@telegent.com. No prices published. A2P (10DLC), IoT, static IP are "conditional add-ons" (page /onboarding/add-ons NOT read).
- POST /v1.0/message/outbound: From (our provisioned number), To[] (array, several recipients), Body, CampaignId, MMS. Returns MessageId, Status Queued, Cost
  (sample 0.0045). Delivery/status callbacks go to CallbackMessageUrl on the message route (Spenza had no receipts). No per-number send cap in pages read; API 120 req/min.
- NumberType rules: iot = p2p only; voip = a2p only; mvno = a2p or p2p on a mobile-style line.
- Voice: route types Trunk (SIP, two trunks for failover) | URL | Forward; separate SIP Control Plane API for SIP credentials.
- Hierarchy Aggregator > Distributor > Account > Subscriber > Number; every number needs an Account + Subscriber. Products (wholesale Cost) -> Packages -> Subscriptions.
- eSIM QR returned by /numbers/provision. Auth: OAuth token scoped per ApiEndpoint URL.

## 2026-12-18 — BUILT: phone gateway as Spenza backup (Phases 1+2), not yet on a real Pixel
User choices: admin switches manually (/bulkphones on|off); phones carry BulkSMS only (whole system: test lines, line checks, replies, STOP); 500 texts/line/day, admin-editable; 10DLC ignored.
Server (js/bulk-esim):
- provider-gateway.js — phone registry (bsGwDevices), pairing codes (bsGwPair, one-time, 30 min, soft-used), job queue (bsGwJobs, _id = message id → never double-sends; requeued only if it never left the phone), provider interface, HTTP handlers.
- provider.js — router: Spenza or phones per account; route stored in bsConfig {_id:'route'}; account id "phones".
- core.js — cfg(): phones route → shared pool, autoProvision off, esimDailyLimit=phoneDailyLimit(500), esimPerMin=phonePerMin(6), account rate = online lines × phonePerMin; provisionOne blocked on phones; retired phone line rests restDays then rejoins via a new pre-use check; line checks only pair lines on sending accounts; pickEsim only lines of sending accounts; onStatus split → recordStatus (used by phone delivery reports); setRoute(); bootstrap ignores the phones account.
- _index.js — /api/bulk-gateway/{register,heartbeat,jobs(GET long-poll),result,delivery,inbound}, Bearer device token.
- bot.js — /bulkphones (status), on|off, pair [name], pause|resume|remove ph-xxxxxx; limits via /bulkset phoneDailyLimit / phonePerMin.
Android (sms-app): services/GatewayService.java (foreground dataSync, long-poll, per-SIM send with sent+delivery intents, heartbeat), GatewaySmsReceiver.java (SMS_RECEIVED → inbound, queued if offline), GatewayBootReceiver.java; DirectSmsPlugin gatewayPair/SetNumbers/Start/Stop/Status/BatteryPrompt; www gateway screen (login "Phone gateway (admin)" + Settings). javac-checked against android-34; NOT built into an APK, NOT run on a device.
Tests: js/tests/test_bulk_phone_gateway.js (simulated phone) 28/0; test_bulk_esim_bot_flow 24/0; test_esim_manual_mode 16/0.
Not deployed to production yet. BulkSMS still closed (/bulkon after phone lines pass checks).
Preview DB note: 1975 stale queued preview messages (Nomadly:990000112) were expired as test residue.

## 2026-12-18 (later) — separate app, no login, admin approval, download link
- Gateway moved OUT of the Nomadly SMS app (sms-app reverted to be4d5413d) into its own native app `/app/gateway-app` (com.nomadly.gateway, no Capacitor, no deps). APK built here: static/nomadly-gateway.apk (24 KB), served at `/sms-app/gateway.apk` (must stay under /sms-app/ — the SPA catch-all swallows other paths).
- Identity: GW-<MODEL>-<6 base32 of sha256(Android ID)>; same phone → same ID; reinstall = new token + needs approval again; admin names it (/bulkphones name GW-… Pixel-1).
- Server: /api/bulk-gateway/register {hwId, model} (no code; max 20 pending); jobs → {pending:true} until approved; heartbeat returns {id,name,approved,paused}.
- Bot: /bulkphones [on|off|app|approve|name|pause|resume|remove]. Pairing codes removed.
- Admin "/" menu: all admin commands now registered (52 in preview: main admin + spamhold, callerid, bizinbox, refundpending, gift5all, mpban/unban, hostingstatus, dnsheal, repairshortener, retryorders, jobs, resetdead, testlogs, tunnel + every /bulk* incl. bulkbackfill).
- Tests: test_bulk_phone_gateway.js 31/0. App NOT run on a device/emulator (aarch64 host, no emulator).

## 2026-12-18 — route-aware alerts (user: switch prod to phones, only gateway alerts)
- core.routeQ(c): health checks, stuck/provision checks, volume/warm-up checks, fleet capacity, cancelDead, altLine only touch lines of the active route → no Spenza line alerts while on phones (and no phone alerts while on Spenza). adviseAccounts + provisionCheck skipped on phones. Inbound-down alert wording for phones.
- GW.watch() every minute on phones: phone lost connection / connected again (per device, on change), no phone connected / none approved (every 6 h), SIM without number (daily), battery <20% not charging (hourly), phones waiting for approval (daily).
- Tests: gateway 34/0, bot flow 24/0. To go live: Save to GitHub (main → CI deploy), then admin sends /bulkphones on (keep /bulkoff until a phone's lines pass checks).

## 2026-12-20 — spreading across phones (user-approved design)
- pickEsim on phones: pool sorted by phone busy now (inflightDev) → phone's texts today (phoneToday() = sum of bsEsimDaily over its lines) → line's texts today → lifetime submitted.
- One text at a time per phone: inflightDev Map (phone → line) checked in lineRoom (also covers pinned/test/session texts), set on reserve, cleared in release().
- Senders: tick lanes = online phone lines on the phones route (else sendLanes).
- Per-phone daily cap: phoneDeviceDailyLimit (default 1000), /bulkset phoneDeviceDailyLimit N; /bulkphones shows "today N/limit" per phone.
- Tests: test_bulk_phone_spread.js 7/0 (2 phones × 2 lines, balanced, ≤1 in flight per phone, cap 3 respected); gateway 34/0.
- Still open (user asked earlier, not yet approved to build): "single texts only" mode (campaigns closed, single $1 texts + tests open).

## 2026-12-20 — Single texts only mode
- `/bulkon singles` → BulkSMS open, bsConfig.state.campaignsClosed=true. `/bulkon` → everything on. `/bulkoff` → everything off.
- Refused while on: core createCampaign/createBooking/confirmBooking ('campaigns_closed'), web campaign routes (noCamp middleware: contacts, content, campaigns, test, book, pay), CRM API campaigns, legacy Android app (maintenance). Bot: New campaign → notice, home shows notice. Web page: notice, hides New campaign tab, opens on Single text.
- Single texts, replies, admin/test-line sends keep working. Test: tests/test_bulksms_singles_only.js 16/0.

## 2026-12-20 — One-tap phone approval
- New-phone alert + daily "waiting for approval" reminder carry [✅ Approve GW-…] [🗑 Remove] (callback gwd:a|r:<id>), handled by bot.js onPhoneAction (admin chat only), routed in _index.js callback handler.
- Approve → approved + syncInventory, message edits to result with a Remove button; Remove → removed, no buttons; Approve on a removed phone refused (reopen app to ask again).
- Preview (WEB_CLOUDIVR_DRY_RUN) alerts go through notifyAdmin without buttons; production queues bsNotify with reply_markup.
- Test: tests/test_bulk_phone_approve_buttons.js 9/0; gateway 34/0.

## 2026-12-20 — Campaign waitlist + name on approve
- Waitlist (bsWaitlist {_id: cid, notified}): bot "New campaign" in singles mode shows 🔔 Notify me (callback bse-wl); web POST /bulksms/waitlist, GET /bulksms → waitlisted. /bulkon (campaigns reopen) → setCampaignsClosed(false) notifies each waiting customer once (bsNotify key campaigns_open; bots + web inbox), admin reply shows the count. /bulk + /bulkon singles show waiting count.
- Web singles mode: header + single-text hint no longer advertise campaign prices.
- Name on approve: after Approve, 3 free name buttons (Pixel-N / Phone-N, not used by another current phone) → gwd:n:<id>:<name>.
- Tests: test_bulksms_singles_only.js 24/0, test_bulk_phone_approve_buttons.js 12/0.

## 2026-12-20 — Pixel: "Allow" did nothing (Android restricted settings)
- Cause: Android 13+ silently refuses SMS permissions for apps installed from a browser ("restricted settings") — no dialog.
- App v1.1 (versionCode 2, same key): refusal without a dialog → help dialog with steps + "Open app settings" (App info → ⋮ → Allow restricted settings → Permissions SMS/Phone/Notifications). static/nomadly-gateway.apk rebuilt; live after deploy.
- Build env reinstalled this fork: /opt/gradle-8.7, /opt/android/sdk (platform 34, build-tools 34.0.0), ARM aapt2 /opt/android/arm/build-tools/aapt2 (lzhiyong 34.0.3); build with --offline.
- Not tested on a physical device.

## 2026-12-20 — Managed phones (QR device-owner setup), app v1.2 (versionCode 3)
- User chose "Fully managed phones (wipe + scan QR)".
- App: GatewayAdmin (DeviceAdminReceiver), ProvisioningActivity (GET_PROVISIONING_MODE → fully managed; ADMIN_POLICY_COMPLIANCE), Managed.java: grant SMS/phone/notification perms via setPermissionGrantState, STAY_ON_WHILE_PLUGGED_IN, auto-enable + start; silent self-update via PackageInstaller session; reboot via dpm.reboot. Boot receiver re-grants.
- Server: static/nomadly-gateway.json {versionCode, versionName, certChecksum}; heartbeat stores versionCode/managed, returns update {versionCode,url} (approved, older) and reboot once (rebootReq). provisioningPayload() for QR.
- Bot: /bulkphones setup [WIFI PASS] → QR photo + steps (keep "Erase downloaded SIMs" unticked, 6 taps on welcome screen); /bulkphones reboot GW-…; status shows 🛡 managed + version.
- Still manual: Android SMS warning limit (adb once) — device owner can't change it. Phone identity changes after the wipe → approve the new ID, remove the old one.
- Tests: test_bulk_phone_managed.js 14/0, gateway 34/0, approve buttons 12/0. NOT tested on a real phone.
- 2026-12-20 later: user REJECTED the wipe/QR option. QR payload + QR photo removed; /bulkphones setup now gives no-wipe steps: USB debugging, temporarily remove Google accounts, `adb install`, `adb shell dpm set-device-owner com.nomadly.gateway/.GatewayAdmin`, SMS limit setting. App unchanged (GatewayAdmin.onEnabled → Managed.setup). Managed test 11/0.
- 2026-12-20: Nomadly Setup app (module gateway-app/setup, com.nomadly.setup v1.0, same key) → static/nomadly-setup.apk at /sms-app/setup.apk. Installs Gateway via PackageInstaller session with PACKAGE_SOURCE_STORE (API 33+) so SMS permission isn't "restricted"; removes a browser-installed Gateway first; Update button when /sms-app/gateway.json has a newer versionCode. /bulkphones app now gives Setup-app steps. NOT tested on a real phone (Android 15+ "enhanced confirmation" could still restrict — fallback: adb device owner, /bulkphones setup).
- 2026-12-20: Gateway v1.3 (versionCode 4): SMS limit lifted via Shizuku (dev.rikka.shizuku api/provider 13.1.5). App checklist "Lift" → install/start Shizuku (Wireless debugging pairing, no computer) → Shizuku permission → `pm grant com.nomadly.gateway WRITE_SECURE_SETTINGS && settings put global sms_outgoing_check_max_count N` (reflection Shizuku.newProcess). After that the app sets the limit itself from heartbeat `smsLimit` = cfg.phoneSmsLimit (default 10000, /bulkset phoneSmsLimit N); reports limitControl. Status shows "(set from bot)" / "tap Lift in the app". Managed test 14/0, gateway 34/0. Not tested on a real phone.
- 2026-12-20: Live Pixel-1 = GW-PIXEL7-7IMQH4 (prod BULK_ESIM DB on droplet: query with BULK_ESIM_MONGO_URL/BULK_ESIM_DB from /opt/nomadly/shared backend .env). Approved, v1.3, limit 10000 (limitControl), but lines [] while app shows ✓ permissions.
- Gateway v1.4 (versionCode 5): heartbeat `diag` (perms, modems, simStates, activeSubs, esimProfiles, airplane, errors) + per-line `signal` 0–4. Server cleanDiag/whyNoLines → /bulkphones shows "❌ no SIM lines — <reason>" and 📶 bars. Managed test 19/0, gateway 34/0.
- 2026-12-20: Fast blocked-line detection (phones only): core lineFailed/pauseLine/recheckPaused. failRun (reset on a sent text) ≥ lineFailPause(5) or noSvcRun (Android codes 2/4) ≥ lineNoServicePause(3) or undeliveredStreak ≥ 5 (DLR failed; replaces number swap on phones) → health suspect + failPause{why,recheckAt}; one alert; healthCheck keeps it suspect while failPause; recheckPaused every min starts a delivery check every lineRecheckMin(30); passing check clears pause; 2 failed checks → sending_failure (existing). 503/404/rate not counted. Retries: message.avoid[] + esimId cleared for phone texts so the retry picks another line (failed line only if nothing else fits). Test test_bulk_phone_line_pause.js 16/0; gateway 34/0, spread 7/0, bot flow 24/0, singles 24/0.
- 2026-12-20 12:40: Live Pixel-1 now v1.4, both lines seen: +19012459579 (subId 3) and +16152399549 (subId 2), carrier "vodafone NL", signal 1 bar, 72% not charging. smsLimit 10000 kept, but limitControl false (reinstall dropped the WRITE_SECURE_SETTINGS grant → tap Lift again for bot control).
- Gateway v1.5 (versionCode 6): non-managed self-update — "Automatic updates" checklist row (Install unknown apps for Gateway); session install with USER_ACTION_NOT_REQUIRED + PACKAGE_SOURCE_STORE; if Android still wants a tap → one "Tap to update" notification; max 1 try per version / 6 h. Setup v1.2 (versionCode 3): updates without prompt (USER_ACTION_NOT_REQUIRED). whyNoLines no longer uses esimProfiles (always 0 without carrier privileges).
- 2026-12-20 ~12:50 PROD BUG FOUND: prod has BULK_ESIM_USE_MAIN=true → syncAccount `if (!e && P.sharedMain()) continue` skipped ALL phone lines (bsEsims had 0 phone lines) + shared perMin cap hit phones. Fixed: both exclude phones (isGw / route). Verified locally with BULK_ESIM_USE_MAIN=true.
- Prod state: BulkSMS reasons ['closed'] (admin never ran /bulkon singles), route phones. Prod bulk DB = BULK_ESIM_MONGO_URL/BULK_ESIM_DB (bulkesim); 4 apps (main, wl, voodoo, proshop) share it with BULK_ESIM_WORKER=true (leader lock bsLocks.worker).
- Alerts now name phone + ID + 📞 numbers (provider-gateway tag()), pause alert names phone. no-SIM alert includes whyNoLines.
- Gateway v1.6 (versionCode 7): refuses to send if job subId isn't active or its number ≠ job.from (code 100 WRONG_SIM → temporary → other line; never falls back to default SIM); DLR PendingIntent MUTABLE (was IMMUTABLE → pdu missing → every DLR looked "delivered"); TP-Status 0x20–0x3F ignored (pending). Jobs now include `from`.
- segs(): exact GSM-7 (ext chars ^{}\[~]|€ = 2, backtick → UCS-2) and UCS-2 (emoji = 2) packing, 160/153 & 70/67; frontend StepMessage aligned. 17 edge cases checked.
- Pending live tests after deploy: lines sync + delivery check (A↔B), texts A→B: 160 / 161 / 306 / 307 GSM, € / { ext, emoji 70/71, accents, newline, STOP reply, SIM-swap refusal.
- 2026-12-20 13:17 LIVE: deploy 40b5a0b synced lines ESIM-0979 (+19012459579, SIM1 subId3, tester → available) and ESIM-0980 (+16152399549, SIM2 subId2, service, testing). Admin ran /bulkon singles 13:03 (reasons [], campaignsClosed true). pre_use check 13:11:27: SIM2→SIM1 job "sent" by phone, but no inbound/DLR after 6 min (both roaming on vodafone NL, 1 bar). Early inbound posts 12:24/12:35 returned ok:false (lines not synced yet → dropped).
- Fix (not deployed): re-install of an approved, not-removed phone with the same hwHash keeps approval (was: every reinstall/update re-registration required Approve again = the user's "repeatedly asking admin permission"). approve-buttons test 14/0, gateway 34/0.
- 2026-12-20 13:30: user: SIM2→SIM1 check text never showed in Messages. App bug found: Activity.RESULT_OK == -1 == old "unconfirmed" code → an unconfirmed send looked like success. v1.7 (versionCode 8): UNCONFIRMED=99, SENT "errorCode" → radioError on results; SIM self-test (each SIM texts the other "Nomadly line test xxxx", waits 120 s, records send result/radio error/received on which subId; receiver swallows self-test texts) triggered by app "Test" row or `/bulkphones test GW-…` (heartbeat selfTest:true once) → admin alert with plain-word Android result. Managed test 24/0, gateway 34/0. NOT deployed yet.

## 2026-12-21 — prod check + same-number/session billing loophole closed
- PROD STATE (live bulkesim DB, read-only): route=`phones` (set 2026-12-19 by admin 5590563715); BulkSMS reasons [] (open), campaignsClosed true (singles-only). All 4 bulk apps online as blue/green slots (app-main-a, app-wl-b, app-voodoo-b, app-proshop-b), latest commit 4177d6c. Worker leader lock held.
- Pixel-1 (GW-PIXEL7-7IMQH4) ONLINE lastSeen 18:34Z, v1.7. Lines: +16292439348 (NL KPN, sub6, 2 bars) + +16152399549 (vodafone NL, sub2, 2 bars). +19012459579 gone (replaced by +1629). Phone-line esims live: ESIM-0980 (+1615, tester, available/healthy), ESIM-0983 (+1629, service, available/healthy).
- Two-way self-test PASSED BOTH directions 17:47Z (+1629↔+1615 send ok + received). Replies verified LIVE: 4 active gateway conversations (ESIM-0983/0980), replyRoute CAN REPLY=true for all; reply billing flat $1 (replyBill, bot.js:387 + cloudivr-web/bulksms.js:53) — unchanged by route.
- Smadav single-text audit: heaviest user Smadav:5659972081 used exactly the 3 free single texts to 2 DIFFERENT numbers then stopped (smsPaid flips lazily on the 4th send, which never came). Nobody used sessions (withSession=0). So "free" = the 3-free intro, not a review dodge.
- LOOPHOLE CLOSED (core.js singleTextMode): was counting only sessionId:null single texts (`oneUsed`) toward the free intro, so conversation replies never pushed a customer to paid single-text pricing. Now a new `realUsed`/`REAL_OUT` counts single texts AND conversation replies; once total real outbound ≥ PAID_FREE_INTRO (3) → smsPaid. `oneLeft` (free-remaining display) unchanged. Tests: bulk_esim_paid_single 7/0, reply_routing 11/0, one_free 8/0, paid_receipt 8/0, singles_only 24/0, one_guard 41/0, unpaid_holds 4/0, winback 9/0, pending_text 7/0, NEW test_bulk_esim_session_loophole 3/0. (Pre-existing unrelated fails: one_tap_upgrade, admin_one — fail on clean HEAD too.)
- NOT YET DEPLOYED: needs Save to GitHub (push to main → CI deploys app-main + syncs WhiteLabel → app-wl/voodoo/proshop).
- 2026-12-21 BACKFILL APPLIED (js/ops/bulk_backfill_sms_paid.js, idempotent, dry-run default): retroactively set smsPaid on existing customers whose real history (single texts + conversation replies, successful only) ≥3 or who left a single-text star review. PROD result: 42 records flipped (smsPaidBackfill marker), smsPaid total 24→66; re-run flips 0. Admin Nomadly:5590563715 auto-skipped (via env TELEGRAM_ADMIN_CHAT_ID); smsExempt accounts skipped. Effect is LIVE immediately (all 4 apps honor smsPaid). Script also honors a new smsExempt customer flag now enforced in core.singleTextMode (never pays). New/updated tests: test_bulk_esim_session_loophole 4/0 (incl. exempt case).
- STILL PENDING DEPLOY: forward-looking loophole close (core.js realUsed) + new tests + ops script need Save to GitHub → CI (app-main + WhiteLabel sync → wl/voodoo/proshop). Until then, NEW customers' future session-only activity won't auto-flip; the retroactive backfill already covers existing ones.
- 2026-12-21 REPLY/SINGLE-TEXT NUDGE: the moment a free-intro customer uses their last free text (3rd real text — single or reply), the receipt warns the next single text is $1 (keep $20). Bot: bot.js re-checks singleTextMode after a free send → appends i18n one_next_paid (en/fr/zh/hi/fa). Web: cloudivr-web/bulksms.js returns nextPaid {price,minBalance}; frontend SingleText.js shows a toast.info. New test test_bulk_esim_nudge.js 8/0 (uses the tg_sim bot driver; sets values.freeOneSends=100 to bypass oneGuard then restores). Live in preview after nodejs restart. Full batch green: paid_single 7, session_loophole 4, nudge 8, reply_routing 11, one_free 8, paid_receipt 8, singles_only 24, one_guard 41, winback 9.
- 2026-12-21 TESTER FLOAT + COMING-BACK: core.reconcilePhoneTester(c) (phones only, exported) — if no healthy/usable tester on the GW account but another phone line is healthy, demote dead tester(s) to service and promote that line (alert once/day per line, incident tester_promoted reason health_reconcile). Runs at end of healthCheck() and checkNewLines(), so a new/returning eSIM that passes its check becomes the tester automatically. ready() now returns comingBack = phones && !paused && no service/tester line && ≥1 approved phone (GW.approvedCount). Bot home / Single text / New campaign / admin shortcut show i18n coming_soon (5 locales) instead of off_one; web SingleText.js shows a banner + disables Send. Auto-resume is inherent (ready() recomputes live). Test test_bulk_phone_tester_float.js 10/0 (parks other GW + null-account lines during run, restores after). Regression: phone sim_change 18, gateway 34, line_pause 16, managed 24; esim nudge 8, reply_routing 11, paid_receipt 8, singles_only 24, one_free 8, automation 12 — all green.
- NOTE: lineQ includes account:null lines whenever any account exists (even on phones; routeQ does not). Prod has no usable null-account lines today, so harmless, but a stray legacy Spenza line marked available+healthy would count as "ready" on phones.
- 2026-12-21 BULKSMS PROMOS/CHANNELS: PROD CHECK — bot AutoPromo bulksms_esim featured & running on all 4 bots (20 Dec 19:00 en evening: main 350, wl 65, voodoo 7, proshop 18 users). Review posts to @Hostbay active (5 on 20 Dec). Channel ads: nm-sms only 3/65 @Hostbay posts in 30 d (last 14 Dec); @Hostbay 16:00 slot on 20 Dec lost — a deploy at 15:35 killed the post mid-render, claim stayed 'claimed' forever.
  USER CHOICES: keep campaign copy while campaignsClosed; BOTH daily slots BulkSMS on @Hostbay; add BulkSMS to @CloudIVRNet (implemented as its 16:00 slot daily — SMS_SLOTS constant in channel-ads.js).
  CODE (channel-ads.js): smsSlot(chat,hm) gated by promoCopy.themeEnabled('bulksms_esim') (off when /bulkoff or BULK_ESIM_PROMO=false); plan(...,{sms}) forces nm-sms (@Hostbay: botclip 65%/art) or new CloudIVR screen bulk-sms (/app/bulk-sms, screen 60%/art), pillar + AI copy rotate (SMS_USES); featured slot skips the book poster; CloudIVR caption prompt gains BulkSMS + SMS_FACT when open; ctaUrl honours topic.cta → cloudivr.net/app/bulk-sms?utm…; stale claim (>20 min, still 'claimed') taken over in place by tick() (no delete; reclaimedFrom) so a deploy mid-post no longer loses the slot. studio: bulk-sms screen + saved shots channel-ads-src/bulk-sms-{desktop,phone}.jpg (prod has no CHANNEL_ADS_DEMO_* so login screens use saved shots; captured from preview as civr.uxtest); capture CSS now also hides whats-new-backdrop, onboarding, bulksms-pool-down. Test tests/test_channel_ads_bulksms.js 13/0; test_bulksms_closed_ads 6/0. NOT DEPLOYED (Save to GitHub).
- 2026-12-21 PERIODIC CHECKS + ADMIN DIGEST: (a) dueCheck now re-checks every healthy line when stale even with NO traffic since last pass (kind 'idle') — idle service lines are proven too, so no dead SIM waits unchecked (before=pre_use/warmup, during=volume/spike, periodic idle=new). Was gated by sentSince (service idle lines skipped). (b) New core.checkDigest(c): every checkDigestHours (default 24, DEFAULTS) one admin message lists each line (role, number, health, delivery checks passed/missed since last digest, last pass age) and says "All N passed" or ⚠️ with miss counts — passes are now reported, not only failures. Marker bsConfig _id:'checkDigest'. Scheduled every 30 min (fires when due); first run after deploy fires immediately. Failure alerts unchanged (immediate). User-reported no-delivery re-check unchanged (silent-death guard in checkTimeouts). Test tests/test_bulk_check_digest.js 9/0. Regression: phone tester_float 10, sim_change 18, gateway 34, esim automation 12, reply_routing 11 — green. NOT DEPLOYED (Save to GitHub).
- 2026-12-21 CHARGE STAMP ON SMS RECORDS: sendOne(... ,{charge}) now writes m.charge={amount,kind} on each bsMessages doc. Callers pass what was actually billed — bot.js: free_intro(0)/paid(1)/reply(1)/winback(0)/admin(0); cloudivr-web/bulksms.js: free_intro/paid/reply/winback/api. So logs show free-intro vs paid at a glance (previously no price on the message; charge was only a separate wallet transaction, which is why heavy senders "looked free"). Investigation confirmed NO free-riding: e.g. Nomadly:8737445617 sent 28 singles = $38 charged in transactions ledger; first 3 per user are the free intro by design. Nomadly:6253403841 = Interac/"Bounce Pay" phishing (4 texts, paid) flagged by MsgWatch — abuse, offered auto-block (not built). Stamp applies to NEW messages only. Test: test_bulk_esim_nudge.js 11/0 (asserts 3×free_intro/0 + 1×paid/1 + every record stamped). Regression: reply_routing 11, paid_receipt 8, one_free 8, singles_only 24, session_loophole 4, paid_single 7. NOT DEPLOYED (Save to GitHub).
