/**
 * Solana relayer core — keys, transaction bytes and the payout decision for ONE pending qSOL
 * withdrawal, as pure logic over injected dependencies (the Solana RPC, the daemon, the state
 * file) so every path is unit-tested without a network. Used by scripts/sol-bridge-relayer.ts.
 *
 * There is no Solana SDK here on purpose: a SOL transfer is ~200 bytes of a fixed layout, and
 * writing those bytes directly keeps a large dependency away from a hot key. The layout is pinned
 * by test vectors.
 *
 * The rule that prevents double payment: a payout transaction is signed ONCE and its signature and
 * bytes are saved BEFORE it is sent; from then on the relayer only re-sends those same bytes. A
 * Solana transaction is only valid until its blockhash expires (`lastValidBlockHeight`), so "it
 * can never land" is a provable fact: once the FINALIZED block height has passed that point and
 * the signature is still unknown, the relayer may build a new payout. Every payout carries the
 * withdrawal's id in a memo, and custody's own history is searched for that memo before anything
 * new is built — so even a lost state file cannot produce a second payment. Anything ambiguous
 * stops that withdrawal for manual review instead of paying again.
 *
 * Fee policy: the WITHDRAWER pays the Solana network fee. `lamports` owed sends `lamports − fee`
 * to the destination, so custody falls by exactly what was burned.
 */

import { ed25519 } from "@noble/curves/ed25519.js";
import { hmac } from "@noble/hashes/hmac.js";
import { sha512 } from "@noble/hashes/sha2.js";
import { base58 } from "@scure/base";

// ── Constants ──

export const SYSTEM_PROGRAM_ID = "11111111111111111111111111111111";
export const MEMO_PROGRAM_ID = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";
export const COMPUTE_BUDGET_PROGRAM_ID = "ComputeBudget111111111111111111111111111111";
/** Solana's base fee per transaction signature. */
export const LAMPORTS_PER_SIGNATURE = 5_000n;
/** Rent-exempt minimum of an account that holds no data: a transfer may not leave less (except 0). */
export const RENT_EXEMPT_MINIMUM = 890_880n;
/** Compute-unit limit requested when a priority fee is paid (a transfer + memo needs far less). */
export const PRIORITY_COMPUTE_UNITS = 40_000n;
export const DEFAULT_MAX_NETWORK_FEE_LAMPORTS = 100_000n;
/** Extra finalized blocks (about a minute) to wait past a payout's last valid block before it is
 *  treated as expired — room for an RPC node that is slightly behind. */
export const EXPIRY_MARGIN_BLOCKS = 150;

// ── Addresses and keys ──

/** Decode a Solana address (base58 of exactly 32 bytes). Throws on anything else. */
export function decodeAddress(address: string): Uint8Array {
  let bytes: Uint8Array;
  try {
    bytes = base58.decode(address);
  } catch {
    throw new Error(`not a Solana address: ${address}`);
  }
  if (bytes.length !== 32) throw new Error(`not a Solana address: ${address}`);
  return bytes;
}

export function isValidAddress(address: string): boolean {
  try {
    decodeAddress(address);
    return true;
  } catch {
    return false;
  }
}

export interface SolKey {
  /** 32-byte ed25519 seed (the private key). */
  secret: Uint8Array;
  address: string;
}

const HARDENED = 0x80000000;

/**
 * SLIP-0010 ed25519 derivation of m/44'/501'/account'/0' from a BIP39 seed — the path Phantom
 * and Solflare use, so the same seed phrase opens the same addresses in those wallets.
 */
export function deriveSolKey(seed: Uint8Array, account: number): SolKey {
  if (!Number.isInteger(account) || account < 0 || account >= HARDENED) throw new Error(`invalid account index ${account}`);
  let i = hmac(sha512, new TextEncoder().encode("ed25519 seed"), seed);
  for (const index of [44, 501, account, 0]) {
    const data = new Uint8Array(37);
    data.set(i.slice(0, 32), 1); // 0x00 || key
    new DataView(data.buffer).setUint32(33, (index | HARDENED) >>> 0, false);
    i = hmac(sha512, i.slice(32), data);
  }
  const secret = i.slice(0, 32);
  return { secret, address: base58.encode(ed25519.getPublicKey(secret)) };
}

/** Account 0 is the custody (payout) wallet; deposit address `index` is account `index + 1`. */
export const CUSTODY_ACCOUNT = 0;
export function depositAccount(index: number): number {
  return index + 1;
}

