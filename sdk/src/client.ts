import {
  createSignedTransfer,
  createSignedTokenCreation,
  createSignedTokenMint,
  createSignedSwap,
  createSignedPoolCreation,
  createSignedAddLiquidity,
  createSignedRemoveLiquidity,
  createSignedStake,
  createSignedUnstake,
  createSignedFaucetRequest,
  createSignedBurn,
  createSignedBridgeWithdraw,
  createSignedNftCreateCollection,
  createSignedNftMint,
  createSignedNftBatchMint,
  createSignedNftTransfer,
  createSignedNftBurn,
  createSignedNftLock,
  createSignedNftFreezeCollection,
  createSignedTokenMetadataUpdate,
  createSignedTokenMetadataClaim,
  createSignedShield,
  createSignedShieldedTransfer,
  createSignedUnshield,
  createSignedPushRegister,
  createSignedPushUnregister,
  signRequest,
  bindWalletToChain,
  ChainIdMismatchError,
  stringifyJson,
} from "./signer.js";
import { hexToBytes, bytesToHex } from "./utils.js";

/**
 * Whether the node's TOKEN_MINTING upgrade applies to the next block, from `/api/stats`
 * (`upgrade_schedule.token_minting` = activation height, `null` = not scheduled). Mintable
 * `create_token` fields and `mint_tokens` are refused by the node until this is true.
 */
export function tokenMintingActive(
  stats: { network_height?: number; upgrade_schedule?: { token_minting?: number | null } | null } | null | undefined
): boolean {
  const at = stats?.upgrade_schedule?.token_minting;
  if (typeof at !== "number" || !Number.isFinite(at)) return false;
  const height = typeof stats?.network_height === "number" ? stats.network_height : -1;
  if (height < 0) return false;
  return height + 1 >= at;
}
import type {
  WalletKeys,
  ApiResponse,
  SignedTransaction,
  NodeStats,
  Block,
  TokenMetadata,
  BalanceResponse,
  LiquidityPool,
  SwapQuote,
  PoolEvent,
  PoolStats,
  NftCollection,
  NftToken,
  Validator,
  ValidatorStatus,
  BridgeConfig,
  BridgeWithdrawal,
  WithdrawalStatus,
  XrgeBridgeConfig,
  TransferParams,
  CreateTokenParams,
  SwapParams,
  CreatePoolParams,
  AddLiquidityParams,
  RemoveLiquidityParams,
  StakeParams,
  CreateNftCollectionParams,
  MintNftParams,
  BatchMintNftParams,
  TransferNftParams,
  BurnNftParams,
  LockNftParams,
  FreezeCollectionParams,
  BridgeWithdrawParams,
  BridgeClaimParams,
  XrgeBridgeClaimParams,
  XrgeBridgeWithdrawParams,
  SwapQuoteParams,
  TokenMetadataUpdateParams,
  TokenHolder,
  NameEntry,
  ResolvedName,
  MailMessage,
  SendMailParams,
  MessengerWallet,
  MessengerConversation,
  MessengerFolder,
  MessengerNewMessageEvent,
  MessengerMessage,
  PriceSnapshot,
  ShieldParams,
  ShieldedTransferParams,
  UnshieldParams,
  ShieldedStats,
  RollupStatus,
  RollupBatchResult,
  RollupSubmitParams,
  RollupSubmitResult,
  MintTokenParams,
  FeeInfo,
  FinalityProof,
} from "./types.js";
import { createShieldedNote, type ShieldedNote } from "./shielded.js";
import { ContractsClient } from "./contracts.js";

type FetchFn = typeof globalThis.fetch;

export interface RougeChainOptions {
  /** Custom fetch implementation (defaults to globalThis.fetch) */
  fetch?: FetchFn;
  /** Optional API key for authenticated endpoints */
  apiKey?: string;
  /**
   * WebSocket constructor for live subscriptions (defaults to globalThis.WebSocket).
   * Pass e.g. the `ws` package on Node versions without a global WebSocket.
   */
  WebSocket?: new (url: string) => unknown;
  /**
   * Exact chain id of the network you intend to sign for ("rougechain-mainnet-1" or
   * "rougechain-devnet-1"). Every payload this client signs carries it as `chainId`, inside the
   * signed bytes, so a signature is only valid on that network. Before the first signature the
   * client checks it once against the node's `GET /api/health` `chain_id` and refuses to sign
   * (`ChainIdMismatchError`, code `CHAIN_ID_MISMATCH`) if they differ.
   *
   * Strongly recommended. Without it the client adopts whatever chain id the node reports, which
   * still binds each signature to one network but cannot catch a client pointed at the wrong node.
   */
  chainId?: string;
}

export class RougeChain {
  /** @internal */ readonly baseUrl: string;
  /** @internal */ readonly fetchFn: FetchFn;
  /** @internal */ readonly headers: Record<string, string>;
  /** @internal */ readonly wsCtor: (new (url: string) => unknown) | undefined;
  /** Chain id configured in the options (undefined = adopt the node's). */
  readonly configuredChainId: string | undefined;
  private chainIdCheck: Promise<string> | null = null;
  private resolvedChainId: string | undefined;

  public readonly nft: NftClient;
  public readonly dex: DexClient;
  public readonly bridge: BridgeClient;
  public readonly mail: MailClient;
  public readonly messenger: MessengerClient;
  public readonly shielded: ShieldedClient;
  public readonly social: SocialClient;
  public readonly contracts: ContractsClient;

  constructor(baseUrl: string, options: RougeChainOptions = {}) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
    this.fetchFn = options.fetch ?? globalThis.fetch.bind(globalThis);
    this.headers = { "Content-Type": "application/json" };
    this.wsCtor =
      options.WebSocket ??
      (typeof globalThis.WebSocket === "function" ? globalThis.WebSocket : undefined);
    if (options.apiKey) {
      this.headers["X-API-Key"] = options.apiKey;
    }
    this.configuredChainId = options.chainId || undefined;

