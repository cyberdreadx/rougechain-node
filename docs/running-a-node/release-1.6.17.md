# RougeChain node release 1.6.17: locked-edition NFT collections on testnet (2026-12)

**Mandatory for every testnet node before testnet block 1700. Optional on mainnet**, where it
changes no rule and sets no activation height.

## What changed

- **Locked-edition NFT collections (LOCKED_EDITION).** A collection created with `lockedArt: true`
  fixes its art: every token minted into it is a copy of the collection's own on-chain image,
  named `<collection name> #<token id>`. The art, attributes and name a minter sends are ignored,
  the creator's included. Such a collection needs an inline `data:image/…` image of at most
  32 KiB and a max supply; any wallet may mint until the supply is reached, at the collection's
  mint price. From the same height a collection can be created only once. The full rule is in the
  [upgrade schedule](upgrade-schedule.md#locked-edition); usage is in
  [NFT Collections](../nfts/collections.md#locked-editions).
- **Activation: testnet block 1700. Not scheduled on mainnet.** The upgrade adds transaction
  fields and a state-root section, so a testnet node still on an earlier release stops following
  the chain once a locked collection exists after block 1700.
- `GET /api/nft/collection/:id` returns `locked_art`, `art_hash` and `art_attributes`.
- `quantum-vault-daemon --version` reports `1.6.17`. The `rougechain` CLI is unchanged (1.3.0).

On mainnet the chain rules are unchanged. Everything in release 1.6.16 is included.

## Production binary

| Item | Value |
|---|---|
| Binary | `quantum-vault-daemon` |
| sha256 | `7174755ebae51a088497e99ef40d76e1a6fe125a14363a61dc7d8529ce8c1c5b` |
| Size | 29,981,872 bytes |
| Source | quantum-vault `9bd6427`; public [`rougechain-node`](https://github.com/cyberdreadx/rougechain-node) |
| Toolchain | rustc 1.94.0 (4a4ef493e 2026-03-02), `x86_64-unknown-linux-gnu` |
| Download | `https://api.rougechain.io/releases/quantum-vault-daemon-lockededition-9bd6427` |
| CLI | `rougechain` 1.3.0, `rougechain-290d4a2`, sha256 `0df5a526a120eeb12ac77a5a86b6b448bbdf80b371c63db0a4c1427ef22f6870` (unchanged) |
| Installer | `install-validator-2.1.1-aec42822.sh` (unchanged) |

Built twice from clean; the two builds were byte-identical. The release is described by manifests
signed with the release keys ([Signed releases](releases.md)).

## Upgrade

Nodes installed with the one-line installer and [auto-update](auto-update.md) install this release by
themselves. Otherwise:

```bash
curl -fLo /tmp/quantum-vault-daemon https://api.rougechain.io/releases/quantum-vault-daemon-lockededition-9bd6427
echo "7174755ebae51a088497e99ef40d76e1a6fe125a14363a61dc7d8529ce8c1c5b  /tmp/quantum-vault-daemon" | sha256sum -c
systemctl cat rougechain-validator | grep ExecStart      # the first path is the binary your node runs
BIN=/path/from/ExecStart/quantum-vault-daemon             # set this to that path
sudo systemctl stop rougechain-validator
sudo cp -p "$BIN" "$BIN.pre-1.6.17" && sudo install -m 755 /tmp/quantum-vault-daemon "$BIN"
sudo systemctl start rougechain-validator
```

**Check** after the restart: the node follows the chain, `"$BIN" --version` prints
`quantum-vault-daemon 1.6.17`, and on testnet `/api/stats` shows `upgrade_schedule.locked_edition`
as `1700`.

To go back before testnet block 1700, stop the node, restore the `.pre-1.6.17` binary and start it
again. After block 1700 a testnet node must stay on 1.6.17 or later.