// ── Transaction bytes (legacy message format) ──

function compactU16(n: number): number[] {
  if (!Number.isInteger(n) || n < 0 || n > 0xffff) throw new Error(`length ${n} out of range`);
  const out: number[] = [];
  for (;;) {
    const b = n & 0x7f;
    n >>= 7;
    if (n === 0) {
      out.push(b);
      return out;
    }
    out.push(b | 0x80);
  }
}

function u32le(n: bigint): number[] {
  if (n < 0n || n > 0xffffffffn) throw new Error(`u32 out of range: ${n}`);
  return [0, 8, 16, 24].map((s) => Number((n >> BigInt(s)) & 0xffn));
}

function u64le(n: bigint): number[] {
  if (n < 0n || n > 0xffffffffffffffffn) throw new Error(`u64 out of range: ${n}`);
  return [0, 8, 16, 24, 32, 40, 48, 56].map((s) => Number((n >> BigInt(s)) & 0xffn));
}

/** Network fee of a one-signature transfer: the base fee plus the priority fee, if one is paid. */
export function transferFee(priorityMicroLamports: bigint): bigint {
  if (priorityMicroLamports < 0n) throw new Error("negative priority fee");
  if (priorityMicroLamports === 0n) return LAMPORTS_PER_SIGNATURE;
  // Solana charges ceil(compute-unit limit × price / 1e6).
  return LAMPORTS_PER_SIGNATURE + (PRIORITY_COMPUTE_UNITS * priorityMicroLamports + 999_999n) / 1_000_000n;
}

export interface TransferParams {
  from: SolKey;
  to: string;
  lamports: bigint;
  /** Base58 recent blockhash. */
  recentBlockhash: string;
  /** Text for a Memo instruction (payouts carry the withdrawal id). */
  memo?: string;
  /** Priority fee in micro-lamports per compute unit; 0 = none. */
  priorityMicroLamports?: bigint;
}

export interface SignedTransfer {
  /** The transaction's signature, base58 — also its id. */
  signature: string;
  /** The full signed transaction, base64 (what `sendTransaction` takes). */
  rawBase64: string;
  /** The exact network fee this transaction will be charged. */
  fee: bigint;
}

/**
 * Build and sign a SOL transfer paid for by `from` (one signature). Instructions, in order:
 * compute-budget limit + price (only with a priority fee), System transfer, Memo (only with a
 * memo). Account order follows the Solana rule: the writable signer, writable non-signers, then
 * read-only non-signers (the programs).
 */
export function buildTransfer(p: TransferParams): SignedTransfer {
  if (p.lamports <= 0n) throw new Error("transfer amount must be positive");
  const fromBytes = decodeAddress(p.from.address);
  const toBytes = decodeAddress(p.to);
  if (p.to === p.from.address) throw new Error("transfer to the sending address");
  const blockhash = decodeAddress(p.recentBlockhash); // also 32 bytes of base58
  const priority = p.priorityMicroLamports ?? 0n;
  const memoBytes = p.memo !== undefined ? new TextEncoder().encode(p.memo) : null;
  if (memoBytes && (memoBytes.length === 0 || memoBytes.length > 200)) throw new Error("memo must be 1–200 bytes");

  // Accounts: [from (signer, writable), to (writable), programs… (read-only)].
  const programs: string[] = [SYSTEM_PROGRAM_ID];
  if (priority > 0n) programs.push(COMPUTE_BUDGET_PROGRAM_ID);
  if (memoBytes) programs.push(MEMO_PROGRAM_ID);
  const programIndex = (id: string) => 2 + programs.indexOf(id);

  type Ix = { program: number; accounts: number[]; data: number[] };
  const ixs: Ix[] = [];
  if (priority > 0n) {
    const cb = programIndex(COMPUTE_BUDGET_PROGRAM_ID);
    ixs.push({ program: cb, accounts: [], data: [2, ...u32le(PRIORITY_COMPUTE_UNITS)] }); // SetComputeUnitLimit
    ixs.push({ program: cb, accounts: [], data: [3, ...u64le(priority)] }); // SetComputeUnitPrice
  }
  ixs.push({ program: programIndex(SYSTEM_PROGRAM_ID), accounts: [0, 1], data: [...u32le(2n), ...u64le(p.lamports)] }); // Transfer
  if (memoBytes) ixs.push({ program: programIndex(MEMO_PROGRAM_ID), accounts: [], data: [...memoBytes] });

  const message: number[] = [
    1, // signatures required
    0, // read-only signed accounts
    programs.length, // read-only unsigned accounts
    ...compactU16(2 + programs.length),
    ...fromBytes,
    ...toBytes,
    ...programs.flatMap((id) => [...decodeAddress(id)]),
    ...blockhash,
    ...compactU16(ixs.length),
    ...ixs.flatMap((ix) => [ix.program, ...compactU16(ix.accounts.length), ...ix.accounts, ...compactU16(ix.data.length), ...ix.data]),
  ];
  const messageBytes = Uint8Array.from(message);
  const sig = ed25519.sign(messageBytes, p.from.secret);
  const raw = new Uint8Array(1 + 64 + messageBytes.length);
  raw[0] = 1; // one signature
  raw.set(sig, 1);
  raw.set(messageBytes, 65);
  return { signature: base58.encode(sig), rawBase64: Buffer.from(raw).toString("base64"), fee: transferFee(priority) };
}

