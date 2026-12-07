//! Canonical state root over the balance ledger (Phase 2, P2-1).
//!
//! Commits the entire balance set — native XRGE, token, and LP balances — to a
//! single SHA-256 digest. The encoding is **order-independent** (keys are sorted,
//! so nondeterministic `HashMap` iteration can't affect the result) and
//! **float-free** (values are fixed 16-byte big-endian `u128`), so any two honest
//! nodes holding the same balances compute the *same* root.
//!
//! This is the thing that makes a ledger divergence **detectable**: the root will
//! go into the block header and be re-checked on import (later P2 tasks). This
//! module is the pure function only — it is wired into nothing yet.
//!
//! ## Encoding (fixed and explicit — deliberately not serde/JSON)
//! serde_json map output has no guaranteed key order or byte-stability across
//! versions, which would be a fork hazard for a consensus commitment. Instead we
//! hash an explicit stream:
//! - three sections in a fixed order (native, token, LP), each opened with a
//!   distinct domain tag so bytes can't be reinterpreted across sections;
//! - within a section, entries are emitted in **sorted key order**;
//! - every variable-length field is **length-prefixed** (u64 big-endian length
//!   then bytes), so no key content — even one containing a separator byte — can
//!   ever be confused with a field boundary;
//! - each value is a fixed 16-byte big-endian `u128`;
//! - **zero-value entries are skipped**, so a drained-to-zero account and a
//!   removed account yield the same root.

use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap};

/// Domain-separation tags: one per section, so a native entry and a token entry
/// with coincidentally-equal bytes can never collide.
const TAG_NATIVE: &[u8] = b"rougechain.stateroot.v1.native";
const TAG_TOKEN: &[u8] = b"rougechain.stateroot.v1.token";
const TAG_LP: &[u8] = b"rougechain.stateroot.v1.lp";

/// Hash one length-prefixed byte field.
#[inline]
fn field(hasher: &mut Sha256, bytes: &[u8]) {
    hasher.update((bytes.len() as u64).to_be_bytes());
    hasher.update(bytes);
}

/// Compute the canonical state root over the three balance maps.
///
/// `native`: pubkey → quanta. `token` / `lp`: (user, symbol-or-pool) → base units.
/// Returns a lowercase hex SHA-256 digest.
#[allow(dead_code)] // wired into consensus in later P2 tasks
pub fn compute_state_root(
    native: &HashMap<String, u128>,
    token: &HashMap<(String, String), u128>,
    lp: &HashMap<(String, String), u128>,
) -> String {
    let mut hasher = Sha256::new();

    // Section 1 — native XRGE balances, keyed by pubkey. Sorted, zero-skipped.
    hasher.update(TAG_NATIVE);
    let native_sorted: BTreeMap<&String, u128> =
        native.iter().filter(|(_, &v)| v != 0).map(|(k, &v)| (k, v)).collect();
    for (k, v) in native_sorted {
        field(&mut hasher, k.as_bytes());
        hasher.update(v.to_be_bytes());
    }

    // Section 2 — token balances, keyed by (user, token symbol).
    hasher.update(TAG_TOKEN);
    for ((a, b), v) in sorted_pairs(token) {
        field(&mut hasher, a.as_bytes());
        field(&mut hasher, b.as_bytes());
        hasher.update(v.to_be_bytes());
    }

    // Section 3 — LP balances, keyed by (user, pool id).
    hasher.update(TAG_LP);
    for ((a, b), v) in sorted_pairs(lp) {
        field(&mut hasher, a.as_bytes());
        field(&mut hasher, b.as_bytes());
        hasher.update(v.to_be_bytes());
    }

    hex::encode(hasher.finalize())
}

