# RougeChain node release 1.6.15: testnet nodes follow bridge withdrawals (2026-12)

**Optional on mainnet. Needed on testnet nodes that do not produce blocks.** No consensus rule
changes on mainnet and no new activation height.

## What changed

- **Testnet: a bridge withdrawal no longer stops the other testnet nodes.** A bridge withdrawal is
  co-signed by the bridge operator's node. Other nodes accept that signature only from a bridge
  authority key, which on mainnet comes from the genesis file. Testnet runs without a genesis
  file, so a testnet node that did not produce the withdrawal rejected its block with
  `Block has 1 invalid tx signatures` and stopped following the chain (seen at testnet block 1537).
  Release 1.6.11 already gave testnet a fixed authority key for faucet payouts and bridge mints;
  the same key is now also accepted for the withdrawal signature. A testnet node on 1.6.15 that
  was stopped at such a block continues by itself.
- **Mainnet is unchanged.** Mainnet nodes start with the genesis file, which names the bridge
  authority, and already accept each other's bridge withdrawals. A chain other than testnet that
  runs without a genesis file still has no bridge authority, as before.
- Also included, already on the main branch and local to the node (no chain rule): reply counts
  in social post statistics, and the verifier for personal deposit addresses of the card on-ramp
  (not switched on anywhere).
- `quantum-vault-daemon --version` reports `1.6.15`. The `rougechain` CLI is unchanged (1.3.0).

The chain rules are unchanged: this binary applies every block the same way as 1.6.14.
Everything in release 1.6.14 is included.

## Production binary

| Item | Value |
|---|---|
| Binary | `quantum-vault-daemon` |
| sha256 | `b45b0261e09df0407628612c8550785d7bad494838b2e412b1e7640092b8da13` |
| Size | 29,556,072 bytes |
| Source | quantum-vault `14ed402`; public [`rougechain-node`](https://github.com/cyberdreadx/rougechain-node) |
| Toolchain | rustc 1.94.0 (4a4ef493e 2026-03-02), `x86_64-unknown-linux-gnu` |
| Download | `https://api.rougechain.io/releases/quantum-vault-daemon-authority-14ed402` |
| CLI | `rougechain` 1.3.0, `rougechain-290d4a2`, sha256 `0df5a526a120eeb12ac77a5a86b6b448bbdf80b371c63db0a4c1427ef22f6870` (unchanged) |
| Installer | `install-validator-2.1.1-aec42822.sh` (unchanged) |

Built twice from clean; the two builds were byte-identical. The release is described by manifests
signed with the release keys ([Signed releases](releases.md)).

## Upgrade

Nodes installed with the one-line installer and [auto-update](auto-update.md) install this release by
themselves. Otherwise:

```bash
curl -fLo /tmp/quantum-vault-daemon https://api.rougechain.io/releases/quantum-vault-daemon-authority-14ed402
echo "b45b0261e09df0407628612c8550785d7bad494838b2e412b1e7640092b8da13  /tmp/quantum-vault-daemon" | sha256sum -c
systemctl cat rougechain-validator | grep ExecStart      # the first path is the binary your node runs
BIN=/path/from/ExecStart/quantum-vault-daemon             # set this to that path
sudo systemctl stop rougechain-validator
sudo cp -p "$BIN" "$BIN.pre-1.6.15" && sudo install -m 755 /tmp/quantum-vault-daemon "$BIN"
sudo systemctl start rougechain-validator
```

**Check** after the restart: the node follows the chain and `"$BIN" --version` prints
`quantum-vault-daemon 1.6.15`.

To go back, stop the node, restore the `.pre-1.6.15` binary and start it again.
