# RougeChain node release 1.7.5 — testnet only (2026-12)

**This release is for testnet nodes. Mainnet nodes stay on 1.6.24 and need to do nothing.**
Only the testnet manifest names 1.7.5; the mainnet manifest is unchanged.

1.7.5 continues the testnet trial of Consensus R2b ([1.7.0](release-1.7.0-testnet.md) to
[1.7.4](release-1.7.4-testnet.md)). Nodes now send each other blocks, transactions and consensus
messages in a packed form about a third the size. **No consensus rule changes**, there is no
activation height, and 1.7.4 and 1.7.5 nodes work together.

## What 1.7.4 measured

With four validators, 1.7.4 decided a full block about every 0.94 seconds, or 118 to 137
transfers a second in a burst. The explorer index went from 9.2 GB to 98 MB and stayed there.

The block time is no longer the limit. A block holds 182 transfers because a transfer is 23 KB
of JSON and a block may carry 4 MiB of it. Two thirds of those 23 KB are hex encoding and
repeated public keys. This release is the first step towards larger blocks: make what travels
between nodes small, before any rule about block size is changed.

## What changes

- **Packed JSON between nodes.** A long hex string (a signature, a public key) is sent as the
  bytes it spells, and a string that already appeared in the same message is sent as a
  reference. Unpacking gives back exactly the original bytes, so nothing that is signed or
  hashed changes. A full block from testnet (block 2930, 4.22 MB of JSON) packs to 0.77 MB in
  8.5 ms; that block has one sender, and a block of all-different senders packs to about a
  third. Block pages, block push, transaction forwarding and consensus messages use it.
- **Only between nodes that both understand it.** A node says so with a header. A node on an
  older release, a wallet, an explorer and the public API get plain JSON as before. Size limits
  are unchanged and apply to the unpacked size.
- **A block request reads only what it returns.** `GET /api/blocks?from_height=H&limit=N` used
  to read every block from `H` to the tip into memory and keep the first `N`. It now stops at
  `N` blocks or 32 MiB, whichever comes first, so a page may hold fewer blocks than asked for.
  A node catching up keeps asking until it is level.
- **Freed memory goes back to the system.** On a testnet node after a 3,000-transfer burst the
  C library held 2.70 GB for 1.95 GB in use. The node now asks it, twice a minute, to return
  what is free.
- **Packed blocks on disk can be read, and are not written yet.** That is deliberate: a node on
  1.7.5 can still be put back on 1.7.4. Writing the packed form comes in a later release.

Not measured yet: the effect on burst speed, and whether memory now stays level on an idle
node (on 1.7.4 it rose about 200 MB an hour). Both are what this release is for.

## Upgrading a testnet node

Nodes with the auto-updater take 1.7.5 by themselves. To do it now:

```bash
sudo rougechain-update run --now --network testnet
```

A testnet node cannot go back to a 1.6.x release (see 1.7.0).

| | |
|---|---|
| Version | `quantum-vault-daemon --version` reports `1.7.5` |
| Binary | `quantum-vault-daemon-r2bsoak-d350835` |
| sha256 | `54390b7433940f06f340a6522323d09d8a149865af74b58bdf954e838e519d21` |
| Size | 31,470,096 bytes |
| CLI | `rougechain` 1.3.0, unchanged |
| Activation | none new. Testnet: `consensus_r2b` at block 2150 (since 1.7.0). Mainnet: not scheduled |
