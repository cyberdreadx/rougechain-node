/**
 * Client-side transaction signing using ML-DSA-65 (CRYSTALS-Dilithium)
 * 
 * This module provides secure client-side transaction signing, ensuring
 * private keys never leave the browser.
 */

import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { type TokenMintOptions, TOKEN_MINT_FEE_XRGE, assertMintAmount, tokenMintFields } from "./token-minting";
import { withChainId } from "./chain-id";

/**
 * The official burn address - tokens sent here are permanently destroyed
 * This address has no private key and cannot be spent from
 */
export const BURN_ADDRESS = "XRGE_BURN_0x000000000000000000000000000000000000000000000000000000000000DEAD";

// Utility functions
function hexToBytes(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < hex.length; i += 2) {
    bytes[i / 2] = parseInt(hex.substr(i, 2), 16);
  }
  return bytes;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * Transaction payload structure for signing
 */
export interface TransactionPayload {
  type: "transfer" | "create_token" | "mint_tokens" | "update_token_metadata" | "claim_token_metadata" | "swap" | "create_pool" | "add_liquidity" | "remove_liquidity" | "stake" | "unstake" | "faucet"
  | "nft_create_collection" | "nft_mint" | "nft_batch_mint" | "nft_transfer" | "nft_burn" | "nft_lock" | "nft_freeze_collection"
  | "bridge_withdraw"
  | "approve" | "transfer_from"
  | "shield" | "shielded_transfer" | "unshield"
  | "contract_call" | "contract_deploy";
  from: string;
  to?: string;
  amount?: number;
  fee?: number;
  token?: string;
  tokenSymbol?: string;
  evmAddress?: string;
  timestamp: number;
  nonce: string;
  /**
   * The chain id of the network this payload is signed for (e.g. "rougechain-mainnet-1").
   * Set by `signTransaction` from the selected network; inside the signed bytes, so the
   * signature commits to that network.
   */
  chainId?: string;
  // Token creation
  token_name?: string;
  token_symbol?: string;
  initial_supply?: number;
  /** create_token (TOKEN_MINTING): `true` = creator can mint more; omitted for fixed supply. */
  mintable?: boolean;
  /** create_token (TOKEN_MINTING): optional cap, only with `mintable: true`. */
  max_supply?: number;
  // Swap
  token_in?: string;
  token_out?: string;
  amount_in?: number;
  min_amount_out?: number;
  // Pool operations
  pool_id?: string;
  token_a?: string;
  token_b?: string;
  amount_a?: number;
  amount_b?: number;
  lp_amount?: number;
  // NFT fields
  symbol?: string;
  name?: string;
  collectionId?: string;
  description?: string;
  image?: string;
  maxSupply?: number;
  royaltyBps?: number;
  tokenId?: number;
  metadataUri?: string;
  attributes?: unknown;
  locked?: boolean;
  frozen?: boolean;
  salePrice?: number;
  names?: string[];
  uris?: string[];
  /** @deprecated Ignored by the node; batch mints sign per-NFT attributes as `attributes`. */
  batchAttributes?: unknown[];
  // Token metadata
  website?: string;
  twitter?: string;
  discord?: string;
  // Shielded transaction fields
  commitment?: string;
  nullifiers?: string[];
  output_commitments?: string[];
  proof?: string;
  // Allowance fields (approve/transferFrom)
  spender?: string;
  owner?: string;
  // Player-signed contracts (POST /api/v2/contract/execute | publish)
  contractAddr?: string;
  method?: string;
  args?: unknown;
  gasLimit?: number;
  /** Payable call: {symbol, amount} — integer quanta for XRGE, raw units for tokens. */
  attach?: { symbol: string; amount: number };
  /** base64 WASM (contract_deploy) */
  wasm?: string;
}

/**
 * Signed transaction structure
 */
export interface SignedTransaction {
  payload: TransactionPayload;
  signature: string;
  public_key: string;
  payload_bytes_hex?: string;
}

/**
 * Generate a random nonce for transaction uniqueness
 */
export function generateNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return bytesToHex(bytes);
}

