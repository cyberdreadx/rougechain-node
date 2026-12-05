import { expect } from "chai";
import { ethers } from "hardhat";
import { time } from "@nomicfoundation/hardhat-network-helpers";

const PUBKEY = "ab".repeat(1952);
const usdc = (n: number) => BigInt(Math.round(n * 1e6));
const eth = (s: string) => ethers.parseEther(s);
const id = (n: number) => ethers.zeroPadValue(ethers.toBeHex(n), 32);
const ETH = ethers.ZeroAddress;
const DAY = 24 * 3600;

// Limits used throughout: USDC 500 at once / 2,000 a day; ETH 0.2 at once / 0.5 a day.
async function setup() {
  const [deployer, safe, guardian, relayer, user, stranger, newSafe] = await ethers.getSigners();
  const token = await (await ethers.getContractFactory("MockUSDC")).deploy();
  const t = await token.getAddress();
  const B = await ethers.getContractFactory("RougeBridgeV2");
  const bridge = await B.deploy(safe.address, guardian.address, relayer.address, [ETH, t], [eth("0.2"), usdc(500)], [eth("0.5"), usdc(2000)]);
  const b = await bridge.getAddress();
  // Backing: 10,000 USDC and 5 ETH, added without a deposit event.
  await token.mint(b, usdc(10_000));
  await deployer.sendTransaction({ to: b, value: eth("5") });
  return { deployer, safe, guardian, relayer, user, stranger, newSafe, token, t, bridge, b, B };
}

