---
name: rougechain
description: Read and transact on RougeChain, a post-quantum layer-1 blockchain, through the @rougechain/mcp-server tools. Use when asked to check XRGE or token balances, look up blocks or transactions, send XRGE, create or mint tokens, create NFT collections or locked editions, swap on the DEX, or call WASM contracts on RougeChain.
---

# RougeChain for agents

RougeChain is a layer-1 blockchain whose transactions are signed with ML-DSA-65 (FIPS 204). Its
native coin is XRGE and its addresses start with `rouge1`. This guide covers the MCP server
`@rougechain/mcp-server`. For code, use the npm package `@rougechain/sdk`, which has the same
operations.

## Connect

The server talks to **mainnet by default**. Set `ROUGECHAIN_URL` to pick the network.

| Network | `ROUGECHAIN_URL` | Chain id |
|---|---|---|
| Mainnet (the default; real value) | `https://api.rougechain.io` | `rougechain-mainnet-1` |
| Testnet (free coins from a faucet) | `https://testnet.rougechain.io` | `rougechain-devnet-1` |

Mainnet:

```json
{
  "mcpServers": {
    "rougechain": {
      "command": "npx",
      "args": ["-y", "@rougechain/mcp-server"],
      "env": { "ROUGECHAIN_URL": "https://api.rougechain.io" }
    }
  }
}
```

Testnet is the same with `"ROUGECHAIN_URL": "https://testnet.rougechain.io"`. To use both, add
two entries (for example `rougechain` and `rougechain-testnet`), one per URL.

Reading is safe on either network. Use testnet to try a write flow before doing it on mainnet.
`get_chain_stats` returns `chain_id`, which tells you which network you are on.

Use the API host. `https://rougechain.io` is the web app and does not answer API calls.

## Read mode and write mode

- **No wallet configured:** only read tools exist. Nothing can be spent.
- **Wallet configured:** set `ROUGECHAIN_MNEMONIC` (or `ROUGECHAIN_PRIVATE_KEY` plus
  `ROUGECHAIN_PUBLIC_KEY`) in the server's environment. The write tools then appear and sign
  locally. The key never leaves the server process.
- Also set `ROUGECHAIN_CHAIN_ID` in write mode. The server then refuses to sign if the node is on a
  different network.

Call `wallet_info` first. It says whether writing is enabled, which address signs, and the balance.

## Rules for spending

1. Every write tool moves real coins on mainnet and cannot be undone. Before a mainnet write, tell
   the person the tool, the amount, the recipient and the fee, and get their yes.
2. Try a new flow on testnet first. `request_faucet` gives the configured wallet test XRGE.
3. Use a dedicated wallet with a small balance. `generate_wallet` makes one; it is not saved, so
   the person must store the mnemonic themselves. Never print a mnemonic or private key anywhere
   except the reply that hands it to its owner.
4. Check the balance covers the amount plus the fee before sending.
5. After a write, confirm it landed: `get_transaction` or `get_tx_receipt` with the returned id. A
   block can take a while when the chain is quiet, so "pending" is not a failure.
6. Do not retry a write that returned an id. Look it up first, or the action may happen twice.

## Amounts and fees

Amounts are in whole coins as decimal numbers (`1.5` means 1.5 XRGE). The exception is `attach` on
contract calls, described under Contracts.

| Action | Fee (XRGE) |
|---|---|
| Transfer, swap, stake, unstake, token mint, NFT transfer | 1 |
| Create a token | 100 |
| Create a liquidity pool | 10 |
| Create an NFT collection | 50 |
| Mint an NFT | 5 each |
| Burn, lock or unlock an NFT; freeze a collection | 0.1 |
| Publish a contract | 10 |
| Call a contract | gas limit × 0.000001 |

A swap also pays 0.3 % of the input to the pool.

## Check that a feature is live

Features switch on at a block height, per network. `get_chain_stats` returns `network_height` and
`upgrade_schedule`, a map of feature name to activation height. A feature is live when its height
is set and `network_height` has reached it. If not, the node refuses the transaction.

## Common tasks

**Balance:** `get_balance` with an address, and a token symbol for anything other than XRGE.

**Send:** `send_transaction` with `to`, `amount`, and `token` for a custom token.

**Create a token:** `create_token` with `name`, `symbol`, `totalSupply`. Add `mintable: true` (and
optionally `maxSupply`) if the creator should be able to mint more later with `mint_tokens`. A logo
passed inline as a data URI must be under 32 KiB.

**Swap:** call `get_swap_quote` first, then `swap` with `minAmountOut` set a little under the quote
so a price move cannot give a much worse result.

**NFT collection:** `nft_create_collection`, then `nft_mint` or `nft_batch_mint`. The collection id
is `<creator public key>:<SYMBOL>` and cannot be created twice.

**Locked edition** (needs `locked_edition` in the upgrade schedule): a collection whose art is
fixed on-chain. Any wallet can mint, and every token is a copy of the collection image.

- Call `nft_create_collection` with `lockedArt: true`, `maxSupply` (the edition size, at least 1),
  and `image` as an inline `data:image/…` URI.
- The whole URI string must be at most 32768 bytes, which is about 24 KB of image file once
  base64-encoded. Compress the image first. Links (`https://`, `ipfs://`) are refused.
- Optional: `mintPrice` (XRGE each minter pays the creator) and `artAttributes` (attributes every
  copy carries, at most 4096 bytes of JSON).
- Minting is `nft_mint` with the collection id. Each token is named
  `<collection name> #<token id>`. The tool still asks for a `name`; any value works, because a
  name, metadata URI or attributes sent by the minter are ignored.
- `get_nft_collection` shows `locked_art: true` and `art_hash`, the sha256 of the image.

**Contracts:** `query_contract` is a free dry run and changes nothing. `execute_contract` signs a
real call; without `gasLimit` it sizes the gas from a dry run. To pay a contract, pass `attach`:
`{ "symbol": "XRGE", "amount_xrge": "0.5" }` for XRGE (a decimal string), or
`{ "symbol": "GOLD", "amount": 25 }` for a token (an integer in raw units). The payment moves only
if the call succeeds; the gas fee is charged either way. `publish_contract` takes base64 WASM.

**Staking:** `stake` needs at least 10,000 XRGE and makes the wallet a validator identity. Only do
this when the person runs a node with that key.

**Bridge:** `bridge_withdraw` sends a bridged asset out to an EVM address. Always confirm the
destination address and amount with the person first.

## Not available through this server

- Sending encrypted mail or messages (reading names and registered wallets works).
- Governance votes. On-chain governance is suspended, and `list_proposals` returns an empty list.
- Shielded transfers.

## When something fails

- A tool returns `{ "success": false, "error": "…" }`. Report the error text as it is.
- "insufficient balance": the wallet needs the amount plus the fee.
- A refusal that names an upgrade: the feature is not live on this network yet. Check
  `upgrade_schedule`.
- No write tools in the tool list: the server has no wallet configured.

## More

- Docs: https://docs.rougechain.io
- MCP server reference: https://docs.rougechain.io/advanced/mcp-server.html
- SDK: https://www.npmjs.com/package/@rougechain/sdk
- Explorer and web app: https://rougechain.io