/// Sort a `(String, String)`-keyed map by its tuple key, dropping zero values.
/// `BTreeMap` orders by `(a, b)` lexicographically — fully deterministic.
fn sorted_pairs(m: &HashMap<(String, String), u128>) -> BTreeMap<(&String, &String), u128> {
    m.iter()
        .filter(|(_, &v)| v != 0)
        .map(|((a, b), &v)| ((a, b), v))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn native(pairs: &[(&str, u128)]) -> HashMap<String, u128> {
        pairs.iter().map(|(k, v)| (k.to_string(), *v)).collect()
    }
    fn pairs(items: &[(&str, &str, u128)]) -> HashMap<(String, String), u128> {
        items.iter().map(|(a, b, v)| ((a.to_string(), b.to_string()), *v)).collect()
    }

    #[test]
    fn empty_state_is_stable() {
        let e = HashMap::new();
        let p = HashMap::new();
        let r1 = compute_state_root(&e, &p, &p);
        let r2 = compute_state_root(&e, &p, &p);
        assert_eq!(r1, r2, "empty state root is deterministic");
        assert_eq!(r1.len(), 64, "sha-256 hex");
    }

    #[test]
    fn root_is_independent_of_insertion_order() {
        // Same logical balances, opposite insertion order → identical root.
        let mut a = HashMap::new();
        a.insert("alice".to_string(), 100u128);
        a.insert("bob".to_string(), 200u128);
        a.insert("carol".to_string(), 300u128);

        let mut b = HashMap::new();
        b.insert("carol".to_string(), 300u128);
        b.insert("bob".to_string(), 200u128);
        b.insert("alice".to_string(), 100u128);

        let empty = HashMap::new();
        assert_eq!(
            compute_state_root(&a, &empty, &empty),
            compute_state_root(&b, &empty, &empty),
            "sorting must make iteration order irrelevant"
        );
    }

    #[test]
    fn zero_balances_do_not_affect_the_root() {
        let empty = HashMap::new();
        let with_zero = native(&[("alice", 100), ("ghost", 0)]);
        let without = native(&[("alice", 100)]);
        assert_eq!(
            compute_state_root(&with_zero, &empty, &empty),
            compute_state_root(&without, &empty, &empty),
            "a zero-balance account is indistinguishable from an absent one"
        );
    }

    #[test]
    fn changing_any_balance_changes_the_root() {
        let empty = HashMap::new();
        let base = native(&[("alice", 100), ("bob", 200)]);
        let bumped = native(&[("alice", 101), ("bob", 200)]); // +1 quanta
        assert_ne!(
            compute_state_root(&base, &empty, &empty),
            compute_state_root(&bumped, &empty, &empty),
            "a one-quanta difference must change the root"
        );
    }

    #[test]
    fn sections_are_domain_separated() {
        // The same (key, value) as a native balance vs a token balance must not
        // produce the same root — otherwise money could be forged across ledgers.
        let empty_native = HashMap::new();
        let empty_pair = HashMap::new();
        let as_native = native(&[("alice", 500)]);
        let as_token = pairs(&[("alice", "XRGE", 500)]);
        assert_ne!(
            compute_state_root(&as_native, &empty_pair, &empty_pair),
            compute_state_root(&empty_native, &as_token, &empty_pair),
            "native and token sections must not collide"
        );
    }

    #[test]
    fn length_prefix_prevents_key_boundary_ambiguity() {
        // Without length-prefixing, ("ab","c") and ("a","bc") could hash equal.
        // They must not.
        let empty_native: HashMap<String, u128> = HashMap::new();
        let empty_pair: HashMap<(String, String), u128> = HashMap::new();
        let l = pairs(&[("ab", "c", 1)]);
        let r = pairs(&[("a", "bc", 1)]);
        assert_ne!(
            compute_state_root(&empty_native, &l, &empty_pair),
            compute_state_root(&empty_native, &r, &empty_pair),
            "field boundaries must be unambiguous"
        );
    }

    #[test]
    fn full_ledger_known_vector() {
        // Regression guard: pins the exact root for a fixed small ledger. If this
        // changes, the on-chain commitment format changed — a consensus break.
        let n = native(&[("alice", 69_900_000_000), ("bob", 30_000_000_000)]);
        let t = pairs(&[("alice", "QUSDC", 1_000_000)]);
        let l = pairs(&[("alice", "QTOK-XRGE", 141_421)]);
        let root = compute_state_root(&n, &t, &l);
        assert_eq!(root, KNOWN_VECTOR, "canonical root format must not drift");
    }

    // Filled in from the first green run of the relational tests above.
    const KNOWN_VECTOR: &str =
        "fcec1f34d515c7bd2b64b1757c511b60b2212b418a0b16e26d6247f3e7ed4ea5";
}

