# Two-way check with a receive-only (send-dead) partner — 2026-12-25

## Ask
"We should still be able to conduct 2-way with 1 active, because a dead number can still RECEIVE SMS — only its sending is dead."
User choices: (1) count it as a PASS for the active line; (2) apply everywhere a partner is needed; (3) dead line stays out of
the sending pool, reused only to receive.

## Mechanics
A SIM-to-SIM check has two legs: `out` (tested line → partner, seen via the PARTNER's inbound webhook) and `back` (partner replies
→ tested line). Previously the partner was only ever a healthy sending line, so 1 active + 1 dead gateway reported "no second line".
On a gateway phone the partner's inbound webhook fires even if the partner can't send, so the `out` leg alone proves the tested
line can send.

## Change (js/bulk-esim/core.js)
- `sendDead(x)` helper + `SEND_DEAD_STATUS` / `SEND_DEAD_HEALTH` constants.
- `recvOnlyPeer(e, ids, onSet)`: last-resort partner finder — a send-dead line whose SIM is present + registered (`simState.ok`),
  GATEWAY ONLY (so receive-capability is verifiable; never risks blaming the tested line for a partner that can't receive).
- Wired into `checkPeer` (auto / pre-use / recheck) and `startPeerDoubleCheck` (customer_peer / admin_peer) as the final fallback.
- `startCheckWith` tags the check `recvOnly: true` when the chosen peer is send-dead.
- Webhook out-leg (`onWebhook`): if `recvOnly`, the partner's arrival PASSES the tested line immediately (soloPass), skips the
  auto-reply (partner can't send), and never scores/rejoins the dead partner.
- `checkTimeouts` safety net: a `recvOnly` check with `legs.out` already in → PASS (soloPass), not `no_return`. No arrival at all
  → real `no_delivery` (the tested line genuinely couldn't send).
- Report text (`stepsText`, `checkAlert`): "✅ (partner receive-only — this line's send proven)".

## Scope / safety
- Gateway route only (phones). Spenza route unchanged — can't verify a dead Spenza line still receives, so no false fails.
- Per-order (perOrderSims) path unchanged — never borrow another customer's line.
- Dead partner never scored by the tested line's check; stays `failed`/`suspended`, out of the send pool.

## Tests
- New `tests/test_bulk_recv_only_peer.js` 8/0.
- Regression: engine 60/0, two_step 15/0, not_arrived 20/0, sim_swap 7/0, dead_line_budget 12/0, revive_cap 6/0,
  admin_run 25/0, admin_check 12/0, bulk_bird 29/0. (Pre-existing unrelated: test_bird_routing 12/7.)
