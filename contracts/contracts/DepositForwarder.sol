// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import "@openzeppelin/contracts/proxy/Clones.sol";

interface IRougeBridgeDeposit {
    function depositERC20(address token, uint256 amount, string calldata rougechainPubkey) external;
}

/**
 * @title DepositForwarder
 * @notice One buyer's personal deposit address. It can do exactly two things with the tokens it
 *         holds, and only when its factory says so:
 *           - forward ALL of the bridge token into RougeBridge for the one RougeChain recipient
 *             this address was derived from;
 *           - return a token to the one refund address this address was derived from.
 *         It has no owner, no admin, no upgrade path and no way to send funds anywhere else.
 */
contract DepositForwarder {
    using SafeERC20 for IERC20;

    address public immutable factory;

    error NotFactory();

    constructor() {
        factory = msg.sender;
    }

    modifier onlyFactory() {
        if (msg.sender != factory) revert NotFactory();
        _;
    }

    /// @dev Deposit the whole balance of `token` into `bridge` for `recipient`. Returns the amount.
    function forward(IERC20 token, address bridge, string calldata recipient) external onlyFactory returns (uint256 amount) {
        amount = token.balanceOf(address(this));
        token.forceApprove(bridge, amount);
        IRougeBridgeDeposit(bridge).depositERC20(address(token), amount, recipient);
        // The bridge pulls exactly `amount`; never leave a standing allowance behind.
        token.forceApprove(bridge, 0);
    }

    /// @dev Send the whole balance of `token` to `to`. Returns the amount.
    function release(IERC20 token, address to) external onlyFactory returns (uint256 amount) {
        amount = token.balanceOf(address(this));
        token.safeTransfer(to, amount);
    }
}

/**
 * @title DepositForwarderFactory
 * @notice Personal deposit addresses for RougeBridge, with no keys.
 *
 *         Every (RougeChain recipient, refund address) pair has one deterministic Base address.
 *         Tokens sent there (for example USDC delivered by an on-ramp provider) can be:
 *           - swept by any plain account into RougeBridge, credited to that recipient and no one
 *             else; or
 *           - taken back by the refund address, and no one else.
 *
 *         The address works before any contract exists at it: the forwarder is deployed on the
 *         first sweep or refund. The factory has no owner and no settings. If RougeBridge is
 *         paused or replaced, sweeps revert and the refund path still works.
 *
 *         The RougeChain node credits a transaction only if it carries exactly ONE RougeBridge
 *         deposit event. A sweep bundled with any other bridge deposit would therefore leave the
 *         swept funds in the bridge uncredited. So `sweep` must be the whole transaction: the
 *         caller has to be the transaction's origin and an account without code (which also
 *         excludes an EIP-7702 delegated account, whose code could batch calls). `refund` has no
 *         such limit.
 */
contract DepositForwarderFactory {
    address public immutable bridge;
    IERC20 public immutable token;
    address public immutable implementation;

    event Swept(address indexed forwarder, bytes32 indexed recipientHash, uint256 amount);
    event Refunded(address indexed forwarder, address indexed refundTo, address indexed token, uint256 amount);

    error ZeroAddress();
    error EmptyRecipient();
    error NothingToSweep();
    error NotRefundAddress();
    error SweepMustBeWholeTransaction();
    error BadRecipient();

    /// @dev A RougeChain recipient is an ML-DSA-65 public key in lowercase hex: 1952 bytes.
    uint256 private constant RECIPIENT_HEX_LEN = 3904;

    constructor(address bridge_, IERC20 token_) {
        if (bridge_ == address(0) || address(token_) == address(0)) revert ZeroAddress();
        bridge = bridge_;
        token = token_;
        implementation = address(new DepositForwarder());
    }

    /// @notice The salt that binds a deposit address to its recipient and refund address.
    function saltFor(string calldata recipient, address refundTo) public pure returns (bytes32) {
        return keccak256(abi.encode(keccak256(bytes(recipient)), refundTo));
    }

    /// @notice The deposit address for this recipient and refund address (deployed or not).
    function forwarderFor(string calldata recipient, address refundTo) public view returns (address) {
        return Clones.predictDeterministicAddress(implementation, saltFor(recipient, refundTo), address(this));
    }

    /**
     * @notice Move everything at the deposit address into RougeBridge for `recipient`.
     *         Any plain account may call this directly; the funds can only go to the bridge for
     *         that recipient. Contracts and delegated accounts cannot call it (see the note above).
     * @param recipient The RougeChain recipient string, exactly as used to derive the address.
     *                  Must be 3904 characters (a lowercase-hex ML-DSA-65 key); only the length
     *                  is enforced on-chain.
     * @param refundTo  The refund address used to derive the address.
     */
    function sweep(string calldata recipient, address refundTo) external returns (uint256 amount) {
        if (msg.sender != tx.origin || msg.sender.code.length != 0) revert SweepMustBeWholeTransaction();
        _check(recipient, refundTo);
        _checkRecipientFormat(recipient);
        address f = _deployed(saltFor(recipient, refundTo));
        if (token.balanceOf(f) == 0) revert NothingToSweep();
        amount = DepositForwarder(f).forward(token, bridge, recipient);
        emit Swept(f, keccak256(bytes(recipient)), amount);
    }

    /**
     * @notice Take back `refundToken` from the deposit address. Only the refund address may call.
     *         Works for the bridge token (before it is swept) and for any token sent by mistake.
     */
    function refund(string calldata recipient, IERC20 refundToken) external returns (uint256 amount) {
        _check(recipient, msg.sender);
        if (address(refundToken) == address(0)) revert ZeroAddress();
        // The caller is part of the salt: a different caller derives a different, empty address.
        address f = _deployed(saltFor(recipient, msg.sender));
        amount = DepositForwarder(f).release(refundToken, msg.sender);
        emit Refunded(f, msg.sender, address(refundToken), amount);
    }

    function _check(string calldata recipient, address refundTo) private pure {
        if (bytes(recipient).length == 0) revert EmptyRecipient();
        if (refundTo == address(0)) revert NotRefundAddress();
    }

    /// @dev Only `sweep` enforces this, so an address derived for a wrong-length string stays
    ///      refundable. The characters are NOT checked here: checking 3904 bytes costs several
    ///      times the rest of the sweep. The service, the site and the sweeper each refuse anything
    ///      but lowercase hex before an address is ever handed out or swept.
    function _checkRecipientFormat(string calldata recipient) private pure {
        if (bytes(recipient).length != RECIPIENT_HEX_LEN) revert BadRecipient();
    }

    function _deployed(bytes32 salt) private returns (address f) {
        f = Clones.predictDeterministicAddress(implementation, salt, address(this));
        if (f.code.length == 0) Clones.cloneDeterministic(implementation, salt);
    }
}
