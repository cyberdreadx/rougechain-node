#!/usr/bin/env node
/**
 * RougeChain MCP Server
 *
 * Exposes RougeChain blockchain operations as MCP tools for AI agents.
 * The first post-quantum, AI-agent-native programmable blockchain.
 *
 * READ tools work with no configuration.
 * WRITE tools (transfer, swap, mint, post, …) sign transactions with ML-DSA-65
 * and are only registered when a wallet is provided via env:
 *
 *   ROUGECHAIN_MNEMONIC="word1 word2 … word24"      (preferred — BIP-39 seed)
 *     …or…
 *   ROUGECHAIN_PRIVATE_KEY=<hex>  ROUGECHAIN_PUBLIC_KEY=<hex>
 *
 * Usage:
 *   ROUGECHAIN_URL=https://api.rougechain.io npx @rougechain/mcp-server            # read-only
 *   ROUGECHAIN_MNEMONIC="…" npx @rougechain/mcp-server                              # read + write
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { readFileSync } from "node:fs";
import { z } from "zod";
import { RougeChain, Wallet } from "@rougechain/sdk";
import type { WalletKeys } from "@rougechain/sdk";
import {
  CONTRACT_DEPLOY_FEE_XRGE,
  CONTRACT_MAX_GAS,
  contractCallFee,
  createSignedContractCall,
  describeAttach,
  maxTotalXrge,
  normalizeAttach,
  type ContractAttach,
  createSignedContractPublish,
  normAddr,
  suggestGasLimit,
} from "./contracts.js";

/** Optional payment for a payable contract call (tool input). */
const attachSchema = z
  .object({
    symbol: z.string().describe('"XRGE" or a token symbol'),
    amount_xrge: z
      .string()
      .optional()
      .describe('XRGE only: decimal XRGE as a string, e.g. "0.5" (converted exactly to quanta; max 9 decimals)'),
    amount: z
      .union([z.number().int(), z.string()])
      .optional()
      .describe("Tokens only: positive integer amount in RAW token units (no decimals applied)"),
  })
  .optional()
  .describe(
    "Pay the contract with this call (payable calls). XRGE: {symbol:'XRGE', amount_xrge:'0.5'}. " +
      "Token: {symbol:'GOLD', amount: 25} (raw units). The payment moves to the contract ONLY if the call succeeds; " +
      "if it fails or traps, it stays with the caller (the gas fee is still charged)."
  );

// ─── Configuration ────────────────────────────────────────────────────────────

// NOTE: this must be the API host (api.rougechain.io), NOT the frontend host
// (rougechain.io), which serves the SPA index.html for every /api/* path.
const BASE_URL = process.env.ROUGECHAIN_URL || "https://api.rougechain.io";
const API = `${BASE_URL}/api`;
const API_KEY = process.env.ROUGECHAIN_API_KEY || "";
/** Network the signing wallet signs for; checked against the node before the first signature. */
const CHAIN_ID = process.env.ROUGECHAIN_CHAIN_ID?.trim() || undefined;

// ─── HTTP helpers (read side) ──────────────────────────────────────────────────

const headers: Record<string, string> = {
  "Content-Type": "application/json",
  ...(API_KEY ? { "X-API-Key": API_KEY } : {}),
};

async function apiGet(path: string): Promise<unknown> {
  const res = await fetch(`${API}${path}`, { headers });
  return res.json();
}

/** POST that keeps the node's JSON body on 4xx (the node explains refusals there). */
async function postJson(path: string, body: unknown): Promise<Record<string, unknown>> {
  let res: Response;
  try {
    res = await fetch(`${API}${path}`, { method: "POST", headers, body: JSON.stringify(body) });
  } catch (e) {
    return { success: false, error: e instanceof Error ? e.message : String(e) };
  }
  return readJson(res, `POST ${path}`);
}

/** GET that tolerates non-JSON / error bodies. */
async function getJson(path: string): Promise<Record<string, unknown>> {
  let res: Response;
  try {
    res = await fetch(`${API}${path}`, { headers });
  } catch (e) {
    return { success: false, error: e instanceof Error ? e.message : String(e) };
  }
  return readJson(res, `GET ${path}`);
}

async function readJson(res: Response, what: string): Promise<Record<string, unknown>> {
  const text = await res.text().catch(() => "");
  let data: unknown = null;
  try { data = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  if (data && typeof data === "object" && !Array.isArray(data)) {
    const d = data as Record<string, unknown>;
    if (!res.ok && d.success === undefined) d.success = false;
    if (!res.ok && !d.error) d.error = `${what} failed: ${res.status}`;
    return d;
  }
  if (res.ok) return { success: true, data };
  return { success: false, error: `${what} failed: ${res.status} ${res.statusText} ${text}`.trim() };
}

// ─── SDK client (write side) ────────────────────────────────────────────────────
// The SDK owns all ML-DSA-65 signing + transaction serialization; the MCP server
// never re-implements crypto. `rc` points at the same API base as the read helpers.

const rc = new RougeChain(API, { ...(API_KEY ? { apiKey: API_KEY } : {}), ...(CHAIN_ID ? { chainId: CHAIN_ID } : {}) });

/**
 * Load a signing wallet from the environment, if one was provided.
 * Returns null when the server should run read-only.
 */
function loadWallet(): Wallet | null {
  const mnemonic = process.env.ROUGECHAIN_MNEMONIC?.trim();
  const priv = process.env.ROUGECHAIN_PRIVATE_KEY?.trim();
  const pub = process.env.ROUGECHAIN_PUBLIC_KEY?.trim();
  try {
    if (mnemonic) return Wallet.fromMnemonic(mnemonic);
    if (priv && pub) return Wallet.fromKeys(pub, priv);
  } catch (e) {
    console.error(
      "[rougechain-mcp] Failed to load wallet from env — write tools disabled:",
      e instanceof Error ? e.message : e
    );
    return null;
  }
  return null;
}

const wallet = loadWallet();
const signer: WalletKeys | null = wallet;

// Uniform JSON text result + error envelope so a failed tx never crashes the tool.
function ok(data: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] };
}
function fail(message: string) {
  return {
    isError: true,
    content: [{ type: "text" as const, text: JSON.stringify({ success: false, error: message }, null, 2) }],
  };
}

