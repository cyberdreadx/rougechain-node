// Solana relayer core unit tests — pure logic, NO network. The RPC and the daemon are fakes.
//   npx vitest run --config scripts/vitest.config.ts
//
// The address and transaction vectors below were produced with the official @solana/web3.js
// (1.98.4) + ed25519-hd-key from the public BIP39 test phrase, so this file pins our hand-written
// key derivation and transaction bytes to the reference implementation.

import { describe, it, expect } from "vitest";
import { mnemonicToSeedSync } from "@scure/bip39";
import {
  deriveSolKey,
  decodeAddress,
  isValidAddress,
  buildTransfer,
  transferFee,
  planPayout,
  planSweep,
  sweepDestination,
  planFloatTrim,
  paidInLastDay,
  processSolWithdrawal,
  RENT_EXEMPT_MINIMUM,
  type SolState,
  type SolPayoutDeps,
  type SignatureStatus,
  type SendResult,
  type BuildResult,
} from "./sol-relayer-core";

const SEED = mnemonicToSeedSync("abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about");
const BLOCKHASH = "4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi"; // 32 bytes of 0x01
const WD = "aa11".repeat(16);
const hex = (b64: string, from: number, to: number) => Buffer.from(b64, "base64").subarray(from, to).toString("hex");

describe("keys and addresses", () => {
  it("derives the same addresses as Phantom's path m/44'/501'/i'/0'", () => {
    expect(deriveSolKey(SEED, 0).address).toBe("HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk");
    expect(deriveSolKey(SEED, 1).address).toBe("Hh8QwFUA6MtVu1qAoq12ucvFHNwCcVTV7hpWjeY1Hztb");
    expect(deriveSolKey(SEED, 2).address).toBe("7WktogJEd2wQ9eH2oWusmcoFTgeYi6rS632UviTBJ2jm");
    expect(deriveSolKey(SEED, 7).address).toBe("9h1cLBiraaUqM1CdJTaVaew1oQtgQUW24FZ8YdnLLgJY");
    expect(() => deriveSolKey(SEED, -1)).toThrow();
    expect(() => deriveSolKey(SEED, 2 ** 31)).toThrow();
  });

  it("validates addresses", () => {
    expect(isValidAddress("HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk")).toBe(true);
    expect(isValidAddress("11111111111111111111111111111111")).toBe(true);
    expect(decodeAddress("11111111111111111111111111111111")).toEqual(new Uint8Array(32));
    for (const bad of ["", "abc", "0x1234567890abcdef1234567890abcdef12345678", "bc1q4963wmznu5xjqq623v5d34ne0w78p0g0e83vvc", "HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpq0"]) {
      expect(isValidAddress(bad), bad).toBe(false);
    }
  });
});

