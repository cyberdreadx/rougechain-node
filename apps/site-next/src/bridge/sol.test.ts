import { describe, expect, it } from "vitest";
import { sol, solLimits, solPayoutFeeEstimate, solReceiveEstimate } from "./sol";

describe("SOL limits and fee display", () => {
  it("uses the node's values, and its defaults when the config omits or garbles them", () => {
    expect(solLimits(null)).toEqual({ minDepositLamports: 1_000_000, depositFeeLamports: 10_000, minWithdrawLamports: 2_000_000, maxNetworkFeeLamports: 100_000 });
    expect(solLimits({ solMinWithdrawLamports: 5_000_000, solDepositFeeLamports: 0, solMaxNetworkFeeLamports: "x", solMinDepositLamports: -1 })).toEqual({
      minDepositLamports: 1_000_000,
      depositFeeLamports: 0,
      minWithdrawLamports: 5_000_000,
      maxNetworkFeeLamports: 100_000,
    });
  });

  it("the withdrawer pays the payout's network fee; the estimate never exceeds the node's cap", () => {
    const l = solLimits(null);
    expect(solPayoutFeeEstimate(l)).toBe(5_000);
    expect(solReceiveEstimate(50_000_000, l)).toBe(49_995_000); // what the devnet rehearsal paid
    expect(solPayoutFeeEstimate({ ...l, maxNetworkFeeLamports: 3_000 })).toBe(3_000);
    expect(solReceiveEstimate(1_000, l)).toBe(0);
  });

  it("formats lamports exactly", () => {
    expect(sol(49_995_000)).toBe("0.049995");
    expect(sol(1)).toBe("0.000000001");
    expect(sol(2_000_000_000)).toBe("2");
  });
});