function sortKeysDeep(obj: unknown): unknown {
  if (Array.isArray(obj)) return obj.map(sortKeysDeep);
  if (obj !== null && typeof obj === "object") {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(obj).sort()) {
      sorted[key] = sortKeysDeep((obj as Record<string, unknown>)[key]);
    }
    return sorted;
  }
  return obj;
}

/**
 * Serialize a transaction payload to bytes for signing.
 * Keys are sorted recursively to match serde_json's BTreeMap ordering on the server.
 */
export function serializePayload(payload: TransactionPayload): Uint8Array {
  const json = JSON.stringify(sortKeysDeep(payload));
  return new TextEncoder().encode(json);
}

/**
 * Sign a transaction payload with the private key. The returned `payload` carries `chainId`
 * (the selected network's chain id), which is inside the signed bytes.
 * 
 * @param payload - The transaction payload to sign
 * @param privateKey - The ML-DSA-65 private key (hex string)
 * @param publicKey - The ML-DSA-65 public key (hex string)
 * @returns The signed transaction
 */
export function signTransaction(
  payload: TransactionPayload,
  privateKey: string,
  publicKey: string
): SignedTransaction {
  // Signatures commit to the network: `chainId` (the selected network's chain id) is part of
  // the signed bytes. A payload already naming another network is refused.
  const bound = withChainId(payload);
  const payloadBytes = serializePayload(bound);
  const privateKeyBytes = hexToBytes(privateKey);

  const signature = ml_dsa65.sign(payloadBytes, privateKeyBytes);

  return {
    payload: bound,
    signature: bytesToHex(signature),
    public_key: publicKey,
  };
}

/**
 * Verify a signed transaction
 * 
 * @param signedTx - The signed transaction to verify
 * @returns true if the signature is valid
 */
export function verifyTransaction(signedTx: SignedTransaction): boolean {
  try {
    const payloadBytes = serializePayload(signedTx.payload);
    const signatureBytes = hexToBytes(signedTx.signature);
    const publicKeyBytes = hexToBytes(signedTx.public_key);

    return ml_dsa65.verify(signatureBytes, payloadBytes, publicKeyBytes);
  } catch {
    return false;
  }
}

// ============================================
// Helper functions to create signed transactions
// ============================================

/**
 * Create a signed transfer transaction
 */
export function createSignedTransfer(
  fromPublicKey: string,
  fromPrivateKey: string,
  toPublicKey: string,
  amount: number,
  fee: number = 1,
  token: string = "XRGE"
): SignedTransaction {
  const payload: TransactionPayload = {
    type: "transfer",
    from: fromPublicKey,
    to: toPublicKey,
    amount,
    fee,
    token,
    timestamp: Date.now(),
    nonce: generateNonce(),
  };

  return signTransaction(payload, fromPrivateKey, fromPublicKey);
}

/**
 * Create a signed token creation transaction. `mint` (TOKEN_MINTING, node upgrade) adds
 * `mintable: true` / `max_supply` only when `mint.mintable` is true; validated by `tokenMintFields`.
 */
export function createSignedTokenCreation(
  creatorPublicKey: string,
  creatorPrivateKey: string,
  tokenName: string,
  tokenSymbol: string,
  initialSupply: number,
  fee: number = 100, // the node charges a fixed 100 XRGE for create_token
  image?: string,
  description?: string,
  mint?: TokenMintOptions
): SignedTransaction {
  const payload: TransactionPayload = {
    type: "create_token",
    from: creatorPublicKey,
    token_name: tokenName,
    token_symbol: tokenSymbol,
    initial_supply: initialSupply,
    fee,
    timestamp: Date.now(),
    nonce: generateNonce(),
    ...(image ? { image } : {}),
    ...(description ? { description } : {}),
    ...tokenMintFields(initialSupply, mint),
  };

  return signTransaction(payload, creatorPrivateKey, creatorPublicKey);
}

/** Build the unsigned `mint_tokens` payload (TOKEN_MINTING): creator-only, 1 XRGE fee. */
export function buildTokenMintPayload(
  creatorPublicKey: string,
  tokenSymbol: string,
  amount: number,
  fee: number = TOKEN_MINT_FEE_XRGE
): TransactionPayload {
  const symbol = String(tokenSymbol ?? "").trim().toUpperCase();
  if (!symbol) throw new Error("token symbol is required");
  assertMintAmount(amount);
  return {
    type: "mint_tokens",
    from: creatorPublicKey,
    token_symbol: symbol,
    amount,
    fee,
    timestamp: Date.now(),
    nonce: generateNonce(),
  };
}

