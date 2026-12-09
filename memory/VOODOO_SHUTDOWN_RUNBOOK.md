# Voodoo Land Bot — Shutdown Runbook

**Status:** Discontinuation in progress (reselling agreement ending)  
**Created:** 2026-12-09  
**Last audit:** 2026-12-09 — 0 stale Infobip routings, 0 active numbers on Voodoo

---

## Current State

| Item | Count | Notes |
|------|-------|-------|
| Active numbers on Voodoo | 0 | All released or migrated |
| Users migrated to Nomadly | 2 | @soulless73, @AimHigghh |
| Users notified of shutdown | 4 of 7 | @Fargo024, @Marionrennee, @SonderSon7 unreachable (Telegram bot-initiate restriction) |
| Wallets with balance > $5 | ~5 | Most $5.00 are sign-up bonuses |

---

## Per-User Migration Checklist

Run `move_voodoo_user_to_nomadly_2026-12.js` for each user. The script now handles all steps below automatically, but verify each one.

### 1. Numbers & Plans
- [ ] Active numbers copied to Nomadly DB with new SIP credentials (`kam:` prefix)
- [ ] Stale `connectionId` and `messagingProfileId` stripped (Telnyx is deprecated)
- [ ] Plan, expiry date, and auto-renew settings preserved
- [ ] Old numbers pulled from Voodoo DB; transfer logged in `numberTransfersOut`

### 2. Infobip Landing Number Reroute ⚠️ CRITICAL
**Root cause of @AimHigghh's broken calls post-migration.** Retell numbers use an Infobip landing number as a bridge. The landing number's voice config determines which brand's webhook receives calls.

- [ ] For each number with `landingNumber` set and `provider: retell`:
  1. Find the landing number on Infobip: `GET /numbers/1/numbers` → match by number
  2. Delete old voice config: `DELETE /numbers/2/numbers/{numberKey}/voice`
  3. Create new config: `POST /numbers/2/numbers/{numberKey}/voice` with `callsConfigurationId: "nomadly"`
  4. Verify: `GET /numbers/2/numbers/{numberKey}/voice` → confirm `nomadly`
- [ ] The migration script does this automatically via `ib.configId()`. Verify by checking logs for `✓ landing ... rerouted to nomadly`.
- [ ] Numbers with provider `multitel` or no `landingNumber` skip this step (no Infobip bridge).

### 3. SIP Credentials
- [ ] New `kam:` credentials generated (Kamailio auth, not Telnyx)
- [ ] SIP domain set to `sip.speechcue.com` (not `sip.voodooivr.xyz`)
- [ ] Old Voodoo SIP username recorded in `movedFrom.sipUsername` for audit trail
- [ ] User notified with new server/username/password via NomadlyBot message

### 4. Wallet Transfer
- [ ] Voodoo wallet `usdOut` incremented by balance
- [ ] Nomadly wallet `usdIn` incremented by same amount
- [ ] Transaction records created in both DBs (`account-transfer-out`, `account-transfer-in`)

### 5. Caller IDs & Bird Verification
- [ ] `webCallerIds` copied to Nomadly with `movedFrom: 'voodoo'`
- [ ] Voodoo copies marked `status: moved_to_nomadly`
- [ ] `birdCallerIdVerify` records copied (if exist)

### 6. AI Agents, Audio & Call History
- [ ] `aiAgents`, `ivrAudioFiles`, `ivrAudioStore`, `aiCalls` copied
- [ ] Audio URLs rewritten from `voodooivr.xyz/assets/` → `2.speechcue.com/assets/`
- [ ] Verify audio URLs return HTTP 200

### 7. Call Engine DID Mapping
- [ ] `setDidApps()` called for migrated numbers → Asterisk global `DIDAPP_<digits>` set to Nomadly's ARI app

### 8. User Notification
- [ ] NomadlyBot message sent with: number, plan details, new SIP credentials, wallet balance
- [ ] Message includes ⚠️ warning to update softphone/dialer with new server and credentials

---

## Unreachable Users

Telegram bots cannot initiate conversations with users who never opened them. For these users:

| Username | Status | Fallback |
|----------|--------|----------|
| @Fargo024 | Shutdown notice undelivered | Show in-bot message on next visit, or contact via admin Telegram |
| @Marionrennee | Shutdown notice undelivered | Same |
| @SonderSon7 | Shutdown notice undelivered | Same |

**Option A:** Set a pinned message or /start greeting in the Voodoo bot directing remaining users to @NomadlyBot.  
**Option B:** Contact them from the admin's personal Telegram (@onarrival1).

---

## Infrastructure Teardown (after all migrations complete)

### Phase 1 — Soft Shutdown
- [ ] Disable new sign-ups / number purchases on Voodoo bot
- [ ] Set Voodoo bot /start message to redirect to @NomadlyBot
- [ ] Keep bot running for read-only access (users can view their history)

### Phase 2 — Service Shutdown
- [ ] Stop `app-voodoo` PM2 process (`pm2 delete app-voodoo-a app-voodoo-b`)
- [ ] Remove from deploy pipeline (`deploy.yml` → remove `deploy-voodoo` job)
- [ ] Remove from `sync-whitelabel.yml` dispatch

### Phase 3 — DNS & Certs
- [ ] Point `voodooivr.xyz` A record to a static page or remove
- [ ] Remove `sip.voodooivr.xyz` DNS records (SRV + A pointing to old Telnyx SIP)
- [ ] Remove `panel.voodoohost.xyz` DNS
- [ ] Remove Let's Encrypt certs for Voodoo domains
- [ ] Remove nginx config: `/etc/nginx/sites-available/voodoo` + sites-enabled link
- [ ] Remove upstream `app_voodoo` from `conf.d/nomadly-upstreams.conf`

### Phase 4 — Data
- [ ] Archive Voodoo MongoDB (Railway `zephyr.proxy.rlwy.net:53512`, DB: `voodoo`)
- [ ] After archive verified, consider shutting down Railway Mongo instance
- [ ] Remove Voodoo env file: `/opt/nomadly/shared/app-voodoo/backend.env`
- [ ] Remove repo mirror: `/opt/nomadly/repo/app-voodoo.git`

### Phase 5 — Shared Resources Cleanup
- [ ] Telnyx: Delete Voodoo SIP connection `3070492034289632530` and Call Control app `3070492048516711701`
- [ ] Telnyx: Delete messaging profile `4001a13a-23a5-430d-8c9c-8e7c4f6bdc4a`
- [ ] Infobip: Verify `voodooland` callsConfigurationId has zero numbers routed to it (audit: 0 as of 2026-12-09)
- [ ] Infobip: Delete `voodooland` calls configuration after confirming zero usage
- [ ] Remove Voodoo brand assets: `sms-app/brands/voodooland/*`, `js/assets/brand/voodooland`
- [ ] Remove Voodoo APK: `static/voodooland-sms.apk`

---

## Lessons Learned

1. **Infobip landing numbers must be rerouted during migration.** A Retell number's Infobip landing inherits the source brand's `callsConfigurationId`. Without rerouting, incoming calls go to the old brand's webhook and get rejected as orphaned. The migration script now handles this automatically.

2. **Strip stale provider fields.** Migrated numbers carried `connectionId` and `messagingProfileId` from Telnyx (deprecated). These should be removed to avoid confusion. The migration script now destructures these out.

3. **SIP domain change requires explicit user action.** Users must update their softphone from `sip.voodooivr.xyz` to `sip.speechcue.com`. The migration message warns them, but follow-up may be needed.

4. **Telegram bot-initiate restriction.** Bots cannot DM users who never opened the bot. Plan alternate contact channels for unreachable users.
