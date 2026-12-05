/**
 * Deposit sweeper — pure logic (no network, no keys). The runner is deposit-sweeper.ts.
 *
 * A buyer's on-ramp purchase lands as USDC on their personal deposit address (a
 * DepositForwarder clone address, see contracts/contracts/DepositForwarder.sol). The sweeper
 * calls DepositForwarderFactory.sweep(recipient, refundTo), which moves that USDC into
 * RougeBridge for the recipient. The bridge relayer's deposit watcher then credits qUSDC as
 * for any other deposit.
 *
 * The sweeper's key only pays gas. sweep() is permissionless and can only send a deposit
 * address's funds to the bridge for the recipient bound into that address, so a stolen or
 * misbehaving sweeper key cannot redirect or take anyone's funds.
 */
import { encodeAbiParameters, getContractAddress, keccak256, toHex, type Address, type Hex } from "viem";

export interface DepositEntry {
  /** When the address was handed out (ms since epoch). */
  t: number;
  address: string;
  /** RougeChain recipient exactly as it will appear in the bridge event (ML-DSA-65 public key, lowercase hex). */
  recipient: string;
  refundTo: string;
}

export interface FactoryRef {
  factory: Address;
  implementation: Address;
}

export const RECIPIENT_HEX_LEN = 3904;

/** EIP-1167 clone creation code for `implementation` (OpenZeppelin Clones). */
export function cloneInitCode(implementation: Address): Hex {
  return `0x3d602d80600a3d3981f3363d3d373d3d3d363d73${implementation.slice(2).toLowerCase()}5af43d82803e903d91602b57fd5bf3`;
}

/** The factory's `implementation()`: the contract it created in its constructor (its nonce-1 CREATE). */
export function implementationOf(factory: Address): Address {
  return getContractAddress({ opcode: "CREATE", from: factory, nonce: 1n });
}

export function factoryRef(factory: Address): FactoryRef {
  return { factory, implementation: implementationOf(factory) };
}

/** DepositForwarderFactory.saltFor(recipient, refundTo). */
export function saltFor(recipient: string, refundTo: Address): Hex {
  return keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "address" }], [keccak256(toHex(recipient)), refundTo]));
}

/** DepositForwarderFactory.forwarderFor(recipient, refundTo), computed locally (lowercase). */
export function expectedDepositAddress(ref: FactoryRef, recipient: string, refundTo: Address): string {
  return getContractAddress({ opcode: "CREATE2", from: ref.factory, salt: saltFor(recipient, refundTo), bytecodeHash: keccak256(cloneInitCode(ref.implementation)) }).toLowerCase();
}

const isAddr = (v: unknown): v is Address => typeof v === "string" && /^0x[0-9a-fA-F]{40}$/.test(v);

/**
 * An entry is usable only if it is well-formed AND its address is the one the factory would
 * derive. The registry is only a hint; this check is what stops a corrupted or tampered entry
 * from making the sweeper spend gas on (or credit a recipient from) an unrelated address.
 */
export function validateEntry(ref: FactoryRef, e: unknown): { ok: true; entry: DepositEntry } | { ok: false; reason: string } {
  const x = e as Partial<DepositEntry> | null;
  if (!x || typeof x !== "object") return { ok: false, reason: "not an object" };
  if (typeof x.t !== "number" || !Number.isFinite(x.t)) return { ok: false, reason: "bad timestamp" };
  if (typeof x.recipient !== "string" || x.recipient.length !== RECIPIENT_HEX_LEN || !/^[0-9a-f]+$/.test(x.recipient)) return { ok: false, reason: "bad recipient" };
  if (!isAddr(x.refundTo) || /^0x0{40}$/.test(x.refundTo)) return { ok: false, reason: "bad refund address" };
  if (!isAddr(x.address)) return { ok: false, reason: "bad address" };
  const want = expectedDepositAddress(ref, x.recipient, x.refundTo);
  if (x.address.toLowerCase() !== want) return { ok: false, reason: `address mismatch (factory derives ${want})` };
  return { ok: true, entry: { t: x.t, address: want, recipient: x.recipient, refundTo: x.refundTo.toLowerCase() } };
}

export const HOUR_MS = 3_600_000;
/** After this the sweeper stops looking; the address can still be swept or refunded by hand. */
export const WATCH_MS = 30 * 24 * HOUR_MS;

/** How often to look at an address, by how long ago it was handed out. null = stop watching. */
export function checkIntervalMs(ageMs: number): number | null {
  if (ageMs < 0) return 20_000;
  if (ageMs < 2 * HOUR_MS) return 20_000;
  if (ageMs < 24 * HOUR_MS) return 120_000;
  if (ageMs < WATCH_MS) return 30 * 60_000;
  return null;
}