const TAG_V2: &[u8] = b"rougechain.stateroot.v2";
const TAG_NFT_COLLECTIONS: &[u8] = b"rougechain.stateroot.v2.nft_collections";
const TAG_NFT_TOKENS: &[u8] = b"rougechain.stateroot.v2.nft_tokens";
const TAG_CONTRACT_CODE: &[u8] = b"rougechain.stateroot.v2.contract_code";
const TAG_CONTRACT_STATE: &[u8] = b"rougechain.stateroot.v2.contract_state";

/// GAME_READY 2 state root: the balance root plus NFT ownership/minting and contract code and
/// storage, so every node must agree on them too. Inputs are already in sorted key order
/// (sled iteration); the encoding is explicit and length-prefixed like the balance sections.
pub fn extend_state_root_v2(
    balance_root: &str,
    collections: &[crate::nft_store::NftCollection],
    tokens: &[crate::nft_store::NftToken],
    contract_code: &[(Vec<u8>, [u8; 32])],
    contract_state: &[(Vec<u8>, Vec<u8>)],
) -> String {
    let mut h = Sha256::new();
    h.update(TAG_V2);
    field(&mut h, balance_root.as_bytes());

    h.update(TAG_NFT_COLLECTIONS);
    for c in collections {
        field(&mut h, c.collection_id.as_bytes());
        field(&mut h, c.creator.as_bytes());
        h.update(c.minted.to_be_bytes());
        h.update(c.max_supply.unwrap_or(u64::MAX).to_be_bytes());
        h.update([c.frozen as u8]);
    }
    h.update(TAG_NFT_TOKENS);
    for t in tokens {
        field(&mut h, t.collection_id.as_bytes());
        h.update(t.token_id.to_be_bytes());
        field(&mut h, t.owner.as_bytes());
        h.update([t.locked as u8]);
    }
    h.update(TAG_CONTRACT_CODE);
    for (addr, code_hash) in contract_code {
        field(&mut h, addr);
        h.update(code_hash);
    }
    h.update(TAG_CONTRACT_STATE);
    for (k, v) in contract_state {
        field(&mut h, k);
        field(&mut h, v);
    }
    hex::encode(h.finalize())
}

const TAG_TOKEN_MINT: &[u8] = b"rougechain.stateroot.token_mint.v1";

/// One mintable token's consensus mint ledger (TOKEN_MINTING).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TokenMintEntry {
    pub symbol: String,
    pub creator: String,
    pub initial_supply: u64,
    pub max_supply: Option<u64>,
    pub total_minted: u64,
    pub enabled_height: u64,
}

/// TOKEN_MINTING state root: the root so far plus the mint ledger of every token created mintable
/// by a block (creator, initial supply, cap, minted so far, creation height), so every node must
/// agree on who may still mint how much. Explicit, length-prefixed, sorted by symbol; integers only.
/// Callers apply it only when at least one such token exists, so the root is unchanged until the
/// first mintable token is created.
pub fn extend_state_root_token_mint(root: &str, entries: &[TokenMintEntry]) -> String {
    let mut sorted: Vec<&TokenMintEntry> = entries.iter().collect();
    sorted.sort_by(|a, b| a.symbol.as_bytes().cmp(b.symbol.as_bytes()));
    let mut h = Sha256::new();
    h.update(TAG_TOKEN_MINT);
    field(&mut h, root.as_bytes());
    h.update((sorted.len() as u64).to_be_bytes());
    for e in sorted {
        field(&mut h, e.symbol.as_bytes());
        field(&mut h, e.creator.as_bytes());
        h.update(e.initial_supply.to_be_bytes());
        match e.max_supply {
            Some(m) => { h.update([1u8]); h.update(m.to_be_bytes()); }
            None => h.update([0u8]),
        }
        h.update(e.total_minted.to_be_bytes());
        h.update(e.enabled_height.to_be_bytes());
    }
    hex::encode(h.finalize())
}

const TAG_LOCKED_EDITIONS: &[u8] = b"rougechain.stateroot.locked_editions.v1";

/// One locked-edition collection's art commitment (LOCKED_EDITION).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LockedEditionEntry {
    pub collection_id: String,
    /// sha256 (hex) of the collection's image.
    pub art_hash: String,
    /// The collection's `art_attributes` as JSON text, when set.
    pub art_attributes_json: Option<String>,
}

