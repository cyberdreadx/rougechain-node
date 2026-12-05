// The deposit addresses this service has handed out, so the sweeper knows where to look.
// JSON lines on disk, one entry per address in memory. Losing the file loses no funds: every
// deposit address can still be swept, or refunded by its refund address. It is still kept private
// (mode 0600, loopback-only feed), because it pairs public keys with refund addresses.
import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';

const DAY_MS = 86_400_000;

export function createRegistry({ file, maxEntries = 10_000, maxAgeMs = 30 * DAY_MS, refreshMs = 600_000, now = () => Date.now() }) {
  const byAddress = new Map();
  // Every hand-out, in order: a new address, or a known address being used again. The sweeper
  // reads this as a feed; a repeat tells it to watch that address closely again.
  const events = [];

  if (file && existsSync(file)) {
    let lines = 0;
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      if (!line) continue;
      lines += 1;
      try {
        const e = JSON.parse(line);
        if (typeof e.address !== 'string' || typeof e.recipient !== 'string' || typeof e.refundTo !== 'string' || typeof e.t !== 'number') continue;
        const known = byAddress.get(e.address);
        if (known) known.t = Math.max(known.t, e.t);
        else byAddress.set(e.address, { t: e.t, address: e.address, recipient: e.recipient, refundTo: e.refundTo });
      } catch {
        // a torn line after a crash is skipped; the address is re-added on the next request
      }
    }
    // Forget addresses older than the sweeper's watch window, then rewrite the file compactly.
    for (const [a, e] of byAddress) if (now() - e.t > maxAgeMs) byAddress.delete(a);
    if (lines !== byAddress.size) {
      writeFileSync(`${file}.tmp`, [...byAddress.values()].map((e) => `${JSON.stringify(e)}\n`).join(''), { mode: 0o600 });
      renameSync(`${file}.tmp`, file);
    }
    events.push(...byAddress.values());
  }

  const persist = (e) => {
    if (file) appendFileSync(file, `${JSON.stringify(e)}\n`, { mode: 0o600 });
  };

  return {
    /** Distinct addresses known. */
    size: () => byAddress.size,
    /** Length of the feed (the sweeper's cursor runs over this). */
    total: () => events.length,
    has: (address) => byAddress.has(address),
    /** Record a hand-out. Returns false when the registry is full (the caller refuses the request). */
    add(address, recipient, refundTo) {
      const known = byAddress.get(address);
      if (known) {
        // Used again: refresh its time so the sweeper watches it closely, at most once per refreshMs.
        if (now() - known.t >= refreshMs) {
          known.t = now();
          persist(known);
          events.push(known);
        }
        return true;
      }
      if (byAddress.size >= maxEntries) return false;
      const e = { t: now(), address, recipient, refundTo };
      persist(e);
      byAddress.set(address, e);
      events.push(e);
      return true;
    },
    since: (from) => events.slice(Math.max(0, from)).map((e) => ({ ...e })),
  };
}
