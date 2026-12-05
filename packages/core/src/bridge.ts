/**
 * Bridge: Base (Mainnet or Sepolia) ↔ RougeChain
 *
 * Supports:
 *   - ETH bridge (Base ETH → qETH)
 *   - USDC bridge (Base USDC → qUSDC)
 *   - XRGE bridge (Base XRGE ↔ L1 XRGE via BridgeVault)
 *
 * Network auto-detection: reads chainId from daemon /bridge/config
 * and selects the correct addresses and explorer URLs.
 */

import { getCoreApiBaseUrl, getCoreApiHeaders } from "./network";
import { formatTokenAmount } from "./token-decimals";

// ── Chain configs ───────────────────────────────────────────────

export const BASE_MAINNET_CHAIN_ID = 8453;
export const BASE_SEPOLIA_CHAIN_ID = 84532;

/** Base Mainnet chain config for wallet connection */
export const baseMainnet = {
  chainId: BASE_MAINNET_CHAIN_ID,
  name: "Base",
  nativeCurrency: { name: "ETH", symbol: "ETH", decimals: 18 },
  rpcUrls: {
    default: { http: ["https://mainnet.base.org"] },
  },
  blockExplorers: {
    default: { name: "Basescan", url: "https://basescan.org" },
  },
};

/** Base Sepolia chain config for wallet connection */
export const baseSepolia = {
  chainId: BASE_SEPOLIA_CHAIN_ID,
  name: "Base Sepolia",
  nativeCurrency: { name: "ETH", symbol: "ETH", decimals: 18 },
  rpcUrls: {
    default: { http: ["https://sepolia.base.org"] },
  },
  blockExplorers: {
    default: { name: "Basescan", url: "https://sepolia.basescan.org" },
  },
};

/** Get the correct chain config for a given chainId */
export function getBaseChainConfig(chainId: number) {
  return chainId === BASE_MAINNET_CHAIN_ID ? baseMainnet : baseSepolia;
}

/**
 * The only Base chains we have addresses/explorers for. Anything else — or a
 * missing chainId — must be treated as UNKNOWN and fail closed, never silently
 * assumed to be mainnet (that footgun sends real XRGE against the wrong config).
 */
export function isKnownBaseChain(id: number | undefined | null): id is number {
  return id === BASE_MAINNET_CHAIN_ID || id === BASE_SEPOLIA_CHAIN_ID;
}

/**
 * The Base chain a given RougeChain L1 network is allowed to bridge against.
 * Invariant: a testnet L1 must NEVER touch Base mainnet (real assets), and
 * mainnet L1 must never touch Base Sepolia. A node reporting the wrong Base
 * chain for its L1 (e.g. a testnet daemon reporting chainId 8453 + real XRGE)
 * is a misconfiguration — the UI must fail closed rather than move real funds.
 */
export function expectedBaseChainId(network: "mainnet" | "testnet"): number {
  return network === "mainnet" ? BASE_MAINNET_CHAIN_ID : BASE_SEPOLIA_CHAIN_ID;
}

/** Get the block explorer URL for a given chainId */
export function getExplorerUrl(chainId: number): string {
  return chainId === BASE_MAINNET_CHAIN_ID
    ? "https://basescan.org"
    : "https://sepolia.basescan.org";
}

/** Get a tx explorer link */
export function getExplorerTxUrl(chainId: number, txHash: string): string {
  return `${getExplorerUrl(chainId)}/tx/${txHash}`;
}

// ── Token addresses by network ──────────────────────────────────

const TOKEN_ADDRESSES: Record<number, { usdc: string; xrge: string }> = {
  [BASE_MAINNET_CHAIN_ID]: {
    usdc: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    xrge: "0x147120faEC9277ec02d957584CFCD92B56A24317",
  },
  [BASE_SEPOLIA_CHAIN_ID]: {
    usdc: "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
    xrge: "0xF9e744a43608AB7D64a106df84e52915e8Efa27E",
  },
};

