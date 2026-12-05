/**
 * A buyer's personal deposit address, computed in the browser. It is the CREATE2 address of their
 * DepositForwarder clone (contracts/contracts/DepositForwarder.sol): funds sent there can only be
 * moved into RougeBridge for `recipient`, or taken back by `refundTo`.
 *
 * The page computes this itself and compares it with what the session service returns. That
 * catches a misconfigured or out-of-step service. It does NOT prove where the payment provider
 * will send the purchase: that address sits inside the provider session the service created. So
 * the panel also shows this address, for the buyer to compare with the one the provider displays.
 */
import { encodeAbiParameters, getContractAddress, keccak256, toHex, type Address, type Hex } from "viem";

/** ML-DSA-65 public key as lowercase hex (1952 bytes): the exact string the node credits. */
export const RECIPIENT_HEX_LEN = 3904;

export function isRecipient(v: unknown): v is string {
  return typeof v === "string" && v.length === RECIPIENT_HEX_LEN && /^[0-9a-f]+$/.test(v);
}

export function isEvmAddress(v: unknown): v is Address {
  return typeof v === "string" && /^0x[0-9a-fA-F]{40}$/.test(v) && !/^0x0{40}$/.test(v);
}

export interface FactoryRef {
  factory: Address;
  implementation: Address;
}

/** The factory's `implementation()`: the contract it created in its constructor (its nonce-1 CREATE). */
export function factoryRef(factory: Address): FactoryRef {
  return { factory, implementation: getContractAddress({ opcode: "CREATE", from: factory, nonce: 1n }) };
}

function cloneInitCode(implementation: Address): Hex {
  return `0x3d602d80600a3d3981f3363d3d373d3d3d363d73${implementation.slice(2).toLowerCase()}5af43d82803e903d91602b57fd5bf3`;
}

/** DepositForwarderFactory.forwarderFor(recipient, refundTo), lowercase. */
export function depositAddress(ref: FactoryRef, recipient: string, refundTo: Address): string {
  const salt = keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "address" }], [keccak256(toHex(recipient)), refundTo]));
  return getContractAddress({ opcode: "CREATE2", from: ref.factory, salt, bytecodeHash: keccak256(cloneInitCode(ref.implementation)) }).toLowerCase();
}