// ─── MCP Server ───────────────────────────────────────────────────────────────

const server = new McpServer({
  name: "rougechain",
  version: "1.5.0",
});

// ══════════════════════════════════════════════════════════════════════════════
// TOOLS — actions that AI agents can perform on RougeChain
// ══════════════════════════════════════════════════════════════════════════════

// ── Chain Info ────────────────────────────────────────────────────────────────

server.tool(
  "get_chain_stats",
  "Get RougeChain network statistics: block height, peer count, validator count, total supply",
  {},
  async () => {
    const data = await apiGet("/stats");
    return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
  }
);

server.tool(
  "get_block",
  "Get a block by height from the RougeChain blockchain",
  { height: z.number().describe("Block height to retrieve") },
  async ({ height }) => {
    const data = await apiGet(`/block/${height}`);
    return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
  }
);

server.tool(
  "get_latest_blocks",
  "Get the most recent blocks from the chain",
  { limit: z.number().optional().default(10).describe("Number of blocks to return (max 100)") },
  async ({ limit }) => {
    const data = await apiGet(`/blocks?limit=${limit}`);
    return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
  }
);

// ── Wallet & Balance ─────────────────────────────────────────────────────────

server.tool(
  "get_balance",
  "Check XRGE or token balance for a wallet address or public key",
  {
    address: z.string().describe("Wallet address (rouge1...) or public key hex"),
    token: z.string().optional().describe("Token symbol (omit for XRGE native balance)"),
  },
  async ({ address, token }) => {
    const path = token
      ? `/balance/${address}/${token}`
      : `/balance/${address}`;
    const data = await apiGet(path);
    return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
  }
);

server.tool(
  "get_transaction",
  "Look up a specific transaction by hash",
  { hash: z.string().describe("Transaction hash") },
  async ({ hash }) => {
    const data = await apiGet(`/tx/${hash}`);
    return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
  }
);

// ── Token Operations ─────────────────────────────────────────────────────────

server.tool(
  "list_tokens",
  "List all custom tokens on RougeChain with their metadata",
  {},
  async () => {
    const data = await apiGet("/tokens");
    return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
  }
);

server.tool(
  "get_token",
  "Get detailed metadata for a specific token by symbol",
  { symbol: z.string().describe("Token symbol (e.g. ROUGE)") },
  async ({ symbol }) => {
    const data = await apiGet(`/token/${symbol}/metadata`);
    return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
  }
);

server.tool(
  "get_token_holders",
  "Get the top holders of a specific token",
  { symbol: z.string().describe("Token symbol") },
  async ({ symbol }) => {
    const data = await apiGet(`/token/${symbol}/holders`);
    return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
  }
);

// ── DeFi / AMM ───────────────────────────────────────────────────────────────

server.tool(
  "list_pools",
  "List all liquidity pools on RougeChain DEX",
  {},
  async () => {
    const data = await apiGet("/pools");
    return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
  }
);

server.tool(
  "get_swap_quote",
  "Get a swap quote from the AMM (price, slippage, route)",
  {
    from: z.string().describe("Source token symbol"),
    to: z.string().describe("Destination token symbol"),
    amount: z.number().describe("Amount of source token to swap"),
  },
  async ({ from, to, amount }) => {
    const data = await postJson("/swap/quote", {
      token_in: from,
      token_out: to,
      amount_in: amount,
    });
    return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
  }
);

// ── NFTs ──────────────────────────────────────────────────────────────────────

server.tool(
  "list_nft_collections",
  "List all NFT collections on RougeChain",
  {},
  async () => {
    const data = await apiGet("/nft/collections");
    return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
  }
);

server.tool(
  "get_nft_collection",
  "Get details and tokens for an NFT collection",
  { symbol: z.string().describe("Collection symbol") },
  async ({ symbol }) => {
    const data = await apiGet(`/nft/collection/${symbol}`);
    return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
  }
);

// ── Validators & Staking ─────────────────────────────────────────────────────

server.tool(
  "list_validators",
  "List all validators on the RougeChain network with their stake and status",
  {},
  async () => {
    const data = await apiGet("/validators");
    return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
  }
);

// ── WASM Smart Contracts ─────────────────────────────────────────────────────

server.tool(
  "list_contracts",
  "List all deployed WASM smart contracts on RougeChain",
  {},
  async () => {
    const data = await apiGet("/contracts");
    return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
  }
);

server.tool(
  "get_contract",
  "Get metadata for a deployed smart contract",
  { address: z.string().describe("Contract address (hex)") },
  async ({ address }) => {
    const data = await apiGet(`/contract/${address}`);
    return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
  }
);