describe("transaction bytes match @solana/web3.js", () => {
  const custody = deriveSolKey(SEED, 0);
  const dest = deriveSolKey(SEED, 1).address;

  it("plain transfer", () => {
    const t = buildTransfer({ from: custody, to: dest, lamports: 1_995_000n, recentBlockhash: BLOCKHASH });
    expect(t.rawBase64).toBe(
      "AaivNp+5eeSK6FSvlzInoyWhv1jk2XxPQQKfCBavKZtdVK+EqA+HIIL/UyQ2+0Ez3w1CkeNZky6FFBA1QBsm4AkBAAED8DYnYkanW53jNJ7UKxXiMvZRj8IPX81PHWToH5vSWPf4AprPXLy91axG7BR/O3ij325QIu8EEdsrq2UNMppM1AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAgIAAQwCAAAA+HAeAAAAAAA=",
    );
    expect(Buffer.from(decodeSig(t.signature)).toString("hex")).toBe(hex(t.rawBase64, 1, 65));
    expect(t.fee).toBe(5_000n);
  });

  it("payout with a memo naming the withdrawal", () => {
    const t = buildTransfer({ from: custody, to: dest, lamports: 1_995_000n, recentBlockhash: BLOCKHASH, memo: WD });
    expect(t.rawBase64).toBe(
      "AfzzCDsEJv2exu+syuxCbVleGgml+s1F4B4UL0p7Hr4A3eiZS167N99aW/aCjZJw5+pzlryY6AiL/ga9Md9+kQYBAAIE8DYnYkanW53jNJ7UKxXiMvZRj8IPX81PHWToH5vSWPf4AprPXLy91axG7BR/O3ij325QIu8EEdsrq2UNMppM1AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABUpTWpkpIQZNJOhxYNo4fHw1td28kruB5B+oQEEFRI0BAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQICAgABDAIAAAD4cB4AAAAAAAMAQGFhMTFhYTExYWExMWFhMTFhYTExYWExMWFhMTFhYTExYWExMWFhMTFhYTExYWExMWFhMTFhYTExYWExMWFhMTE=",
    );
  });

  it("payout with a memo and a priority fee", () => {
    const t = buildTransfer({ from: custody, to: dest, lamports: 123_456_789_012n, recentBlockhash: BLOCKHASH, memo: WD, priorityMicroLamports: 2_500n });
    expect(t.rawBase64).toBe(
      "AS5cc4sEbnh/R85loVxlK0Z4YfHboW69AIb2Wf5NN8hQMFyiY7ZjhT3pAMD0EC7GwFwXCmXm+bQ6Th7AqDTf0wwBAAMF8DYnYkanW53jNJ7UKxXiMvZRj8IPX81PHWToH5vSWPf4AprPXLy91axG7BR/O3ij325QIu8EEdsrq2UNMppM1AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAwZGb+UhFzL/7K26csOb57yM5bvF9xJrLEObOkAAAAAFSlNamSkhBk0k6HFg2jh8fDW13bySu4HkH6hAQQVEjQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBBAMABQJAnAAAAwAJA8QJAAAAAAAAAgIAAQwCAAAAFBqZvhwAAAAEAEBhYTExYWExMWFhMTFhYTExYWExMWFhMTFhYTExYWExMWFhMTFhYTExYWExMWFhMTFhYTExYWExMWFhMTFhYTEx",
    );
    expect(t.fee).toBe(5_000n + 100n); // 40 000 units × 2 500 µ-lamports = 100 lamports
  });

  it("sweep of a deposit address into custody", () => {
    const t = buildTransfer({ from: deriveSolKey(SEED, 3), to: custody.address, lamports: 4_999_995_000n, recentBlockhash: BLOCKHASH });
    expect(t.rawBase64).toBe(
      "AdviMty8juU38cJh/PXR5tZ04XqwoMicM4fksvv+pIDkL9LmIEwib3XkvIkO0dmBw9d2nb0a+gevqxvO9Er9hAkBAAEDJd7sEuBAmz8AmyCPrS2b2df5wZXT6CmJf5sh39tKhknwNidiRqdbneM0ntQrFeIy9lGPwg9fzU8dZOgfm9JY9wAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAgIAAQwCAAAAeN4FKgEAAAA=",
    );
  });

  it("refuses nonsense", () => {
    expect(() => buildTransfer({ from: custody, to: dest, lamports: 0n, recentBlockhash: BLOCKHASH })).toThrow();
    expect(() => buildTransfer({ from: custody, to: custody.address, lamports: 1n, recentBlockhash: BLOCKHASH })).toThrow();
    expect(() => buildTransfer({ from: custody, to: "nope", lamports: 1n, recentBlockhash: BLOCKHASH })).toThrow();
    expect(() => buildTransfer({ from: custody, to: dest, lamports: 1n, recentBlockhash: "short" })).toThrow();
    expect(() => buildTransfer({ from: custody, to: dest, lamports: 1n, recentBlockhash: BLOCKHASH, memo: "" })).toThrow();
    expect(() => buildTransfer({ from: custody, to: dest, lamports: 2n ** 64n, recentBlockhash: BLOCKHASH })).toThrow();
  });

  it("fee arithmetic rounds the priority fee up", () => {
    expect(transferFee(0n)).toBe(5_000n);
    expect(transferFee(1n)).toBe(5_001n); // 40 000 µ-lamports → 1 lamport
    expect(transferFee(25n)).toBe(5_001n); // exactly 1 lamport
    expect(transferFee(26n)).toBe(5_002n);
  });
});

