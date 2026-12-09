import { beforeAll, describe, expect, it } from "vitest";
import { installChromeShim } from "./chrome-shim";
import type { WalletBalance } from "../src/lib/pqc-wallet";

installChromeShim();

let send: typeof import("../src/popup/wallet/send");
let data: typeof import("../src/popup/wallet/data");
beforeAll(async () => {
    send = await import("../src/popup/wallet/send");
    data = await import("../src/popup/wallet/data");
});

const bal = (symbol: string, balance: number): WalletBalance => ({ symbol, balance, name: symbol, icon: "" });
const KEY = "ab".repeat(1952);

describe("recipient", () => {
    it("accepts a public key, with or without the xrge: prefix", () => {
        expect(send.parseRecipient(` ${KEY} `)).toEqual({ valid: true, address: KEY, isRouge: false });
        expect(send.parseRecipient(`xrge:${KEY}`)).toEqual({ valid: true, address: KEY, isRouge: false });
    });
    it("refuses an empty field, other text and a key that is too short", () => {
        expect(send.parseRecipient("  ").valid).toBe(false);
        expect(send.parseRecipient("0x147120faEC9277ec02d957584CFCD92B56A24317").valid).toBe(false);
        expect(send.parseRecipient("abcd").valid).toBe(false);
        expect(send.parseRecipient("rouge1notanaddress").valid).toBe(false);
    });
});

describe("amount", () => {
    const balances = [bal("XRGE", 100), bal("qUSDC", 2_500_000), bal("qBTC", 150_000_000)];

    it("XRGE is whole, and the fee comes on top", () => {
        expect(send.parseAmount("99", "XRGE", balances)).toEqual({ valid: true, human: 99, raw: 99 });
        expect(send.parseAmount("100", "XRGE", balances).valid).toBe(false); // no room for the fee
        expect(send.parseAmount("1.5", "XRGE", balances).valid).toBe(false);
        expect(send.parseAmount("0", "XRGE", balances).valid).toBe(false);
        expect(send.parseAmount("-1", "XRGE", balances).valid).toBe(false);
        expect(send.parseAmount("1e3", "XRGE", balances).valid).toBe(false);
        expect(send.parseAmount("", "XRGE", balances).valid).toBe(false);
    });
    it("a token with decimals is typed in whole units and sent in on-chain units", () => {
        expect(send.parseAmount("1.25", "qUSDC", balances)).toEqual({ valid: true, human: 1.25, raw: 1_250_000 });
        expect(send.parseAmount("2.5", "qUSDC", balances)).toMatchObject({ valid: true, raw: 2_500_000 });
        expect(send.parseAmount("2.500001", "qUSDC", balances).valid).toBe(false); // more than the balance
        expect(send.parseAmount("0.1234567", "qUSDC", balances).valid).toBe(false); // 7 decimals
        expect(send.parseAmount("0.00000001", "qBTC", balances)).toMatchObject({ valid: true, raw: 1 });
    });
    it("a token transfer still needs XRGE for the fee", () => {
        const r = send.parseAmount("1", "qUSDC", [bal("XRGE", 0), bal("qUSDC", 2_500_000)]);
        expect(r.valid).toBe(false);
        expect(!r.valid && r.error).toContain("fee");
    });
    it("Max leaves the fee behind for XRGE and sends everything of a token", () => {
        expect(send.maxSendable("XRGE", balances)).toBe("99");
        expect(send.maxSendable("XRGE", [bal("XRGE", 0)])).toBe("0");
        expect(send.maxSendable("qUSDC", balances)).toBe("2.5");
        expect(send.maxSendable("qBTC", balances)).toBe("1.5");
        for (const s of ["XRGE", "qUSDC", "qBTC"]) expect(send.parseAmount(send.maxSendable(s, balances), s, balances).valid, s).toBe(true);
    });
    it("amounts are shown in whole units", () => {
        expect(send.displayAmount(150_000_000, "qBTC")).toBe("1.5");
        expect(send.displayAmount(1234, "XRGE")).toBe((1234).toLocaleString());
    });
});

describe("asset figures", () => {
    it("shows whole units and a dollar value only when there is a price", async () => {
        const { describeAsset, formatUsd } = await import("../src/popup/wallet/format");
        expect(describeAsset("qBTC", 1_250_000)).toEqual({ balance: "0.0125", usd: null, usdValue: null });
        expect(describeAsset("qUSDC", 42_500_000, 1e-6)).toMatchObject({ balance: "42.50", usd: 42.5, usdValue: "$42.50" });
        expect(describeAsset("XRGE", 1000, 0.0000085).usdValue).toBe("$0.0085");
        expect(formatUsd(0)).toBe("$0.00");
        expect(formatUsd(null)).toBe("--");
    });
    it("a unit price stays readable however small it is", async () => {
        const { formatUnitPrice } = await import("../src/popup/wallet/format");
        expect(formatUnitPrice(1)).toBe("$1.00");
        expect(formatUnitPrice(0.0000085)).toBe("$0.0000085");
        expect(formatUnitPrice(0.0000000815)).toBe("$0.0000000815");
        expect(formatUnitPrice(0.25)).toBe("$0.25");
        expect(formatUnitPrice(0.123456)).toBe("$0.123");
        expect(formatUnitPrice(0)).toBe("$0.00");
        expect(formatUnitPrice(1e-30)).not.toContain("e");
    });
});

describe("prices from the node's pools", () => {
    it("prices a token through its deepest XRGE pool and keeps qUSDC at one dollar", () => {
        const p = data.poolPricesUsd(
            [
                { token_a: "ABC", token_b: "XRGE", reserve_a: 100, reserve_b: 1000 },
                { token_a: "XRGE", token_b: "ABC", reserve_a: 10, reserve_b: 10 }, // shallower: ignored
                { token_a: "qUSDC", token_b: "XRGE", reserve_a: 1, reserve_b: 1_000_000 }, // a thin pool must not move the peg
                { token_a: "DEF", token_b: "GHI", reserve_a: 5, reserve_b: 5 }, // no XRGE side
                { token_a: "ZERO", token_b: "XRGE", reserve_a: 0, reserve_b: 5 },
            ],
            0.01,
        );
        expect(p.XRGE).toBe(0.01);
        expect(p.ABC).toBeCloseTo(0.1);
        expect(p.qUSDC).toBe(1e-6);
        expect(p.DEF).toBeUndefined();
        expect(p.ZERO).toBeUndefined();
    });
});