server.tool(
  "get_contract_state",
  "Read contract storage. Omit key to dump all state; provide key for single-value lookup.",
  {
    address: z.string().describe("Contract address"),
    key: z.string().optional().describe("Storage key (hex or string). Omit to dump all state."),
  },
  async ({ address, key }) => {
    const path = key
      ? `/contract/${address}/state?key=${encodeURIComponent(key)}`
      : `/contract/${address}/state`;
    const data = await apiGet(path);
    return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
  }
);

server.tool(
  "get_contract_events",
  "Get stored events emitted by a smart contract, newest first. Page with `before` (block height); " +
    "pass `tx` to get only the events of one transaction.",
  {
    address: z.string().describe("Contract address"),
    limit: z.number().int().min(1).max(1000).optional().default(50).describe("Max events to return (1-1000)"),
    before: z.number().int().optional().describe("Only events from blocks below this height (older page)"),
    tx: z.string().optional().describe("Only events emitted by this transaction hash"),
  },
  async ({ address, limit, before, tx }) => {
    const params = new URLSearchParams({ limit: String(limit) });
    if (before !== undefined) params.set("before", String(before));
    if (tx) params.set("tx", tx);
    const data = await apiGet(`/contract/${encodeURIComponent(normAddr(address))}/events?${params}`);
    return ok(data);
  }
);

server.tool(
  "query_contract",
  "Call a contract method read-only: a free dry run against live state. Nothing is signed, " +
    "charged or committed. Returns { success, returnData, gasUsed, events, error }. " +
    "Use this for view methods and to preview a state-changing call before execute_contract. " +
    "Pass attach to preview a paid (payable) call as the caller.",
  {
    address: z.string().describe("Contract address (hex)"),
    method: z.string().describe("Method name"),
    args: z.unknown().optional().describe("JSON arguments for the method (default {})"),
    caller: z
      .string()
      .optional()
      .describe("Public key the contract sees as the caller (defaults to the configured wallet, if any)"),
    attach: attachSchema,
  },
  async ({ address, method, args, caller, attach }) => {
    const body: Record<string, unknown> = { method, args: args ?? {} };
    const who = caller ?? signer?.publicKey;
    if (who) body.caller = who;
    if (attach) {
      let a: ContractAttach;
      try {
        a = normalizeAttach(attach);
        if (!who) throw new Error("previewing an attached payment needs a caller (pass caller or configure a wallet)");
      } catch (e) {
        return ok({ success: false, error: e instanceof Error ? e.message : String(e) });
      }
      body.attach = a;
      return ok({ ...(await postJson(`/contract/${encodeURIComponent(normAddr(address))}/query`, body)), attach: a, payment: describeAttach(a) });
    }
    return ok(await postJson(`/contract/${encodeURIComponent(normAddr(address))}/query`, body));
  }
);

server.tool(
  "get_tx_receipt",
  "Get the receipt of an included transaction: status is \"Success\" or {\"Failed\": \"<error>\"} " +
    "(a contract call that reverted in its block is included, charged, and reported Failed). " +
    "Returns 404-style { success: false } while the tx is still pending.",
  { hash: z.string().describe("Transaction hash / txId") },
  async ({ hash }) => ok(await getJson(`/tx/${encodeURIComponent(hash)}/receipt`))
);

// ── Governance ───────────────────────────────────────────────────────────────

server.tool(
  "list_proposals",
  "List governance proposals on RougeChain",
  {},
  async () => {
    const data = await apiGet("/governance/proposals");
    return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
  }
);

// ── Fee Info ──────────────────────────────────────────────────────────────────

server.tool(
  "get_fee_info",
  "Get current EIP-1559 dynamic fee information (base fee, priority fee, burned fees)",
  {},
  async () => {
    const data = await apiGet("/fee-info");
    return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
  }
);

// ── Name Service ─────────────────────────────────────────────────────────────

server.tool(
  "resolve_name",
  "Resolve a mail name (e.g. 'alice') to the wallet's public keys and encryption key. Names are registered as alice@rouge.quant or alice@qwalla.mail",
  { name: z.string().describe("Name to resolve (e.g. 'alice', without the @domain)") },
  async ({ name }) => {
    const data = await apiGet(`/names/resolve/${encodeURIComponent(name.toLowerCase())}`);
    return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
  }
);

server.tool(
  "reverse_lookup_name",
  "Look up the registered mail name for a wallet ID or public key",
  { walletId: z.string().describe("Wallet ID or public key hex") },
  async ({ walletId }) => {
    const data = await apiGet(`/names/reverse/${encodeURIComponent(walletId)}`);
    return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
  }
);

server.tool(
  "list_messenger_wallets",
  "List all registered messenger wallets with their display names and encryption keys",
  {},
  async () => {
    const data = await apiGet("/messenger/wallets");
    return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
  }
);

// ── Social ───────────────────────────────────────────────────────────────────

server.tool(
  "get_global_timeline",
  "Get the global social timeline — all posts, newest first",
  {
    limit: z.number().optional().default(50).describe("Max posts to return"),
    offset: z.number().optional().default(0).describe("Offset for pagination"),
  },
  async ({ limit, offset }) => {
    const data = await apiGet(`/social/timeline?limit=${limit}&offset=${offset}`);
    return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
  }
);

