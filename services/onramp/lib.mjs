// Pure helpers for the on-ramp session service. No I/O here, so everything is unit-testable.
import { createPrivateKey, sign, randomBytes } from 'node:crypto';
import net from 'node:net';

export const CDP_HOST = 'api.developer.coinbase.com';
export const TOKEN_PATH = '/onramp/v1/token';
export const PAY_URL = 'https://pay.coinbase.com/buy/select-asset';

/** Purchase bounds in whole US dollars. Coinbase's card minimum is about $5. */
export const MIN_USD = 5;
export const MAX_USD = 2500;

const ED25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');
const b64u = (b) => Buffer.from(b).toString('base64url');

/** Parse the stored key file ({"id","secret"}); the secret is base64 of seed(32) || public(32). */
export function parseKeyFile(text) {
  let j;
  try {
    j = JSON.parse(text);
  } catch {
    throw new Error('key file is not JSON');
  }
  if (typeof j?.id !== 'string' || typeof j?.secret !== 'string' || !j.id || !j.secret) throw new Error('key file needs "id" and "secret"');
  const raw = Buffer.from(j.secret, 'base64');
  if (raw.length !== 64) throw new Error('key secret must decode to 64 bytes (Ed25519)');
  const key = createPrivateKey({ key: Buffer.concat([ED25519_PKCS8_PREFIX, raw.subarray(0, 32)]), format: 'der', type: 'pkcs8' });
  return { id: j.id, key };
}

/** Bearer JWT for one CDP REST call (valid 2 minutes, bound to method + host + path). */
export function buildJwt({ id, key }, method, path, nowSec = Math.floor(Date.now() / 1000), nonce = randomBytes(16).toString('hex')) {
  const head = { alg: 'EdDSA', typ: 'JWT', kid: id, nonce };
  const body = { iss: 'cdp', sub: id, aud: ['cdp_service'], nbf: nowSec, exp: nowSec + 120, uri: `${method} ${CDP_HOST}${path}` };
  const data = `${b64u(JSON.stringify(head))}.${b64u(JSON.stringify(body))}`;
  return `${data}.${b64u(sign(null, Buffer.from(data), key))}`;
}

/** A 20-byte hex EVM address, any case. The zero address is refused (funds sent there are lost). */
export function parseEvmAddress(v) {
  if (typeof v !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(v)) return null;
  if (/^0x0{40}$/.test(v)) return null;
  return v.toLowerCase();
}

/** Whole or 2-decimal dollar amount within [MIN_USD, MAX_USD]; undefined input = no preset. */
export function parseUsd(v) {
  if (v === undefined || v === null || v === '') return { ok: true, value: null };
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^\d{1,5}(\.\d{1,2})?$/.test(v) ? Number(v) : NaN;
  if (!Number.isFinite(n) || n < MIN_USD || n > MAX_USD) return { ok: false };
  return { ok: true, value: Math.round(n * 100) / 100 };
}

function isPrivateV4(ip) {
  const [a, b] = ip.split('.').map(Number);
  return a === 10 || a === 127 || a === 0 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
}

/**
 * The buyer's address as set by OUR proxy (nginx sets X-Real-IP from the socket; a client cannot
 * forge it because the service only listens on loopback). Returns null for anything that is not
 * a public address, so a mis-proxied request fails closed instead of sending Coinbase a wrong IP.
 */
export function clientIp(headers) {
  const v = String(headers['x-real-ip'] ?? '').trim();
  const fam = net.isIP(v);
  if (fam === 4) return isPrivateV4(v) ? null : v;
  if (fam === 6) {
    const l = v.toLowerCase();
    if (l === '::1' || l === '::' || l.startsWith('fe80:') || l.startsWith('fc') || l.startsWith('fd')) return null;
    const mapped = l.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPrivateV4(mapped[1]) ? null : mapped[1];
    return v;
  }
  return null;
}

/**
 * Rate-limit key for a client address. One IPv6 customer normally holds a whole /64, so the key
 * is the first four groups; keying on the full address would let one host use 2^64 identities.
 */
export function rateKey(ip) {
  if (net.isIP(ip) !== 6) return ip;
  const [head, tail = ''] = ip.toLowerCase().split('::');
  const h = head ? head.split(':') : [];
  const t = tail ? tail.split(':') : [];
  const groups = ip.includes('::') ? [...h, ...new Array(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t] : h;
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':')}::/64`;
}

/**
 * Checks, from JSON-RPC answers, that `factory` really is a DepositForwarderFactory on the
 * expected chain. Deposit addresses are only handed out after this passes: an address derived
 * from a wrong factory value would be one that no contract can ever exist at.
 */
export function factoryProblems({ chainIdHex, expectedChainId, codeHex, implementationHex, expectedImplementation }) {
  const out = [];
  if (typeof chainIdHex !== 'string' || Number.parseInt(chainIdHex, 16) !== expectedChainId) out.push(`RPC chain is ${chainIdHex}, expected ${expectedChainId}`);
  if (typeof codeHex !== 'string' || codeHex.length <= 2) out.push('no contract at the factory address');
  const impl = typeof implementationHex === 'string' && implementationHex.length === 66 ? `0x${implementationHex.slice(26).toLowerCase()}` : null;
  if (impl !== expectedImplementation.toLowerCase()) out.push(`factory implementation() is ${impl}, derived ${expectedImplementation}`);
  return out;
}

/** Body of the Coinbase session-token request: USDC on Base to the buyer's own address, nothing else. */
export function tokenRequest(address, ip) {
  return { addresses: [{ address, blockchains: ['base'] }], assets: ['USDC'], clientIp: ip };
}

/** The Coinbase-hosted page for this session. The token is single-use and expires in 5 minutes. */
export function payUrl(token, usd) {
  const u = new URL(PAY_URL);
  u.searchParams.set('sessionToken', token);
  u.searchParams.set('defaultAsset', 'USDC');
  u.searchParams.set('defaultNetwork', 'base');
  if (usd !== null && usd !== undefined) {
    u.searchParams.set('presetFiatAmount', String(usd));
    u.searchParams.set('fiatCurrency', 'USD');
  }
  return u.toString();
}

/** Fixed-window limiter: at most `max` hits per key per `windowMs`, plus a global cap. Bounded memory. */
export function createLimiter({ max, windowMs, globalMax, maxKeys = 20000 }) {
  let windowStart = 0;
  let total = 0;
  const hits = new Map();
  return function allow(key, now = Date.now()) {
    if (now - windowStart >= windowMs) {
      windowStart = now;
      total = 0;
      hits.clear();
    }
    if (total >= globalMax) return false;
    const n = hits.get(key) ?? 0;
    if (n >= max) return false;
    if (!hits.has(key) && hits.size >= maxKeys) return false;
    hits.set(key, n + 1);
    total += 1;
    return true;
  };
}

/** Exact-match origin allowlist from a comma-separated list. */
export function parseOrigins(csv) {
  return new Set(String(csv ?? '').split(',').map((s) => s.trim()).filter((s) => /^https?:\/\/[^/\s]+$/.test(s)));
}
