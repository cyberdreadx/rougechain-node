// Netlify edge function: link previews for NFT collection pages.
//
// rougechain.io is a single-page app, so every /nfts/<collection> link used to carry the site's
// generic title and image: crawlers (X, Discord, Telegram, …) do not run the page's JavaScript.
// For those paths this reads the collection from the node's public API and puts its name,
// description and artwork into the page's preview tags. People get the same page as before; only
// the <head> text differs.
//
// It can only make the preview better, never break the page: any problem (API slow or down,
// unknown collection, no name) returns the normal page untouched, and `onError: "bypass"` does
// the same if this function itself fails.
import { apiBaseForHost, collectionIdFromPath, withCollectionHead } from "../lib/nft-head.js";

const API_TIMEOUT_MS = 2500;

export default async function nftOg(request, context) {
  const response = await context.next();
  try {
    if (request.method !== "GET" || response.status !== 200) return response;
    const url = new URL(request.url);
    const id = collectionIdFromPath(url.pathname);
    if (!id) return response;
    if (!(response.headers.get("content-type") || "").includes("text/html")) return response;

    const api = await fetch(`${apiBaseForHost(url.hostname)}/nft/collection/${encodeURIComponent(id)}`, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(API_TIMEOUT_MS),
    });
    if (!api.ok) return response;
    const collection = await api.json();
    if (!collection || typeof collection !== "object" || collection.error) return response;

    const html = await response.clone().text();
    const out = withCollectionHead(html, collection, `${url.origin}${url.pathname}`);
    if (out === html) return response;
    const headers = new Headers(response.headers);
    headers.delete("content-length");
    headers.delete("etag");
    // A collection's name or artwork can change; let previews follow within minutes.
    headers.set("cache-control", "public, max-age=0, s-maxage=300");
    return new Response(out, { status: response.status, headers });
  } catch {
    return response;
  }
}

export const config = { path: "/nfts/*", onError: "bypass" };
