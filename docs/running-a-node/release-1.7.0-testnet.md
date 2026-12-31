# RougeChain node release 1.7.0 — testnet only (2026-12)

**This release is for testnet nodes. Mainnet nodes stay on 1.6.24 and need to do nothing.**
Only the testnet manifest names 1.7.0; the mainnet manifest is unchanged.

**Mandatory on testnet before block 2150.** A testnet node that has not upgraded by then stops
at block 2149: it rejects block 2150 and everything after it, and resumes when it is upgraded.

## What changes on testnet at block 2150

Testnet starts a trial of the next consensus release ("Consensus R2b"):

- **Proposers rotate by stake.** Until now the validator with the largest stake built every
  block. From block 2150 each height has a scheduled proposer, chosen in proportion to stake.
- **Rounds.** If the scheduled proposer does not deliver a block in time, the validators skip
  that round together and the next proposer builds the block. The block then carries proof
  (a "skip certificate") that two thirds of stake agreed to skip.
- **A block is final when two thirds of stake have signed it**, and it is only accepted
  together with that certificate.

The purpose of the trial is to find out whether the chain keeps producing blocks when a
validator is down. That needs several validators with comparable stake, which testnet does not
have yet; the stake is redistributed during the trial.

**This is a trial.** The code has been tested and reviewed internally; it has not had an
independent external review, and no claim is made here about its behaviour under attack. It is
not scheduled on mainnet.

## What does not change

Transactions, fees, balances, contracts, the shielded pool and every API route a wallet or an
application uses. Blocks gain two header fields (`round`, `skip_certs`).

## Upgrading a testnet node

Nodes with the auto-updater take 1.7.0 by themselves. To do it now:

```bash
sudo rougechain-update run --now --network testnet
```

After block 2150 a testnet node cannot go back to a 1.6.x release: 1.6.x rejects the new
blocks. The updater does not install a lower version than the one installed.

| | |
|---|---|
| Version | `quantum-vault-daemon --version` reports `1.7.0` |
| Binary | `quantum-vault-daemon-r2bsoak-65c7c40` |
| sha256 | `eefac52a9d42245bf27d9cf57db96dad4565c7c8c8b92774e1437d80c52da7a1` |
| Size | 31,149,848 bytes |
| CLI | `rougechain` 1.3.0, unchanged |
| Activation | testnet: `consensus_r2b` at block 2150. Mainnet: not scheduled |
