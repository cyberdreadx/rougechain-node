// On-ramp session service: turns "this buyer wants USDC on Base at this address" into a single-use
// Coinbase Onramp page URL. It never handles money, cards or user accounts — Coinbase does.
//
// Listens on loopback only; nginx proxies POST /api/onramp/session to it and sets X-Real-IP.
// The Coinbase key is read once at start from systemd's credentials directory (root-only source).
import http from 'node:http';
import dns from 'node:dns';
import net from 'node:net';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CDP_HOST, TOKEN_PATH, buildJwt, clientIp, createLimiter, factoryProblems, parseEvmAddress, parseKeyFile, parseOrigins, parseUsd, payUrl, rateKey, tokenRequest } from './lib.mjs';
import { depositAddress, factoryRef, parseRecipient } from './deposit-address.mjs';
import { createRegistry } from './registry.mjs';

// The key's IP allowlist holds this server's IPv4 address; never reach Coinbase over IPv6.
dns.setDefaultResultOrder('ipv4first');
net.setDefaultAutoSelectFamily(false);

const PORT = Number(process.env.ONRAMP_PORT ?? 5310);
const ORIGINS = parseOrigins(process.env.ONRAMP_ALLOWED_ORIGINS ?? 'https://rougechain.io,https://www.rougechain.io');
const KEY_FILE = process.env.ONRAMP_KEY_FILE ?? join(process.env.CREDENTIALS_DIRECTORY ?? '', 'cdp-key');
const MAX_BODY = 8192; // a recipient public key is 3904 hex characters

// Deposit-address mode: set ONRAMP_FACTORY to the deployed DepositForwarderFactory.
// Unset = the service only supports delivery to the buyer's own Base address.
const FACTORY = parseEvmAddress(process.env.ONRAMP_FACTORY);
const REF = FACTORY ? factoryRef(FACTORY) : null;
const IMPLEMENTATION = REF?.implementation ?? null;
const BASE_RPC = process.env.ONRAMP_BASE_RPC ?? 'https://mainnet.base.org';
const CHAIN_ID = Number(process.env.ONRAMP_CHAIN_ID ?? 8453);
// Deposit addresses are handed out only once the factory has been confirmed on-chain.
let DEPOSITS = null;

async function rpc(method, params) {
  const r = await fetch(BASE_RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(10_000) });
  return (await r.json())?.result;
}

async function verifyFactory() {
  if (!REF || DEPOSITS) return;
  try {
    const [chainIdHex, codeHex, implementationHex] = await Promise.all([
      rpc('eth_chainId', []),
      rpc('eth_getCode', [REF.factory, 'latest']),
      rpc('eth_call', [{ to: REF.factory, data: '0x5c60da1b' }, 'latest']), // implementation()
    ]);
    const problems = factoryProblems({ chainIdHex, expectedChainId: CHAIN_ID, codeHex, implementationHex, expectedImplementation: REF.implementation });
    if (problems.length) return console.error(`onramp: deposit addresses stay OFF: ${problems.join('; ')}`);
    DEPOSITS = REF;
    console.log(`onramp: factory ${REF.factory} confirmed on chain ${CHAIN_ID}; deposit addresses ON`);
  } catch (e) {
    console.error(`onramp: could not check the factory yet (${e.message}); deposit addresses stay OFF`);
  }
}
const registry = createRegistry({ file: process.env.STATE_DIRECTORY ? join(process.env.STATE_DIRECTORY, 'deposits.jsonl') : (process.env.ONRAMP_REGISTRY_FILE ?? null) });

let cdpKey;
try {
  cdpKey = parseKeyFile(readFileSync(KEY_FILE, 'utf8'));
} catch (e) {
  console.error(`onramp: cannot load key (${e.message})`); // message only: never the file content
  process.exit(1);
}

// Per buyer address and per IP: 6 sessions / 10 min. Whole service: 300 / 10 min.
const perIp = createLimiter({ max: 6, windowMs: 600_000, globalMax: 300 });
const perAddress = createLimiter({ max: 6, windowMs: 600_000, globalMax: 300 });

function send(res, status, body, origin) {
  const headers = { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };
  if (origin) {
    headers['access-control-allow-origin'] = origin;
    headers.vary = 'Origin';
  }
  res.writeHead(status, headers);
  res.end(JSON.stringify(body));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new Error('too large'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function createSession(address, ip) {
  const r = await fetch(`https://${CDP_HOST}${TOKEN_PATH}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${buildJwt(cdpKey, 'POST', TOKEN_PATH)}`, 'content-type': 'application/json' },
    body: JSON.stringify(tokenRequest(address, ip)),
    signal: AbortSignal.timeout(10_000),
  });
  if (!r.ok) throw new Error(`coinbase ${r.status}`);
  const j = await r.json();
  if (typeof j?.token !== 'string' || !j.token) throw new Error('coinbase: no token');
  return j.token;
}

