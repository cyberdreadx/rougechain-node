# RougeChain node release 1.7.1 — testnet only (2026-12)

**This release is for testnet nodes. Mainnet nodes stay on 1.6.24 and need to do nothing.**
Only the testnet manifest names 1.7.1; the mainnet manifest is unchanged.

1.7.1 continues the testnet trial of Consensus R2b that
[release 1.7.0](release-1.7.0-testnet.md) started at block 2150. It changes how validators
exchange consensus messages. **No consensus rule changes**, there is no activation height, and
a node on 1.7.0 keeps working next to nodes on 1.7.1 (more slowly: see below).

## Why

With four validators in three data centres, testnet decided a full block every 4.5 to 5 seconds
(about 30 transactions a second). Most of that time was not work:

- every step of a height waited for a 250 ms timer before its messages were sent;
- a proposal carried the whole block (up to 4 MiB) to every validator, although validators
  already hold its transactions;
- every validator pulled the full proposal again from every peer once a second, and every
  validator pushed each decided block to every peer.

## What changes

- **Messages leave when they exist.** A vote is sent when it is cast, and the next height starts
  when the previous one is decided, not at the next timer tick.
- **Compact proposals.** A proposer sends the block's header and signature with the identifiers
  of its transactions. Each validator rebuilds the block from the transactions it holds and
  checks it against the block hash before anything else. A validator that lacks one of the
  transactions fetches the full block from a peer.
- **Less repeated traffic.** A node that asks its peers for missed messages names the proposals
  it already holds, and they are left out of the answer. A decided block is pushed to peers
  only when it is small; a node that missed a larger one fetches it.
- **Timing in the log.** Building, checking or importing a block that takes more than 150 ms is
  logged with its duration (`[r2b] timing: …`).

A 1.7.0 node does not understand a compact proposal. It refuses that one message and gets the
full proposal by asking, within a second. A mixed network therefore works, at about the old
speed for the 1.7.0 nodes.

The effect on block time has not been measured yet: that is what this release is for.

## Upgrading a testnet node

Nodes with the auto-updater take 1.7.1 by themselves. To do it now:

```bash
sudo rougechain-update run --now --network testnet
```

A testnet node cannot go back to a 1.6.x release (see 1.7.0). Going back from 1.7.1 to 1.7.0
is possible by hand but the updater does not do it.

| | |
|---|---|
| Version | `quantum-vault-daemon --version` reports `1.7.1` |
| Binary | `quantum-vault-daemon-r2bsoak-17b2966` |
| sha256 | `4fa7a8d63f7e6effc8ceb003d5e8477792c04b1ed5ae01ada5b4f519ec3342e8` |
| Size | 31,308,880 bytes |
| CLI | `rougechain` 1.3.0, unchanged |
| Activation | none new. Testnet: `consensus_r2b` at block 2150 (since 1.7.0). Mainnet: not scheduled |
