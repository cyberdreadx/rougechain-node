// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

interface ISweepFactory {
    function sweep(string calldata recipient, address refundTo) external returns (uint256);
}

interface IBridgeEth {
    function depositETH(string calldata rougechainPubkey) external payable;
}

/// @notice Test-only attacker: tries to sweep someone's deposit and add a second bridge deposit
///         in the same transaction, which would make the node refuse to credit either.
contract SweepBundler {
    function sweepAndDeposit(ISweepFactory factory, IBridgeEth bridge, string calldata recipient, address refundTo) external payable {
        factory.sweep(recipient, refundTo);
        bridge.depositETH{value: msg.value}("x");
    }

    function sweepTwo(ISweepFactory factory, string calldata r1, address a1, string calldata r2, address a2) external {
        factory.sweep(r1, a1);
        factory.sweep(r2, a2);
    }
}