/** Create a signed `mint_tokens` transaction (POST /api/v2/token/mint). */
export function createSignedTokenMint(
  creatorPublicKey: string,
  creatorPrivateKey: string,
  tokenSymbol: string,
  amount: number,
  fee: number = TOKEN_MINT_FEE_XRGE
): SignedTransaction {
  return signTransaction(buildTokenMintPayload(creatorPublicKey, tokenSymbol, amount, fee), creatorPrivateKey, creatorPublicKey);
}

/**
 * Create a signed token metadata update
 */
export function createSignedTokenMetadataUpdate(
  publicKey: string,
  privateKey: string,
  tokenSymbol: string,
  metadata: {
    image?: string;
    description?: string;
    website?: string;
    twitter?: string;
    discord?: string;
  }
): SignedTransaction {
  const payload: TransactionPayload = {
    type: "update_token_metadata",
    from: publicKey,
    token_symbol: tokenSymbol,
    timestamp: Date.now(),
    nonce: generateNonce(),
    ...(metadata.image !== undefined ? { image: metadata.image } : {}),
    ...(metadata.description !== undefined ? { description: metadata.description } : {}),
    ...(metadata.website !== undefined ? { website: metadata.website } : {}),
    ...(metadata.twitter !== undefined ? { twitter: metadata.twitter } : {}),
    ...(metadata.discord !== undefined ? { discord: metadata.discord } : {}),
  };

  return signTransaction(payload, privateKey, publicKey);
}

/**
 * Create a signed token metadata claim (for tokens created before metadata system)
 */
export function createSignedTokenMetadataClaim(
  publicKey: string,
  privateKey: string,
  tokenSymbol: string
): SignedTransaction {
  const payload: TransactionPayload = {
    type: "claim_token_metadata",
    from: publicKey,
    token_symbol: tokenSymbol,
    timestamp: Date.now(),
    nonce: generateNonce(),
  };

  return signTransaction(payload, privateKey, publicKey);
}

/**
 * Create a signed token approval (ERC-20 style approve)
 */
export function createSignedTokenApproval(
  ownerPublicKey: string,
  ownerPrivateKey: string,
  spenderPublicKey: string,
  tokenSymbol: string,
  amount: number
): SignedTransaction {
  const payload: TransactionPayload = {
    type: "approve",
    from: ownerPublicKey,
    spender: spenderPublicKey,
    token_symbol: tokenSymbol,
    amount,
    timestamp: Date.now(),
    nonce: generateNonce(),
  };

  return signTransaction(payload, ownerPrivateKey, ownerPublicKey);
}

/**
 * Create a signed transferFrom transaction (ERC-20 style)
 * Spender transfers tokens from owner to recipient using existing allowance
 */
export function createSignedTokenTransferFrom(
  spenderPublicKey: string,
  spenderPrivateKey: string,
  ownerPublicKey: string,
  recipientPublicKey: string,
  tokenSymbol: string,
  amount: number
): SignedTransaction {
  const payload: TransactionPayload = {
    type: "transfer_from",
    from: spenderPublicKey,
    owner: ownerPublicKey,
    to: recipientPublicKey,
    token_symbol: tokenSymbol,
    amount,
    timestamp: Date.now(),
    nonce: generateNonce(),
  };

  return signTransaction(payload, spenderPrivateKey, spenderPublicKey);
}

/**
 * Create a signed swap transaction
 */
export function createSignedSwap(
  fromPublicKey: string,
  fromPrivateKey: string,
  tokenIn: string,
  tokenOut: string,
  amountIn: number,
  minAmountOut: number
): SignedTransaction {
  const payload: TransactionPayload = {
    type: "swap",
    from: fromPublicKey,
    token_in: tokenIn,
    token_out: tokenOut,
    amount_in: amountIn,
    min_amount_out: minAmountOut,
    timestamp: Date.now(),
    nonce: generateNonce(),
  };

  return signTransaction(payload, fromPrivateKey, fromPublicKey);
}

