import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, verify } from 'node:crypto';
import { buildJwt, clientIp, createLimiter, factoryProblems, parseEvmAddress, parseKeyFile, parseOrigins, parseUsd, payUrl, rateKey, tokenRequest, MAX_USD, MIN_USD } from './lib.mjs';

/** A throwaway Ed25519 key in Coinbase's file format (base64 of seed || public). */
function testKeyFile() {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const seed = privateKey.export({ format: 'der', type: 'pkcs8' }).subarray(-32);
  const pub = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32);
  return { text: JSON.stringify({ id: 'test-key-id', secret: Buffer.concat([seed, pub]).toString('base64') }), publicKey };
}

test('key file: accepts the 64-byte format, rejects everything else', () => {
  const { text } = testKeyFile();
  assert.equal(parseKeyFile(text).id, 'test-key-id');
  assert.throws(() => parseKeyFile('not json'), /JSON/);
  assert.throws(() => parseKeyFile('{}'), /id/);
  assert.throws(() => parseKeyFile(JSON.stringify({ id: 'a', secret: Buffer.alloc(32).toString('base64') })), /64 bytes/);
});

test('jwt: header, claims and a signature that verifies', () => {
  const { text, publicKey } = testKeyFile();
  const key = parseKeyFile(text);
  const jwt = buildJwt(key, 'POST', '/onramp/v1/token', 1_800_000_000, 'abc123');
  const [h, b, s] = jwt.split('.');
  assert.deepEqual(JSON.parse(Buffer.from(h, 'base64url')), { alg: 'EdDSA', typ: 'JWT', kid: 'test-key-id', nonce: 'abc123' });
  assert.deepEqual(JSON.parse(Buffer.from(b, 'base64url')), {
    iss: 'cdp',
    sub: 'test-key-id',
    aud: ['cdp_service'],
    nbf: 1_800_000_000,
    exp: 1_800_000_120,
    uri: 'POST api.developer.coinbase.com/onramp/v1/token',
  });
  assert.equal(verify(null, Buffer.from(`${h}.${b}`), publicKey, Buffer.from(s, 'base64url')), true);
});

test('address: only a real 20-byte hex address, never zero', () => {
  assert.equal(parseEvmAddress('0xC0dca68EFdCC63aD109B301585b4b8E38cAe344e'), '0xc0dca68efdcc63ad109b301585b4b8e38cae344e');
  for (const bad of [undefined, 42, '', '0x123', 'c0dca68efdcc63ad109b301585b4b8e38cae344e', `0x${'0'.repeat(40)}`, `0x${'g'.repeat(40)}`, `0x${'a'.repeat(41)}`]) {
    assert.equal(parseEvmAddress(bad), null);
  }
});

test('amount: optional, bounded, at most two decimals', () => {
  assert.deepEqual(parseUsd(undefined), { ok: true, value: null });
  assert.deepEqual(parseUsd('50'), { ok: true, value: 50 });
  assert.deepEqual(parseUsd(19.99), { ok: true, value: 19.99 });
  assert.deepEqual(parseUsd(String(MIN_USD)), { ok: true, value: MIN_USD });
  assert.deepEqual(parseUsd(MAX_USD), { ok: true, value: MAX_USD });
  for (const bad of ['4.99', MAX_USD + 1, '1e3', '-5', '10.999', 'abc', NaN, Infinity, {}, '5; rm']) assert.equal(parseUsd(bad).ok, false);
});

test('client ip: only a public address from X-Real-IP', () => {
  assert.equal(clientIp({ 'x-real-ip': '8.8.8.8' }), '8.8.8.8');
  assert.equal(clientIp({ 'x-real-ip': '::ffff:8.8.4.4' }), '8.8.4.4');
  assert.equal(clientIp({ 'x-real-ip': '2001:4860:4860::8888' }), '2001:4860:4860::8888');
  for (const bad of ['', '127.0.0.1', '10.1.2.3', '192.168.1.5', '172.20.0.1', '169.254.1.1', '100.64.0.1', '::1', 'fe80::1', 'fd00::1', '::ffff:10.0.0.1', 'not-an-ip', '8.8.8.8, 1.1.1.1']) {
    assert.equal(clientIp({ 'x-real-ip': bad }), null, bad);
  }
  // X-Forwarded-For is client-controlled and must be ignored.
  assert.equal(clientIp({ 'x-forwarded-for': '8.8.8.8' }), null);
});

