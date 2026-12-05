/**
 * Bridge amount + address validation. Amounts are parsed EXACTLY from the decimal string with
 * core's `toBaseUnits` (no float rounding), then converted to the units apps/web sends:
 *
 *   asset   deposit (Base side)                 withdraw (RougeChain side, signed `amount`)
 *   ETH     wei, must be a multiple of 1e12     qETH units (6 dp)  — node credits wei / 1e12
 *   USDC    USDC units (6 dp)                   qUSDC units (6 dp)
 *   XRGE    wei = whole XRGE × 1e18             whole XRGE          — node reads a u64
 *   BTC     (sent from any Bitcoin wallet)      qBTC sats (8 dp)
 *   SOL     (sent from any Solana wallet)       qSOL lamports (9 dp)
 *
 * Where apps/web silently rounds (Math.round / Math.floor on a float), this refuses instead, so
 * the user never bridges a different amount than the one they reviewed.
 */
import { toBaseUnits, checkBaseAddress } from "@rougechain/core/base-wallet";
import i18n from "../i18n";

export type BridgeAsset = "ETH" | "USDC" | "XRGE" | "BTC" | "SOL";
export type BtcNetwork = "mainnet" | "testnet";
export type SolNetwork = "mainnet" | "devnet" | "testnet";
/** Assets deposited by sending to an address from any wallet, and paid out by a relayer. */
export function isAddressAsset(asset: BridgeAsset): asset is "BTC" | "SOL" {
  return asset === "BTC" || asset === "SOL";
}
/** Name of the external chain an asset lives on (Base's label comes from the bridge config). */
export function externalChainName(asset: BridgeAsset, baseLabel: string): string {
  return asset === "BTC" ? "Bitcoin" : asset === "SOL" ? "Solana" : baseLabel;
}

export interface AssetDef {
  id: BridgeAsset;
  /** Symbol on the external chain (Base / Bitcoin). */
  label: string;
  /** Symbol on RougeChain. */
  l1Label: string;
  /** Decimal places the bridge accepts for this asset (both directions). */
  decimals: number;
}

export const ASSETS: AssetDef[] = [
  { id: "ETH", label: "ETH", l1Label: "qETH", decimals: 6 },
  { id: "USDC", label: "USDC", l1Label: "qUSDC", decimals: 6 },
  { id: "XRGE", label: "XRGE", l1Label: "XRGE", decimals: 0 },
  { id: "BTC", label: "BTC", l1Label: "qBTC", decimals: 8 },
  { id: "SOL", label: "SOL", l1Label: "qSOL", decimals: 9 },
];

export function assetDef(id: BridgeAsset): AssetDef {
  return ASSETS.find((a) => a.id === id)!;
}

/** 1 qETH unit = 1e-6 ETH = 1e12 wei (the node credits `value_wei / 1e12`). */
export const WEI_PER_QETH_UNIT = 1_000_000_000_000n;
export const WEI_PER_XRGE = 10n ** 18n;
/** Protocol bridge fee, signed into every withdrawal (node rejects anything else). */
export const BRIDGE_FEE_XRGE = 0.1;

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

function units(input: string, asset: AssetDef): Parsed<bigint> {
  const s = input.trim().replace(",", ".");
  if (!/^\d*\.?\d*$/.test(s) || s === "" || s === ".") return { ok: false, error: i18n.t("bridge:errors.invalidAmount") };
  const frac = s.split(".")[1] ?? "";
  if (frac.replace(/0+$/, "").length > asset.decimals) {
    return {
      ok: false,
      error: asset.decimals === 0 ? i18n.t("bridge:errors.wholeXrge") : i18n.t("bridge:errors.tooManyDecimals", { symbol: asset.label, decimals: asset.decimals }),
    };
  }
  // Trailing zeros past the precision are harmless ("1.50" XRGE is not whole, "2.0" is).
  const trimmed = frac.length > asset.decimals ? s.slice(0, s.length - (frac.length - asset.decimals)).replace(/\.$/, "") : s;
  let v: bigint;
  try {
    v = toBaseUnits(trimmed, asset.decimals);
  } catch {
    return { ok: false, error: i18n.t("bridge:errors.invalidAmount") };
  }
  if (v <= 0n) return { ok: false, error: i18n.t("bridge:errors.invalidAmount") };
  return { ok: true, value: v };
}

