# RougeChain node release 1.6.20: one spelling per block signature (2026-12)

**Recommended for every node, most of all for nodes that sync from peers they do not run
themselves.** It contains everything in 1.6.19 and changes no consensus rule for honest blocks: a
node on 1.6.19 and a node on 1.6.20 accept exactly the same blocks produced by the network.

## What changed

- **A block is accepted only with its signature in the standard spelling.** A block's
  identifier (its hash) is computed over the proposer's signature as text, and until now a node
  accepted that text in more than one spelling. A block passed on in a non-standard spelling
  could therefore be taken in under a different identifier than the rest of the network uses,
  leaving the receiving node unable to follow the chain until an operator repaired it. From
  this release a node accepts only the spelling every node produces (lowercase hexadecimal).
  Every existing block on mainnet and testnet already has it, so nothing changes for the chain
  and there is no activation height.
- No other change. `quantum-vault-daemon --version` reports `1.6.20`. The `rougechain` CLI is
  unchanged (1.3.0).

The upgrade schedule is unchanged: LOCKED_EDITION has been active on mainnet since block 330
(testnet: block 1700). See the [upgrade schedule](upgrade-schedule.md).

## Production binary

| Item | Value |
|---|---|
| Binary | `quantum-vault-daemon` |
| sha256 | `dd14ca9024562b73ba26d8cb17eb46021e01febe1a3225b7b8c1001e8ffe4d5a` |
| Size | 29,985,696 bytes |
| Source | quantum-vault `de209c8`; public [`rougechain-node`](https://github.com/cyberdreadx/rougechain-node) |
| Toolchain | rustc 1.94.0 (4a4ef493e 2026-03-02), `x86_64-unknown-linux-gnu` |
| Download | `https://api.rougechain.io/releases/quantum-vault-daemon-canonsig-de209c8` |
| CLI | `rougechain` 1.3.0, `rougechain-290d4a2`, sha256 `0df5a526a120eeb12ac77a5a86b6b448bbdf80b371c63db0a4c1427ef22f6870` (unchanged) |
| Installer | `install-validator-2.1.1-aec42822.sh` (unchanged) |

Built twice from clean; the two builds were byte-identical. The release is described by manifests
signed with the release keys ([Signed releases](releases.md)).

## Upgrade

Nodes installed with the one-line installer and [auto-update](auto-update.md) install this release by
themselves. Otherwise:

```bash
curl -fLo /tmp/quantum-vault-daemon https://api.rougechain.io/releases/quantum-vault-daemon-canonsig-de209c8
echo "dd14ca9024562b73ba26d8cb17eb46021e01febe1a3225b7b8c1001e8ffe4d5a  /tmp/quantum-vault-daemon" | sha256sum -c
systemctl cat rougechain-validator | grep ExecStart      # the first path is the binary your node runs
BIN=/path/from/ExecStart/quantum-vault-daemon             # set this to that path
sudo systemctl stop rougechain-validator
sudo cp -p "$BIN" "$BIN.pre-1.6.20" && sudo install -m 755 /tmp/quantum-vault-daemon "$BIN"
sudo systemctl start rougechain-validator
```

**Check** after the restart: the node follows the chain, `"$BIN" --version` prints
`quantum-vault-daemon 1.6.20`, and on mainnet `/api/stats` shows `upgrade_schedule.locked_edition`
as `330`.

To go back, stop the node, restore the `.pre-1.6.20` binary and start it again. A mainnet node
must stay on 1.6.18 or later.