test('token request and pay url are pinned to USDC on Base', () => {
  assert.deepEqual(tokenRequest('0xabc', '8.8.8.8'), { addresses: [{ address: '0xabc', blockchains: ['base'] }], assets: ['USDC'], clientIp: '8.8.8.8' });
  const u = new URL(payUrl('tok en&x=1', 25));
  assert.equal(u.origin + u.pathname, 'https://pay.coinbase.com/buy/select-asset');
  assert.equal(u.searchParams.get('sessionToken'), 'tok en&x=1');
  assert.equal(u.searchParams.get('defaultAsset'), 'USDC');
  assert.equal(u.searchParams.get('defaultNetwork'), 'base');
  assert.equal(u.searchParams.get('presetFiatAmount'), '25');
  assert.equal(new URL(payUrl('t', null)).searchParams.has('presetFiatAmount'), false);
});

test('limiter: per-key cap, global cap, window reset', () => {
  const allow = createLimiter({ max: 2, windowMs: 1000, globalMax: 3 });
  assert.equal(allow('a', 0), true);
  assert.equal(allow('a', 1), true);
  assert.equal(allow('a', 2), false);
  assert.equal(allow('b', 3), true);
  assert.equal(allow('c', 4), false); // global cap reached
  assert.equal(allow('a', 1000), true); // new window
  const tiny = createLimiter({ max: 5, windowMs: 1000, globalMax: 100, maxKeys: 1 });
  assert.equal(tiny('x', 0), true);
  assert.equal(tiny('y', 0), false); // key table full
});

test('rate key: IPv4 as is, IPv6 by /64', () => {
  assert.equal(rateKey('8.8.8.8'), '8.8.8.8');
  assert.equal(rateKey('2001:db8:1:2:aaaa:bbbb:cccc:dddd'), '2001:db8:1:2::/64');
  assert.equal(rateKey('2001:db8:1:2::1'), '2001:db8:1:2::/64');
  assert.equal(rateKey('2001:0db8:0001:0002:0:0:0:9'), '2001:db8:1:2::/64');
  assert.equal(rateKey('2001:db8::5'), '2001:db8:0:0::/64');
  assert.notEqual(rateKey('2001:db8:1:3::1'), rateKey('2001:db8:1:2::1'));
});

test('factory check: every mismatch is named, a clean answer passes', () => {
  const impl = '0x75537828f2ce51be7289709686a69cbfdbb714f1';
  const ok = { chainIdHex: '0x2105', expectedChainId: 8453, codeHex: '0x6080', implementationHex: `0x${'0'.repeat(24)}${impl.slice(2)}`, expectedImplementation: impl };
  assert.deepEqual(factoryProblems(ok), []);
  assert.match(factoryProblems({ ...ok, chainIdHex: '0x14a34' })[0], /expected 8453/);
  assert.match(factoryProblems({ ...ok, chainIdHex: undefined })[0], /expected 8453/);
  assert.match(factoryProblems({ ...ok, codeHex: '0x' })[0], /no contract/);
  assert.match(factoryProblems({ ...ok, implementationHex: `0x${'0'.repeat(63)}1` })[0], /implementation/);
  assert.match(factoryProblems({ ...ok, implementationHex: '0x' })[0], /implementation/);
  assert.equal(factoryProblems({ ...ok, chainIdHex: '0x1', codeHex: '0x' }).length, 2);
});

test('origins: exact matches only', () => {
  const o = parseOrigins('https://rougechain.io, https://www.rougechain.io ,javascript:alert(1),https://evil.io/path');
  assert.deepEqual([...o], ['https://rougechain.io', 'https://www.rougechain.io']);
  assert.equal(o.has('https://rougechain.io.evil.com'), false);
});