// ── Payout planning (pure) ──

export type PayoutPlan =
  | { kind: "ok"; pay: bigint; fee: bigint }
  | { kind: "fee_too_high"; fee: bigint; maxFee: bigint }
  | { kind: "below_minimum_after_fee"; fee: bigint; pay: bigint }
  | { kind: "insufficient"; have: bigint; need: bigint };

/**
 * Plan a payout where the withdrawer pays the fee. `destBalance` is what the destination holds
 * now: Solana rejects a transfer that would leave an account between 0 and the rent-exempt
 * minimum, so a payout to an empty address must itself reach that minimum. Custody must keep
 * `reserve` lamports afterwards (its own rent, and fees for what follows).
 */
export function planPayout(p: {
  lamports: bigint;
  fee: bigint;
  maxFee: bigint;
  custodyBalance: bigint;
  destBalance: bigint;
  reserve: bigint;
}): PayoutPlan {
  if (p.fee > p.maxFee) return { kind: "fee_too_high", fee: p.fee, maxFee: p.maxFee };
  const pay = p.lamports - p.fee;
  if (pay <= 0n || p.destBalance + pay < RENT_EXEMPT_MINIMUM) return { kind: "below_minimum_after_fee", fee: p.fee, pay };
  if (p.custodyBalance < p.lamports + p.reserve) return { kind: "insufficient", have: p.custodyBalance, need: p.lamports + p.reserve };
  return { kind: "ok", pay, fee: p.fee };
}

// ── Withdrawal state machine ──

/** A signed payout. `rawBase64` is what gets (re-)sent; the rest is for the record. */
export interface PlannedPayout {
  signature: string;
  rawBase64: string;
  /** The transaction cannot land after the chain passes this block height. */
  lastValidBlockHeight: number;
  pay: string;
  fee: string;
}

export interface SolStateEntry {
  /** Destination and amount the entry was created for (must keep matching the daemon record). */
  dest: string;
  lamports: string;
  /** Payouts signed and sent (live only; dry-run never counts). */
  attempts: number;
  /** The payout, once Solana has finalized it successfully. */
  signature?: string;
  /** Signed payout saved before sending; not yet finalized, not yet proven expired. */
  planned?: PlannedPayout;
  /** When the payout was first signed (ms): what the rolling daily limit counts from. */
  paidAt?: number;
  /** Fail-closed stop: an operator must look at this withdrawal (reason). */
  needsReview?: string;
}
export type SolState = Record<string, SolStateEntry>;

export interface PendingSolWithdrawal {
  txId: string;
  /** Destination Solana address (the daemon's field is called evmAddress for all assets). */
  evmAddress: string;
  /** Lamports owed (qSOL: 1 unit = 1 lamport). */
  amountUnits: number;
  /** When the withdrawal was created on RougeChain (ms). */
  createdAt?: number;
}

/** What Solana says about a signature. */
export type SignatureStatus =
  | { kind: "finalized" } // landed, succeeded, irreversible
  | { kind: "failed"; reason: string } // landed, FAILED (no payment was made), irreversible
  | { kind: "pending" } // seen but not finalized yet
  | { kind: "unknown" }; // not known to the cluster

export type SendResult = { kind: "sent" } | { kind: "rejected"; reason: string } | { kind: "unknown"; reason: string };

export type BuildResult =
  | ({ kind: "built" } & PlannedPayout)
  | { kind: "fee_too_high"; fee: bigint; maxFee: bigint }
  | { kind: "below_minimum_after_fee"; fee: bigint; pay: bigint }
  | { kind: "insufficient"; have: bigint; need: bigint };