const server = http.createServer((req, res) => {
  // One bad request (or a full disk) must never take the service down.
  handle(req, res).catch((e) => {
    console.error(`onramp: request failed (${e.message})`);
    if (!res.headersSent) send(res, 500, { error: 'internal' }, null);
    else res.destroy();
  });
});

async function handle(req, res) {
  const origin = ORIGINS.has(req.headers.origin ?? '') ? req.headers.origin : null;
  const path = (req.url ?? '').split('?')[0];

  if (req.method === 'GET' && path === '/api/onramp/health') return send(res, 200, { ok: true, depositAddresses: !!DEPOSITS }, origin);
  // Loopback-only feed for the sweeper. nginx never proxies this path, and a proxied request
  // always carries X-Real-IP, so its presence means the call did not come from this machine.
  if (req.method === 'GET' && path === '/internal/deposits') {
    if (req.headers['x-real-ip'] !== undefined || req.headers.origin !== undefined) return send(res, 404, { error: 'not_found' }, null);
    const from = Number(new URL(req.url, 'http://x').searchParams.get('from') ?? 0);
    if (!Number.isSafeInteger(from) || from < 0) return send(res, 400, { error: 'from' }, null);
    return send(res, 200, { total: registry.total(), factory: FACTORY, implementation: IMPLEMENTATION, verified: !!DEPOSITS, entries: registry.since(from).slice(0, 200) }, null);
  }
  if (path !== '/api/onramp/session') return send(res, 404, { error: 'not_found' }, origin);

  if (req.method === 'OPTIONS') {
    if (!origin) return send(res, 403, { error: 'origin' }, null);
    res.writeHead(204, { 'access-control-allow-origin': origin, 'access-control-allow-methods': 'POST', 'access-control-allow-headers': 'content-type', 'access-control-max-age': '600', vary: 'Origin' });
    return res.end();
  }
  if (req.method !== 'POST') return send(res, 405, { error: 'method' }, origin);
  // Browsers always send Origin on a cross-site POST; anything else is not our buy page.
  if (!origin) return send(res, 403, { error: 'origin' }, null);
  if (!String(req.headers['content-type'] ?? '').startsWith('application/json')) return send(res, 415, { error: 'content_type' }, origin);

  const ip = clientIp(req.headers);
  if (!ip) return send(res, 400, { error: 'client_ip' }, origin);

  let body;
  try {
    body = JSON.parse(await readBody(req));
  } catch {
    return send(res, 400, { error: 'body' }, origin);
  }
  const usd = parseUsd(body?.amountUsd);
  if (!usd.ok) return send(res, 400, { error: 'amount' }, origin);

  // Two request shapes:
  //   { recipient, refundTo }  deposit-address mode: USDC goes to the buyer's personal deposit
  //                            address and is swept into the bridge for `recipient`;
  //   { address }              direct mode: USDC goes to the buyer's own Base address.
  let address;
  let deposit = null;
  if (body?.recipient !== undefined || body?.refundTo !== undefined) {
    if (!DEPOSITS) return send(res, 503, { error: 'deposit_addresses_off' }, origin);
    const recipient = parseRecipient(body.recipient);
    const refundTo = parseEvmAddress(body.refundTo);
    if (!recipient) return send(res, 400, { error: 'recipient' }, origin);
    if (!refundTo) return send(res, 400, { error: 'refund_to' }, origin);
    address = depositAddress(DEPOSITS, recipient, refundTo);
    deposit = { recipient, refundTo };
  } else {
    address = parseEvmAddress(body?.address);
    if (!address) return send(res, 400, { error: 'address' }, origin);
  }

  if (!perIp(rateKey(ip)) || !perAddress(address)) return send(res, 429, { error: 'rate_limited' }, origin);
  // Record the address BEFORE the buyer can pay to it, so the sweeper always knows about it.
  if (deposit && !registry.add(address, deposit.recipient, deposit.refundTo)) return send(res, 503, { error: 'busy' }, origin);

  try {
    const token = await createSession(address, ip);
    return send(res, 200, deposit ? { url: payUrl(token, usd.value), depositAddress: address, factory: FACTORY, implementation: IMPLEMENTATION } : { url: payUrl(token, usd.value) }, origin);
  } catch (e) {
    console.error(`onramp: session failed (${e.message})`);
    return send(res, 502, { error: 'provider' }, origin);
  }
}

server.requestTimeout = 15_000;
server.headersTimeout = 10_000;
server.listen(PORT, '127.0.0.1', () => console.log(`onramp: listening on 127.0.0.1:${PORT}, origins: ${[...ORIGINS].join(', ')}, factory: ${FACTORY ?? 'none (direct mode only)'}, ${registry.size()} deposit addresses known`));
if (REF) {
  void verifyFactory();
  setInterval(() => void verifyFactory(), 60_000).unref();
}
