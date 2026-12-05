import { describe, expect, it } from "vitest";
import { change24hPct } from "./amm";
import { tvlText } from "./PoolCard";
import { poolPricesUsd } from "../wallet/hooks";
import type { Pool } from "./api";

const pool = (o: Partial<Pool>): Pool => ({ pool_id: "X", token_a: "XRGE", token_b: "qUSDC", reserve_a: 0, reserve_b: 0, total_lp_supply: 1, fee_rate: 0.003, ...o }) as Pool;
// The mainnet XRGE/qUSDC pool on 2026-12-04, when the page showed $915.67.
const LIVE = pool({ pool_id: "XRGE-qUSDC", reserve_a: 54_905_957, reserve_b: 100_171_340 });
const XRGE_MARKET = 0.00000834; // XRGE on Base that day, about 4.6x the pool's own price

describe("pool liquidity in dollars", () => {
  it("values a dollar pool at its own price: twice the dollar side", () => {
    const usd = poolPricesUsd([LIVE], XRGE_MARKET);
    expect(tvlText(LIVE, usd)).toBe(tvlText(pool({ token_a: "qUSDC", token_b: "XRGE", reserve_a: 100_171_340, reserve_b: 54_905_957 }), usd));
    expect(tvlText(LIVE, usd)).toMatch(/200\.34/);
    // and it does not move with the outside XRGE price
    expect(tvlText(LIVE, poolPricesUsd([LIVE], XRGE_MARKET * 10))).toBe(tvlText(LIVE, usd));
  });
  it("still values a pool with no dollar side through the XRGE market price", () => {
    const p = pool({ pool_id: "QTEK-XRGE", token_a: "QTEK", token_b: "XRGE", reserve_a: 72_375, reserve_b: 1_000_000 });
    const usd = poolPricesUsd([p], 0.001);
    expect(tvlText(p, usd)).toMatch(/2,000/); // 1,000,000 XRGE x $0.001 x 2
  });
});

describe("token prices", () => {
  it("keeps qUSDC at one dollar whatever a thin pool implies", () => {
    const usd = poolPricesUsd([LIVE], XRGE_MARKET);
    expect(usd.qUSDC * 1e6).toBeCloseTo(1, 9); // was about $4.57 when priced through the pool
    expect(usd.XRGE).toBe(XRGE_MARKET);
  });
  it("still prices other tokens through their deepest XRGE pool", () => {
    const usd = poolPricesUsd([pool({ token_a: "QTEK", token_b: "XRGE", reserve_a: 100, reserve_b: 400 })], 0.5);
    expect(usd.QTEK).toBe(2);
  });
});

describe("24-hour price change", () => {
  const H = 3_600_000;
  const now = 1_800_000_000_000;
  it("measures from the last point at or before 24 hours ago, not from the pool's first snapshot", () => {
    const pts = [
      { timestamp: now - 90 * 24 * H, price: 0.000000000001 }, // the pool's throwaway opening price
      { timestamp: now - 30 * H, price: 2 },
      { timestamp: now - 25 * H, price: 4 },
      { timestamp: now - 2 * H, price: 5 },
    ];
    expect(change24hPct(pts, now)).toBeCloseTo(25, 9);
  });
  it("uses the earliest point when the whole history is inside the window", () => {
    expect(change24hPct([{ timestamp: now - 5 * H, price: 10 }, { timestamp: now - H, price: 9 }], now)).toBeCloseTo(-10, 9);
  });
  it("accepts timestamps in seconds and any order", () => {
    const s = (ms: number) => Math.floor(ms / 1000);
    expect(change24hPct([{ timestamp: s(now - H), price: 3 }, { timestamp: s(now - 26 * H), price: 2 }], now)).toBeCloseTo(50, 9);
  });
  it("says nothing when it cannot be stated", () => {
    expect(change24hPct([], now)).toBeNull();
    expect(change24hPct([{ timestamp: now, price: 1 }], now)).toBeNull();
    expect(change24hPct([{ timestamp: now - 30 * H, price: 0 }, { timestamp: now, price: 1 }], now)).toBeNull();
    // nothing newer than the baseline: no change to report
    expect(change24hPct([{ timestamp: now - 50 * H, price: 1 }, { timestamp: now - 30 * H, price: 2 }], now)).toBeNull();
  });
});