export interface SolPayoutDeps {
  live: boolean;
  /** Per-payout cap in lamports; 0n = no cap. */
  maxLamports: bigint;
  /** Rolling 24-hour cap on lamports paid out; 0n = no cap. */
  dailyLimit: bigint;
  /** Smallest amount ever paid (the daemon's withdrawal minimum). */
  minLamports: bigint;
  maxRetries: number;
  now(): number;
  /** Daemon bridge health (GET /api/bridge/health): true only for an explicit healthy answer. */
  healthOk(): Promise<boolean>;
  /** Status of a signature, searching full history; null = could not read (never guess). */
  status(signature: string): Promise<SignatureStatus | null>;
  /** Block height of the newest FINALIZED block; null = could not read. */
  finalizedBlockHeight(): Promise<number | null>;
  /** A successful custody transaction whose memo names `txId`; THROWS if history could not be read
   *  back to before the withdrawal existed. */
  findPayoutByMemo(txId: string, createdAt: number | undefined): Promise<string | null>;
  /** Sign (NOT send) a payout of `lamports − fee` to dest with memo `txId`. Returns a refusal when
   *  policy forbids paying now. THROWS on read failures. */
  build(txId: string, dest: string, lamports: bigint): Promise<BuildResult>;
  send(rawBase64: string): Promise<SendResult>;
  fulfill(txId: string, signature: string): Promise<boolean>;
  save(): void;
  log(message: string): void;
  /** Something an operator should hear about (also logged). */
  alert(message: string): void;
}

export type SolOutcome =
  | "skipped_invalid"
  | "skipped_cap"
  | "daily_limit"
  | "needs_review"
  | "read_failed"
  | "awaiting_finality"
  | "fulfilled"
  | "fulfill_refused"
  | "adopted"
  | "health_blocked"
  | "gave_up"
  | "would_pay"
  | "build_failed"
  | "sent"
  | "send_unknown"
  | "send_rejected"
  | "expired"
  | "landed_failed"
  | "fee_too_high"
  | "below_minimum_after_fee"
  | "insufficient_custody";

const DAY_MS = 24 * 60 * 60 * 1000;

/** Lamports committed to payouts first signed in the last 24 hours (other than `exceptTxId`). */
export function paidInLastDay(state: SolState, now: number, exceptTxId?: string): bigint {
  let sum = 0n;
  for (const [id, e] of Object.entries(state)) {
    if (id === exceptTxId || e.paidAt === undefined || now - e.paidAt >= DAY_MS) continue;
    if (e.signature || e.planned) sum += BigInt(e.lamports);
  }
  return sum;
}

