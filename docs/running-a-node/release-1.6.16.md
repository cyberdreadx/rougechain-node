# RougeChain node release 1.6.16: nodes far behind catch up (2026-12)

**Optional for every node, mainnet and testnet. Recommended for new nodes and for any node that has
been offline.** No consensus rule changes and no new activation height.

## What changed

- **A node far behind catches up.** A syncing node asked its peer for the newest blocks without
  saying where it was; a peer answers that with at most 100 blocks. A node more than 100 blocks
  behind received blocks that did not connect to its own chain, refused them, and asked again in
  the same way. A new node received the first 1,000 blocks and then met the same limit, so a
  chain longer than about 1,100 blocks could not be synced from the start. A node now asks from
  its own height and continues page by page (1,000 blocks a page) until it is level with the
  peer. Every block still goes through the full verified import. Reported as
  [rougechain-node#89](https://github.com/cyberdreadx/rougechain-node/issues/89).
- **Lighter sync between nodes that are level.** A node that is up to date now fetches one block
  per check instead of the peer's newest 100.
- **Solana bridge code is included and inactive.** The node contains the SOL ⇄ qSOL bridge
  verifier. It does nothing unless the operator of a bridge node sets a Solana custody address
  (`QV_BRIDGE_SOL_CUSTODY`); without it the bridge routes answer "Solana bridge is not enabled".
  It is under trial on testnet and is not enabled on mainnet. It adds no chain rule: bridge mints
  and withdrawals are the transaction types the chain already has.
- `quantum-vault-daemon --version` reports `1.6.16`. The `rougechain` CLI is unchanged (1.3.0).

The chain rules are unchanged: this binary replays mainnet history to the same state root as 1.6.15.
Everything in release 1.6.15 is included.

## Production binary

| Item | Value |
|---|---|
| Binary | `quantum-vault-daemon` |
| sha256 | `4cd0c56619dcd450245a5416a8be288656b136766553c9e39e1b9bc6a6b91dee` |
| Size | 29,785,464 bytes |
| Source | quantum-vault `68ec3da`; public [`rougechain-node`](https://github.com/cyberdreadx/rougechain-node) |
| Toolchain | rustc 1.94.0 (4a4ef493e 2026-03-02), `x86_64-unknown-linux-gnu` |
| Download | `https://api.rougechain.io/releases/quantum-vault-daemon-sync-68ec3da` |
| CLI | `rougechain` 1.3.0, `rougechain-290d4a2`, sha256 `0df5a526a120eeb12ac77a5a86b6b448bbdf80b371c63db0a4c1427ef22f6870` (unchanged) |
| Installer | `install-validator-2.1.1-aec42822.sh` (unchanged) |

Built twice from clean; the two builds were byte-identical. The release is described by manifests
signed with the release keys ([Signed releases](releases.md)).

## Upgrade

Nodes installed with the one-line installer and [auto-update](auto-update.md) install this release by
themselves. Otherwise:

```bash
curl -fLo /tmp/quantum-vault-daemon https://api.rougechain.io/releases/quantum-vault-daemon-sync-68ec3da
echo "4cd0c56619dcd450245a5416a8be288656b136766553c9e39e1b9bc6a6b91dee  /tmp/quantum-vault-daemon" | sha256sum -c
systemctl cat rougechain-validator | grep ExecStart      # the first path is the binary your node runs
BIN=/path/from/ExecStart/quantum-vault-daemon             # set this to that path
sudo systemctl stop rougechain-validator
sudo cp -p "$BIN" "$BIN.pre-1.6.16" && sudo install -m 755 /tmp/quantum-vault-daemon "$BIN"
sudo systemctl start rougechain-validator
```

**Check** after the restart: the node follows the chain and `"$BIN" --version` prints
`quantum-vault-daemon 1.6.16`. A node that was stopped far behind the chain now advances.

To go back, stop the node, restore the `.pre-1.6.16` binary and start it again.
