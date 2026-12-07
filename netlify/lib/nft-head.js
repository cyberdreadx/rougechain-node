// Link-preview tags for an NFT collection page (/nfts/<collectionId>). Pure functions, shared by
// the edge function (Deno) and its tests (Node). No network, no globals.
//
// Everything a collection carries is written by whoever created it, so: text is HTML-escaped and
// length-limited, and an image is used only if it is a plain https URL (ipfs:// is mapped to a
// public gateway). Nothing from the collection is ever put into the page except inside an
// attribute value or the <title> text.

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const clean = (s, max) => {
  const t = String(s ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
};

/** `/nfts/<id>` → the collection id, or null for any other path (the list page, deeper paths). */
export function collectionIdFromPath(pathname) {
  const m = /^\/nfts\/([^/]+)\/?$/.exec(pathname);
  if (!m) return null;
  let id;
  try { id = decodeURIComponent(m[1]); } catch { return null; }
  // Collection ids look like "col:<16 hex>:<SYMBOL>"; allow that alphabet only.
  return /^[A-Za-z0-9:_.-]{1,128}$/.test(id) ? id : null;
}

/** The node API for the site being served: the testnet hosts read testnet, everything else mainnet. */
export function apiBaseForHost(hostname) {
  return /(^|\.)testnet\d*\./.test(hostname) ? "https://testnet.rougechain.io/api" : "https://api.rougechain.io/api";
}

/** An image a crawler can fetch: https only (ipfs:// goes through a public gateway), else null. */
export function previewImage(image) {
  let s = String(image ?? "").trim();
  if (!s) return null;
  if (/^ipfs:\/\//i.test(s)) s = `https://ipfs.io/ipfs/${s.slice(7).replace(/^ipfs\//i, "")}`;
  if (s.length > 2048) return null;
  let u;
  try { u = new URL(s); } catch { return null; }
  if (u.protocol !== "https:" || u.username || u.password) return null;
  return u.href;
}

/** Replace the value attribute of the first tag whose `keyAttr` is `keyVal` (either attribute order). */
function setTag(html, tag, keyAttr, keyVal, valAttr, value) {
  const fill = (_m, a, b) => `${a}${value}${b}`;
  const a = new RegExp(`(<${tag}\\s+[^>]*${keyAttr}="${keyVal}"[^>]*${valAttr}=")[^"]*(")`, "i");
  if (a.test(html)) return html.replace(a, fill);
  const b = new RegExp(`(<${tag}\\s+[^>]*${valAttr}=")[^"]*("[^>]*${keyAttr}="${keyVal}")`, "i");
  if (b.test(html)) return html.replace(b, fill);
  return html; // a tag the shell does not have is left out, never invented
}
const dropTag = (html, keyAttr, keyVal) => html.replace(new RegExp(`\\s*<meta\\s+[^>]*${keyAttr}="${keyVal}"[^>]*>`, "i"), "");

/**
 * The page shell with this collection's title, description, address and (when it has a usable one)
 * image in the description / canonical / OpenGraph / Twitter tags. Returns the shell unchanged if
 * the collection has no name.
 */
export function withCollectionHead(html, collection, pageUrl) {
  const name = clean(collection?.name, 80);
  if (!name) return html;
  const symbol = clean(collection?.symbol, 24);
  const brand = /\/\/testnet/.test(pageUrl) ? "RougeChain Testnet" : "RougeChain";
  const title = esc(`${name}${symbol && symbol.toUpperCase() !== name.toUpperCase() ? ` (${symbol})` : ""} — NFT collection on ${brand}`);
  const rawDesc = clean(collection?.description, 200);
  const minted = Number(collection?.minted);
  const fallback = `NFT collection on ${brand}, a post-quantum Layer 1.${Number.isFinite(minted) && minted > 0 ? ` ${minted} minted.` : ""}`;
  const desc = esc(rawDesc || fallback);
  const url = esc(pageUrl);

  let h = html.replace(/<title>[\s\S]*?<\/title>/i, () => `<title>${title}</title>`);
  h = setTag(h, "meta", "name", "description", "content", desc);
  h = setTag(h, "link", "rel", "canonical", "href", url);
  h = setTag(h, "meta", "property", "og:title", "content", title);
  h = setTag(h, "meta", "property", "og:description", "content", desc);
  h = setTag(h, "meta", "property", "og:url", "content", url);
  h = setTag(h, "meta", "property", "og:image:alt", "content", title);
  h = setTag(h, "meta", "name", "twitter:title", "content", title);
  h = setTag(h, "meta", "name", "twitter:description", "content", desc);
  h = setTag(h, "meta", "name", "twitter:url", "content", url);
  h = setTag(h, "meta", "name", "twitter:image:alt", "content", title);

  const img = previewImage(collection?.image);
  if (img) {
    h = setTag(h, "meta", "property", "og:image", "content", esc(img));
    h = setTag(h, "meta", "name", "twitter:image", "content", esc(img));
    // The shell states the size of the site's own 1200x630 card; the artwork's size is unknown.
    h = dropTag(h, "property", "og:image:width");
    h = dropTag(h, "property", "og:image:height");
  }
  return h;
}
