# RougeBridgeV2: what changes and how to move to it

`RougeBridgeV2` replaces `RougeBridge` as the custody contract for the ETH and USDC that back
qETH and qUSDC.

**Status: live on Base mainnet since 2026-12-06** at
`0xa2324a7086b4526f761501c4a4b35720b6F7d61f` (source verified on Basescan). The backing was moved
from the old `RougeBridge` (`0x0c09C764AdC024497729cd452ECfeE8869d35d83`), which is now empty and
paused. The steps below are kept as the record of how the move was done.

## Why

In the old `RougeBridge` one key was the owner, and the relayer ran with it. That key could pay out to any
address with any id, change the delay and threshold, and take all the tokens at once.

## What V2 does

| Role | Held by | Can do |
|---|---|---|
| owner | the multisig | everything: limits, relayer, guardian, tokens, unpause, pay any queued release, and withdraw all funds 48 hours after asking |
| relayer | a hot key | request releases, and pay the queued ones it requested |
| guardian | a multisig | pause; cancel a queued release; cancel a pending emergency withdrawal |

- A release is paid at once only if it fits the token's instant limit and its daily limit.
  Anything else is queued for `timelockDuration` (24 hours) and can be cancelled meanwhile.
  The relayer pays a queued release itself once the delay has passed.
- The emergency withdrawal waits 48 hours for tokens as well as ETH.
- Ownership moves in two steps and cannot be renounced. The deployer has no role. The relayer
  cannot also be the owner or the guardian.

### What it does not do

- **The owner is fully trusted.** The 48-hour wait is a notice period on the emergency path
  only. The multisig could equally appoint a relayer and raise the limits, with no wait. V2
  protects against the loss of the hot key, not against the multisig.
- **A stolen relayer key is bounded only if someone reacts within 24 hours.** It can take the
  daily limit of each token per window (up to twice across a window boundary) and queue the
  rest. If nobody pauses before those requests mature, it can pay them out.
- **It is not trustless.** The relayer decides which burns to pay, inside the limits.
- If the guardian is the same multisig as the owner, the guardian's power to cancel an
  emergency withdrawal is no check on the owner.

### If the relayer key is stolen or suspected

1. **Pause** (guardian or owner). Nothing is paid while paused, but queued requests keep
   maturing, so do not unpause yet.
2. **Replace the relayer** (`setRelayer`). Every request queued before this can no longer be
   paid by any relayer, including the thief's.
3. **Unpause.**
4. The owner pays the genuine queued releases with `executeTimelock`, and cancels the rest.
5. Burns whose ids the thief used up (an id is accepted once, even if cancelled) need a
   manual refund on RougeChain.

The relayer alerts when the bridge holds a queued request it has no record of. That alert is
the signal for step 1. Make sure the relayer's alerts reach a person.

## What does not change

