#!/usr/bin/env npx tsx
/**
 * RougeChain Solana Bridge Relayer — SOL deposits in, qSOL → SOL payouts out.
 *
 * This is the ONLY component that holds Solana keys. The daemon never signs Solana.
 *
 *   Deposits   The relayer derives one deposit address per user from its seed phrase and
 *              registers the addresses (never the keys) with the daemon. A user sends SOL to
 *              their address from any wallet or exchange; the DAEMON verifies the deposit on two
 *              providers and mints qSOL. The relayer then sweeps the SOL out of the deposit
 *              address — into the custody wallet while that is below its float, otherwise to
 *              the cold address.
 *   Payouts    Poll GET /api/bridge/sol/withdrawals for pending qSOL burns (txId, evmAddress =
 *              the Solana destination, amountUnits = lamports owed), pay each from custody with
 *              the withdrawal id in a memo, wait for FINALITY, then call DELETE
 *              /api/bridge/sol/withdrawals/:txId with { solSignature }. The daemon re-verifies
 *              the payout on Solana itself before marking the withdrawal fulfilled.
 *
 * SAFETY:
 *   • DRY-RUN BY DEFAULT. Nothing is sent unless SOL_RELAYER_LIVE=true. Rehearse the whole
 *     round-trip on devnet first (QV_BRIDGE_SOL_NETWORK=devnet).
 *   • Custody is a HOT wallet meant to hold only a small float. With SOL_COLD_ADDRESS set
 *     (a multisig or hardware wallet), deposits beyond the float go straight to cold and custody
 *     is trimmed back whenever it exceeds SOL_HOT_FLOAT_MAX_LAMPORTS. A stolen relayer key can then
 *     take the float, not the bridge. Refilling the float from cold is a manual, multisig action.
 *   • Per-payout cap (SOL_MAX_WITHDRAW_LAMPORTS) and rolling 24 h cap (SOL_DAILY_LIMIT_LAMPORTS).
 *     Above either, the withdrawal waits for an operator.
 *   • The WITHDRAWER pays the Solana network fee: the destination receives `lamports − fee`.
 *     Keep SOL_MAX_NETWORK_FEE_LAMPORTS ≤ the daemon's QV_BRIDGE_SOL_MAX_NETWORK_FEE_LAMPORTS.
 *   • Idempotency (scripts/sol-relayer-core.ts): a payout is signed ONCE and saved before it is
 *     sent; only those bytes are re-sent; a new one is built only after the saved one has provably
 *     expired AND custody's history holds no payment with this withdrawal's memo.
 *   • No new payouts while GET /api/bridge/health reports degraded bridge state.
 *   • Run as a SINGLETON.
 *
 * Env:
 *   CORE_API_URL                   daemon base URL (default http://localhost:5101)
 *   BRIDGE_RELAYER_SECRET          shared secret for the daemon's relayer routes (required)
 *   BRIDGE_SOL_HD_MNEMONIC         seed phrase (required) — HOT SECRET. Account 0 is custody,
 *                                  account i+1 is deposit address i (path m/44'/501'/n'/0').
 *   QV_BRIDGE_SOL_NETWORK          mainnet | devnet | testnet (default mainnet)
 *   QV_SOL_RPC_PRIMARY             Solana RPC URL (network-aware public default otherwise)
 *   SOL_RELAYER_LIVE               "true" to actually send (default false = dry-run)
 *   SOL_MAX_WITHDRAW_LAMPORTS      per-payout cap (default 5 SOL; 0 = no cap)
 *   SOL_DAILY_LIMIT_LAMPORTS       rolling 24 h payout cap (default 20 SOL; 0 = no cap)
 *   SOL_MIN_WITHDRAW_LAMPORTS      smallest payout (default 2000000; match the daemon)
 *   SOL_MAX_NETWORK_FEE_LAMPORTS   max network fee deducted from one payout (default 100000)
 *   SOL_PRIORITY_MICROLAMPORTS     priority fee per compute unit (default 0 = none)
 *   SOL_CUSTODY_RESERVE_LAMPORTS   custody never pays itself below this (default 0.01 SOL)
 *   SOL_COLD_ADDRESS               where SOL beyond the float goes (unset = everything stays hot)
 *   SOL_HOT_FLOAT_TARGET_LAMPORTS  float custody is filled to / trimmed back to (default 5 SOL)
 *   SOL_HOT_FLOAT_MAX_LAMPORTS     custody is trimmed above this (default 10 SOL)
 *   DEPOSIT_POOL_TARGET            unassigned deposit addresses kept ready (default 20)
 *   SWEEP_MIN_LAMPORTS             smallest deposit-address balance swept (default 1000000)
 *   POLL_INTERVAL_MS               poll cadence (default 15000)
 *   MAX_RETRIES                    max payouts signed per withdrawal (default 3)
 *   BRIDGE_DATA_DIR                dir for the idempotency state file (default ".")
 *   ALERT_WEBHOOK_URL              Slack or Discord webhook for operator alerts (optional)
 */

