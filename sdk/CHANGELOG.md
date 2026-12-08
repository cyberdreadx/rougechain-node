# Changelog

## 1.17.1

### Fixed
- `verifyTxFinalized`, `verifyBlock` and `encodeTxV1` rejected any block containing a locked-edition collection (`nft_create_collection` with `lockedArt`) as `invalid`: the two fields the node added for locked editions, `nft_locked_art` and `nft_art_attributes`, were missing from the verifier's field table. Blocks without such a transaction were unaffected. No valid block was ever reported as finalized wrongly; the failure was always on the safe side.

## 1.17.0

Locked-edition NFT collections. They need the node's LOCKED_EDITION upgrade, which is not active on any network yet; until it is, the node refuses a `lockedArt` create with `locked editions are not active on this network yet`.

### Added
- `nft.createCollection({ lockedArt: true, image, maxSupply, mintPrice, artAttributes })`: every mint is a copy of `image`. The SDK checks the node's rules before signing: `image` must be an inline `data:image/…` URI of at most 32 KiB, `maxSupply` at least 1, `artAttributes` at most 4 KiB of JSON.
- `NftCollection.locked_art`, `art_hash`, `art_attributes`; `NftToken.edition`.
- `LOCKED_ART_MAX_IMAGE_BYTES`, `LOCKED_ART_MAX_ATTRIBUTES_BYTES`.

### Changed
- `nft.mint({ collectionId })`: `name` is now optional (the node names each copy of a locked edition itself). For an ordinary collection pass `name` as before.
- Signatures of existing calls are unchanged: the new fields are left out of the signed bytes when unset.

## 1.16.0

Amounts above `Number.MAX_SAFE_INTEGER` (≈ 9,007,199 XRGE in quanta) can now be signed and sent exactly. The node already reads `attach.amount` and contract arguments as u64; only the SDK's JSON encoding held them back.

### Added
- `stringifyJson(value)`: `JSON.stringify` that writes `bigint` values as bare JSON integers. Without a bigint in the value, its output is byte-identical to `JSON.stringify`, so every existing signature is unchanged.

### Changed
- `serializePayload` and the SDK's POST bodies use `stringifyJson`, so a `bigint` anywhere in a payload (for example a contract argument such as `price`) is signed and posted as exact digits.
- `normalizeContractAttach` accepts amounts up to u64::MAX as `bigint` or a decimal string. Amounts up to `Number.MAX_SAFE_INTEGER` still come back as a `number` (same wire format as before); larger ones come back as a `bigint`. `NormalizedContractAttach.amount` is now `number | bigint`. An unsafe `number` (a float past 2^53, possibly already rounded) is still refused.

## 1.15.0

Signatures now commit to the network. Every payload the SDK signs — transactions and signed requests (mail, messenger, names, social, push, contracts) — carries `chainId`, the exact chain id of the target network (`"rougechain-mainnet-1"` or `"rougechain-devnet-1"`), inside the signed bytes, so a signature is valid on that one network only. Nodes from the next release refuse a payload whose `chainId` is not theirs; nodes that do not know the field ignore it, so this release works against current nodes too.

### Added
- `RougeChainOptions.chainId`. Before the first signature the client checks it once against the node's `GET /api/health` `chain_id` and refuses to sign on a difference (`ChainIdMismatchError`, `code === "CHAIN_ID_MISMATCH"`; nothing is sent). Without it the client adopts the chain id the node reports — still one network per signature, but only a configured `chainId` catches a client pointed at the wrong node, so set it.
- `rc.getChainId()` (checked chain id) and `rc.knownChainId()` (without a round trip).
- `WalletKeys.chainId`, `bindWalletToChain(wallet, chainId)` and `applyChainId(wallet, payload)` for apps that call the `createSigned*` builders or `signRequest` directly: a wallet bound to a chain id signs it into every payload. A payload that already names a different chain id is refused.
- Constants `MAINNET_CHAIN_ID`, `TESTNET_CHAIN_ID`; `TransactionPayload.chainId`.

### Changed
- The `RougeChain` client binds every signature to its network (one extra `GET /health` per client instance). `messenger.subscribe` resolves the chain id before connecting; the synchronous `messenger.realtimeAuth` includes it once known.
- Builders called with an unbound wallet sign exactly as before (no `chainId`). Once node operators require the field, such payloads will be refused — bind the wallet.

## 1.14.0

Verify that a transaction is in a FINALIZED block without trusting a node's "success" answer. See `docs/advanced/verifying-finality.md`.

