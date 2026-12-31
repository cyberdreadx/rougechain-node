# RougeChain node release 1.7.9 — testnet only (2026-12)

**This release is for testnet nodes. Mainnet nodes stay on 1.6.24 and need to do nothing.**
Only the testnet manifest names 1.7.9; the mainnet manifest is unchanged.

**No consensus rule changes.** 1.7.9 and [1.7.8](release-1.7.8-testnet.md) accept exactly the
same blocks and can run side by side.

## What changes

A validator handles every block twice: it checks the proposal before it votes, and it imports
the block once two thirds of stake have decided it. Both steps verified every transaction
signature in the block. On the primary testnet node that is about 50 ms for a 4 MiB block and
about 120 ms for a 12 MiB block, each time.

Whether a block's transaction signatures verify depends on the block alone: its transactions,
its height and the network it is on. It does not depend on the ledger. So a node now remembers
the hash of a proposal whose signatures it has verified, and when it imports a block with that
hash it does not verify them a second time.

What still runs at import, every time: the proposer's signature and the block hash, the check
that the transaction list is the one the header commits to, the size limit, every transaction
rule, execution, the state root and the commit certificate.

## Why this is safe

- The remembered hash is used only after import has recomputed the block hash from the header
  and checked the header's transaction hash against the transaction list it was handed.
  Another transaction list under the same hash is refused before the signature step.
- Only a successful verification is remembered. A block with a bad signature is refused every
  time it is offered.
- A block the node did not check as a proposal — its own, or one fetched from a peer while
  catching up — is verified in full, as before.
- At most eight hashes are kept, in memory only, and none at or below the tip.

## Tested before release

- Three validators deciding a block: its signatures are verified three times in total (once
  per node), against five without the change, and the nodes end on the same chain.
- A remembered hash with a changed signature, a missing transaction or reordered transactions:
  refused, without reaching the signature step.
- A block that commits to a transaction with a bad signature: refused each time, never
  remembered.

The import timing line now reads `signatures (checked before voting) 0` for a block that was
recognised.

## Upgrading a testnet node

Nodes with the auto-updater take 1.7.9 by themselves. To do it now:

```bash
sudo rougechain-update run --now --network testnet
```

A node can be put back on 1.7.8 at any time. A testnet node cannot go back to 1.7.7 or earlier
(see 1.7.8).

| | |
|---|---|
| Version | `quantum-vault-daemon --version` reports `1.7.9` |
| Binary | `quantum-vault-daemon-r2bsoak-844866a` |
| sha256 | `279638494818fa3fe0250fd54645b0f25d69782edd1da52303dfa233c89e463f` |
| Size | 31,562,848 bytes |
| CLI | `rougechain` 1.3.0, unchanged |
| Activation | None new. Testnet: `block_bytes_8m` at 3090 and `block_bytes_12m` at 3105 (both reached). Mainnet: none scheduled |
