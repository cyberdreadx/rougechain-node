# Bridge Relayer

The bridge relayer connects RougeChain L1 with Base. It runs three jobs in one
polling loop:

1. **Withdrawal fulfillment (L1 → Base):** releases ETH / USDC via the `RougeBridge`
   contract (qETH → `releaseETH`, qUSDC → `releaseERC20`) and XRGE via the BridgeVault
   when users burn qETH / qUSDC / XRGE on L1. Any other token symbol on the EVM feed is
   **never** paid (no default ETH route). Large releases that RougeBridge timelocks are
   persisted in `.bridge-queued-txs.json`, never re-released, and fulfilled from the
   `executeTimelock` transaction; cancellations are surfaced as `CancelledRefundCandidate`.
2. **Deposit watcher (Base → L1):** watches the bridge contracts for deposit events
   and auto-claims them on L1 — users no longer need a manual browser claim.
3. **Failure handling:** reports failed releases to the daemon, alerts on repeated
   failure, and auto-refunds the burned tokens to the owner when a release can't be
   completed.

## Requirements

- **Relayer key**: the key set as `relayer` on `RougeBridgeV2` (`BRIDGE_CUSTODY_PRIVATE_KEY`).
  It signs releases and needs only gas; the funds sit in the bridge contract, which a
  2-of-3 Safe multisig owns. XRGE releases use the separate `XRGE_RELAYER_PRIVATE_KEY`.
- **RougeBridge contract**: a valid `ROUGE_BRIDGE_ADDRESS` is mandatory. The relayer
  runs a startup preflight (chain id, contract code, owner, paused state, USDC support)
  and refuses to start if any check fails. All qETH/qUSDC payouts are released through
  this contract — there is no direct wallet send mode.
- Base RPC access (defaults to Base Sepolia; set `BASE_CHAIN=mainnet` for the live Base bridge).
- Network access to the RougeChain node API.

## Configuration

The relayer and the daemon share `bridge-relayer.env` (loaded via systemd
`EnvironmentFile`). Copy the template and fill it in:

```bash
cp bridge-relayer.env.example bridge-relayer.env
```

| Variable | Purpose |
|----------|---------|
| `CORE_API_URL` | RougeChain node API (e.g. `http://localhost:5100`) |
| `BRIDGE_CUSTODY_PRIVATE_KEY` | Custody EOA private key (**required**) |
| `BASE_CHAIN` | `mainnet` or `sepolia` (default `sepolia`) |
| `BASE_RPC_URL` | Base RPC URL (this is the name the relayer reads — not `BASE_SEPOLIA_RPC`) |
| `ROUGE_BRIDGE_ADDRESS` | RougeBridge contract (ETH/ERC20). **Mandatory**: startup preflight refuses to run without a valid address that has contract code. qETH/qUSDC payouts go only through `RougeBridge.releaseETH` / `releaseERC20`; there is no direct wallet send path and no env var that enables one |
| `XRGE_BRIDGE_VAULT` | BridgeVault contract (XRGE) |
| `BRIDGE_RELAYER_SECRET` | Shared secret authenticating relayer → daemon calls |
| `POLL_INTERVAL_MS` | Poll interval (default 5000) |
| `CONFIRMATIONS` | Confirmations before acting on a tx (default 2) |
| `AUTO_REFUND` | Auto-refund failed withdrawals (default **`false`**). Even when `true`, qETH/qUSDC refunds are gated by `RougeBridge.processedL1Txs` (RPC failure → refused) and XRGE by the vault's processed guard |
| `ROUGE_BRIDGE_OWNER` | Optional expected `owner()`. On the old `RougeBridge` it defaulted to the signing key's address. On `RougeBridgeV2` the signing key must be the contract's `relayer` and the owner is a separate account; both are checked at startup |
| `ROUGE_BRIDGE_LEGACY_ADDRESS` | The retired `RougeBridge` address, so withdrawals it already paid are never paid again from V2 |
| `BRIDGE_USDC_ADDRESS` | Optional; if set it must equal the built-in per-chain Base USDC address (checked at startup) |
| `ALERT_WEBHOOK_URL` | Optional Slack/Discord webhook for failure alerts |
| `DEPOSIT_WATCHER` | Enable deposit auto-claim (default `true`) |
| `DEPOSIT_WATCH_FROM_BLOCK` | Optional start block (default: anchor at chain head, no backfill) |
| `DEPOSIT_MAX_BLOCK_SPAN` | Max blocks scanned per poll (default 2000) |

