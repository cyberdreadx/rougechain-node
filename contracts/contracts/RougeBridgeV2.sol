// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import "@openzeppelin/contracts/access/Ownable2Step.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import "@openzeppelin/contracts/utils/Pausable.sol";

/**
 * @title RougeBridgeV2
 * @notice ETH and ERC-20 bridge custody for RougeChain (backing for qETH, qUSDC), with the
 *         power that RougeBridge gave to one key split into three roles.
 *
 *   Deposit:  anyone calls depositETH / depositERC20; the RougeChain node credits the wrapped
 *             token to the key in the event.
 *   Release:  the user burns the wrapped token on RougeChain; the RELAYER calls releaseETH /
 *             releaseERC20 with the burn's id.
 *
 *   ROLES
 *     owner    A multisig (Safe). FULLY TRUSTED: it sets limits, the relayer, the guardian and
 *              supported tokens, and unpauses. It can also withdraw everything through
 *              `emergencyWithdraw`, 48 hours after asking. That wait is a notice period for
 *              the emergency path only; it does not limit the owner, who could equally appoint
 *              a relayer and raise the limits. Ownership moves in two steps and cannot be
 *              renounced.
 *     relayer  A hot key that can only request releases. A release is paid at once only when
 *              it fits the token's instant limit AND the token's daily limit. Anything larger
 *              is queued and paid no sooner than `timelockDuration` later, by the relayer that
 *              queued it (or by the owner).
 *     guardian Can pause, cancel a queued release, and cancel a pending emergency withdrawal.
 *              It cannot move funds.
 *
 *   WHAT A STOLEN RELAYER KEY CAN DO
 *     Take at most the daily limit of each token per 24-hour window (up to twice that across
 *     a window boundary), until the owner or guardian pauses or the owner replaces the key.
 *     Everything else it requests waits in the queue. SOMEONE HAS TO REACT within
 *     `timelockDuration`: pause, then replace the relayer. Replacing the relayer makes every
 *     release queued before it unpayable by any relayer; the owner can still pay the genuine
 *     ones. Without a reaction the thief can pay out its own queued requests once they mature.
 *     The thief can also use up the ids of pending burns (an id is accepted once, even if its
 *     request is later cancelled); those burns then need a manual refund on RougeChain.
 *     A limit of zero means nothing is ever paid at once.
 *
 *   The deposit and release functions, the queue getter and the events are the same as
 *   RougeBridge, so the relayer, the node's deposit verifier and DepositForwarderFactory work
 *   with this contract unchanged.
 */
