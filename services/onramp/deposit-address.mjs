// A buyer's personal deposit address: the CREATE2 address of their DepositForwarder clone
// (contracts/contracts/DepositForwarder.sol). Must match DepositForwarderFactory.forwarderFor.
import { keccak256 } from './keccak.mjs';

/** ML-DSA-65 public key as lowercase hex: 1952 bytes. This exact string is what the node credits. */
export const RECIPIENT_HEX_LEN = 3904;

export function parseRecipient(v) {
  return typeof v === 'string' && v.length === RECIPIENT_HEX_LEN && /^[0-9a-f]+$/.test(v) ? v : null;
}

const addrBytes = (a) => Buffer.from(a.slice(2), 'hex');
const word = (b) => Buffer.concat([Buffer.alloc(32 - b.length), b]);

/** keccak256(abi.encode(keccak256(bytes(recipient)), refundTo)) — DepositForwarderFactory.saltFor. */
export function saltFor(recipient, refundTo) {
  return keccak256(Buffer.concat([keccak256(Buffer.from(recipient, 'utf8')), word(addrBytes(refundTo))]));
}

/** EIP-1167 minimal proxy creation code for `implementation` (OpenZeppelin Clones). */
export function cloneInitCode(implementation) {
  return Buffer.concat([Buffer.from('3d602d80600a3d3981f3363d3d373d3d3d363d73', 'hex'), addrBytes(implementation), Buffer.from('5af43d82803e903d91602b57fd5bf3', 'hex')]);
}

/**
 * The factory's `implementation()`: the contract it created in its constructor, i.e. its first
 * CREATE (nonce 1). address = keccak256(rlp([factory, 1]))[12:], and that RLP is always the bytes
 * d6 94 <factory> 01. Deriving it means there is one address to configure, not two that can disagree.
 */
export function implementationOf(factory) {
  return `0x${keccak256(Buffer.concat([Buffer.from([0xd6, 0x94]), addrBytes(factory), Buffer.from([0x01])])).subarray(12).toString('hex')}`;
}

/** Everything needed to derive deposit addresses, from the factory address alone. */
export function factoryRef(factory) {
  return { factory: factory.toLowerCase(), implementation: implementationOf(factory) };
}

/** The deposit address (lowercase 0x…) for this recipient and refund address. */
export function depositAddress({ factory, implementation }, recipient, refundTo) {
  const h = keccak256(Buffer.concat([Buffer.from([0xff]), addrBytes(factory), saltFor(recipient, refundTo), keccak256(cloneInitCode(implementation))]));
  return `0x${h.subarray(12).toString('hex')}`;
}