## Running

### systemd (production)

The relayer runs as `bridge-relayer.service`:

```bash
sudo systemctl restart bridge-relayer.service
journalctl -u bridge-relayer.service -f
```

> The unit runs `npx tsx scripts/bridge-relayer.ts` with `EnvironmentFile=bridge-relayer.env`.
> It replaces the old pm2-managed process — do not run both at once, or two relayers
> will share one nonce and double-release.

### Local

```bash
npm run relayer
```

## Flow

**Withdrawals** — polls `GET /api/bridge/withdrawals` (ETH/USDC) and
`GET /api/bridge/xrge/withdrawals` (XRGE):
- Releases `amountUnits × 10^12` wei (ETH) or `amount × 10^18` (XRGE) to `evmAddress`.
- On success: `DELETE /api/bridge/withdrawals/:txId` to mark fulfilled.
- On failure: `POST /api/bridge/withdrawals/:txId/failure`. After repeated failures
  the daemon flags `shouldRefund`, and the relayer calls
  `POST /api/bridge/withdrawals/:txId/refund` to re-mint the tokens to the owner.

**Deposits** — scans `BridgeDepositETH` / `BridgeDepositERC20` (RougeBridge) and
`BridgeDeposit` (vault) over newly confirmed blocks, then calls
`POST /api/bridge/deposit/auto-claim`. The daemon re-verifies the tx on-chain and
dedupes against manual claims. Failed claims are retried each poll; the scan cursor
and dedup set persist in `.bridge-deposit-watcher.json`.

## Health log

Every 60 polls:

```
[health] uptime=… polls=… eth_ok=… eth_fail=… xrge_ok=… xrge_fail=… \
         refunded=… alerts=… deposits_ok=… deposits_pending=… processed=… inflight=…
```

## Security

- **Never commit `bridge-relayer.env`** — it holds the custody private key and relayer
  secret. It is gitignored; commit only `bridge-relayer.env.example`.
- Run on a trusted machine with access to both the node API and Base RPC.
- Keep only the liquidity you need hot; hold excess in cold storage.

## Daemon withdraw guardrails (EVM + BTC)

- `QV_BRIDGE_WITHDRAW_PAUSED` — emergency kill-switch; blocks all withdrawals when `true`
- `QV_BRIDGE_MAX_WITHDRAW_UNITS` — per-transaction withdrawal cap (0/unset = no cap)
- `QV_BRIDGE_MIN_CONFIRMATIONS` — required Base confirmation depth for deposit claims (default 6)

## BTC ⇄ qBTC relayer (operator notes)

_Moved from the public docs site (docs/bridge/btc-bridge.md)._

### Deploy

#### Daemon env
| Var | Meaning |
|---|---|
| `QV_BRIDGE_BTC_CUSTODY` | Custody BTC address to watch (set to the relayer's derived address). Empty = BTC bridge disabled. |
| `QV_BRIDGE_BTC_NETWORK` | `mainnet` (default) or `testnet`. |
| `QV_BRIDGE_BTC_MIN_CONFIRMATIONS` | Confirmations before honoring a deposit/payout (default 2). |
| `QV_BTC_ESPLORA_PRIMARY` / `QV_BTC_ESPLORA_SECONDARY` | Override the two Esplora bases (network-aware defaults otherwise). |
| `QV_BTC_ALLOW_SINGLE_PROVIDER` | `true` to honor a deposit on the primary alone if the secondary is down (default false = safer). |
| `QV_BRIDGE_BTC_MIN_WITHDRAW_SATS` | Minimum qBTC withdrawal admitted by `POST /api/bridge/withdraw` (default 2000). Rejected before any burn. |
| `QV_BRIDGE_BTC_MAX_NETWORK_FEE_SATS` | Largest network fee a payout may deduct from the withdrawer when verifying fulfilment (default 10000). |
| `BRIDGE_RELAYER_SECRET` | Shared secret; the relayer sends it to fulfill payouts. |

#### Relayer
Copy `btc-bridge-relayer.env.example` → `btc-bridge-relayer.env`, fill in `BRIDGE_BTC_CUSTODY_WIF`
and `BRIDGE_RELAYER_SECRET`, then `npm run relayer:btc`. It prints the custody address it derives —
set the daemon's `QV_BRIDGE_BTC_CUSTODY` to that exact address, and fund it.

#### Fee policy (withdrawer pays the Bitcoin network fee)
The relayer pays the destination `sats − fee`, where `fee` = ceil(vsize × fee rate) of that payout
(vsize computed for P2WPKH inputs with a worst-case signature; the signed tx is checked not to
exceed it). Custody change = inputs − sats, so custody falls by exactly the burned amount.
- `BTC_MAX_NETWORK_FEE_SATS` (relayer, default 10000): if the fee would exceed it, nothing is built;
  outcome `fee_too_high`, retried next cycle. Keep it **≤** the daemon's
  `QV_BRIDGE_BTC_MAX_NETWORK_FEE_SATS`, or the daemon will refuse to fulfil.
- If `sats − fee` ≤ 546 (dust), outcome `below_minimum_after_fee`: the withdrawal is flagged
  `needsReview` in the state file and never paid automatically.
- Adopt-scan recognises both the full-amount (legacy) form and the `sats − fee` form.
- The daemon accepts `paid ≥ owed` (legacy) or `paid + fee ≥ owed` with `fee ≤ cap`, computing
  `fee` from the provider's tx data (Σinputs − Σoutputs, cross-checked with Esplora's `fee`).