/**
 * Create a signed pool creation transaction
 */
export function createSignedPoolCreation(
  creatorPublicKey: string,
  creatorPrivateKey: string,
  tokenA: string,
  tokenB: string,
  amountA: number,
  amountB: number
): SignedTransaction {
  const payload: TransactionPayload = {
    type: "create_pool",
    from: creatorPublicKey,
    token_a: tokenA,
    token_b: tokenB,
    amount_a: amountA,
    amount_b: amountB,
    timestamp: Date.now(),
    nonce: generateNonce(),
  };

  return signTransaction(payload, creatorPrivateKey, creatorPublicKey);
}

/**
 * Create a signed add liquidity transaction
 */
export function createSignedAddLiquidity(
  fromPublicKey: string,
  fromPrivateKey: string,
  poolId: string,
  amountA: number,
  amountB: number
): SignedTransaction {
  const payload: TransactionPayload = {
    type: "add_liquidity",
    from: fromPublicKey,
    pool_id: poolId,
    amount_a: amountA,
    amount_b: amountB,
    timestamp: Date.now(),
    nonce: generateNonce(),
  };

  return signTransaction(payload, fromPrivateKey, fromPublicKey);
}

/**
 * Create a signed remove liquidity transaction
 */
export function createSignedRemoveLiquidity(
  fromPublicKey: string,
  fromPrivateKey: string,
  poolId: string,
  lpAmount: number
): SignedTransaction {
  const payload: TransactionPayload = {
    type: "remove_liquidity",
    from: fromPublicKey,
    pool_id: poolId,
    lp_amount: lpAmount,
    timestamp: Date.now(),
    nonce: generateNonce(),
  };

  return signTransaction(payload, fromPrivateKey, fromPublicKey);
}

/**
 * Create a signed stake transaction
 */
export function createSignedStake(
  fromPublicKey: string,
  fromPrivateKey: string,
  amount: number,
  fee: number = 1
): SignedTransaction {
  const payload: TransactionPayload = {
    type: "stake",
    from: fromPublicKey,
    amount,
    fee,
    timestamp: Date.now(),
    nonce: generateNonce(),
  };

  return signTransaction(payload, fromPrivateKey, fromPublicKey);
}

/**
 * Create a signed unstake transaction
 */
export function createSignedUnstake(
  fromPublicKey: string,
  fromPrivateKey: string,
  amount: number,
  fee: number = 1
): SignedTransaction {
  const payload: TransactionPayload = {
    type: "unstake",
    from: fromPublicKey,
    amount,
    fee,
    timestamp: Date.now(),
    nonce: generateNonce(),
  };

  return signTransaction(payload, fromPrivateKey, fromPublicKey);
}

/**
 * Create a signed faucet request
 */
export function createSignedFaucetRequest(
  publicKey: string,
  privateKey: string
): SignedTransaction {
  const payload: TransactionPayload = {
    type: "faucet",
    from: publicKey,
    timestamp: Date.now(),
    nonce: generateNonce(),
  };

  return signTransaction(payload, privateKey, publicKey);
}

/**
 * Create a signed burn transaction
 * Sends tokens to the official burn address where they are permanently destroyed
 */
export function createSignedBurn(
  fromPublicKey: string,
  fromPrivateKey: string,
  amount: number,
  fee: number = 1,
  token: string = "XRGE"
): SignedTransaction {
  const payload: TransactionPayload = {
    type: "transfer",
    from: fromPublicKey,
    to: BURN_ADDRESS,
    amount,
    fee,
    token,
    timestamp: Date.now(),
    nonce: generateNonce(),
  };

  return signTransaction(payload, fromPrivateKey, fromPublicKey);
}

// ============================================
// NFT signing helpers
// ============================================

export function createSignedNftCreateCollection(
  publicKey: string,
  privateKey: string,
  symbol: string,
  name: string,
  opts: { maxSupply?: number; royaltyBps?: number; image?: string; description?: string } = {}
): SignedTransaction {
  const payload: TransactionPayload = {
    type: "nft_create_collection",
    from: publicKey,
    symbol,
    name,
    fee: 50,
    maxSupply: opts.maxSupply,
    royaltyBps: opts.royaltyBps,
    image: opts.image,
    description: opts.description,
    timestamp: Date.now(),
    nonce: generateNonce(),
  };
  return signTransaction(payload, privateKey, publicKey);
}

