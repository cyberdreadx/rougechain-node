# RougeChain node release 1.6.14: one block import at a time (2026-11)

**Optional for every node, mainnet and testnet.** No consensus rule changes and no new activation
height.

## What changed

- **One block import at a time.** A node can receive the same block twice at the same moment:
  once pushed by the node that built it and once fetched by its own sync. Both copies passed the
  "does it extend my tip" check before either was stored, and both could be applied. Where blocks
  carry a state root (mainnet since block 18, testnet likewise) a block applied on top of itself
  does not match its root and is refused, and the mainnet nodes have reported identical state
  roots throughout. On a network whose blocks carry no state root, the block's transfers were
  applied twice on that node (seen on a local test network). Block import now runs one block at
  a time, so the second copy is refused as "doesn't extend the tip".
- `quantum-vault-daemon --version` reports `1.6.14`. The `rougechain` CLI is unchanged (1.3.0).

The chain rules are unchanged: this binary replays mainnet history to the same state root as 1.6.13.
Everything in release 1.6.13 is included.

## Production binary

| Item | Value |
|---|---|
| Binary | `quantum-vault-daemon` |
| sha256 | `ab9d3e05d3eb8cf32b9bcb3ea1474ff3f564d747df9bb0b2492556aa786ada5c` |
| Size | 29,562,152 bytes |
| Source | quantum-vault `0c7534b`; public [`rougechain-node`](https://github.com/cyberdreadx/rougechain-node) |
| Toolchain | rustc 1.94.0 (4a4ef493e 2026-03-02), `x86_64-unknown-linux-gnu` |
| Download | `https://api.rougechain.io/releases/quantum-vault-daemon-import-0c7534b` |
| CLI | `rougechain` 1.3.0, `rougechain-290d4a2`, sha256 `0df5a526a120eeb12ac77a5a86b6b448bbdf80b371c63db0a4c1427ef22f6870` (unchanged) |
| Installer | `install-validator-2.1.1-aec42822.sh` (unchanged) |

Built twice from clean; the two builds were byte-identical. The release is described by manifests
signed with the release keys ([Signed releases](releases.md)).

## Upgrade

Nodes installed with the one-line installer and [auto-update](auto-update.md) install this release by
themselves. Otherwise:

```bash
curl -fLo /tmp/quantum-vault-daemon https://api.rougechain.io/releases/quantum-vault-daemon-import-0c7534b
echo "ab9d3e05d3eb8cf32b9bcb3ea1474ff3f564d747df9bb0b2492556aa786ada5c  /tmp/quantum-vault-daemon" | sha256sum -c
systemctl cat rougechain-validator | grep ExecStart      # the first path is the binary your node runs
BIN=/path/from/ExecStart/quantum-vault-daemon             # set this to that path
sudo systemctl stop rougechain-validator
sudo cp -p "$BIN" "$BIN.pre-1.6.14" && sudo install -m 755 /tmp/quantum-vault-daemon "$BIN"
sudo systemctl start rougechain-validator
```

**Check** after the restart: the node follows the chain as before and `"$BIN" --version` prints
`quantum-vault-daemon 1.6.14`.

To go back, stop the node, restore the `.pre-1.6.14` binary and start it again.
