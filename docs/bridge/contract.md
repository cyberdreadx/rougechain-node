# RougeBridge Contract

`RougeBridgeV2` is the bridge contract for ETH and USDC on Base mainnet, at
[`0xa2324a7086b4526f761501c4a4b35720b6F7d61f`](https://basescan.org/address/0xa2324a7086b4526f761501c4a4b35720b6F7d61f#code) (source verified on Basescan). It holds the ETH
and USDC that back qETH and qUSDC on RougeChain.

## Features

- **Multi-token support** — ETH and supported ERC-20 tokens (USDC)
- **Multisig ownership** — The owner and the guardian of `RougeBridgeV2` are a 2-of-3 Safe multisig; no single key can move or drain the contract. Withdrawals are paid by a separate relayer key that can only call the release functions, within per-token limits set on-chain (USDC: 500 at once, 2,000 per day; ETH: 0.15 at once, 0.6 per day). A release above those limits is queued for 24 hours, during which the Safe can cancel it. Only the Safe can change the relayer key or the limits, unpause, or take funds out through a 48-hour emergency withdrawal.
- **Pausable** — the Safe can pause all deposits and releases
- **Replay protection** — each RougeChain withdrawal id can be paid only once

## Key Functions

### Deposits

```solidity
function depositETH(string calldata rougechainPubkey) external payable;
function depositERC20(address token, uint256 amount, string calldata rougechainPubkey) external;
```

Users call these to lock assets in the contract. The relayer picks up the events and the node
verifies each deposit on Base before minting.

### Releases (relayer only)

```solidity
function releaseETH(address to, uint256 amount, bytes32 l1TxId) external;
function releaseERC20(address token, address to, uint256 amount, bytes32 l1TxId) external;
```

The relayer calls these when a user burns wrapped tokens on RougeChain. A release inside the
token's instant and daily limits is paid at once; otherwise it is queued.

### Queued releases

```solidity
function executeTimelock(uint256 requestId) external;  // after the delay
function cancelTimelock(uint256 requestId) external;   // guardian (Safe)
function remainingDailyAllowance(address token) external view returns (uint256);
```

Queued releases wait 24 hours. The Safe can cancel a request during that time.

### Admin (Safe only)

```solidity
function pause() external;                                   // guardian
function unpause() external;                                 // owner
function setRelayer(address newRelayer) external;            // owner
function setGuardian(address newGuardian) external;          // owner
function setSupportedToken(address token, bool) external;    // owner
function setLimits(address token, uint256 instantMax, uint256 dailyLimit) external; // owner
function requestEmergencyWithdraw() external;                // owner, starts the 48-hour wait
function emergencyWithdraw(address token) external;          // owner, after the wait
function cancelEmergencyWithdraw() external;                 // guardian
```

## Events

| Event | Description |
|-------|-------------|
| `BridgeDepositETH` | ETH deposited for bridging |
| `BridgeDepositERC20` | ERC-20 deposited for bridging |
| `BridgeReleaseETH` | ETH released to user |
| `BridgeReleaseERC20` | ERC-20 released to user |
| `TimelockQueued` | Large release queued with delay |
| `TimelockExecuted` | Queued release executed |
| `TimelockCancelled` | Queued release cancelled by guardian |

## Deployment

The XRGE bridge is live on **Base mainnet** (chain ID 8453) as `BridgeVaultV2` at `0x7BB10752E99e8872d7D2DE5D92bfd43cd935Cd2D`. Its owner is a **Gnosis Safe multisig (2-of-3)** — no single key can move or drain the vault. Routine releases are signed by a *separate* hot relayer key that may only call `release()` within on-chain per-transaction and rolling daily caps and only while unpaused; the multisig alone can rotate that key, change the caps, pause, or (behind a 48-hour timelock) emergency-withdraw. The ETH/USDC bridge contract is `RougeBridgeV2` at `0xa2324a7086b4526f761501c4a4b35720b6F7d61f`. Base Sepolia (chain ID 84532) is used only for testing.

> `BridgeVaultV3` (post-quantum XRGE vault) is **not deployed** on Base mainnet. See [V3 Post-Quantum XRGE Bridge](v3-xrge-bridge.md).

> **Migration note (2026-12-06):** the previous ETH/USDC contract `RougeBridge` (`0x0c09C764AdC024497729cd452ECfeE8869d35d83`) is retired: it is empty and paused, and its funds were moved to `RougeBridgeV2`. Do not deposit to the old address.

> **Migration note:** the previous single-owner XRGE vault (`0xb3f5…bFAb5`) is being retired in favor of `BridgeVaultV2`; do not deposit to the old address.

## Daemon Withdraw Guardrails

Independent of the on-chain contracts, the RougeChain daemon enforces its own withdraw controls (an operator pause, a per-transaction cap, and a required Base confirmation depth for deposit claims, default 6). Operator configuration is documented in the repository's [`scripts/README.md`](https://github.com/cyberdreadx/rougechain-node/blob/main/scripts/README.md).