export function createSignedNftMint(
  publicKey: string,
  privateKey: string,
  collectionId: string,
  name: string,
  opts: { metadataUri?: string; attributes?: unknown } = {}
): SignedTransaction {
  const payload: TransactionPayload = {
    type: "nft_mint",
    from: publicKey,
    collectionId,
    name,
    fee: 5,
    metadataUri: opts.metadataUri,
    attributes: opts.attributes,
    timestamp: Date.now(),
    nonce: generateNonce(),
  };
  return signTransaction(payload, privateKey, publicKey);
}

export function createSignedNftBatchMint(
  publicKey: string,
  privateKey: string,
  collectionId: string,
  names: string[],
  opts: { uris?: string[]; attributes?: unknown[]; /** @deprecated alias of attributes */ batchAttributes?: unknown[] } = {}
): SignedTransaction {
  const payload: TransactionPayload = {
    type: "nft_batch_mint",
    from: publicKey,
    collectionId,
    names,
    fee: 5 * names.length,
    uris: opts.uris,
    // The node reads per-NFT batch attributes only from `attributes` (v2_binding nft_batch_mint).
    attributes: opts.attributes ?? opts.batchAttributes,
    timestamp: Date.now(),
    nonce: generateNonce(),
  };
  return signTransaction(payload, privateKey, publicKey);
}

export function createSignedNftTransfer(
  publicKey: string,
  privateKey: string,
  collectionId: string,
  tokenId: number,
  toPublicKey: string,
  salePrice?: number
): SignedTransaction {
  const payload: TransactionPayload = {
    type: "nft_transfer",
    from: publicKey,
    collectionId,
    tokenId,
    to: toPublicKey,
    fee: 1,
    salePrice,
    timestamp: Date.now(),
    nonce: generateNonce(),
  };
  return signTransaction(payload, privateKey, publicKey);
}

export function createSignedNftBurn(
  publicKey: string,
  privateKey: string,
  collectionId: string,
  tokenId: number
): SignedTransaction {
  const payload: TransactionPayload = {
    type: "nft_burn",
    from: publicKey,
    collectionId,
    tokenId,
    fee: 0.1,
    timestamp: Date.now(),
    nonce: generateNonce(),
  };
  return signTransaction(payload, privateKey, publicKey);
}

export function createSignedNftLock(
  publicKey: string,
  privateKey: string,
  collectionId: string,
  tokenId: number,
  locked: boolean
): SignedTransaction {
  const payload: TransactionPayload = {
    type: "nft_lock",
    from: publicKey,
    collectionId,
    tokenId,
    locked,
    fee: 0.1,
    timestamp: Date.now(),
    nonce: generateNonce(),
  };
  return signTransaction(payload, privateKey, publicKey);
}

export function createSignedNftFreezeCollection(
  publicKey: string,
  privateKey: string,
  collectionId: string,
  frozen: boolean
): SignedTransaction {
  const payload: TransactionPayload = {
    type: "nft_freeze_collection",
    from: publicKey,
    collectionId,
    frozen,
    fee: 0.1,
    timestamp: Date.now(),
    nonce: generateNonce(),
  };
  return signTransaction(payload, privateKey, publicKey);
}

// ============================================
// Bridge signing helpers
// ============================================

export function createSignedBridgeWithdraw(
  fromPublicKey: string,
  fromPrivateKey: string,
  amountUnits: number,
  evmAddress: string,
  tokenSymbol: string = "qETH",
  fee: number = 0.1,
  // qBTC / qSOL withdrawals carry a Bitcoin / Solana address in evmAddress — it must be
  // signed verbatim, not 0x-prefixed. Set false to skip EVM normalization.
  normalizeEvm: boolean = true
): SignedTransaction {
  const payload: TransactionPayload = {
    type: "bridge_withdraw",
    from: fromPublicKey,
    amount: amountUnits,
    fee,
    tokenSymbol,
    evmAddress: normalizeEvm && !evmAddress.startsWith("0x") ? `0x${evmAddress}` : evmAddress,
    timestamp: Date.now(),
    nonce: generateNonce(),
  };

  return signTransaction(payload, fromPrivateKey, fromPublicKey);
}