/** Decide and act on one pending qSOL withdrawal. Mutates `state` and calls deps.save() whenever it does. */
export async function processSolWithdrawal(w: PendingSolWithdrawal, state: SolState, deps: SolPayoutDeps): Promise<SolOutcome> {
  const dest = (w.evmAddress || "").trim();
  let lamports: bigint;
  try {
    lamports = BigInt(w.amountUnits);
  } catch {
    deps.log(`  [invalid] ${w.txId}: amount ${String(w.amountUnits)} is not an integer number of lamports`);
    return "skipped_invalid";
  }
  if (lamports < deps.minLamports || lamports <= 0n) {
    deps.log(`  [invalid] ${w.txId}: ${lamports} lamports is below the minimum ${deps.minLamports}`);
    return "skipped_invalid";
  }
  if (!isValidAddress(dest)) {
    deps.log(`  [invalid] ${w.txId}: destination ${dest} is not a Solana address`);
    return "skipped_invalid";
  }
  if (deps.maxLamports > 0n && lamports > deps.maxLamports) {
    deps.log(`  [cap] ${w.txId}: ${lamports} lamports exceeds SOL_MAX_WITHDRAW_LAMPORTS ${deps.maxLamports} — left for manual payout`);
    return "skipped_cap";
  }

  const existingEntry = state[w.txId];
  if (existingEntry && (existingEntry.dest !== dest || existingEntry.lamports !== lamports.toString())) {
    existingEntry.needsReview = `daemon record changed: state has ${existingEntry.lamports} → ${existingEntry.dest}, daemon now ${lamports} → ${dest}`;
    deps.save();
  }
  const entry: SolStateEntry = existingEntry ?? { dest, lamports: lamports.toString(), attempts: 0 };

  if (entry.needsReview) {
    deps.log(`  [review] ${w.txId}: ${entry.needsReview} — not touching it until an operator clears the state entry`);
    return "needs_review";
  }

  // 1. A finalized payout: ask the daemon, which re-verifies it on Solana.
  if (entry.signature) {
    if (await deps.fulfill(w.txId, entry.signature)) {
      deps.log(`  ✓ fulfilled ${w.txId} via ${entry.signature}`);
      return "fulfilled";
    }
    return "fulfill_refused";
  }

  // 2. A signed payout whose fate is not settled: find out, and only ever re-send the SAME bytes.
  if (entry.planned) {
    const planned = entry.planned;
    const st = await deps.status(planned.signature);
    if (st === null) {
      deps.log(`  [read] ${w.txId}: could not read the status of ${planned.signature} — retry next cycle`);
      return "read_failed";
    }
    if (st.kind === "finalized") {
      entry.signature = planned.signature;
      delete entry.planned;
      deps.save();
      deps.log(`  [finalized] ${w.txId}: payout ${entry.signature}`);
      if (await deps.fulfill(w.txId, entry.signature)) {
        deps.log(`  ✓ fulfilled ${w.txId} via ${entry.signature}`);
        return "fulfilled";
      }
      return "fulfill_refused";
    }
    if (st.kind === "pending") {
      deps.log(`  … ${w.txId} payout ${planned.signature} waiting for finality`);
      return "awaiting_finality";
    }
    if (st.kind === "failed") {
      // It landed and failed: Solana took the fee and moved nothing else. Final, so a new payout is safe.
      delete entry.planned;
      delete entry.paidAt;
      deps.save();
      deps.alert(`qSOL payout ${planned.signature} for ${w.txId} landed but FAILED on Solana (${st.reason}); nothing was paid, it will be rebuilt`);
      return "landed_failed";
    }
    // Unknown to the cluster. It is dead only once the finalized chain has passed its last valid block.
    const height = await deps.finalizedBlockHeight();
    if (height === null) {
      deps.log(`  [read] ${w.txId}: could not read the block height — retry next cycle`);
      return "read_failed";
    }
    if (height > planned.lastValidBlockHeight + EXPIRY_MARGIN_BLOCKS) {
      // Belt and braces before dropping it: custody's history must not contain this withdrawal's memo.
      let found: string | null;
      try {
        found = await deps.findPayoutByMemo(w.txId, w.createdAt);
      } catch (e) {
        deps.log(`  [read] ${w.txId}: ${(e as Error).message} — retry next cycle`);
        return "read_failed";
      }
      if (found) {
        entry.signature = found;
        delete entry.planned;
        deps.save();
        deps.log(`  [adopt] ${w.txId}: custody already paid it in ${found}`);
        return "adopted";
      }
      delete entry.planned;
      delete entry.paidAt;
      deps.save();
      deps.log(`  [expired] ${w.txId}: payout ${planned.signature} never landed and can no longer land — will rebuild`);
      return "expired";
    }
    if (height > planned.lastValidBlockHeight) {
      // Past its last valid block but inside the safety margin: it cannot be sent any more; wait.
      deps.log(`  … ${w.txId} payout ${planned.signature} is past its last valid block — confirming it never landed`);
      return "awaiting_finality";
    }
    if (!deps.live) {
      deps.log(`  [DRY-RUN] ${w.txId}: planned payout ${planned.signature} not on the network — would re-send the same bytes`);
      return "would_pay";
    }
    return settleSend(w.txId, entry, await deps.send(planned.rawBase64), deps);
  }

  // 3. New payout. No new SOL leaves while the daemon's bridge state is degraded.
  if (!(await deps.healthOk())) {
    deps.log(`  [health] ${w.txId}: daemon bridge health not OK — no new payouts this cycle`);
    return "health_blocked";
  }

  // Lost state file or a crash before save: adopt an existing payout instead of paying twice.
  let existing: string | null;
  try {
    existing = await deps.findPayoutByMemo(w.txId, w.createdAt);
  } catch (e) {
    deps.log(`  [read] ${w.txId}: ${(e as Error).message} — no payout this cycle`);
    return "read_failed";
  }
  if (existing) {
    entry.signature = existing;
    state[w.txId] = entry;
    deps.save();
    deps.log(`  [adopt] ${w.txId}: found custody payout ${existing} naming this withdrawal — adopting instead of re-paying`);
    return "adopted";
  }

  if (entry.attempts >= deps.maxRetries) {
    deps.log(`  [give-up] ${w.txId}: ${entry.attempts} payout attempts — manual review`);
    return "gave_up";
  }

  const now = deps.now();
  if (deps.dailyLimit > 0n) {
    const used = paidInLastDay(state, now, w.txId);
    if (used + lamports > deps.dailyLimit) {
      deps.alert(`qSOL withdrawal ${w.txId} (${lamports} lamports) waits: ${used} of the ${deps.dailyLimit} lamport daily limit is used`);
      return "daily_limit";
    }
  }

  let res: BuildResult;
  try {
    res = await deps.build(w.txId, dest, lamports);
  } catch (e) {
    deps.log(`  [build] ${w.txId}: ${(e as Error).message}`);
    return "build_failed";
  }
  if (res.kind === "fee_too_high") {
    deps.log(`  [fee] ${w.txId}: network fee ${res.fee} lamports exceeds SOL_MAX_NETWORK_FEE_LAMPORTS ${res.maxFee} — retry next cycle`);
    return "fee_too_high";
  }
  if (res.kind === "insufficient") {
    deps.alert(`qSOL withdrawal ${w.txId} cannot be paid: custody holds ${res.have} lamports, needs ${res.need}. Top up the custody wallet.`);
    return "insufficient_custody";
  }
  if (res.kind === "below_minimum_after_fee") {
    const reason = `${lamports} lamports owed minus ${res.fee} network fee leaves ${res.pay}, which Solana would reject for an empty destination — not paid; needs manual handling`;
    if (deps.live) {
      entry.needsReview = reason;
      state[w.txId] = entry;
      deps.save();
    }
    deps.log(`  [review] ${w.txId}: ${reason}`);
    return "below_minimum_after_fee";
  }
  const { kind: _kind, ...built } = res;

  if (!deps.live) {
    deps.log(`  [DRY-RUN] would pay ${w.txId}: ${lamports} lamports owed → ${built.pay} to ${dest} after ${built.fee} network fee (tx ${built.signature}). Not sending.`);
    return "would_pay";
  }

  // Save the signed bytes BEFORE they leave this machine.
  entry.planned = built;
  entry.attempts += 1;
  entry.paidAt = now;
  state[w.txId] = entry;
  deps.save();
  return settleSend(w.txId, entry, await deps.send(built.rawBase64), deps);
}