### Added
- `verifyTxFinalized({ txHash, nodes, chainId, trustedValidatorSet?, minConfirmations?, fetch?, timeoutMs? })` resolves to `{ status: "finalized" | "included-not-finalized" | "not-found" | "invalid", height, blockHash, txIndex, trust, proof, outcome, checks }`. It recomputes the transaction hash, the header `tx_hash` from the block's transaction list, and the block hash; verifies the proposer's ML-DSA-65 signature and the header `chain_id`; verifies every precommit signature of the FINALITY_V2 certificate (`ROUGECHAIN_FINALITY_VOTE_V2|chain=…|type=precommit|height=…|round=0|block=…`) and recomputes the stake quorum `floor(2T/3)+1`; and requires a strict majority of `nodes` to serve the same block. Every check is returned with pass/fail.
- **Not proven:** the execution outcome. The receipt status is not committed in the block header, so a failed transaction is still included and finalized; it is returned as `outcome: { source: "node receipt", verified: false, value }`. Without `trustedValidatorSet` the validator set comes from a node (`trust: "node-reported validator set"`); nodes expose only the current set, not the set for a past height.
- Building blocks: `fetchAndVerifyBlock(height, { node, chainId })`, `verifyBlock`, `verifyFinalityCertificate`, `computeSingleTxHash`, `computeTxListHash`, `computeBlockHash`, `encodeTxV1`, `encodeHeaderV1`, `encodeFinalityProof`, `voteSigningMessage`, `finalityQuorum`, `formatF64`, lossless JSON (`parseJsonLossless`, `stringifyLossless`, `JsonNumber`) and the constants `FINALITY_VOTE_DOMAIN_V2`, `FINALITY_ONLY_ROUND`, `FINALITY_MAX_PROOF_VOTES`, `MAINNET_FINALITY_V2_HEIGHT`.

Nothing existing changed.

## 1.13.0

Wallet message signing, for proving control of a wallet to a website (login, token gating). See `docs/advanced/wallet-authentication.md`.

### Added
- `signMessage(privateKeyHex, message)` and `verifyMessage(publicKeyHex, message, signatureHex)`. `message` is a string (signed as UTF-8) or a `Uint8Array`. The signature is ML-DSA-65 over `"\x19RougeChain Signed Message:\n" + decimal(byte length) + "\n" + message bytes` (`messageSigningBytes(message)`), so it can never be used as a transaction signature: every transaction signing input is a JSON document starting with `{`. `verifyMessage` returns `false` for malformed input and never throws.
- Sign-In with RougeChain, modelled on EIP-4361: `createSignInMessage({ domain, address, uri, statement?, nonce, issuedAt, expirationTime?, chainId, resources? })`, `parseSignInMessage(text)` (returns `null` unless the text is exactly the canonical form), and `verifySignIn({ message, signature, publicKey, expectedDomain, expectedNonce, expectedChainId, now?, maxClockSkewMs?, maxAgeMs? })`, which resolves to `{ valid: true, address, publicKey, fields }` or `{ valid: false, error }`. The nonce must be at least 16 characters.
- Helpers for wallets that implement `window.rougechain.signMessage`: `reviewSignMessageRequest`, `visibleMessageText`, `looksLikeTransactionPayload`, `claimedSignInDomain`, and the constants `SIGNED_MESSAGE_PREFIX`, `MAX_SIGN_MESSAGE_BYTES` (4096).
- Types `SignInFields`, `SignInFailure`, `VerifySignInParams`, `VerifySignInResult`, `SignMessageReview`.

Nothing existing changed: `signTransaction`, `verifyTransaction` and `signRequest` are untouched.

## 1.12.0

Client side of the node's TOKEN_MINTING upgrade (mintable custom tokens, creator-only capped minting). The upgrade is built into the node but **not scheduled on any network yet**; until it activates the node refuses the new fields and `mint_tokens` with "token minting is not active yet".

### Fixed
- `rc.mintTokens` now posts a properly **signed** `mint_tokens` transaction (`{ type: "mint_tokens", token_symbol, amount, fee, from, timestamp, nonce }`) to `POST /api/v2/token/mint`. Up to 1.11.0 it posted an unsigned `{ symbol, amount, signature: "" }` body, which the node always rejected.
- `rc.createToken` now sends `CreateTokenParams.mintable` / `maxSupply`. They were declared but silently dropped. They are signed as `mintable: true` and `max_supply` only when `mintable` is true, so a fixed-supply token's payload is unchanged.