/**
 * Check if an address is the burn address
 */
export function isBurnAddress(address: string): boolean {
  return address === BURN_ADDRESS;
}

// ============================================
// Shielded transaction signing helpers
// ============================================

export function createSignedShield(
  publicKey: string,
  privateKey: string,
  amount: number,
  commitment: string
): SignedTransaction {
  const payload: TransactionPayload = {
    type: "shield",
    from: publicKey,
    amount,
    commitment,
    timestamp: Date.now(),
    nonce: generateNonce(),
  };
  return signTransaction(payload, privateKey, publicKey);
}

export function createSignedShieldedTransfer(
  publicKey: string,
  privateKey: string,
  nullifiers: string[],
  outputCommitments: string[],
  proof: string,
  fee: number = 0
): SignedTransaction {
  const payload: TransactionPayload = {
    type: "shielded_transfer",
    from: publicKey,
    nullifiers,
    output_commitments: outputCommitments,
    proof,
    fee,
    timestamp: Date.now(),
    nonce: generateNonce(),
  };
  return signTransaction(payload, privateKey, publicKey);
}

export function createSignedUnshield(
  publicKey: string,
  privateKey: string,
  nullifiers: string[],
  amount: number,
  proof: string
): SignedTransaction {
  const payload: TransactionPayload = {
    type: "unshield",
    from: publicKey,
    nullifiers,
    amount,
    proof,
    timestamp: Date.now(),
    nonce: generateNonce(),
  };
  return signTransaction(payload, privateKey, publicKey);
}

/**
 * ML-DSA-65 account signature of a shielded pool V2 `shield_v2` (hex in, hex out). The bytes are
 * the legacy `encode_tx_for_signing` JSON that the shielded wallet core builds (core/shield-v2-wallet
 * NOTES §6 item 11); the node accepts that unbound form only for `tx_type == "shield_v2"`.
 *
 * This is NOT a general raw signer: it refuses anything that is not exactly a shield_v2 envelope
 * from `publicKey` (version 1, envelope fee 0, only the body and proof set), so it can never be used
 * to sign a transfer or any other transaction.
 */
export function signShieldV2Bytes(bytesHex: string, privateKey: string, publicKey: string): string {
  const bytes = hexToBytes(bytesHex);
  let tx: unknown;
  try {
    tx = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new Error("shield_v2 signing bytes are not a JSON envelope");
  }
  const t = tx as Record<string, unknown>;
  const keys = t && typeof t === "object" && !Array.isArray(t) ? Object.keys(t).join(",") : "";
  if (keys !== "version,tx_type,from_pub_key,nonce,payload,fee") throw new Error("shield_v2 signing bytes: unexpected envelope fields");
  if (t.version !== 1 || t.tx_type !== "shield_v2" || !Number.isSafeInteger(t.nonce) || (t.nonce as number) < 0 || t.fee !== 0) throw new Error("shield_v2 signing bytes: not a shield_v2 envelope");
  if (typeof t.from_pub_key !== "string" || t.from_pub_key.toLowerCase() !== publicKey.toLowerCase())
    throw new Error("shield_v2 signing bytes: not from this wallet's key");
  const payload = t.payload as Record<string, unknown> | null;
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new Error("shield_v2 signing bytes: no payload");
  const hex = (v: unknown, max: number) => typeof v === "string" && v.length > 0 && v.length <= max && v.length % 2 === 0 && /^[0-9a-f]+$/.test(v);
  if (!hex(payload.shield_v2_body, 5092) || (payload.shield_v2_body as string).length !== 5092) throw new Error("shield_v2 signing bytes: bad body");
  if (!hex(payload.shield_v2_proof, 400_000)) throw new Error("shield_v2 signing bytes: bad proof");
  for (const [k, v] of Object.entries(payload))
    if (k !== "shield_v2_body" && k !== "shield_v2_proof" && v !== null) throw new Error(`shield_v2 signing bytes: unexpected payload field ${k}`);
  return bytesToHex(ml_dsa65.sign(bytes, hexToBytes(privateKey)));
}