**Upgrade order:** deploy the daemon first (it accepts both forms), then the relayer. A new relayer
against an old daemon would have its `sats − fee` payouts refused at fulfilment.

#### Go-live checklist
1. **Testnet first.** `QV_BRIDGE_BTC_NETWORK=testnet` on both daemon and relayer. Run a full
   deposit + withdraw round-trip. The relayer stays in **dry-run** (`BTC_RELAYER_LIVE` unset) until
   you've watched it build a correct payout.
2. Set `BTC_MAX_WITHDRAW_SATS` to a sane per-payout ceiling.
3. Flip `BTC_RELAYER_LIVE=true` only after the testnet round-trip looks right.
4. On mainnet, keep the custody key cold for the deposit-only period if you want; the hot key is
   only needed once you enable withdrawals. Run the relayer as a singleton (two against one wallet
   can double-spend UTXOs). Keep `BRIDGE_DATA_DIR` persistent (the idempotency state lives there).

#### Emergency stop
`QV_BRIDGE_BTC_CUSTODY` unset disables new deposits; `QV_BRIDGE_WITHDRAW_PAUSED=true` on the daemon
halts all withdrawals (shared kill switch); stop the relayer process to halt payouts.

## SOL ⇄ qSOL relayer (operator notes)

The Solana bridge follows the BTC bridge's pattern, not the EVM one: **there is no on-chain
program**. Each user gets their own deposit address; the daemon only watches; a relayer holds the
keys and pays withdrawals. 1 qSOL unit = 1 lamport (9 decimals).

### How it works

- **Deposit.** `POST /api/bridge/sol/deposit-address {recipient}` returns the user's address (stable
  per recipient). They send SOL to it from any wallet or exchange. The daemon credits the address's
  net lamport gain in each **finalized**, successful transaction, only when **two RPC providers
  agree** on it, and mints `deposit − QV_BRIDGE_SOL_DEPOSIT_FEE_LAMPORTS` qSOL. Deposits below
  `QV_BRIDGE_SOL_MIN_DEPOSIT_LAMPORTS` are ignored (each credit is a chain transaction).
  `POST /api/bridge/sol/claim {signature}` credits a deposit the periodic scan missed; it is
  permissionless and can only credit the recipient bound to the address that was paid.
- **Sweep.** The relayer moves each deposit out of its address (the address pays its own 5 000
  lamport fee — that is what the deposit fee covers, so the bridge stays fully backed).
- **Withdraw.** The user burns qSOL via `POST /api/bridge/withdraw` (`tokenSymbol: "qSOL"`,
  `evmAddress` = the Solana destination, kept verbatim — base58 is case-sensitive). The relayer pays
  `lamports − network fee` from custody with the **withdrawal id in a Memo instruction**, waits for
  finality, and calls `DELETE /api/bridge/sol/withdrawals/:txId {solSignature}`. The daemon
  re-verifies on Solana: finalized, succeeded, signed by custody, custody's balance fell, the memo
  names this withdrawal, and the destination gained the owed amount (or owed − that transaction's
  own fee, fee ≤ cap).

