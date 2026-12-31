# RougeChain node release 1.7.6 — testnet only (2026-12)

**This release is for testnet nodes. Mainnet nodes stay on 1.6.24 and need to do nothing.**
Only the testnet manifest names 1.7.6; the mainnet manifest is unchanged.

1.7.6 continues the testnet trial of Consensus R2b ([1.7.0](release-1.7.0-testnet.md) to
[1.7.5](release-1.7.5-testnet.md)). Blocks are now stored in the packed form that 1.7.5 began
sending between nodes, and a slow block import says in the log where its time went. **No
consensus rule changes**, there is no activation height, and 1.7.5 and 1.7.6 nodes work
together.

## What 1.7.5 measured

Two pairs of bursts (1,000 and 2,000 transfers) on four validators, all on 1.7.5:

- **Traffic fell.** The primary sent about 67 MB during a pair of bursts. The same
  transactions and proposals as plain JSON are at least 270 MB. (1.7.4 was not measured the
  same way; the 270 MB is a calculation.)
- **Speed did not change.** 78 to 130 transfers a second for the 1,000 burst and 103 to 118 for
  the 2,000 burst, against 118 and 137 in the one run on 1.7.4. The spread between runs of the
  same release is as large as the difference between releases.
- **Importing a full block on the primary took about twice as long**, 465 and 484 ms on
  average against 219 ms, and varied between 160 ms and 1.3 s within one burst. The node was
  not short of processor time. The cause is not known, and the log gave only the total.
- **Memory** dropped back part of the way after a burst (2,296 MB to 2,138 MB in ten minutes)
  where 1.7.4 stayed at its peak. The level at rest was still about 2.1 GB.

## What changes

- **Blocks are written packed.** A block of 2 KB or more is stored in the packed form when that
  is smaller: long hex strings as the bytes they spell, repeated strings as references. A full
  testnet block of 4.22 MB of JSON is 0.77 MB packed. Unpacking gives back exactly the JSON, so
  block hashes, signatures and everything the API returns are unchanged. Blocks already on
  disk stay as they are and are read as before.
- **A slow import explains itself.** An import, or a check before voting, that takes 150 ms or
  more logs one line with the time of each step: header, signatures, rules, snapshot, execute,
  state root, validators, store block, receipts, records, certificate, vote, balance snapshot,
  mempool. Look for `timing: steps of`.
- **The memory hand-back has a setting.** `QV_MEMORY_RELEASE_SECS` is the number of seconds
  between hand-backs. The default is 30, as in 1.7.5; `0` turns it off. It exists so that its
  cost can be measured with the same binary.
- **A page of blocks is measured as JSON.** The 32 MiB limit of a block page counts the size
  the page is served in, whichever way its blocks are stored.

## Going back

A node that has written blocks on 1.7.6 can be put back on 1.7.5, which reads the packed
form. It cannot be put back on 1.7.4 or earlier: those releases cannot read a packed block.

## Upgrading a testnet node

Nodes with the auto-updater take 1.7.6 by themselves. To do it now:

```bash
sudo rougechain-update run --now --network testnet
```

A testnet node cannot go back to a 1.6.x release (see 1.7.0).

| | |
|---|---|
| Version | `quantum-vault-daemon --version` reports `1.7.6` |
| Binary | `quantum-vault-daemon-r2bsoak-73c670c` |
| sha256 | `136a2adc3dd4d06ce3236379238811cf2ce907cb3536f71c43c8a891bfa17a97` |
| Size | 31,493,848 bytes |
| CLI | `rougechain` 1.3.0, unchanged |
| Activation | none new. Testnet: `consensus_r2b` at block 2150 (since 1.7.0). Mainnet: not scheduled |
