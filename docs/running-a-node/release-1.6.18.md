# RougeChain node release 1.6.18: locked-edition NFT collections on mainnet (2026-12)

**Mandatory for every mainnet node before mainnet block 330.** Testnet nodes may install it; on
testnet it changes nothing (LOCKED_EDITION has been active there since block 1700).

## What changed

- **LOCKED_EDITION activates on mainnet at block 330.** The rule is the one release 1.6.17
  brought to testnet: a collection created with `lockedArt: true` fixes its art, and every token
  minted into it is a copy of the collection's own on-chain image, named
  `<collection name> #<token id>`; the art, attributes and name a minter sends are ignored, the
  creator's included. Such a collection needs an inline `data:image/…` image of at most 32 KiB
  and a max supply. From the same height a collection can be created only once. The full rule is
  in the [upgrade schedule](upgrade-schedule.md#locked-edition); usage is in
  [NFT Collections](../nfts/collections.md#locked-editions).
- **Every mainnet validator must run 1.6.18 before block 330.** The upgrade adds transaction
  fields and a state-root section; a node on an earlier release stops following the chain once a
  locked collection exists after block 330.
- No other change. `quantum-vault-daemon --version` reports `1.6.18`. The `rougechain` CLI is
  unchanged (1.3.0).

Everything in release 1.6.17 is included.

## Production binary

| Item | Value |
|---|---|
| Binary | `quantum-vault-daemon` |
| sha256 | `06f8ec48673155bfb1ddbbd9746d26ef0394d9443b1d715621b977c113ea339e` |
| Size | 29,982,360 bytes |
| Source | quantum-vault `d7175a4`; public [`rougechain-node`](https://github.com/cyberdreadx/rougechain-node) |
| Toolchain | rustc 1.94.0 (4a4ef493e 2026-03-02), `x86_64-unknown-linux-gnu` |
| Download | `https://api.rougechain.io/releases/quantum-vault-daemon-lockededition-d7175a4` |
| CLI | `rougechain` 1.3.0, `rougechain-290d4a2`, sha256 `0df5a526a120eeb12ac77a5a86b6b448bbdf80b371c63db0a4c1427ef22f6870` (unchanged) |
| Installer | `install-validator-2.1.1-aec42822.sh` (unchanged) |

Built twice from clean; the two builds were byte-identical. The release is described by manifests
signed with the release keys ([Signed releases](releases.md)).

## Upgrade

Nodes installed with the one-line installer and [auto-update](auto-update.md) install this release by
themselves. Otherwise:

```bash
curl -fLo /tmp/quantum-vault-daemon https://api.rougechain.io/releases/quantum-vault-daemon-lockededition-d7175a4
echo "06f8ec48673155bfb1ddbbd9746d26ef0394d9443b1d715621b977c113ea339e  /tmp/quantum-vault-daemon" | sha256sum -c
systemctl cat rougechain-validator | grep ExecStart      # the first path is the binary your node runs
BIN=/path/from/ExecStart/quantum-vault-daemon             # set this to that path
sudo systemctl stop rougechain-validator
sudo cp -p "$BIN" "$BIN.pre-1.6.18" && sudo install -m 755 /tmp/quantum-vault-daemon "$BIN"
sudo systemctl start rougechain-validator
```

**Check** after the restart: the node follows the chain, `"$BIN" --version` prints
`quantum-vault-daemon 1.6.18`, and on mainnet `/api/stats` shows `upgrade_schedule.locked_edition`
as `330`.

To go back before mainnet block 330, stop the node, restore the `.pre-1.6.18` binary and start it
again. After block 330 a mainnet node must stay on 1.6.18 or later.