    this.nft = new NftClient(this);
    this.dex = new DexClient(this);
    this.bridge = new BridgeClient(this);
    this.mail = new MailClient(this);
    this.messenger = new MessengerClient(this);
    this.shielded = new ShieldedClient(this);
    this.social = new SocialClient(this);
    this.contracts = new ContractsClient(this);
  }

  // ===== Network binding =====

  /**
   * The chain id this client signs for. Checked against the node once per client instance
   * (`GET /health` → `chain_id`); rejects with {@link ChainIdMismatchError} when the node reports
   * a different chain id than `options.chainId`. Without `options.chainId` the node's is adopted.
   */
  async getChainId(): Promise<string> {
    if (this.resolvedChainId !== undefined) return this.resolvedChainId;
    if (!this.chainIdCheck) {
      this.chainIdCheck = this.fetchReportedChainId().then((reported) => {
        const want = this.configuredChainId;
        if (want !== undefined && reported !== null && reported !== want) {
          throw new ChainIdMismatchError(want, reported);
        }
        const id = want ?? reported;
        if (!id) {
          throw new Error("CHAIN_ID_UNKNOWN: the node did not report a chain id; pass `chainId` in the RougeChain options");
        }
        this.resolvedChainId = id;
        return id;
      });
      // A failed check (node unreachable) is retried on the next signature; a mismatch stays.
      this.chainIdCheck.catch((e) => {
        if (!(e instanceof ChainIdMismatchError)) this.chainIdCheck = null;
      });
    }
    return this.chainIdCheck;
  }

  /** The chain id if already known (configured or checked), without a network round trip. */
  knownChainId(): string | undefined {
    return this.resolvedChainId ?? this.configuredChainId;
  }

  private async fetchReportedChainId(): Promise<string | null> {
    for (const path of ["/health", "/stats"]) {
      try {
        const res = await this.fetchFn(`${this.baseUrl}${path}`, { headers: this.headers });
        if (!res.ok) continue;
        const data = (await res.json()) as { chain_id?: unknown };
        if (typeof data?.chain_id === "string" && data.chain_id) return data.chain_id;
      } catch { /* try the next endpoint */ }
    }
    return null;
  }

  /** @internal `wallet` bound to this client's (checked) chain id, for the signers. */
  async bind<W extends WalletKeys>(wallet: W): Promise<W & { chainId: string }> {
    return bindWalletToChain(wallet, await this.getChainId());
  }

  // ===== Internal helpers =====

  /** @internal */
  async get<T = unknown>(path: string): Promise<T> {
    const res = await this.fetchFn(`${this.baseUrl}${path}`, {
      headers: this.headers,
    });
    if (!res.ok) {
      throw new Error(`GET ${path} failed: ${res.status} ${res.statusText}`);
    }
    return res.json() as Promise<T>;
  }

  /** @internal */
  async post<T = unknown>(path: string, body: unknown): Promise<T> {
    const res = await this.fetchFn(`${this.baseUrl}${path}`, {
      method: "POST",
      headers: this.headers,
      body: stringifyJson(body),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(
        `POST ${path} failed: ${res.status} ${res.statusText} ${text}`
      );
    }
    return res.json() as Promise<T>;
  }

  /** @internal */
  async submitTx(
    endpoint: string,
    signedTx: SignedTransaction
  ): Promise<ApiResponse> {
    try {
      const raw = await this.post<Record<string, unknown>>(endpoint, signedTx);
      const { success, error, ...rest } = raw;
      return {
        success: success as boolean,
        error: error as string | undefined,
        data: Object.keys(rest).length > 0 ? rest : undefined,
      };
    } catch (e) {
      return {
        success: false,
        error: e instanceof Error ? e.message : String(e),
      };
    }
  }

  // ===== Stats & Health =====

  async getStats(): Promise<NodeStats> {
    return this.get<NodeStats>("/stats");
  }

  async getHealth(): Promise<{ status: string; chain_id: string; height: number }> {
    return this.get("/health");
  }

  // ===== Blocks =====

  async getBlocks(opts: { limit?: number } = {}): Promise<Block[]> {
    const q = opts.limit ? `?limit=${opts.limit}` : "";
    const data = await this.get<{ blocks: Block[] }>(`/blocks${q}`);
    return data.blocks;
  }

  async getBlocksSummary(
    range: "1h" | "24h" | "7d" = "24h"
  ): Promise<unknown> {
    return this.get(`/blocks/summary?range=${range}`);
  }

  // ===== Balance =====

  async getBalance(publicKey: string): Promise<BalanceResponse> {
    return this.get<BalanceResponse>(`/balance/${publicKey}`);
  }

  async getTokenBalance(publicKey: string, token: string): Promise<number> {
    const data = await this.get<{ balance: number }>(
      `/balance/${publicKey}/${token}`
    );
    return data.balance;
  }

  // ===== Transactions =====

  async getTransactions(
    opts: { limit?: number; offset?: number } = {}
  ): Promise<unknown> {
    const params = new URLSearchParams();
    if (opts.limit) params.set("limit", String(opts.limit));
    if (opts.offset) params.set("offset", String(opts.offset));
    const q = params.toString();
    return this.get(`/txs${q ? `?${q}` : ""}`);
  }

  // ===== Tokens =====

  async getTokens(): Promise<TokenMetadata[]> {
    const data = await this.get<{ tokens: TokenMetadata[]; success: boolean }>(
      "/tokens"
    );
    return data.tokens;
  }

  async getTokenMetadata(symbol: string): Promise<TokenMetadata> {
    return this.get<TokenMetadata>(`/token/${symbol}/metadata`);
  }

  async getTokenHolders(
    symbol: string
  ): Promise<TokenHolder[]> {
    const data = await this.get<{ holders: TokenHolder[] }>(
      `/token/${symbol}/holders`
    );
    return data.holders;
  }

  async getTokenTransactions(
    symbol: string
  ): Promise<unknown> {
    return this.get(`/token/${symbol}/transactions`);
  }

  // ===== Validators =====

  async getValidators(): Promise<Validator[]> {
    const data = await this.get<{ validators: Validator[] }>("/validators");
    return data.validators;
  }

  async getValidatorStats(): Promise<unknown> {
    return this.get("/validators/stats");
  }

  /**
   * One-shot validator health for a key: balance, stake (+tier), active-set
   * membership, and blocks proposed. Mirrors the `rougechain validator-status`
   * CLI diagnostic. Minimum stake is 10,000 XRGE. Reads camelCase fields from
   * /validators (tolerating snake_case too).
   */
  async getValidatorStatus(publicKey: string): Promise<ValidatorStatus> {
    const [bal, vals] = await Promise.all([
      this.getBalance(publicKey),
      this.get<{ validators: Array<Record<string, unknown>> }>("/validators"),
    ]);
    const entry = (vals.validators ?? []).find(
      (v) => (v.publicKey ?? v.public_key) === publicKey,
    );
    const staked = entry ? Number(entry.stake ?? 0) : 0;
    const tier =
      staked >= 1_000_000 ? "genesis"
      : staked >= 100_000 ? "operator"
      : staked >= 10_000 ? "standard"
      : "none";
    const status = entry ? String(entry.status ?? "unknown") : "not registered";
    return {
      publicKey,
      balance: bal.balance,
      staked,
      tier,
      status,
      inActiveSet: status === "active",
      blocksProposed: entry
        ? Number(entry.blocksProposed ?? entry.blocks_proposed ?? 0)
        : 0,
      meetsMinimum: staked >= 10_000,
    };
  }

  async getFinality(): Promise<{
    finalized_height: number;
    tip_height: number;
    total_stake: number;
    finalized_stake: number;
  }> {
    return this.get("/finality");
  }

  // ===== EIP-1559 Fee Info =====

  /** Get current EIP-1559 fee information including base fee and suggestions. */
  async getFeeInfo(): Promise<FeeInfo> {
    return this.get<FeeInfo>("/fee");
  }

  // ===== BFT Finality Proofs =====

  /**
   * Get a BFT finality proof for a specific block height.
   * Returns the aggregated precommit votes that prove ≥2/3 validator stake agreed.
   */
  async getFinalityProof(height: number): Promise<{
    success: boolean;
    proof?: FinalityProof;
    error?: string;
  }> {
    return this.get(`/finality/${height}`);
  }

  // ===== Peers =====

  async getPeers(): Promise<string[]> {
    const data = await this.get<{ peers: string[] }>("/peers");
    return data.peers;
  }

  // ===== Burned =====

  async getBurnedTokens(): Promise<{
    burned: Record<string, number>;
    total_xrge_burned: number;
  }> {
    return this.get("/burned");
  }

  // ===== Address Resolution =====

  /**
   * Resolve a rouge1… address to its public key, or a public key to its rouge1 address.
   * Uses the persistent on-chain address index for O(1) lookups.
   */
  async resolveAddress(input: string): Promise<{
    success: boolean;
    address?: string;
    publicKey?: string;
    balance?: number;
    error?: string;
  }> {
    return this.get(`/resolve/${encodeURIComponent(input)}`);
  }

  // ===== Nonce =====

  /** Get the current sequential nonce for an account. */
  async getNonce(publicKey: string): Promise<{
    nonce: number;
    next_nonce: number;
  }> {
    return this.get(`/account/${encodeURIComponent(publicKey)}/nonce`);
  }

  // ===== Push Notifications (PQC-signed) =====

  /** Register an Expo push token — signed by wallet to prove ownership. */
  async registerPushToken(wallet: WalletKeys, pushToken: string, platform = "expo"): Promise<ApiResponse> {
    const tx = createSignedPushRegister(await this.bind(wallet), pushToken, platform);
    return this.submitTx("/push/register", tx);
  }

  /** Unregister push notifications — signed by wallet to prove ownership. */
  async unregisterPushToken(wallet: WalletKeys): Promise<ApiResponse> {
    const tx = createSignedPushUnregister(await this.bind(wallet));
    return this.submitTx("/push/unregister", tx);
  }

  // ===== Write operations =====

  async transfer(
    wallet: WalletKeys,
    params: TransferParams
  ): Promise<ApiResponse> {
    const tx = createSignedTransfer(
      await this.bind(wallet),
      params.to,
      params.amount,
      params.fee,
      params.token
    );
    return this.submitTx("/v2/transfer", tx);
  }

  /**
   * Create a token (`create_token`, 100 XRGE). With `mintable: true` (and optional `maxSupply`)
   * the creator can mint more later with {@link mintTokens} — node TOKEN_MINTING upgrade only;
   * check {@link isTokenMintingActive} first. Invalid mint options resolve to `{ success: false }`.
   */
  async createToken(
    wallet: WalletKeys,
    params: CreateTokenParams
  ): Promise<ApiResponse> {
    let tx: SignedTransaction;
    try {
      tx = createSignedTokenCreation(
        await this.bind(wallet),
        params.name,
        params.symbol,
        params.totalSupply,
        params.fee,
        params.image,
        { mintable: params.mintable, maxSupply: params.maxSupply, description: params.description }
      );
    } catch (e) {
      return { success: false, error: e instanceof Error ? e.message : String(e) };
    }
    return this.submitTx("/v2/token/create", tx);
  }

  async stake(
    wallet: WalletKeys,
    params: StakeParams
  ): Promise<ApiResponse> {
    const tx = createSignedStake(await this.bind(wallet), params.amount, params.fee);
    return this.submitTx("/v2/stake", tx);
  }

  async unstake(
    wallet: WalletKeys,
    params: StakeParams
  ): Promise<ApiResponse> {
    const tx = createSignedUnstake(await this.bind(wallet), params.amount, params.fee);
    return this.submitTx("/v2/unstake", tx);
  }

  async faucet(wallet: WalletKeys): Promise<ApiResponse> {
    const tx = createSignedFaucetRequest(await this.bind(wallet));
    return this.submitTx("/v2/faucet", tx);
  }

  async burn(
    wallet: WalletKeys,
    amount: number,
    fee = 1,
    token = "XRGE"
  ): Promise<ApiResponse> {
    const tx = createSignedBurn(await this.bind(wallet), amount, fee, token);
    return this.submitTx("/v2/transfer", tx);
  }

  async updateTokenMetadata(
    wallet: WalletKeys,
    params: TokenMetadataUpdateParams
  ): Promise<ApiResponse> {
    const tx = createSignedTokenMetadataUpdate(await this.bind(wallet), params.symbol, {
      image: params.image,
      description: params.description,
      website: params.website,
      twitter: params.twitter,
      discord: params.discord,
    });
    return this.submitTx("/v2/token/metadata/update", tx);
  }

  async claimTokenMetadata(
    wallet: WalletKeys,
    tokenSymbol: string
  ): Promise<ApiResponse> {
    const tx = createSignedTokenMetadataClaim(await this.bind(wallet), tokenSymbol);
    return this.submitTx("/v2/token/metadata/claim", tx);
  }

  /**
   * Mint more of a mintable token (`mint_tokens`, signed; node TOKEN_MINTING upgrade). Creator
   * only; the node enforces the max supply and charges 1 XRGE. Errors (not creator, not
   * mintable, exceeds max supply, not active yet) resolve to `{ success: false, error }`.
   */
  async mintTokens(
    wallet: WalletKeys,
    params: MintTokenParams
  ): Promise<ApiResponse> {
    let tx: SignedTransaction;
    try {
      tx = createSignedTokenMint(await this.bind(wallet), params.symbol, params.amount, params.fee, params.accountNonce);
    } catch (e) {
      return { success: false, error: e instanceof Error ? e.message : String(e) };
    }
    return this.submitTx("/v2/token/mint", tx);
  }

  /** Whether the node's TOKEN_MINTING upgrade is active for the next block (see {@link tokenMintingActive}). */
  async isTokenMintingActive(): Promise<boolean> {
    return tokenMintingActive(await this.getStats());
  }

  // ===== WebSocket =====

  /**
   * Connect to the node's WebSocket and optionally subscribe to specific topics.
   * Topics: "blocks", "transactions", "stats", "account:<pubkey>", "token:<symbol>"
   *
   * @example
   * const ws = client.connectWebSocket(["blocks", "account:abc123"]);
   * ws.onmessage = (e) => console.log(JSON.parse(e.data));
   */
  connectWebSocket(topics?: string[]): WebSocket {
    const wsUrl = this.baseUrl.replace(/^http/, "ws") + "/ws";
    const ws = new WebSocket(wsUrl);
    if (topics && topics.length > 0) {
      ws.addEventListener("open", () => {
        ws.send(JSON.stringify({ subscribe: topics }));
      });
    }
    return ws;
  }

  // ===== Rollup =====

  /** Get the current rollup accumulator status. */
  async getRollupStatus(): Promise<RollupStatus> {
    const data = await this.get<{ rollup: RollupStatus }>("/v2/rollup/status");
    return data.rollup;
  }

  /** Submit a transfer into the rollup batch accumulator. */
  async submitRollupTransfer(
    params: RollupSubmitParams
  ): Promise<RollupSubmitResult> {
    return this.post<RollupSubmitResult>("/v2/rollup/submit", params);
  }

  /** Get the result of a completed rollup batch by ID. */
  async getRollupBatch(batchId: number): Promise<RollupBatchResult> {
    const data = await this.get<{ batch: RollupBatchResult }>(
      `/v2/rollup/batch/${batchId}`
    );
    return data.batch;
  }
}

