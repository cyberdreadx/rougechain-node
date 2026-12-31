# RougeChain node release 1.7.4 — testnet only (2026-12)

**This release is for testnet nodes. Mainnet nodes stay on 1.6.24 and need to do nothing.**
Only the testnet manifest names 1.7.4; the mainnet manifest is unchanged.

1.7.4 continues the testnet trial of Consensus R2b ([1.7.0](release-1.7.0-testnet.md) to
[1.7.3](release-1.7.3-testnet.md)). It replaces the explorer index's layout and bounds the
memory the node's largest databases may use. **No consensus rule changes**, there is no
activation height, and 1.7.3 and 1.7.4 nodes work together.

## What 1.7.3 measured

With four validators, 1.7.3 decided a full block about every 1.05 seconds (1.7.2: about 1.5),
or 97 to 125 transfers a second in a burst (1.7.2: 81 to 87). A node started in 46 seconds
(1.7.2: 116), and its stats request took 7 ms (1.7.2: 500).

Two things did not improve. The explorer index stayed at 8.7 GB after a rebuild and grew by
560 MB during a 3,000-transfer burst. The node's memory rose from 2.0 GB to 2.8 GB during the
same burst and did not come back down.

## What changes

- **A new explorer index, about a hundred times smaller.** The old index wrote each
  transaction's sender and recipient public keys (about 4 KB each) into its lookup keys and
  again into every entry. It used about 190 KB of disk per transaction. The new index
  (`indexer-v2-db`) uses short keys and stores each public key once: about 1.9 KB per
  transaction in a test. The API returns the same events as before. One visible difference:
  events now come back in block order. They used to come back in text order, where block 999
  came after block 2877.
- **The old index is removed.** On its first start a 1.7.4 node builds the new index from the
  chain, then deletes the old `indexer-db` directory, and only that directory. Expect that
  start to take a few minutes.
- **The largest databases have a memory limit.** The database engine keeps up to 1 GB of pages
  in memory for each database unless it is told otherwise, and the node opens about forty.
  The four largest now have a limit: blocks 128 MiB, receipts 64 MiB, explorer index 64 MiB,
  proposal journal 16 MiB.

Whether the memory limits are what stops the growth under load has not been measured yet: that
is what this release is for.

## Upgrading a testnet node

Nodes with the auto-updater take 1.7.4 by themselves. To do it now:

```bash
sudo rougechain-update run --now --network testnet
```

A testnet node cannot go back to a 1.6.x release (see 1.7.0).

| | |
|---|---|
| Version | `quantum-vault-daemon --version` reports `1.7.4` |
| Binary | `quantum-vault-daemon-r2bsoak-5761be0` |
| sha256 | `bfe8a50d5c1abd4910c1b5ac1ee9a8dc298fb174e05b62d486d1b1087da46f83` |
| Size | 31,373,680 bytes |
| CLI | `rougechain` 1.3.0, unchanged |
| Activation | none new. Testnet: `consensus_r2b` at block 2150 (since 1.7.0). Mainnet: not scheduled |