export interface DepositAmount {
  /** What the Base transaction moves: wei for ETH/XRGE, 6-dp units for USDC. */
  baseUnits: bigint;
  /** What arrives on RougeChain, in L1 raw units (qETH/qUSDC units, whole XRGE). */
  l1Units: bigint;
}

/** Deposit amount (Base → RougeChain) for ETH / USDC / XRGE. */
export function parseDepositAmount(asset: BridgeAsset, input: string): Parsed<DepositAmount> {
  if (isAddressAsset(asset)) return { ok: false, error: i18n.t("bridge:errors.invalidAmount") };
  const r = units(input, assetDef(asset));
  if (!r.ok) return r;
  if (asset === "ETH") return { ok: true, value: { baseUnits: r.value * WEI_PER_QETH_UNIT, l1Units: r.value } };
  if (asset === "XRGE") return { ok: true, value: { baseUnits: r.value * WEI_PER_XRGE, l1Units: r.value } };
  return { ok: true, value: { baseUnits: r.value, l1Units: r.value } };
}

/** Withdrawal amount (RougeChain → Base/Bitcoin) in the raw units signed into the payload. */
export function parseWithdrawAmount(asset: BridgeAsset, input: string): Parsed<number> {
  const r = units(input, assetDef(asset));
  if (!r.ok) return r;
  const n = Number(r.value);
  if (!Number.isSafeInteger(n)) return { ok: false, error: i18n.t("bridge:errors.invalidAmount") };
  return { ok: true, value: n };
}

/** Raw L1 units → human string with the asset's decimals (no exponent notation). */
export function formatUnits(raw: bigint | number, decimals: number): string {
  const v = typeof raw === "bigint" ? raw : BigInt(Math.trunc(raw));
  if (decimals === 0) return v.toString();
  const neg = v < 0n;
  const abs = neg ? -v : v;
  const base = 10n ** BigInt(decimals);
  const frac = (abs % base).toString().padStart(decimals, "0").replace(/0+$/, "");
  return `${neg ? "-" : ""}${abs / base}${frac ? `.${frac}` : ""}`;
}

// ── Addresses ──────────────────────────────────────────────────────────────

/** Base (EVM) withdrawal address: 0x + 40 hex (0x optional, as apps/web); mixed case must be EIP-55. */
export function parseEvmAddress(input: string): Parsed<`0x${string}`> {
  const s = input.trim();
  const withPrefix = s.startsWith("0x") || s.startsWith("0X") ? `0x${s.slice(2)}` : `0x${s}`;
  const check = checkBaseAddress(withPrefix);
  if (check === "ok") return { ok: true, value: withPrefix as `0x${string}` };
  return { ok: false, error: check === "bad-checksum" ? i18n.t("bridge:errors.badChecksum") : i18n.t("bridge:errors.invalidEvmAddress") };
}

const BECH32_CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";

function bech32Polymod(values: number[]): number {
  const GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let chk = 1;
  for (const v of values) {
    const top = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) if ((top >>> i) & 1) chk ^= GEN[i];
  }
  return chk >>> 0;
}