// ===== NFT Sub-client =====

class NftClient {
  constructor(private readonly rc: RougeChain) {}

  // Queries

  async getCollections(): Promise<NftCollection[]> {
    const data = await this.rc.get<{ collections: NftCollection[] }>(
      "/nft/collections"
    );
    return data.collections;
  }

  async getCollection(collectionId: string): Promise<NftCollection> {
    return this.rc.get<NftCollection>(
      `/nft/collection/${encodeURIComponent(collectionId)}`
    );
  }

  /**
   * Poll until a collection exists on-chain (i.e. the create tx has been mined).
   * Useful after `createCollection` since the tx goes to the mempool first.
   * @returns the collection once found, or throws after the timeout.
   */
  async waitForCollection(
    collectionId: string,
    opts: { timeoutMs?: number; pollMs?: number } = {}
  ): Promise<NftCollection> {
    const timeout = opts.timeoutMs ?? 30_000;
    const poll = opts.pollMs ?? 1_000;
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      try {
        return await this.getCollection(collectionId);
      } catch {
        await new Promise((r) => setTimeout(r, poll));
      }
    }
    throw new Error(
      `Collection "${collectionId}" not found after ${timeout}ms — the create transaction may not have been mined yet`
    );
  }

  async getTokens(
    collectionId: string,
    opts: { limit?: number; offset?: number } = {}
  ): Promise<{ tokens: NftToken[]; total: number }> {
    const params = new URLSearchParams();
    if (opts.limit !== undefined) params.set("limit", String(opts.limit));
    if (opts.offset !== undefined) params.set("offset", String(opts.offset));
    const q = params.toString();
    return this.rc.get(
      `/nft/collection/${encodeURIComponent(collectionId)}/tokens${q ? `?${q}` : ""}`
    );
  }

  async getToken(
    collectionId: string,
    tokenId: number
  ): Promise<NftToken> {
    return this.rc.get<NftToken>(
      `/nft/token/${encodeURIComponent(collectionId)}/${tokenId}`
    );
  }

  async getByOwner(pubkey: string): Promise<NftToken[]> {
    const data = await this.rc.get<{ nfts: NftToken[] }>(
      `/nft/owner/${encodeURIComponent(pubkey)}`
    );
    return data.nfts;
  }

  // Write operations

  async createCollection(
    wallet: WalletKeys,
    params: CreateNftCollectionParams
  ): Promise<ApiResponse> {
    const tx = createSignedNftCreateCollection(await this.rc.bind(wallet), params.symbol, params.name, {
      maxSupply: params.maxSupply,
      royaltyBps: params.royaltyBps,
      royaltyRecipient: params.royaltyRecipient,
      image: params.image,
      description: params.description,
      publicMint: params.publicMint,
      mintPrice: params.mintPrice,
      tokenGateSymbol: params.tokenGateSymbol,
      tokenGateAmount: params.tokenGateAmount,
      discountPct: params.discountPct,
      lockedArt: params.lockedArt,
      artAttributes: params.artAttributes,
    });
    return this.rc.submitTx("/v2/nft/collection/create", tx);
  }

  async mint(
    wallet: WalletKeys,
    params: MintNftParams
  ): Promise<ApiResponse> {
    // A locked edition needs no name or art: the node writes the collection's own.
    const tx = createSignedNftMint(await this.rc.bind(wallet), params.collectionId, params.name ?? "", {
      metadataUri: params.metadataUri,
      attributes: params.attributes,
    });
    return this.rc.submitTx("/v2/nft/mint", tx);
  }

  async batchMint(
    wallet: WalletKeys,
    params: BatchMintNftParams
  ): Promise<ApiResponse> {
    const tx = createSignedNftBatchMint(
      await this.rc.bind(wallet),
      params.collectionId,
      params.names,
      { uris: params.uris, attributes: params.attributes ?? params.batchAttributes }
    );
    return this.rc.submitTx("/v2/nft/batch-mint", tx);
  }

  async transfer(
    wallet: WalletKeys,
    params: TransferNftParams
  ): Promise<ApiResponse> {
    const tx = createSignedNftTransfer(
      await this.rc.bind(wallet),
      params.collectionId,
      params.tokenId,
      params.to,
      params.salePrice
    );
    return this.rc.submitTx("/v2/nft/transfer", tx);
  }

  async burn(
    wallet: WalletKeys,
    params: BurnNftParams
  ): Promise<ApiResponse> {
    const tx = createSignedNftBurn(await this.rc.bind(wallet), params.collectionId, params.tokenId);
    return this.rc.submitTx("/v2/nft/burn", tx);
  }

  async lock(
    wallet: WalletKeys,
    params: LockNftParams
  ): Promise<ApiResponse> {
    const tx = createSignedNftLock(
      await this.rc.bind(wallet),
      params.collectionId,
      params.tokenId,
      params.locked
    );
    return this.rc.submitTx("/v2/nft/lock", tx);
  }

  async freezeCollection(
    wallet: WalletKeys,
    params: FreezeCollectionParams
  ): Promise<ApiResponse> {
    const tx = createSignedNftFreezeCollection(
      await this.rc.bind(wallet),
      params.collectionId,
      params.frozen
    );
    return this.rc.submitTx("/v2/nft/freeze-collection", tx);
  }
}