function decodeSig(sig: string): Uint8Array {
  // A signature is base58 of 64 bytes; reuse the address decoder's alphabet via two halves is not
  // possible, so decode here with a tiny local routine.
  const A = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let n = 0n;
  for (const c of sig) n = n * 58n + BigInt(A.indexOf(c));
  const out = new Uint8Array(64);
  for (let i = 63; i >= 0; i--) {
    out[i] = Number(n & 0xffn);
    n >>= 8n;
  }
  return out;
}

describe("payout planning", () => {
  const base = { fee: 5_000n, maxFee: 100_000n, custodyBalance: 10_000_000_000n, destBalance: 0n, reserve: 10_000_000n };
  it("withdrawer pays the fee", () => {
    expect(planPayout({ ...base, lamports: 2_000_000n })).toEqual({ kind: "ok", pay: 1_995_000n, fee: 5_000n });
  });
  it("refuses a fee above the cap", () => {
    expect(planPayout({ ...base, lamports: 2_000_000n, fee: 100_001n }).kind).toBe("fee_too_high");
  });
  it("refuses a payout an empty destination could not hold", () => {
    expect(planPayout({ ...base, lamports: RENT_EXEMPT_MINIMUM + 4_999n }).kind).toBe("below_minimum_after_fee");
    expect(planPayout({ ...base, lamports: RENT_EXEMPT_MINIMUM + 5_000n }).kind).toBe("ok");
    // An address that already holds SOL can take any amount.
    expect(planPayout({ ...base, lamports: 10_000n, destBalance: 1_000_000_000n }).kind).toBe("ok");
    expect(planPayout({ ...base, lamports: 5_000n, destBalance: 1_000_000_000n }).kind).toBe("below_minimum_after_fee");
  });
  it("keeps the custody reserve", () => {
    expect(planPayout({ ...base, lamports: 2_000_000n, custodyBalance: 12_000_000n }).kind).toBe("ok");
    expect(planPayout({ ...base, lamports: 2_000_000n, custodyBalance: 11_999_999n })).toEqual({ kind: "insufficient", have: 11_999_999n, need: 12_000_000n });
  });
});

describe("sweeps and float", () => {
  it("sweeps everything but the fee, never dust", () => {
    expect(planSweep(5_000_000_000n, 5_000n, 1_000_000n)).toBe(4_999_995_000n);
    expect(planSweep(999_999n, 5_000n, 1_000_000n)).toBeNull();
    expect(planSweep(0n, 5_000n, 1_000_000n)).toBeNull();
    // Even with a tiny sweep minimum, what arrives must be rent-exempt for a new destination.
    expect(planSweep(800_000n, 5_000n, 1n)).toBeNull();
  });
  it("fills the hot float first, then sends deposits to cold", () => {
    expect(sweepDestination(1n, 100n, "HOT", "COLD")).toBe("HOT");
    expect(sweepDestination(100n, 100n, "HOT", "COLD")).toBe("COLD");
    expect(sweepDestination(1_000n, 100n, "HOT", null)).toBe("HOT");
  });
  it("trims custody above the float maximum, leaving what is owed", () => {
    const p = { floatTarget: 5_000_000_000n, floatMax: 10_000_000_000n, pending: 0n, fee: 5_000n };
    expect(planFloatTrim({ ...p, custodyBalance: 10_000_000_000n })).toBeNull();
    expect(planFloatTrim({ ...p, custodyBalance: 12_000_000_000n })).toBe(6_999_995_000n);
    expect(planFloatTrim({ ...p, custodyBalance: 12_000_000_000n, pending: 3_000_000_000n })).toBeNull();
    expect(planFloatTrim({ ...p, custodyBalance: 14_000_000_000n, pending: 3_000_000_000n })).toBe(5_999_995_000n);
  });
});

// ── Withdrawal state machine ──

const DEST = "Hh8QwFUA6MtVu1qAoq12ucvFHNwCcVTV7hpWjeY1Hztb";
const W = { txId: WD, evmAddress: DEST, amountUnits: 2_000_000, createdAt: 1_000_000 };
const SIG_A = "A".repeat(87);
const SIG_B = "B".repeat(87);
const built = (signature: string): BuildResult => ({ kind: "built", signature, rawBase64: `raw-${signature}`, lastValidBlockHeight: 500, pay: "1995000", fee: "5000" });