server.tool(
  "get_post",
  "Get a single social post by ID with engagement stats",
  {
    postId: z.string().describe("Post ID (UUID)"),
    viewer: z.string().optional().describe("Viewer public key to check liked/reposted state"),
  },
  async ({ postId, viewer }) => {
    const q = viewer ? `?viewer=${encodeURIComponent(viewer)}` : "";
    const data = await apiGet(`/social/post/${encodeURIComponent(postId)}${q}`);
    return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
  }
);

server.tool(
  "get_user_posts",
  "Get posts by a specific user",
  {
    pubkey: z.string().describe("User's public key"),
    limit: z.number().optional().default(50).describe("Max posts to return"),
  },
  async ({ pubkey, limit }) => {
    const data = await apiGet(`/social/user/${encodeURIComponent(pubkey)}/posts?limit=${limit}`);
    return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
  }
);

server.tool(
  "get_post_replies",
  "Get threaded replies to a post",
  {
    postId: z.string().describe("Parent post ID"),
    limit: z.number().optional().default(50).describe("Max replies to return"),
  },
  async ({ postId, limit }) => {
    const data = await apiGet(`/social/post/${encodeURIComponent(postId)}/replies?limit=${limit}`);
    return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
  }
);

server.tool(
  "get_track_stats",
  "Get social stats for a music track (plays, likes, comments)",
  {
    trackId: z.string().describe("Track/NFT token ID"),
    viewer: z.string().optional().describe("Viewer public key to check liked state"),
  },
  async ({ trackId, viewer }) => {
    const q = viewer ? `?viewer=${encodeURIComponent(viewer)}` : "";
    const data = await apiGet(`/social/track/${encodeURIComponent(trackId)}/stats${q}`);
    return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
  }
);

server.tool(
  "get_artist_stats",
  "Get social stats for an artist (followers, following count)",
  {
    pubkey: z.string().describe("Artist's public key"),
    viewer: z.string().optional().describe("Viewer public key to check follow state"),
  },
  async ({ pubkey, viewer }) => {
    const q = viewer ? `?viewer=${encodeURIComponent(viewer)}` : "";
    const data = await apiGet(`/social/artist/${encodeURIComponent(pubkey)}/stats${q}`);
    return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
  }
);

// ══════════════════════════════════════════════════════════════════════════════
// WALLET TOOLS — always available (no signer required)
// ══════════════════════════════════════════════════════════════════════════════

server.tool(
  "generate_wallet",
  "Generate a brand-new post-quantum (ML-DSA-65) wallet: 24-word BIP-39 mnemonic, " +
    "public key, and rouge1… address. The keys are NOT saved anywhere — copy the " +
    "mnemonic somewhere safe, then set ROUGECHAIN_MNEMONIC to enable transacting.",
  {},
  async () => {
    const w = Wallet.generate();
    return ok({
      mnemonic: w.mnemonic,
      publicKey: w.publicKey,
      address: await w.address(),
      warning:
        "Store the mnemonic securely and never share it. Anyone with it controls this wallet. " +
        "This server did not persist it.",
    });
  }
);

server.tool(
  "wallet_info",
  "Report the signing wallet this server is configured with (public key, address, " +
    "live balance) and whether write/transaction tools are enabled.",
  {},
  async () => {
    if (!signer) {
      return ok({
        signer_configured: false,
        write_tools_enabled: false,
        hint:
          "Set ROUGECHAIN_MNEMONIC (or ROUGECHAIN_PRIVATE_KEY + ROUGECHAIN_PUBLIC_KEY) " +
          "in the server env to enable transacting.",
      });
    }
    const address = await wallet!.address();
    let balance: unknown = undefined;
    try {
      balance = await rc.getBalance(signer.publicKey);
    } catch {
      /* balance is best-effort */
    }
    return ok({
      signer_configured: true,
      write_tools_enabled: true,
      publicKey: signer.publicKey,
      address,
      balance,
    });
  }
);

// ══════════════════════════════════════════════════════════════════════════════
// WRITE / TRANSACTION TOOLS — registered only when a signing wallet is configured.
// Every transaction is signed locally with ML-DSA-65 via @rougechain/sdk.
// ══════════════════════════════════════════════════════════════════════════════

/** Poll the receipt until the tx is included (or give up after `timeoutMs`). */
async function waitReceipt(txId: string, timeoutMs = 60_000, intervalMs = 1_500): Promise<unknown> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const r = await getJson(`/tx/${encodeURIComponent(txId)}/receipt`);
    if (r.receipt) return r.receipt;
    if (Date.now() + intervalMs > deadline) {
      return { pending: true, note: `not included within ${timeoutMs} ms; check get_tx_receipt later` };
    }
    await new Promise((res) => setTimeout(res, intervalMs));
  }
}

async function tx(fn: () => Promise<unknown>) {
  try {
    return ok(await fn());
  } catch (e) {
    return fail(e instanceof Error ? e.message : String(e));
  }
}

