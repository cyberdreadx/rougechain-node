// node --test netlify/lib/nft-head.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { apiBaseForHost, collectionIdFromPath, previewImage, withCollectionHead } from "./nft-head.js";
import nftOg, { config } from "../edge-functions/nft-og.js";

const SHELL = fs.readFileSync(new URL("../../apps/site-next/index.html", import.meta.url), "utf8");
const QTEK = { collection_id: "col:df255dbddd5a257e:QTEKNFT", name: "QTEK — Unknown", symbol: "QTEKNFT", description: "First tek on mainnet ", image: "https://example-gateway.test/ipfs/QmArt", minted: 1 };
const tag = (html, key) => (new RegExp(`<(?:meta|link)\\s+[^>]*(?:property|name|rel)="${key}"[^>]*(?:content|href)="([^"]*)"`, "i").exec(html) || [])[1];

test("only /nfts/<id> is a collection page", () => {
  assert.equal(collectionIdFromPath("/nfts/col:df255dbddd5a257e:QTEKNFT"), "col:df255dbddd5a257e:QTEKNFT");
  assert.equal(collectionIdFromPath("/nfts/col%3Adf255dbddd5a257e%3AQTEKNFT/"), "col:df255dbddd5a257e:QTEKNFT");
  for (const p of ["/nfts", "/nfts/", "/nfts/a/b", "/token/XRGE", "/nfts/%E0%A4%A", "/nfts/a b", "/nfts/<script>", `/nfts/${"a".repeat(129)}`]) assert.equal(collectionIdFromPath(p), null, p);
});

test("testnet hosts read the testnet node, everything else mainnet", () => {
  assert.equal(apiBaseForHost("rougechain.io"), "https://api.rougechain.io/api");
  assert.equal(apiBaseForHost("explorer.rougechain.io"), "https://api.rougechain.io/api");
  assert.equal(apiBaseForHost("deploy-preview-12--rougechain.netlify.app"), "https://api.rougechain.io/api");
  assert.equal(apiBaseForHost("testnet.rougechain.io"), "https://testnet.rougechain.io/api");
});

test("an image is used only if a crawler can fetch it over https", () => {
  assert.equal(previewImage("https://a.test/x.png"), "https://a.test/x.png");
  assert.equal(previewImage("ipfs://QmArt/1.png"), "https://ipfs.io/ipfs/QmArt/1.png");
  assert.equal(previewImage("ipfs://ipfs/QmArt"), "https://ipfs.io/ipfs/QmArt");
  for (const bad of [null, "", "None", "http://a.test/x.png", "data:image/png;base64,AAAA", "javascript:alert(1)", "https://user:pw@a.test/x.png", "//a.test/x.png", `https://a.test/${"x".repeat(2100)}`]) assert.equal(previewImage(bad), null, String(bad).slice(0, 30));
});

test("the collection's name, description, address and artwork replace the site's generic tags", () => {
  const h = withCollectionHead(SHELL, QTEK, "https://rougechain.io/nfts/col:df255dbddd5a257e:QTEKNFT");
  assert.match(h, /<title>QTEK — Unknown \(QTEKNFT\) — NFT collection on RougeChain<\/title>/);
  for (const k of ["og:title", "twitter:title", "og:image:alt"]) assert.equal(tag(h, k), "QTEK — Unknown (QTEKNFT) — NFT collection on RougeChain", k);
  for (const k of ["description", "og:description", "twitter:description"]) assert.equal(tag(h, k), "First tek on mainnet", k);
  for (const k of ["canonical", "og:url"]) assert.equal(tag(h, k), "https://rougechain.io/nfts/col:df255dbddd5a257e:QTEKNFT", k);
  for (const k of ["og:image", "twitter:image"]) assert.equal(tag(h, k), "https://example-gateway.test/ipfs/QmArt", k);
  assert.equal(tag(h, "og:image:width"), undefined, "the site card's size no longer applies");
  assert.equal(tag(h, "twitter:card"), "summary_large_image");
  // nothing else in the page changed
  assert.equal(h.slice(h.indexOf("</head>")), SHELL.slice(SHELL.indexOf("</head>")));
});

test("a collection without artwork keeps the site image; one without a name changes nothing", () => {
  const h = withCollectionHead(SHELL, { name: "Loot", symbol: "LOOT", image: null, description: null, minted: 0 }, "https://testnet.rougechain.io/nfts/col:1:LOOT");
  assert.equal(tag(h, "og:image"), tag(SHELL, "og:image"));
  assert.equal(tag(h, "og:image:width"), "1200");
  assert.equal(tag(h, "og:title"), "Loot — NFT collection on RougeChain Testnet");
  assert.equal(tag(h, "og:description"), "NFT collection on RougeChain Testnet, a post-quantum Layer 1.");
  assert.equal(withCollectionHead(SHELL, { name: "  ", image: "https://a.test/x.png" }, "https://rougechain.io/nfts/x"), SHELL);
  assert.equal(withCollectionHead(SHELL, null, "https://rougechain.io/nfts/x"), SHELL);
});

