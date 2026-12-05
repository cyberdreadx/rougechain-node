/**
 * Client for the on-ramp session service (services/onramp). The site never talks to Coinbase
 * directly and never sees a key: it asks our service for a single-use Coinbase Onramp page URL
 * that can only deliver USDC on Base to the address given here.
 */
import type { NetworkType } from "@rougechain/core/network";
import { depositAddress, factoryRef, isEvmAddress, isRecipient, type FactoryRef } from "./deposit-address";

export const MIN_USD = 5;
export const MAX_USD = 2500;
export const PRESETS_USD = [25, 50, 100] as const;

/** Where a returned URL must point. Anything else is refused before the browser opens it. */
const PAY_ORIGIN = "https://pay.coinbase.com";

/**
 * `VITE_ONRAMP_ENABLED=true` shows the card panel on /buy. Mainnet only: Coinbase sells real
 * USDC, which has no meaning on a testnet build.
 */
export function onrampEnabled(network: NetworkType): boolean {
  return import.meta.env.VITE_ONRAMP_ENABLED === "true" && network === "mainnet";
}

export function onrampApi(): string {
  return (import.meta.env.VITE_ONRAMP_API || "https://api.rougechain.io/api/onramp").replace(/\/+$/, "");
}

/**
 * Deposit-address mode is on when the build names the deployed DepositForwarderFactory
 * (`VITE_ONRAMP_FACTORY`). The buyer's USDC then goes to their personal deposit address and is
 * bridged for them. Unset: USDC goes to the buyer's own Base address and they bridge it themselves.
 */
export function depositFactory(): FactoryRef | null {
  const factory = import.meta.env.VITE_ONRAMP_FACTORY;
  return isEvmAddress(factory) ? factoryRef(factory) : null;
}

export type UsdInput = { ok: true; value: number } | { ok: false; reason: "empty" | "format" | "min" | "max" };

/** A dollar amount typed by the buyer: digits with at most two decimals, within the limits. */
export function parseUsdInput(input: string): UsdInput {
  const s = input.trim();
  if (!s) return { ok: false, reason: "empty" };
  if (!/^\d{1,5}(\.\d{1,2})?$/.test(s)) return { ok: false, reason: "format" };
  const n = Number(s);
  if (n < MIN_USD) return { ok: false, reason: "min" };
  if (n > MAX_USD) return { ok: false, reason: "max" };
  return { ok: true, value: n };
}

export type SessionError = "rate_limited" | "provider" | "network" | "rejected" | "mismatch";
export type SessionResult = { ok: true; url: string; depositAddress?: string } | { ok: false; error: SessionError };

const same = (a: unknown, b: string) => typeof a === "string" && a.toLowerCase() === b.toLowerCase();

/**
 * Deposit-address mode. The service's answer is accepted only if its deposit address, factory and
 * implementation are exactly the ones this page derives itself.
 */
export async function requestDepositSession(ref: FactoryRef, recipient: string, refundTo: string, amountUsd: number, fetchImpl: typeof fetch = fetch): Promise<SessionResult> {
  if (!isRecipient(recipient) || !isEvmAddress(refundTo)) return { ok: false, error: "rejected" };
  const expected = depositAddress(ref, recipient, refundTo);
  const res = await post({ recipient, refundTo: refundTo.toLowerCase(), amountUsd: amountUsd.toFixed(2) }, fetchImpl);
  if (!res.ok) return res;
  const b = res.body;
  if (!same(b.depositAddress, expected) || !same(b.factory, ref.factory) || !same(b.implementation, ref.implementation)) return { ok: false, error: "mismatch" };
  return { ok: true, url: res.url, depositAddress: expected };
}

/** Direct mode: USDC is delivered to `address`, the buyer's own Base address. */
export async function requestOnrampUrl(address: string, amountUsd: number, fetchImpl: typeof fetch = fetch): Promise<SessionResult> {
  const res = await post({ address, amountUsd: amountUsd.toFixed(2) }, fetchImpl);
  return res.ok ? { ok: true, url: res.url } : res;
}

async function post(payload: Record<string, string>, fetchImpl: typeof fetch): Promise<{ ok: true; url: string; body: Record<string, unknown> } | { ok: false; error: SessionError }> {
  let res: Response;
  try {
    res = await fetchImpl(`${onrampApi()}/session`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
  } catch {
    return { ok: false, error: "network" };
  }
  if (res.status === 429) return { ok: false, error: "rate_limited" };
  if (res.status >= 500) return { ok: false, error: "provider" };
  if (!res.ok) return { ok: false, error: "rejected" };
  let body: Record<string, unknown>;
  try {
    body = (await res.json()) as Record<string, unknown>;
  } catch {
    return { ok: false, error: "provider" };
  }
  const url = body?.url;
  if (typeof url !== "string") return { ok: false, error: "provider" };
  try {
    if (new URL(url).origin !== PAY_ORIGIN) return { ok: false, error: "provider" };
  } catch {
    return { ok: false, error: "provider" };
  }
  return { ok: true, url, body };
}