function settleSend(txId: string, entry: SolStateEntry, res: SendResult, deps: SolPayoutDeps): SolOutcome {
  const planned = entry.planned!;
  if (res.kind === "sent") {
    deps.log(`  → sent ${txId}: ${planned.signature} (${planned.pay} lamports to ${entry.dest} + ${planned.fee} fee = ${entry.lamports} owed)`);
    return "sent";
  }
  // Rejected or unknown: the plan is KEPT either way. A rejection by one RPC node proves nothing
  // about the rest of the cluster, so the only thing that retires a signed payout is its expiry.
  deps.log(`  [send${res.kind === "rejected" ? " rejected" : "?"}] ${txId}: ${res.reason} — keeping ${planned.signature} until it lands or expires`);
  return res.kind === "rejected" ? "send_rejected" : "send_unknown";
}

// ── Sweeps and float (pure decisions) ──

/**
 * What to do with a deposit address holding `balance`: nothing below `sweepMin`, else move
 * everything but the fee (the address pays its own fee and ends at exactly 0).
 */
export function planSweep(balance: bigint, fee: bigint, sweepMin: bigint): bigint | null {
  if (balance < sweepMin) return null;
  const amount = balance - fee;
  return amount >= RENT_EXEMPT_MINIMUM ? amount : null;
}

/**
 * Where swept deposits go: the custody (hot) wallet while it is below its float target,
 * otherwise the cold address when one is configured.
 */
export function sweepDestination(custodyBalance: bigint, floatTarget: bigint, custody: string, cold: string | null): string {
  return cold && custodyBalance >= floatTarget ? cold : custody;
}

/**
 * Lamports to move from custody to cold: when custody holds more than `floatMax` (and more than
 * it owes to pending withdrawals), bring it back down to `floatTarget` plus what is pending.
 */
export function planFloatTrim(p: { custodyBalance: bigint; floatTarget: bigint; floatMax: bigint; pending: bigint; fee: bigint }): bigint | null {
  const keep = p.floatTarget + p.pending;
  if (p.custodyBalance <= p.floatMax + p.pending) return null;
  const amount = p.custodyBalance - keep - p.fee;
  return amount >= RENT_EXEMPT_MINIMUM ? amount : null;
}