// ===== DEX Sub-client =====

class DexClient {
  constructor(private readonly rc: RougeChain) {}

  // Queries

  async getPools(): Promise<LiquidityPool[]> {
    const data = await this.rc.get<{ pools: LiquidityPool[] }>("/pools");
    return data.pools;
  }

  async getPool(poolId: string): Promise<LiquidityPool> {
    return this.rc.get<LiquidityPool>(`/pool/${poolId}`);
  }

  async getPoolEvents(poolId: string): Promise<PoolEvent[]> {
    const data = await this.rc.get<{ events: PoolEvent[] }>(
      `/pool/${poolId}/events`
    );
    return data.events;
  }

  async getPriceHistory(poolId: string): Promise<PriceSnapshot[]> {
    const data = await this.rc.get<{ prices: PriceSnapshot[] }>(
      `/pool/${poolId}/prices`
    );
    return data.prices;
  }

  async getPoolStats(poolId: string): Promise<PoolStats> {
    return this.rc.get<PoolStats>(`/pool/${poolId}/stats`);
  }

  async quote(params: SwapQuoteParams): Promise<SwapQuote> {
    return this.rc.post<SwapQuote>("/swap/quote", {
      pool_id: params.poolId,
      token_in: params.tokenIn,
      token_out: params.tokenOut,
      amount_in: params.amountIn,
    });
  }

  // Write operations

  async swap(
    wallet: WalletKeys,
    params: SwapParams
  ): Promise<ApiResponse> {
    const tx = createSignedSwap(
      await this.rc.bind(wallet),
      params.tokenIn,
      params.tokenOut,
      params.amountIn,
      params.minAmountOut
    );
    return this.rc.submitTx("/v2/swap/execute", tx);
  }

  async createPool(
    wallet: WalletKeys,
    params: CreatePoolParams
  ): Promise<ApiResponse> {
    const tx = createSignedPoolCreation(
      await this.rc.bind(wallet),
      params.tokenA,
      params.tokenB,
      params.amountA,
      params.amountB
    );
    return this.rc.submitTx("/v2/pool/create", tx);
  }

  async addLiquidity(
    wallet: WalletKeys,
    params: AddLiquidityParams
  ): Promise<ApiResponse> {
    const tx = createSignedAddLiquidity(
      await this.rc.bind(wallet),
      params.poolId,
      params.amountA,
      params.amountB
    );
    return this.rc.submitTx("/v2/pool/add-liquidity", tx);
  }

  async removeLiquidity(
    wallet: WalletKeys,
    params: RemoveLiquidityParams
  ): Promise<ApiResponse> {
    const tx = createSignedRemoveLiquidity(await this.rc.bind(wallet), params.poolId, params.lpAmount);
    return this.rc.submitTx("/v2/pool/remove-liquidity", tx);
  }
}

// ===== Bridge Sub-client =====

/**
 * Normalize a withdrawal record into BridgeWithdrawal. The ETH endpoint returns
 * camelCase and the XRGE endpoint returns snake_case; this accepts either.
 */
function normalizeBridgeWithdrawal(raw: Record<string, unknown>): BridgeWithdrawal {
  const pick = <T>(camel: string, snake: string): T | undefined =>
    (raw[camel] ?? raw[snake]) as T | undefined;
  return {
    txId: (pick<string>("txId", "tx_id") ?? "") as string,
    evmAddress: (pick<string>("evmAddress", "evm_address") ?? "") as string,
    amountUnits: (pick<number>("amountUnits", "amount_units") ?? (raw.amount as number) ?? 0),
    createdAt: (pick<number>("createdAt", "created_at") ?? 0),
    ownerPubkey: (pick<string>("ownerPubkey", "owner_pubkey") ?? "") as string,
    tokenSymbol: (pick<string>("tokenSymbol", "token_symbol") ?? "qETH") as string,
    status: ((raw.status as string) ?? "pending") as WithdrawalStatus,
    attempts: (raw.attempts as number) ?? 0,
    lastError: pick<string>("lastError", "last_error"),
  };
}

