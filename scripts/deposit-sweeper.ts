/**
 * Deposit sweeper — runner. Logic and its tests: deposit-sweeper-core.ts.
 *
 *   npx tsx scripts/deposit-sweeper.ts
 *
 * Reads the deposit addresses the on-ramp service has handed out, watches their USDC balance on
 * Base, and calls DepositForwarderFactory.sweep() for each funded one (one sweep per
 * transaction — the node's deposit verifier requires exactly one bridge deposit event per tx).
 *
 * Environment:
 *   SWEEPER_PRIVATE_KEY     gas-only key (hex). Holds a little ETH on Base and nothing else.
 *   ONRAMP_FACTORY          DepositForwarderFactory address
 *   ROUGE_BRIDGE_ADDRESS    the RougeBridge the factory must deposit into
 *   BASE_CHAIN              "mainnet" | "sepolia" (default sepolia)
 *   BASE_RPC_URL            optional RPC override
 *   ONRAMP_SERVICE_URL      default http://127.0.0.1:5310
 *   SWEEPER_OBSERVE_ONLY    default "true": log what would be swept, send nothing
 *   SWEEPER_MIN_USDC        default 1
 *   SWEEPER_MAX_GWEI        default 0.5 (Base is normally far below this). The gas account must
 *                           hold gas limit x this for a sweep to be accepted: 0.000175 ETH at
 *                           the default.
 *   SWEEPER_MAX_PER_HOUR    default 120 (and at most 6 per address per hour)
 */
import { createPublicClient, createWalletClient, getAddress, http, parseAbi, parseGwei, type Address } from "viem";
import { base, baseSepolia } from "viem/chains";
import { privateKeyToAccount } from "viem/accounts";
import { SWEEP_GAS_LIMIT, lowGasThresholdWei, sweepReserveWei, decideSweep, dueEntries, factoryRef, nextCursor, parseUsdc, preflightProblems, pruneHour, validateEntry, type DepositEntry, type FactoryRef } from "./deposit-sweeper-core";

const USDC: Record<number, Address> = {
  8453: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
  84532: "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
};
const FACTORY_ABI = parseAbi([
  "function bridge() view returns (address)",
  "function token() view returns (address)",
  "function implementation() view returns (address)",
  "function sweep(string recipient, address refundTo) returns (uint256)",
]);
const ERC20_ABI = parseAbi(["function balanceOf(address) view returns (uint256)"]);

function fail(msg: string): never {
  console.error(`[sweeper] STOP: ${msg}`);
  process.exit(1);
}
const env = (k: string) => (process.env[k] ?? "").trim();

const chain = env("BASE_CHAIN") === "mainnet" ? base : baseSepolia;
const usdc = USDC[chain.id];
const OBSERVE_ONLY = env("SWEEPER_OBSERVE_ONLY") !== "false";
const SERVICE = env("ONRAMP_SERVICE_URL") || "http://127.0.0.1:5310";
const TICK_MS = 10_000;

if (!/^0x[0-9a-fA-F]{40}$/.test(env("ONRAMP_FACTORY"))) fail("ONRAMP_FACTORY is not set to an address");
if (!/^0x[0-9a-fA-F]{40}$/.test(env("ROUGE_BRIDGE_ADDRESS"))) fail("ROUGE_BRIDGE_ADDRESS is not set to an address");
const factory = getAddress(env("ONRAMP_FACTORY"));
const expectedBridge = getAddress(env("ROUGE_BRIDGE_ADDRESS"));

const minSweep = parseUsdc(env("SWEEPER_MIN_USDC") || undefined, 1_000_000n);
if (minSweep === null || minSweep <= 0n) fail("SWEEPER_MIN_USDC is not a positive USDC amount");
const maxGwei = env("SWEEPER_MAX_GWEI") || "0.5";
if (!/^\d+(\.\d+)?$/.test(maxGwei)) fail("SWEEPER_MAX_GWEI is not a number");
const maxPerHour = Number(env("SWEEPER_MAX_PER_HOUR") || 120);
if (!Number.isInteger(maxPerHour) || maxPerHour < 1) fail("SWEEPER_MAX_PER_HOUR is not a positive integer");
const limits = { minSweep, maxGasPriceWei: parseGwei(maxGwei), maxPerHour, maxPerAddressPerHour: 6 };
const SWEEP_RESERVE = sweepReserveWei(limits.maxGasPriceWei);
const LOW_GAS_BALANCE = lowGasThresholdWei(limits.maxGasPriceWei);
const eth6 = (wei: bigint) => (Number(wei) / 1e18).toFixed(6);

