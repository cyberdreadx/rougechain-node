/**
 * What the shielded wallet must be told when a recovery phrase enters this installation
 * (core/shield-v2-wallet/UI_CONTRACT.md, obligation 1). The shielded code (worker, WebAssembly)
 * is loaded only when one of these is called.
 *
 * - `noteGeneratedPhrase`: called ONLY by "create new wallet", in the same action that generated
 *   the phrase. It makes the shielded state and records that no other copy exists, which is true
 *   at that moment and at no later one.
 * - `noteImportedPhrase`: called by every import path (typed phrase, backup file). An imported
 *   phrase never inherits that statement from an earlier, unconfirmed "create".
 *
 * Both are best effort: a failure leaves the safe default, the wait after a restore.
 */
import { getActiveNetwork } from "../lib/network";

export function noteGeneratedPhrase(mnemonic: string): void {
    // One wallet serves both networks here (the site has one origin per network), so the state is
    // made for both now: the statement is true for each of them at this moment only. The active
    // network goes first.
    const active = getActiveNetwork();
    const networks = active === "mainnet" ? ["mainnet", "testnet"] : ["testnet", "mainnet"];
    void import("@shield/host")
        .then(async (m) => {
            for (const network of networks) await m.makeStateForNewlyGeneratedPhrase(mnemonic, network);
        })
        .catch(() => {});
}

export function noteImportedPhrase(mnemonic: string | undefined): void {
    if (!mnemonic) return;
    void import("@shield/host").then((m) => m.forgetStatementForImportedPhrase(mnemonic)).catch(() => {});
}
