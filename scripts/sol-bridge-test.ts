#!/usr/bin/env npx tsx
/**
 * DEVNET / TESTNET ONLY: the USER's side of a SOL ⇄ qSOL round trip, scripted. It plays a wallet:
 * a throwaway RougeChain key (the frontend's exact ML-DSA signing, so the daemon accepts it like a
 * real wallet) and a throwaway Solana devnet key. It refuses to run against Solana mainnet or a
 * RougeChain mainnet node.
 *
 * MODE=info       print the test wallet's RougeChain address and Solana address
 * MODE=faucet     request testnet XRGE (needed for the 0.1 XRGE withdrawal fee)
 * MODE=airdrop    ask Solana devnet for test SOL          (AMOUNT_LAMPORTS, default 1 SOL)
 * MODE=address    get this wallet's SOL deposit address from the daemon
 * MODE=deposit    send test SOL to that deposit address    (AMOUNT_LAMPORTS)
 * MODE=claim      ask the daemon to credit a deposit now   (SIGNATURE)
 * MODE=balance    show qSOL / XRGE on RougeChain and SOL on devnet
 * MODE=withdraw   sign + submit a qSOL bridge_withdraw     (AMOUNT_LAMPORTS; PAYOUT_ADDR, default
 *                 this wallet's own Solana address)
 *
 * Env: CORE_API_URL (default http://localhost:5101), SOL_TEST_WALLET_FILE, SOL_TEST_RPC
 *      (default https://api.devnet.solana.com)
 */
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { ed25519 } from "@noble/curves/ed25519.js";
import { base58 } from "@scure/base";
import { randomBytes } from "crypto";
import { readFileSync, writeFileSync, existsSync, chmodSync } from "fs";
import { serializePayload, generateNonce, type TransactionPayload } from "../apps/web/src/lib/pqc-signer";
import { pubkeyToAddress } from "../apps/web/src/lib/address";
import { buildTransfer, isValidAddress, type SolKey } from "./sol-relayer-core";

const API = (process.env.CORE_API_URL || "http://localhost:5101").replace(/\/$/, "");
const RPC = (process.env.SOL_TEST_RPC || "https://api.devnet.solana.com").replace(/\/$/, "");
const KEY_FILE = process.env.SOL_TEST_WALLET_FILE || ".sol-bridge-test-wallet.json";
const MODE = process.env.MODE || "info";
const AMOUNT = BigInt(process.env.AMOUNT_LAMPORTS || "1000000000");
const toHex = (b: Uint8Array) => Buffer.from(b).toString("hex");
// Genesis hashes of the clusters this tool may touch (devnet, testnet). Never mainnet.
const ALLOWED_GENESIS = ["EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG", "4uhcVJyU9pJkvQyS88uRDiswHXSCkY3zQawwpjk2NsNY"];

type Wallet = { publicKey: string; privateKey: string; solSecret: string };
let wallet: Wallet;
if (existsSync(KEY_FILE)) {
  wallet = JSON.parse(readFileSync(KEY_FILE, "utf8"));
} else {
  const kp = ml_dsa65.keygen();
  wallet = { publicKey: toHex(kp.publicKey), privateKey: toHex(kp.secretKey), solSecret: toHex(randomBytes(32)) };
  writeFileSync(KEY_FILE, JSON.stringify(wallet), { mode: 0o600 });
  try { chmodSync(KEY_FILE, 0o600); } catch {}
  console.error(`[wallet] generated new throwaway test wallet → ${KEY_FILE}`);
}
const solSecret = Uint8Array.from(Buffer.from(wallet.solSecret, "hex"));
const solKey: SolKey = { secret: solSecret, address: base58.encode(ed25519.getPublicKey(solSecret)) };