### Added
- `createSignedTokenMint(wallet, symbol, amount, fee = 1, accountNonce?)`. The symbol is trimmed and upper-cased. `amount` must be a positive integer of at most 2^53 - 1.
- `createSignedTokenCreation(..., image?, options?)`: a new 7th argument `{ mintable?, maxSupply?, description? }`. It is also exported from the package index now.
- `tokenMintFields(initialSupply, { mintable, maxSupply })` validates the mint options the way the node does and returns the exact fields to sign. A cap without `mintable`, a cap below the initial supply, non-integers and values above 2^53 - 1 all throw. `rc.createToken` / `rc.mintTokens` return `{ success: false, error }` for invalid input without posting anything.
- `rc.isTokenMintingActive()` and the pure `tokenMintingActive(stats)` read `/api/stats` `upgrade_schedule.token_minting` (`null` = not scheduled) and the current `network_height`.
- `CreateTokenParams.description`, `MintTokenParams.accountNonce`.
- Constants `TOKEN_MINT_MAX_AMOUNT`, `TOKEN_MINT_FEE_XRGE` (1) and `TOKEN_CREATE_FEE_XRGE` (100).
- Types: `UpgradeSchedule`, `NodeStats.upgrade_schedule`, the `"mint_tokens"` `TransactionType`, and `TokenMetadata` mint fields (`mintable`, `max_supply`, `total_minted`, `initial_supply`, `mint_enabled_height`, plus `decimals` and `frozen`).

## 1.11.0

### Fixed
- `rc.nft.batchMint` / `createSignedNftBatchMint` now sign per-NFT attributes as the payload's `attributes` field, the one the node reads. Up to 1.10.0 they were sent as `batchAttributes`, which the node ignores, so batch-minted NFTs got no attributes.
- `createSignedTokenCreation` (and `rc.createToken` without `fee`) now defaults to a fee of **100** XRGE, the fixed fee the node charges for `create_token`. It defaulted to 10 (the signed value is informational; the node always charged 100).

### Added
- `BatchMintNftParams.attributes` (and the `attributes` option of `createSignedNftBatchMint`). `batchAttributes` still works as a deprecated alias.

## 1.10.0

### Added
- Payable contract calls (node payable-calls upgrade, from block 190). A signed `contract_call` can pay the contract.
  - `rc.contracts.execute(wallet, addr, method, args, { gasLimit?, attach?: { symbol, amount } })`. `amount` is an integer: quanta for XRGE (1 XRGE = 1,000,000,000 quanta), raw units for tokens. It accepts a `bigint`, a safe-integer `number` or a digit string. The SDK signs it inside the payload as `"attach": {"symbol": "XRGE", "amount": <JSON integer>}`. The payment moves to the contract only if the call succeeds. A failing or trapping call keeps it with the caller, and the gas fee is still charged. The node refuses the call if the wallet can't cover the gas fee plus an XRGE payment, or the token amount.
  - Gas auto-sizing (no `gasLimit`) now runs the preview query with the attachment, so the contract sees the payment in the dry run.
  - `rc.contracts.query(addr, method, args, caller?, { attach? })` previews a paid call. A `caller` is required when attaching.
  - `game(addr, wallet).call(method, args, { attach })` and `.query(method, args, { attach })`.
  - `createSignedContractCall(wallet, addr, method, args, gasLimit, accountNonce?, attach?)`.
  - `xrgeToQuanta(x)` converts a decimal string or number to `bigint` quanta exactly. It uses no float math and allows at most 9 decimals. `quantaToXrge(q)` returns an exact decimal string. The constant `QUANTA_PER_XRGE` is exported too.
  - `normalizeContractAttach(attach)` upper-cases the symbol. It throws a clear error if the amount is not an integer, is ≤ 0, or is above `Number.MAX_SAFE_INTEGER` (the node reads the amount as an exact u64 JSON number).
  - `ExecuteContractResult.attach` holds the attachment that was signed.
  - New types: `ContractAttach`, `NormalizedContractAttach`, `QueryContractOptions`.

## 1.9.0

