# RougeChain node release 1.7.10 — testnet only (2026-12)

> **Defective: do not run 1.7.10.** Under load its nodes forward transactions to each other
> without end. [Release 1.7.11](release-1.7.11-testnet.md) fixes it. The claim below that
> "the forwarding ends by itself" was wrong.

**This release is for testnet nodes. Mainnet nodes stay on 1.6.24 and need to do nothing.**
Only the testnet manifest names 1.7.10; the mainnet manifest is unchanged.

**No consensus rule changes.** 1.7.10, [1.7.9](release-1.7.9-testnet.md) and
[1.7.8](release-1.7.8-testnet.md) accept exactly the same blocks and can run side by side. The
change takes full effect once every node runs it.

## What was wrong

A node forwarded only the transactions that were submitted to it. Every other node therefore
learned a transaction from one node, over one connection.

On 2026-12-14 the connection between two testnet validators was losing packets. During a burst
of 2,000 transfers the node that received them delivered all of them to two validators within
3.5 seconds, and 714 to the third. That third validator then lacked most of the transactions of
each proposal. A proposal names its transactions instead of carrying them, so the validator had
to fetch each block in full, voted late or not at all, and proposed late when its turn came.
With one of four validators out, every decision waited for all three others. The two
validators that held every transaction passed none of them on.

## What changes

- **A transaction taken from a peer is passed on.** When a node receives a transaction from a
  peer, did not hold it yet, and it passes every mempool check, the node forwards it to its
  other peers: not back to the sender where the sender's address shows it, and to at most
  8 peers per transaction, taking turns so that all peers are covered. A node that already
  holds a transaction refuses it and forwards nothing, so the forwarding ends by itself.
  Shielded pool V2 transactions keep their own route, which already works this way.
- **Transactions that could not be forwarded are logged**, with the peer and the reason:
  `[peer] N of M transaction(s) were not forwarded to <peer>: the request timed out` (or the
  peer's status code, or `could not connect`). Until now they disappeared without a trace.

Forwarding stays best effort. A node that misses a transaction still gets it with the block
that carries it.

## What it costs

A transaction now reaches a node from more than one peer. The copies after the first are
refused on the cheap duplicate check, before any signature is verified, but they are sent: with
four validators a transfer crosses the network about three times as often as before. Between
nodes it travels packed (about a fifth of its JSON size).

## Tested before release

- Who a received transaction is passed on to: never the sender, no peer twice, at most 8, and
  every peer over successive turns; a sender behind a proxy or named by host name is handled.
- The full node suite, unchanged.

Not tested before release: several real nodes on a bad connection. That is what the testnet
run after this release is for.

## Upgrading a testnet node

Nodes with the auto-updater take 1.7.10 by themselves. To do it now:

```bash
sudo rougechain-update run --now --network testnet
```

A node can be put back on 1.7.9 or 1.7.8 at any time. A testnet node cannot go back to 1.7.7
or earlier (see 1.7.8).

| | |
|---|---|
| Version | `quantum-vault-daemon --version` reports `1.7.10` |
| Binary | `quantum-vault-daemon-r2bsoak-551b553` |
| sha256 | `e61039941b9e8c21b591cf73583fb20113cb277c4068003427bfdb98b2073df5` |
| Size | 31,598,768 bytes |
| CLI | `rougechain` 1.3.0, unchanged |
| Activation | None new. Mainnet: none scheduled |