import { mnemonicToSeedSync, validateMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english.js";
import { readFileSync, writeFileSync, existsSync, renameSync } from "fs";
import { join } from "path";
import {
  deriveSolKey,
  depositAccount,
  CUSTODY_ACCOUNT,
  isValidAddress,
  buildTransfer,
  transferFee,
  planPayout,
  planSweep,
  sweepDestination,
  planFloatTrim,
  processSolWithdrawal,
  DEFAULT_MAX_NETWORK_FEE_LAMPORTS,
  type SolState,
  type SolPayoutDeps,
  type SignatureStatus,
  type SendResult,
  type BuildResult,
  type PendingSolWithdrawal,
} from "./sol-relayer-core";

// ── Config ──
const SOL = 1_000_000_000n;
const big = (name: string, def: bigint) => BigInt(process.env[name] || def.toString());
const CORE_API_URL = (process.env.CORE_API_URL || "http://localhost:5101").replace(/\/$/, "");
const RELAYER_SECRET = process.env.BRIDGE_RELAYER_SECRET || "";
const MNEMONIC = (process.env.BRIDGE_SOL_HD_MNEMONIC || "").trim().split(/\s+/).join(" ");
const NETWORK = (process.env.QV_BRIDGE_SOL_NETWORK || "mainnet").toLowerCase();
const DEFAULT_RPC: Record<string, string> = {
  mainnet: "https://api.mainnet-beta.solana.com",
  devnet: "https://api.devnet.solana.com",
  testnet: "https://api.testnet.solana.com",
};
const RPC_URL = (process.env.QV_SOL_RPC_PRIMARY || DEFAULT_RPC[NETWORK] || "").replace(/\/$/, "");
const LIVE = (process.env.SOL_RELAYER_LIVE || "false").toLowerCase() === "true";
const MAX_LAMPORTS = big("SOL_MAX_WITHDRAW_LAMPORTS", 5n * SOL);
const DAILY_LIMIT = big("SOL_DAILY_LIMIT_LAMPORTS", 20n * SOL);
const MIN_LAMPORTS = big("SOL_MIN_WITHDRAW_LAMPORTS", 2_000_000n);
const MAX_NETWORK_FEE = big("SOL_MAX_NETWORK_FEE_LAMPORTS", DEFAULT_MAX_NETWORK_FEE_LAMPORTS);
const PRIORITY = big("SOL_PRIORITY_MICROLAMPORTS", 0n);
const RESERVE = big("SOL_CUSTODY_RESERVE_LAMPORTS", 10_000_000n);
const COLD_ADDRESS = (process.env.SOL_COLD_ADDRESS || "").trim() || null;
const FLOAT_TARGET = big("SOL_HOT_FLOAT_TARGET_LAMPORTS", 5n * SOL);
const FLOAT_MAX = big("SOL_HOT_FLOAT_MAX_LAMPORTS", 10n * SOL);
const POOL_TARGET = parseInt(process.env.DEPOSIT_POOL_TARGET || "20", 10);
const SWEEP_MIN = big("SWEEP_MIN_LAMPORTS", 1_000_000n);
const POLL_MS = parseInt(process.env.POLL_INTERVAL_MS || "15000", 10);
const MAX_RETRIES = parseInt(process.env.MAX_RETRIES || "3", 10);
const DATA_DIR = process.env.BRIDGE_DATA_DIR || ".";
const STATE_FILE = join(DATA_DIR, ".sol-relayer-state.json");
const ALERT_WEBHOOK_URL = process.env.ALERT_WEBHOOK_URL || "";

function fatal(message: string): never {
  console.error(`FATAL: ${message}`);
  process.exit(1);
}
if (!DEFAULT_RPC[NETWORK]) fatal(`QV_BRIDGE_SOL_NETWORK="${NETWORK}" is not mainnet, devnet or testnet.`);
if (!RELAYER_SECRET) fatal("BRIDGE_RELAYER_SECRET is required.");
if (!validateMnemonic(MNEMONIC, wordlist)) fatal("BRIDGE_SOL_HD_MNEMONIC is missing or not a valid seed phrase (create one with: npm run sol:genhd).");
if (COLD_ADDRESS && !isValidAddress(COLD_ADDRESS)) fatal("SOL_COLD_ADDRESS is not a Solana address.");
if (FLOAT_MAX < FLOAT_TARGET) fatal("SOL_HOT_FLOAT_MAX_LAMPORTS must be at least SOL_HOT_FLOAT_TARGET_LAMPORTS.");
if (transferFee(PRIORITY) > MAX_NETWORK_FEE) fatal("SOL_PRIORITY_MICROLAMPORTS makes every fee exceed SOL_MAX_NETWORK_FEE_LAMPORTS.");

const SEED = mnemonicToSeedSync(MNEMONIC);
const CUSTODY = deriveSolKey(SEED, CUSTODY_ACCOUNT);
if (COLD_ADDRESS === CUSTODY.address) fatal("SOL_COLD_ADDRESS is the custody wallet itself.");
const FEE = transferFee(PRIORITY);

// ── Idempotency state ──
function loadState(): SolState {
  if (!existsSync(STATE_FILE)) return {};
  // An unreadable state file must stop the relayer: starting empty would forget signed payouts.
  try {
    return JSON.parse(readFileSync(STATE_FILE, "utf8"));
  } catch (e) {
    fatal(`cannot read ${STATE_FILE}: ${(e as Error).message}. Fix or restore it; do not delete it.`);
  }
}
function saveState(s: SolState) {
  const tmp = STATE_FILE + ".tmp";
  writeFileSync(tmp, JSON.stringify(s, null, 2));
  renameSync(tmp, STATE_FILE); // atomic replace
}
const STATE: SolState = loadState();

// ── Alerts ──
const alerted = new Map<string, number>();
function alert(message: string) {
  console.error(`[ALERT] ${message}`);
  const last = alerted.get(message) ?? 0;
  if (!ALERT_WEBHOOK_URL || Date.now() - last < 3_600_000) return; // same alert at most hourly
  alerted.set(message, Date.now());
  const text = `🚨 RougeChain Solana Relayer: ${message}`.slice(0, 1900);
  fetch(ALERT_WEBHOOK_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text, content: text }), // Slack reads `text`, Discord reads `content`
    signal: AbortSignal.timeout(10_000),
  })
    .then((r) => {
      if (!r.ok) console.warn(`[alert] webhook refused the alert: HTTP ${r.status}`);
    })
    .catch((e) => console.warn(`[alert] webhook failed: ${(e as Error).message}`));
}

