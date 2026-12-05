#!/usr/bin/env npx tsx
/**
 * Generate the seed phrase for the Solana bridge relayer.
 *
 * ⚠  RUN IN A DIRECT SSH TERMINAL — it prints a SEED PHRASE. Whoever holds it controls the
 *    custody (hot) wallet and every deposit address until it is swept. Back it up offline.
 *
 * The relayer takes this phrase as BRIDGE_SOL_HD_MNEMONIC and derives m/44'/501'/n'/0' — the same
 * path Phantom and Solflare use, so the phrase can be opened in those wallets for recovery:
 *   account 0      the custody wallet payouts are sent from (set the daemon's QV_BRIDGE_SOL_CUSTODY to it)
 *   account i + 1  deposit address i
 *
 * Usage: npm run sol:genhd
 */
import { generateMnemonic, mnemonicToSeedSync } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english.js";
import { deriveSolKey, depositAccount, CUSTODY_ACCOUNT } from "./sol-relayer-core";

const mnemonic = generateMnemonic(wordlist, 128); // 12 words
const seed = mnemonicToSeedSync(mnemonic);

console.log("");
console.log("  RougeChain Solana bridge — relayer wallet");
console.log("  ──────────────────────────────────────────");
console.log("  derivation    : m/44'/501'/n'/0'  (Phantom / Solflare)");
console.log("");
console.log(`  SEED PHRASE   : ${mnemonic}`);
console.log("                  → set relayer env  BRIDGE_SOL_HD_MNEMONIC  to this. BACK UP OFFLINE.");
console.log("");
console.log(`  custody       : ${deriveSolKey(seed, CUSTODY_ACCOUNT).address}`);
console.log("                  → set daemon env  QV_BRIDGE_SOL_CUSTODY  to this address.");
console.log(`  first deposit addresses (sanity): ${deriveSolKey(seed, depositAccount(0)).address}, ${deriveSolKey(seed, depositAccount(1)).address}, …`);
console.log("");
console.log("  ⚠  Never paste the seed phrase into chat, a ticket or a commit.");
console.log("");