if (signer) {
  const w = signer;

  // ── Core transfers, staking, faucet ─────────────────────────────────────────

  server.tool(
    "send_transaction",
    "Send XRGE or a custom token from the configured wallet to another address.",
    {
      to: z.string().describe("Recipient address (rouge1…) or public key hex"),
      amount: z.number().positive().describe("Amount to send"),
      token: z.string().optional().describe("Token symbol (omit for native XRGE)"),
      fee: z.number().optional().describe("Network fee (default 1)"),
    },
    async ({ to, amount, token, fee }) =>
      tx(() => rc.transfer(w, { to, amount, token, fee })),
  );

  server.tool(
    "burn_tokens",
    "Permanently burn XRGE or a token from the configured wallet (sends to the burn address).",
    {
      amount: z.number().positive().describe("Amount to burn"),
      token: z.string().optional().describe("Token symbol (default XRGE)"),
      fee: z.number().optional().describe("Network fee (default 1)"),
    },
    async ({ amount, token, fee }) =>
      tx(() => rc.burn(w, amount, fee ?? 1, token ?? "XRGE")),
  );

  server.tool(
    "stake",
    "Stake XRGE from the configured wallet to become a validator / earn rewards. Minimum 10,000 XRGE, enforced on every stake call (tiers: 10k standard, 100k operator, 1M genesis). The staking wallet's own key becomes the validator identity.",
    {
      amount: z.number().positive().describe("Amount of XRGE to stake"),
      fee: z.number().optional().describe("Network fee (default 1)"),
    },
    async ({ amount, fee }) => tx(() => rc.stake(w, { amount, fee })),
  );

  server.tool(
    "unstake",
    "Unstake previously-staked XRGE back to the configured wallet.",
    {
      amount: z.number().positive().describe("Amount of XRGE to unstake"),
      fee: z.number().optional().describe("Network fee (default 1)"),
    },
    async ({ amount, fee }) => tx(() => rc.unstake(w, { amount, fee })),
  );

  server.tool(
    "request_faucet",
    "Request testnet XRGE from the faucet for the configured wallet (testnet only).",
    {},
    async () => tx(() => rc.faucet(w)),
  );

  // ── Token issuance & administration ──────────────────────────────────────────

  server.tool(
    "create_token",
    "Create a new custom token on RougeChain (the configured wallet becomes the creator; 100 XRGE fee). " +
      "Set mintable (and optionally maxSupply) to let the creator mint more later — only once the node's " +
      "TOKEN_MINTING upgrade is active (get_chain_stats → upgrade_schedule.token_minting); before that the node refuses it.",
    {
      name: z.string().describe("Human-readable token name"),
      symbol: z.string().describe("Ticker symbol, e.g. MYTOKEN"),
      totalSupply: z.number().int().positive().describe("Initial total supply (integer)"),
      image: z.string().optional().describe("Logo URL or data URI"),
      fee: z.number().optional().describe("Creation fee (default 100; the node always charges 100)"),
      mintable: z.boolean().optional().describe("Creator can mint more later (TOKEN_MINTING upgrade only)"),
      maxSupply: z.number().int().positive().optional()
        .describe("Optional cap on initial + minted supply; requires mintable, integer >= totalSupply"),
    },
    async ({ name, symbol, totalSupply, image, fee, mintable, maxSupply }) =>
      tx(() => rc.createToken(w, { name, symbol, totalSupply, image, fee, mintable, maxSupply })),
  );

  server.tool(
    "mint_tokens",
    "Mint additional supply of a mintable token (configured wallet must be the creator; signed mint_tokens, 1 XRGE fee; " +
      "initial + minted must stay within the token's max supply). Requires the node's TOKEN_MINTING upgrade.",
    {
      symbol: z.string().describe("Token symbol to mint"),
      amount: z.number().int().positive().describe("Amount to mint (positive integer)"),
      fee: z.number().optional().describe("Network fee (default 1; the node charges 1)"),
    },
    async ({ symbol, amount, fee }) =>
      tx(() => rc.mintTokens(w, { symbol, amount, fee })),
  );

  server.tool(
    "update_token_metadata",
    "Update the metadata (logo, description, links) of a token you created.",
    {
      symbol: z.string().describe("Token symbol"),
      image: z.string().optional().describe("Logo URL or data URI"),
      description: z.string().optional(),
      website: z.string().optional(),
      twitter: z.string().optional(),
      discord: z.string().optional(),
    },
    async ({ symbol, image, description, website, twitter, discord }) =>
      tx(() =>
        rc.updateTokenMetadata(w, { symbol, image, description, website, twitter, discord }),
      ),
  );

  server.tool(
    "claim_token_metadata",
    "Claim metadata authority for a token (creator verification).",
    { symbol: z.string().describe("Token symbol") },
    async ({ symbol }) => tx(() => rc.claimTokenMetadata(w, symbol)),
  );

  // ── DEX / AMM ────────────────────────────────────────────────────────────────

  server.tool(
    "swap",
    "Execute a token swap on the AMM DEX from the configured wallet. " +
      "Use get_swap_quote first to size min_amount_out for slippage protection.",
    {
      tokenIn: z.string().describe("Symbol of token to sell"),
      tokenOut: z.string().describe("Symbol of token to buy"),
      amountIn: z.number().positive().describe("Amount of tokenIn to sell"),
      minAmountOut: z.number().nonnegative().describe("Minimum acceptable tokenOut (slippage guard)"),
    },
    async ({ tokenIn, tokenOut, amountIn, minAmountOut }) =>
      tx(() => rc.dex.swap(w, { tokenIn, tokenOut, amountIn, minAmountOut })),
  );

  server.tool(
    "create_pool",
    "Create a new liquidity pool for a token pair with an initial deposit.",
    {
      tokenA: z.string().describe("First token symbol"),
      tokenB: z.string().describe("Second token symbol"),
      amountA: z.number().positive().describe("Initial amount of tokenA"),
      amountB: z.number().positive().describe("Initial amount of tokenB"),
    },
    async ({ tokenA, tokenB, amountA, amountB }) =>
      tx(() => rc.dex.createPool(w, { tokenA, tokenB, amountA, amountB })),
  );

  server.tool(
    "add_liquidity",
    "Add liquidity to an existing pool and receive LP tokens.",
    {
      poolId: z.string().describe("Pool ID"),
      amountA: z.number().positive().describe("Amount of tokenA to add"),
      amountB: z.number().positive().describe("Amount of tokenB to add"),
    },
    async ({ poolId, amountA, amountB }) =>
      tx(() => rc.dex.addLiquidity(w, { poolId, amountA, amountB })),
  );

  server.tool(
    "remove_liquidity",
    "Withdraw liquidity from a pool by burning LP tokens.",
    {
      poolId: z.string().describe("Pool ID"),
      lpAmount: z.number().positive().describe("Amount of LP tokens to burn"),
    },
    async ({ poolId, lpAmount }) =>
      tx(() => rc.dex.removeLiquidity(w, { poolId, lpAmount })),
  );

  // ── NFTs ──────────────────────────────────────────────────────────────────────

  server.tool(
    "nft_create_collection",
    "Create a new NFT collection (configured wallet becomes the owner/creator; 50 XRGE fee). " +
      "Set lockedArt for a locked edition: every mint is a copy of the collection image, any wallet may mint " +
      "until maxSupply, and what a minter sends as name, metadata or attributes is ignored. A locked edition " +
      "needs image as an inline data:image/… URI of at most 32768 bytes (the whole URI string, so about 24 KB " +
      "of image file) and maxSupply >= 1. It works only where the LOCKED_EDITION upgrade is active " +
      "(get_chain_stats → upgrade_schedule.locked_edition is set and <= the current height); elsewhere the node refuses it. " +
      "A collection id (creator:SYMBOL) cannot be created twice.",
    {
      symbol: z.string().describe("Collection symbol"),
      name: z.string().describe("Collection name"),
      maxSupply: z.number().optional().describe("Max mintable supply (required for a locked edition)"),
      royaltyBps: z.number().optional().describe("Creator royalty in basis points (100 = 1%)"),
      image: z.string().optional().describe("Cover image URL or data URI; for a locked edition, an inline data:image/… URI of at most 32768 bytes"),
      description: z.string().optional(),
      publicMint: z.boolean().optional().describe("Allow anyone to mint"),
      mintPrice: z.number().optional().describe("XRGE each minter pays the creator (public mint or locked edition)"),
      lockedArt: z.boolean().optional().describe("Create a locked edition (LOCKED_EDITION upgrade only)"),
      artAttributes: z.record(z.string(), z.unknown()).optional()
        .describe("Attributes every copy of a locked edition carries; at most 4096 bytes of JSON; requires lockedArt"),
    },
    async (a) => tx(() => rc.nft.createCollection(w, a)),
  );

  server.tool(
    "nft_mint",
    "Mint a single NFT into a collection (5 XRGE fee, plus the collection's mint price if it has one). " +
      "In a locked edition (collection.locked_art) the token is a copy of the collection's art named " +
      "\"<collection name> #<token id>\"; the name, metadataUri and attributes sent here are ignored.",
    {
      collectionId: z.string().describe("Collection ID"),
      name: z.string().describe("NFT name"),
      metadataUri: z.string().optional().describe("Metadata URI (ipfs/https/data)"),
      attributes: z.record(z.string(), z.unknown()).optional().describe("Trait attributes"),
    },
    async ({ collectionId, name, metadataUri, attributes }) =>
      tx(() => rc.nft.mint(w, { collectionId, name, metadataUri, attributes })),
  );

  server.tool(
    "nft_batch_mint",
    "Mint many NFTs into a collection in one transaction.",
    {
      collectionId: z.string().describe("Collection ID"),
      names: z.array(z.string()).describe("Names for each NFT (defines batch size)"),
      uris: z.array(z.string()).optional().describe("Metadata URI per NFT (parallel to names)"),
    },
    async ({ collectionId, names, uris }) =>
      tx(() => rc.nft.batchMint(w, { collectionId, names, uris })),
  );

  server.tool(
    "nft_transfer",
    "Transfer an NFT to another wallet, optionally recording a sale price.",
    {
      collectionId: z.string().describe("Collection ID"),
      tokenId: z.number().int().describe("Token ID within the collection"),
      to: z.string().describe("Recipient address or public key"),
      salePrice: z.number().optional().describe("Sale price to record (for royalties)"),
    },
    async ({ collectionId, tokenId, to, salePrice }) =>
      tx(() => rc.nft.transfer(w, { collectionId, tokenId, to, salePrice })),
  );

  server.tool(
    "nft_burn",
    "Permanently burn an NFT you own.",
    {
      collectionId: z.string().describe("Collection ID"),
      tokenId: z.number().int().describe("Token ID"),
    },
    async ({ collectionId, tokenId }) =>
      tx(() => rc.nft.burn(w, { collectionId, tokenId })),
  );

  server.tool(
    "nft_lock",
    "Lock or unlock an NFT (locked NFTs cannot be transferred).",
    {
      collectionId: z.string().describe("Collection ID"),
      tokenId: z.number().int().describe("Token ID"),
      locked: z.boolean().describe("true to lock, false to unlock"),
    },
    async ({ collectionId, tokenId, locked }) =>
      tx(() => rc.nft.lock(w, { collectionId, tokenId, locked })),
  );

  server.tool(
    "nft_freeze_collection",
    "Freeze or unfreeze an entire collection (frozen collections cannot mint).",
    {
      collectionId: z.string().describe("Collection ID"),
      frozen: z.boolean().describe("true to freeze, false to unfreeze"),
    },
    async ({ collectionId, frozen }) =>
      tx(() => rc.nft.freezeCollection(w, { collectionId, frozen })),
  );

  // ── Name service ─────────────────────────────────────────────────────────────

  server.tool(
    "register_name",
    "Register a human-readable name (e.g. 'alice') to a wallet on the RougeChain name service.",
    {
      name: z.string().describe("Name to register, without @domain"),
      walletId: z.string().describe("Wallet ID / public key to bind the name to"),
    },
    async ({ name, walletId }) => tx(() => rc.mail.registerName(w, name, walletId)),
  );

  server.tool(
    "release_name",
    "Release a name previously registered by the configured wallet.",
    { name: z.string().describe("Name to release") },
    async ({ name }) => tx(() => rc.mail.releaseName(w, name)),
  );

  // ── On-chain social ──────────────────────────────────────────────────────────

  server.tool(
    "create_post",
    "Publish a post to the on-chain social timeline from the configured wallet.",
    {
      body: z.string().describe("Post text"),
      replyToId: z.string().optional().describe("Parent post ID to reply to (omit for a top-level post)"),
    },
    async ({ body, replyToId }) => tx(() => rc.social.createPost(w, body, replyToId)),
  );

  server.tool(
    "delete_post",
    "Delete a post the configured wallet authored.",
    { postId: z.string().describe("Post ID") },
    async ({ postId }) => tx(() => rc.social.deletePost(w, postId)),
  );

  server.tool(
    "repost",
    "Toggle a repost of another user's post.",
    { postId: z.string().describe("Post ID to repost") },
    async ({ postId }) => tx(() => rc.social.toggleRepost(w, postId)),
  );

  server.tool(
    "follow",
    "Toggle following an artist/user by public key.",
    { pubkey: z.string().describe("Public key of the account to follow/unfollow") },
    async ({ pubkey }) => tx(() => rc.social.toggleFollow(w, pubkey)),
  );

  server.tool(
    "like_track",
    "Toggle a like on a music track / NFT.",
    { trackId: z.string().describe("Track or NFT token ID") },
    async ({ trackId }) => tx(() => rc.social.toggleLike(w, trackId)),
  );

  server.tool(
    "comment_on_track",
    "Post a comment on a music track / NFT.",
    {
      trackId: z.string().describe("Track or NFT token ID"),
      body: z.string().describe("Comment text"),
    },
    async ({ trackId, body }) => tx(() => rc.social.postComment(w, trackId, body)),
  );

  // ── Bridge ───────────────────────────────────────────────────────────────────

  server.tool(
    "bridge_withdraw",
    "Withdraw a bridged asset from RougeChain to an EVM address (Base on mainnet, Base Sepolia on testnet).",
    {
      amount: z.number().positive().describe("Amount to withdraw"),
      evmAddress: z.string().describe("Destination EVM address (0x…)"),
      tokenSymbol: z.string().optional().describe("Bridged token symbol (default qETH)"),
      fee: z.number().optional().describe("Bridge fee (default 0.1)"),
    },
    async ({ amount, evmAddress, tokenSymbol, fee }) =>
      tx(() => rc.bridge.withdraw(w, { amount, evmAddress, tokenSymbol, fee })),
  );

  // ── WASM smart contracts (player-signed, GAME_READY) ─────────────────────────
  // The configured wallet signs: it is the deployer / the caller the contract sees, and it pays.

  server.tool(
    "publish_contract",
    `Publish (deploy) a WASM smart contract signed by the configured wallet. Costs ${CONTRACT_DEPLOY_FEE_XRGE} XRGE. ` +
      "The contract is installed when the tx is mined; its address is known now (predictedAddress). " +
      "Set wait=true to wait for the receipt.",
    {
      wasm: z.string().describe("Base64-encoded WASM bytecode (max 1 MiB, must export `memory`)"),
      nonce: z
        .string()
        .min(8)
        .optional()
        .describe("Deployment nonce (>= 8 chars; random when omitted). Part of the address derivation."),
      wait: z.boolean().optional().default(false).describe("Wait (up to 60 s) for the tx receipt"),
    },
    async ({ wasm, nonce, wait }) =>
      tx(async () => {
        const { signed, predictedAddress, nonce: n } = createSignedContractPublish(await rc.bind(w), wasm, nonce);
        const r = await postJson("/v2/contract/publish", signed);
        const out: Record<string, unknown> = { ...r, predictedAddress, nonce: n };
        if (wait && r.success === true && typeof r.txId === "string") out.receipt = await waitReceipt(r.txId);
        return out;
      }),
  );

  server.tool(
    "execute_contract",
    "Call a contract method as the configured wallet (a state-changing, fee-paying transaction; " +
      "the contract sees this wallet via host_get_caller). Fee = gasLimit × 0.000001 XRGE. " +
      "Without gasLimit the server queries first and signs ceil(gasUsed × 1.5) + 1000. " +
      "The node dry-runs the call and refuses it if it would fail (nothing charged). " +
      "Set wait=true to wait for the receipt: status \"Success\" or {\"Failed\": …} if it reverted in the block (fee still charged). " +
      "For read-only calls use query_contract instead (free). " +
      "Optional attach pays the contract (XRGE via amount_xrge decimal string, tokens via raw integer amount); " +
      "the payment moves only if the call succeeds, and the node refuses the call if the wallet can't cover fee + payment.",
    {
      address: z.string().describe("Contract address (hex)"),
      method: z.string().describe("Method name"),
      args: z.unknown().optional().describe("JSON arguments for the method (default {})"),
      gasLimit: z
        .number()
        .int()
        .min(1)
        .max(CONTRACT_MAX_GAS)
        .optional()
        .describe(`Signed gas limit (1-${CONTRACT_MAX_GAS}); the fee is charged on this, not on gas used`),
      accountNonce: z.number().int().optional().describe("Optional account nonce for durable replay protection"),
      attach: attachSchema,
      wait: z.boolean().optional().default(false).describe("Wait (up to 60 s) for the tx receipt"),
    },
    async ({ address, method, args, gasLimit, accountNonce, attach, wait }) =>
      tx(async () => {
        const a = args ?? {};
        const pay = attach ? normalizeAttach(attach) : undefined;
        let limit = gasLimit;
        let preview: unknown;
        if (limit === undefined) {
          const q = await postJson(`/contract/${encodeURIComponent(normAddr(address))}/query`, {
            method,
            args: a,
            caller: w.publicKey,
            ...(pay ? { attach: pay } : {}),
          });
          if (q.success !== true) {
            return {
              success: false,
              error: (q.error as string) || "call would fail",
              preview: { returnData: q.returnData, gasUsed: q.gasUsed, events: q.events },
            };
          }
          limit = suggestGasLimit(Number(q.gasUsed ?? 0));
          preview = { returnData: q.returnData, gasUsed: q.gasUsed, events: q.events };
        }
        const signed = createSignedContractCall(await rc.bind(w), address, method, a, limit, accountNonce, pay);
        const r = await postJson("/v2/contract/execute", signed);
        const out: Record<string, unknown> = {
          ...r,
          gasLimit: limit,
          maxFee: contractCallFee(limit),
        };
        if (pay) {
          out.attach = pay;
          out.payment = `${describeAttach(pay)}, paid to the contract only if the call succeeds`;
          out.maxTotalXrge = maxTotalXrge(limit, pay);
        }
        if (out.preview === undefined && preview !== undefined) out.preview = preview;
        if (wait && r.success === true && typeof r.txId === "string") out.receipt = await waitReceipt(r.txId);
        return out;
      }),
  );
}