/** Entries due for a balance check now, oldest check first, at most `max`. */
export function dueEntries(entries: DepositEntry[], lastChecked: Map<string, number>, now: number, max: number): DepositEntry[] {
  const due: { e: DepositEntry; last: number }[] = [];
  for (const e of entries) {
    const every = checkIntervalMs(now - e.t);
    if (every === null) continue;
    const last = lastChecked.get(e.address) ?? 0;
    if (now - last >= every) due.push({ e, last });
  }
  due.sort((a, b) => a.last - b.last);
  return due.slice(0, max).map((d) => d.e);
}

/** USDC base units (6 decimals) from a decimal string; null if malformed. */
export function parseUsdc(v: string | undefined, fallback: bigint): bigint | null {
  if (v === undefined || v === "") return fallback;
  if (!/^\d{1,9}(\.\d{1,6})?$/.test(v)) return null;
  const [w, f = ""] = v.split(".");
  return BigInt(w) * 1_000_000n + BigInt(f.padEnd(6, "0"));
}

export interface SweepLimits {
  /** Do not sweep less than this (a sweep costs gas; dust would let anyone drain the gas key). */
  minSweep: bigint;
  /** Refuse to send when the network's gas price is above this (wei). */
  maxGasPriceWei: bigint;
  /** At most this many sweeps per rolling hour. */
  maxPerHour: number;
  /** At most this many sweeps of ONE address per rolling hour, so one address cannot use up the hour. */
  maxPerAddressPerHour: number;
}

export type SweepDecision = { sweep: true } | { sweep: false; reason: string };

export function decideSweep(balance: bigint, gasPriceWei: bigint, sentInLastHour: number, sentForAddressInLastHour: number, lim: SweepLimits): SweepDecision {
  if (balance < lim.minSweep) return { sweep: false, reason: "below minimum" };
  if (gasPriceWei > lim.maxGasPriceWei) return { sweep: false, reason: "gas price above limit" };
  if (sentForAddressInLastHour >= lim.maxPerAddressPerHour) return { sweep: false, reason: "hourly limit for this address reached" };
  if (sentInLastHour >= lim.maxPerHour) return { sweep: false, reason: "hourly sweep limit reached" };
  return { sweep: true };
}

/** Sweeps still inside the rolling hour. */
export function pruneHour<T extends { t: number }>(sent: T[], now: number): T[] {
  return sent.filter((s) => now - s.t < HOUR_MS);
}

/**
 * Where to continue reading the service's feed. The feed only grows while the service runs; a
 * smaller total means it restarted with a compacted list, so start again from the beginning
 * (entries are deduplicated by address, so re-reading is harmless).
 */
export function nextCursor(cursor: number, feedTotal: number): number {
  return feedTotal < cursor ? 0 : cursor;
}

/** Gas a sweep may use at most. A real sweep uses about 180k–235k (contract tests; 200,727 on Base Sepolia). */
export const SWEEP_GAS_LIMIT = 350_000n;

/**
 * ETH the gas account must hold for ONE sweep to be accepted by the network: the gas limit times
 * the fee ceiling, whatever the sweep ends up costing. Below this, sends are refused outright.
 */
export function sweepReserveWei(maxGasPriceWei: bigint): bigint {
  return SWEEP_GAS_LIMIT * maxGasPriceWei;
}

/** Warn while there is still room for several sweeps, not when the last one has already failed. */
export function lowGasThresholdWei(maxGasPriceWei: bigint): bigint {
  return 5n * sweepReserveWei(maxGasPriceWei);
}

export interface Preflight {
  chainId: number;
  expectedChainId: number;
  factoryCode: string;
  factoryBridge: string;
  factoryToken: string;
  factoryImplementation: string;
  expectedBridge: string;
  expectedToken: string;
  expectedImplementation: string;
}

/** Everything that must be true before the sweeper sends anything. Empty list = good to go. */
export function preflightProblems(p: Preflight): string[] {
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  const out: string[] = [];
  if (p.chainId !== p.expectedChainId) out.push(`RPC is chain ${p.chainId}, expected ${p.expectedChainId}`);
  if (!p.factoryCode || p.factoryCode === "0x") out.push("no contract at the factory address");
  if (!same(p.factoryBridge, p.expectedBridge)) out.push(`factory deposits into ${p.factoryBridge}, expected RougeBridge ${p.expectedBridge}`);
  if (!same(p.factoryToken, p.expectedToken)) out.push(`factory token is ${p.factoryToken}, expected USDC ${p.expectedToken}`);
  if (!same(p.factoryImplementation, p.expectedImplementation)) out.push(`factory implementation is ${p.factoryImplementation}, the address derived from the factory is ${p.expectedImplementation}`);
  return out;
}