### Daemon env
| Var | Meaning |
|---|---|
| `QV_BRIDGE_SOL_CUSTODY` | Custody address payouts come from (the relayer prints it). Unset/invalid = Solana bridge disabled. |
| `QV_BRIDGE_SOL_NETWORK` | `mainnet` (default), `devnet` or `testnet`. |
| `QV_SOL_RPC_PRIMARY` / `QV_SOL_RPC_SECONDARY` | The two RPC providers. Mainnet has public defaults; **devnet/testnet have no default second provider** — set one, or deposits are not credited. |
| `QV_SOL_ALLOW_SINGLE_PROVIDER` | `true` to credit on the primary alone (default false = safer; rehearsals only). |
| `QV_BRIDGE_SOL_MIN_DEPOSIT_LAMPORTS` | Smallest deposit credited (default 1000000 = 0.001 SOL). |
| `QV_BRIDGE_SOL_DEPOSIT_FEE_LAMPORTS` | Flat fee kept from each deposit (default 10000). |
| `QV_BRIDGE_SOL_MIN_WITHDRAW_LAMPORTS` | Minimum qSOL withdrawal, rejected before any burn (default 2000000 = 0.002 SOL). |
| `QV_BRIDGE_SOL_MAX_NETWORK_FEE_LAMPORTS` | Largest network fee a payout may deduct (default 100000). |
| `BRIDGE_RELAYER_SECRET` | Shared secret for the relayer routes. |

### Relayer
`npm run sol:genhd` (in your own terminal) creates the seed phrase. Copy
`sol-bridge-relayer.env.example` → `sol-bridge-relayer.env`, fill in `BRIDGE_SOL_HD_MNEMONIC` and
`BRIDGE_RELAYER_SECRET`, then `npm run relayer:sol`. It prints the custody address — set the
daemon's `QV_BRIDGE_SOL_CUSTODY` to exactly that.

**Custody is a hot float, not the vault.** Set `SOL_COLD_ADDRESS` to a multisig (Squads) or
hardware-wallet address: deposits fill custody to `SOL_HOT_FLOAT_TARGET_LAMPORTS` and everything
beyond goes to cold; custody is trimmed back when it exceeds `SOL_HOT_FLOAT_MAX_LAMPORTS`. A stolen
relayer key can then take the float and the unswept deposits, not the bridge's backing. Refilling
the float from cold is a manual, multisig action; the relayer alerts when custody cannot cover a
pending withdrawal.

**Limits.** `SOL_MAX_WITHDRAW_LAMPORTS` per payout and `SOL_DAILY_LIMIT_LAMPORTS` per rolling 24 h.
These live in the relayer (there is no contract to enforce them), so they bound bugs and bad
requests, not a stolen key — the float size is what bounds a stolen key.

**No double payment.** A payout is signed once and saved to `.sol-relayer-state.json` before it is
sent; only those bytes are ever re-sent. A new payout is built only after the saved one's blockhash
has expired on the finalized chain (plus a margin) **and** custody's history holds no
custody-paid transaction with that withdrawal's memo. If the state file is lost, the memo search
finds existing payouts. If it is unreadable, the relayer refuses to start.

### Go-live checklist
1. **Devnet first**, against a testnet node: `QV_BRIDGE_SOL_NETWORK=devnet` on both, a second RPC
   provider (or `QV_SOL_ALLOW_SINGLE_PROVIDER=true`) on the daemon. Run deposit → mint → withdraw →
   payout → fulfilled, first in dry-run, then `SOL_RELAYER_LIVE=true`.
2. Mainnet: use your own RPC provider for both the daemon and the relayer (public endpoints are
   rate-limited and the deposit watcher polls every assigned address).
3. Set the cold address, float and limits. Run the relayer as a singleton with a persistent
   `BRIDGE_DATA_DIR`.
4. The proxy must expose `/api/bridge/sol/deposit-address` and `/api/bridge/sol/claim` to users;
   `/deposit-pool`, `/deposit-addresses` and the `DELETE` are relayer-secret gated.

### Emergency stop
Unset `QV_BRIDGE_SOL_CUSTODY` to stop crediting deposits and admitting qSOL withdrawals;
`QV_BRIDGE_WITHDRAW_PAUSED=true` halts all withdrawals; stop the relayer to halt payouts and sweeps.