### Added
- `rc.contracts`: WASM smart contracts with player-signed transactions (node GAME_READY, active on mainnet since block 150).
  - `publish(wallet, wasm, { nonce? })` signs a `contract_deploy` (`POST /api/v2/contract/publish`, 10 XRGE). Returns the node's `address` plus a locally computed `predictedAddress` and the signed `nonce`.
  - `execute(wallet, addr, method, args?, { gasLimit?, accountNonce? })` signs a `contract_call` (`POST /api/v2/contract/execute`, fee `gasLimit × 0.000001` XRGE). With no `gasLimit`, it queries first and signs `min(ceil(gasUsed × 1.5) + 1000, 10_000_000)`. Node refusals ("call would fail: …") come back as `{ success: false, error }`.
  - `query(addr, method, args?, caller?)`: a free read-only call (`POST /api/contract/:addr/query`).
  - `get`, `state(addr, key?)`, `events(addr, { limit, before, tx })`, `list`.
  - `subscribe(addr, cb, { onStatus })`: live `contract_event` frames over one shared WebSocket, with auto-reconnect and resubscribe. Returns an unsubscribe function.
  - `waitForReceipt(txId, { timeoutMs, intervalMs })` polls `GET /api/tx/:id/receipt` until the tx is included. A `contract_call` that reverted in its block is still included (fee charged) and reports `status: { Failed: "<error>" }`; a completed call reports `"Success"`.
  - `game(addr, wallet?)` returns a `{ call, query, state, on(topic | '*') }` handle for game code.
- `predictContractAddress(from, nonce, wasm)`: the node's `contract_address_v2` derivation, tested against vectors from the Rust code.
- Builders and helpers `createSignedContractCall`, `createSignedContractPublish`, `suggestGasLimit`, `contractCallFee`, `bytesToBase64`, `base64ToBytes`, constants `CONTRACT_MAX_GAS`, `CONTRACT_GAS_PRICE_XRGE`, `CONTRACT_DEPLOY_FEE_XRGE`.
- `RougeChainOptions.WebSocket`: a WebSocket constructor for runtimes without a global one.
- `SignedTransaction.payload_bytes_hex` (optional). Contract requests send the exact signed bytes.
- `npm test` (node:test) for the contracts namespace.

### Changed
- `ContractMetadata` and `ContractEvent` now match what the node actually returns (`code_hash`, `created_at`, `wasm_size`, `contract_addr`, `block_height`, `tx_hash`). The old camelCase fields never matched the wire format.

### Deprecated
- `rc.shielded.deployContract` / `callContract` / `getContract*` / `listContracts`. The node-signed deploy endpoint now returns 410, and `/v2/contract/call` is a dry run only. Use `rc.contracts`.

## 1.8.1

### Fixed
- `messenger.getConversations()` conversations now carry their members. The node returns them as `participant_ids`, but the `MessengerConversation` type declared `participants`, so apps reading `participants` got `undefined`. They showed every thread as a conversation with yourself and merged all threads into one. The SDK now fills in both `participant_ids` and `participants`.
- `MessengerConversation` type matches the node: adds `participant_ids`, `created_by`, `name`, `is_group`, `deleted_by`; `created_at` is an RFC 3339 string (was typed as a number); `last_message_preview` may be `null`.

## 1.8.0

### Added
- `messenger.subscribe(wallet, onMessage, { onStatus })`: real-time new-message events over the node WebSocket. The socket authenticates with a signed `messenger_ws_subscribe` request, so the node sends each wallet only its own events. Events carry routing data (conversation/message ids, sender + participant signing keys), never content. Reconnects and re-authenticates automatically.
- `messenger.realtimeAuth(wallet)`: the signed `{ auth }` frame, for apps that manage their own socket.
- `messenger.restoreConversation(wallet, conversationId)` and `messenger.restoreMessage(wallet, messageId, conversationId)`.
- `messenger.getConversations(wallet, { folder })`: `"inbox"` (default), `"trash"` or `"all"`.
- `messenger.deleteConversation(wallet, conversationId, { purge })`: delete is per participant and recoverable for 30 days unless `purge: true`.
- Types `MessengerFolder`, `MessengerNewMessageEvent`.

Pairs with node 9eea813 (private WebSocket events) and 59478e6 (recoverable delete).

## 1.7.0

### Added
- `social.getUserFollowers(pubkey, limit?, offset?)` — paginated followers list, mirroring `getUserFollowing`. Backed by the new `GET /api/social/user/:pubkey/followers` endpoint (default 50, max 200).

## 1.6.0

### Added
- `messenger.updateConversation(wallet, conversationId, { name })` — rename a group conversation (or clear its name).
- `messenger.addParticipants(wallet, conversationId, participantIds)` — add members to an existing conversation. Future messages encrypt to new members automatically; they do not receive prior history.
- `messenger.registerWallet(...)` now accepts an optional `avatarUrl` (base64 data URI) shared via the directory so peers can render a custom avatar. `MessengerWallet` gains the `avatarUrl` / `avatar_url` field.

These pair with daemon endpoints `POST /v2/messenger/conversations/update`, `POST /v2/messenger/conversations/participants`, and avatar persistence on `/v2/messenger/wallets/register`.

## 1.5.0

### Added
- `getValidatorStatus()` — one-shot validator health for a key.
