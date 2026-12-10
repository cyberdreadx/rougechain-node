# RougeChain node release 1.6.24: blocks reach peers in order (2026-12)

**Recommended for every node, and it replaces 1.6.23.** It contains everything in 1.6.23 and
changes no consensus rule: nodes on 1.6.22, 1.6.23 and 1.6.24 accept exactly the same blocks.
There is no activation height.

## What changed

- **A producer sends its blocks to each peer one at a time, in order.** Until now every new
  block was sent to a peer in its own request, all at once. When many blocks were produced in a
  few seconds, a later block could arrive before an earlier one; the peer could not attach it,
  refused it, and had to ask for the missing blocks. A producer now sends block N + 1 to a peer
  after that peer has answered for block N. If a peer does not take a block, or more than 64
  blocks are waiting for it, the producer stops sending the waiting ones and the peer catches
  up with its own sync.
- **A node that misses a block asks again at most every 2 seconds.** Release 1.6.23 made a node
  ask its peers at once whenever a block did not attach. Together with blocks arriving out of
  order, a node on 1.6.23 asked the producer for the same range of blocks over and over while
  the producer was at its busiest, which slowed block production under load. On testnet a
  burst of 2,000 transfers ran at about 130 transfers per second on 1.6.23, against about 335
  on 1.6.22.
- No other change. `quantum-vault-daemon --version` reports `1.6.24`. The `rougechain` CLI is
  unchanged (1.3.0).

The upgrade schedule is unchanged: the shielded pool V2 has been active on mainnet since block
360 (testnet: block 1480). See the [upgrade schedule](upgrade-schedule.md).

### Measured

On testnet (three nodes on three machines; the producer on this change, the other two on
1.6.23), 2,000 transfers submitted as fast as the producer took them were all included at about
331 transfers per second, one block was not taken by a peer, and both other nodes were level
with the producer within 9 seconds of the last transfer. This is a testnet figure for one
short burst of plain transfers; it is not a measurement of mainnet.

### Coming from 1.6.23

Nothing is lost on 1.6.23 and a node on it follows the chain. It is slower only while many
blocks are produced in a few seconds. Upgrade when convenient.

## Production binary

| Item | Value |
|---|---|
| Binary | `quantum-vault-daemon` |
| sha256 | `4fdd38aee35a83e0b7479e8851ee03cff5e8ca5e335cebe8af98a7ef8988c828` |
| Size | 30,193,192 bytes |
| Source | quantum-vault `14168bc`; public [`rougechain-node`](https://github.com/cyberdreadx/rougechain-node) |
| Toolchain | rustc 1.94.0 (4a4ef493e 2026-03-02), `x86_64-unknown-linux-gnu` |
| Download | `https://api.rougechain.io/releases/quantum-vault-daemon-orderedpush-14168bc` |
| CLI | `rougechain` 1.3.0, `rougechain-290d4a2`, sha256 `0df5a526a120eeb12ac77a5a86b6b448bbdf80b371c63db0a4c1427ef22f6870` (unchanged) |
| Installer | `install-validator-2.1.1-aec42822.sh` (unchanged) |

Built twice from clean; the two builds were byte-identical. The release is described by manifests
signed with the release keys ([Signed releases](releases.md)).

## Upgrade

Nodes installed with the one-line installer and [auto-update](auto-update.md) install this release by
themselves. Otherwise:

```bash
curl -fLo /tmp/quantum-vault-daemon https://api.rougechain.io/releases/quantum-vault-daemon-orderedpush-14168bc
echo "4fdd38aee35a83e0b7479e8851ee03cff5e8ca5e335cebe8af98a7ef8988c828  /tmp/quantum-vault-daemon" | sha256sum -c
systemctl cat rougechain-validator | grep ExecStart      # the first path is the binary your node runs
BIN=/path/from/ExecStart/quantum-vault-daemon             # set this to that path
sudo systemctl stop rougechain-validator
sudo cp -p "$BIN" "$BIN.pre-1.6.24" && sudo install -m 755 /tmp/quantum-vault-daemon "$BIN"
sudo systemctl start rougechain-validator
```

**Check** after the restart: the node follows the chain, `"$BIN" --version` prints
`quantum-vault-daemon 1.6.24`, and on mainnet `/api/stats` shows `upgrade_schedule.shield_v2`
as `360`.

To go back, stop the node, restore the `.pre-1.6.24` binary and start it again. A mainnet node
must stay on 1.6.21 or later.