export function getUsdcAddress(chainId: number): string {
  return TOKEN_ADDRESSES[chainId]?.usdc || TOKEN_ADDRESSES[BASE_MAINNET_CHAIN_ID].usdc;
}

export function getXrgeAddress(chainId: number): string {
  return TOKEN_ADDRESSES[chainId]?.xrge || TOKEN_ADDRESSES[BASE_MAINNET_CHAIN_ID].xrge;
}

// ── Convenience exports (backward compat) ───────────────────────

export const USDC_BASE_SEPOLIA = TOKEN_ADDRESSES[BASE_SEPOLIA_CHAIN_ID].usdc;
export const XRGE_TOKEN_ADDRESS = TOKEN_ADDRESSES[BASE_MAINNET_CHAIN_ID].xrge;
export const XRGE_TOKEN_ADDRESS_TESTNET = TOKEN_ADDRESSES[BASE_SEPOLIA_CHAIN_ID].xrge;

// ── ABIs ────────────────────────────────────────────────────────

/** Minimal ERC-20 ABI for approve + balanceOf */
export const ERC20_ABI = [
  "function approve(address spender, uint256 amount) external returns (bool)",
  "function balanceOf(address account) external view returns (uint256)",
  "function allowance(address owner, address spender) external view returns (uint256)",
  "function decimals() external view returns (uint8)",
  "function symbol() external view returns (string)",
] as const;

/** BridgeVault ABI */
export const BRIDGE_VAULT_ABI = [
  "function deposit(uint256 amount, string rougechainPubkey) external",
  "function release(address to, uint256 amount, string l1TxId) external",
  "function totalLocked() external view returns (uint256)",
  "function vaultBalance() external view returns (uint256)",
  "function xrgeToken() external view returns (address)",
  "event BridgeDeposit(address indexed sender, uint256 amount, string rougechainPubkey, uint256 nonce)",
  "event BridgeRelease(address indexed recipient, uint256 amount, string l1TxId)",
] as const;

// ── Bridge config ───────────────────────────────────────────────

export interface BridgeConfig {
  enabled: boolean;
  custodyAddress?: string;
  /** undefined = daemon did not report a recognized Base chain → fail closed. */
  chainId?: number;
  supportedTokens?: string[];
  /** Bitcoin custody address deposits are sent to (present when the BTC bridge is configured). */
  btcCustodyAddress?: string;
  /** Which Bitcoin network the custody address lives on — drives mempool.space links. */
  btcNetwork?: "mainnet" | "testnet";
  /** Minimum qBTC withdrawal in sats (node QV_BRIDGE_BTC_MIN_WITHDRAW_SATS). */
  btcMinWithdrawSats?: number;
  /** Max Bitcoin network fee (sats) deducted from a qBTC payout (node QV_BRIDGE_BTC_MAX_NETWORK_FEE_SATS). */
  btcMaxNetworkFeeSats?: number;
  /** Solana cluster of the SOL bridge (present only when the node has the SOL bridge configured). */
  solNetwork?: SolNetwork;
  /** Smallest SOL deposit the node credits, in lamports. */
  solMinDepositLamports?: number;
  /** Flat fee kept from each SOL deposit, in lamports (qSOL minted = deposit − fee). */
  solDepositFeeLamports?: number;
  /** Minimum qSOL withdrawal, in lamports. */
  solMinWithdrawLamports?: number;
  /** Max Solana network fee (lamports) deducted from a qSOL payout. */
  solMaxNetworkFeeLamports?: number;
}

/**
 * Fetch bridge configuration from daemon.
 * Auto-detects mainnet vs testnet from the returned chainId. A missing or
 * unrecognized chainId is left UNDEFINED (never coerced to mainnet) so callers
 * can fail closed instead of bridging against the wrong network.
 */
