// Signed payloads must match what the node derives (core/daemon/src/v2_binding.rs). Run after
// `npm run build`: `npm test`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { RougeChain, Wallet, verifyTransaction } from "../dist/index.js";

const binding = readFileSync(new URL("../../core/daemon/src/v2_binding.rs", import.meta.url), "utf8");
const arm = (from, to) => binding.slice(binding.indexOf(from), binding.indexOf(to));

function capture() {
  const posts = [];
  const fn = async (url, init) => {
    if (url.endsWith("/health")) return new Response(JSON.stringify({ status: "ok", chain_id: "rougechain-mainnet-1", height: 1 }), { status: 200 });
    posts.push({ url, body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ success: true }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  return { posts, rc: new RougeChain("http://node/api", { fetch: fn }) };
}

const wallet = Wallet.generate();
const ATTRS = [{ rarity: "rare" }, [{ trait_type: "color", value: "red" }]];

test("nft.batchMint signs per-NFT attributes as `attributes` (the field the node reads)", async () => {
  assert.match(arm('"nft_batch_mint" =>', '"nft_transfer" =>'), /p\.get\("attributes"\)/);
  for (const params of [{ attributes: ATTRS }, { batchAttributes: ATTRS }]) {
    const { posts, rc } = capture();
    await rc.nft.batchMint(wallet, { collectionId: "col:abc:SYM", names: ["A", "B"], uris: ["u1", "u2"], ...params });
    assert.equal(posts.length, 1);
    assert.match(posts[0].url, /\/v2\/nft\/batch-mint$/);
    const tx = posts[0].body;
    assert.deepEqual(tx.payload.attributes, ATTRS);
    assert.equal("batchAttributes" in tx.payload, false);
    assert.equal(tx.payload.fee, 10);
    assert.equal(verifyTransaction(tx), true);
  }
});

test("createToken's default fee is the fee the node charges for create_token", async () => {
  // The arm is either `=> (TxPayload {…}, 100.0),` or a block `=> { …; (TxPayload {…}, 100.0) }`.
  const m = /\},\s*([0-9]+(?:\.[0-9]+)?)\)\s*,?\s*\}?\s*$/.exec(arm('"create_token" =>', '"mint_tokens" =>').trim());
  assert.ok(m, "create_token fee not found in v2_binding.rs");
  const { posts, rc } = capture();
  await rc.createToken(wallet, { name: "Name", symbol: "SYM", totalSupply: 1000 });
  assert.equal(posts[0].body.payload.fee, Number(m[1]));
  assert.equal(posts[0].body.payload.fee, 100);
});

const ART = "data:image/svg+xml;base64,PHN2Zy8+";

test("nft.createCollection signs a locked edition with the keys the node reads", async () => {
  const create = arm('"nft_create_collection" =>', '"nft_mint" =>');
  assert.match(binding, /p\.get\("lockedArt"\)/);
  assert.match(binding, /p\.get\("artAttributes"\)/);
  assert.match(create, /derive_locked_art_fields/);
  const { posts, rc } = capture();
  await rc.nft.createCollection(wallet, { symbol: "ED", name: "Edition", lockedArt: true, image: ART, maxSupply: 100, mintPrice: 2, artAttributes: { artist: "A" } });
  const tx = posts[0].body;
  assert.match(posts[0].url, /\/v2\/nft\/collection\/create$/);
  assert.equal(tx.payload.lockedArt, true);
  assert.deepEqual(tx.payload.artAttributes, { artist: "A" });
  assert.equal(tx.payload.image, ART);
  assert.equal(tx.payload.maxSupply, 100);
  assert.equal(verifyTransaction(tx), true);
});

test("an ordinary createCollection signs no locked-edition keys", async () => {
  const { posts, rc } = capture();
  await rc.nft.createCollection(wallet, { symbol: "PL", name: "Plain", image: "https://example.com/a.png" });
  assert.equal("lockedArt" in posts[0].body.payload, false);
  assert.equal("artAttributes" in posts[0].body.payload, false);
  const again = capture();
  await again.rc.nft.createCollection(wallet, { symbol: "PL", name: "Plain", lockedArt: false });
  assert.equal("lockedArt" in again.posts[0].body.payload, false);
});

test("a locked edition is checked before signing", async () => {
  const { posts, rc } = capture();
  const base = { symbol: "ED", name: "Edition", lockedArt: true, image: ART, maxSupply: 10 };
  const bad = [
    [{ ...base, image: undefined }, /on-chain image/],
    [{ ...base, image: "https://example.com/a.png" }, /on-chain image/],
    [{ ...base, image: "ipfs://bafyexample" }, /on-chain image/],
    [{ ...base, image: "data:image/png;base64," + "A".repeat(32 * 1024) }, /at most 32768 bytes/],
    [{ ...base, maxSupply: undefined }, /max supply/],
    [{ ...base, maxSupply: 0 }, /max supply/],
    [{ ...base, artAttributes: { x: "y".repeat(4096) } }, /artAttributes must be at most/],
    [{ symbol: "PL", name: "Plain", artAttributes: { a: 1 } }, /requires lockedArt/],
  ];
  for (const [params, why] of bad) {
    await assert.rejects(() => rc.nft.createCollection(wallet, params), why);
  }
  assert.equal(posts.length, 0, "nothing was sent");
});

test("nft.mint into a locked edition needs only the collection id", async () => {
  const { posts, rc } = capture();
  await rc.nft.mint(wallet, { collectionId: "col:abc:ED" });
  const tx = posts[0].body;
  assert.equal(tx.payload.collectionId, "col:abc:ED");
  assert.equal(tx.payload.name, "");
  assert.equal("metadataUri" in tx.payload, false);
  assert.equal(tx.payload.fee, 5);
  assert.equal(verifyTransaction(tx), true);
});
