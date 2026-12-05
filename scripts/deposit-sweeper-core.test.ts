import { describe, expect, it } from "vitest";
import {
  HOUR_MS,
  WATCH_MS,
  checkIntervalMs,
  decideSweep,
  dueEntries,
  expectedDepositAddress,
  factoryRef,
  implementationOf,
  lowGasThresholdWei,
  sweepReserveWei,
  SWEEP_GAS_LIMIT,
  nextCursor,
  parseUsdc,
  preflightProblems,
  pruneHour,
  saltFor,
  validateEntry,
  type DepositEntry,
  type FactoryRef,
} from "./deposit-sweeper-core";

// Same fixed vectors as services/onramp/deposit-address.test.mjs (computed with ethers v6), so the
// service's dependency-free calculation and this viem-based one are pinned to the same answers.
const REF: FactoryRef = { factory: "0x1111111111111111111111111111111111111111", implementation: "0x2222222222222222222222222222222222222222" };
const REFUND = "0xc0dca68efdcc63ad109b301585b4b8e38cae344e" as const;
const R1 = "ab".repeat(1952);
const R2 = "00".repeat(1951) + "01";
const A1 = "0x6379f5876004d17c3c3d583c8baf45a01f16b44d";
const A2 = "0xd61c2c130992bcfd243f81dbb77d78103ea5ac18";

describe("deposit address", () => {
  it("matches the reference vectors", () => {
    expect(saltFor(R1, REFUND)).toBe("0xcb767e852ac25472d22f5faf56a0f37bba188b3521ae66ef19f323aae9478da7");
    expect(expectedDepositAddress(REF, R1, REFUND)).toBe(A1);
    expect(saltFor(R2, REFUND)).toBe("0x5763d477410e29b8ddadb3f3e228094c88b8752222256d3091422d4c2073813b");
    expect(expectedDepositAddress(REF, R2, REFUND)).toBe(A2);
  });
});

describe("implementation", () => {
  it("is the factory's first CREATE (same vectors as the service)", () => {
    expect(implementationOf("0x1111111111111111111111111111111111111111").toLowerCase()).toBe("0x15452ec016c4dc8c549e7fe6ff4b26324ea8b7a4");
    expect(factoryRef("0x9fE46736679d2D9a65F0992F2272dE9f3c7fa6e0").implementation.toLowerCase()).toBe("0x75537828f2ce51be7289709686a69cbfdbb714f1");
  });
});

describe("validateEntry", () => {
  const good = { t: 1, address: A1, recipient: R1, refundTo: REFUND };
  it("accepts a well-formed entry whose address the factory derives", () => {
    expect(validateEntry(REF, good)).toEqual({ ok: true, entry: good });
    expect(validateEntry(REF, { ...good, address: A1.toUpperCase().replace("0X", "0x") }).ok).toBe(true);
  });
  it("rejects an entry whose address does not belong to its recipient and refund address", () => {
    const r = validateEntry(REF, { ...good, address: A2 });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.reason).toContain("address mismatch");
    expect(validateEntry(REF, { ...good, recipient: R2 }).ok).toBe(false);
    expect(validateEntry(REF, { ...good, refundTo: "0x00000000000000000000000000000000000000aa" }).ok).toBe(false);
  });
  it("rejects malformed entries", () => {
    for (const bad of [null, 5, {}, { ...good, t: "1" }, { ...good, recipient: R1.toUpperCase() }, { ...good, recipient: "ab" }, { ...good, refundTo: `0x${"0".repeat(40)}` }, { ...good, refundTo: "nope" }, { ...good, address: "0x12" }]) {
      expect(validateEntry(REF, bad).ok).toBe(false);
    }
  });
});

describe("scheduling", () => {
  it("checks new addresses often, old ones rarely, and stops after the watch window", () => {
    expect(checkIntervalMs(0)).toBe(20_000);
    expect(checkIntervalMs(2 * HOUR_MS - 1)).toBe(20_000);
    expect(checkIntervalMs(2 * HOUR_MS)).toBe(120_000);
    expect(checkIntervalMs(24 * HOUR_MS)).toBe(30 * 60_000);
    expect(checkIntervalMs(WATCH_MS)).toBeNull();
    expect(checkIntervalMs(-5)).toBe(20_000); // clock skew must not hide an entry
  });
  it("returns due entries, least recently checked first, capped", () => {
    const now = 100 * HOUR_MS;
    const e = (address: string, ageMs: number): DepositEntry => ({ t: now - ageMs, address, recipient: R1, refundTo: REFUND });
    const entries = [e("a", 1000), e("b", 1000), e("c", 3 * HOUR_MS), e("old", WATCH_MS + 1)];
    const last = new Map([
      ["a", now - 5_000], // checked 5 s ago: not due (20 s tier)
      ["b", now - 30_000], // due
      ["c", now - 60_000], // 2 min tier: not due
    ]);
    expect(dueEntries(entries, last, now, 10).map((x) => x.address)).toEqual(["b"]);
    expect(dueEntries(entries, new Map(), now, 10).map((x) => x.address)).toEqual(["a", "b", "c"]);
    expect(dueEntries(entries, new Map(), now, 2)).toHaveLength(2);
  });
});