test("text written by the collection's creator cannot add markup or break out of a tag", () => {
  const evil = { name: `"><script>alert(1)</script>$1$&`, symbol: "X", description: `</title><img src=x onerror=alert(1)> "quoted" & more\n\u0000 ${"long ".repeat(100)}`, image: `https://a.test/x.png"><script>alert(2)</script>` };
  const h = withCollectionHead(SHELL, evil, "https://rougechain.io/nfts/x");
  assert.equal((h.match(/<script/gi) || []).length, (SHELL.match(/<script/gi) || []).length);
  assert.equal((h.match(/<img/gi) || []).length, (SHELL.match(/<img/gi) || []).length);
  assert.ok(!/onerror=alert\(1\)>/.test(h.replace(/content="[^"]*"/g, "")), "markup only ever inside an attribute value");
  assert.ok(tag(h, "og:title").startsWith("&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;$1$&amp;"));
  assert.ok(tag(h, "og:description").length <= 200 * 6);
  assert.ok(!tag(h, "og:image").includes('"') && !tag(h, "og:image").includes("<"));
});

// ── the edge function itself, with the page and the node API stubbed ──
const page = () => new Response(SHELL, { status: 200, headers: { "content-type": "text/html; charset=utf-8", etag: '"abc"', "content-length": String(SHELL.length) } });
async function run(path, api, { method = "GET", next = page } = {}) {
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (u) => { calls.push(String(u)); return api(); };
  try {
    const res = await nftOg(new Request(`https://rougechain.io${path}`, { method }), { next: async () => next() });
    return { res, body: await res.text(), calls };
  } finally { globalThis.fetch = realFetch; }
}
const json = (o, status = 200) => () => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });

test("edge: a collection page gets its own preview, read from the mainnet API", async () => {
  const { res, body, calls } = await run("/nfts/col:df255dbddd5a257e:QTEKNFT", json(QTEK));
  assert.deepEqual(calls, ["https://api.rougechain.io/api/nft/collection/col%3Adf255dbddd5a257e%3AQTEKNFT"]);
  assert.equal(res.status, 200);
  assert.equal(tag(body, "og:image"), "https://example-gateway.test/ipfs/QmArt");
  assert.equal(res.headers.get("etag"), null);
  assert.equal(res.headers.get("content-length"), null);
  assert.match(res.headers.get("content-type"), /text\/html/);
});

test("edge: anything unusual serves the normal page untouched", async () => {
  const same = async (p) => { const r = await p; assert.equal(r.body, SHELL); return r; };
  assert.deepEqual((await same(run("/nfts", json(QTEK)))).calls, [], "the list page asks nothing");
  assert.deepEqual((await same(run("/nfts/a/b", json(QTEK)))).calls, []);
  await same(run("/nfts/col:x:Y", json({ error: "Collection not found" }, 404)));
  await same(run("/nfts/col:x:Y", json({ error: "Collection not found" })));
  await same(run("/nfts/col:x:Y", () => new Response("<html>bad gateway</html>", { status: 502 })));
  await same(run("/nfts/col:x:Y", () => new Response("not json", { status: 200 })));
  await same(run("/nfts/col:x:Y", () => { throw new Error("network down"); }));
  await same(run("/nfts/col:x:Y", () => { throw new DOMException("timed out", "TimeoutError"); }));
  await same(run("/nfts/col:x:Y", json([1, 2])));
  assert.deepEqual((await same(run("/nfts/col:x:Y", json(QTEK), { method: "POST" }))).calls, []);
  const notHtml = await run("/nfts/col:x:Y", json(QTEK), { next: () => new Response("{}", { status: 200, headers: { "content-type": "application/json" } }) });
  assert.equal(notHtml.body, "{}");
  const notFound = await run("/nfts/col:x:Y", json(QTEK), { next: () => new Response("gone", { status: 404, headers: { "content-type": "text/html" } }) });
  assert.equal(notFound.body, "gone"); assert.deepEqual(notFound.calls, []);
});

test("edge: bound to /nfts/* and set to fall through on its own failure", () => {
  assert.deepEqual(config, { path: "/nfts/*", onError: "bypass" });
});
