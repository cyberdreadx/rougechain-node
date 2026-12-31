# RougeChain node release 1.7.11 — testnet only (2026-12)

**This release is for testnet nodes. Mainnet nodes stay on 1.6.24 and need to do nothing.**
Only the testnet manifest names 1.7.11; the mainnet manifest is unchanged.

**1.7.11 fixes a defect in [1.7.10](release-1.7.10-testnet.md). A testnet node on 1.7.10 should
upgrade.** No consensus rule changes: 1.7.8 to 1.7.11 accept exactly the same blocks.

## What was wrong in 1.7.10

1.7.10 made a node pass on transactions it received from a peer. It passed on every
transaction its mempool answered "accepted" for. The mempool gives that answer for a
transaction it already holds as well, so nodes that all held a transaction kept sending it to
each other until it was in a block.

With a few transactions this went unnoticed, because a transaction is in a block within a
second or so. Under load it did not: on testnet, 6,000 transfers caused about 270,000
forwards per peer, validators missed their turns, and the network managed 15 to 40
transactions per second where 1.7.9 managed about 200 to 250. No transaction was lost and the
nodes stayed in agreement.

The change was released without a test on several real nodes. That test exists now (below).

## What changes

- **A transaction is passed on only when it is new to the node**: when this call added it to
  the mempool. A node passes each transaction on once. One it already holds, or one already in
  a block, is still answered as accepted, as before, and goes no further.
- **A transaction already in the mempool is recognised before its signature is verified
  again**, by the hash of its full encoding. A repeated copy now costs a hash, not a signature
  verification.

Everything else in 1.7.10 stays: not back to the sender, at most 8 peers per transaction, and
the log line for transactions that could not be forwarded.

## Tested before release

- **Four real node processes on one machine** (their own chain id, no block production, so
  nothing ever removes a transaction): 600 transactions submitted to one node. Each node
  forwarded 1,800 copies — each transaction once to each of its 3 peers — and stopped. The
  same test on 1.7.10 gives thousands of copies per node, still rising when the test ends.
- A transaction is new to a node once; offered again, or after it is in a block, it is not.
- The full node suite.

Not yet shown: that this lifts a validator on a bad connection, which is what 1.7.10 set out
to do. That is the next testnet measurement.

## Upgrading a testnet node

Nodes with the auto-updater take 1.7.11 by themselves. To do it now:

```bash
sudo rougechain-update run --now --network testnet
```

A node can be put back on 1.7.9 or 1.7.8 at any time. A testnet node cannot go back to 1.7.7
or earlier (see 1.7.8).

| | |
|---|---|
| Version | `quantum-vault-daemon --version` reports `1.7.11` |
| Binary | `quantum-vault-daemon-r2bsoak-b52605a` |
| sha256 | `ef3d77cde54abb5e14a1b1c198706cd75f670f14e8bf22b0c50b6ce5e09cd61c` |
| Size | 31,488,704 bytes |
| CLI | `rougechain` 1.3.0, unchanged |
| Activation | None new. Mainnet: none scheduled |
