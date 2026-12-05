/**
 * SOL ⇄ qSOL amounts and limits. 1 qSOL unit = 1 lamport (9 decimals). The Solana network fee of
 * a payout is paid by the withdrawer: the relayer sends `amount − fee`, where the fee is the
 * payout transaction's real fee, capped by the node's solMaxNetworkFeeLamports.
 */
import { formatUnits } from "./validate";

/** Node defaults (QV_BRIDGE_SOL_*), used only when GET /bridge/config omits a value. */
export const DEFAULT_SOL_MIN_DEPOSIT_LAMPORTS = 1_000_000;
export const DEFAULT_SOL_DEPOSIT_FEE_LAMPORTS = 10_000;
export const DEFAULT_SOL_MIN_WITHDRAW_LAMPORTS = 2_000_000;
export const DEFAULT_SOL_MAX_NETWORK_FEE_LAMPORTS = 100_000;
/** Solana's base fee for a one-signature transfer; what a payout normally costs. */
export const SOL_PAYOUT_EST_FEE_LAMPORTS = 5_000;

export interface SolLimits {
  minDepositLamports: number;
  depositFeeLamports: number;
  minWithdrawLamports: number;
  maxNetworkFeeLamports: number;
}

function nonNegativeInt(v: unknown): number | undefined {
  return typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : undefined;
}

/** Limits from GET /bridge/config when present, node defaults otherwise. */
export function solLimits(
  config?: { solMinDepositLamports?: unknown; solDepositFeeLamports?: unknown; solMinWithdrawLamports?: unknown; solMaxNetworkFeeLamports?: unknown } | null,
): SolLimits {
  return {
    minDepositLamports: nonNegativeInt(config?.solMinDepositLamports) ?? DEFAULT_SOL_MIN_DEPOSIT_LAMPORTS,
    depositFeeLamports: nonNegativeInt(config?.solDepositFeeLamports) ?? DEFAULT_SOL_DEPOSIT_FEE_LAMPORTS,
    minWithdrawLamports: nonNegativeInt(config?.solMinWithdrawLamports) ?? DEFAULT_SOL_MIN_WITHDRAW_LAMPORTS,
    maxNetworkFeeLamports: nonNegativeInt(config?.solMaxNetworkFeeLamports) ?? DEFAULT_SOL_MAX_NETWORK_FEE_LAMPORTS,
  };
}

/** Lamports → SOL string, exact, trailing zeros trimmed ("0.05", never "5e-2"). */
export function sol(lamports: number): string {
  return formatUnits(lamports, 9);
}

/** Estimated network fee of a payout, never above the node's cap. */
export function solPayoutFeeEstimate(limits: SolLimits): number {
  return Math.min(SOL_PAYOUT_EST_FEE_LAMPORTS, limits.maxNetworkFeeLamports);
}

/** What the destination receives for a withdrawal of `lamports` (never negative). */
export function solReceiveEstimate(lamports: number, limits: SolLimits): number {
  return Math.max(0, lamports - solPayoutFeeEstimate(limits));
}