export async function getBridgeConfig(): Promise<BridgeConfig> {
  const baseUrl = getCoreApiBaseUrl();
  if (!baseUrl) {
    return { enabled: false };
  }
  try {
    const res = await fetch(`${baseUrl}/bridge/config`, {
      headers: getCoreApiHeaders(),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return { enabled: false };
    const data = await res.json().catch(() => ({}));
    const rawChainId = typeof data.chainId === "number" ? data.chainId : undefined;
    return {
      enabled: data.enabled === true,
      custodyAddress: data.custodyAddress,
      chainId: isKnownBaseChain(rawChainId) ? rawChainId : undefined,
      supportedTokens: data.supportedTokens,
      btcCustodyAddress: typeof data.btcCustodyAddress === "string" ? data.btcCustodyAddress : undefined,
      btcNetwork: data.btcNetwork === "mainnet" || data.btcNetwork === "testnet" ? data.btcNetwork : undefined,
      btcMinWithdrawSats: typeof data.btcMinWithdrawSats === "number" ? data.btcMinWithdrawSats : undefined,
      btcMaxNetworkFeeSats: typeof data.btcMaxNetworkFeeSats === "number" ? data.btcMaxNetworkFeeSats : undefined,
      solNetwork: data.solNetwork === "mainnet" || data.solNetwork === "devnet" || data.solNetwork === "testnet" ? data.solNetwork : undefined,
      solMinDepositLamports: typeof data.solMinDepositLamports === "number" ? data.solMinDepositLamports : undefined,
      solDepositFeeLamports: typeof data.solDepositFeeLamports === "number" ? data.solDepositFeeLamports : undefined,
      solMinWithdrawLamports: typeof data.solMinWithdrawLamports === "number" ? data.solMinWithdrawLamports : undefined,
      solMaxNetworkFeeLamports: typeof data.solMaxNetworkFeeLamports === "number" ? data.solMaxNetworkFeeLamports : undefined,
    };
  } catch {
    return { enabled: false };
  }
}

// ── ETH/USDC Bridge (claim + withdraw) ──────────────────────────

export interface BridgeClaimParams {
  evmTxHash: string;
  evmAddress: string;
  evmSignature: string;
  recipientRougechainPubkey: string;
  token?: "ETH" | "USDC";
}

export interface BridgeClaimResult {
  success: boolean;
  txId?: string;
  error?: string;
}

export interface BridgeWithdrawParams {
  fromPublicKey: string;
  amountUnits: number;
  evmAddress: string;
  fee?: number;
  tokenSymbol?: string;
  signature?: string;
  payload?: Record<string, unknown>;
  /** @deprecated Use signature+payload instead */
  fromPrivateKey?: string;
}

export interface BridgeWithdrawResult {
  success: boolean;
  txId?: string;
  error?: string;
}

/**
 * Bridge out: burn qETH on RougeChain and request ETH release to Base.
 */
export async function bridgeWithdraw(params: BridgeWithdrawParams): Promise<BridgeWithdrawResult> {
  const baseUrl = getCoreApiBaseUrl();
  if (!baseUrl) {
    return { success: false, error: "No API configured" };
  }
  // qBTC withdrawals put a Bitcoin address in the evmAddress field (the daemon
  // stores it generically) — it must be sent verbatim, never 0x-prefixed like a
  // real EVM address. Only normalize for actual EVM-target tokens.
  // qSOL likewise carries a Solana address (base58, case-sensitive).
  const isBtc = params.tokenSymbol === "qBTC" || params.tokenSymbol === "qSOL";
  const evmAddr = isBtc
    ? params.evmAddress
    : (params.evmAddress.startsWith("0x") ? params.evmAddress : `0x${params.evmAddress}`);

  const body: Record<string, unknown> = {
    fromPublicKey: params.fromPublicKey,
    amountUnits: params.amountUnits,
    evmAddress: evmAddr,
    fee: params.fee,
  };

  if (params.signature && params.payload) {
    body.signature = params.signature;
    body.payload = params.payload;
  } else if (params.fromPrivateKey) {
    body.fromPrivateKey = params.fromPrivateKey;
  }

  if (params.tokenSymbol) {
    body.payload = { ...(body.payload as Record<string, unknown> || {}), tokenSymbol: params.tokenSymbol };
  }

  const res = await fetch(`${baseUrl}/bridge/withdraw`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...getCoreApiHeaders() },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  return {
    success: data.success === true,
    txId: data.txId,
    error: data.error,
  };
}

/**
 * Claim qETH on RougeChain after depositing ETH on Base.
 * The daemon verifies the EVM tx receipt on-chain before minting.
 */
export async function claimBridgeDeposit(params: BridgeClaimParams): Promise<BridgeClaimResult> {
  const baseUrl = getCoreApiBaseUrl();
  if (!baseUrl) {
    return { success: false, error: "No API configured" };
  }
  const res = await fetch(`${baseUrl}/bridge/claim`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...getCoreApiHeaders() },
    body: JSON.stringify({
      evmTxHash: params.evmTxHash.startsWith("0x") ? params.evmTxHash : `0x${params.evmTxHash}`,
      evmAddress: params.evmAddress.startsWith("0x") ? params.evmAddress : `0x${params.evmAddress}`,
      evmSignature: params.evmSignature,
      recipientRougechainPubkey: params.recipientRougechainPubkey,
      token: params.token || "ETH",
    }),
  });
  const data = await res.json().catch(() => ({}));
  return {
    success: data.success === true,
    txId: data.txId,
    error: data.error,
  };
}