describe("RougeBridgeV2", () => {
  describe("deployment", () => {
    it("gives the deployer no role and sets up tokens and limits", async () => {
      const { deployer, safe, guardian, relayer, bridge, t } = await setup();
      expect(await bridge.owner()).to.equal(safe.address);
      expect(await bridge.guardian()).to.equal(guardian.address);
      expect(await bridge.relayer()).to.equal(relayer.address);
      expect(await bridge.supportedTokens(t)).to.equal(true);
      expect(await bridge.supportedTokens(ETH)).to.equal(false);
      expect(await bridge.limits(t)).to.deep.equal([usdc(500), usdc(2000)]);
      expect(await bridge.limits(ETH)).to.deep.equal([eth("0.2"), eth("0.5")]);
      expect(await bridge.timelockDuration()).to.equal(DAY);
      await expect(bridge.connect(deployer).pause()).to.be.revertedWithCustomError(bridge, "NotGuardian");
      await expect(bridge.connect(deployer).setRelayer(deployer.address)).to.be.revertedWithCustomError(bridge, "OwnableUnauthorizedAccount");
      await expect(bridge.connect(deployer).releaseETH(deployer.address, 1, id(1))).to.be.revertedWithCustomError(bridge, "NotRelayer");
    });

    it("rejects zero roles and mismatched or inverted limits", async () => {
      const { safe, guardian, relayer, B, t } = await setup();
      await expect(B.deploy(ethers.ZeroAddress, guardian.address, relayer.address, [], [], [])).to.be.revertedWithCustomError(B, "OwnableInvalidOwner");
      await expect(B.deploy(safe.address, ethers.ZeroAddress, relayer.address, [], [], [])).to.be.revertedWithCustomError(B, "ZeroAddress");
      await expect(B.deploy(safe.address, guardian.address, ethers.ZeroAddress, [], [], [])).to.be.revertedWithCustomError(B, "ZeroAddress");
      await expect(B.deploy(safe.address, guardian.address, relayer.address, [t], [1], [])).to.be.revertedWithCustomError(B, "BadConfig");
      await expect(B.deploy(safe.address, guardian.address, relayer.address, [t], [2], [1])).to.be.revertedWithCustomError(B, "BadConfig");
      // The hot key must not also be the owner or the guardian.
      await expect(B.deploy(safe.address, guardian.address, safe.address, [], [], [])).to.be.revertedWithCustomError(B, "RolesMustDiffer");
      await expect(B.deploy(safe.address, guardian.address, guardian.address, [], [], [])).to.be.revertedWithCustomError(B, "RolesMustDiffer");
      // The owner and the guardian may be the same multisig.
      const one = await B.deploy(safe.address, safe.address, relayer.address, [t, t], [1, 5], [2, 9]);
      expect(await one.limits(t)).to.deep.equal([5n, 9n]); // a token listed twice: the last entry wins
    });
  });

  describe("deposits", () => {
    it("emit the same events as RougeBridge", async () => {
      const { bridge, b, token, t, user } = await setup();
      await expect(bridge.connect(user).depositETH(PUBKEY, { value: eth("0.01") })).to.emit(bridge, "BridgeDepositETH").withArgs(user.address, eth("0.01"), PUBKEY);
      await token.mint(user.address, usdc(25));
      await token.connect(user).approve(b, usdc(25));
      await expect(bridge.connect(user).depositERC20(t, usdc(25), PUBKEY)).to.emit(bridge, "BridgeDepositERC20").withArgs(user.address, t, usdc(25), PUBKEY);
      expect(await token.balanceOf(b)).to.equal(usdc(10_025));

      // Same event signatures (topic 0) as the contract the node's verifier was written for.
      const old = (await ethers.getContractFactory("RougeBridge")).interface;
      for (const ev of ["BridgeDepositETH", "BridgeDepositERC20", "BridgeReleaseETH", "BridgeReleaseERC20", "TimelockQueued", "TimelockExecuted", "TimelockCancelled"]) {
        expect(bridge.interface.getEvent(ev as any)!.topicHash, ev).to.equal(old.getEvent(ev as any)!.topicHash);
      }
      for (const fn of ["depositETH", "depositERC20", "releaseETH", "releaseERC20", "executeTimelock", "processedL1Txs", "timelockQueue", "getTimelockQueueLength", "paused", "owner", "guardian", "supportedTokens"]) {
        expect(bridge.interface.getFunction(fn as any)!.selector, fn).to.equal(old.getFunction(fn as any)!.selector);
      }
      // The queue getter returns the same fields in the same order (the relayer reads it by position).
      expect(bridge.interface.getFunction("timelockQueue")!.format("full")).to.equal(old.getFunction("timelockQueue")!.format("full"));
    });

    it("reject zero amounts, empty keys, unsupported tokens, and everything while paused", async () => {
      const { bridge, guardian, user, t } = await setup();
      await expect(bridge.connect(user).depositETH(PUBKEY)).to.be.revertedWithCustomError(bridge, "ZeroAmount");
      await expect(bridge.connect(user).depositETH("", { value: 1 })).to.be.revertedWithCustomError(bridge, "EmptyPubkey");
      await expect(bridge.connect(user).depositERC20(t, 0, PUBKEY)).to.be.revertedWithCustomError(bridge, "ZeroAmount");
      await expect(bridge.connect(user).depositERC20(user.address, 1, PUBKEY)).to.be.revertedWithCustomError(bridge, "UnsupportedToken");
      await bridge.connect(guardian).pause();
      await expect(bridge.connect(user).depositETH(PUBKEY, { value: 1 })).to.be.revertedWithCustomError(bridge, "EnforcedPause");
      await expect(bridge.connect(user).depositERC20(t, 1, PUBKEY)).to.be.revertedWithCustomError(bridge, "EnforcedPause");
    });

    it("work through DepositForwarderFactory", async () => {
      const { bridge, b, token, t, user, stranger } = await setup();
      const factory = await (await ethers.getContractFactory("DepositForwarderFactory")).deploy(b, t);
      const addr = await factory.forwarderFor(PUBKEY, user.address);
      await token.mint(addr, usdc(40));
      await expect(factory.connect(stranger).sweep(PUBKEY, user.address)).to.emit(bridge, "BridgeDepositERC20").withArgs(addr, t, usdc(40), PUBKEY);
      expect(await token.balanceOf(b)).to.equal(usdc(10_040));
    });
  });

  describe("releases", () => {
    it("only the relayer can request one; not the owner, the guardian or anyone else", async () => {
      const { bridge, safe, guardian, stranger, user, t } = await setup();
      for (const who of [safe, guardian, stranger]) {
        await expect(bridge.connect(who).releaseETH(user.address, 1, id(1))).to.be.revertedWithCustomError(bridge, "NotRelayer");
        await expect(bridge.connect(who).releaseERC20(t, user.address, 1, id(1))).to.be.revertedWithCustomError(bridge, "NotRelayer");
      }
      await expect(bridge.connect(guardian).executeTimelock(0)).to.be.revertedWithCustomError(bridge, "NotRelayer");
      await expect(bridge.connect(stranger).executeTimelock(0)).to.be.revertedWithCustomError(bridge, "NotRelayer");
    });

    it("pays at once inside the limits and accepts an id only once", async () => {
      const { bridge, relayer, user, token, t } = await setup();
      await expect(bridge.connect(relayer).releaseERC20(t, user.address, usdc(500), id(1))).to.emit(bridge, "BridgeReleaseERC20").withArgs(user.address, t, usdc(500), id(1));
      expect(await token.balanceOf(user.address)).to.equal(usdc(500));
      await expect(bridge.connect(relayer).releaseETH(user.address, eth("0.2"), id(2))).to.changeEtherBalance(user, eth("0.2"));
      expect(await bridge.processedL1Txs(id(1))).to.equal(true);
      await expect(bridge.connect(relayer).releaseERC20(t, user.address, 1, id(1))).to.be.revertedWithCustomError(bridge, "AlreadyProcessed");
      // An id is shared across assets: used for USDC, it cannot be reused for ETH.
      await expect(bridge.connect(relayer).releaseETH(user.address, 1, id(1))).to.be.revertedWithCustomError(bridge, "AlreadyProcessed");
      expect(await bridge.getTimelockQueueLength()).to.equal(0);
    });

    it("rejects zero amounts, a zero recipient and unsupported tokens", async () => {
      const { bridge, relayer, user, t } = await setup();
      await expect(bridge.connect(relayer).releaseETH(user.address, 0, id(1))).to.be.revertedWithCustomError(bridge, "ZeroAmount");
      await expect(bridge.connect(relayer).releaseETH(ethers.ZeroAddress, 1, id(1))).to.be.revertedWithCustomError(bridge, "InvalidRequest");
      await expect(bridge.connect(relayer).releaseERC20(user.address, user.address, 1, id(1))).to.be.revertedWithCustomError(bridge, "UnsupportedToken");
      await expect(bridge.connect(relayer).releaseERC20(t, ethers.ZeroAddress, 1, id(1))).to.be.revertedWithCustomError(bridge, "InvalidRequest");
      expect(await bridge.processedL1Txs(id(1))).to.equal(false);
    });

    it("queues a release above the instant limit instead of paying it", async () => {
      const { bridge, relayer, user, token, t } = await setup();
      const tx = await bridge.connect(relayer).releaseERC20(t, user.address, usdc(500) + 1n, id(1));
      const at = BigInt((await ethers.provider.getBlock(tx.blockNumber!))!.timestamp);
      await expect(tx).to.emit(bridge, "TimelockQueued").withArgs(0, at + BigInt(DAY));
      await expect(tx).to.not.emit(bridge, "BridgeReleaseERC20");
      expect(await token.balanceOf(user.address)).to.equal(0);
      expect(await bridge.timelockQueue(0)).to.deep.equal([t, user.address, usdc(500) + 1n, id(1), at + BigInt(DAY), false, false]);
      expect(await bridge.processedL1Txs(id(1))).to.equal(true);
      // A queued release does not use up the daily allowance.
      expect(await bridge.remainingDailyAllowance(t)).to.equal(usdc(2000));
    });

    it("stops paying at once when the daily limit is reached, per token, and resets after 24 hours", async () => {
      const { bridge, relayer, user, token, t } = await setup();
      for (let i = 1; i <= 4; i++) await bridge.connect(relayer).releaseERC20(t, user.address, usdc(500), id(i));
      expect(await token.balanceOf(user.address)).to.equal(usdc(2000));
      expect(await bridge.remainingDailyAllowance(t)).to.equal(0);
      // The fifth is queued, even though it is inside the instant limit.
      await expect(bridge.connect(relayer).releaseERC20(t, user.address, usdc(1), id(5))).to.emit(bridge, "TimelockQueued");
      expect(await token.balanceOf(user.address)).to.equal(usdc(2000));
      // ETH has its own allowance.
      await expect(bridge.connect(relayer).releaseETH(user.address, eth("0.2"), id(6))).to.emit(bridge, "BridgeReleaseETH");
      await expect(bridge.connect(relayer).releaseETH(user.address, eth("0.2"), id(7))).to.emit(bridge, "BridgeReleaseETH");
      await expect(bridge.connect(relayer).releaseETH(user.address, eth("0.2"), id(8))).to.emit(bridge, "TimelockQueued"); // 0.6 > 0.5
      expect(await bridge.remainingDailyAllowance(ETH)).to.equal(eth("0.1"));
      await time.increase(DAY);
      expect(await bridge.remainingDailyAllowance(t)).to.equal(usdc(2000));
      await expect(bridge.connect(relayer).releaseERC20(t, user.address, usdc(500), id(9))).to.emit(bridge, "BridgeReleaseERC20");
      expect(await bridge.remainingDailyAllowance(t)).to.equal(usdc(1500));
    });

    it("a stolen relayer key gets at most the daily limit at once; the rest waits in the queue", async () => {
      const { bridge, relayer, stranger, token, t, b } = await setup();
      for (let i = 1; i <= 40; i++) await bridge.connect(relayer).releaseERC20(t, stranger.address, usdc(500), id(i));
      expect(await token.balanceOf(stranger.address)).to.equal(usdc(2000));
      expect(await token.balanceOf(b)).to.equal(usdc(8000));
      expect(await bridge.getTimelockQueueLength()).to.equal(36);
    });

    it("pays nothing at once for a token with no limits set", async () => {
      const { bridge, safe, relayer, user, token } = await setup();
      const other = await (await ethers.getContractFactory("MockUSDC")).deploy();
      const o = await other.getAddress();
      await bridge.connect(safe).setSupportedToken(o, true);
      await other.mint(await bridge.getAddress(), usdc(10));
      await expect(bridge.connect(relayer).releaseERC20(o, user.address, 1, id(1))).to.emit(bridge, "TimelockQueued");
      expect(await other.balanceOf(user.address)).to.equal(0);
      expect(await token.balanceOf(user.address)).to.equal(0);
    });

    it("is blocked while paused", async () => {
      const { bridge, guardian, relayer, user, t } = await setup();
      await bridge.connect(guardian).pause();
      await expect(bridge.connect(relayer).releaseETH(user.address, 1, id(1))).to.be.revertedWithCustomError(bridge, "EnforcedPause");
      await expect(bridge.connect(relayer).releaseERC20(t, user.address, 1, id(1))).to.be.revertedWithCustomError(bridge, "EnforcedPause");
    });

    it("can pay up to twice the daily limit across a window boundary, and no more", async () => {
      const { bridge, relayer, user, token, t } = await setup();
      await time.increase(DAY - 60); // late in the first window
      for (let i = 1; i <= 4; i++) await bridge.connect(relayer).releaseERC20(t, user.address, usdc(500), id(i));
      await time.increase(DAY); // the next window has opened
      for (let i = 5; i <= 8; i++) await bridge.connect(relayer).releaseERC20(t, user.address, usdc(500), id(i));
      expect(await token.balanceOf(user.address)).to.equal(usdc(4000));
      await expect(bridge.connect(relayer).releaseERC20(t, user.address, usdc(1), id(9))).to.emit(bridge, "TimelockQueued");
      expect(await token.balanceOf(user.address)).to.equal(usdc(4000));
    });

    it("a lowered limit applies at once to the current window", async () => {
      const { bridge, safe, relayer, user, t } = await setup();
      await bridge.connect(relayer).releaseERC20(t, user.address, usdc(500), id(1));
      await bridge.connect(safe).setLimits(t, usdc(100), usdc(300)); // already 500 used
      expect(await bridge.remainingDailyAllowance(t)).to.equal(0);
      await expect(bridge.connect(relayer).releaseERC20(t, user.address, usdc(50), id(2))).to.emit(bridge, "TimelockQueued");
    });

    it("a recipient that refuses ETH fails its own release only, and the id stays unused", async () => {
      const { bridge, relayer, user } = await setup();
      const bad = await (await ethers.getContractFactory("RevertingReceiver")).deploy();
      await expect(bridge.connect(relayer).releaseETH(await bad.getAddress(), eth("0.1"), id(1))).to.be.revertedWithCustomError(bridge, "EthTransferFailed");
      expect(await bridge.processedL1Txs(id(1))).to.equal(false);
      expect(await bridge.remainingDailyAllowance(ETH)).to.equal(eth("0.5")); // nothing was charged
      // Queued to the same recipient: that request cannot be paid, others can.
      await bridge.connect(relayer).releaseETH(await bad.getAddress(), eth("1"), id(2));
      await bridge.connect(relayer).releaseETH(user.address, eth("1"), id(3));
      await time.increase(DAY);
      await expect(bridge.connect(relayer).executeTimelock(0)).to.be.revertedWithCustomError(bridge, "EthTransferFailed");
      await expect(bridge.connect(relayer).executeTimelock(1)).to.changeEtherBalance(user, eth("1"));
    });

    it("cannot be re-entered while it is paying", async () => {
      const { bridge, b, safe } = await setup();
      const evil = await (await ethers.getContractFactory("ReentrantRelayer")).deploy(b);
      const e = await evil.getAddress();
      await bridge.connect(safe).setRelayer(e);
      await evil.go(eth("0.1"), id(1));
      expect(await evil.reentryBlocked()).to.equal(true);
      expect(await ethers.provider.getBalance(e)).to.equal(eth("0.1"));
      expect(await bridge.processedL1Txs(id(999))).to.equal(false);
    });

    it("reverts cleanly when the bridge does not hold enough of a token", async () => {
      const { bridge, safe, relayer, user, t } = await setup();
      await bridge.connect(safe).setLimits(t, usdc(50_000), usdc(50_000));
      await expect(bridge.connect(relayer).releaseERC20(t, user.address, usdc(10_001), id(1))).to.be.reverted;
      expect(await bridge.processedL1Txs(id(1))).to.equal(false);
    });

    it("reverts cleanly when the bridge does not hold enough ETH", async () => {
      const { bridge, safe, relayer, user } = await setup();
      await bridge.connect(safe).setLimits(ETH, eth("100"), eth("100"));
      await expect(bridge.connect(relayer).releaseETH(user.address, eth("6"), id(1))).to.be.revertedWithCustomError(bridge, "InsufficientBalance");
      expect(await bridge.processedL1Txs(id(1))).to.equal(false);
    });
  });

  describe("queue", () => {
    async function queued() {
      const s = await setup();
      await s.bridge.connect(s.relayer).releaseERC20(s.t, s.user.address, usdc(3000), id(1));
      await s.bridge.connect(s.relayer).releaseETH(s.user.address, eth("1"), id(2));
      return s;
    }

    it("pays after the delay, only once, only by the relayer", async () => {
      const { bridge, relayer, safe, user, token, t } = await queued();
      await expect(bridge.connect(relayer).executeTimelock(0)).to.be.revertedWithCustomError(bridge, "TimelockNotReady");
      await time.increase(DAY - 10);
      await expect(bridge.connect(relayer).executeTimelock(0)).to.be.revertedWithCustomError(bridge, "TimelockNotReady");
      await time.increase(10);
      await expect(bridge.connect(relayer).executeTimelock(0)).to.emit(bridge, "BridgeReleaseERC20").withArgs(user.address, t, usdc(3000), id(1)).and.to.emit(bridge, "TimelockExecuted").withArgs(0);
      expect(await token.balanceOf(user.address)).to.equal(usdc(3000));
      await expect(bridge.connect(relayer).executeTimelock(1)).to.changeEtherBalance(user, eth("1"));
      await expect(bridge.connect(relayer).executeTimelock(0)).to.be.revertedWithCustomError(bridge, "TimelockAlreadyHandled");
      await expect(bridge.connect(relayer).executeTimelock(2)).to.be.revertedWithCustomError(bridge, "InvalidRequest");
    });

    it("can be cancelled by the guardian or the owner, never by the relayer, and a cancelled release is never paid", async () => {
      const { bridge, relayer, guardian, safe, stranger, user, token } = await queued();
      await expect(bridge.connect(relayer).cancelTimelock(0)).to.be.revertedWithCustomError(bridge, "NotGuardian");
      await expect(bridge.connect(stranger).cancelTimelock(0)).to.be.revertedWithCustomError(bridge, "NotGuardian");
      await expect(bridge.connect(guardian).cancelTimelock(0)).to.emit(bridge, "TimelockCancelled").withArgs(0);
      await expect(bridge.connect(safe).cancelTimelock(1)).to.emit(bridge, "TimelockCancelled").withArgs(1);
      await expect(bridge.connect(guardian).cancelTimelock(0)).to.be.revertedWithCustomError(bridge, "TimelockAlreadyHandled");
      await time.increase(DAY);
      await expect(bridge.connect(relayer).executeTimelock(0)).to.be.revertedWithCustomError(bridge, "TimelockAlreadyHandled");
      expect(await token.balanceOf(user.address)).to.equal(0);
      // The id stays accepted: it cannot be sent again.
      await expect(bridge.connect(relayer).releaseERC20(await token.getAddress(), user.address, 1, id(1))).to.be.revertedWithCustomError(bridge, "AlreadyProcessed");
      expect((await bridge.timelockQueue(0))[6]).to.equal(true);
    });

    it("is not paid while paused, can be cancelled while paused, and is payable again after unpause", async () => {
      const { bridge, relayer, guardian, safe, user } = await queued();
      await time.increase(DAY);
      await bridge.connect(guardian).pause();
      await expect(bridge.connect(relayer).executeTimelock(0)).to.be.revertedWithCustomError(bridge, "EnforcedPause");
      await expect(bridge.connect(safe).executeTimelock(0)).to.be.revertedWithCustomError(bridge, "EnforcedPause");
      await expect(bridge.connect(guardian).cancelTimelock(0)).to.emit(bridge, "TimelockCancelled");
      await bridge.connect(safe).unpause();
      await expect(bridge.connect(relayer).executeTimelock(1)).to.changeEtherBalance(user, eth("1"));
    });

    it("after the relayer is replaced, nothing queued before can be paid by any relayer; only the owner can", async () => {
      const { bridge, relayer, safe, stranger, user, token, t } = await queued();
      await time.increase(DAY);
      await bridge.connect(safe).setRelayer(stranger.address);
      expect(await bridge.relayerEpoch()).to.equal(1);
      await expect(bridge.connect(relayer).executeTimelock(0)).to.be.revertedWithCustomError(bridge, "NotRelayer");
      await expect(bridge.connect(stranger).executeTimelock(0)).to.be.revertedWithCustomError(bridge, "QueuedByPreviousRelayer");
      // Putting the old key back does not revive its requests either.
      await bridge.connect(safe).setRelayer(relayer.address);
      await expect(bridge.connect(relayer).executeTimelock(0)).to.be.revertedWithCustomError(bridge, "QueuedByPreviousRelayer");
      // The owner pays the genuine one, still only after the delay and only once.
      await expect(bridge.connect(safe).executeTimelock(0)).to.emit(bridge, "BridgeReleaseERC20").withArgs(user.address, t, usdc(3000), id(1));
      expect(await token.balanceOf(user.address)).to.equal(usdc(3000));
      await expect(bridge.connect(safe).executeTimelock(0)).to.be.revertedWithCustomError(bridge, "TimelockAlreadyHandled");
      // What the current relayer queues, it can pay.
      await bridge.connect(relayer).releaseERC20(t, user.address, usdc(600), id(50));
      await time.increase(DAY);
      await expect(bridge.connect(relayer).executeTimelock(2)).to.emit(bridge, "TimelockExecuted").withArgs(2);
    });

    it("the owner cannot pay a queued release early", async () => {
      const { bridge, safe } = await queued();
      await expect(bridge.connect(safe).executeTimelock(0)).to.be.revertedWithCustomError(bridge, "TimelockNotReady");
      await expect(bridge.connect(safe).executeTimelock(7)).to.be.revertedWithCustomError(bridge, "InvalidRequest");
    });

    it("uses the delay in force when the release was queued", async () => {
      const { bridge, safe, relayer, user, t } = await setup();
      await expect(bridge.connect(safe).setTimelockDuration(3599)).to.be.revertedWithCustomError(bridge, "BadTimelockDuration");
      await expect(bridge.connect(safe).setTimelockDuration(30 * DAY + 1)).to.be.revertedWithCustomError(bridge, "BadTimelockDuration");
      await bridge.connect(relayer).releaseERC20(t, user.address, usdc(3000), id(1));
      await bridge.connect(safe).setTimelockDuration(3600);
      await time.increase(3600);
      await expect(bridge.connect(relayer).executeTimelock(0)).to.be.revertedWithCustomError(bridge, "TimelockNotReady");
    });
  });

  describe("roles", () => {
    it("only the owner changes settings", async () => {
      const { bridge, safe, relayer, guardian, stranger, t } = await setup();
      for (const who of [relayer, guardian, stranger]) {
        const c = bridge.connect(who);
        const denied = "OwnableUnauthorizedAccount";
        await expect(c.setRelayer(who.address)).to.be.revertedWithCustomError(bridge, denied);
        await expect(c.setGuardian(who.address)).to.be.revertedWithCustomError(bridge, denied);
        await expect(c.setLimits(t, 1, 1)).to.be.revertedWithCustomError(bridge, denied);
        await expect(c.setSupportedToken(who.address, true)).to.be.revertedWithCustomError(bridge, denied);
        await expect(c.setTimelockDuration(3600)).to.be.revertedWithCustomError(bridge, denied);
        await expect(c.unpause()).to.be.revertedWithCustomError(bridge, denied);
        await expect(c.requestEmergencyWithdraw()).to.be.revertedWithCustomError(bridge, denied);
        await expect(c.emergencyWithdraw(t)).to.be.revertedWithCustomError(bridge, denied);
        await expect(c.transferOwnership(who.address)).to.be.revertedWithCustomError(bridge, denied);
      }
      await expect(bridge.connect(safe).setLimits(t, usdc(100), usdc(300))).to.emit(bridge, "LimitsUpdated").withArgs(t, usdc(100), usdc(300));
      await expect(bridge.connect(safe).setLimits(t, 2, 1)).to.be.revertedWithCustomError(bridge, "BadConfig");
      await expect(bridge.connect(safe).setRelayer(ethers.ZeroAddress)).to.be.revertedWithCustomError(bridge, "ZeroAddress");
      await expect(bridge.connect(safe).setGuardian(ethers.ZeroAddress)).to.be.revertedWithCustomError(bridge, "ZeroAddress");
      await expect(bridge.connect(safe).setSupportedToken(ETH, true)).to.be.revertedWithCustomError(bridge, "ZeroAddress");
      await expect(bridge.connect(safe).setRelayer(safe.address)).to.be.revertedWithCustomError(bridge, "RolesMustDiffer");
      await expect(bridge.connect(safe).setRelayer(guardian.address)).to.be.revertedWithCustomError(bridge, "RolesMustDiffer");
      await expect(bridge.connect(safe).setGuardian(relayer.address)).to.be.revertedWithCustomError(bridge, "RolesMustDiffer");
    });

    it("the guardian and the owner can pause; only the owner can unpause", async () => {
      const { bridge, safe, guardian, relayer, stranger } = await setup();
      await expect(bridge.connect(relayer).pause()).to.be.revertedWithCustomError(bridge, "NotGuardian");
      await expect(bridge.connect(stranger).pause()).to.be.revertedWithCustomError(bridge, "NotGuardian");
      await bridge.connect(guardian).pause();
      await expect(bridge.connect(guardian).unpause()).to.be.revertedWithCustomError(bridge, "OwnableUnauthorizedAccount");
      await bridge.connect(safe).unpause();
      await bridge.connect(safe).pause();
      expect(await bridge.paused()).to.equal(true);
    });

    it("a new relayer works at once and the old one stops", async () => {
      const { bridge, safe, relayer, stranger, user } = await setup();
      await expect(bridge.connect(safe).setRelayer(stranger.address)).to.emit(bridge, "RelayerUpdated").withArgs(relayer.address, stranger.address);
      await expect(bridge.connect(relayer).releaseETH(user.address, 1, id(1))).to.be.revertedWithCustomError(bridge, "NotRelayer");
      await expect(bridge.connect(stranger).releaseETH(user.address, 1, id(1))).to.emit(bridge, "BridgeReleaseETH");
    });

    it("ownership moves in two steps and cannot be renounced", async () => {
      const { bridge, safe, newSafe, stranger } = await setup();
      await expect(bridge.connect(safe).renounceOwnership()).to.be.revertedWithCustomError(bridge, "RenounceDisabled");
      await bridge.connect(safe).transferOwnership(stranger.address);
      await bridge.connect(safe).transferOwnership(newSafe.address); // the owner can change its mind before anyone accepts
      expect(await bridge.owner()).to.equal(safe.address); // nothing changes until the new owner accepts
      await expect(bridge.connect(stranger).acceptOwnership()).to.be.revertedWithCustomError(bridge, "OwnableUnauthorizedAccount");
      await bridge.connect(newSafe).acceptOwnership();
      expect(await bridge.owner()).to.equal(newSafe.address);
      await expect(bridge.connect(safe).unpause()).to.be.revertedWithCustomError(bridge, "OwnableUnauthorizedAccount");
    });
  });

  describe("emergency withdrawal", () => {
    it("needs a request and 48 hours, for ETH and for tokens alike, and pays only the owner", async () => {
      const { bridge, safe, token, t, b } = await setup();
      await expect(bridge.connect(safe).emergencyWithdraw(t)).to.be.revertedWithCustomError(bridge, "EmergencyNotRequested");
      await expect(bridge.connect(safe).emergencyWithdraw(ETH)).to.be.revertedWithCustomError(bridge, "EmergencyNotRequested");
      await bridge.connect(safe).requestEmergencyWithdraw();
      await time.increase(2 * DAY - 10);
      await expect(bridge.connect(safe).emergencyWithdraw(t)).to.be.revertedWithCustomError(bridge, "EmergencyNotReady");
      await expect(bridge.connect(safe).emergencyWithdraw(ETH)).to.be.revertedWithCustomError(bridge, "EmergencyNotReady");
      await time.increase(10);
      await expect(bridge.connect(safe).emergencyWithdraw(t)).to.emit(bridge, "EmergencyWithdrawExecuted").withArgs(t, safe.address, usdc(10_000));
      await expect(bridge.connect(safe).emergencyWithdraw(ETH)).to.changeEtherBalance(safe, eth("5"));
      expect(await token.balanceOf(safe.address)).to.equal(usdc(10_000));
      expect(await token.balanceOf(b)).to.equal(0);
    });

    it("can be cancelled by the guardian, expires after 7 days, and works while paused", async () => {
      const { bridge, safe, guardian, relayer, t } = await setup();
      await bridge.connect(safe).requestEmergencyWithdraw();
      await expect(bridge.connect(relayer).cancelEmergencyWithdraw()).to.be.revertedWithCustomError(bridge, "NotGuardian");
      await expect(bridge.connect(guardian).cancelEmergencyWithdraw()).to.emit(bridge, "EmergencyWithdrawCancelled");
      await time.increase(3 * DAY);
      await expect(bridge.connect(safe).emergencyWithdraw(t)).to.be.revertedWithCustomError(bridge, "EmergencyNotRequested");

      await bridge.connect(safe).requestEmergencyWithdraw();
      await time.increase(9 * DAY + 1);
      await expect(bridge.connect(safe).emergencyWithdraw(t)).to.be.revertedWithCustomError(bridge, "EmergencyExpired");

      await bridge.connect(safe).requestEmergencyWithdraw();
      await bridge.connect(guardian).pause();
      await time.increase(2 * DAY);
      await expect(bridge.connect(safe).emergencyWithdraw(t)).to.emit(bridge, "EmergencyWithdrawExecuted");
    });

    it("asking again restarts the 48 hours", async () => {
      const { bridge, safe, t } = await setup();
      await bridge.connect(safe).requestEmergencyWithdraw();
      await time.increase(2 * DAY - 100);
      await bridge.connect(safe).requestEmergencyWithdraw();
      await time.increase(200);
      await expect(bridge.connect(safe).emergencyWithdraw(t)).to.be.revertedWithCustomError(bridge, "EmergencyNotReady");
    });
  });
});
