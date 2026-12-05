/**
 * Token decimals + amount formatting (framework-free). Moved verbatim from
 * apps/web/src/hooks/use-eth-price.ts; that hook module re-exports everything here.
 */

/** Spot USD prices of the bridged majors' underlying assets (qETH tracks ETH, qBTC tracks BTC). */
export interface MajorPrices {
  eth: number | null;
  btc: number | null;
}

/**
 * qETH uses 6 decimals: 1 ETH = 1_000_000 units
 */
export const QETH_DECIMALS = 6;
export const QETH_UNITS_PER_ETH = 1_000_000;

export function qethToHuman(units: number): number {
  return units / QETH_UNITS_PER_ETH;
}

export function humanToQeth(ethAmount: number): number {
  return Math.round(ethAmount * QETH_UNITS_PER_ETH);
}

/** Format qETH raw units for display (e.g. 0.0005) */
export function formatQethForDisplay(units: number): string {
  const human = qethToHuman(units);
  return human >= 1
    ? human.toLocaleString(undefined, { maximumFractionDigits: 6 })
    : parseFloat(human.toFixed(6)).toString();
}

/**
 * Format any token amount for display — auto-converts qETH from raw units.
 * For non-qETH tokens, applies standard number formatting.
 */
/** Tokens that use 6 decimal places (1 human unit = 1,000,000 raw units) */
const SIX_DECIMAL_TOKENS = new Set(["qETH", "qUSDC"]);

/**
 * Canonical token decimals. Prefers the daemon's authoritative value (populated into the cache
 * from /api/tokens) so new/user tokens work automatically; falls back to the protocol-fixed
 * bridge-token convention (qBTC=8, qUSDC/qETH=6), which never changes. XRGE + unknown = raw (0).
 */
const tokenDecimalsCache: Record<string, number> = {};

/** Populate the decimals cache from the daemon's /api/tokens (each token's `decimals`). */
export function setTokenDecimalsCache(entries: Record<string, number | undefined | null>): void {
  for (const [sym, dec] of Object.entries(entries)) {
    if (typeof dec === "number" && Number.isFinite(dec) && dec >= 0 && dec <= 18) {
      tokenDecimalsCache[sym.toUpperCase()] = dec;
    }
  }
}

export function l1TokenDecimals(symbol?: string): number {
  const key = (symbol || "").toUpperCase();
  if (key in tokenDecimalsCache) return tokenDecimalsCache[key];
  if (key === "QBTC") return 8;
  if (key === "QSOL") return 9; // 1 unit = 1 lamport
  if (key === "QUSDC" || key === "QETH") return 6;
  return 0;
}

/** Fixed-point with trailing zeros trimmed — never exponent notation (1 sat → "0.00000001", not "1e-8"). */
function trimFixed(n: number, digits: number): string {
  const s = n.toFixed(digits);
  return s.includes(".") ? s.replace(/\.?0+$/, "") || "0" : s;
}

export function formatTokenAmount(amount: number, symbol?: string): string {
  if (symbol === "qETH") return formatQethForDisplay(amount);
  if (symbol === "qBTC") {
    // qBTC is 8 decimals: 1 unit = 1 satoshi. Do NOT reuse the 6-dec divisor.
    const human = amount / 1e8;
    if (human >= 1) return human.toLocaleString(undefined, { maximumFractionDigits: 8 });
    return human > 0 ? trimFixed(human, 8) : "0";
  }
  if (symbol === "qSOL") {
    // qSOL is 9 decimals: 1 unit = 1 lamport.
    const human = amount / 1e9;
    if (human >= 1) return human.toLocaleString(undefined, { maximumFractionDigits: 9 });
    return human > 0 ? trimFixed(human, 9) : "0";
  }
  if (symbol === "qUSDC") {
    const human = amount / 1_000_000;
    return human >= 1
      ? human.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })
      : human > 0
      ? parseFloat(human.toFixed(6)).toString()
      : "0.00";
  }
  // Unknown / user tokens (and XRGE at 0 decimals): apply the authoritative decimals so a new
  // token with, say, 8 decimals isn't shown as a giant raw integer.
  const dec = l1TokenDecimals(symbol);
  const human = dec > 0 ? amount / 10 ** dec : amount;
  if (human >= 1) return human.toLocaleString(undefined, { maximumFractionDigits: 2, minimumFractionDigits: 0 });
  if (human > 0) return trimFixed(human, Math.min(Math.max(dec, 6), 8));
  return "0";
}

/** Check whether a raw amount needs human conversion (6-decimal tokens) */
export function isQeth(symbol?: string): boolean {
  return symbol === "qETH";
}

export function isSixDecimalToken(symbol?: string): boolean {
  return SIX_DECIMAL_TOKENS.has(symbol || "");
}

export function rawToHuman(amount: number, symbol?: string): number {
  const d = l1TokenDecimals(symbol);
  return d > 0 ? amount / 10 ** d : amount;
}

export function humanToRaw(amount: number, symbol?: string): number {
  const d = l1TokenDecimals(symbol);
  return d > 0 ? Math.round(amount * 10 ** d) : amount;
}
