# RougeChain node release 1.7.2 — testnet only (2026-12)

**This release is for testnet nodes. Mainnet nodes stay on 1.6.24 and need to do nothing.**
Only the testnet manifest names 1.7.2; the mainnet manifest is unchanged.

1.7.2 continues the testnet trial of Consensus R2b ([1.7.0](release-1.7.0-testnet.md),
[1.7.1](release-1.7.1-testnet.md)). It contains two changes inside the node. **No consensus rule
changes**, there is no activation height, and 1.7.1 and 1.7.2 nodes work together.

## What 1.7.1 measured

With four validators, 1.7.1 decided a full block about every 3.5 seconds (1.7.0: about 4.7),
or roughly 36 to 42 transfers a second in a burst. Its new timing lines showed where the rest
of the time went: each validator spent about half a second checking a block before voting and
about half a second importing it, **even for a block with one transaction**.

## What changes

- **The validator set is not re-derived from history for every block.** To check a block a node
  asks which validators were in force at that height and at the height before. The second
  question made the node discard its working state and read the chain again from the start of
  its validator history, every time, for both the check and the import. That was the half
  second, and it grew with the length of the chain. The node now keeps the sets of the 16 newest
  heights and reuses one only while its chain is the one the set was derived from, or that chain
  plus one block; otherwise it derives from history as before. The result for every height is
  the same as before.
- **A forwarded transaction is no longer refused for its number alone.** A node refused a
  transaction a peer forwarded when a later-numbered transaction of the same sender was already
  in a block. A block may carry a sender's transactions in any order, so such a transaction
  could be valid, never included, and held by one node only; it then waited until that node
  built a block. In a burst of 3,000 transfers from one account, 18 waited this way. A
  forwarded transaction now skips that check. A transaction that is already in a block is still
  refused (the uniqueness rule), and a node's own submit routes are unchanged.

The effect on block time has not been measured yet: that is what this release is for.

## Upgrading a testnet node

Nodes with the auto-updater take 1.7.2 by themselves. To do it now:

```bash
sudo rougechain-update run --now --network testnet
```

A testnet node cannot go back to a 1.6.x release (see 1.7.0).

| | |
|---|---|
| Version | `quantum-vault-daemon --version` reports `1.7.2` |
| Binary | `quantum-vault-daemon-r2bsoak-4c865a1` |
| sha256 | `692dd79927a45a497acca46263edffe89537b4aa6876e6e0679d9f4e67b5a39f` |
| Size | 31,351,688 bytes |
| CLI | `rougechain` 1.3.0, unchanged |
| Activation | none new. Testnet: `consensus_r2b` at block 2150 (since 1.7.0). Mainnet: not scheduled |