/// LOCKED_EDITION state root: the root so far plus, for every locked collection, the hash of its
/// image and its attributes, so every node must agree on the art each copy carries. Explicit,
/// length-prefixed, sorted by collection id. Callers apply it only when at least one locked
/// collection exists, so the root is unchanged until the first one is created.
pub fn extend_state_root_locked_editions(root: &str, entries: &[LockedEditionEntry]) -> String {
    let mut sorted: Vec<&LockedEditionEntry> = entries.iter().collect();
    sorted.sort_by(|a, b| a.collection_id.as_bytes().cmp(b.collection_id.as_bytes()));
    let mut h = Sha256::new();
    h.update(TAG_LOCKED_EDITIONS);
    field(&mut h, root.as_bytes());
    h.update((sorted.len() as u64).to_be_bytes());
    for e in sorted {
        field(&mut h, e.collection_id.as_bytes());
        field(&mut h, e.art_hash.as_bytes());
        match &e.art_attributes_json {
            Some(a) => { h.update([1u8]); field(&mut h, a.as_bytes()); }
            None => h.update([0u8]),
        }
    }
    hex::encode(h.finalize())
}

#[cfg(test)]
mod locked_edition_root_tests {
    use super::*;

    fn e(id: &str, hash: &str, attrs: Option<&str>) -> LockedEditionEntry {
        LockedEditionEntry { collection_id: id.into(), art_hash: hash.into(), art_attributes_json: attrs.map(String::from) }
    }

    #[test]
    fn commits_every_field_and_ignores_input_order() {
        let a = extend_state_root_locked_editions("r", &[e("col:a:X", "h1", None), e("col:b:Y", "h2", Some("{}"))]);
        assert_eq!(a, extend_state_root_locked_editions("r", &[e("col:b:Y", "h2", Some("{}")), e("col:a:X", "h1", None)]));
        assert_ne!(a, extend_state_root_locked_editions("r2", &[e("col:a:X", "h1", None), e("col:b:Y", "h2", Some("{}"))]));
        assert_ne!(a, extend_state_root_locked_editions("r", &[e("col:a:X", "h9", None), e("col:b:Y", "h2", Some("{}"))]));
        assert_ne!(a, extend_state_root_locked_editions("r", &[e("col:a:X", "h1", Some("")), e("col:b:Y", "h2", Some("{}"))]));
        assert_ne!(a, extend_state_root_locked_editions("r", &[e("col:a:X", "h1", None), e("col:b:Y", "h2", Some("[]"))]));
        assert_ne!(a, extend_state_root_locked_editions("r", &[e("col:a:X", "h1", None)]));
        assert_ne!(a, extend_state_root_locked_editions("r", &[e("col:a:Z", "h1", None), e("col:b:Y", "h2", Some("{}"))]));
    }
}

#[cfg(test)]
mod token_mint_root_tests {
    use super::*;

    fn e(sym: &str, minted: u64, max: Option<u64>) -> TokenMintEntry {
        TokenMintEntry { symbol: sym.into(), creator: "c".into(), initial_supply: 10, max_supply: max, total_minted: minted, enabled_height: 5 }
    }

    #[test]
    fn order_independent_and_sensitive_to_every_field() {
        let a = extend_state_root_token_mint("r", &[e("A", 1, None), e("B", 2, Some(20))]);
        assert_eq!(a, extend_state_root_token_mint("r", &[e("B", 2, Some(20)), e("A", 1, None)]));
        assert_ne!(a, extend_state_root_token_mint("r2", &[e("A", 1, None), e("B", 2, Some(20))]));
        assert_ne!(a, extend_state_root_token_mint("r", &[e("A", 2, None), e("B", 2, Some(20))]));
        assert_ne!(a, extend_state_root_token_mint("r", &[e("A", 1, Some(0)), e("B", 2, Some(20))]));
        assert_ne!(a, extend_state_root_token_mint("r", &[e("A", 1, None)]));
        let mut c = e("A", 1, None); c.creator = "d".into();
        assert_ne!(a, extend_state_root_token_mint("r", &[c, e("B", 2, Some(20))]));
    }
}