/** Segwit address check (BIP-173 bech32 for v0, BIP-350 bech32m for v1+), with its checksum. */
function isValidSegwit(addr: string, hrp: string): boolean {
  if (addr !== addr.toLowerCase() && addr !== addr.toUpperCase()) return false;
  const a = addr.toLowerCase();
  if (!a.startsWith(`${hrp}1`) || a.length > 90) return false;
  const data: number[] = [];
  for (const c of a.slice(hrp.length + 1)) {
    const i = BECH32_CHARSET.indexOf(c);
    if (i < 0) return false;
    data.push(i);
  }
  if (data.length < 7) return false;
  const expand = [...hrp].map((c) => c.charCodeAt(0) >> 5).concat([0], [...hrp].map((c) => c.charCodeAt(0) & 31));
  const pm = bech32Polymod(expand.concat(data));
  const version = data[0];
  if (version > 16) return false;
  const expected = version === 0 ? 1 : 0x2bc830a3;
  if (pm !== expected) return false;
  // Program length: 6 checksum chars and 1 version char; 5-bit groups → bytes.
  const progBytes = Math.floor(((data.length - 7) * 5) / 8);
  if (progBytes < 2 || progBytes > 40) return false;
  if (version === 0 && progBytes !== 20 && progBytes !== 32) return false;
  return true;
}

/**
 * Bitcoin payout address for the bridge's Bitcoin network. apps/web only checks length ≥ 14; a
 * typo'd address here means BTC paid to nowhere, so this also checks the network prefix, the
 * base58 alphabet, and the bech32/bech32m checksum. Sent verbatim (never 0x-prefixed).
 */
export function parseBtcAddress(input: string, network: BtcNetwork): Parsed<string> {
  const s = input.trim();
  const bad = { ok: false as const, error: i18n.t("bridge:errors.invalidBtcAddress", { network: i18n.t(network === "mainnet" ? "bridge:networkWord.mainnet" : "bridge:networkWord.testnet") }) };
  if (s.length < 14) return bad;
  const hrp = network === "mainnet" ? "bc" : "tb";
  if (s.toLowerCase().startsWith(`${hrp}1`)) return isValidSegwit(s, hrp) ? { ok: true, value: s } : bad;
  const legacy = network === "mainnet" ? /^[13][1-9A-HJ-NP-Za-km-z]{25,34}$/ : /^[mn2][1-9A-HJ-NP-Za-km-z]{25,34}$/;
  return legacy.test(s) ? { ok: true, value: s } : bad;
}

const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

/** Byte length a base58 string decodes to, or null when it has a character outside the alphabet. */
function base58ByteLength(s: string): number | null {
  if (!s) return null;
  let n = 0n;
  for (const c of s) {
    const i = BASE58.indexOf(c);
    if (i < 0) return null;
    n = n * 58n + BigInt(i);
  }
  let bytes = 0;
  for (; n > 0n; n >>= 8n) bytes++;
  for (const c of s) {
    if (c !== "1") break;
    bytes++; // each leading '1' is a leading zero byte
  }
  return bytes;
}

/**
 * Solana payout address: base58 of exactly 32 bytes. Solana addresses have no checksum and are
 * case-sensitive, so this cannot catch every typo — the review step shows it in full. Sent
 * verbatim (never 0x-prefixed, never case-folded).
 */
export function parseSolAddress(input: string): Parsed<string> {
  const s = input.trim();
  if (s.length >= 32 && s.length <= 44 && base58ByteLength(s) === 32) return { ok: true, value: s };
  return { ok: false, error: i18n.t("bridge:errors.invalidSolAddress") };
}

/** A Solana transaction signature: base58 of exactly 64 bytes. */
export function normalizeSolSignature(input: string): string | null {
  const s = input.trim();
  return s.length >= 64 && s.length <= 90 && base58ByteLength(s) === 64 ? s : null;
}

/** A Base transaction hash (claim an existing deposit): 0x + 64 hex. */
export function isBaseTxHash(s: string): boolean {
  return /^0x[0-9a-fA-F]{64}$/.test(s.trim());
}

/** A Bitcoin txid (optionally 0x-prefixed, stripped like apps/web). */
export function normalizeBtcTxid(s: string): string | null {
  const t = s.trim().replace(/^0x/, "");
  return /^[0-9a-fA-F]{64}$/.test(t) ? t : null;
}