class BridgeClient {
  constructor(private readonly rc: RougeChain) {}

  async getConfig(): Promise<BridgeConfig> {
    try {
      const data = await this.rc.get<Record<string, unknown>>("/bridge/config");
      return {
        enabled: data.enabled === true,
        custodyAddress: data.custodyAddress as string | undefined,
        chainId: (data.chainId as number) ?? 84532,
        supportedTokens: data.supportedTokens as string[] | undefined,
      };
    } catch {
      return { enabled: false, chainId: 84532 };
    }
  }

  /** List pending ETH/qETH/qUSDC withdrawals with relayer release status. */
  async getWithdrawals(): Promise<BridgeWithdrawal[]> {
    const data = await this.rc.get<{ withdrawals: Record<string, unknown>[] }>(
      "/bridge/withdrawals"
    );
    return (data.withdrawals ?? []).map(normalizeBridgeWithdrawal);
  }

  /** Withdraw qETH/qUSDC — signed client-side, private key never sent to server */
  async withdraw(
    wallet: WalletKeys,
    params: BridgeWithdrawParams
  ): Promise<ApiResponse> {
    try {
      const tokenSymbol = params.tokenSymbol ?? "qETH";
      const signed = createSignedBridgeWithdraw(
        await this.rc.bind(wallet),
        params.amount,
        params.evmAddress,
        tokenSymbol,
        params.fee
      );
      const data = await this.rc.post<Record<string, unknown>>(
        "/bridge/withdraw",
        {
          fromPublicKey: wallet.publicKey,
          amountUnits: params.amount,
          evmAddress: signed.payload.evmAddress,
          signature: signed.signature,
          payload: signed.payload,
        }
      );
      return {
        success: data.success === true,
        error: data.error as string | undefined,
        data,
      };
    } catch (e) {
      return {
        success: false,
        error: e instanceof Error ? e.message : String(e),
      };
    }
  }

  /** Claim qETH or qUSDC after depositing on Base Sepolia */
  async claim(params: BridgeClaimParams): Promise<ApiResponse> {
    try {
      const data = await this.rc.post<Record<string, unknown>>(
        "/bridge/claim",
        {
          evmTxHash: params.evmTxHash.startsWith("0x")
            ? params.evmTxHash
            : `0x${params.evmTxHash}`,
          evmAddress: params.evmAddress.startsWith("0x")
            ? params.evmAddress
            : `0x${params.evmAddress}`,
          evmSignature: params.evmSignature,
          recipientRougechainPubkey: params.recipientPubkey,
          token: params.token ?? "ETH",
        }
      );
      return {
        success: data.success === true,
        error: data.error as string | undefined,
        data,
      };
    } catch (e) {
      return {
        success: false,
        error: e instanceof Error ? e.message : String(e),
      };
    }
  }

  // ── XRGE Bridge ──

  async getXrgeConfig(): Promise<XrgeBridgeConfig> {
    try {
      const data = await this.rc.get<Record<string, unknown>>("/bridge/xrge/config");
      return {
        enabled: data.enabled === true,
        vaultAddress: data.vaultAddress as string | undefined,
        tokenAddress: data.tokenAddress as string | undefined,
        chainId: (data.chainId as number) ?? 84532,
      };
    } catch {
      return { enabled: false, chainId: 84532 };
    }
  }

  async claimXrge(params: XrgeBridgeClaimParams): Promise<ApiResponse> {
    try {
      const data = await this.rc.post<Record<string, unknown>>(
        "/bridge/xrge/claim",
        {
          evmTxHash: params.evmTxHash.startsWith("0x")
            ? params.evmTxHash
            : `0x${params.evmTxHash}`,
          evmAddress: params.evmAddress.startsWith("0x")
            ? params.evmAddress
            : `0x${params.evmAddress}`,
          amount: params.amount,
          recipientRougechainPubkey: params.recipientPubkey,
        }
      );
      return {
        success: data.success === true,
        error: data.error as string | undefined,
        data,
      };
    } catch (e) {
      return { success: false, error: e instanceof Error ? e.message : String(e) };
    }
  }

  async withdrawXrge(
    wallet: WalletKeys,
    params: XrgeBridgeWithdrawParams
  ): Promise<ApiResponse> {
    try {
      const signed = createSignedBridgeWithdraw(
        await this.rc.bind(wallet),
        params.amount,
        params.evmAddress,
        "XRGE",
        0.1
      );
      const data = await this.rc.post<Record<string, unknown>>(
        "/bridge/xrge/withdraw",
        {
          fromPublicKey: wallet.publicKey,
          amount: params.amount,
          evmAddress: signed.payload.evmAddress,
          signature: signed.signature,
          payload: signed.payload,
        }
      );
      return {
        success: data.success === true,
        error: data.error as string | undefined,
        data,
      };
    } catch (e) {
      return { success: false, error: e instanceof Error ? e.message : String(e) };
    }
  }

  /** List pending XRGE withdrawals with relayer release status. */
  async getXrgeWithdrawals(): Promise<BridgeWithdrawal[]> {
    try {
      const data = await this.rc.get<{ withdrawals: Record<string, unknown>[] }>(
        "/bridge/xrge/withdrawals"
      );
      return (data.withdrawals ?? []).map(normalizeBridgeWithdrawal);
    } catch {
      return [];
    }
  }
}

// ===== Mail Sub-client =====

class MailClient {
  constructor(private readonly rc: RougeChain) {}

  // --- Name Registry (signed) ---

  async registerName(wallet: WalletKeys, name: string, walletId: string): Promise<ApiResponse> {
    const signed = signRequest(await this.rc.bind(wallet), { name, walletId });
    return this.rc.submitTx("/v2/names/register", signed);
  }

  async resolveName(name: string): Promise<ResolvedName | null> {
    try {
      const data = await this.rc.get<{ success: boolean; entry?: NameEntry; wallet?: ResolvedName["wallet"] }>(
        `/names/resolve/${encodeURIComponent(name.toLowerCase())}`
      );
      if (!data.success) return null;
      return { entry: data.entry, wallet: data.wallet };
    } catch {
      return null;
    }
  }

  async reverseLookup(walletId: string): Promise<string | null> {
    try {
      const data = await this.rc.get<{ name?: string }>(
        `/names/reverse/${encodeURIComponent(walletId)}`
      );
      return data.name || null;
    } catch {
      return null;
    }
  }

  async releaseName(wallet: WalletKeys, name: string): Promise<ApiResponse> {
    const signed = signRequest(await this.rc.bind(wallet), { name });
    return this.rc.submitTx("/v2/names/release", signed);
  }

  // --- Mail (signed) ---

  async send(wallet: WalletKeys, params: SendMailParams): Promise<ApiResponse> {
    const sigPayload = params.encrypted_subject + "|" + params.encrypted_body
      + (params.encrypted_attachment ? "|" + params.encrypted_attachment : "");
    let contentSig = params.content_signature || "";
    if (!contentSig && wallet.privateKey) {
      try {
        const { ml_dsa65 } = await import("@noble/post-quantum/ml-dsa.js");
        const privKey = typeof wallet.privateKey === "string" ? hexToBytes(wallet.privateKey) : wallet.privateKey;
        const sigBytes = ml_dsa65.sign(
          new TextEncoder().encode(sigPayload),
          privKey,
        );
        contentSig = bytesToHex(sigBytes);
      } catch { /* signature optional — daemon accepts empty */ }
    }
    const signed = signRequest(await this.rc.bind(wallet), {
      fromWalletId: params.from,
      toWalletIds: [params.to],
      subjectEncrypted: params.encrypted_subject,
      bodyEncrypted: params.encrypted_body,
      attachmentEncrypted: params.encrypted_attachment,
      contentSignature: contentSig,
      replyToId: params.reply_to_id,
      hasAttachment: !!params.encrypted_attachment,
    });
    return this.rc.submitTx("/v2/mail/send", signed);
  }