// ── Solana RPC ──
class RpcError extends Error {}

/** One JSON-RPC call. Throws RpcError for an error the node RETURNED, Error for anything else. */
async function rpc<T>(method: string, params: unknown[]): Promise<T> {
  const r = await fetch(RPC_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", "User-Agent": "RougeChain-sol-relayer/1.0" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!r.ok) throw new Error(`Solana RPC ${method} → HTTP ${r.status}`);
  const d = (await r.json()) as { result?: T; error?: { message?: string } };
  if (d.error) throw new RpcError(d.error.message || "RPC error");
  return d.result as T;
}
const FINAL = { commitment: "finalized" };

async function balance(address: string): Promise<bigint> {
  return BigInt((await rpc<{ value: number }>("getBalance", [address, FINAL])).value);
}
/** Finalized balances of many addresses (0 for accounts that do not exist). */
async function balances(addresses: string[]): Promise<bigint[]> {
  const out: bigint[] = [];
  for (let i = 0; i < addresses.length; i += 100) {
    const r = await rpc<{ value: ({ lamports: number } | null)[] }>("getMultipleAccounts", [
      addresses.slice(i, i + 100),
      { ...FINAL, encoding: "base64", dataSlice: { offset: 0, length: 0 } },
    ]);
    for (const a of r.value) out.push(BigInt(a?.lamports ?? 0));
  }
  return out;
}
async function latestBlockhash(): Promise<{ blockhash: string; lastValidBlockHeight: number }> {
  return (await rpc<{ value: { blockhash: string; lastValidBlockHeight: number } }>("getLatestBlockhash", [FINAL])).value;
}
async function finalizedBlockHeight(): Promise<number | null> {
  try {
    return await rpc<number>("getBlockHeight", [FINAL]);
  } catch {
    return null;
  }
}
async function signatureStatus(signature: string): Promise<SignatureStatus | null> {
  try {
    const r = await rpc<{ value: ({ confirmationStatus?: string; err: unknown } | null)[] }>("getSignatureStatuses", [
      [signature],
      { searchTransactionHistory: true },
    ]);
    const s = r.value[0];
    if (!s) return { kind: "unknown" };
    if (s.confirmationStatus !== "finalized") return { kind: "pending" };
    return s.err ? { kind: "failed", reason: JSON.stringify(s.err).slice(0, 160) } : { kind: "finalized" };
  } catch {
    return null;
  }
}
async function sendRaw(rawBase64: string): Promise<SendResult> {
  try {
    await rpc<string>("sendTransaction", [rawBase64, { encoding: "base64", preflightCommitment: "finalized", maxRetries: 5 }]);
    return { kind: "sent" };
  } catch (e) {
    const reason = (e as Error).message.slice(0, 200);
    if (/already been processed/i.test(reason)) return { kind: "sent" };
    return e instanceof RpcError ? { kind: "rejected", reason } : { kind: "unknown", reason };
  }
}

type SigInfo = { signature: string; err: unknown; memo: string | null; blockTime: number | null };
type RpcTx = { meta: { err: unknown } | null; transaction: { message: { accountKeys: string[] } } };

/**
 * A finalized, successful transaction PAID FOR BY CUSTODY whose memo names `txId`, searching
 * custody's history back to before the withdrawal existed. Anyone can send custody a lamport
 * with any memo, so a memo match counts only when custody itself is the fee payer.
 */
async function findPayoutByMemo(txId: string, createdAt: number | undefined): Promise<string | null> {
  const stopBefore = createdAt ? Math.floor(createdAt / 1000) - 3600 : null;
  let before: string | undefined;
  try {
    for (let page = 0; page < 20; page++) {
      const sigs = await rpc<SigInfo[]>("getSignaturesForAddress", [CUSTODY.address, { limit: 1000, ...FINAL, ...(before ? { before } : {}) }]);
      for (const s of sigs) {
        if (s.err || !s.memo || !s.memo.includes(txId)) continue;
        let tx: RpcTx | null;
        try {
          tx = await rpc<RpcTx | null>("getTransaction", [s.signature, { encoding: "json", ...FINAL, maxSupportedTransactionVersion: 1 }]);
        } catch (e) {
          // A transaction format newer than this relayer reads cannot be one of its own payouts
          // (it only ever signs the legacy format), so it is not a payment of this withdrawal.
          if (e instanceof RpcError && /Transaction version .* is not supported/i.test(e.message)) continue;
          throw e;
        }
        if (tx && tx.meta && !tx.meta.err && tx.transaction.message.accountKeys[0] === CUSTODY.address) return s.signature;
      }
      const last = sigs[sigs.length - 1];
      if (sigs.length < 1000) return null; // reached the start of custody's history
      if (stopBefore !== null && last.blockTime !== null && last.blockTime < stopBefore) return null;
      before = last.signature;
    }
  } catch (e) {
    throw new Error(`custody history scan failed: ${(e as Error).message}`);
  }
  // Never treat "did not look far enough" as "nothing there".
  throw new Error("custody history scan did not reach back to before the withdrawal");
}

async function buildPayout(txId: string, dest: string, lamports: bigint): Promise<BuildResult> {
  const [custodyBalance, destBalance] = await balances([CUSTODY.address, dest]);
  const plan = planPayout({ lamports, fee: FEE, maxFee: MAX_NETWORK_FEE, custodyBalance, destBalance, reserve: RESERVE });
  if (plan.kind !== "ok") return plan;
  const { blockhash, lastValidBlockHeight } = await latestBlockhash();
  const t = buildTransfer({ from: CUSTODY, to: dest, lamports: plan.pay, recentBlockhash: blockhash, memo: txId, priorityMicroLamports: PRIORITY });
  return { kind: "built", signature: t.signature, rawBase64: t.rawBase64, lastValidBlockHeight, pay: plan.pay.toString(), fee: t.fee.toString() };
}

// ── Daemon API ──
async function daemonHealthOk(): Promise<boolean> {
  try {
    const r = await fetch(`${CORE_API_URL}/api/bridge/health`);
    if (r.status !== 200) return false;
    return ((await r.json()) as { degraded?: unknown }).degraded === false;
  } catch {
    return false;
  }
}
async function fetchPending(): Promise<PendingSolWithdrawal[]> {
  try {
    const r = await fetch(`${CORE_API_URL}/api/bridge/sol/withdrawals`);
    const d = (await r.json()) as { withdrawals?: any[] };
    return (d.withdrawals || []).map((w) => ({ txId: w.txId, evmAddress: w.evmAddress, amountUnits: w.amountUnits, createdAt: w.createdAt }));
  } catch (e) {
    console.error("[poll] failed:", (e as Error).message);
    return [];
  }
}
async function fulfill(txId: string, solSignature: string): Promise<boolean> {
  try {
    const r = await fetch(`${CORE_API_URL}/api/bridge/sol/withdrawals/${encodeURIComponent(txId)}`, {
      method: "DELETE",
      headers: { "x-bridge-relayer-secret": RELAYER_SECRET, "Content-Type": "application/json" },
      body: JSON.stringify({ solSignature }),
    });
    const d = (await r.json().catch(() => ({ success: false, error: `HTTP ${r.status}` }))) as { success?: boolean; error?: string };
    if (!d.success) console.error(`  [fulfill] daemon refused ${txId}: ${d.error}`);
    return !!d.success;
  } catch (e) {
    console.error(`  [fulfill] ${txId}: ${(e as Error).message}`);
    return false;
  }
}

const DEPS: SolPayoutDeps = {
  live: LIVE,
  maxLamports: MAX_LAMPORTS,
  dailyLimit: DAILY_LIMIT,
  minLamports: MIN_LAMPORTS,
  maxRetries: MAX_RETRIES,
  now: () => Date.now(),
  healthOk: daemonHealthOk,
  status: signatureStatus,
  finalizedBlockHeight,
  findPayoutByMemo,
  build: buildPayout,
  send: sendRaw,
  fulfill,
  save: () => saveState(STATE),
  log: (m) => console.log(m),
  alert,
};

// ── Deposit pool, sweeps, float ──
type DepositAddr = { address: string; index: number; recipient: string };

async function fetchDepositAddresses(): Promise<{ addresses: DepositAddr[]; poolRemaining: number; maxIndex: number }> {
  const r = await fetch(`${CORE_API_URL}/api/bridge/sol/deposit-addresses`, { headers: { "x-bridge-relayer-secret": RELAYER_SECRET } });
  const d = (await r.json()) as any;
  if (!d.success) throw new Error(d.error || "deposit-addresses fetch failed");
  return { addresses: d.addresses || [], poolRemaining: d.poolRemaining ?? 0, maxIndex: d.maxIndex ?? -1 };
}

/** Keep the daemon's deposit-address pool topped up. Registers addresses only — no SOL moves —
 *  so this runs even in dry-run. */
async function topUpPool() {
  try {
    const { poolRemaining, maxIndex } = await fetchDepositAddresses();
    const need = POOL_TARGET - poolRemaining;
    if (need <= 0) return;
    const start = (maxIndex ?? -1) + 1;
    const addresses = Array.from({ length: need }, (_, k) => ({ index: start + k, address: deriveSolKey(SEED, depositAccount(start + k)).address }));
    const res = await fetch(`${CORE_API_URL}/api/bridge/sol/deposit-pool`, {
      method: "POST",
      headers: { "x-bridge-relayer-secret": RELAYER_SECRET, "Content-Type": "application/json" },
      body: JSON.stringify({ addresses }),
    });
    const rd = (await res.json()) as any;
    if (rd.success) console.log(`[pool] +${rd.added} deposit address(es) (pool now ${rd.poolRemaining})`);
    else console.error(`[pool] top-up refused: ${rd.error}`);
  } catch (e) {
    console.error("[pool] top-up error:", (e as Error).message);
  }
}

/** Move deposits out of the assigned addresses. Each address pays its own fee and ends at 0.
 *  The daemon credits from the deposit transaction itself, so sweeping before or after is safe;
 *  a sweep sent twice simply fails the second time. */
async function sweepDeposits() {
  if (!LIVE) return;
  try {
    const addrs = (await fetchDepositAddresses()).addresses;
    if (addrs.length === 0) return;
    const bals = await balances(addrs.map((a) => a.address));
    let custodyBalance = await balance(CUSTODY.address);
    for (let i = 0; i < addrs.length; i++) {
      const amount = planSweep(bals[i], FEE, SWEEP_MIN);
      if (amount === null) continue;
      const key = deriveSolKey(SEED, depositAccount(addrs[i].index));
      if (key.address !== addrs[i].address) {
        alert(`deposit address ${addrs[i].address} (index ${addrs[i].index}) is not derived from this seed phrase — it cannot be swept`);
        continue;
      }
      const to = sweepDestination(custodyBalance, FLOAT_TARGET, CUSTODY.address, COLD_ADDRESS);
      const { blockhash } = await latestBlockhash();
      const t = buildTransfer({ from: key, to, lamports: amount, recentBlockhash: blockhash, priorityMicroLamports: PRIORITY });
      const res = await sendRaw(t.rawBase64);
      if (res.kind === "sent") {
        console.log(`[sweep] ${addrs[i].address} → ${to === CUSTODY.address ? "custody" : "cold"}: ${amount} lamports (${t.signature})`);
        if (to === CUSTODY.address) custodyBalance += amount;
      } else {
        console.error(`[sweep] ${addrs[i].address}: ${res.reason}`);
      }
    }
  } catch (e) {
    console.error("[sweep] error:", (e as Error).message);
  }
}

/** Send custody's excess over the float to cold. One trim at a time: nothing new is sent until
 *  the previous one can no longer be in flight (a blockhash lives about 90 seconds). */
let trimQuietUntil = Date.now() + 180_000;
async function trimFloat(pendingLamports: bigint) {
  if (!LIVE || !COLD_ADDRESS || Date.now() < trimQuietUntil) return;
  try {
    const amount = planFloatTrim({ custodyBalance: await balance(CUSTODY.address), floatTarget: FLOAT_TARGET, floatMax: FLOAT_MAX, pending: pendingLamports, fee: FEE });
    if (amount === null) return;
    const { blockhash } = await latestBlockhash();
    const t = buildTransfer({ from: CUSTODY, to: COLD_ADDRESS, lamports: amount, recentBlockhash: blockhash, memo: "rougechain float to cold", priorityMicroLamports: PRIORITY });
    trimQuietUntil = Date.now() + 180_000;
    const res = await sendRaw(t.rawBase64);
    if (res.kind === "sent") console.log(`[float] custody → cold: ${amount} lamports (${t.signature})`);
    else console.error(`[float] trim not sent: ${res.reason}`);
  } catch (e) {
    console.error("[float] error:", (e as Error).message);
  }
}

// ── Main loop ──
let lastSlowRun = 0;

async function loop() {
  const pending = await fetchPending();
  if (pending.length > 0) console.log(`[cycle] ${pending.length} pending qSOL withdrawal(s)`);
  for (const w of pending) {
    try {
      await processSolWithdrawal(w, STATE, DEPS);
    } catch (e) {
      console.error(`[cycle] ${w.txId} error:`, (e as Error).message);
    }
  }
  // Pool top-up, sweeps and float on a slower (~2 min) cadence to stay gentle on the RPC.
  if (Date.now() - lastSlowRun > 120_000) {
    lastSlowRun = Date.now();
    await topUpPool();
    await sweepDeposits();
    await trimFloat(pending.reduce((a, w) => a + BigInt(Math.trunc(Number(w.amountUnits) || 0)), 0n));
  }
}

async function main() {
  const sol = (l: bigint) => (l === 0n ? "none" : `${Number(l) / 1e9} SOL`);
  console.log("═".repeat(60));
  console.log("  RougeChain Solana Bridge Relayer");
  console.log(`  Network:   ${NETWORK}`);
  console.log(`  Custody:   ${CUSTODY.address}  (hot float)`);
  console.log(`  Cold:      ${COLD_ADDRESS ?? "not set — everything stays in the hot custody wallet"}`);
  console.log(`  Float:     fill to ${sol(FLOAT_TARGET)}, trim above ${sol(FLOAT_MAX)}`);
  console.log(`  Caps:      ${sol(MAX_LAMPORTS)} per payout, ${sol(DAILY_LIMIT)} per 24 h`);
  console.log(`  Fee:       ${FEE} lamports per transfer (paid by the withdrawer; cap ${MAX_NETWORK_FEE})`);
  console.log(`  Daemon:    ${CORE_API_URL}`);
  console.log(`  Mode:      ${LIVE ? "LIVE (sending)" : "DRY-RUN (nothing is sent)"}`);
  console.log("═".repeat(60));
  console.log(`\n⚠  Set QV_BRIDGE_SOL_CUSTODY=${CUSTODY.address} on the daemon so it verifies payouts from this exact address.\n`);
  if (!LIVE) console.log("ℹ  DRY-RUN: no SOL will move. Rehearse on devnet, then set SOL_RELAYER_LIVE=true.\n");

  await topUpPool(); // so the daemon can hand out addresses right away
  lastSlowRun = Date.now();

  let running = true;
  const stop = () => {
    running = false;
    console.log("\n[shutdown] finishing…");
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);

  while (running) {
    try {
      await loop();
    } catch (e) {
      console.error("[loop] error:", (e as Error).message);
    }
    for (let i = 0; i < POLL_MS / 250 && running; i++) await new Promise((r) => setTimeout(r, 250));
  }
  process.exit(0);
}

main().catch((e) => {
  console.error("FATAL:", e);
  process.exit(1);
});
