# RougeChain node release 1.7.7 — testnet only (2026-12)

**This release is for testnet nodes. Mainnet nodes stay on 1.6.24 and need to do nothing.**
Only the testnet manifest names 1.7.7; the mainnet manifest is unchanged.

1.7.7 continues the testnet trial of Consensus R2b ([1.7.0](release-1.7.0-testnet.md) to
[1.7.6](release-1.7.6-testnet.md)). The receipts of a block are now stored as one value, which
removes the largest single cost of importing a block. **No consensus rule changes**, there is
no activation height, and 1.7.6 and 1.7.7 nodes work together.

## What 1.7.6 measured

1.7.6 logs where the time of a slow import goes. Over the 15 full blocks (182 transfers each)
of a 3,000-transfer burst on the primary validator, an import took 358 ms on average:

| Step | Typical | Range |
|---|---|---|
| Receipts and seen-transaction index | 150 ms | 43 to 316 ms |
| Store block | 47 ms | 24 to 79 ms |
| Rule checks | 45 ms | 10 to 224 ms |
| Signatures | 43 ms | 34 to 72 ms |
| Execution | 22 ms | 14 to 31 ms |

Checking signatures and executing the transfers is about 65 ms. Most of the rest is storage,
and the receipts step is both the largest and the one that varies from block to block.

Packed blocks did what they were meant to: the block database now grows about 4.3 KB for a
transfer, where it grew about 61 KB. The burst rates were 99 and 152 transfers a second, inside
the spread of earlier runs.

## What changes

- **Receipts are stored one value per block.** A transfer's receipt is about 8 KB, because it
  names the sender's and the recipient's public keys, and it was stored under the hash of its
  transaction, so the 182 receipts of a block went to 182 different places in the database.
  They are now written together under the block's height, packed. Measured on a receipt
  database of 1.4 GB on the validator's disk, at rest: 40 ms for the old way (90 ms at the slow
  end), 3 ms for the new.
- **Nothing changes for whoever reads a receipt.** The API returns the same receipt for the
  same transaction. Receipts written by earlier releases stay where they are and are still
  found.
- **The timing line has finer steps.** The receipts step is now three (make receipts, store
  receipts, seen index) and the rule checks are three (uniqueness, tx rules, header rules), so
  the next measurement shows what is left.

Receipts are not part of consensus: they are a record each node keeps of what a block did.

## Going back

A node put back on 1.7.6 keeps its blocks and its state. It will not show receipts for the
blocks it imported while on 1.7.7, because 1.7.6 does not read the new layout. As since 1.7.6,
a node cannot go back to 1.7.4 or earlier.

## Upgrading a testnet node

Nodes with the auto-updater take 1.7.7 by themselves. To do it now:

```bash
sudo rougechain-update run --now --network testnet
```

A testnet node cannot go back to a 1.6.x release (see 1.7.0).

| | |
|---|---|
| Version | `quantum-vault-daemon --version` reports `1.7.7` |
| Binary | `quantum-vault-daemon-r2bsoak-66d193a` |
| sha256 | `621c04558f3f1ebe939ebd29c5c8db9c0dceb35dc6ef9d95d559288f43bbcff6` |
| Size | 31,515,696 bytes |
| CLI | `rougechain` 1.3.0, unchanged |
| Activation | none new. Testnet: `consensus_r2b` at block 2150 (since 1.7.0). Mainnet: not scheduled |