  async getInbox(wallet: WalletKeys): Promise<MailMessage[]> {
    const signed = signRequest(await this.rc.bind(wallet), { folder: "inbox" });
    try {
      const data = await this.rc.post<{ messages: MailMessage[] }>("/v2/mail/folder", signed);
      return data.messages ?? [];
    } catch { return []; }
  }

  async getSent(wallet: WalletKeys): Promise<MailMessage[]> {
    const signed = signRequest(await this.rc.bind(wallet), { folder: "sent" });
    try {
      const data = await this.rc.post<{ messages: MailMessage[] }>("/v2/mail/folder", signed);
      return data.messages ?? [];
    } catch { return []; }
  }

  async getTrash(wallet: WalletKeys): Promise<MailMessage[]> {
    const signed = signRequest(await this.rc.bind(wallet), { folder: "trash" });
    try {
      const data = await this.rc.post<{ messages: MailMessage[] }>("/v2/mail/folder", signed);
      return data.messages ?? [];
    } catch { return []; }
  }

  async getMessage(wallet: WalletKeys, messageId: string): Promise<MailMessage | null> {
    const signed = signRequest(await this.rc.bind(wallet), { messageId });
    try {
      const data = await this.rc.post<{ success: boolean; message: MailMessage }>("/v2/mail/message", signed);
      return data.message ?? null;
    } catch { return null; }
  }

  async move(wallet: WalletKeys, messageId: string, folder: string): Promise<ApiResponse> {
    const signed = signRequest(await this.rc.bind(wallet), { messageId, folder });
    return this.rc.submitTx("/v2/mail/move", signed);
  }

  async markRead(wallet: WalletKeys, messageId: string): Promise<ApiResponse> {
    const signed = signRequest(await this.rc.bind(wallet), { messageId });
    return this.rc.submitTx("/v2/mail/read", signed);
  }

  async delete(wallet: WalletKeys, messageId: string): Promise<ApiResponse> {
    const signed = signRequest(await this.rc.bind(wallet), { messageId });
    return this.rc.submitTx("/v2/mail/delete", signed);
  }
}

// ===== Messenger Sub-client =====

/**
 * The node returns conversation members as `participant_ids`; earlier SDK types called
 * the field `participants`, so apps reading `participants` saw no members at all.
 * Fill in both so either name works.
 */
function normalizeConversation(c: Partial<MessengerConversation>): MessengerConversation {
  const ids = c.participant_ids ?? c.participants ?? [];
  return { ...c, participant_ids: ids, participants: ids } as MessengerConversation;
}

class MessengerClient {
  constructor(private readonly rc: RougeChain) {}

  async getWallets(): Promise<MessengerWallet[]> {
    const data = await this.rc.get<{ wallets: MessengerWallet[] }>("/messenger/wallets");
    return data.wallets ?? [];
  }

  async registerWallet(wallet: WalletKeys, opts: {
    id: string;
    displayName: string;
    signingPublicKey: string;
    encryptionPublicKey: string;
    discoverable?: boolean;
    /** Optional base64 data-URI avatar shared via the directory so peers can render it. */
    avatarUrl?: string;
  }): Promise<ApiResponse> {
    const signed = signRequest(await this.rc.bind(wallet), {
      id: opts.id,
      displayName: opts.displayName,
      signingPublicKey: opts.signingPublicKey,
      encryptionPublicKey: opts.encryptionPublicKey,
      discoverable: opts.discoverable ?? true,
      ...(opts.avatarUrl ? { avatarUrl: opts.avatarUrl } : {}),
    });
    return this.rc.submitTx("/v2/messenger/wallets/register", signed);
  }

  /**
   * List your conversations. `folder`: "inbox" (default), "trash" (conversations you
   * deleted, recoverable for 30 days) or "all".
   */
  async getConversations(wallet: WalletKeys, opts: { folder?: MessengerFolder } = {}): Promise<MessengerConversation[]> {
    const signed = signRequest(await this.rc.bind(wallet), opts.folder ? { folder: opts.folder } : {});
    try {
      const data = await this.rc.post<{ conversations: Partial<MessengerConversation>[] }>(
        "/v2/messenger/conversations/list", signed
      );
      return (data.conversations ?? []).map(normalizeConversation);
    } catch { return []; }
  }

  async createConversation(wallet: WalletKeys, participantIds: string[], opts: {
    name?: string;
    isGroup?: boolean;
  } = {}): Promise<ApiResponse> {
    const signed = signRequest(await this.rc.bind(wallet), {
      participantIds,
      name: opts.name,
      isGroup: opts.isGroup ?? false,
    });
    return this.rc.submitTx("/v2/messenger/conversations", signed);
  }

  /** Rename a group conversation (or clear its name by passing ""). Any participant may rename. */
  async updateConversation(wallet: WalletKeys, conversationId: string, opts: { name?: string } = {}): Promise<ApiResponse> {
    const signed = signRequest(await this.rc.bind(wallet), {
      conversationId,
      name: opts.name,
    });
    return this.rc.submitTx("/v2/messenger/conversations/update", signed);
  }

  /**
   * Add participants to an existing conversation. Any participant may add. Future messages
   * encrypt to the new members automatically; they don't receive prior history.
   */
  async addParticipants(wallet: WalletKeys, conversationId: string, participantIds: string[]): Promise<ApiResponse> {
    const signed = signRequest(await this.rc.bind(wallet), {
      conversationId,
      participantIds,
    });
    return this.rc.submitTx("/v2/messenger/conversations/participants", signed);
  }

  async getMessages(wallet: WalletKeys, conversationId: string): Promise<MessengerMessage[]> {
    const signed = signRequest(await this.rc.bind(wallet), { conversationId });
    try {
      const data = await this.rc.post<{ messages: MessengerMessage[] }>(
        "/v2/messenger/messages/list", signed
      );
      return data.messages ?? [];
    } catch { return []; }
  }

  async sendMessage(
    wallet: WalletKeys,
    conversationId: string,
    encryptedContent: string,
    opts: {
      contentSignature?: string;
      messageType?: string;
      selfDestruct?: boolean;
      destructAfterSeconds?: number;
      spoiler?: boolean;
    } = {}
  ): Promise<ApiResponse> {
    const signed = signRequest(await this.rc.bind(wallet), {
      conversationId,
      encryptedContent,
      contentSignature: opts.contentSignature ?? "",
      messageType: opts.messageType ?? "text",
      selfDestruct: opts.selfDestruct ?? false,
      destructAfterSeconds: opts.destructAfterSeconds,
      spoiler: opts.spoiler ?? false,
    });
    return this.rc.submitTx("/v2/messenger/messages", signed);
  }

  async deleteMessage(wallet: WalletKeys, messageId: string, conversationId: string): Promise<ApiResponse> {
    const signed = signRequest(await this.rc.bind(wallet), { messageId, conversationId });
    return this.rc.submitTx("/v2/messenger/messages/delete", signed);
  }

  /**
   * Delete a conversation for YOU only. It moves to your trash and can be restored for
   * 30 days; `purge: true` skips the recovery window. The thread is removed for good
   * only once every participant has deleted it.
   */
  async deleteConversation(wallet: WalletKeys, conversationId: string, opts: { purge?: boolean } = {}): Promise<ApiResponse> {
    const signed = signRequest(await this.rc.bind(wallet), opts.purge ? { conversationId, purge: true } : { conversationId });
    return this.rc.submitTx("/v2/messenger/conversations/delete", signed);
  }

