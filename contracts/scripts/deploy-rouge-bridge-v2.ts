/**
 * Deploys RougeBridgeV2 (ETH + USDC custody with split roles).
 *
 *   npx hardhat run scripts/deploy-rouge-bridge-v2.ts --network baseSepolia
 *   npx hardhat run scripts/deploy-rouge-bridge-v2.ts --network base
 *
 * Environment (all required; nothing has a default, so nothing is deployed by accident):
 *   BRIDGE_OWNER          the multisig (Safe) that governs the bridge
 *   BRIDGE_GUARDIAN       may pause and cancel (can be the same Safe)
 *   BRIDGE_RELAYER        the relayer's hot address
 *   USDC_INSTANT_MAX      largest USDC release paid at once, in whole USDC  (e.g. 500)
 *   USDC_DAILY_LIMIT      most USDC paid at once per 24 hours, whole USDC   (e.g. 2000)
 *   ETH_INSTANT_MAX       same for ETH, in ETH                              (e.g. 0.15)
 *   ETH_DAILY_LIMIT       same for ETH, in ETH                              (e.g. 0.6)
 *
 * The deploying key gets no role in the contract. Any funded key can deploy.
 * Nothing is moved and no other contract is touched: migrating the backing from the old bridge
 * is a separate, owner-run step (see contracts/ROUGE_BRIDGE_V2.md).
 */
import { ethers, network } from "hardhat";

const USDC: Record<number, string> = {
  8453: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
  84532: "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
};

function addr(name: string): string {
  const v = (process.env[name] || "").trim();
  if (!ethers.isAddress(v) || v === ethers.ZeroAddress) throw new Error(`${name} is not set to an address`);
  return ethers.getAddress(v);
}
function amount(name: string, decimals: number): bigint {
  const v = (process.env[name] || "").trim();
  if (!/^\d+(\.\d+)?$/.test(v)) throw new Error(`${name} is not set to a number`);
  return ethers.parseUnits(v, decimals);
}

async function main() {
  const chainId = Number((await ethers.provider.getNetwork()).chainId);
  const usdc = USDC[chainId];
  if (!usdc) throw new Error(`no USDC address known for chain ${chainId} (${network.name})`);

  const owner = addr("BRIDGE_OWNER");
  const guardian = addr("BRIDGE_GUARDIAN");
  const relayer = addr("BRIDGE_RELAYER");
  const usdcInstant = amount("USDC_INSTANT_MAX", 6);
  const usdcDaily = amount("USDC_DAILY_LIMIT", 6);
  const ethInstant = amount("ETH_INSTANT_MAX", 18);
  const ethDaily = amount("ETH_DAILY_LIMIT", 18);
  if (usdcInstant > usdcDaily || ethInstant > ethDaily) throw new Error("an instant limit is larger than its daily limit");

  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  if (same(relayer, owner) || same(relayer, guardian)) throw new Error("BRIDGE_RELAYER must differ from the owner and the guardian: the relayer is the hot key");
  const [deployer] = await ethers.getSigners();
  if (same(deployer.address, owner)) throw new Error("the deployer is BRIDGE_OWNER: the owner must be the multisig, not a single key");
  if (chainId === 8453) {
    // On mainnet the owner and guardian must be contracts (a Safe), and the relayer a plain key.
    if ((await ethers.provider.getCode(owner)) === "0x") throw new Error("MAINNET REFUSED: BRIDGE_OWNER has no code. It must be the multisig.");
    if ((await ethers.provider.getCode(guardian)) === "0x") throw new Error("MAINNET REFUSED: BRIDGE_GUARDIAN has no code. It must be a multisig.");
  }
  if ((await ethers.provider.getCode(usdc)) === "0x") throw new Error(`no contract at the USDC address ${usdc}`);

  console.log(`chain ${chainId} (${network.name}), deployer ${deployer.address}`);
  console.log(`owner    ${owner}`);
  console.log(`guardian ${guardian}`);
  console.log(`relayer  ${relayer}`);
  console.log(`USDC ${usdc}: ${ethers.formatUnits(usdcInstant, 6)} at once, ${ethers.formatUnits(usdcDaily, 6)} per day`);
  console.log(`ETH: ${ethers.formatEther(ethInstant)} at once, ${ethers.formatEther(ethDaily)} per day`);

  const B = await ethers.getContractFactory("RougeBridgeV2");
  const tokens = [ethers.ZeroAddress, usdc];
  const instant = [ethInstant, usdcInstant];
  const daily = [ethDaily, usdcDaily];
  const bridge = await B.deploy(owner, guardian, relayer, tokens, instant, daily);
  await bridge.waitForDeployment();
  const address = await bridge.getAddress();

  // Read back what was deployed.
  const check = (ok: boolean, what: string) => { if (!ok) throw new Error(`deployed bridge at ${address}: ${what}`); };
  check(same(await bridge.owner(), owner), "owner differs");
  check(same(await bridge.guardian(), guardian), "guardian differs");
  check(same(await bridge.relayer(), relayer), "relayer differs");
  check(await bridge.supportedTokens(usdc), "USDC is not supported");
  check(!(await bridge.paused()), "is paused");
  const lu = await bridge.limits(usdc);
  const le = await bridge.limits(ethers.ZeroAddress);
  check(lu[0] === usdcInstant && lu[1] === usdcDaily, "USDC limits differ");
  check(le[0] === ethInstant && le[1] === ethDaily, "ETH limits differ");

  console.log(`\nDeployed RougeBridgeV2 at ${address}. It holds nothing yet and nothing points at it.`);
  console.log(`Next: contracts/ROUGE_BRIDGE_V2.md`);
  console.log(`\nVerify: write the constructor arguments to a file and run`);
  console.log(`  npx hardhat verify --network ${network.name} --constructor-args args.js ${address}`);
  console.log(`  args.js: module.exports = ${JSON.stringify([owner, guardian, relayer, tokens, instant.map(String), daily.map(String)])};`);
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
