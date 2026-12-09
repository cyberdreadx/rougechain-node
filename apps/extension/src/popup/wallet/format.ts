/**
 * Display figures for the popup's asset list. The same rules as the website
 * (packages/core asset-display + price-service formatting), kept here because those modules
 * bring the website's own network settings with them and the extension has its own.
 */
import { formatTokenAmount, l1TokenDecimals } from "@rougechain/core/token-decimals";

export function formatUsd(value: number | null | undefined): string {
    if (value === null || value === undefined) return "--";
    if (value === 0) return "$0.00";
    if (value < 0.0001) return "$" + value.toFixed(6);
    if (value < 1) return "$" + value.toFixed(4);
    return "$" + value.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** The price of one token, down to very small prices: never "$0.000000", never an exponent. */
export function formatUnitPrice(value: number): string {
    if (!(value > 0) || !Number.isFinite(value)) return "$0.00";
    if (value >= 1) return formatUsd(value);
    // three significant digits, written out
    const digits = Math.min(18, Math.max(2, 2 - Math.floor(Math.log10(value))));
    return "$" + value.toFixed(digits).replace(/0+$/, "").replace(/\.$/, "");
}

export interface AssetDisplay {
    /** Formatted amount in whole tokens, e.g. "0.0125" for 1,250,000 qBTC sats. */
    balance: string;
    /** USD value of the holding, or null when the token has no price. */
    usd: number | null;
    usdValue: string | null;
}

/**
 * One wallet asset from its on-chain balance. `usdPerRaw` is the price of one on-chain unit
 * (from the node's pools; qUSDC is pegged), absent when the token has no price.
 */
export function describeAsset(symbol: string, rawBalance: number, usdPerRaw?: number | null): AssetDisplay {
    const balance = l1TokenDecimals(symbol) > 0 ? formatTokenAmount(rawBalance, symbol) : rawBalance.toLocaleString();
    if (!usdPerRaw) return { balance, usd: null, usdValue: null };
    const usd = rawBalance * usdPerRaw;
    return { balance, usd, usdValue: formatUsd(usd) };
}
