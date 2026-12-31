# RougeChain node release 1.7.8 — testnet only (2026-12)

**This release is for testnet nodes. Mainnet nodes stay on 1.6.24 and need to do nothing.**
Only the testnet manifest names 1.7.8; the mainnet manifest is unchanged.

**This release changes a consensus rule on testnet. Every testnet node must run 1.7.8 before
block 3090.** A node that does not will refuse the first block larger than 4 MiB and stop
following the chain.

1.7.8 continues the testnet trial of Consensus R2b ([1.7.0](release-1.7.0-testnet.md) to
[1.7.7](release-1.7.7-testnet.md)). A block may now carry more transactions: 8 MiB of them from
block 3090 and 12 MiB from block 3105, where it carried 4 MiB.

## Why

After 1.7.7 a validator imports a full block in about 200 ms and the network decides one about
every 0.7 seconds. The time is no longer the limit. The size is: a transfer is 23,032 bytes, so
a 4 MiB block holds 182 of them, and a burst of transfers is spread over as many blocks as that
takes. 1.7.5 to 1.7.7 made a block cheap to send, store and import (packed between nodes and on
disk, receipts in one value); this release lets a block hold more.

| | Limit | Transfers in a block |
|---|---|---|
| Up to block 3089 | 4 MiB | 182 |
| From block 3090 (`block_bytes_8m`) | 8 MiB | 364 |
| From block 3105 (`block_bytes_12m`) | 12 MiB | 546 |

Two heights, so that 8 MiB can be measured before 12 MiB applies. What these sizes do to block
time, memory and the slower nodes is what the release is for; nothing is claimed about speed
until it has been measured.

## What changes

- **The block limit depends on the height** (`max_block_tx_bytes`). A proposer fills a block up
  to the limit of the height it builds; every node refuses a block above the limit of its
  height. What a transaction is and how its size is counted are unchanged.
- **One consensus message may be 32 MiB** (was 16), so that a proposal with 12 MiB of
  transactions, the JSON around them and its skip certificates fits in one request. This is a
  transport limit, not a consensus rule.
- **`/api/stats` shows the two heights** in `upgrade_schedule` as `block_bytes_8m` and
  `block_bytes_12m`.

Mainnet: both heights are unset in the source (`None`), and the limit there stays 4 MiB at
every height. Scheduling them on mainnet would be a separate, announced release.

## Tested before release

- The limit at every height around the two activation heights, in either order and with only
  one of them set.
- Three validators deciding a 4 MiB block, then an 8 MiB block, then a 12 MiB block, each in
  its first round, and ending on the same chain and state.
- A block above the limit of its height is refused by a validator and leaves no trace in its
  state.
- A 12 MiB body through a route of the size consensus uses, packed and plain; a body that
  unpacks to more than 32 MiB is refused however small it is on the wire.

## Going back

Before block 3090 a node can be put back on 1.7.7 (with the limits described in that
release's notes). From the first block larger than 4 MiB it cannot: 1.7.7 refuses that block.

## Upgrading a testnet node

Nodes with the auto-updater take 1.7.8 by themselves. To do it now:

```bash
sudo rougechain-update run --now --network testnet
```

Afterwards `curl -s http://127.0.0.1:5101/api/stats` shows `"block_bytes_8m":3090` and
`"block_bytes_12m":3105` under `upgrade_schedule`.

A testnet node cannot go back to a 1.6.x release (see 1.7.0).

| | |
|---|---|
| Version | `quantum-vault-daemon --version` reports `1.7.8` |
| Binary | `quantum-vault-daemon-r2bsoak-f48dc71` |
| sha256 | `9a0ec41ce33dea0a6619273f876b54a16f7518127759b18c4b2d65a80d1c1d3c` |
| Size | 31,522,256 bytes |
| CLI | `rougechain` 1.3.0, unchanged |
| Activation | Testnet: `block_bytes_8m` at block 3090, `block_bytes_12m` at block 3105 (`consensus_r2b` at 2150 since 1.7.0). Mainnet: none scheduled |