const rawKey = env("SWEEPER_PRIVATE_KEY");
if (!OBSERVE_ONLY && !/^(0x)?[0-9a-fA-F]{64}$/.test(rawKey)) fail("SWEEPER_PRIVATE_KEY is missing or malformed (required unless SWEEPER_OBSERVE_ONLY=true)");
const account = /^(0x)?[0-9a-fA-F]{64}$/.test(rawKey) ? privateKeyToAccount((rawKey.startsWith("0x") ? rawKey : `0x${rawKey}`) as `0x${string}`) : null;

const transport = http(env("BASE_RPC_URL") || undefined);
const pub = createPublicClient({ chain, transport });
const wallet = account ? createWalletClient({ account, chain, transport }) : null;

const entries: DepositEntry[] = [];
const known = new Map<string, DepositEntry>();
const lastChecked = new Map<string, number>();
let fed = 0; // how many registry entries we have already pulled
let sent: { t: number; address: string }[] = [];
let ref: FactoryRef;
let lastBalanceCheck = 0;

async function pullRegistry(): Promise<void> {
  for (;;) {
    const r = await fetch(`${SERVICE}/internal/deposits?from=${fed}`, { signal: AbortSignal.timeout(10_000) });
    if (!r.ok) throw new Error(`registry feed HTTP ${r.status}`);
    const j = (await r.json()) as { total: number; entries: unknown[] };
    if (typeof j.total === "number" && nextCursor(fed, j.total) !== fed) {
      console.log(`[sweeper] the service's list restarted (${j.total} < ${fed}); reading it again from the start`);
      fed = 0;
      continue;
    }
    if (!Array.isArray(j.entries) || j.entries.length === 0) return;
    for (const raw of j.entries) {
      fed += 1;
      const v = validateEntry(ref, raw);
      if (!v.ok) {
        console.error(`[sweeper] ignoring registry entry #${fed}: ${v.reason}`);
        continue;
      }
      const seen = known.get(v.entry.address);
      if (!seen) {
        known.set(v.entry.address, v.entry);
        entries.push(v.entry);
      } else if (v.entry.t > seen.t) {
        // The buyer is using this address again: watch it closely again, starting now.
        seen.t = v.entry.t;
        lastChecked.delete(seen.address);
      }
    }
  }
}

async function sweepOne(e: DepositEntry, balance: bigint): Promise<void> {
  const human = `${(Number(balance) / 1e6).toFixed(6)} USDC at ${e.address}`;
  const gasPrice = await pub.getGasPrice();
  sent = pruneHour(sent, Date.now());
  const d = decideSweep(balance, gasPrice, sent.length, sent.filter((s) => s.address === e.address).length, limits);
  if (!d.sweep) {
    if (d.reason !== "below minimum") console.log(`[sweeper] holding ${human}: ${d.reason}`);
    return;
  }
  if (OBSERVE_ONLY || !wallet || !account) {
    console.log(`[OBSERVE] WOULD_SWEEP ${human} → recipient ${e.recipient.slice(0, 16)}…`);
    return;
  }
  const eth = await pub.getBalance({ address: account.address });
  if (eth < SWEEP_RESERVE) {
    console.error(`[sweeper] holding ${human}: gas account ${account.address} holds ${eth6(eth)} ETH, a sweep needs ${eth6(SWEEP_RESERVE)} ETH available`);
    return;
  }
  // Simulate first: a paused bridge or unsupported token reverts here and costs nothing.
  // The fee ceiling and gas limit are part of the signed transaction, so neither a fee spike
  // between the check above and the send nor a misbehaving RPC can make one sweep cost more.
  const { request } = await pub.simulateContract({
    account,
    address: factory,
    abi: FACTORY_ABI,
    functionName: "sweep",
    args: [e.recipient, e.refundTo as Address],
    gas: SWEEP_GAS_LIMIT,
    maxFeePerGas: limits.maxGasPriceWei,
    maxPriorityFeePerGas: limits.maxGasPriceWei < parseGwei("0.01") ? limits.maxGasPriceWei : parseGwei("0.01"),
  });
  const hash = await wallet.writeContract(request);
  sent.push({ t: Date.now(), address: e.address });
  console.log(`[sweeper] sweep sent ${human} tx ${hash}`);
  const receipt = await pub.waitForTransactionReceipt({ hash, timeout: 120_000 });
  console.log(`[sweeper] sweep ${receipt.status} ${hash} (block ${receipt.blockNumber}, gas ${receipt.gasUsed})`);
}

