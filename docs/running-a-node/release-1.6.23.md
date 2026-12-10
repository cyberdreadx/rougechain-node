# RougeChain node release 1.6.23: a peer that does not answer no longer stalls sync (2026-12)

**Recommended for every node, most of all for nodes that do not produce blocks.** It contains
everything in 1.6.22 and changes no consensus rule: a node on 1.6.22 and a node on 1.6.23 accept
exactly the same blocks. There is no activation height.

## What changed

- **Every request to a peer has a time limit.** A node asks its peers for new blocks one after
  the other. Two of those requests (a page of blocks, and the peer's own peer list) had no
  time limit. A peer that did not answer the connection attempt at all (switched off, or
  behind a firewall that drops the packets) held the node for as long as the operating system
  keeps trying, about two minutes, before the next peer was asked. A node with one such peer
  could stay minutes behind the chain after a busy period, with nothing in its log. A
  connection attempt is now given up after 5 seconds and a page of blocks after 90 seconds.
- **A node that misses a block catches up at once.** When a peer sends a block that is further
  ahead than the node's next block, the node now asks its peers for the missing blocks
  immediately instead of at its next scheduled round (up to 15 seconds later).
- **A block that arrives twice is not held against the peer.** When the same block reached a
  node from a peer's push and from its own request at the same moment, the node counted that as
  a failure of the peer and paused asking it, for longer each time. It no longer does.
- **The log says whether a peer took a block.** The producer logged `Broadcast block N to
  <peer>` whenever the peer answered. It now logs `<peer> did not take block N (it will
  sync)` when the peer answered that it did not attach the block.
- No other change. `quantum-vault-daemon --version` reports `1.6.23`. The `rougechain` CLI is
  unchanged (1.3.0).

The upgrade schedule is unchanged: the shielded pool V2 has been active on mainnet since block
360 (testnet: block 1480). See the [upgrade schedule](upgrade-schedule.md).

### Measured

On a private two-node network whose second node also listed one address that never answers,
after 2,000 transfers the second node was level with the producer 101.7 seconds after the
last transfer on 1.6.22, and 1.7 seconds after it on 1.6.23.

### If you run more than one node

Check that your nodes can reach each other's API port, not only the port of one of them. A
firewall that silently drops the connection is what caused the delay above.

## Production binary

| Item | Value |
|---|---|
| Binary | `quantum-vault-daemon` |
| sha256 | `699189a67ab1d5603c26563d01f1c09229cee4603d68ec259ef991cfce2e037c` |
| Size | 30,133,248 bytes |
| Source | quantum-vault `d52a7bb`; public [`rougechain-node`](https://github.com/cyberdreadx/rougechain-node) |
| Toolchain | rustc 1.94.0 (4a4ef493e 2026-03-02), `x86_64-unknown-linux-gnu` |
| Download | `https://api.rougechain.io/releases/quantum-vault-daemon-syncwake-d52a7bb` |
| CLI | `rougechain` 1.3.0, `rougechain-290d4a2`, sha256 `0df5a526a120eeb12ac77a5a86b6b448bbdf80b371c63db0a4c1427ef22f6870` (unchanged) |
| Installer | `install-validator-2.1.1-aec42822.sh` (unchanged) |

Built twice from clean; the two builds were byte-identical. The release is described by manifests
signed with the release keys ([Signed releases](releases.md)).

## Upgrade

Nodes installed with the one-line installer and [auto-update](auto-update.md) install this release by
themselves. Otherwise:

```bash
curl -fLo /tmp/quantum-vault-daemon https://api.rougechain.io/releases/quantum-vault-daemon-syncwake-d52a7bb
echo "699189a67ab1d5603c26563d01f1c09229cee4603d68ec259ef991cfce2e037c  /tmp/quantum-vault-daemon" | sha256sum -c
systemctl cat rougechain-validator | grep ExecStart      # the first path is the binary your node runs
BIN=/path/from/ExecStart/quantum-vault-daemon             # set this to that path
sudo systemctl stop rougechain-validator
sudo cp -p "$BIN" "$BIN.pre-1.6.23" && sudo install -m 755 /tmp/quantum-vault-daemon "$BIN"
sudo systemctl start rougechain-validator
```

**Check** after the restart: the node follows the chain, `"$BIN" --version` prints
`quantum-vault-daemon 1.6.23`, and on mainnet `/api/stats` shows `upgrade_schedule.shield_v2`
as `360`.

To go back, stop the node, restore the `.pre-1.6.23` binary and start it again. A mainnet node
must stay on 1.6.21 or later.
