# RougeChain node release 1.7.3 — testnet only (2026-12)

**This release is for testnet nodes. Mainnet nodes stay on 1.6.24 and need to do nothing.**
Only the testnet manifest names 1.7.3; the mainnet manifest is unchanged.

1.7.3 continues the testnet trial of Consensus R2b ([1.7.0](release-1.7.0-testnet.md),
[1.7.1](release-1.7.1-testnet.md), [1.7.2](release-1.7.2-testnet.md)). It removes work the node
repeated over the whole chain. **No consensus rule changes**, there is no activation height, and
1.7.2 and 1.7.3 nodes work together.

## What 1.7.2 measured

With four validators, 1.7.2 decided a full block about every 1.5 seconds (1.7.1: about 3.5), or
81 to 87 transfers a second in a burst (1.7.1: 36 to 42). The same day, at height 2,900, a
testnet node took two minutes to start (25 seconds a day earlier), its stats request took half a
second, and its data directory had grown to 13 GB.

## What changes

- **The newest block is not parsed to learn the chain's height.** The node asks for its tip
  constantly, once for every incoming transaction among others, and each time it parsed the
  whole newest block (up to 4 MiB). The tip is now kept and refreshed when a block is written.
- **The stats request no longer adds up the fees of the whole chain.** The total is kept and
  extended by new blocks. The number is the same.
- **A start no longer loads the whole chain into memory** to count blocks per proposer; it
  reads the headers, one block at a time.
- **The transaction index is built once,** not on every start.
- **The explorer index is no longer rewritten on every start.** The node looked for the highest
  indexed block by taking the last key in text order, where `block:999` comes after
  `block:2877`. Past block 1,000 every start therefore indexed everything above 999 again and
  wrote it all again. On the primary testnet node this index was 8.6 GB of the 13 GB.
- **A block check leaves unchanged stores alone.** Checking a block before voting cleared and
  rewrote five stores to undo the check, whether or not the block had touched them.

## The explorer index on a node that already grew

The database files do not shrink by themselves. The explorer index (`indexer-db` in the node's
data directory) is derived from the chain and can be rebuilt: stop the node, move or delete
that one directory, start the node. It rebuilds the index during that start, which takes a few
minutes. Nothing else in the data directory may be removed.

## Not changed

Before R2b a node kept every block it sealed in its proposal journal (1.6 GB on the primary
testnet node). The journal is not written under R2b and no longer grows on testnet. Pruning it
touches the rule that a node never signs two blocks for one slot, so it is left for a separate
change.

The effect on start time, memory and block time has not been measured yet: that is what this
release is for.

## Upgrading a testnet node

Nodes with the auto-updater take 1.7.3 by themselves. To do it now:

```bash
sudo rougechain-update run --now --network testnet
```

A testnet node cannot go back to a 1.6.x release (see 1.7.0).

| | |
|---|---|
| Version | `quantum-vault-daemon --version` reports `1.7.3` |
| Binary | `quantum-vault-daemon-r2bsoak-69d6293` |
| sha256 | `578a239051ce996befdd73e2b76e50a93864e81dba7108433feb3efb884213bc` |
| Size | 31,345,616 bytes |
| CLI | `rougechain` 1.3.0, unchanged |
| Activation | none new. Testnet: `consensus_r2b` at block 2150 (since 1.7.0). Mainnet: not scheduled |