// ── BTC Bridge (Bitcoin ↔ RougeChain via OP_RETURN deposits) ────

export interface BtcBridgeClaimParams {
  btcTxid: string;
  recipientRougechainPubkey?: string;
}

/**
 * Claim qBTC on RougeChain after sending BTC (with an OP_RETURN binding the
 * recipient) to the custody address. Idempotent — an already-claimed deposit
 * returns success. Verification needs Bitcoin confirmations, so callers should
 * POLL this like the USDC/ETH claim flow.
 */
export async function claimBtcBridgeDeposit(params: BtcBridgeClaimParams): Promise<BridgeClaimResult> {
  const baseUrl = getCoreApiBaseUrl();
  if (!baseUrl) {
    return { success: false, error: "No API configured" };
  }
  const res = await fetch(`${baseUrl}/bridge/btc/claim`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...getCoreApiHeaders() },
    body: JSON.stringify({
      btcTxid: params.btcTxid,
      ...(params.recipientRougechainPubkey ? { recipientRougechainPubkey: params.recipientRougechainPubkey } : {}),
    }),
  });
  const data = await res.json().catch(() => ({}));
  return {
    success: data.success === true,
    txId: data.txId,
    error: data.error,
  };
}

export interface BtcDepositAddressResult {
  success: boolean;
  /** A unique bc1… Bitcoin address bound to the recipient (stable across calls). */
  address?: string;
  error?: string;
}

/**
 * Request a unique Bitcoin deposit address bound to the recipient's rouge1…
 * address. The daemon returns the same address for the same recipient, so BTC
 * sent to it from ANY wallet (no OP_RETURN needed) is credited as qBTC once it
 * confirms. If the daemon's address pool is still warming up it returns
 * success:false with a "pool" error — callers should retry shortly.
 */
export async function getBtcDepositAddress(recipient: string): Promise<BtcDepositAddressResult> {
  const baseUrl = getCoreApiBaseUrl();
  if (!baseUrl) {
    return { success: false, error: "No API configured" };
  }
  try {
    const res = await fetch(`${baseUrl}/bridge/btc/deposit-address`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...getCoreApiHeaders() },
      body: JSON.stringify({ recipient }),
    });
    const data = await res.json().catch(() => ({}));
    return {
      success: data.success === true,
      address: typeof data.address === "string" ? data.address : undefined,
      error: data.error,
    };
  } catch (e) {
    return { success: false, error: e instanceof Error ? e.message : "Failed to fetch deposit address" };
  }
}

/** mempool.space tx link for a BTC payout/deposit txid (testnet-aware). */
export function getMempoolTxUrl(txid: string, network?: "mainnet" | "testnet"): string {
  const base = network === "testnet"
    ? "https://mempool.space/testnet/tx/"
    : "https://mempool.space/tx/";
  return `${base}${txid}`;
}

// ── SOL Bridge (Solana ↔ RougeChain via per-user deposit addresses) ────

