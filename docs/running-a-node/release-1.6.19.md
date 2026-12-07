# RougeChain node release 1.6.19: block-import robustness (2026-12)

**Recommended for every node, and it replaces 1.6.18 as the release mainnet nodes must run before
mainnet block 330.** It contains everything in 1.6.18 and changes no consensus rule: a node on
1.6.18 and a node on 1.6.19 accept exactly the same blocks.

## What changed

- **Shortening text for log lines can no longer stop the node.** Log messages and short ids
  cut keys, hashes and addresses to their first characters by byte position, which fails on
  text that is shorter than expected or not plain ASCII. Every such place now goes through one
  helper that never cuts inside a character. Output for ordinary keys and hashes is unchanged.
- **Block import recovers after an internal error.** Since 1.6.14 a node imports one block at a
  time. An unexpected error during one import could leave that gate closed, so that the node
  refused every later block until it was restarted. The gate now reopens by itself.
- No other change. `quantum-vault-daemon --version` reports `1.6.19`. The `rougechain` CLI is
  unchanged (1.3.0).

The upgrade schedule is the one in 1.6.18: LOCKED_EDITION activates on mainnet at block 330
(testnet: active since block 1700). See the [upgrade schedule](upgrade-schedule.md).

## Production binary

| Item | Value |
|---|---|
| Binary | `quantum-vault-daemon` |
| sha256 | `a73bbe9ecd677f179caac4fc018fe76cc18212595791446803667cc189747aba` |
| Size | 29,981,888 bytes |
| Source | quantum-vault `4771214`; public [`rougechain-node`](https://github.com/cyberdreadx/rougechain-node) |
| Toolchain | rustc 1.94.0 (4a4ef493e 2026-03-02), `x86_64-unknown-linux-gnu` |
| Download | `https://api.rougechain.io/releases/quantum-vault-daemon-textsafe-4771214` |
| CLI | `rougechain` 1.3.0, `rougechain-290d4a2`, sha256 `0df5a526a120eeb12ac77a5a86b6b448bbdf80b371c63db0a4c1427ef22f6870` (unchanged) |
| Installer | `install-validator-2.1.1-aec42822.sh` (unchanged) |

Built twice from clean; the two builds were byte-identical. The release is described by manifests
signed with the release keys ([Signed releases](releases.md)).

## Upgrade

Nodes installed with the one-line installer and [auto-update](auto-update.md) install this release by
themselves. Otherwise:

```bash
curl -fLo /tmp/quantum-vault-daemon https://api.rougechain.io/releases/quantum-vault-daemon-textsafe-4771214
echo "a73bbe9ecd677f179caac4fc018fe76cc18212595791446803667cc189747aba  /tmp/quantum-vault-daemon" | sha256sum -c
systemctl cat rougechain-validator | grep ExecStart      # the first path is the binary your node runs
BIN=/path/from/ExecStart/quantum-vault-daemon             # set this to that path
sudo systemctl stop rougechain-validator
sudo cp -p "$BIN" "$BIN.pre-1.6.19" && sudo install -m 755 /tmp/quantum-vault-daemon "$BIN"
sudo systemctl start rougechain-validator
```

**Check** after the restart: the node follows the chain, `"$BIN" --version` prints
`quantum-vault-daemon 1.6.19`, and on mainnet `/api/stats` shows `upgrade_schedule.locked_edition`
as `330`.

To go back, stop the node, restore the `.pre-1.6.19` binary and start it again. After mainnet
block 330 a mainnet node must stay on 1.6.18 or later.
