# Free / test call points — live audit 2026-12-01 (real calls on production)
Harness: `scripts/qa_testpoints.js` (copy on droplet `/opt/nomadly/qa_testpoints.js`, + `botsteps.sh`, `wlsip.sh`, `wlivr.sh`).
Receiving test line: +16479457172 (Infobip CA, account 5000000000000004, voicemail). The inbound leg's `from=` = caller ID the receiver sees.
System test caller IDs (SYSTEM_CALLER_IDS rotation): +18648308599, +19049775682. WLs use the same two (code default).
Fake bot chats used: 9990000001, 8999999999999001/2/3 (web-range ids keep bot replies off Telegram). Web test accounts: 5999999999999101 (trial), 5000000000000004 (owns test line).

## Results — all connect
| Test point | Brands | Result | Receiver saw |
|---|---|---|---|
| Landing "Ring my phone" (/public/try/call-me) | CloudIVR | ✅ answered, menu played | system caller |
| Landing browser call (/public/try/browser) SIP login + WSS register 200 | CloudIVR | ✅ | +18648308599 |
| Web free Quick IVR (/calls/trial) | CloudIVR | ✅ | system caller |
| Web Test my number (/numbers/:p/test-call) | CloudIVR | ✅ AMD→machine | +19049775682 |
| Bot /testsip → /phone/test page → SIP call | Nomadly, Smadav, Voodoo, ProShop | ✅ | +18648308599 |
| Bot 📢 Quick IVR Call — 1 Free (full flow, TTS, /yes) | all 4 | ✅ "Trial marked as used" | system caller |
WL brands have no CloudIVR web/landing (CLOUDIVR_WEB off); their sites are URL shorteners.

## Custom caller ID behaviour
- CALLER_ID_PASSTHROUGH_LIVE is off (bird-only) → only Bird-verified/owned numbers can be shown. Anything else: call still goes out from the system caller (`can't be shown right now`).
- Own system number (+18648308599) shown OK. Unowned (+16465832917) → system number shown. Bot tells the user (CID_REJECTED msg).
- Short/invalid (+123, 12345, +1911) rejected. Browser test + SIP test page: free users can't set custom IDs (403 / "not available on free tests") — by design.

## Fixed + hot-patched live 2026-12-01 (backups /opt/nomadly/deploy-backups/qa-cid-20261201)
1. Invalid long numbers (+18005550000999) were accepted as caller ID on landing, web trial, bot trial (all brands) → `cid-guard.check` now runs `dialIssue`. Live on all 4 apps.
2. Landing: status returns `calledFrom` when the caller ID couldn't be shown; live screen shows the note (TryLive.js `civr-callme-cid-note`).
3. Web trial/Quick IVR: response `notice` when the caller ID couldn't be shown (toast in Trial.js). Trial "How it works" shows both rotating numbers (was only the first → wrong half the time).
⚠️ Hot-patched into live release dirs only (main caaaf75, WL e182b28). Needs Save to GitHub or the next deploy reverts them.

## Open (not fixed)
- SECURITY: `/telegram/webhook` has no secret-token check → anyone can post forged updates as any chat (incl. admin). Fix = setWebHook secret_token + header check (all 4 bots).
- SIP test page gets callerNumber +18778570205 (dead Telnyx ANI) and calls /phone/test/prepare-call → Telnyx (blocked). Real caller is the system rotation; cosmetic.
- MultiTEL inventory login rejected every ~20 min (known).