describe("limits", () => {
  const lim = { minSweep: 1_000_000n, maxGasPriceWei: 1_000_000_000n, maxPerHour: 3, maxPerAddressPerHour: 2 };
  it("sweeps only at or above the minimum, under the gas ceiling and the hourly caps", () => {
    expect(decideSweep(1_000_000n, 1n, 0, 0, lim)).toEqual({ sweep: true });
    expect(decideSweep(999_999n, 1n, 0, 0, lim)).toEqual({ sweep: false, reason: "below minimum" });
    expect(decideSweep(0n, 1n, 0, 0, lim).sweep).toBe(false);
    expect(decideSweep(5_000_000n, 1_000_000_001n, 0, 0, lim)).toEqual({ sweep: false, reason: "gas price above limit" });
    expect(decideSweep(5_000_000n, 1n, 3, 0, lim)).toEqual({ sweep: false, reason: "hourly sweep limit reached" });
    // One address sweeping repeatedly is stopped before it can use up the whole hour.
    expect(decideSweep(5_000_000n, 1n, 2, 2, lim)).toEqual({ sweep: false, reason: "hourly limit for this address reached" });
    expect(decideSweep(5_000_000n, 1n, 2, 1, lim)).toEqual({ sweep: true });
  });
  it("counts only the last hour", () => {
    expect(pruneHour([{ t: 0 }, { t: 10 }, { t: HOUR_MS + 5 }], HOUR_MS + 6)).toEqual([{ t: 10 }, { t: HOUR_MS + 5 }]);
  });
  it("restarts the feed cursor when the service's list got shorter", () => {
    expect(nextCursor(5, 9)).toBe(5);
    expect(nextCursor(5, 5)).toBe(5);
    expect(nextCursor(5, 2)).toBe(0);
  });
  it("needs gas limit x fee ceiling per sweep, and warns with room for several", () => {
    const halfGwei = 500_000_000n;
    expect(sweepReserveWei(halfGwei)).toBe(SWEEP_GAS_LIMIT * halfGwei);
    expect(sweepReserveWei(halfGwei)).toBe(175_000_000_000_000n); // 0.000175 ETH at the default ceiling
    expect(lowGasThresholdWei(halfGwei)).toBeGreaterThan(sweepReserveWei(halfGwei));
  });
  it("parses USDC amounts exactly", () => {
    expect(parseUsdc(undefined, 7n)).toBe(7n);
    expect(parseUsdc("1", 0n)).toBe(1_000_000n);
    expect(parseUsdc("0.5", 0n)).toBe(500_000n);
    expect(parseUsdc("12.345678", 0n)).toBe(12_345_678n);
    for (const bad of ["1.2345678", "-1", "1e3", "abc", " 1"]) expect(parseUsdc(bad, 0n)).toBeNull();
  });
});

describe("preflight", () => {
  const ok = {
    chainId: 8453,
    expectedChainId: 8453,
    factoryCode: "0x60",
    factoryBridge: "0xAAAAaaaaAAAAaaaaAAAAaaaaAAAAaaaaAAAAaaaa",
    factoryToken: "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    factoryImplementation: "0xcccccccccccccccccccccccccccccccccccccccc",
    expectedBridge: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    expectedToken: "0xBBBBbbbbBBBBbbbbBBBBbbbbBBBBbbbbBBBBbbbb",
    expectedImplementation: "0xcccccccccccccccccccccccccccccccccccccccc",
  };
  it("passes when everything lines up (addresses compared without case)", () => {
    expect(preflightProblems(ok)).toEqual([]);
  });
  it("names every mismatch", () => {
    expect(preflightProblems({ ...ok, chainId: 84532 })[0]).toContain("chain 84532");
    expect(preflightProblems({ ...ok, factoryCode: "0x" })[0]).toContain("no contract");
    expect(preflightProblems({ ...ok, factoryBridge: "0x0000000000000000000000000000000000000001" })[0]).toContain("expected RougeBridge");
    expect(preflightProblems({ ...ok, factoryToken: "0x0000000000000000000000000000000000000001" })[0]).toContain("expected USDC");
    expect(preflightProblems({ ...ok, factoryImplementation: "0x0000000000000000000000000000000000000001" })[0]).toContain("implementation");
    expect(preflightProblems({ ...ok, chainId: 1, factoryCode: "0x" })).toHaveLength(2);
  });
});
