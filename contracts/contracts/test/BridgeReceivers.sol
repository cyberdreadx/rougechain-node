// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @notice Test-only recipients for bridge release tests. Never deploy for real use.
contract RevertingReceiver {
    receive() external payable {
        revert("no thanks");
    }
}

interface IBridgeRelease {
    function releaseETH(address to, uint256 amount, bytes32 l1TxId) external;
}

/// @notice A relayer that is a contract and, while being paid, asks the bridge to pay it again.
contract ReentrantRelayer {
    address public immutable bridge;
    bool public reentryBlocked;

    constructor(address bridge_) {
        bridge = bridge_;
    }

    function go(uint256 amount, bytes32 id) external {
        IBridgeRelease(bridge).releaseETH(address(this), amount, id);
    }

    receive() external payable {
        try IBridgeRelease(bridge).releaseETH(address(this), 1, bytes32(uint256(999))) {} catch {
            reentryBlocked = true;
        }
    }
}
