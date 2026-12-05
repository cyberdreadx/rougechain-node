import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, appendFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRegistry } from './registry.mjs';

const tmp = () => mkdtempSync(join(tmpdir(), 'onramp-reg-'));
const lines = (file) => readFileSync(file, 'utf8').trim().split('\n').filter(Boolean);

test('registry: dedupes, persists, reloads, pages and caps', () => {
  const dir = tmp();
  const file = join(dir, 'deposits.jsonl');
  try {
    let clock = 1000;
    const r = createRegistry({ file, maxEntries: 3, now: () => clock });
    assert.equal(r.add('0xa', 'pk1', '0xr1'), true);
    assert.equal(r.add('0xa', 'pk1', '0xr1'), true); // same address, moments later: no second line
    assert.equal(r.add('0xb', 'pk2', '0xr2'), true);
    assert.equal(r.size(), 2);
    assert.equal(r.total(), 2);
    assert.equal(lines(file).length, 2);
    assert.deepEqual(r.since(1), [{ t: 1000, address: '0xb', recipient: 'pk2', refundTo: '0xr2' }]);
    assert.deepEqual(r.since(5), []);

    appendFileSync(file, '{"torn": '); // a crash mid-write must not break the reload
    const again = createRegistry({ file, maxEntries: 3, now: () => clock });
    assert.equal(again.size(), 2);
    assert.equal(again.has('0xa') && again.has('0xb'), true);
    assert.equal(lines(file).length, 2); // the torn line was dropped by the rewrite
    assert.equal(again.add('0xc', 'pk3', '0xr3'), true);
    assert.equal(again.add('0xd', 'pk4', '0xr4'), false); // full: refuse, never drop silently
    assert.equal(again.add('0xa', 'pk1', '0xr1'), true); // a known address is still accepted when full
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('registry: a returning buyer refreshes the entry and reaches the feed again', () => {
  const dir = tmp();
  const file = join(dir, 'deposits.jsonl');
  try {
    let clock = 0;
    const r = createRegistry({ file, refreshMs: 600_000, now: () => clock });
    r.add('0xa', 'pk1', '0xr1');
    clock = 599_999;
    r.add('0xa', 'pk1', '0xr1');
    assert.equal(r.total(), 1); // too soon: no new feed entry (bounds growth under repeated requests)
    clock = 86_400_000;
    r.add('0xa', 'pk1', '0xr1');
    assert.equal(r.size(), 1);
    assert.equal(r.total(), 2);
    assert.deepEqual(r.since(1), [{ t: 86_400_000, address: '0xa', recipient: 'pk1', refundTo: '0xr1' }]);
    // Reload keeps the latest time and compacts to one line per address.
    const again = createRegistry({ file, now: () => clock });
    assert.equal(again.size(), 1);
    assert.equal(again.since(0)[0].t, 86_400_000);
    assert.equal(lines(file).length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('registry: entries older than the watch window are dropped on load, freeing room', () => {
  const dir = tmp();
  const file = join(dir, 'deposits.jsonl');
  try {
    let clock = 0;
    const r = createRegistry({ file, maxEntries: 2, maxAgeMs: 1000, now: () => clock });
    r.add('0xold', 'pk1', '0xr1');
    clock = 900;
    r.add('0xnew', 'pk2', '0xr2');
    assert.equal(r.add('0xthird', 'pk3', '0xr3'), false);
    clock = 1500;
    const again = createRegistry({ file, maxEntries: 2, maxAgeMs: 1000, now: () => clock });
    assert.equal(again.has('0xold'), false);
    assert.equal(again.has('0xnew'), true);
    assert.equal(again.add('0xthird', 'pk3', '0xr3'), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('registry: works in memory with no file', () => {
  const r = createRegistry({ file: null });
  assert.equal(r.add('0xa', 'pk', '0xr'), true);
  assert.equal(r.size(), 1);
});
