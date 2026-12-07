use serde::{Deserialize, Serialize};
use sled::Db;
use std::path::Path;
use std::sync::Arc;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NftCollection {
    pub collection_id: String,
    pub symbol: String,
    pub name: String,
    pub creator: String,
    pub description: Option<String>,
    pub image: Option<String>,
    pub max_supply: Option<u64>,
    pub minted: u64,
    pub royalty_bps: u16,
    pub royalty_recipient: String,
    pub frozen: bool,
    pub created_at: u64,
    #[serde(default)]
    pub public_mint: bool,
    #[serde(default)]
    pub mint_price: Option<f64>,
    #[serde(default)]
    pub token_gate_symbol: Option<String>,
    #[serde(default)]
    pub token_gate_amount: Option<f64>,
    #[serde(default)]
    pub discount_pct: Option<u32>,
    /// LOCKED_EDITION: every token of this collection is a copy of `image` with
    /// `art_attributes`, named "<name> #<token_id>"; a minter cannot supply other art.
    #[serde(default)]
    pub locked_art: bool,
    #[serde(default)]
    pub art_attributes: Option<serde_json::Value>,
    /// sha256 (hex) of `image`, set when the collection is created locked.
    #[serde(default)]
    pub art_hash: Option<String>,
}

impl NftCollection {
    pub fn make_collection_id(creator: &str, symbol: &str) -> String {
        let short = if creator.len() >= 16 {
            crate::textutil::short(creator, 16)
        } else {
            creator
        };
        format!("col:{}:{}", short, symbol.to_uppercase())
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NftToken {
    pub collection_id: String,
    pub token_id: u64,
    pub owner: String,
    pub creator: String,
    pub name: String,
    pub metadata_uri: Option<String>,
    pub attributes: Option<serde_json::Value>,
    pub locked: bool,
    pub minted_at: u64,
    pub transferred_at: u64,
    /// LOCKED_EDITION: a copy of a locked collection. Its `metadata_uri` and `attributes` are
    /// the collection's `image` and `art_attributes`; they are kept once, on the collection,
    /// and filled in when the token is read (see `NftStore::fill_edition`).
    #[serde(default, skip_serializing_if = "is_false")]
    pub edition: bool,
}

fn is_false(b: &bool) -> bool { !*b }

impl NftToken {
    pub fn make_key(collection_id: &str, token_id: u64) -> String {
        format!("{}:{}", collection_id, token_id)
    }
}

/// A locked collection's `(image, art_attributes)`.
type EditionArt = (Option<String>, Option<serde_json::Value>);

#[derive(Clone)]
pub struct NftStore {
    collections_db: Arc<Db>,
    tokens_db: Arc<Db>,
}

impl NftStore {
    pub fn new(data_dir: &Path) -> Result<Self, String> {
        let col_path = data_dir.join("nft-collections-db");
        let tok_path = data_dir.join("nft-tokens-db");
        let collections_db =
            sled::open(col_path).map_err(|e| format!("Failed to open NFT collections DB: {}", e))?;
        let tokens_db =
            sled::open(tok_path).map_err(|e| format!("Failed to open NFT tokens DB: {}", e))?;
        Ok(Self {
            collections_db: Arc::new(collections_db),
            tokens_db: Arc::new(tokens_db),
        })
    }

    /// Every sled tree this store writes to (rollback snapshot/restore).
    pub fn trees(&self) -> Vec<&sled::Tree> {
        vec![&**self.collections_db, &**self.tokens_db]
    }

    /// For the GAME_READY 2 state root: collections and tokens in sled (sorted) key order,
    /// reduced to the fields that decide ownership and minting.
    pub fn commitment_entries(&self) -> Result<(Vec<NftCollection>, Vec<NftToken>), String> {
        let mut cols = Vec::new();
        for item in self.collections_db.iter() {
            let (_, v) = item.map_err(|e| e.to_string())?;
            cols.push(serde_json::from_slice(&v).map_err(|e| format!("collection: {}", e))?);
        }
        let mut toks = Vec::new();
        for item in self.tokens_db.iter() {
            let (_, v) = item.map_err(|e| e.to_string())?;
            toks.push(serde_json::from_slice(&v).map_err(|e| format!("nft token: {}", e))?);
        }
        Ok((cols, toks))
    }

    // ── Collections ──

    pub fn save_collection(&self, col: &NftCollection) -> Result<(), String> {
        let value =
            serde_json::to_vec(col).map_err(|e| format!("Failed to serialize collection: {}", e))?;
        self.collections_db
            .insert(col.collection_id.as_bytes(), value)
            .map_err(|e| format!("Failed to save collection: {}", e))?;
        self.collections_db
            .flush()
            .map_err(|e| format!("Failed to flush: {}", e))?;
        Ok(())
    }

    pub fn get_collection(&self, collection_id: &str) -> Result<Option<NftCollection>, String> {
        match self.collections_db.get(collection_id.as_bytes()) {
            Ok(Some(value)) => {
                let col: NftCollection = serde_json::from_slice(&value)
                    .map_err(|e| format!("Failed to deserialize collection: {}", e))?;
                Ok(Some(col))
            }
            Ok(None) => Ok(None),
            Err(e) => Err(format!("Failed to get collection: {}", e)),
        }
    }

    pub fn list_collections(&self) -> Result<Vec<NftCollection>, String> {
        let mut collections = Vec::new();
        for item in self.collections_db.iter() {
            match item {
                Ok((_, value)) => {
                    if let Ok(col) = serde_json::from_slice::<NftCollection>(&value) {
                        collections.push(col);
                    }
                }
                Err(e) => return Err(format!("Failed to iterate collections: {}", e)),
            }
        }
        Ok(collections)
    }

    pub fn clear_all_collections(&self) -> Result<(), String> {
        self.collections_db
            .clear()
            .map_err(|e| format!("Failed to clear collections: {}", e))?;
        self.collections_db
            .flush()
            .map_err(|e| format!("Failed to flush: {}", e))?;
        Ok(())
    }

    // ── Tokens ──

    /// LOCKED_EDITION: give an edition token the art of its collection. The art is stored once,
    /// on the collection, so a 32 KiB image is not written again for every copy.
    fn fill_edition(&self, token: &mut NftToken, cache: &mut std::collections::HashMap<String, Option<EditionArt>>) -> Result<(), String> {
        if !token.edition {
            return Ok(());
        }
        if !cache.contains_key(&token.collection_id) {
            let art = self.get_collection(&token.collection_id)?.filter(|c| c.locked_art).map(|c| (c.image, c.art_attributes));
            cache.insert(token.collection_id.clone(), art);
        }
        if let Some(Some((image, attributes))) = cache.get(&token.collection_id) {
            token.metadata_uri = image.clone();
            token.attributes = attributes.clone();
        }
        Ok(())
    }

    /// The locked collections, in sled (sorted) key order, for the LOCKED_EDITION state root.
    pub fn locked_collections(&self) -> Result<Vec<NftCollection>, String> {
        let mut out = Vec::new();
        for item in self.collections_db.iter() {
            let (_, v) = item.map_err(|e| e.to_string())?;
            let c: NftCollection = serde_json::from_slice(&v).map_err(|e| format!("collection: {}", e))?;
            if c.locked_art {
                out.push(c);
            }
        }
        Ok(out)
    }

    pub fn save_token(&self, token: &NftToken) -> Result<(), String> {
        let key = NftToken::make_key(&token.collection_id, token.token_id);
        // An edition's art lives on its collection (see `fill_edition`); never store a copy.
        let stripped;
        let token = if token.edition && (token.metadata_uri.is_some() || token.attributes.is_some()) {
            stripped = NftToken { metadata_uri: None, attributes: None, ..token.clone() };
            &stripped
        } else {
            token
        };
        let value =
            serde_json::to_vec(token).map_err(|e| format!("Failed to serialize NFT: {}", e))?;
        self.tokens_db
            .insert(key.as_bytes(), value)
            .map_err(|e| format!("Failed to save NFT: {}", e))?;
        self.tokens_db
            .flush()
            .map_err(|e| format!("Failed to flush: {}", e))?;
        Ok(())
    }

    pub fn get_token(
        &self,
        collection_id: &str,
        token_id: u64,
    ) -> Result<Option<NftToken>, String> {
        let key = NftToken::make_key(collection_id, token_id);
        match self.tokens_db.get(key.as_bytes()) {
            Ok(Some(value)) => {
                let mut token: NftToken = serde_json::from_slice(&value)
                    .map_err(|e| format!("Failed to deserialize NFT: {}", e))?;
                self.fill_edition(&mut token, &mut Default::default())?;
                Ok(Some(token))
            }
            Ok(None) => Ok(None),
            Err(e) => Err(format!("Failed to get NFT: {}", e)),
        }
    }

    /// The token as stored, without an edition's art filled in: for callers that only need the
    /// owner and lock state (contract host functions).
    pub fn get_token_without_art(&self, collection_id: &str, token_id: u64) -> Result<Option<NftToken>, String> {
        let key = NftToken::make_key(collection_id, token_id);
        match self.tokens_db.get(key.as_bytes()) {
            Ok(Some(value)) => serde_json::from_slice(&value).map(Some).map_err(|e| format!("Failed to deserialize NFT: {}", e)),
            Ok(None) => Ok(None),
            Err(e) => Err(format!("Failed to get NFT: {}", e)),
        }
    }

    pub fn delete_token(&self, collection_id: &str, token_id: u64) -> Result<(), String> {
        let key = NftToken::make_key(collection_id, token_id);
        self.tokens_db
            .remove(key.as_bytes())
            .map_err(|e| format!("Failed to delete NFT: {}", e))?;
        self.tokens_db
            .flush()
            .map_err(|e| format!("Failed to flush: {}", e))?;
        Ok(())
    }

    pub fn get_tokens_by_collection(
        &self,
        collection_id: &str,
        limit: usize,
        offset: usize,
    ) -> Result<(Vec<NftToken>, usize), String> {
        let prefix = format!("{}:", collection_id);
        let mut tokens = Vec::new();
        for item in self.tokens_db.scan_prefix(prefix.as_bytes()) {
            match item {
                Ok((_, value)) => {
                    if let Ok(token) = serde_json::from_slice::<NftToken>(&value) {
                        tokens.push(token);
                    }
                }
                Err(e) => return Err(format!("Failed to iterate NFTs: {}", e)),
            }
        }
        let total = tokens.len();
        let mut paginated: Vec<NftToken> = tokens.into_iter().skip(offset).take(limit).collect();
        let mut cache = Default::default();
        for t in paginated.iter_mut() {
            self.fill_edition(t, &mut cache)?;
        }
        Ok((paginated, total))
    }

    pub fn get_tokens_by_owner(&self, owner: &str) -> Result<Vec<NftToken>, String> {
        let mut tokens = Vec::new();
        for item in self.tokens_db.iter() {
            match item {
                Ok((_, value)) => {
                    if let Ok(token) = serde_json::from_slice::<NftToken>(&value) {
                        if token.owner == owner {
                            tokens.push(token);
                        }
                    }
                }
                Err(e) => return Err(format!("Failed to iterate NFTs: {}", e)),
            }
        }
        let mut cache = Default::default();
        for t in tokens.iter_mut() {
            self.fill_edition(t, &mut cache)?;
        }
        Ok(tokens)
    }

    pub fn clear_all_tokens(&self) -> Result<(), String> {
        self.tokens_db
            .clear()
            .map_err(|e| format!("Failed to clear tokens: {}", e))?;
        self.tokens_db
            .flush()
            .map_err(|e| format!("Failed to flush: {}", e))?;
        Ok(())
    }

    pub fn clear_all(&self) -> Result<(), String> {
        self.clear_all_collections()?;
        self.clear_all_tokens()?;
        Ok(())
    }
}
