import test from 'node:test';
import assert from 'node:assert/strict';
import { keccak256 } from './keccak.mjs';
import { depositAddress, factoryRef, implementationOf, parseRecipient, saltFor, RECIPIENT_HEX_LEN } from './deposit-address.mjs';

const hex = (b) => `0x${Buffer.from(b).toString('hex')}`;
const VEC = {
  '135': '0x3c172af358851e71c45d39b53a91bb503e72de2548ea55caedbb5202f6d34bdb',
  '136': '0x782165b181823a770bd1c5d6c0b5e7c5f1b53e91da289c27b3622c49fcb91402',
  '137': '0x4f38ae164a67b80212ba70c0ad76dbbf3ccbe763db6722f200a29d2c0c0114e5',
  '3904': '0x752e73860aa1a1a2370f162406351f37139867a0b20e88bdd16a014eccaf309d'
};

test('keccak256 matches the Ethereum test vectors', () => {
  assert.equal(hex(keccak256('')), '0xc5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470');
  assert.equal(hex(keccak256('abc')), '0x4e03657aea45a94fc7d47ba826c8d667c0d1e6e33a64a036ec44f58fa12d6c45');
  // Block boundaries of the 136-byte rate (values from ethers v6).
  assert.equal(hex(keccak256(Buffer.alloc(135, 1))), VEC[135]);
  assert.equal(hex(keccak256(Buffer.alloc(136, 1))), VEC[136]);
  assert.equal(hex(keccak256(Buffer.alloc(137, 1))), VEC[137]);
  assert.equal(hex(keccak256(Buffer.alloc(3904, 0x61))), VEC[3904]);
});

test('implementation is the factory\'s first CREATE (vectors from ethers getCreateAddress)', () => {
  assert.equal(implementationOf('0x1111111111111111111111111111111111111111'), '0x15452ec016c4dc8c549e7fe6ff4b26324ea8b7a4');
  // The factory deployed in the local rehearsal reported exactly this implementation() on-chain.
  assert.equal(implementationOf('0x9fE46736679d2D9a65F0992F2272dE9f3c7fa6e0'), '0x75537828f2ce51be7289709686a69cbfdbb714f1');
  assert.deepEqual(factoryRef('0x9fE46736679d2D9a65F0992F2272dE9f3c7fa6e0'), { factory: '0x9fe46736679d2d9a65f0992f2272de9f3c7fa6e0', implementation: '0x75537828f2ce51be7289709686a69cbfdbb714f1' });
});

// Vectors computed with ethers v6 (AbiCoder + getCreate2Address) for a fixed factory/implementation.
const CFG = { factory: '0x1111111111111111111111111111111111111111', implementation: '0x2222222222222222222222222222222222222222' };
const REFUND = '0xc0dca68efdcc63ad109b301585b4b8e38cae344e';

test('salt and deposit address match ethers for two recipients', () => {
  const r1 = 'ab'.repeat(1952);
  const r2 = '00'.repeat(1951) + '01';
  assert.equal(hex(saltFor(r1, REFUND)), '0xcb767e852ac25472d22f5faf56a0f37bba188b3521ae66ef19f323aae9478da7');
  assert.equal(depositAddress(CFG, r1, REFUND), '0x6379f5876004d17c3c3d583c8baf45a01f16b44d');
  assert.equal(hex(saltFor(r2, REFUND)), '0x5763d477410e29b8ddadb3f3e228094c88b8752222256d3091422d4c2073813b');
  assert.equal(depositAddress(CFG, r2, REFUND), '0xd61c2c130992bcfd243f81dbb77d78103ea5ac18');
});

test('a different refund address or factory gives a different address', () => {
  const r = 'ab'.repeat(1952);
  const base = depositAddress(CFG, r, REFUND);
  assert.notEqual(depositAddress(CFG, r, '0x00000000000000000000000000000000000000aa'), base);
  assert.notEqual(depositAddress({ ...CFG, factory: '0x3333333333333333333333333333333333333333' }, r, REFUND), base);
});

test('recipient must be exactly a lowercase-hex ML-DSA-65 public key', () => {
  assert.equal(parseRecipient('ab'.repeat(1952)), 'ab'.repeat(1952));
  for (const bad of [undefined, 42, '', 'ab'.repeat(1951), 'ab'.repeat(1953), 'AB'.repeat(1952), 'zz'.repeat(1952), ` ${'ab'.repeat(1951)}a`, `0x${'ab'.repeat(1951)}`]) {
    assert.equal(parseRecipient(bad), null);
  }
  assert.equal(RECIPIENT_HEX_LEN, 3904);
});
