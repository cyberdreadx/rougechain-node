use std::path::Path;
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SocialComment {
    pub id: String,
    pub track_id: String,
    pub wallet_pubkey: String,
    pub body: String,
    pub timestamp: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SocialPost {
    pub id: String,
    pub author_pubkey: String,
    pub body: String,
    pub reply_to_id: Option<String>,
    pub created_at: String,
}

/// A signed request, kept exactly as it was verified so anyone can check it again.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SignedRecord {
    /// The JSON text whose UTF-8 bytes were signed (ML-DSA-65). Never re-serialize it.
    pub payload: String,
    pub signature: String,
    pub public_key: String,
    /// The signer's `timestamp` (ms).
    pub signed_at: i64,
}

/// Who signed a post, and when.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum PostProof {
    /// The request that created the post.
    Original(SignedRecord),
    /// The author signed the finished post afterwards (posts from before proofs were kept).
    /// The payload lists `{ id, hash }` for every post signed together; see [`post_hash`].
    Later(SignedRecord),
}

/// How a proof is stored: posts signed together share one record.
#[derive(Serialize, Deserialize)]
enum StoredProof {
    Original(SignedRecord),
    Batch(String),
}

/// What an author signs for an existing post: sha256 (hex) over its id, time, parent and body,
/// joined by newlines. The body comes last, so its own newlines are unambiguous.
pub fn post_hash(post: &SocialPost) -> String {
    let text = format!(
        "rougechain-post-v1\n{}\n{}\n{}\n{}",
        post.id,
        post.created_at,
        post.reply_to_id.as_deref().unwrap_or(""),
        post.body
    );
    hex::encode(Sha256::digest(text.as_bytes()))
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct TrackStats {
    pub plays: u64,
    pub likes: u64,
    pub comment_count: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct ArtistStats {
    pub followers: u64,
    pub following: u64,
}

#[derive(Clone)]
pub struct SocialStore {
    db: Arc<sled::Db>,
}

impl SocialStore {
    pub fn new(data_dir: impl AsRef<Path>) -> Result<Self, String> {
        let db_path = data_dir.as_ref().join("social-db");
        let db = sled::open(&db_path)
            .map_err(|e| format!("Failed to open social DB: {}", e))?;
        Ok(Self { db: Arc::new(db) })
    }

    // ── Tree accessors ──────────────────────────────────────

    fn play_counts_tree(&self) -> Result<sled::Tree, String> {
        self.db.open_tree("social_play_counts").map_err(|e| e.to_string())
    }

    fn likes_tree(&self) -> Result<sled::Tree, String> {
        self.db.open_tree("social_likes").map_err(|e| e.to_string())
    }

    fn like_counts_tree(&self) -> Result<sled::Tree, String> {
        self.db.open_tree("social_like_counts").map_err(|e| e.to_string())
    }

    fn user_likes_tree(&self) -> Result<sled::Tree, String> {
        self.db.open_tree("social_user_likes").map_err(|e| e.to_string())
    }

    fn comments_tree(&self) -> Result<sled::Tree, String> {
        self.db.open_tree("social_comments").map_err(|e| e.to_string())
    }

    fn track_comments_idx_tree(&self) -> Result<sled::Tree, String> {
        self.db.open_tree("social_track_comments_idx").map_err(|e| e.to_string())
    }

    fn comment_counts_tree(&self) -> Result<sled::Tree, String> {
        self.db.open_tree("social_comment_counts").map_err(|e| e.to_string())
    }

    fn followers_tree(&self) -> Result<sled::Tree, String> {
        self.db.open_tree("social_followers").map_err(|e| e.to_string())
    }

    fn follower_counts_tree(&self) -> Result<sled::Tree, String> {
        self.db.open_tree("social_follower_counts").map_err(|e| e.to_string())
    }

    fn following_tree(&self) -> Result<sled::Tree, String> {
        self.db.open_tree("social_following").map_err(|e| e.to_string())
    }

    fn following_counts_tree(&self) -> Result<sled::Tree, String> {
        self.db.open_tree("social_following_counts").map_err(|e| e.to_string())
    }

    // ── Helpers ──────────────────────────────────────────────

    fn read_counter(tree: &sled::Tree, key: &[u8]) -> u64 {
        tree.get(key)
            .ok()
            .flatten()
            .map(|v| {
                let bytes: [u8; 8] = v.as_ref().try_into().unwrap_or([0; 8]);
                u64::from_be_bytes(bytes)
            })
            .unwrap_or(0)
    }

    fn increment_counter(tree: &sled::Tree, key: &[u8]) -> Result<u64, String> {
        let old = Self::read_counter(tree, key);
        let new_val = old.saturating_add(1);
        tree.insert(key, &new_val.to_be_bytes()).map_err(|e| e.to_string())?;
        Ok(new_val)
    }

    fn decrement_counter(tree: &sled::Tree, key: &[u8]) -> Result<u64, String> {
        let old = Self::read_counter(tree, key);
        let new_val = old.saturating_sub(1);
        tree.insert(key, &new_val.to_be_bytes()).map_err(|e| e.to_string())?;
        Ok(new_val)
    }

    // ── Plays ───────────────────────────────────────────────

    pub fn record_play(&self, track_id: &str) -> Result<u64, String> {
        let tree = self.play_counts_tree()?;
        Self::increment_counter(&tree, track_id.as_bytes())
    }

    pub fn get_play_count(&self, track_id: &str) -> Result<u64, String> {
        let tree = self.play_counts_tree()?;
        Ok(Self::read_counter(&tree, track_id.as_bytes()))
    }

    // ── Likes ───────────────────────────────────────────────

    /// Toggle like: returns (liked_now, new_total)
    pub fn toggle_like(&self, track_id: &str, wallet_pubkey: &str) -> Result<(bool, u64), String> {
        let likes = self.likes_tree()?;
        let counts = self.like_counts_tree()?;
        let user_likes = self.user_likes_tree()?;

        let like_key = format!("{}:{}", track_id, wallet_pubkey);
        let user_key = format!("{}:{}", wallet_pubkey, track_id);

        let already_liked = likes.contains_key(like_key.as_bytes()).map_err(|e| e.to_string())?;

        if already_liked {
            likes.remove(like_key.as_bytes()).map_err(|e| e.to_string())?;
            user_likes.remove(user_key.as_bytes()).map_err(|e| e.to_string())?;
            let total = Self::decrement_counter(&counts, track_id.as_bytes())?;
            Ok((false, total))
        } else {
            likes.insert(like_key.as_bytes(), b"1").map_err(|e| e.to_string())?;
            user_likes.insert(user_key.as_bytes(), b"1").map_err(|e| e.to_string())?;
            let total = Self::increment_counter(&counts, track_id.as_bytes())?;
            Ok((true, total))
        }
    }

    pub fn get_like_count(&self, track_id: &str) -> Result<u64, String> {
        let counts = self.like_counts_tree()?;
        Ok(Self::read_counter(&counts, track_id.as_bytes()))
    }

    pub fn is_liked(&self, track_id: &str, wallet_pubkey: &str) -> Result<bool, String> {
        let likes = self.likes_tree()?;
        let key = format!("{}:{}", track_id, wallet_pubkey);
        likes.contains_key(key.as_bytes()).map_err(|e| e.to_string())
    }

    pub fn get_user_likes(&self, wallet_pubkey: &str) -> Result<Vec<String>, String> {
        let user_likes = self.user_likes_tree()?;
        let prefix = format!("{}:", wallet_pubkey);
        let mut track_ids = Vec::new();
        for entry in user_likes.scan_prefix(prefix.as_bytes()) {
            let (k, _) = entry.map_err(|e| e.to_string())?;
            let key_str = String::from_utf8_lossy(&k);
            if let Some(tid) = key_str.strip_prefix(&prefix) {
                track_ids.push(tid.to_string());
            }
        }
        Ok(track_ids)
    }

    /// Wallets that liked a post or track, in key order (stable across pages).
    /// Likes are stored as `"<id>:<wallet>"`, so this is a prefix scan.
    pub fn get_likers(&self, track_id: &str, limit: usize, offset: usize) -> Result<Vec<String>, String> {
        let likes = self.likes_tree()?;
        let prefix = format!("{}:", track_id);
        let mut out = Vec::new();
        for entry in likes.scan_prefix(prefix.as_bytes()).skip(offset).take(limit) {
            let (k, _) = entry.map_err(|e| e.to_string())?;
            let key_str = String::from_utf8_lossy(&k);
            if let Some(wallet) = key_str.strip_prefix(&prefix) {
                out.push(wallet.to_string());
            }
        }
        Ok(out)
    }

    // ── Comments ────────────────────────────────────────────

    pub fn add_comment(
        &self,
        track_id: &str,
        wallet_pubkey: &str,
        body: &str,
    ) -> Result<SocialComment, String> {
        let comment = SocialComment {
            id: Uuid::new_v4().to_string(),
            track_id: track_id.to_string(),
            wallet_pubkey: wallet_pubkey.to_string(),
            body: body.to_string(),
            timestamp: chrono::Utc::now().to_rfc3339(),
        };

        let comments = self.comments_tree()?;
        let idx = self.track_comments_idx_tree()?;
        let counts = self.comment_counts_tree()?;

        let bytes = serde_json::to_vec(&comment).map_err(|e| e.to_string())?;
        comments.insert(comment.id.as_bytes(), bytes.as_slice()).map_err(|e| e.to_string())?;

        let idx_key = format!("{}:{}", track_id, comment.timestamp);
        idx.insert(idx_key.as_bytes(), comment.id.as_bytes()).map_err(|e| e.to_string())?;

        Self::increment_counter(&counts, track_id.as_bytes())?;

        Ok(comment)
    }

    pub fn delete_comment(&self, comment_id: &str, wallet_pubkey: &str) -> Result<(), String> {
        let comments = self.comments_tree()?;
        let idx = self.track_comments_idx_tree()?;
        let counts = self.comment_counts_tree()?;

        let v = comments.get(comment_id.as_bytes()).map_err(|e| e.to_string())?
            .ok_or_else(|| "Comment not found".to_string())?;
        let comment: SocialComment = serde_json::from_slice(&v).map_err(|e| e.to_string())?;

        if comment.wallet_pubkey != wallet_pubkey {
            return Err("Cannot delete another user's comment".to_string());
        }

        let idx_key = format!("{}:{}", comment.track_id, comment.timestamp);
        let _ = idx.remove(idx_key.as_bytes());
        comments.remove(comment_id.as_bytes()).map_err(|e| e.to_string())?;
        Self::decrement_counter(&counts, comment.track_id.as_bytes())?;

        Ok(())
    }

    pub fn get_comments(
        &self,
        track_id: &str,
        limit: usize,
        offset: usize,
    ) -> Result<Vec<SocialComment>, String> {
        let idx = self.track_comments_idx_tree()?;
        let comments = self.comments_tree()?;
        let prefix = format!("{}:", track_id);

        let mut result = Vec::new();
        let mut skipped = 0;

        for entry in idx.scan_prefix(prefix.as_bytes()) {
            let (_, v) = entry.map_err(|e| e.to_string())?;
            let cid = String::from_utf8_lossy(&v);
            if let Some(bytes) = comments.get(cid.as_bytes()).map_err(|e| e.to_string())? {
                if skipped < offset {
                    skipped += 1;
                    continue;
                }
                let c: SocialComment = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
                result.push(c);
                if result.len() >= limit {
                    break;
                }
            }
        }
        Ok(result)
    }

    pub fn get_comment_count(&self, track_id: &str) -> Result<u64, String> {
        let counts = self.comment_counts_tree()?;
        Ok(Self::read_counter(&counts, track_id.as_bytes()))
    }

    // ── Follows ─────────────────────────────────────────────

    /// Toggle follow: returns (following_now, new_follower_count)
    pub fn toggle_follow(
        &self,
        follower_pubkey: &str,
        artist_pubkey: &str,
    ) -> Result<(bool, u64), String> {
        let followers = self.followers_tree()?;
        let follower_counts = self.follower_counts_tree()?;
        let following = self.following_tree()?;
        let following_counts = self.following_counts_tree()?;

        let fol_key = format!("{}:{}", artist_pubkey, follower_pubkey);
        let ing_key = format!("{}:{}", follower_pubkey, artist_pubkey);

        let already = followers.contains_key(fol_key.as_bytes()).map_err(|e| e.to_string())?;

        if already {
            followers.remove(fol_key.as_bytes()).map_err(|e| e.to_string())?;
            following.remove(ing_key.as_bytes()).map_err(|e| e.to_string())?;
            let count = Self::decrement_counter(&follower_counts, artist_pubkey.as_bytes())?;
            Self::decrement_counter(&following_counts, follower_pubkey.as_bytes())?;
            Ok((false, count))
        } else {
            followers.insert(fol_key.as_bytes(), b"1").map_err(|e| e.to_string())?;
            following.insert(ing_key.as_bytes(), b"1").map_err(|e| e.to_string())?;
            let count = Self::increment_counter(&follower_counts, artist_pubkey.as_bytes())?;
            Self::increment_counter(&following_counts, follower_pubkey.as_bytes())?;
            Ok((true, count))
        }
    }

    pub fn get_follower_count(&self, artist_pubkey: &str) -> Result<u64, String> {
        let counts = self.follower_counts_tree()?;
        Ok(Self::read_counter(&counts, artist_pubkey.as_bytes()))
    }

    pub fn get_following_count(&self, user_pubkey: &str) -> Result<u64, String> {
        let counts = self.following_counts_tree()?;
        Ok(Self::read_counter(&counts, user_pubkey.as_bytes()))
    }

    pub fn is_following(&self, follower_pubkey: &str, artist_pubkey: &str) -> Result<bool, String> {
        let followers = self.followers_tree()?;
        let key = format!("{}:{}", artist_pubkey, follower_pubkey);
        followers.contains_key(key.as_bytes()).map_err(|e| e.to_string())
    }

    pub fn get_user_following(&self, user_pubkey: &str) -> Result<Vec<String>, String> {
        let following = self.following_tree()?;
        let prefix = format!("{}:", user_pubkey);
        let mut artists = Vec::new();
        for entry in following.scan_prefix(prefix.as_bytes()) {
            let (k, _) = entry.map_err(|e| e.to_string())?;
            let key_str = String::from_utf8_lossy(&k);
            if let Some(apk) = key_str.strip_prefix(&prefix) {
                artists.push(apk.to_string());
            }
        }
        Ok(artists)
    }

    /// Followers of `artist_pubkey`, paginated. Mirrors get_user_following on the reverse index
    /// (`followers` tree, keyed "{artist}:{follower}"), which toggle_follow already maintains in
    /// lockstep with the follower count — so it can't drift. sled keys sort lexicographically, so
    /// the order is deterministic and `offset` stays stable across pages.
    pub fn get_user_followers(&self, artist_pubkey: &str, limit: usize, offset: usize) -> Result<Vec<String>, String> {
        let followers = self.followers_tree()?;
        let prefix = format!("{}:", artist_pubkey);
        let mut out = Vec::new();
        for entry in followers.scan_prefix(prefix.as_bytes()).skip(offset).take(limit) {
            let (k, _) = entry.map_err(|e| e.to_string())?;
            let key_str = String::from_utf8_lossy(&k);
            if let Some(fpk) = key_str.strip_prefix(&prefix) {
                out.push(fpk.to_string());
            }
        }
        Ok(out)
    }

    // ── Posts ────────────────────────────────────────────────

    fn posts_tree(&self) -> Result<sled::Tree, String> {
        self.db.open_tree("social_posts").map_err(|e| e.to_string())
    }

    /// Author → post index: "pubkey:reverse_timestamp" → post_id
    /// Reverse timestamp (u64::MAX - millis) so lexicographic scan = newest first
    fn user_posts_idx_tree(&self) -> Result<sled::Tree, String> {
        self.db.open_tree("social_user_posts_idx").map_err(|e| e.to_string())
    }

    fn post_counts_tree(&self) -> Result<sled::Tree, String> {
        self.db.open_tree("social_post_counts").map_err(|e| e.to_string())
    }

    /// Global timeline index: "reverse_timestamp:post_id" → post_id
    fn global_timeline_tree(&self) -> Result<sled::Tree, String> {
        self.db.open_tree("social_global_timeline").map_err(|e| e.to_string())
    }

    /// Reposts: "post_id:reposter_pubkey" → "1"
    fn reposts_tree(&self) -> Result<sled::Tree, String> {
        self.db.open_tree("social_reposts").map_err(|e| e.to_string())
    }

    fn repost_counts_tree(&self) -> Result<sled::Tree, String> {
        self.db.open_tree("social_repost_counts").map_err(|e| e.to_string())
    }

    /// Reply count per post
    fn reply_counts_tree(&self) -> Result<sled::Tree, String> {
        self.db.open_tree("social_reply_counts").map_err(|e| e.to_string())
    }

    /// Reply index: "parent_id:timestamp" → child_post_id
    fn reply_idx_tree(&self) -> Result<sled::Tree, String> {
        self.db.open_tree("social_reply_idx").map_err(|e| e.to_string())
    }

    /// post_id → StoredProof
    fn post_proofs_tree(&self) -> Result<sled::Tree, String> {
        self.db.open_tree("social_post_proofs").map_err(|e| e.to_string())
    }

    /// sha256(payload) → SignedRecord covering several posts
    fn proof_batches_tree(&self) -> Result<sled::Tree, String> {
        self.db.open_tree("social_proof_batches").map_err(|e| e.to_string())
    }

    /// Keep the signed request that created a post.
    pub fn save_original_proof(&self, post_id: &str, record: &SignedRecord) -> Result<(), String> {
        let bytes = serde_json::to_vec(&StoredProof::Original(record.clone())).map_err(|e| e.to_string())?;
        self.post_proofs_tree()?.insert(post_id.as_bytes(), bytes).map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Keep an author's later signature over posts they already made. `entries` are the
    /// `(post id, hash)` pairs in the signed payload; the caller has verified the signature.
    /// Every entry must be the signer's own post, unchanged. Returns how many posts gained a
    /// proof: ones that already have one keep it, so a later signature never replaces an original.
    pub fn save_later_proof(&self, record: &SignedRecord, entries: &[(String, String)]) -> Result<usize, String> {
        for (id, hash) in entries {
            let post = self.get_post(id)?.ok_or_else(|| format!("Post not found: {id}"))?;
            if post.author_pubkey != record.public_key {
                return Err(format!("Not your post: {id}"));
            }
            if post_hash(&post) != *hash {
                return Err(format!("Hash does not match post: {id}"));
            }
            if post.reply_to_id.as_deref().is_some_and(|r| r.contains('\n')) {
                return Err(format!("Unsupported parent id: {id}"));
            }
        }
        let key = hex::encode(Sha256::digest(record.payload.as_bytes()));
        let proofs = self.post_proofs_tree()?;
        let bytes = serde_json::to_vec(record).map_err(|e| e.to_string())?;
        let batches = self.proof_batches_tree()?;
        // Stored before the links, so a link never points at nothing.
        let was_there = batches.insert(key.as_bytes(), bytes).map_err(|e| e.to_string())?.is_some();
        let link = serde_json::to_vec(&StoredProof::Batch(key.clone())).map_err(|e| e.to_string())?;
        let mut added = 0;
        for (id, _) in entries {
            // Insert only where there is none yet (atomic).
            let res = proofs
                .compare_and_swap(id.as_bytes(), None as Option<&[u8]>, Some(link.as_slice()))
                .map_err(|e| e.to_string())?;
            if res.is_ok() {
                added += 1;
            }
        }
        // A signature that gave no post a proof is not kept: repeating the request must not
        // grow the database. One that was already stored may be in use, so it stays.
        if added == 0 && !was_there {
            batches.remove(key.as_bytes()).map_err(|e| e.to_string())?;
        }
        Ok(added)
    }

    pub fn get_post_proof(&self, post_id: &str) -> Result<Option<PostProof>, String> {
        let Some(v) = self.post_proofs_tree()?.get(post_id.as_bytes()).map_err(|e| e.to_string())? else {
            return Ok(None);
        };
        match serde_json::from_slice(&v).map_err(|e| e.to_string())? {
            StoredProof::Original(r) => Ok(Some(PostProof::Original(r))),
            StoredProof::Batch(key) => match self.proof_batches_tree()?.get(key.as_bytes()).map_err(|e| e.to_string())? {
                Some(b) => Ok(Some(PostProof::Later(serde_json::from_slice(&b).map_err(|e| e.to_string())?))),
                None => Ok(None),
            },
        }
    }

    /// A user's posts that have no proof yet, newest first, and how many there are in all.
    pub fn get_unproven_posts(&self, pubkey: &str, limit: usize) -> Result<(Vec<SocialPost>, usize), String> {
        let proofs = self.post_proofs_tree()?;
        let posts = self.posts_tree()?;
        let mut out = Vec::new();
        let mut total = 0;
        for entry in self.user_posts_idx_tree()?.scan_prefix(format!("{}:", pubkey).as_bytes()) {
            let (_, id) = entry.map_err(|e| e.to_string())?;
            if proofs.contains_key(&id).map_err(|e| e.to_string())? {
                continue;
            }
            let Some(bytes) = posts.get(&id).map_err(|e| e.to_string())? else { continue };
            total += 1;
            if out.len() < limit {
                out.push(serde_json::from_slice(&bytes).map_err(|e| e.to_string())?);
            }
        }
        Ok((out, total))
    }

    fn reverse_ts() -> u64 {
        let now = chrono::Utc::now().timestamp_millis() as u64;
        u64::MAX - now
    }

    pub fn create_post(
        &self,
        author_pubkey: &str,
        body: &str,
        reply_to_id: Option<&str>,
    ) -> Result<SocialPost, String> {
        if body.len() > 4000 {
            return Err("Post body too long (max 4000 characters)".to_string());
        }

        let post = SocialPost {
            id: Uuid::new_v4().to_string(),
            author_pubkey: author_pubkey.to_string(),
            body: body.to_string(),
            reply_to_id: reply_to_id.map(|s| s.to_string()),
            created_at: chrono::Utc::now().to_rfc3339(),
        };

        let posts = self.posts_tree()?;
        let user_idx = self.user_posts_idx_tree()?;
        let global_tl = self.global_timeline_tree()?;

        let bytes = serde_json::to_vec(&post).map_err(|e| e.to_string())?;
        posts.insert(post.id.as_bytes(), bytes.as_slice()).map_err(|e| e.to_string())?;

        let rev = Self::reverse_ts();
        let user_key = format!("{}:{:020}", author_pubkey, rev);
        user_idx.insert(user_key.as_bytes(), post.id.as_bytes()).map_err(|e| e.to_string())?;

        let global_key = format!("{:020}:{}", rev, post.id);
        global_tl.insert(global_key.as_bytes(), post.id.as_bytes()).map_err(|e| e.to_string())?;

        // Increment user post count
        let counts = self.post_counts_tree()?;
        Self::increment_counter(&counts, author_pubkey.as_bytes())?;

        // If this is a reply, increment parent reply count
        if let Some(parent_id) = reply_to_id {
            let reply_counts = self.reply_counts_tree()?;
            Self::increment_counter(&reply_counts, parent_id.as_bytes())?;
            let reply_idx = self.reply_idx_tree()?;
            let reply_key = format!("{}:{}", parent_id, post.created_at);
            reply_idx.insert(reply_key.as_bytes(), post.id.as_bytes()).map_err(|e| e.to_string())?;
        }

        Ok(post)
    }

    pub fn get_post(&self, post_id: &str) -> Result<Option<SocialPost>, String> {
        let posts = self.posts_tree()?;
        match posts.get(post_id.as_bytes()).map_err(|e| e.to_string())? {
            Some(v) => {
                let p: SocialPost = serde_json::from_slice(&v).map_err(|e| e.to_string())?;
                Ok(Some(p))
            }
            None => Ok(None),
        }
    }

    pub fn delete_post(&self, post_id: &str, author_pubkey: &str) -> Result<(), String> {
        let posts = self.posts_tree()?;
        let v = posts.get(post_id.as_bytes()).map_err(|e| e.to_string())?
            .ok_or_else(|| "Post not found".to_string())?;
        let post: SocialPost = serde_json::from_slice(&v).map_err(|e| e.to_string())?;

        if post.author_pubkey != author_pubkey {
            return Err("Cannot delete another user's post".to_string());
        }

        posts.remove(post_id.as_bytes()).map_err(|e| e.to_string())?;
        // An original proof holds the post's text: it goes too.
        self.post_proofs_tree()?.remove(post_id.as_bytes()).map_err(|e| e.to_string())?;

        // Decrement user post count
        let counts = self.post_counts_tree()?;
        Self::decrement_counter(&counts, author_pubkey.as_bytes())?;

        // If reply, decrement parent reply count
        if let Some(ref parent_id) = post.reply_to_id {
            let reply_counts = self.reply_counts_tree()?;
            Self::decrement_counter(&reply_counts, parent_id.as_bytes())?;
        }

        Ok(())
    }

    /// Get posts by a specific user, newest first
    pub fn get_user_posts(
        &self,
        pubkey: &str,
        limit: usize,
        offset: usize,
    ) -> Result<Vec<SocialPost>, String> {
        let user_idx = self.user_posts_idx_tree()?;
        let posts = self.posts_tree()?;
        let prefix = format!("{}:", pubkey);

        let mut result = Vec::new();
        let mut skipped = 0;

        for entry in user_idx.scan_prefix(prefix.as_bytes()) {
            let (_, v) = entry.map_err(|e| e.to_string())?;
            let pid = String::from_utf8_lossy(&v);
            if let Some(bytes) = posts.get(pid.as_bytes()).map_err(|e| e.to_string())? {
                if skipped < offset {
                    skipped += 1;
                    continue;
                }
                let p: SocialPost = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
                result.push(p);
                if result.len() >= limit {
                    break;
                }
            }
        }
        Ok(result)
    }

    pub fn get_user_post_count(&self, pubkey: &str) -> Result<u64, String> {
        let counts = self.post_counts_tree()?;
        Ok(Self::read_counter(&counts, pubkey.as_bytes()))
    }

    /// Global timeline (all posts, newest first)
    pub fn get_global_timeline(
        &self,
        limit: usize,
        offset: usize,
    ) -> Result<Vec<SocialPost>, String> {
        let global_tl = self.global_timeline_tree()?;
        let posts = self.posts_tree()?;

        let mut result = Vec::new();
        let mut skipped = 0;

        for entry in global_tl.iter() {
            let (_, v) = entry.map_err(|e| e.to_string())?;
            let pid = String::from_utf8_lossy(&v);
            if let Some(bytes) = posts.get(pid.as_bytes()).map_err(|e| e.to_string())? {
                if skipped < offset {
                    skipped += 1;
                    continue;
                }
                let p: SocialPost = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
                result.push(p);
                if result.len() >= limit {
                    break;
                }
            }
        }
        Ok(result)
    }

    /// Following feed: posts from users this person follows, newest first.
    /// Merges each followed user's post stream.
    pub fn get_following_feed(
        &self,
        viewer_pubkey: &str,
        limit: usize,
        offset: usize,
    ) -> Result<Vec<SocialPost>, String> {
        let followed = self.get_user_following(viewer_pubkey)?;
        if followed.is_empty() {
            return Ok(Vec::new());
        }

        // Collect recent posts from each followed user (cap per user to avoid unbounded scan)
        let cap_per_user = limit + offset + 20;
        let mut all_posts: Vec<SocialPost> = Vec::new();
        for fpk in &followed {
            let user_posts = self.get_user_posts(fpk, cap_per_user, 0)?;
            all_posts.extend(user_posts);
        }

        // Sort newest first by created_at
        all_posts.sort_by(|a, b| b.created_at.cmp(&a.created_at));

        Ok(all_posts.into_iter().skip(offset).take(limit).collect())
    }

    /// Get replies to a post
    pub fn get_replies(
        &self,
        post_id: &str,
        limit: usize,
        offset: usize,
    ) -> Result<Vec<SocialPost>, String> {
        let reply_idx = self.reply_idx_tree()?;
        let posts = self.posts_tree()?;
        let prefix = format!("{}:", post_id);

        let mut result = Vec::new();
        let mut skipped = 0;

        for entry in reply_idx.scan_prefix(prefix.as_bytes()) {
            let (_, v) = entry.map_err(|e| e.to_string())?;
            let cid = String::from_utf8_lossy(&v);
            if let Some(bytes) = posts.get(cid.as_bytes()).map_err(|e| e.to_string())? {
                if skipped < offset {
                    skipped += 1;
                    continue;
                }
                let p: SocialPost = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
                result.push(p);
                if result.len() >= limit {
                    break;
                }
            }
        }
        Ok(result)
    }

    pub fn get_reply_count(&self, post_id: &str) -> Result<u64, String> {
        let reply_counts = self.reply_counts_tree()?;
        Ok(Self::read_counter(&reply_counts, post_id.as_bytes()))
    }

    /// Replies in the whole conversation under a post: comments plus replies to
    /// those comments, any depth. Walks the reply index breadth-first, capped so
    /// a huge thread can't make one stats call expensive.
    pub fn get_thread_reply_count(&self, post_id: &str) -> Result<u64, String> {
        const CAP: u64 = 5_000;
        let reply_idx = self.reply_idx_tree()?;
        let posts = self.posts_tree()?;
        let mut queue = std::collections::VecDeque::from([post_id.to_string()]);
        let mut seen = std::collections::HashSet::new();
        let mut total = 0u64;
        while let Some(id) = queue.pop_front() {
            let prefix = format!("{}:", id);
            for entry in reply_idx.scan_prefix(prefix.as_bytes()) {
                let (_, v) = entry.map_err(|e| e.to_string())?;
                let child = String::from_utf8_lossy(&v).to_string();
                if !seen.insert(child.clone()) {
                    continue;
                }
                // Deleted replies stay in the index: don't count them, but keep
                // walking so replies under them still count.
                if posts.contains_key(child.as_bytes()).map_err(|e| e.to_string())? {
                    total += 1;
                }
                if total >= CAP {
                    return Ok(total);
                }
                queue.push_back(child);
            }
        }
        Ok(total)
    }

    // ── Reposts ─────────────────────────────────────────────

    /// Toggle repost: returns (reposted_now, new_total)
    pub fn toggle_repost(&self, post_id: &str, reposter_pubkey: &str) -> Result<(bool, u64), String> {
        let reposts = self.reposts_tree()?;
        let counts = self.repost_counts_tree()?;

        let key = format!("{}:{}", post_id, reposter_pubkey);

        let already = reposts.contains_key(key.as_bytes()).map_err(|e| e.to_string())?;

        if already {
            reposts.remove(key.as_bytes()).map_err(|e| e.to_string())?;
            let total = Self::decrement_counter(&counts, post_id.as_bytes())?;
            Ok((false, total))
        } else {
            reposts.insert(key.as_bytes(), b"1").map_err(|e| e.to_string())?;
            let total = Self::increment_counter(&counts, post_id.as_bytes())?;
            Ok((true, total))
        }
    }

    pub fn get_repost_count(&self, post_id: &str) -> Result<u64, String> {
        let counts = self.repost_counts_tree()?;
        Ok(Self::read_counter(&counts, post_id.as_bytes()))
    }

    pub fn has_reposted(&self, post_id: &str, pubkey: &str) -> Result<bool, String> {
        let reposts = self.reposts_tree()?;
        let key = format!("{}:{}", post_id, pubkey);
        reposts.contains_key(key.as_bytes()).map_err(|e| e.to_string())
    }

    /// Aggregate stats for a post (likes, reposts, replies, viewer state)
    pub fn get_post_stats(&self, post_id: &str, viewer_pubkey: Option<&str>) -> Result<serde_json::Value, String> {
        let likes = self.get_like_count(post_id)?;
        let reposts = self.get_repost_count(post_id)?;
        let replies = self.get_reply_count(post_id)?;
        let thread_replies = self.get_thread_reply_count(post_id)?;
        let liked = match viewer_pubkey {
            Some(pk) => self.is_liked(post_id, pk)?,
            None => false,
        };
        let reposted = match viewer_pubkey {
            Some(pk) => self.has_reposted(post_id, pk)?,
            None => false,
        };
        Ok(serde_json::json!({
            "likes": likes,
            "reposts": reposts,
            "replies": replies,
            "threadReplies": thread_replies,
            "liked": liked,
            "reposted": reposted,
        }))
    }

    // ── Hidden Tracks ────────────────────────────────────────

    fn hidden_tracks_tree(&self) -> Result<sled::Tree, String> {
        self.db.open_tree("social_hidden_tracks").map_err(|e| e.to_string())
    }

    /// Set or unset the hidden flag for a track. Key: "creator:track_id" → "1"
    pub fn set_track_hidden(&self, creator_pubkey: &str, track_id: &str, hidden: bool) -> Result<(), String> {
        let tree = self.hidden_tracks_tree()?;
        let key = format!("{}:{}", creator_pubkey, track_id);
        if hidden {
            tree.insert(key.as_bytes(), b"1").map_err(|e| e.to_string())?;
        } else {
            tree.remove(key.as_bytes()).map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    /// Get all hidden track IDs for a creator
    pub fn get_hidden_tracks(&self, creator_pubkey: &str) -> Result<Vec<String>, String> {
        let tree = self.hidden_tracks_tree()?;
        let prefix = format!("{}:", creator_pubkey);
        let mut ids = Vec::new();
        for entry in tree.scan_prefix(prefix.as_bytes()) {
            let (k, _) = entry.map_err(|e| e.to_string())?;
            let key_str = String::from_utf8_lossy(&k);
            if let Some(tid) = key_str.strip_prefix(&prefix) {
                ids.push(tid.to_string());
            }
        }
        Ok(ids)
    }

    /// Check if a specific track is hidden by its creator
    pub fn is_track_hidden(&self, creator_pubkey: &str, track_id: &str) -> Result<bool, String> {
        let tree = self.hidden_tracks_tree()?;
        let key = format!("{}:{}", creator_pubkey, track_id);
        tree.contains_key(key.as_bytes()).map_err(|e| e.to_string())
    }

    // ── Aggregate stats ─────────────────────────────────────

    pub fn get_track_stats(&self, track_id: &str, viewer_pubkey: Option<&str>) -> Result<serde_json::Value, String> {
        let plays = self.get_play_count(track_id)?;
        let likes = self.get_like_count(track_id)?;
        let comment_count = self.get_comment_count(track_id)?;
        let liked = match viewer_pubkey {
            Some(pk) => self.is_liked(track_id, pk)?,
            None => false,
        };
        Ok(serde_json::json!({
            "plays": plays,
            "likes": likes,
            "commentCount": comment_count,
            "liked": liked,
        }))
    }

    pub fn get_artist_stats(&self, pubkey: &str, viewer_pubkey: Option<&str>) -> Result<serde_json::Value, String> {
        let followers = self.get_follower_count(pubkey)?;
        let following = self.get_following_count(pubkey)?;
        let is_following = match viewer_pubkey {
            Some(vp) => self.is_following(vp, pubkey)?,
            None => false,
        };
        Ok(serde_json::json!({
            "followers": followers,
            "following": following,
            "isFollowing": is_following,
        }))
    }
}

#[cfg(test)]
mod likers_feed_tests {
    use super::*;

    fn store() -> (SocialStore, std::path::PathBuf) {
        let dir = std::env::temp_dir().join(format!(
            "social_store_test_{}_{}",
            std::process::id(),
            std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()
        ));
        (SocialStore::new(&dir).expect("open store"), dir)
    }

    #[test]
    fn likers_lists_who_liked_and_follows_toggles() {
        let (s, dir) = store();
        s.toggle_like("post-1", "alice").unwrap();
        s.toggle_like("post-1", "bob").unwrap();
        s.toggle_like("post-2", "carol").unwrap(); // other post must not leak in
        s.toggle_like("post-10", "dave").unwrap(); // prefix "post-1" must not match "post-10"

        let mut likers = s.get_likers("post-1", 50, 0).unwrap();
        likers.sort();
        assert_eq!(likers, vec!["alice", "bob"]);
        assert_eq!(s.get_like_count("post-1").unwrap(), 2);

        s.toggle_like("post-1", "alice").unwrap(); // unlike
        assert_eq!(s.get_likers("post-1", 50, 0).unwrap(), vec!["bob"]);

        // paging
        s.toggle_like("post-1", "erin").unwrap();
        assert_eq!(s.get_likers("post-1", 1, 0).unwrap().len(), 1);
        assert_eq!(s.get_likers("post-1", 50, 1).unwrap().len(), 1);
        let _ = std::fs::remove_dir_all(dir);
    }

    fn record(who: &str, payload: &str) -> SignedRecord {
        SignedRecord { payload: payload.into(), signature: "sig".into(), public_key: who.into(), signed_at: 5 }
    }

    #[test]
    fn post_hash_is_stable() {
        // Clients compute this too (rougee-gram src/lib/postProof.ts): never change the format.
        let post = SocialPost {
            id: "id-1".into(),
            author_pubkey: "alice".into(),
            body: "héllo\nworld 🌅".into(),
            reply_to_id: None,
            created_at: "2026-01-02T03:04:05.123456789+00:00".into(),
        };
        assert_eq!(post_hash(&post), "4ec1ac42045f0c2e595f202363a1c565186763d8dec0f99e1053bdacc78b2cf2");
    }

    #[test]
    fn proofs_original_later_and_delete() {
        let (s, dir) = store();
        let old1 = s.create_post("alice", "old 1", None).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(3));
        let old2 = s.create_post("alice", "old 2", Some(&old1.id)).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(3));
        let new = s.create_post("alice", "new", None).unwrap();
        let bobs = s.create_post("bob", "bob's", None).unwrap();
        let original = record("alice", "{\"body\":\"new\"}");
        s.save_original_proof(&new.id, &original).unwrap();
        assert_eq!(s.get_post_proof(&new.id).unwrap(), Some(PostProof::Original(original.clone())));
        assert_eq!(s.get_post_proof(&old1.id).unwrap(), None);

        let (list, total) = s.get_unproven_posts("alice", 1).unwrap();
        assert_eq!((list.len(), total), (1, 2));
        assert_eq!(list[0].id, old2.id);

        let entry = |p: &SocialPost| (p.id.clone(), post_hash(p));
        let later = record("alice", "{\"type\":\"prove_posts\"}");
        // Someone else's post, a changed post or a missing one refuses the whole batch.
        assert!(s.save_later_proof(&later, &[entry(&old1), entry(&bobs)]).is_err());
        assert!(s.save_later_proof(&later, &[(old1.id.clone(), post_hash(&old2))]).is_err());
        assert!(s.save_later_proof(&later, &[("nope".into(), "00".into())]).is_err());
        assert_eq!(s.get_post_proof(&old1.id).unwrap(), None);

        // The original proof is kept; the two old posts gain the later one.
        assert_eq!(s.save_later_proof(&later, &[entry(&old1), entry(&old2), entry(&new)]).unwrap(), 2);
        assert_eq!(s.get_post_proof(&old1.id).unwrap(), Some(PostProof::Later(later.clone())));
        assert_eq!(s.get_post_proof(&new.id).unwrap(), Some(PostProof::Original(original)));
        assert_eq!(s.get_unproven_posts("alice", 50).unwrap().1, 0);
        let batches = s.proof_batches_tree().unwrap();
        assert_eq!(batches.len(), 1);
        // Signing them again proves nothing new and stores nothing; the same request arriving
        // twice leaves the stored signature in place.
        let again = record("alice", "{\"type\":\"prove_posts\",\"nonce\":2}");
        assert_eq!(s.save_later_proof(&again, &[entry(&old1), entry(&old2)]).unwrap(), 0);
        assert_eq!(s.save_later_proof(&later, &[entry(&old1), entry(&old2)]).unwrap(), 0);
        assert_eq!(batches.len(), 1);
        assert_eq!(s.get_post_proof(&old2.id).unwrap(), Some(PostProof::Later(later.clone())));

        s.delete_post(&new.id, "alice").unwrap();
        s.delete_post(&old1.id, "alice").unwrap();
        assert_eq!(s.get_post_proof(&new.id).unwrap(), None);
        assert_eq!(s.get_post_proof(&old1.id).unwrap(), None);
        assert_eq!(s.get_post_proof(&old2.id).unwrap(), Some(PostProof::Later(later)));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn thread_reply_count_includes_nested_replies() {
        let (s, dir) = store();
        let post = s.create_post("alice", "post", None).unwrap();
        let c1 = s.create_post("bob", "comment 1", Some(&post.id)).unwrap();
        s.create_post("carol", "comment 2", Some(&post.id)).unwrap();
        let r1 = s.create_post("alice", "reply to c1", Some(&c1.id)).unwrap();
        s.create_post("bob", "reply to reply", Some(&r1.id)).unwrap();
        s.create_post("dave", "other post", None).unwrap();

        assert_eq!(s.get_reply_count(&post.id).unwrap(), 2); // direct only
        assert_eq!(s.get_thread_reply_count(&post.id).unwrap(), 4); // whole thread
        assert_eq!(s.get_thread_reply_count(&c1.id).unwrap(), 2);
        let stats = s.get_post_stats(&post.id, None).unwrap();
        assert_eq!(stats["threadReplies"], 4);
        // deleting a comment drops it from the count; its replies still count
        s.delete_post(&c1.id, "bob").unwrap();
        assert_eq!(s.get_thread_reply_count(&post.id).unwrap(), 3);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn following_feed_merges_followed_authors_newest_first() {
        let (s, dir) = store();
        s.toggle_follow("viewer", "alice").unwrap();
        s.toggle_follow("viewer", "bob").unwrap();
        let a1 = s.create_post("alice", "a1", None).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(5));
        let b1 = s.create_post("bob", "b1", None).unwrap();
        s.create_post("mallory", "not followed", None).unwrap();

        let feed = s.get_following_feed("viewer", 10, 0).unwrap();
        let ids: Vec<_> = feed.iter().map(|p| p.id.clone()).collect();
        assert_eq!(ids, vec![b1.id, a1.id]);
        assert!(s.get_following_feed("nobody", 10, 0).unwrap().is_empty());
        let _ = std::fs::remove_dir_all(dir);
    }
}