async function tick(): Promise<void> {
  await pullRegistry();
  const now = Date.now();
  if (account && !OBSERVE_ONLY && now - lastBalanceCheck > 3_600_000) {
    lastBalanceCheck = now;
    const eth = await pub.getBalance({ address: account.address });
    if (eth < LOW_GAS_BALANCE) console.error(`[sweeper] WARNING: gas account ${account.address} is low (${eth6(eth)} ETH). Sweeps stop below ${eth6(SWEEP_RESERVE)} ETH.`);
  }
  for (const e of dueEntries(entries, lastChecked, now, 100)) {
    lastChecked.set(e.address, now);
    try {
      const balance = await pub.readContract({ address: usdc, abi: ERC20_ABI, functionName: "balanceOf", args: [e.address as Address] });
      if (balance > 0n) await sweepOne(e, balance);
    } catch (err) {
      console.error(`[sweeper] ${e.address}: ${(err as Error).message.split("\n")[0]}`);
    }
  }
}

async function main(): Promise<void> {
  const feed = (await (await fetch(`${SERVICE}/internal/deposits?from=0`, { signal: AbortSignal.timeout(10_000) })).json()) as { factory: string | null };
  if (!feed.factory) fail("the on-ramp service has deposit addresses switched off (ONRAMP_FACTORY unset)");
  if (feed.factory.toLowerCase() !== factory.toLowerCase()) fail(`the on-ramp service uses factory ${feed.factory}, this sweeper is configured with ${factory}`);
  ref = factoryRef(factory);

  const [chainId, factoryCode, factoryBridge, factoryToken, factoryImplementation] = await Promise.all([
    pub.getChainId(),
    pub.getCode({ address: factory }),
    pub.readContract({ address: factory, abi: FACTORY_ABI, functionName: "bridge" }).catch(() => "0x"),
    pub.readContract({ address: factory, abi: FACTORY_ABI, functionName: "token" }).catch(() => "0x"),
    pub.readContract({ address: factory, abi: FACTORY_ABI, functionName: "implementation" }).catch(() => "0x"),
  ]);
  const problems = preflightProblems({
    chainId,
    expectedChainId: chain.id,
    factoryCode: factoryCode ?? "0x",
    factoryBridge,
    factoryToken,
    factoryImplementation,
    expectedBridge,
    expectedToken: usdc,
    expectedImplementation: ref.implementation,
  });
  if (problems.length) fail(problems.join("; "));

  if (account) {
    const eth = await pub.getBalance({ address: account.address });
    console.log(`[sweeper] gas account ${account.address} holds ${(Number(eth) / 1e18).toFixed(6)} ETH`);
    if (!OBSERVE_ONLY && eth < SWEEP_RESERVE) fail(`the gas account needs at least ${eth6(SWEEP_RESERVE)} ETH for one sweep (gas limit x SWEEPER_MAX_GWEI)`);
  }
  console.log(`[sweeper] ${chain.name}, factory ${factory}, bridge ${expectedBridge}, min ${(Number(minSweep) / 1e6).toFixed(2)} USDC, mode ${OBSERVE_ONLY ? "OBSERVE ONLY (sends nothing)" : "LIVE"}`);

  for (;;) {
    try {
      await tick();
    } catch (err) {
      console.error(`[sweeper] tick failed: ${(err as Error).message.split("\n")[0]}`);
    }
    await new Promise((r) => setTimeout(r, TICK_MS));
  }
}

void main();