export type SolNetwork = "mainnet" | "devnet" | "testnet";

export interface SolDepositAddressResult {
  success: boolean;
  /** A Solana address bound to the recipient (stable across calls). */
  address?: string;
  error?: string;
}

/**
 * Request the Solana deposit address bound to the recipient's rouge1… address. SOL sent to it
 * from any wallet is credited as qSOL once the transfer is final on Solana. While the node's
 * address pool is warming up it returns success:false with a "pool" error — retry shortly.
 */
export async function getSolDepositAddress(recipient: string): Promise<SolDepositAddressResult> {
  const baseUrl = getCoreApiBaseUrl();
  if (!baseUrl) {
    return { success: false, error: "No API configured" };
  }
  try {
    const res = await fetch(`${baseUrl}/bridge/sol/deposit-address`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...getCoreApiHeaders() },
      body: JSON.stringify({ recipient }),
    });
    const data = await res.json().catch(() => ({}));
    return {
      success: data.success === true,
      address: typeof data.address === "string" ? data.address : undefined,
      error: data.error,
    };
  } catch (e) {
    return { success: false, error: e instanceof Error ? e.message : "Failed to fetch deposit address" };
  }
}

/**
 * Ask the node to credit a SOL deposit now, by its Solana transaction signature. Only needed if
 * the automatic watcher has not picked it up. Safe to repeat: a deposit is credited once, and
 * `txId` is set only when this call minted.
 */
export async function claimSolBridgeDeposit(signature: string): Promise<BridgeClaimResult> {
  const baseUrl = getCoreApiBaseUrl();
  if (!baseUrl) {
    return { success: false, error: "No API configured" };
  }
  const res = await fetch(`${baseUrl}/bridge/sol/claim`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...getCoreApiHeaders() },
    body: JSON.stringify({ signature }),
  });
  const data = await res.json().catch(() => ({}));
  return {
    success: data.success === true,
    txId: data.txId ?? undefined,
    error: data.error ?? undefined,
  };
}

/** Solana Explorer link for a transaction signature (cluster-aware). */
export function getSolanaTxUrl(signature: string, network?: SolNetwork): string {
  const cluster = network === "devnet" || network === "testnet" ? `?cluster=${network}` : "";
  return `https://explorer.solana.com/tx/${encodeURIComponent(signature)}${cluster}`;
}

// ── XRGE Bridge (Base ↔ RougeChain via BridgeVault) ─────────────

export interface XrgeBridgeConfig {
  enabled: boolean;
  vaultAddress?: string;
  tokenAddress?: string;
  /** undefined = daemon did not report a recognized Base chain → fail closed. */
  chainId?: number;
}

/**
 * Fetch XRGE bridge configuration from daemon.
 * Auto-selects correct token address based on chainId. If the daemon reports no
 * recognized Base chain, chainId AND the derived token address are left
 * undefined so the UI refuses to deposit rather than guessing mainnet XRGE.
 */
export async function getXrgeBridgeConfig(): Promise<XrgeBridgeConfig> {
  const baseUrl = getCoreApiBaseUrl();
  if (!baseUrl) {
    return { enabled: false };
  }
  try {
    const res = await fetch(`${baseUrl}/bridge/xrge/config`, {
      headers: getCoreApiHeaders(),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return { enabled: false };
    const data = await res.json().catch(() => ({}));
    const rawChainId = typeof data.chainId === "number" ? data.chainId : undefined;
    const chainId = isKnownBaseChain(rawChainId) ? rawChainId : undefined;
    return {
      enabled: data.enabled === true,
      vaultAddress: data.vaultAddress,
      // Only fall back to a derived token address when we actually know the chain.
      tokenAddress: data.tokenAddress || (chainId ? getXrgeAddress(chainId) : undefined),
      chainId,
    };
  } catch {
    return { enabled: false };
  }
}

export interface XrgeBridgeDepositParams {
  evmTxHash: string;
  evmAddress: string;
  amount: string;
  recipientRougechainPubkey: string;
}

/**
 * After depositing XRGE into the vault on Base, notify the L1 node
 * to credit XRGE to the recipient's L1 wallet.
 */
export async function claimXrgeBridgeDeposit(
  params: XrgeBridgeDepositParams
): Promise<BridgeClaimResult> {
  const baseUrl = getCoreApiBaseUrl();
  if (!baseUrl) {
    return { success: false, error: "No API configured" };
  }
  const res = await fetch(`${baseUrl}/bridge/xrge/claim`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...getCoreApiHeaders() },
    body: JSON.stringify({
      evmTxHash: params.evmTxHash.startsWith("0x") ? params.evmTxHash : `0x${params.evmTxHash}`,
      evmAddress: params.evmAddress.startsWith("0x") ? params.evmAddress : `0x${params.evmAddress}`,
      amount: params.amount,
      recipientRougechainPubkey: params.recipientRougechainPubkey,
    }),
  });
  const data = await res.json().catch(() => ({}));
  return {
    success: data.success === true,
    txId: data.txId,
    error: data.error,
  };
}