Deposit and release functions, the queue getter and all deposit, release and queue events are
identical (the tests compare selectors, event topics and the getter's layout). So:

- the node's deposit verifier and payout verifier work unchanged;
- `DepositForwarderFactory` works unchanged (a factory is bound to one bridge, so deploy it
  against V2, after V2).

What does change for the relayer (all in this branch):

- **Start-up check.** On a bridge with `relayer()` its signer must be the relayer and must not
  be the owner.
- **Queued releases are now routine**, not rare. On the old bridge only ETH releases of 1 ETH
  or more were ever queued, and they were executed by hand. The relayer now sends
  `executeTimelock` itself when a queued release it made is due.
- **`ROUGE_BRIDGE_LEGACY_ADDRESS`.** Set to the old bridge, it makes the relayer refuse any id
  the old bridge already accepted. Keep it set for good after the move.

`largeWithdrawalThreshold` no longer exists; per-token limits replace it.

## Moving to it (mainnet). Every step is run by the owner.

Only the primary node verifies bridge deposits and payouts (they are API-side checks, not
block validation), so only the primary node's settings change. No node release and no
activation height are needed.

1. **Rehearse on Base Sepolia** with disposable keys: deploy, deposit, release inside the
   limits, a queued release that the relayer executes after the delay, cancel, pause, relayer
   replacement, relayer start-up check.
2. **Deploy V2** with `scripts/deploy-rouge-bridge-v2.ts`. It holds nothing and nothing points
   at it. Verify the source on Basescan.
3. **Prove the multisig controls V2** before any funds go in: from the Safe, `pause()` then
   `unpause()`. If the guardian is a different account, have it `pause()` too. A wrong owner
   address would make funds sent to V2 unrecoverable.
4. **Stop new activity on the old bridge.** Pause qETH/qUSDC withdrawals on the node and stop
   deposits in the site. The old bridge itself cannot be paused yet (its releases need it
   unpaused), so on-chain deposits to it are still possible; step 8 deals with those.
5. **Let the relayer finish.** Wait until every deposit already made is credited and every
   pending withdrawal is paid and marked fulfilled. Go on only when ALL of these hold:
   - the node lists no pending qETH or qUSDC withdrawal;
   - the relayer's queued-state file has no entries;
   - the old bridge's queue has no request that is neither executed nor cancelled.

   V2 starts with an empty list of accepted ids. `ROUGE_BRIDGE_LEGACY_ADDRESS` (step 9) is the
   mechanical guard against paying an old withdrawal twice; this check is the first one.
6. **Stop the relayer.** Keep its state files; do not delete or reset them.
7. **Check the backing and the old bridge's settings.** Record the old bridge's USDC and ETH
   balances and the qUSDC and qETH supply on RougeChain; the balances should cover the supply.
   Read `largeWithdrawalThreshold()` on the old bridge: a release of that amount or more
   (compared in raw units, for ETH and USDC alike) is queued for 24 hours instead of paid. If
   either balance is at or above it, raise the threshold first.
8. **Move the backing** from the old bridge straight to V2 with the old owner key:
   `releaseERC20(usdc, V2, balance, id)` and `releaseETH(V2, balance, id)`, each with a
   one-off id. Check each transaction emitted a `BridgeRelease` event, not `TimelockQueued`.
   Then **pause the old bridge**, and confirm:
   - V2's balances equal what left the old bridge;
   - the old bridge's USDC and ETH balances are zero;
   - the old bridge has no `BridgeDepositETH` / `BridgeDepositERC20` event after the block of
     step 7. If it has, credit that deposit by hand and move its funds too before going on.
9. **Point the primary node and the relayer at V2**, and set `ROUGE_BRIDGE_LEGACY_ADDRESS` to
   the old bridge in the relayer's settings. The bridge address is read from
   `QV_ROUGE_BRIDGE_ADDRESS` (or `ROUGE_BRIDGE_ADDRESS`) and the address shown to users from
   the node's bridge custody address setting. Restart both, and confirm `/api/bridge/config`
   reports the V2 address and the relayer's start-up check passes.

   Note on the custody address: the node's manual ETH claim credits the sender of a plain ETH
   transfer to that address. V2 accepts plain ETH, so a top-up sent that way could be claimed
   by its sender. Top up with the multisig and do not claim it.
10. **Test with small amounts**: one ETH deposit, one USDC deposit, one withdrawal of each
    inside the limits, and one above the instant limit (queued, then paid a day later).
11. **Reopen** withdrawals and deposits.
12. **Deploy `DepositForwarderFactory` against V2** if the card on-ramp is going live.

Going back: until step 8 nothing has moved. After it, the multisig can return the backing only
through the 48-hour emergency withdrawal, so do step 8 only when steps 1 to 7 are clean.

## Limits to choose before deploying

`USDC_INSTANT_MAX`, `USDC_DAILY_LIMIT`, `ETH_INSTANT_MAX`, `ETH_DAILY_LIMIT`. The multisig can
change them later. A withdrawal above a limit is not refused, only delayed by 24 hours.
