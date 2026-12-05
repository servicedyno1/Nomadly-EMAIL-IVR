# Bird caller-ID verification not arriving — +15109393784 (Smadav) — 2026-12-04/05

Status: UNRESOLVED, auto-retry paused until ~2026-12-05T12:05Z (`birdCallerIdVerify.cooldownUntil`, DB smadav).

## Established (evidence, not theory)
- Number bought on Retell 2026-12-04T14:17:59Z, landing = Infobip +18589109771. Retell config is identical to the
  verified local Retell number +18254358741 (same Twilio trunk, fallback on).
- Normal calls reach it: Bird trunk call → target → landing → app-wl at 22:38 (Infobip call history confirms).
- 33 Bird verification registrations for the target (first one 71 s after purchase): Bird answers `pending` every time,
  but Infobip's own call history (`GET /calls/1/calls/history`) shows NO inbound call in any arm window. nginx shows no webhook.
- Control 23:56Z: registered the Infobip landing +18589109771 itself on Bird (skips Twilio/Retell) → also no call in 120 s
  (control entry deleted afterwards). So it is not specific to the target number or to Retell/Twilio.
- Last verification call that ever arrived on any brand: 2026-12-03T03:05Z (+13614158360 → +18779782478). Nothing since.
- No inbound SMS either (Bird error text says "verification messages" — checked, it is not sending SMS).

## Balances checked
- Infobip €37.33 OK. Bird: no balance API, no 402, daily spend $1.21/$200, trunk calls completing. Retell: no balance API,
  concurrency 0/20, inbound forwarding works. Twilio/Telnyx keys in app-wl env are dead accounts (401) — not in this path.

## Not known
- Why Bird accepts the registration but no call arrives. Bird API exposes no reason (verify `{}` → E01001 only;
  verification calls are not in `/voice/calls`). Candidates: Bird's verification provider throttling the workspace after
  repeated unanswered attempts (E13002 seen 6×), or an account eligibility/approval hold. Only Bird dashboard/support can tell.

## Don't repeat
- "Local numbers can't verify" — false (+18254358741 verified 12-01).
- Retell `/v2/list-calls` is removed → use `POST /v3/list-calls` (returns `items`); fallback-forwarded calls are not listed there.
- Retry loop: 5 arms per ~30 min then E13002 → hourly cooldown; this churn may itself keep Bird's limiter tripped.