async function rpc<T>(method: string, params: unknown[]): Promise<T> {
  const r = await fetch(RPC, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const d = (await r.json()) as { result?: T; error?: { message?: string } };
  if (d.error) throw new Error(`${method}: ${d.error.message}`);
  return d.result as T;
}
/**
 * Sign a payload the way the wallet does (sorted-key JSON, ML-DSA-65), for the chain id the NODE
 * reports — so the tool works against any test network — and never for RougeChain mainnet.
 */
async function sign(fields: Record<string, unknown>) {
  const stats = (await (await fetch(`${API}/api/stats`)).json()) as { chain_id?: string };
  const chainId = stats.chain_id || "";
  if (!chainId || chainId.includes("mainnet")) throw new Error(`node chain id "${chainId}" — this tool is for test networks only`);
  const payload = { ...fields, from: wallet.publicKey, timestamp: Date.now(), nonce: generateNonce(), chainId } as unknown as TransactionPayload;
  const signature = toHex(ml_dsa65.sign(serializePayload(payload), Uint8Array.from(Buffer.from(wallet.privateKey, "hex"))));
  return { payload, signature, public_key: wallet.publicKey };
}
async function assertNotMainnet() {
  const genesis = await rpc<string>("getGenesisHash", []);
  if (!ALLOWED_GENESIS.includes(genesis)) throw new Error(`${RPC} is not Solana devnet or testnet — this tool never touches mainnet`);
}
async function post(path: string, body: unknown) {
  const r = await fetch(`${API}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return { status: r.status, text: await r.text() };
}
async function depositAddress(rougeAddress: string): Promise<string> {
  const r = await post("/api/bridge/sol/deposit-address", { recipient: rougeAddress });
  const d = JSON.parse(r.text) as { success?: boolean; address?: string; error?: string };
  if (!d.success || !d.address) throw new Error(`no deposit address: ${d.error || r.text}`);
  return d.address;
}

async function main() {
  const address = await pubkeyToAddress(wallet.publicKey);
  console.log("rougechain:", address);
  console.log("solana    :", solKey.address);

  if (MODE === "faucet") {
    const r = await post("/api/v2/faucet", await sign({ type: "faucet" }));
    console.log("faucet:", r.status, r.text);
  } else if (MODE === "airdrop") {
    await assertNotMainnet();
    console.log("airdrop:", await rpc<string>("requestAirdrop", [solKey.address, Number(AMOUNT)]));
  } else if (MODE === "address") {
    console.log("deposit address:", await depositAddress(address));
  } else if (MODE === "deposit") {
    await assertNotMainnet();
    const to = await depositAddress(address);
    const { blockhash } = (await rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "finalized" }])).value;
    const t = buildTransfer({ from: solKey, to, lamports: AMOUNT, recentBlockhash: blockhash });
    await rpc<string>("sendTransaction", [t.rawBase64, { encoding: "base64", preflightCommitment: "finalized", maxRetries: 5 }]);
    console.log(`deposit ${AMOUNT} lamports → ${to}: ${t.signature}`);
  } else if (MODE === "claim") {
    const r = await post("/api/bridge/sol/claim", { signature: process.env.SIGNATURE || "" });
    console.log("claim:", r.status, r.text);
  } else if (MODE === "balance") {
    for (const path of [`/api/balance/${wallet.publicKey}`, `/api/balance/${wallet.publicKey}/qSOL`]) {
      const r = await fetch(`${API}${path}`);
      console.log(path.endsWith("qSOL") ? "qSOL:" : "XRGE:", (await r.text()).slice(0, 200));
    }
    console.log("devnet SOL (lamports):", (await rpc<{ value: number }>("getBalance", [solKey.address, { commitment: "finalized" }])).value);
  } else if (MODE === "withdraw") {
    const payout = process.env.PAYOUT_ADDR || solKey.address;
    if (!isValidAddress(payout)) throw new Error("PAYOUT_ADDR is not a Solana address");
    const lamports = Number(AMOUNT);
    // The Solana address is signed verbatim (no 0x prefix, case preserved).
    const signed = await sign({ type: "bridge_withdraw", amount: lamports, fee: 0.1, tokenSymbol: "qSOL", evmAddress: payout });
    const r = await post("/api/bridge/withdraw", {
      fromPublicKey: wallet.publicKey,
      amountUnits: lamports,
      evmAddress: payout,
      fee: 0.1,
      signature: signed.signature,
      payload: signed.payload,
    });
    console.log(`withdraw ${lamports} lamports → ${payout}:`, r.status, r.text);
  }
}
main().catch((e) => { console.error("ERROR:", e.message || e); process.exit(1); });