export interface XrgeBridgeWithdrawParams {
  fromPublicKey: string;
  amount: number;
  evmAddress: string;
  signature?: string;
  payload?: Record<string, unknown>;
  /** @deprecated Use signature+payload instead */
  fromPrivateKey?: string;
}

/**
 * Burn XRGE on L1 and request the relayer to release from the vault on Base.
 */
export async function bridgeWithdrawXrge(
  params: XrgeBridgeWithdrawParams
): Promise<BridgeWithdrawResult> {
  const baseUrl = getCoreApiBaseUrl();
  if (!baseUrl) {
    return { success: false, error: "No API configured" };
  }
  const body: Record<string, unknown> = {
    fromPublicKey: params.fromPublicKey,
    amount: params.amount,
    evmAddress: params.evmAddress.startsWith("0x") ? params.evmAddress : `0x${params.evmAddress}`,
  };
  if (params.signature && params.payload) {
    body.signature = params.signature;
    body.payload = params.payload;
  } else if (params.fromPrivateKey) {
    body.fromPrivateKey = params.fromPrivateKey;
  }
  const res = await fetch(`${baseUrl}/bridge/xrge/withdraw`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...getCoreApiHeaders() },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  return {
    success: data.success === true,
    txId: data.txId,
    error: data.error,
  };
}

// ── Bridge History ──────────────────────────────────────────────

export interface BridgeHistoryEntry {
  id: string;
  type: string;
  direction: "deposit" | "withdraw";
  amount: string;
  symbol: string;
  timestamp: number;
  timeLabel: string;
  status: "completed" | "pending";
  txHash?: string;
  evmTxHash?: string;
}

/**
 * Fetch recent bridge transactions for a given public key.
 * Pulls from the address transaction endpoint and filters to bridge-related types.
 */
