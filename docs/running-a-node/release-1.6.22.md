# RougeChain node release 1.6.22: faster transaction forwarding, no lost transfers (2026-12)

**Recommended for every node.** It contains everything in 1.6.21 and changes no consensus rule:
a node on 1.6.21 and a node on 1.6.22 accept exactly the same blocks. There is no activation
height.

## What changed

- **Transactions are forwarded to peers in batches.** A node used to send every transaction it
  accepted to every peer in its own request, over a new connection each time. Under load that
  forwarding, not block production, limited how many transactions a node could take. A node now
  gathers what it has accepted and sends it to each peer in one request of at most 64
  transactions (`POST /api/tx/broadcast-batch`), over connections it keeps open. A peer on an
  earlier release does not have that route and is sent single requests as before, so nodes on
  1.6.21 and 1.6.22 work together.
- **A node no longer treats itself as a peer.** A node whose own address was in its peer list
  (in its configuration, or learnt from another node) forwarded every transaction and block to
  itself and checked its own signatures a second time. A node now asks each peer once for its
  node identifier and removes any address that turns out to be itself. The log line is
  `[peer] <address> is this node — removed from the peer list`.
- **Transfers submitted close together are no longer refused.** For the wallet routes
  (`/api/v2/...`) the node picks the transaction's sequence number. It used to give every
  submission between two blocks the same number, and a submission made while a block was being
  produced a number that block had just used; that one was refused with
  `Invalid nonce: must be > N, got N`. Every submission of an account now gets its own, rising
  number.
- **An accepted transfer is no longer dropped.** A transfer that arrived while a block was
  being produced could be answered "accepted" and then left out of every block. The node now
  keeps it and includes it in the next block.
- **Liquidity events name both tokens.** The receipt of an add-liquidity or remove-liquidity
  transaction now carries the pool's two token symbols, so an explorer can label both amounts
  without a second request. Receipts are kept by each node and are not part of consensus.
- No other change. `quantum-vault-daemon --version` reports `1.6.22`. The `rougechain` CLI is
  unchanged (1.3.0).

The upgrade schedule is unchanged: the shielded pool V2 has been active on mainnet since block
360 (testnet: block 1480). See the [upgrade schedule](upgrade-schedule.md).

### Measured

On a private two-node network on one 2-core machine, 2,000 transfers submitted as fast as the
node took them were all included, none refused, at about 200 transfers per second. A single
node on the same machine takes about 450 per second. These are private-network figures; they
are not a measurement of mainnet or testnet.

## Production binary

| Item | Value |
|---|---|
| Binary | `quantum-vault-daemon` |
| sha256 | `7943061db42e071955aedbf1b8b3c59cd978174ab9714913716d0cb913b8a5d8` |
| Size | 30,145,128 bytes |
| Source | quantum-vault `d341011`; public [`rougechain-node`](https://github.com/cyberdreadx/rougechain-node) |
| Toolchain | rustc 1.94.0 (4a4ef493e 2026-03-02), `x86_64-unknown-linux-gnu` |
| Download | `https://api.rougechain.io/releases/quantum-vault-daemon-txgossip-d341011` |
| CLI | `rougechain` 1.3.0, `rougechain-290d4a2`, sha256 `0df5a526a120eeb12ac77a5a86b6b448bbdf80b371c63db0a4c1427ef22f6870` (unchanged) |
| Installer | `install-validator-2.1.1-aec42822.sh` (unchanged) |

Built twice from clean; the two builds were byte-identical. The release is described by manifests
signed with the release keys ([Signed releases](releases.md)).

## Upgrade

Nodes installed with the one-line installer and [auto-update](auto-update.md) install this release by
themselves. Otherwise:

```bash
curl -fLo /tmp/quantum-vault-daemon https://api.rougechain.io/releases/quantum-vault-daemon-txgossip-d341011
echo "7943061db42e071955aedbf1b8b3c59cd978174ab9714913716d0cb913b8a5d8  /tmp/quantum-vault-daemon" | sha256sum -c
systemctl cat rougechain-validator | grep ExecStart      # the first path is the binary your node runs
BIN=/path/from/ExecStart/quantum-vault-daemon             # set this to that path
sudo systemctl stop rougechain-validator
sudo cp -p "$BIN" "$BIN.pre-1.6.22" && sudo install -m 755 /tmp/quantum-vault-daemon "$BIN"
sudo systemctl start rougechain-validator
```

**Check** after the restart: the node follows the chain, `"$BIN" --version` prints
`quantum-vault-daemon 1.6.22`, and on mainnet `/api/stats` shows `upgrade_schedule.shield_v2`
as `360`.

If a reverse proxy in front of your node blocks `/api/tx/broadcast` from the public internet,
the same rule should cover `/api/tx/broadcast-batch` (a rule on the prefix `/api/tx/broadcast`
already does).

To go back, stop the node, restore the `.pre-1.6.22` binary and start it again. A mainnet node
must stay on 1.6.21 or later.
