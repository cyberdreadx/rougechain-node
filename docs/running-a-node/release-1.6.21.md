# RougeChain node release 1.6.21: shielded pool V2 on mainnet at block 360 (2026-12)

**Mandatory for every mainnet node before mainnet block 360.** Recommended for testnet nodes: it
fixes how a node clears its transaction queue (below) and changes no testnet rule.

## What changed

- **The shielded pool V2 activates on mainnet at block 360.** From that block mainnet nodes
  accept, verify and apply `shield_v2`, `shielded_transfer_v2` and `unshield_v2` transactions
  under the rules of the shielded pool V2 specification, and `POST /api/shield-v2/submit` starts
  admitting them. The rules are the ones testnet has run since block 1480. The pool holds at
  most 1,000,000 XRGE in total; a shield that would take it above that is refused. The minimum
  fee of a shielded transaction is 1 XRGE.
- **Every mainnet validator must run 1.6.21 before block 360.** A node on an earlier release
  rejects the first block that carries a shielded transaction after block 360 and stops
  following the chain.
- **The shielded pool has not had an external audit.** The total cap above is the limit on what
  can be at risk until it has.
- **A node clears its queue after every block.** After a block is accepted, a node now removes
  from its queue the transactions that block contains, and every queued shielded transaction
  that the block made invalid (its notes were spent, or it expired). Before this release a node
  that did not produce the block kept such transactions and answered "accepted" when one was
  submitted again, although no block would ever include it. No block was affected: producers
  already refused them.
- No other change. `quantum-vault-daemon --version` reports `1.6.21`. The `rougechain` CLI is
  unchanged (1.3.0).

Everything in release 1.6.20 is included. See the [upgrade schedule](upgrade-schedule.md).

## Production binary

| Item | Value |
|---|---|
| Binary | `quantum-vault-daemon` |
| sha256 | `fccbe2142d836b74122067b1bd5c0f8eeb264a716cabcef1e9538d85f2761138` |
| Size | 29,994,328 bytes |
| Source | quantum-vault `8d6f4d2`; public [`rougechain-node`](https://github.com/cyberdreadx/rougechain-node) |
| Toolchain | rustc 1.94.0 (4a4ef493e 2026-03-02), `x86_64-unknown-linux-gnu` |
| Download | `https://api.rougechain.io/releases/quantum-vault-daemon-shield360-8d6f4d2` |
| CLI | `rougechain` 1.3.0, `rougechain-290d4a2`, sha256 `0df5a526a120eeb12ac77a5a86b6b448bbdf80b371c63db0a4c1427ef22f6870` (unchanged) |
| Installer | `install-validator-2.1.1-aec42822.sh` (unchanged) |

Built twice from clean; the two builds were byte-identical. The release is described by manifests
signed with the release keys ([Signed releases](releases.md)).

## Upgrade

Nodes installed with the one-line installer and [auto-update](auto-update.md) install this release by
themselves. Otherwise:

```bash
curl -fLo /tmp/quantum-vault-daemon https://api.rougechain.io/releases/quantum-vault-daemon-shield360-8d6f4d2
echo "fccbe2142d836b74122067b1bd5c0f8eeb264a716cabcef1e9538d85f2761138  /tmp/quantum-vault-daemon" | sha256sum -c
systemctl cat rougechain-validator | grep ExecStart      # the first path is the binary your node runs
BIN=/path/from/ExecStart/quantum-vault-daemon             # set this to that path
sudo systemctl stop rougechain-validator
sudo cp -p "$BIN" "$BIN.pre-1.6.21" && sudo install -m 755 /tmp/quantum-vault-daemon "$BIN"
sudo systemctl start rougechain-validator
```

**Check** after the restart: the node follows the chain, `"$BIN" --version` prints
`quantum-vault-daemon 1.6.21`, and on mainnet `/api/stats` shows `upgrade_schedule.shield_v2`
as `360`.

Going back to an earlier release is safe only while mainnet is below block 360: stop the node,
restore the `.pre-1.6.21` binary and start it again. From block 360 a mainnet node must stay on
1.6.21 or later.
