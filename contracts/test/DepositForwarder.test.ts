import { expect } from "chai";
import { ethers } from "hardhat";

// A RougeChain recipient is the ML-DSA-65 public key as lowercase hex (1952 bytes = 3904 chars).
const RECIPIENT = "ab".repeat(1952);
const OTHER_RECIPIENT = "cd".repeat(1952);
const usdc = (n: number) => BigInt(Math.round(n * 1e6));

async function setup() {
  const [deployer, buyer, sweeper, stranger, guardian] = await ethers.getSigners();
  const token = await (await ethers.getContractFactory("MockUSDC")).deploy();
  const bridge = await (await ethers.getContractFactory("RougeBridge")).deploy(guardian.address);
  await bridge.setSupportedToken(await token.getAddress(), true);
  const factory = await (await ethers.getContractFactory("DepositForwarderFactory")).deploy(await bridge.getAddress(), await token.getAddress());
  const addr = await factory.forwarderFor(RECIPIENT, buyer.address);
  return { deployer, buyer, sweeper, stranger, guardian, token, bridge, factory, addr };
}

describe("DepositForwarderFactory", () => {
  it("rejects a zero bridge or token at deployment", async () => {
    const { token, bridge } = await setup();
    const F = await ethers.getContractFactory("DepositForwarderFactory");
    await expect(F.deploy(ethers.ZeroAddress, await token.getAddress())).to.be.revertedWithCustomError(F, "ZeroAddress");
    await expect(F.deploy(await bridge.getAddress(), ethers.ZeroAddress)).to.be.revertedWithCustomError(F, "ZeroAddress");
  });

  it("derives the address from recipient and refund address, matching an off-chain calculation", async () => {
    const { factory, buyer, stranger, addr } = await setup();
    expect(await factory.forwarderFor(RECIPIENT, buyer.address)).to.equal(addr);
    expect(await factory.forwarderFor(OTHER_RECIPIENT, buyer.address)).to.not.equal(addr);
    expect(await factory.forwarderFor(RECIPIENT, stranger.address)).to.not.equal(addr);

    // The implementation is the factory's first CREATE, so it can be derived from the factory address.
    expect(await factory.implementation()).to.equal(ethers.getCreateAddress({ from: await factory.getAddress(), nonce: 1 }));

    // The same value computed with no contract call: EIP-1167 clone + CREATE2.
    const impl = (await factory.implementation()).toLowerCase().slice(2);
    const initCode = `0x3d602d80600a3d3981f3363d3d373d3d3d363d73${impl}5af43d82803e903d91602b57fd5bf3`;
    const salt = ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(["bytes32", "address"], [ethers.keccak256(ethers.toUtf8Bytes(RECIPIENT)), buyer.address]));
    expect(await factory.saltFor(RECIPIENT, buyer.address)).to.equal(salt);
    expect(ethers.getCreate2Address(await factory.getAddress(), salt, ethers.keccak256(initCode))).to.equal(addr);
  });

  it("sweeps a deposit sent before any contract exists, into the bridge for that recipient", async () => {
    const { factory, token, bridge, buyer, sweeper, addr } = await setup();
    expect(await ethers.provider.getCode(addr)).to.equal("0x");
    await token.mint(addr, usdc(48.75));

    const tx = await factory.connect(sweeper).sweep(RECIPIENT, buyer.address);
    const receipt = (await tx.wait())!;
    const bridgeAddr = await bridge.getAddress();

    expect(await token.balanceOf(addr)).to.equal(0n);
    expect(await token.balanceOf(bridgeAddr)).to.equal(usdc(48.75));
    expect(await token.allowance(addr, bridgeAddr)).to.equal(0n);
    await expect(tx).to.emit(factory, "Swept").withArgs(addr, ethers.keccak256(ethers.toUtf8Bytes(RECIPIENT)), usdc(48.75));

    // What the RougeChain node's verifier needs from this receipt:
    //  - exactly one BridgeDepositERC20, emitted by the bridge, sender = the deposit address,
    //    with the recipient string intact;
    //  - a token Transfer(deposit address -> bridge, same amount) emitted by the token.
    const deposits = receipt.logs.filter((l) => l.address === bridgeAddr).map((l) => bridge.interface.parseLog(l)!).filter((p) => p.name === "BridgeDepositERC20");
    expect(deposits).to.have.length(1);
    expect(deposits[0].args.sender).to.equal(addr);
    expect(deposits[0].args.token).to.equal(await token.getAddress());
    expect(deposits[0].args.amount).to.equal(usdc(48.75));
    expect(deposits[0].args.rougechainPubkey).to.equal(RECIPIENT);
    const transfers = receipt.logs.filter((l) => l.address === (token.target as string)).map((l) => token.interface.parseLog(l)!).filter((p) => p.name === "Transfer");
    expect(transfers.some((t) => t.args.from === addr && t.args.to === bridgeAddr && t.args.value === usdc(48.75))).to.equal(true);
  });

  it("sweeps again after a second deposit to the same address", async () => {
    const { factory, token, bridge, buyer, addr } = await setup();
    await token.mint(addr, usdc(10));
    await factory.sweep(RECIPIENT, buyer.address);
    await token.mint(addr, usdc(20));
    await factory.sweep(RECIPIENT, buyer.address);
    expect(await token.balanceOf(await bridge.getAddress())).to.equal(usdc(30));
  });

  it("cannot be pointed at another recipient or refund address", async () => {
    const { factory, token, buyer, stranger, addr } = await setup();
    await token.mint(addr, usdc(50));
    // A different recipient or refund address is a different (empty) deposit address.
    await expect(factory.connect(stranger).sweep(OTHER_RECIPIENT, buyer.address)).to.be.revertedWithCustomError(factory, "NothingToSweep");
    await expect(factory.connect(stranger).sweep(RECIPIENT, stranger.address)).to.be.revertedWithCustomError(factory, "NothingToSweep");
    expect(await token.balanceOf(addr)).to.equal(usdc(50));
  });

  it("rejects empty input", async () => {
    const { factory, buyer, token } = await setup();
    await expect(factory.sweep("", buyer.address)).to.be.revertedWithCustomError(factory, "EmptyRecipient");
    await expect(factory.sweep(RECIPIENT, ethers.ZeroAddress)).to.be.revertedWithCustomError(factory, "NotRefundAddress");
    await expect(factory.sweep(RECIPIENT, buyer.address)).to.be.revertedWithCustomError(factory, "NothingToSweep");
    await expect(factory.connect(buyer).refund("", await token.getAddress())).to.be.revertedWithCustomError(factory, "EmptyRecipient");
    await expect(factory.connect(buyer).refund(RECIPIENT, ethers.ZeroAddress)).to.be.revertedWithCustomError(factory, "ZeroAddress");
  });

  it("lets only the refund address take the deposit back", async () => {
    const { factory, token, buyer, stranger, addr } = await setup();
    await token.mint(addr, usdc(50));
    const before = await token.balanceOf(stranger.address);
    await factory.connect(stranger).refund(RECIPIENT, await token.getAddress()); // the stranger's own, empty address
    expect(await token.balanceOf(stranger.address)).to.equal(before);
    expect(await token.balanceOf(addr)).to.equal(usdc(50));

    await expect(factory.connect(buyer).refund(RECIPIENT, await token.getAddress()))
      .to.emit(factory, "Refunded")
      .withArgs(addr, buyer.address, await token.getAddress(), usdc(50));
    expect(await token.balanceOf(buyer.address)).to.equal(usdc(50));
    expect(await token.balanceOf(addr)).to.equal(0n);
  });

  it("refunds a token that was sent by mistake", async () => {
    const { factory, buyer, addr } = await setup();
    const other = await (await ethers.getContractFactory("MockUSDC")).deploy();
    await other.mint(addr, 123n);
    await factory.connect(buyer).refund(RECIPIENT, await other.getAddress());
    expect(await other.balanceOf(buyer.address)).to.equal(123n);
  });

  it("keeps funds refundable when the bridge is paused or stops supporting the token", async () => {
    const { factory, token, bridge, buyer, guardian, addr } = await setup();
    await token.mint(addr, usdc(50));
    await bridge.connect(guardian).pause();
    await expect(factory.sweep(RECIPIENT, buyer.address)).to.be.reverted;
    expect(await token.balanceOf(addr)).to.equal(usdc(50));
    await bridge.unpause();
    await bridge.setSupportedToken(await token.getAddress(), false);
    await expect(factory.sweep(RECIPIENT, buyer.address)).to.be.revertedWithCustomError(bridge, "UnsupportedToken");
    await factory.connect(buyer).refund(RECIPIENT, await token.getAddress());
    expect(await token.balanceOf(buyer.address)).to.equal(usdc(50));
  });

  it("gives nobody direct access to a forwarder", async () => {
    const { factory, token, bridge, buyer, stranger, addr } = await setup();
    await token.mint(addr, usdc(5));
    await factory.sweep(RECIPIENT, buyer.address); // deploys the forwarder
    await token.mint(addr, usdc(50));
    const fwd = await ethers.getContractAt("DepositForwarder", addr);
    expect(await fwd.factory()).to.equal(await factory.getAddress());
    await expect(fwd.connect(stranger).release(await token.getAddress(), stranger.address)).to.be.revertedWithCustomError(fwd, "NotFactory");
    await expect(fwd.connect(buyer).forward(await token.getAddress(), stranger.address, RECIPIENT)).to.be.revertedWithCustomError(fwd, "NotFactory");
    // The shared implementation is just as closed.
    const impl = await ethers.getContractAt("DepositForwarder", await factory.implementation());
    await expect(impl.connect(stranger).release(await token.getAddress(), stranger.address)).to.be.revertedWithCustomError(impl, "NotFactory");
    expect(await token.balanceOf(addr)).to.equal(usdc(50));
    expect(await token.balanceOf(await bridge.getAddress())).to.equal(usdc(5));
  });

  it("cannot be bundled with another bridge deposit or another sweep", async () => {
    const { factory, token, bridge, buyer, stranger, addr } = await setup();
    await token.mint(addr, usdc(50));
    const other = await factory.forwarderFor(OTHER_RECIPIENT, buyer.address);
    await token.mint(other, usdc(20));
    const bundler = await (await ethers.getContractFactory("SweepBundler")).deploy();
    await expect(bundler.connect(stranger).sweepAndDeposit(await factory.getAddress(), await bridge.getAddress(), RECIPIENT, buyer.address, { value: 1n })).to.be.revertedWithCustomError(factory, "SweepMustBeWholeTransaction");
    await expect(bundler.connect(stranger).sweepTwo(await factory.getAddress(), RECIPIENT, buyer.address, OTHER_RECIPIENT, buyer.address)).to.be.revertedWithCustomError(factory, "SweepMustBeWholeTransaction");
    expect(await token.balanceOf(addr)).to.equal(usdc(50));
    expect(await token.balanceOf(other)).to.equal(usdc(20));
    expect(await token.balanceOf(await bridge.getAddress())).to.equal(0n);
  });

  it("refuses a sweep from an account that has code (an EIP-7702 delegated account)", async () => {
    const { factory, token, buyer, stranger, addr } = await setup();
    await token.mint(addr, usdc(50));
    // A delegated account carries the 23-byte designator 0xef0100 || address as its code.
    await ethers.provider.send("hardhat_setCode", [stranger.address, "0xef0100" + "11".repeat(20)]);
    await expect(factory.connect(stranger).sweep(RECIPIENT, buyer.address)).to.be.revertedWithCustomError(factory, "SweepMustBeWholeTransaction");
    await ethers.provider.send("hardhat_setCode", [stranger.address, "0x"]);
    await factory.connect(stranger).sweep(RECIPIENT, buyer.address);
    expect(await token.balanceOf(addr)).to.equal(0n);
  });

  it("sweeps only a recipient of the right length, and a wrong-length one stays refundable", async () => {
    const { factory, token, bridge, buyer } = await setup();
    for (const bad of ["ab".repeat(1951), "ab".repeat(1953), "ab".repeat(1952) + " ", "x"]) {
      const a = await factory.forwarderFor(bad, buyer.address);
      await token.mint(a, usdc(5));
      await expect(factory.sweep(bad, buyer.address)).to.be.revertedWithCustomError(factory, "BadRecipient");
      await factory.connect(buyer).refund(bad, await token.getAddress());
      expect(await token.balanceOf(a)).to.equal(0n);
    }
    expect(await token.balanceOf(buyer.address)).to.equal(usdc(20));
    expect(await token.balanceOf(await bridge.getAddress())).to.equal(0n);
  });

  it("reports the gas a sweep costs (first sweep deploys the forwarder)", async () => {
    const { factory, token, buyer, addr } = await setup();
    await token.mint(addr, usdc(50));
    const first = (await (await factory.sweep(RECIPIENT, buyer.address)).wait())!.gasUsed;
    await token.mint(addr, usdc(50));
    const second = (await (await factory.sweep(RECIPIENT, buyer.address)).wait())!.gasUsed;
    console.log(`      gas: first sweep ${first}, later sweep ${second}`);
    expect(first).to.be.lessThan(300_000n);
    expect(second).to.be.lessThan(first);
  });
});
