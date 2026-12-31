# RougeChain node release 1.6.25: post signatures are kept (2026-12)

**Optional for validators; needed on nodes that serve the social API.** It contains everything in
1.6.24 and changes no consensus rule: nodes on 1.6.24 and 1.6.25 accept exactly the same blocks.
There is no activation height.

## What changed

- **The node keeps the author's signature on each social post.** Until now a node checked the
  signature on a new post and then discarded it, so a reader had to trust the node about who
  wrote a post. The signed request is now stored with the post and served at
  `GET /api/social/post/:postId/proof`, so anyone can check the ML-DSA-65 signature themselves.
- **Authors can sign posts made before this release.** `POST /api/v2/social/post/prove` takes
  one signature over up to 100 of the signer's own posts. Such a proof is marked `later`: it
  shows the author stands by the post as of the signing time, not that they signed it when it
  was posted. It never replaces an original proof.
  `GET /api/social/user/:pubkey/unproven` lists a user's posts that have no kept signature.
- **A new post's proof is given out 5 minutes after signing**, when the signed request can no
  longer be replayed. Until then the route answers `{ "proof": null, "available_at": … }`.
- **Deleting a post deletes its proof.** A signed payload longer than 32 KiB is not kept.
- Posts remain in the node's own database, not in blocks. A proof exists only on the node that
  received the post.
- No other change. `quantum-vault-daemon --version` reports `1.6.25`. The `rougechain` CLI is
  unchanged (1.3.0).

The format and the checking steps are in [Messaging and social](../advanced/messaging.md#post-proofs).

The upgrade schedule is unchanged: the shielded pool V2 has been active on mainnet since block
360. See the [upgrade schedule](upgrade-schedule.md).

This release is for mainnet. Testnet is on its own release line (1.7.x, a trial of consensus
rounds) and does not have this change yet.

## Production binary

| Item | Value |
|---|---|
| Binary | `quantum-vault-daemon` |
| sha256 | `254fa119f0cf53eb805285a78697a48a136d06e32f4bccfd7c1e5c9c700eebe7` |
| Size | 30,207,328 bytes |
| Source | quantum-vault `401b665`; public [`rougechain-node`](https://github.com/cyberdreadx/rougechain-node) |
| Toolchain | rustc 1.94.0 (4a4ef493e 2026-03-02), `x86_64-unknown-linux-gnu` |
| Download | `https://api.rougechain.io/releases/quantum-vault-daemon-postproofs-401b665` |
| CLI | `rougechain` 1.3.0, `rougechain-290d4a2`, sha256 `0df5a526a120eeb12ac77a5a86b6b448bbdf80b371c63db0a4c1427ef22f6870` (unchanged) |
| Installer | `install-validator-2.1.1-aec42822.sh` (unchanged) |

Built twice from clean; the two builds were byte-identical. The release is described by a manifest
signed with the release keys ([Signed releases](releases.md)).

## Upgrade

Nodes installed with the one-line installer and [auto-update](auto-update.md) install this release by
themselves. Otherwise:

```bash
curl -fLo /tmp/quantum-vault-daemon https://api.rougechain.io/releases/quantum-vault-daemon-postproofs-401b665
echo "254fa119f0cf53eb805285a78697a48a136d06e32f4bccfd7c1e5c9c700eebe7  /tmp/quantum-vault-daemon" | sha256sum -c
systemctl cat rougechain-validator | grep ExecStart      # the first path is the binary your node runs
BIN=/path/from/ExecStart/quantum-vault-daemon             # set this to that path
sudo systemctl stop rougechain-validator
sudo cp -p "$BIN" "$BIN.pre-1.6.25" && sudo install -m 755 /tmp/quantum-vault-daemon "$BIN"
sudo systemctl start rougechain-validator
```

**Check** after the restart: the node follows the chain, `"$BIN" --version` prints
`quantum-vault-daemon 1.6.25`, and on mainnet `/api/stats` shows `upgrade_schedule.shield_v2`
as `360`.

To go back, stop the node, restore the `.pre-1.6.25` binary and start it again. Proofs saved
meanwhile stay in the database and are ignored by 1.6.24. A mainnet node must stay on 1.6.21 or
later.