  /** Restore a conversation from your trash. */
  async restoreConversation(wallet: WalletKeys, conversationId: string): Promise<ApiResponse> {
    const signed = signRequest(await this.rc.bind(wallet), { conversationId });
    return this.rc.submitTx("/v2/messenger/conversations/restore", signed);
  }

  /** Restore a message you deleted (sender only, within the recovery window). */
  async restoreMessage(wallet: WalletKeys, messageId: string, conversationId: string): Promise<ApiResponse> {
    const signed = signRequest(await this.rc.bind(wallet), { messageId, conversationId });
    return this.rc.submitTx("/v2/messenger/messages/restore", signed);
  }

  /**
   * Build the signed `{ auth }` frame that subscribes a WebSocket to this wallet's
   * private `new_message` events. Nonces are single-use: build a new one per connect.
   */
  realtimeAuth(wallet: WalletKeys): { auth: SignedTransaction } {
    // Synchronous: binds to the chain id when it is already known (configured, or checked by an
    // earlier signature / `subscribe`, which resolves it before connecting).
    const chainId = this.rc.knownChainId();
    const w = chainId ? bindWalletToChain(wallet, chainId) : wallet;
    return { auth: signRequest(w, { action: "messenger_ws_subscribe" }) };
  }

  /**
   * Receive this wallet's new-message events in real time. Events carry routing data
   * only (conversation/message ids, sender + participant signing keys), never content;
   * fetch the message with `getMessages`. Reconnects and re-authenticates with backoff.
   * Returns a function that stops the subscription.
   *
   * @example
   * const stop = rc.messenger.subscribe(wallet, (ev) => refresh(ev.conversation_id));
   */
  subscribe(
    wallet: WalletKeys,
    onMessage: (event: MessengerNewMessageEvent) => void,
    opts: { onStatus?: (live: boolean, error?: string) => void } = {},
  ): () => void {
    const url = this.rc.baseUrl.replace(/^http/, "ws") + "/ws";
    let ws: WebSocket | null = null;
    let stopped = false;
    let attempt = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const open = () => {
      if (stopped) return;
      ws = new WebSocket(url);
      ws.onopen = () => { attempt = 0; ws?.send(JSON.stringify(this.realtimeAuth(wallet))); };
      ws.onmessage = (e) => {
        let d: { type?: string; topics?: string[]; error?: string };
        try { d = JSON.parse(String(e.data)); } catch { return; }
        if (d.type === "subscribed") opts.onStatus?.(true);
        else if (d.type === "auth_error") opts.onStatus?.(false, d.error);
        else if (d.type === "new_message") onMessage(d as unknown as MessengerNewMessageEvent);
      };
      ws.onclose = () => {
        opts.onStatus?.(false);
        if (stopped) return;
        timer = setTimeout(open, Math.min(1000 * 2 ** attempt++, 30000));
      };
    };
    // Resolve (and check) the chain id first so the auth frame is bound to the network; on a
    // mismatch nothing is signed and the status callback reports the error.
    this.rc.getChainId().then(open, (e: unknown) => {
      if (e instanceof ChainIdMismatchError) opts.onStatus?.(false, e.message);
      else open();
    });
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      ws?.close();
    };
  }

  async markRead(wallet: WalletKeys, messageId: string, conversationId: string): Promise<ApiResponse> {
    const signed = signRequest(await this.rc.bind(wallet), { messageId, conversationId });
    return this.rc.submitTx("/v2/messenger/messages/read", signed);
  }
}

// ===== Shielded Sub-client =====

class ShieldedClient {
  constructor(private readonly rc: RougeChain) {}

  // Queries

  async getStats(): Promise<ShieldedStats> {
    return this.rc.get<ShieldedStats>("/shielded/stats");
  }

  async isNullifierSpent(
    nullifierHex: string
  ): Promise<{ spent: boolean }> {
    return this.rc.get<{ spent: boolean }>(
      `/shielded/nullifier/${encodeURIComponent(nullifierHex)}`
    );
  }

  // Write operations

  /**
   * Shield public XRGE into a private note.
   * Creates the commitment client-side, submits to the chain.
   *
   * @returns The ShieldedNote (keep this locally — it's the only way to spend the note)
   */
  async shield(
    wallet: WalletKeys,
    params: ShieldParams
  ): Promise<ApiResponse & { note?: ShieldedNote }> {
    const note = createShieldedNote(params.amount, wallet.publicKey);
    const tx = createSignedShield(await this.rc.bind(wallet), params.amount, note.commitment);
    const result = await this.rc.submitTx("/v2/shielded/shield", tx);
    if (result.success) {
      return { ...result, note };
    }
    return result;
  }

  /**
   * Transfer between shielded notes (private → private).
   * Requires a pre-generated STARK proof.
   */
  async transfer(
    wallet: WalletKeys,
    params: ShieldedTransferParams
  ): Promise<ApiResponse> {
    const tx = createSignedShieldedTransfer(
      await this.rc.bind(wallet),
      params.nullifiers,
      params.outputCommitments,
      params.proof,
      params.shieldedFee
    );
    return this.rc.submitTx("/v2/shielded/transfer", tx);
  }

  /**
   * Unshield a private note back to public XRGE.
   * Requires a STARK proof of note ownership.
   */
  async unshield(
    wallet: WalletKeys,
    params: UnshieldParams
  ): Promise<ApiResponse> {
    const tx = createSignedUnshield(
      await this.rc.bind(wallet),
      params.nullifiers,
      params.amount,
      params.proof
    );
    return this.rc.submitTx("/v2/shielded/unshield", tx);
  }

  // ─── WASM Smart Contracts ──────────────────────────────────────────

  /**
   * Deploy a WASM smart contract (node-signed, legacy).
   * @deprecated Disabled on networks with player-signed contracts (410 Gone). Use `rc.contracts.publish`.
   */
  async deployContract(params: {
    wasm: string;
    deployer: string;
    nonce?: number;
  }): Promise<ApiResponse> {
    return this.rc.post("/v2/contract/deploy", params);
  }

  /**
   * Call a WASM smart contract method (legacy, node-signed).
   * @deprecated Preview-only on networks with player-signed contracts. Use `rc.contracts.execute` / `rc.contracts.query`.
   */
  async callContract(params: {
    contractAddr: string;
    method: string;
    caller?: string;
    args?: unknown;
    gasLimit?: number;
  }): Promise<ApiResponse> {
    return this.rc.post("/v2/contract/call", params);
  }

  /** Get contract metadata. @deprecated Use `rc.contracts.get`. */
  async getContract(addr: string): Promise<ApiResponse> {
    return this.rc.get(`/contract/${addr}`);
  }

  /** Read contract storage. Omit key for full state dump. @deprecated Use `rc.contracts.state`. */
  async getContractState(
    addr: string,
    key?: string
  ): Promise<ApiResponse> {
    const q = key ? `?key=${encodeURIComponent(key)}` : "";
    return this.rc.get(`/contract/${addr}/state${q}`);
  }

  /** Get contract events. @deprecated Use `rc.contracts.events`. */
  async getContractEvents(
    addr: string,
    limit?: number
  ): Promise<ApiResponse> {
    const q = limit ? `?limit=${limit}` : "";
    return this.rc.get(`/contract/${addr}/events${q}`);
  }

  /** List all deployed contracts. @deprecated Use `rc.contracts.list`. */
  async listContracts(): Promise<ApiResponse> {
    return this.rc.get("/contracts");
  }
}

// ===== Social Client =====

export interface TrackStats {
  plays: number;
  likes: number;
  commentCount: number;
  liked: boolean;
}