// ══════════════════════════════════════════════════════════════════════════════
// RESOURCES — static context about RougeChain for AI agents
// ══════════════════════════════════════════════════════════════════════════════

server.resource(
  "chain-info",
  "rougechain://info",
  async (uri) => ({
    contents: [
      {
        uri: uri.href,
        mimeType: "text/plain",
        text: `RougeChain — The First Post-Quantum Programmable Blockchain

Core Technology:
- ML-DSA-65 (FIPS 204) digital signatures
- ML-KEM-768 (FIPS 203) key encapsulation
- Bech32m addresses (rouge1...)
- ZK-STARK proofs (winterfell) for shielded transactions
- WASM smart contracts (wasmi runtime)
- EIP-1559 dynamic fees with fee burning

Native Token: XRGE
Address Format: rouge1... (Bech32m)
Consensus: Proof of Stake with BFT finality
API Base: ${API}

Features:
- Custom tokens with mint authority
- NFT collections with royalties, and locked editions (fixed on-chain art; any wallet mints a copy)
- AMM DEX with multi-hop routing
- End-to-end encrypted messaging (ML-KEM-768 + AES-GCM)
- Encrypted mail with @rouge.quant / @qwalla.mail addresses (CEK multi-recipient encryption)
- Social layer: posts, timeline, threaded replies, reposts, likes, follows, comments, tips
- Real-time notifications: unread badges, native browser notifications, push notifications
- Bridges to Base (XRGE, ETH, USDC) and Bitcoin
- Name service (mail + wallet name registry)
- WASM smart contracts with fuel-metered execution
- WebSocket real-time event streaming

Which upgrades are active: get_chain_stats → upgrade_schedule (name → activation height).
How to use this server step by step: read the rougechain://skill resource.

SDK: @rougechain/sdk (npm)
Docs: https://docs.rougechain.io`,
      },
    ],
  })
);

// The agent guide shipped with the package (SKILL.md), so a client can load it without the web.
server.resource(
  "agent-skill",
  "rougechain://skill",
  async (uri) => {
    let text: string;
    try {
      text = readFileSync(new URL("../SKILL.md", import.meta.url), "utf8");
    } catch {
      text = "SKILL.md is missing from this install. Read https://rougechain.io/skill.md instead.";
    }
    return { contents: [{ uri: uri.href, mimeType: "text/markdown", text }] };
  }
);

// ══════════════════════════════════════════════════════════════════════════════
// Start the server
// ══════════════════════════════════════════════════════════════════════════════

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("[rougechain-mcp] Server started — connected via stdio");
  console.error(`[rougechain-mcp] API endpoint: ${API}`);
  if (signer) {
    console.error(`[rougechain-mcp] Signer loaded — write tools ENABLED (${signer.publicKey.slice(0, 16)}…)`);
  } else {
    console.error("[rougechain-mcp] No signer — running READ-ONLY. Set ROUGECHAIN_MNEMONIC to enable transacting.");
  }
}

main().catch((err) => {
  console.error("[rougechain-mcp] Fatal error:", err);
  process.exit(1);
});