export async function getBridgeHistory(pubkey: string): Promise<BridgeHistoryEntry[]> {
  const baseUrl = getCoreApiBaseUrl();
  if (!baseUrl || !pubkey) return [];
  try {
    const res = await fetch(`${baseUrl}/address/${pubkey}/transactions`, {
      headers: getCoreApiHeaders(),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return [];
    const data = await res.json().catch(() => ({ transactions: [] }));
    const txs: any[] = data.transactions || [];

    // The node answers with `{ txId, blockTime, direction, tx: { tx_type, payload } }` per entry.
    // Read that shape first; the flat `{ type, symbol, amount }` shape below is the older one.
    const fromNode: BridgeHistoryEntry[] = [];
    for (const item of txs) {
      const inner = item?.tx;
      const kind: string = inner?.tx_type || "";
      if (kind !== "bridge_mint" && kind !== "bridge_withdraw") continue;
      const payload = inner.payload || {};
      const symbol: string = payload.token_symbol || "XRGE";
      const units = Number(payload.amount ?? 0);
      fromNode.push({
        id: item.txId || `${item.blockHeight}-${fromNode.length}`,
        type: kind,
        direction: kind === "bridge_withdraw" ? "withdraw" : "deposit",
        amount: Number.isFinite(units) ? formatTokenAmount(units, symbol) : "0",
        symbol,
        timestamp: Number(item.blockTime) || 0,
        timeLabel: "",
        status: "completed",
        txHash: item.txId,
      });
      if (fromNode.length === 10) break;
    }
    if (fromNode.length > 0) return fromNode;

    const bridgeSymbols = ["qETH", "qUSDC", "XRGE", "qBTC", "qSOL"];

    return txs
      .filter((tx: any) => {
        const t = tx.type || "";
        const sym = tx.symbol || "";
        return (
          t.includes("bridge") ||
          t === "bridge_mint" ||
          (t === "receive" && bridgeSymbols.includes(sym) && (tx.from === "bridge" || tx.from === "faucet_bridge")) ||
          (t === "send" && sym === "XRGE" && tx.memo?.includes("bridge"))
        );
      })
      .slice(0, 10)
      .map((tx: any) => ({
        id: tx.id || tx.txHash || Math.random().toString(36),
        type: tx.type,
        direction: (tx.type === "send" || tx.type?.includes("withdraw")) ? "withdraw" as const : "deposit" as const,
        amount: tx.amount || "0",
        symbol: tx.symbol || "qETH",
        timestamp: tx.timestamp || 0,
        timeLabel: tx.timeLabel || "",
        status: (tx.status || "completed") as "completed" | "pending",
        txHash: tx.txHash,
      }));
  } catch {
    return [];
  }
}

// ── Pending withdrawal status (relayer release tracking) ────────

export type WithdrawalStatus = "pending" | "fulfilled" | "failed" | "refunded";

export interface PendingWithdrawal {
  txId: string;
  evmAddress: string;
  /** Units as reported by the daemon (qETH micro-units, or whole XRGE). */
  amount: number;
  tokenSymbol: string;
  ownerPubkey: string;
  status: WithdrawalStatus;
  attempts: number;
  lastError?: string;
  createdAt: number;
  /** For qBTC / qSOL releases: the payout transaction on Bitcoin / Solana once fulfilled. */
  payoutTxid?: string;
}

function normalizePendingWithdrawal(w: any): PendingWithdrawal {
  return {
    txId: w.txId ?? w.tx_id ?? "",
    evmAddress: w.evmAddress ?? w.evm_address ?? "",
    amount: w.amountUnits ?? w.amount_units ?? w.amount ?? 0,
    tokenSymbol: w.tokenSymbol ?? w.token_symbol ?? "qETH",
    ownerPubkey: w.ownerPubkey ?? w.owner_pubkey ?? "",
    status: (w.status as WithdrawalStatus) ?? "pending",
    attempts: w.attempts ?? 0,
    lastError: w.lastError ?? w.last_error ?? undefined,
    createdAt: w.createdAt ?? w.created_at ?? 0,
    payoutTxid: w.payoutTxid ?? w.payout_txid ?? w.btcTxid ?? w.btc_txid ?? undefined,
  };
}

/**
 * Fetch in-flight withdrawals (ETH + XRGE) and their relayer release status.
 * When `ownerPubkey` is provided, only withdrawals owned by that L1 key are returned.
 */
export async function getPendingWithdrawals(ownerPubkey?: string): Promise<PendingWithdrawal[]> {
  const baseUrl = getCoreApiBaseUrl();
  if (!baseUrl) return [];
  const endpoints = ["/bridge/withdrawals", "/bridge/xrge/withdrawals"];
  try {
    const results = await Promise.all(
      endpoints.map(async (path) => {
        const res = await fetch(`${baseUrl}${path}`, {
          headers: getCoreApiHeaders(),
          signal: AbortSignal.timeout(8000),
        });
        if (!res.ok) return [] as PendingWithdrawal[];
        const data = await res.json().catch(() => ({ withdrawals: [] }));
        return (data.withdrawals || []).map(normalizePendingWithdrawal);
      })
    );
    const all = results.flat();
    return ownerPubkey ? all.filter((w) => w.ownerPubkey === ownerPubkey) : all;
  } catch {
    return [];
  }
}