export interface ArtistStats {
  followers: number;
  following: number;
  isFollowing: boolean;
}

export interface SocialComment {
  id: string;
  track_id: string;
  wallet_pubkey: string;
  body: string;
  timestamp: string;
}

export interface SocialPost {
  id: string;
  author_pubkey: string;
  body: string;
  reply_to_id: string | null;
  created_at: string;
}

export interface PostStats {
  likes: number;
  reposts: number;
  replies: number;
  liked: boolean;
  reposted: boolean;
}

class SocialClient {
  constructor(private readonly rc: RougeChain) {}

  async recordPlay(wallet: WalletKeys, trackId: string): Promise<ApiResponse> {
    const signed = signRequest(await this.rc.bind(wallet), { trackId });
    return this.rc.submitTx("/v2/social/play", signed);
  }

  async toggleLike(wallet: WalletKeys, trackId: string): Promise<ApiResponse & { liked?: boolean; likes?: number }> {
    const signed = signRequest(await this.rc.bind(wallet), { trackId });
    return this.rc.submitTx("/v2/social/like", signed) as Promise<ApiResponse & { liked?: boolean; likes?: number }>;
  }

  async postComment(wallet: WalletKeys, trackId: string, body: string): Promise<ApiResponse & { comment?: SocialComment }> {
    const signed = signRequest(await this.rc.bind(wallet), { trackId, body });
    return this.rc.submitTx("/v2/social/comment", signed) as Promise<ApiResponse & { comment?: SocialComment }>;
  }

  async deleteComment(wallet: WalletKeys, commentId: string): Promise<ApiResponse> {
    const signed = signRequest(await this.rc.bind(wallet), { commentId });
    return this.rc.submitTx("/v2/social/comment/delete", signed);
  }

  async toggleFollow(wallet: WalletKeys, artistPubkey: string): Promise<ApiResponse & { following?: boolean; followers?: number }> {
    const signed = signRequest(await this.rc.bind(wallet), { artistPubkey });
    return this.rc.submitTx("/v2/social/follow", signed) as Promise<ApiResponse & { following?: boolean; followers?: number }>;
  }

  async getTrackStats(trackId: string, viewerPubkey?: string): Promise<TrackStats> {
    const q = viewerPubkey ? `?viewer=${encodeURIComponent(viewerPubkey)}` : "";
    return this.rc.get<TrackStats>(`/social/track/${encodeURIComponent(trackId)}/stats${q}`);
  }

  async getComments(trackId: string, limit = 50, offset = 0): Promise<SocialComment[]> {
    const data = await this.rc.get<{ comments: SocialComment[] }>(
      `/social/track/${encodeURIComponent(trackId)}/comments?limit=${limit}&offset=${offset}`
    );
    return data.comments ?? [];
  }

  async getArtistStats(pubkey: string, viewerPubkey?: string): Promise<ArtistStats> {
    const q = viewerPubkey ? `?viewer=${encodeURIComponent(viewerPubkey)}` : "";
    return this.rc.get<ArtistStats>(`/social/artist/${encodeURIComponent(pubkey)}/stats${q}`);
  }

  async getUserLikes(pubkey: string): Promise<string[]> {
    const data = await this.rc.get<{ trackIds: string[] }>(`/social/user/${encodeURIComponent(pubkey)}/likes`);
    return data.trackIds ?? [];
  }

  async getUserFollowing(pubkey: string): Promise<string[]> {
    const data = await this.rc.get<{ artists: string[] }>(`/social/user/${encodeURIComponent(pubkey)}/following`);
    return data.artists ?? [];
  }

  /** Followers of a pubkey, paginated (default 50, max 200 server-side). */
  async getUserFollowers(pubkey: string, limit = 50, offset = 0): Promise<string[]> {
    const q = `?limit=${limit}&offset=${offset}`;
    const data = await this.rc.get<{ followers: string[] }>(
      `/social/user/${encodeURIComponent(pubkey)}/followers${q}`
    );
    return data.followers ?? [];
  }

  // ── Posts ──────────────────────────────────────────────

  async createPost(wallet: WalletKeys, body: string, replyToId?: string): Promise<ApiResponse & { post?: SocialPost }> {
    const payload: Record<string, unknown> = { body };
    if (replyToId) payload.replyToId = replyToId;
    const signed = signRequest(await this.rc.bind(wallet), payload);
    return this.rc.submitTx("/v2/social/post", signed) as Promise<ApiResponse & { post?: SocialPost }>;
  }

  async deletePost(wallet: WalletKeys, postId: string): Promise<ApiResponse> {
    const signed = signRequest(await this.rc.bind(wallet), { postId });
    return this.rc.submitTx("/v2/social/post/delete", signed);
  }

  async toggleRepost(wallet: WalletKeys, postId: string): Promise<ApiResponse & { reposted?: boolean; reposts?: number }> {
    const signed = signRequest(await this.rc.bind(wallet), { postId });
    return this.rc.submitTx("/v2/social/repost", signed) as Promise<ApiResponse & { reposted?: boolean; reposts?: number }>;
  }

  async getPost(postId: string, viewerPubkey?: string): Promise<{ post: SocialPost; stats: PostStats } | null> {
    const q = viewerPubkey ? `?viewer=${encodeURIComponent(viewerPubkey)}` : "";
    try {
      return await this.rc.get<{ post: SocialPost; stats: PostStats }>(`/social/post/${encodeURIComponent(postId)}${q}`);
    } catch { return null; }
  }

  async getPostStats(postId: string, viewerPubkey?: string): Promise<PostStats> {
    const q = viewerPubkey ? `?viewer=${encodeURIComponent(viewerPubkey)}` : "";
    return this.rc.get<PostStats>(`/social/post/${encodeURIComponent(postId)}/stats${q}`);
  }

  async getPostReplies(postId: string, limit = 50, offset = 0): Promise<SocialPost[]> {
    const data = await this.rc.get<{ replies: SocialPost[] }>(
      `/social/post/${encodeURIComponent(postId)}/replies?limit=${limit}&offset=${offset}`
    );
    return data.replies ?? [];
  }

  async getUserPosts(pubkey: string, limit = 50, offset = 0): Promise<{ posts: SocialPost[]; total: number }> {
    return this.rc.get<{ posts: SocialPost[]; total: number }>(
      `/social/user/${encodeURIComponent(pubkey)}/posts?limit=${limit}&offset=${offset}`
    );
  }

  async getGlobalTimeline(limit = 50, offset = 0): Promise<SocialPost[]> {
    const data = await this.rc.get<{ posts: SocialPost[] }>(
      `/social/timeline?limit=${limit}&offset=${offset}`
    );
    return data.posts ?? [];
  }

  async getFollowingFeed(wallet: WalletKeys, limit = 50, offset = 0): Promise<SocialPost[]> {
    const signed = signRequest(await this.rc.bind(wallet), { limit, offset });
    try {
      const data = await this.rc.submitTx("/v2/social/feed", signed) as unknown as { posts?: SocialPost[] };
      return data.posts ?? [];
    } catch { return []; }
  }

  // ── Hidden Tracks ─────────────────────────────────────

  async hideTrack(wallet: WalletKeys, trackId: string, hidden = true): Promise<ApiResponse & { hidden?: boolean }> {
    const signed = signRequest(await this.rc.bind(wallet), { trackId, hidden });
    return this.rc.submitTx("/v2/social/hide-track", signed) as Promise<ApiResponse & { hidden?: boolean }>;
  }

  async getHiddenTracks(pubkey: string): Promise<string[]> {
    const data = await this.rc.get<{ trackIds: string[] }>(`/social/hidden-tracks/${encodeURIComponent(pubkey)}`);
    return data.trackIds ?? [];
  }
}