contract RougeBridgeV2 is Ownable2Step, ReentrancyGuard, Pausable {
    using SafeERC20 for IERC20;

    /// @dev ETH is tracked under the zero address wherever a token address is used as a key.
    address private constant ETH = address(0);

    address public relayer;
    address public guardian;

    uint256 public constant MIN_TIMELOCK = 1 hours;
    uint256 public constant MAX_TIMELOCK = 30 days;
    /// @notice Delay before a queued release can be paid.
    uint256 public timelockDuration = 24 hours;

    struct Limits {
        /// Largest single release paid at once. Larger releases are queued.
        uint256 instantMax;
        /// Most that can be paid at once per 24-hour window. Releases beyond it are queued.
        uint256 dailyLimit;
    }

    /// @notice Per-token release limits in the token's smallest unit (zero address = ETH, in wei).
    mapping(address => Limits) public limits;
    /// @notice Amount paid at once in the current window, per token.
    mapping(address => uint256) public releasedInWindow;
    /// @notice Start of the current 24-hour window, per token.
    mapping(address => uint256) public windowStart;

    uint256 public constant EMERGENCY_TIMELOCK = 48 hours;
    /// @notice How long an emergency withdrawal stays usable once its 48 hours have passed.
    uint256 public constant EMERGENCY_WINDOW = 7 days;
    /// @notice When the owner asked for an emergency withdrawal (0 = not asked).
    uint256 public emergencyWithdrawRequestedAt;

    struct TimelockRequest {
        address token; // address(0) for ETH
        address to;
        uint256 amount;
        bytes32 l1TxId;
        uint256 executeAfter;
        bool executed;
        bool cancelled;
    }

    /// @notice Burn ids this bridge has accepted (paid or queued). An id is accepted once.
    mapping(bytes32 => bool) public processedL1Txs;

    TimelockRequest[] public timelockQueue;

    /// @notice Goes up each time the relayer is replaced.
    uint256 public relayerEpoch;
    /// @notice The relayer epoch in which each queued release was requested.
    mapping(uint256 => uint256) public requestEpoch;

    mapping(address => bool) public supportedTokens;

    // -- Events (deposit, release and queue events are identical to RougeBridge) --

    event BridgeDepositETH(address indexed sender, uint256 amount, string rougechainPubkey);
    event BridgeDepositERC20(address indexed sender, address indexed token, uint256 amount, string rougechainPubkey);
    event BridgeReleaseETH(address indexed recipient, uint256 amount, bytes32 l1TxId);
    event BridgeReleaseERC20(address indexed recipient, address indexed token, uint256 amount, bytes32 l1TxId);
    event TimelockQueued(uint256 indexed requestId, uint256 executeAfter);
    event TimelockExecuted(uint256 indexed requestId);
    event TimelockCancelled(uint256 indexed requestId);
    event GuardianUpdated(address indexed oldGuardian, address indexed newGuardian);
    event TokenSupported(address indexed token, bool supported);

    event RelayerUpdated(address indexed oldRelayer, address indexed newRelayer);
    event LimitsUpdated(address indexed token, uint256 instantMax, uint256 dailyLimit);
    event TimelockDurationUpdated(uint256 oldDuration, uint256 newDuration);
    event EmergencyWithdrawRequested(uint256 executeAfter);
    event EmergencyWithdrawCancelled();
    event EmergencyWithdrawExecuted(address indexed token, address indexed to, uint256 amount);

    // -- Errors --

    error ZeroAmount();
    error ZeroAddress();
    error EmptyPubkey();
    error AlreadyProcessed();
    error NotRelayer();
    error NotGuardian();
    error UnsupportedToken();
    error InsufficientBalance();
    error TimelockNotReady();
    error TimelockAlreadyHandled();
    error InvalidRequest();
    error BadTimelockDuration();
    error BadConfig();
    error EmergencyNotRequested();
    error EmergencyNotReady();
    error EmergencyExpired();
    error RenounceDisabled();
    error EthTransferFailed();
    error QueuedByPreviousRelayer();
    error RolesMustDiffer();

    modifier onlyRelayer() {
        if (msg.sender != relayer) revert NotRelayer();
        _;
    }

    modifier onlyGuardian() {
        if (msg.sender != guardian && msg.sender != owner()) revert NotGuardian();
        _;
    }

    /**
     * @param owner_      The multisig that governs the bridge.
     * @param guardian_   May pause and cancel.
     * @param relayer_    The hot key that requests releases.
     * @param tokens      Tokens to configure. The zero address means ETH; every other entry is
     *                    also marked as a supported deposit token.
     * @param instantMax  Per-token instant limit, same order as `tokens`.
     * @param dailyLimit  Per-token daily limit, same order as `tokens`.
     *
     * The deploying account gets no role.
     */
    constructor(
        address owner_,
        address guardian_,
        address relayer_,
        address[] memory tokens,
        uint256[] memory instantMax,
        uint256[] memory dailyLimit
    ) Ownable(owner_) {
        if (guardian_ == address(0) || relayer_ == address(0)) revert ZeroAddress();
        if (relayer_ == owner_ || relayer_ == guardian_) revert RolesMustDiffer();
        if (tokens.length != instantMax.length || tokens.length != dailyLimit.length) revert BadConfig();
        guardian = guardian_;
        relayer = relayer_;
        emit GuardianUpdated(address(0), guardian_);
        emit RelayerUpdated(address(0), relayer_);
        for (uint256 i = 0; i < tokens.length; i++) {
            if (tokens[i] != ETH) {
                supportedTokens[tokens[i]] = true;
                emit TokenSupported(tokens[i], true);
            }
            _setLimits(tokens[i], instantMax[i], dailyLimit[i]);
        }
    }

    // -- Deposits --

    function depositETH(string calldata rougechainPubkey) external payable nonReentrant whenNotPaused {
        if (msg.value == 0) revert ZeroAmount();
        if (bytes(rougechainPubkey).length == 0) revert EmptyPubkey();
        emit BridgeDepositETH(msg.sender, msg.value, rougechainPubkey);
    }

    function depositERC20(
        address token,
        uint256 amount,
        string calldata rougechainPubkey
    ) external nonReentrant whenNotPaused {
        if (amount == 0) revert ZeroAmount();
        if (bytes(rougechainPubkey).length == 0) revert EmptyPubkey();
        if (!supportedTokens[token]) revert UnsupportedToken();
        IERC20(token).safeTransferFrom(msg.sender, address(this), amount);
        emit BridgeDepositERC20(msg.sender, token, amount, rougechainPubkey);
    }

    // -- Releases (relayer) --

    function releaseETH(address to, uint256 amount, bytes32 l1TxId) external onlyRelayer nonReentrant whenNotPaused {
        _accept(to, amount, l1TxId);
        if (!_useInstantAllowance(ETH, amount)) {
            _queueTimelock(ETH, to, amount, l1TxId);
            return;
        }
        _payETH(to, amount);
        emit BridgeReleaseETH(to, amount, l1TxId);
    }

    function releaseERC20(
        address token,
        address to,
        uint256 amount,
        bytes32 l1TxId
    ) external onlyRelayer nonReentrant whenNotPaused {
        if (!supportedTokens[token]) revert UnsupportedToken();
        _accept(to, amount, l1TxId);
        if (!_useInstantAllowance(token, amount)) {
            _queueTimelock(token, to, amount, l1TxId);
            return;
        }
        IERC20(token).safeTransfer(to, amount);
        emit BridgeReleaseERC20(to, token, amount, l1TxId);
    }

    /**
     * @notice Pay a queued release once its delay has passed. The relayer can pay only what was
     *         queued since it was appointed; the owner can pay any request.
     */
    function executeTimelock(uint256 requestId) external nonReentrant whenNotPaused {
        if (msg.sender != owner()) {
            if (msg.sender != relayer) revert NotRelayer();
            if (requestId < timelockQueue.length && requestEpoch[requestId] != relayerEpoch) revert QueuedByPreviousRelayer();
        }
        if (requestId >= timelockQueue.length) revert InvalidRequest();
        TimelockRequest storage req = timelockQueue[requestId];
        if (req.executed || req.cancelled) revert TimelockAlreadyHandled();
        if (block.timestamp < req.executeAfter) revert TimelockNotReady();

        req.executed = true;

        if (req.token == ETH) {
            _payETH(req.to, req.amount);
            emit BridgeReleaseETH(req.to, req.amount, req.l1TxId);
        } else {
            IERC20(req.token).safeTransfer(req.to, req.amount);
            emit BridgeReleaseERC20(req.to, req.token, req.amount, req.l1TxId);
        }
        emit TimelockExecuted(requestId);
    }

    /// @notice Cancel a queued release. Its id stays accepted, so it can never be paid here.
    function cancelTimelock(uint256 requestId) external onlyGuardian {
        if (requestId >= timelockQueue.length) revert InvalidRequest();
        TimelockRequest storage req = timelockQueue[requestId];
        if (req.executed || req.cancelled) revert TimelockAlreadyHandled();
        req.cancelled = true;
        emit TimelockCancelled(requestId);
    }

    function getTimelockQueueLength() external view returns (uint256) {
        return timelockQueue.length;
    }

    /// @notice How much of `token` can still be paid at once in the current window.
    function remainingDailyAllowance(address token) external view returns (uint256) {
        uint256 cap = limits[token].dailyLimit;
        if (block.timestamp >= windowStart[token] + 1 days) return cap;
        uint256 used = releasedInWindow[token];
        return used >= cap ? 0 : cap - used;
    }

    // -- Guardian --

    function pause() external onlyGuardian {
        _pause();
    }

    function cancelEmergencyWithdraw() external onlyGuardian {
        emergencyWithdrawRequestedAt = 0;
        emit EmergencyWithdrawCancelled();
    }

    // -- Owner --

    function unpause() external onlyOwner {
        _unpause();
    }

    /**
     * @notice Replace the relayer key. Releases queued before this can no longer be paid by a
     *         relayer: the owner pays the genuine ones with `executeTimelock`.
     */
    function setRelayer(address newRelayer) external onlyOwner {
        if (newRelayer == address(0)) revert ZeroAddress();
        if (newRelayer == owner() || newRelayer == guardian) revert RolesMustDiffer();
        emit RelayerUpdated(relayer, newRelayer);
        relayer = newRelayer;
        relayerEpoch += 1;
    }

    function setGuardian(address newGuardian) external onlyOwner {
        if (newGuardian == address(0)) revert ZeroAddress();
        if (newGuardian == relayer) revert RolesMustDiffer();
        emit GuardianUpdated(guardian, newGuardian);
        guardian = newGuardian;
    }

    function setSupportedToken(address token, bool supported) external onlyOwner {
        if (token == ETH) revert ZeroAddress();
        supportedTokens[token] = supported;
        emit TokenSupported(token, supported);
    }

    function setLimits(address token, uint256 instantMax, uint256 dailyLimit) external onlyOwner {
        _setLimits(token, instantMax, dailyLimit);
    }

    function setTimelockDuration(uint256 newDuration) external onlyOwner {
        if (newDuration < MIN_TIMELOCK || newDuration > MAX_TIMELOCK) revert BadTimelockDuration();
        emit TimelockDurationUpdated(timelockDuration, newDuration);
        timelockDuration = newDuration;
    }

    /// @notice Start the 48-hour wait before `emergencyWithdraw` can be used.
    function requestEmergencyWithdraw() external onlyOwner {
        emergencyWithdrawRequestedAt = block.timestamp;
        emit EmergencyWithdrawRequested(block.timestamp + EMERGENCY_TIMELOCK);
    }

    /**
     * @notice Send the bridge's whole balance of `token` (zero address = ETH) to the owner.
     *         Usable from 48 hours after the request for 7 days, for as many tokens as needed.
     *         Works while paused.
     */
    function emergencyWithdraw(address token) external onlyOwner nonReentrant {
        uint256 at = emergencyWithdrawRequestedAt;
        if (at == 0) revert EmergencyNotRequested();
        if (block.timestamp < at + EMERGENCY_TIMELOCK) revert EmergencyNotReady();
        if (block.timestamp > at + EMERGENCY_TIMELOCK + EMERGENCY_WINDOW) revert EmergencyExpired();
        address to = owner();
        uint256 amount;
        if (token == ETH) {
            amount = address(this).balance;
            _payETH(to, amount);
        } else {
            amount = IERC20(token).balanceOf(address(this));
            IERC20(token).safeTransfer(to, amount);
        }
        emit EmergencyWithdrawExecuted(token, to, amount);
    }

    /// @dev Giving up ownership would leave the bridge with no one able to unpause or set limits.
    function renounceOwnership() public pure override {
        revert RenounceDisabled();
    }

    /// @notice Plain ETH is accepted (to add backing). The contract credits no one for it; use
    ///         depositETH to bridge.
    receive() external payable {}

    // -- Internal --

    function _accept(address to, uint256 amount, bytes32 l1TxId) private {
        if (amount == 0) revert ZeroAmount();
        if (to == address(0)) revert InvalidRequest();
        if (processedL1Txs[l1TxId]) revert AlreadyProcessed();
        // Marked before paying or queueing, so one id can never be accepted twice.
        processedL1Txs[l1TxId] = true;
    }

    /// @dev True (and the window is charged) when `amount` may be paid at once.
    function _useInstantAllowance(address token, uint256 amount) private returns (bool) {
        Limits memory l = limits[token];
        if (amount > l.instantMax) return false;
        if (block.timestamp >= windowStart[token] + 1 days) {
            windowStart[token] = block.timestamp;
            releasedInWindow[token] = 0;
        }
        uint256 used = releasedInWindow[token];
        if (used + amount > l.dailyLimit) return false;
        releasedInWindow[token] = used + amount;
        return true;
    }

    function _queueTimelock(address token, address to, uint256 amount, bytes32 l1TxId) private {
        uint256 executeAfter = block.timestamp + timelockDuration;
        timelockQueue.push(TimelockRequest({
            token: token,
            to: to,
            amount: amount,
            l1TxId: l1TxId,
            executeAfter: executeAfter,
            executed: false,
            cancelled: false
        }));
        uint256 requestId = timelockQueue.length - 1;
        requestEpoch[requestId] = relayerEpoch;
        emit TimelockQueued(requestId, executeAfter);
    }

    function _payETH(address to, uint256 amount) private {
        if (address(this).balance < amount) revert InsufficientBalance();
        (bool ok,) = to.call{value: amount}("");
        if (!ok) revert EthTransferFailed();
    }

    function _setLimits(address token, uint256 instantMax, uint256 dailyLimit) private {
        if (instantMax > dailyLimit) revert BadConfig();
        limits[token] = Limits(instantMax, dailyLimit);
        emit LimitsUpdated(token, instantMax, dailyLimit);
    }
}
