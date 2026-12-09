/**
 * Send flow of the popup: validation (pure) and recipient lookup. The same rules as the website's
 * wallet (apps/site-next/src/wallet/send.ts); signing stays in lib/tx-signer.
 */
import { formatTokenAmount, humanToRaw, l1TokenDecimals } from "@rougechain/core/token-decimals";
import { isRougeAddress } from "../../lib/address";
import { getCoreApiBaseUrl, getCoreApiHeaders } from "../../lib/network";
import { WALLET_TRANSFER_FEE, type WalletBalance } from "../../lib/pqc-wallet";

// ML-DSA-65 public key = 1952 bytes = 3904 hex characters (small tolerance, as on the website).
const ML_DSA65_PUBKEY_HEX_LEN = 3904;
const MIN_ADDRESS_LEN = ML_DSA65_PUBKEY_HEX_LEN - 100;

export type RecipientCheck = { valid: true; address: string; isRouge: boolean } | { valid: false; error: string };

/** Accepts a rouge1… address or a hex ML-DSA-65 public key (optionally `xrge:`-prefixed). */
export function parseRecipient(input: string): RecipientCheck {
    const trimmed = input.trim();
    if (!trimmed) return { valid: false, error: "Enter the recipient's address." };
    if (isRougeAddress(trimmed)) return { valid: true, address: trimmed, isRouge: true };
    const raw = /^xrge:/i.test(trimmed) ? trimmed.slice(5) : trimmed;
    if (!/^[A-Fa-f0-9]+$/.test(raw)) return { valid: false, error: "That is not a RougeChain address. It should start with rouge1." };
    if (raw.length < MIN_ADDRESS_LEN) return { valid: false, error: `That public key is too short (${raw.length} characters).` };
    return { valid: true, address: raw, isRouge: false };
}

/**
 * Decimal places a user may type for `symbol`. The node stores a transfer amount as a whole
 * number of on-chain units, so XRGE (0 decimals) is sent in whole XRGE.
 */
export function maxFractionDigits(symbol: string): number {
    return l1TokenDecimals(symbol);
}

export type AmountCheck = { valid: true; human: number; raw: number } | { valid: false; error: string };

/** Typed amount → on-chain units, with the decimals, balance and fee checks. */
export function parseAmount(input: string, symbol: string, balances: WalletBalance[]): AmountCheck {
    const s = input.trim();
    if (!s) return { valid: false, error: "Enter an amount." };
    if (!/^(\d+\.?\d*|\.\d+)$/.test(s)) return { valid: false, error: "Enter the amount as a number." };
    const frac = s.includes(".") ? s.split(".")[1].length : 0;
    const maxFrac = maxFractionDigits(symbol);
    if (frac > maxFrac) {
        return { valid: false, error: maxFrac === 0 ? `${symbol} is sent in whole numbers.` : `${symbol} has at most ${maxFrac} decimal places.` };
    }
    const human = Number(s);
    if (!Number.isFinite(human) || human <= 0) return { valid: false, error: "The amount must be more than zero." };
    const raw = l1TokenDecimals(symbol) > 0 ? humanToRaw(human, symbol) : human;
    if (!Number.isSafeInteger(raw)) return { valid: false, error: "That amount is too large." };

    const balanceRaw = balances.find((b) => b.symbol === symbol)?.balance ?? 0;
    if (raw > balanceRaw) return { valid: false, error: `You have ${displayAmount(balanceRaw, symbol)} ${symbol}.` };
    const xrge = balances.find((b) => b.symbol === "XRGE")?.balance ?? 0;
    const xrgeNeeded = symbol === "XRGE" ? raw + WALLET_TRANSFER_FEE : WALLET_TRANSFER_FEE;
    if (xrgeNeeded > xrge) return { valid: false, error: `Not enough XRGE for the ${WALLET_TRANSFER_FEE} XRGE network fee.` };
    return { valid: true, human, raw };
}

/** The most of `symbol` that can be sent, as the text for the amount field. */
export function maxSendable(symbol: string, balances: WalletBalance[]): string {
    const balanceRaw = balances.find((b) => b.symbol === symbol)?.balance ?? 0;
    const raw = Math.max(0, symbol === "XRGE" ? balanceRaw - WALLET_TRANSFER_FEE : balanceRaw);
    const d = l1TokenDecimals(symbol);
    if (d === 0) return String(Math.floor(raw));
    return (raw / 10 ** d).toFixed(d).replace(/\.?0+$/, "") || "0";
}

/** rouge1… → the recipient's public key, from the node of the selected network. */
export async function resolveRecipient(address: string): Promise<string> {
    let data: { success?: boolean; publicKey?: string };
    try {
        const res = await fetch(`${getCoreApiBaseUrl()}/resolve/${encodeURIComponent(address)}`, { headers: getCoreApiHeaders() });
        data = await res.json();
    } catch {
        throw new Error("Could not look up that address. Check your connection and try again.");
    }
    if (!data?.success || !data.publicKey) {
        throw new Error("That address has not been used on this network yet, so its key is unknown. Ask the recipient for their public key.");
    }
    return data.publicKey;
}

/** On-chain units as a readable amount (qBTC 8 decimals, qETH and qUSDC 6, XRGE whole). */
export function displayAmount(raw: number, symbol: string): string {
    return l1TokenDecimals(symbol) > 0 ? formatTokenAmount(raw, symbol) : raw.toLocaleString(undefined, { maximumFractionDigits: 8 });
}

export { WALLET_TRANSFER_FEE };
