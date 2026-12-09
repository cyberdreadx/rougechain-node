/**
 * Wallet data for the popup: balances, history, token details and prices, all from the node of
 * the selected network (no third-party price service: the extension talks only to its node).
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { setTokenDecimalsCache } from "@rougechain/core/token-decimals";
import { formatAddress, pubkeyToAddress } from "../../lib/address";
import { getCoreApiBaseUrl, getCoreApiHeaders } from "../../lib/network";
import { getTokens, getWalletBalance, getWalletTransactions, type TokenMeta, type WalletBalance, type WalletTransaction } from "../../lib/pqc-wallet";
import * as storage from "../../lib/storage";

// ---------- hide balances (same key as the website) ----------

export const HIDE_BALANCES_KEY = "rougechain-hide-balances";
export const MASKED_AMOUNT = "••••••";
const hideListeners = new Set<() => void>();

export function useHideBalances(): { hidden: boolean; toggle: () => void } {
    const hidden = useSyncExternalStore(
        (l) => {
            hideListeners.add(l);
            return () => hideListeners.delete(l);
        },
        () => storage.getItem(HIDE_BALANCES_KEY) === "1",
    );
    const toggle = useCallback(() => {
        if (storage.getItem(HIDE_BALANCES_KEY) === "1") storage.removeItem(HIDE_BALANCES_KEY);
        else storage.setItem(HIDE_BALANCES_KEY, "1");
        hideListeners.forEach((l) => l());
    }, []);
    return { hidden, toggle };
}

// ---------- address ----------

export function useRougeAddress(pubkey: string): { full: string | null; display: string } {
    const [full, setFull] = useState<{ key: string; addr: string } | null>(null);
    useEffect(() => {
        let cancelled = false;
        pubkeyToAddress(pubkey)
            .then((addr) => {
                if (!cancelled) setFull({ key: pubkey, addr });
            })
            .catch(() => {});
        return () => {
            cancelled = true;
        };
    }, [pubkey]);
    const addr = full?.key === pubkey ? full.addr : null;
    return { full: addr, display: addr ? formatAddress(addr) : `${pubkey.slice(0, 8)}…${pubkey.slice(-4)}` };
}

// ---------- polling helper ----------

function usePolled<T>(key: string, load: () => Promise<T>, everyMs: number): { data: T | undefined; error: string | null; refreshing: boolean; refresh: () => void } {
    const [state, setState] = useState<{ key: string; data?: T; error: string | null }>({ key, error: null });
    const [refreshing, setRefreshing] = useState(false);
    const loader = useRef(load);
    useEffect(() => {
        loader.current = load;
    });
    const run = useCallback(async () => {
        setRefreshing(true);
        try {
            const data = await loader.current();
            setState({ key, data, error: null });
        } catch (e) {
            setState((s) => ({ key, data: s.key === key ? s.data : undefined, error: e instanceof Error ? e.message : "Could not load" }));
        } finally {
            setRefreshing(false);
        }
    }, [key]);
    useEffect(() => {
        void run();
        const t = window.setInterval(() => void run(), everyMs);
        return () => window.clearInterval(t);
    }, [run, everyMs]);
    const current = state.key === key ? state : { key, error: null as string | null, data: undefined };
    return { data: current.data, error: current.error, refreshing, refresh: () => void run() };
}

// ---------- balances + history ----------

export function useWalletData(publicKey: string, rougeAddress: string | null, network: string) {
    const q = usePolled(
        `${network}:${publicKey}:${rougeAddress ?? ""}`,
        async (): Promise<{ balances: WalletBalance[]; transactions: WalletTransaction[] }> => {
            const [balances, transactions] = await Promise.all([
                getWalletBalance(publicKey),
                getWalletTransactions(publicKey, rougeAddress ? [rougeAddress] : []),
            ]);
            return { balances, transactions };
        },
        10_000,
    );
    return {
        balances: q.data?.balances ?? [],
        transactions: q.data?.transactions ?? [],
        loaded: q.data !== undefined,
        error: q.error,
        refreshing: q.refreshing,
        refresh: q.refresh,
    };
}

// ---------- token details (logos, names, decimals) ----------

export function useTokenMetadata(network: string): Record<string, TokenMeta & { decimals?: number }> {
    const q = usePolled(
        `tokens:${network}`,
        async () => {
            const list = (await getTokens()) as (TokenMeta & { decimals?: number })[];
            const map: Record<string, TokenMeta & { decimals?: number }> = {};
            const decimals: Record<string, number | undefined> = {};
            for (const t of list) {
                map[t.symbol] = t;
                decimals[t.symbol] = t.decimals;
            }
            // the node's own decimals, so a new token is shown in whole units
            setTokenDecimalsCache(decimals);
            return map;
        },
        60_000,
    );
    return q.data ?? {};
}

// ---------- prices ----------

interface Pool {
    token_a: string;
    token_b: string;
    reserve_a: number;
    reserve_b: number;
}

/** Redeemable 1:1 for US dollars, as USD per on-chain unit (qUSDC has 6 decimals). */
export const DOLLAR_PEGGED_USD: Readonly<Record<string, number>> = { qUSDC: 1e-6 };

/** USD per on-chain unit of each token that has an XRGE pool (the deepest pool wins). */
export function poolPricesUsd(pools: Pool[], xrgeUsd: number): Record<string, number> {
    const out: Record<string, { price: number; liquidity: number }> = { XRGE: { price: xrgeUsd, liquidity: Infinity } };
    for (const [token, price] of Object.entries(DOLLAR_PEGGED_USD)) out[token] = { price, liquidity: Infinity };
    for (const p of pools) {
        if (!(p.reserve_a > 0 && p.reserve_b > 0)) continue;
        const [token, priceInXrge, xrgeReserve] =
            p.token_a === "XRGE" ? [p.token_b, p.reserve_a / p.reserve_b, p.reserve_a] : p.token_b === "XRGE" ? [p.token_a, p.reserve_b / p.reserve_a, p.reserve_b] : [null, 0, 0];
        if (!token) continue;
        const liquidity = xrgeReserve * xrgeUsd * 2;
        if (!out[token] || out[token].liquidity < liquidity) out[token] = { price: priceInXrge * xrgeUsd, liquidity };
    }
    return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, v.price]));
}

async function getJson(path: string): Promise<any> {
    const res = await fetch(`${getCoreApiBaseUrl()}${path}`, { headers: getCoreApiHeaders(), signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
}

/** XRGE price and the per-token prices derived from the node's pools. Empty when unavailable. */
export function usePrices(network: string): { xrgeUsd: number | null; change24h: number | null; perRaw: Record<string, number> } {
    const q = usePolled(
        `prices:${network}`,
        async () => {
            const [price, pools] = await Promise.all([getJson("/price/xrge").catch(() => null), getJson("/pools").catch(() => null)]);
            const xrgeUsd = price?.success && price.price_usd > 0 ? (price.price_usd as number) : null;
            const change24h = xrgeUsd !== null && typeof price.price_change_24h === "number" ? (price.price_change_24h as number) : null;
            return { xrgeUsd, change24h, pools: Array.isArray(pools?.pools) ? (pools.pools as Pool[]) : [] };
        },
        60_000,
    );
    const xrgeUsd = q.data?.xrgeUsd ?? null;
    const pools = q.data?.pools;
    const perRaw = useMemo(() => (xrgeUsd ? poolPricesUsd(pools ?? [], xrgeUsd) : {}), [pools, xrgeUsd]);
    return { xrgeUsd, change24h: q.data?.change24h || null, perRaw };
}
