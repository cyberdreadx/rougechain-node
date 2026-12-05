/**
 * Deploys DepositForwarderFactory (personal deposit addresses for RougeBridge).
 *
 *   ROUGE_BRIDGE_ADDRESS=0x… npx hardhat run scripts/deploy-deposit-forwarder.ts --network baseSepolia
 *   ROUGE_BRIDGE_ADDRESS=0x… npx hardhat run scripts/deploy-deposit-forwarder.ts --network base
 *
 * The factory has no owner and no settings, so the deploying key keeps no power over it or over
 * any deposit. Any funded key can deploy; it does not need to be a bridge key.
 */
import { ethers, network } from "hardhat";

const USDC: Record<number, string> = {
  8453: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
  84532: "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
};

async function main() {
  const chainId = Number((await ethers.provider.getNetwork()).chainId);
  const usdc = USDC[chainId];
  if (!usdc) throw new Error(`no USDC address known for chain ${chainId} (${network.name})`);
  const bridgeAddr = (process.env.ROUGE_BRIDGE_ADDRESS || "").trim();
  if (!ethers.isAddress(bridgeAddr)) throw new Error("ROUGE_BRIDGE_ADDRESS is not set to an address");

  // Refuse to deploy against something that is not a working RougeBridge for USDC.
  if ((await ethers.provider.getCode(bridgeAddr)) === "0x") throw new Error(`no contract at ROUGE_BRIDGE_ADDRESS ${bridgeAddr}`);
  const bridge = await ethers.getContractAt("RougeBridge", bridgeAddr);
  if (!(await bridge.supportedTokens(usdc))) throw new Error(`RougeBridge ${bridgeAddr} does not support USDC ${usdc}`);
  if (await bridge.paused()) console.warn("WARNING: RougeBridge is paused. Sweeps will revert until it is unpaused (refunds still work).");

  const [deployer] = await ethers.getSigners();
  console.log(`chain ${chainId} (${network.name}), deployer ${deployer.address}`);
  console.log(`RougeBridge ${bridgeAddr}, USDC ${usdc}`);

  const factory = await (await ethers.getContractFactory("DepositForwarderFactory")).deploy(bridgeAddr, usdc);
  await factory.waitForDeployment();
  const address = await factory.getAddress();
  const implementation = await factory.implementation();

  // Read back what was deployed.
  if ((await factory.bridge()).toLowerCase() !== bridgeAddr.toLowerCase()) throw new Error("deployed factory reports a different bridge");
  if ((await factory.token()).toLowerCase() !== usdc.toLowerCase()) throw new Error("deployed factory reports a different token");

  // The service, site and sweeper derive the implementation from the factory address; it must match.
  const derived = ethers.getCreateAddress({ from: address, nonce: 1 });
  if (derived.toLowerCase() !== implementation.toLowerCase()) throw new Error(`implementation ${implementation} is not the factory's first CREATE (${derived})`);

  console.log("\nDeployed. Configure the factory address everywhere (service, sweeper, site build):");
  console.log(`  ONRAMP_FACTORY=${address}`);
  console.log(`  VITE_ONRAMP_FACTORY=${address}`);
  console.log(`  (implementation ${implementation}, derived from the factory address)`);
  console.log(`\nVerify: npx hardhat verify --network ${network.name} ${address} ${bridgeAddr} ${usdc}`);
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