function fakeDeps(over: Partial<SolPayoutDeps> = {}) {
  const calls = { build: 0, send: [] as string[], fulfill: [] as string[], saves: 0, logs: [] as string[], alerts: [] as string[], memoScans: 0 };
  const deps: SolPayoutDeps = {
    live: true,
    maxLamports: 0n,
    dailyLimit: 0n,
    minLamports: 2_000_000n,
    maxRetries: 3,
    now: () => 5_000_000,
    healthOk: async () => true,
    status: async () => ({ kind: "unknown" }),
    finalizedBlockHeight: async () => 100,
    findPayoutByMemo: async () => {
      calls.memoScans += 1;
      return null;
    },
    build: async () => {
      calls.build += 1;
      return built(calls.build === 1 ? SIG_A : SIG_B);
    },
    send: async (raw) => {
      calls.send.push(raw);
      return { kind: "sent" };
    },
    fulfill: async (txId, sig) => {
      calls.fulfill.push(`${txId}:${sig}`);
      return true;
    },
    save: () => {
      calls.saves += 1;
    },
    log: (m) => calls.logs.push(m),
    alert: (m) => calls.alerts.push(m),
    ...over,
  };
  return { deps, calls };
}

describe("processSolWithdrawal", () => {
  it("signs once, saves before sending, then waits for finality and fulfils", async () => {
    const state: SolState = {};
    let savedBeforeSend = false;
    const { deps, calls } = fakeDeps({
      send: async () => {
        savedBeforeSend = state[WD]?.planned?.signature === SIG_A && calls.saves > 0;
        return { kind: "sent" };
      },
    });
    expect(await processSolWithdrawal(W, state, deps)).toBe("sent");
    expect(savedBeforeSend).toBe(true);
    expect(state[WD]).toMatchObject({ dest: DEST, lamports: "2000000", attempts: 1, paidAt: 5_000_000 });

    // Not finalized yet: nothing new is built or sent.
    const pending = fakeDeps({ status: async () => ({ kind: "pending" }) });
    expect(await processSolWithdrawal(W, state, pending.deps)).toBe("awaiting_finality");
    expect(pending.calls.build).toBe(0);
    expect(pending.calls.send).toEqual([]);

    const done = fakeDeps({ status: async () => ({ kind: "finalized" }) });
    expect(await processSolWithdrawal(W, state, done.deps)).toBe("fulfilled");
    expect(done.calls.fulfill).toEqual([`${WD}:${SIG_A}`]);
    expect(state[WD].signature).toBe(SIG_A);
    expect(state[WD].planned).toBeUndefined();
  });

  it("re-sends the SAME bytes while the payout is unknown and still valid", async () => {
    const state: SolState = {};
    await processSolWithdrawal(W, state, fakeDeps().deps);
    const again = fakeDeps({ finalizedBlockHeight: async () => 500 }); // not past lastValidBlockHeight
    expect(await processSolWithdrawal(W, state, again.deps)).toBe("sent");
    expect(again.calls.build).toBe(0);
    expect(again.calls.send).toEqual([`raw-${SIG_A}`]);
    expect(state[WD].attempts).toBe(1);
  });

  it("rebuilds only after the saved payout provably expired, and only if custody never paid it", async () => {
    const state: SolState = {};
    await processSolWithdrawal(W, state, fakeDeps().deps);
    // Just past the last valid block: nothing is sent and nothing is dropped yet.
    const margin = fakeDeps({ finalizedBlockHeight: async () => 650 });
    expect(await processSolWithdrawal(W, state, margin.deps)).toBe("awaiting_finality");
    expect(margin.calls.send).toEqual([]);
    expect(state[WD].planned?.signature).toBe(SIG_A);
    const expired = fakeDeps({ finalizedBlockHeight: async () => 651 });
    expect(await processSolWithdrawal(W, state, expired.deps)).toBe("expired");
    expect(expired.calls.memoScans).toBe(1);
    expect(expired.calls.send).toEqual([]);
    expect(state[WD].planned).toBeUndefined();
    expect(state[WD].paidAt).toBeUndefined();

    const rebuilt = fakeDeps();
    rebuilt.deps.build = async () => built(SIG_B);
    expect(await processSolWithdrawal(W, state, rebuilt.deps)).toBe("sent");
    expect(state[WD].planned?.signature).toBe(SIG_B);
    expect(state[WD].attempts).toBe(2);
  });

  it("adopts a payout found by memo instead of dropping an 'expired' plan", async () => {
    const state: SolState = {};
    await processSolWithdrawal(W, state, fakeDeps().deps);
    const { deps, calls } = fakeDeps({ finalizedBlockHeight: async () => 651, findPayoutByMemo: async () => SIG_A });
    expect(await processSolWithdrawal(W, state, deps)).toBe("adopted");
    expect(state[WD].signature).toBe(SIG_A);
    expect(calls.build).toBe(0);
  });

  it("never rebuilds when it cannot read the status, the height or custody's history", async () => {
    const state: SolState = {};
    await processSolWithdrawal(W, state, fakeDeps().deps);
    for (const over of [
      { status: async () => null },
      { finalizedBlockHeight: async () => null },
      { finalizedBlockHeight: async () => 651, findPayoutByMemo: async () => { throw new Error("history scan failed"); } },
    ] as Partial<SolPayoutDeps>[]) {
      const { deps, calls } = fakeDeps(over);
      expect(await processSolWithdrawal(W, state, deps)).toBe("read_failed");
      expect(calls.build).toBe(0);
      expect(calls.send).toEqual([]);
      expect(state[WD].planned?.signature).toBe(SIG_A);
    }
  });

  it("keeps the plan when an RPC node rejects or drops the send", async () => {
    for (const res of [{ kind: "rejected", reason: "blockhash not found" }, { kind: "unknown", reason: "timeout" }] as SendResult[]) {
      const state: SolState = {};
      const { deps } = fakeDeps({ send: async () => res });
      expect(await processSolWithdrawal(W, state, deps)).toBe(res.kind === "rejected" ? "send_rejected" : "send_unknown");
      expect(state[WD].planned?.signature).toBe(SIG_A);
    }
  });

  it("rebuilds after a payout landed and failed on Solana, and alerts", async () => {
    const state: SolState = {};
    await processSolWithdrawal(W, state, fakeDeps().deps);
    const { deps, calls } = fakeDeps({ status: async (): Promise<SignatureStatus> => ({ kind: "failed", reason: "InsufficientFundsForRent" }) });
    expect(await processSolWithdrawal(W, state, deps)).toBe("landed_failed");
    expect(state[WD].planned).toBeUndefined();
    expect(calls.alerts.length).toBe(1);
  });

  it("adopts an existing memo payout when the state file was lost", async () => {
    const state: SolState = {};
    const { deps, calls } = fakeDeps({ findPayoutByMemo: async () => SIG_A });
    expect(await processSolWithdrawal(W, state, deps)).toBe("adopted");
    expect(calls.build).toBe(0);
    expect(state[WD].signature).toBe(SIG_A);
    expect(await processSolWithdrawal(W, state, deps)).toBe("fulfilled");
  });

  it("does not pay when custody's history cannot be read", async () => {
    const state: SolState = {};
    const { deps, calls } = fakeDeps({ findPayoutByMemo: async () => { throw new Error("history scan failed"); } });
    expect(await processSolWithdrawal(W, state, deps)).toBe("read_failed");
    expect(calls.build).toBe(0);
    expect(state[WD]).toBeUndefined();
  });

  it("blocks new payouts while the daemon is degraded", async () => {
    const { deps, calls } = fakeDeps({ healthOk: async () => false });
    expect(await processSolWithdrawal(W, {}, deps)).toBe("health_blocked");
    expect(calls.build).toBe(0);
  });

  it("dry-run builds but persists and sends nothing", async () => {
    const state: SolState = {};
    const { deps, calls } = fakeDeps({ live: false });
    expect(await processSolWithdrawal(W, state, deps)).toBe("would_pay");
    expect(state).toEqual({});
    expect(calls.send).toEqual([]);
    expect(calls.saves).toBe(0);
  });

  it("enforces the per-payout cap, the minimum and the destination format", async () => {
    expect(await processSolWithdrawal(W, {}, fakeDeps({ maxLamports: 1_999_999n }).deps)).toBe("skipped_cap");
    expect(await processSolWithdrawal({ ...W, amountUnits: 1_999_999 }, {}, fakeDeps().deps)).toBe("skipped_invalid");
    expect(await processSolWithdrawal({ ...W, amountUnits: 1.5 }, {}, fakeDeps().deps)).toBe("skipped_invalid");
    expect(await processSolWithdrawal({ ...W, evmAddress: "0x00000000000000000000000000000000000000a1" }, {}, fakeDeps().deps)).toBe("skipped_invalid");
  });

  it("enforces the rolling daily limit across withdrawals", async () => {
    const state: SolState = {
      old: { dest: DEST, lamports: "9000000", attempts: 1, signature: SIG_B, paidAt: 5_000_000 - 24 * 3600 * 1000 },
      recent: { dest: DEST, lamports: "3500000", attempts: 1, signature: SIG_B, paidAt: 4_000_000 },
    };
    expect(paidInLastDay(state, 5_000_000)).toBe(3_500_000n);
    const blocked = fakeDeps({ dailyLimit: 5_000_000n });
    expect(await processSolWithdrawal(W, state, blocked.deps)).toBe("daily_limit");
    expect(blocked.calls.build).toBe(0);
    expect(blocked.calls.alerts.length).toBe(1);
    expect(await processSolWithdrawal(W, state, fakeDeps({ dailyLimit: 5_500_000n }).deps)).toBe("sent");
    // The payout just signed now counts toward the limit.
    expect(paidInLastDay(state, 5_000_000)).toBe(5_500_000n);
  });

  it("stops for review when the daemon record changes under a saved entry", async () => {
    const state: SolState = {};
    await processSolWithdrawal(W, state, fakeDeps().deps);
    const { deps, calls } = fakeDeps();
    expect(await processSolWithdrawal({ ...W, amountUnits: 3_000_000 }, state, deps)).toBe("needs_review");
    expect(calls.send).toEqual([]);
    expect(await processSolWithdrawal(W, state, deps)).toBe("needs_review");
  });

  it("surfaces fee, float and rent refusals without signing", async () => {
    const fee = fakeDeps({ build: async () => ({ kind: "fee_too_high", fee: 200_000n, maxFee: 100_000n }) });
    expect(await processSolWithdrawal(W, {}, fee.deps)).toBe("fee_too_high");
    const dry = fakeDeps({ build: async () => ({ kind: "insufficient", have: 1n, need: 2n }) });
    expect(await processSolWithdrawal(W, {}, dry.deps)).toBe("insufficient_custody");
    expect(dry.calls.alerts.length).toBe(1);
    const state: SolState = {};
    const rent = fakeDeps({ build: async () => ({ kind: "below_minimum_after_fee", fee: 5_000n, pay: 100n }) });
    expect(await processSolWithdrawal(W, state, rent.deps)).toBe("below_minimum_after_fee");
    expect(state[WD].needsReview).toBeTruthy();
    expect(rent.calls.send).toEqual([]);
  });

  it("gives up after the retry budget", async () => {
    const state: SolState = { [WD]: { dest: DEST, lamports: "2000000", attempts: 3 } };
    const { deps, calls } = fakeDeps();
    expect(await processSolWithdrawal(W, state, deps)).toBe("gave_up");
    expect(calls.build).toBe(0);
  });

  it("reports a refused fulfilment and retries it without paying again", async () => {
    const state: SolState = { [WD]: { dest: DEST, lamports: "2000000", attempts: 1, signature: SIG_A, paidAt: 1 } };
    const { deps, calls } = fakeDeps({ fulfill: async () => false });
    expect(await processSolWithdrawal(W, state, deps)).toBe("fulfill_refused");
    expect(calls.build).toBe(0);
    expect(calls.send).toEqual([]);
  });
});
