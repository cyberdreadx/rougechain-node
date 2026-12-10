use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::{Duration, Instant};
use serde::Serialize;
use tokio::sync::RwLock;
use tokio::time::sleep;

use crate::node::L1Node;
use quantum_vault_types::BlockV1;

struct PeerHealth {
    consecutive_failures: u32,
    next_retry: Instant,
}

/// Manages dynamic peer list
#[derive(Clone)]
pub struct PeerManager {
    peers: Arc<RwLock<HashSet<String>>>,
    peer_names: Arc<RwLock<HashMap<String, String>>>,
    health: Arc<RwLock<HashMap<String, PeerHealth>>>,
    self_url: Option<String>,
    node_name: Option<String>,
    /// This process's node id (`/api/stats` → `node_id`, new at every start). A peer address that
    /// answers with it is this node itself.
    self_id: Option<String>,
    /// Peer addresses found to be this node (never synced from, never sent to, never added again).
    self_peers: Arc<RwLock<HashSet<String>>>,
    /// Peer addresses whose identity was read (so each is asked once).
    identity_checked: Arc<RwLock<HashSet<String>>>,
    /// Wakes the sync loop before its pause is over (see [`PeerManager::wake_sync`]).
    sync_wake: Arc<tokio::sync::Notify>,
}

impl PeerManager {
    pub fn new(initial_peers: Vec<String>, self_url: Option<String>, node_name: Option<String>) -> Self {
        let own = self_url.as_deref().map(normalize_peer_url);
        let peers: HashSet<String> = initial_peers.into_iter().filter(|p| Some(p) != own.as_ref()).collect();
        Self {
            peers: Arc::new(RwLock::new(peers)),
            peer_names: Arc::new(RwLock::new(HashMap::new())),
            health: Arc::new(RwLock::new(HashMap::new())),
            self_url,
            node_name,
            self_id: None,
            self_peers: Arc::new(RwLock::new(HashSet::new())),
            identity_checked: Arc::new(RwLock::new(HashSet::new())),
            sync_wake: Arc::new(tokio::sync::Notify::new()),
        }
    }

    /// Ask the sync loop to run now. Called when a peer pushed a block this node could not attach
    /// (a block further ahead than tip + 1): this node has missed a block and only a sync brings
    /// it back, so it should not wait out the loop's pause first.
    pub fn wake_sync(&self) {
        self.sync_wake.notify_one();
    }

    /// Give the manager this process's node id, so it can recognise its own addresses.
    pub fn with_self_id(mut self, node_id: String) -> Self {
        self.self_id = Some(node_id);
        self
    }

    /// Whether `peer_url` is this node: its configured public URL, or an address found to answer
    /// with this node's id.
    async fn is_self(&self, normalized: &str) -> bool {
        if self.self_url.as_deref().map(normalize_peer_url).as_deref() == Some(normalized) {
            return true;
        }
        self.self_peers.read().await.contains(normalized)
    }

    /// Ask each peer not asked yet for its node id and drop the ones that are this node (its own
    /// loopback or public address, learnt from configuration or from another node's peer list).
    /// A node that lists itself forwards every transaction and block to itself and checks its own
    /// signatures again. A peer that does not answer is asked again at the next call.
    pub async fn drop_self_peers(&self) {
        let Some(self_id) = self.self_id.clone() else { return };
        let unchecked: Vec<String> = {
            let checked = self.identity_checked.read().await;
            self.peers.read().await.iter().filter(|p| !checked.contains(*p)).cloned().collect()
        };
        for peer in unchecked {
            let Ok(resp) = http().get(format!("{}/stats", peer)).timeout(Duration::from_secs(3)).send().await else { continue };
            if !resp.status().is_success() { continue; }
            let Ok(data) = resp.json::<serde_json::Value>().await else { continue };
            self.identity_checked.write().await.insert(peer.clone());
            if data.get("node_id").and_then(|v| v.as_str()) == Some(self_id.as_str()) {
                self.peers.write().await.remove(&peer);
                self.self_peers.write().await.insert(peer.clone());
                eprintln!("[peer] {} is this node — removed from the peer list", peer);
            }
        }
    }

    pub async fn get_peers(&self) -> Vec<String> {
        self.peers.read().await.iter().cloned().collect()
    }

    /// Get only peers that aren't in cooldown
    pub async fn get_active_peers(&self) -> Vec<String> {
        let peers = self.peers.read().await;
        let health = self.health.read().await;
        let now = Instant::now();
        peers
            .iter()
            .filter(|p| {
                health
                    .get(*p)
                    .map(|h| now >= h.next_retry)
                    .unwrap_or(true)
            })
            .cloned()
            .collect()
    }

    /// Record a successful sync for a peer (resets backoff)
    pub async fn record_success(&self, peer_url: &str) {
        let mut health = self.health.write().await;
        health.remove(peer_url);
    }

    /// Record a failed sync for a peer (increases backoff).
    /// Returns true if this is the first failure (should log), false if suppressed.
    pub async fn record_failure(&self, peer_url: &str) -> bool {
        let mut health = self.health.write().await;
        let entry = health.entry(peer_url.to_string()).or_insert(PeerHealth {
            consecutive_failures: 0,
            next_retry: Instant::now(),
        });
        entry.consecutive_failures += 1;
        let backoff = std::cmp::min(
            5 * 2u64.pow(entry.consecutive_failures.min(5)),
            120, // max 2 minutes (was 10 minutes)
        );
        entry.next_retry = Instant::now() + Duration::from_secs(backoff);
        entry.consecutive_failures == 1
    }

    pub async fn add_peer(&self, peer_url: String) -> bool {
        // Don't add ourselves
        let normalized = normalize_peer_url(&peer_url);
        if self.is_self(&normalized).await {
            return false;
        }
        let mut peers = self.peers.write().await;
        peers.insert(normalized)
    }

    pub async fn add_peer_with_name(&self, peer_url: String, name: Option<String>) -> bool {
        // Don't add ourselves
        let normalized = normalize_peer_url(&peer_url);
        if self.is_self(&normalized).await {
            return false;
        }
        if let Some(n) = name {
            let mut names = self.peer_names.write().await;
            names.insert(normalized.clone(), n);
        }
        let mut peers = self.peers.write().await;
        peers.insert(normalized)
    }

    pub async fn set_peer_name(&self, peer_url: &str, name: String) {
        let normalized = normalize_peer_url(peer_url);
        let mut names = self.peer_names.write().await;
        names.insert(normalized, name);
    }

    pub async fn get_peer_details(&self) -> Vec<crate::PeerInfo> {
        let peers = self.peers.read().await;
        let names = self.peer_names.read().await;
        peers.iter().map(|url| crate::PeerInfo {
            url: url.clone(),
            node_name: names.get(url).cloned(),
        }).collect()
    }

    pub async fn peer_count(&self) -> usize {
        self.peers.read().await.len()
    }
    
    /// Check if an IP address belongs to a known peer
    pub async fn is_known_peer_ip(&self, client_ip: &str) -> bool {
        let peers = self.peers.read().await;
        for peer_url in peers.iter() {
            if let Some(host) = extract_host_from_url(peer_url) {
                if host == client_ip {
                    return true;
                }
            }
        }
        false
    }

    /// Get a copy of the peer name map (URL → node name)
    pub async fn get_peer_names(&self) -> HashMap<String, String> {
        self.peer_names.read().await.clone()
    }
}

/// Extract hostname or IP from a URL (e.g., "https://example.com:5100" -> "example.com")
fn extract_host_from_url(url: &str) -> Option<String> {
    // Remove protocol
    let without_protocol = url
        .strip_prefix("https://")
        .or_else(|| url.strip_prefix("http://"))
        .unwrap_or(url);
    
    // Remove path
    let without_path = without_protocol.split('/').next()?;
    
    // Remove port
    let host = without_path.split(':').next()?;
    
    if host.is_empty() {
        None
    } else {
        Some(host.to_string())
    }
}

fn normalize_peer_url(url: &str) -> String {
    let url = url.trim().to_string();
    if url.ends_with("/api") {
        url
    } else if url.ends_with('/') {
        format!("{}api", url)
    } else {
        format!("{}/api", url)
    }
}

/// Parse comma-separated peer URLs
pub fn parse_peers(peers_str: &str) -> Vec<String> {
    peers_str
        .split(',')
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .map(|s| {
            // Ensure URL ends with /api if not already
            if s.ends_with("/api") {
                s
            } else if s.ends_with('/') {
                format!("{}api", s)
            } else {
                format!("{}/api", s)
            }
        })
        .collect()
}

/// Sync blocks from a peer (with genesis reset if needed)
/// Verified application of a batch of peer blocks — the ONLY way peer sync changes local
/// chain state. Every block goes through `import_block` (signatures, proposer auth,
/// historical checkpoint equality 18..=F-1, canonical execution, F-1 assertions, normal
/// root verification from F, atomic rollback). FAIL CLOSED on the first rejected block:
/// no chain wipe, no raw replay, no "longer chain wins". An established local chain is
/// never replaced because a peer has an equal/longer one; recovery from a genuine local
/// fault is the operator-invoked deterministic path (`recover_from_history`), not sync.
pub fn apply_peer_blocks(node: &L1Node, peer_url: &str, mut peer_blocks: Vec<BlockV1>) -> Result<u64, String> {
    peer_blocks.sort_by_key(|b| b.header.height);

    // Chain-ID guard: refuse to sync from a peer on a different network.
    let local_chain_id = node.chain_id();
    if let Some(foreign) = peer_blocks.iter().find(|b| b.header.chain_id != local_chain_id) {
        return Err(format!("Peer {} is on chain '{}' but we are '{}' — refusing sync", peer_url, foreign.header.chain_id, local_chain_id));
    }
    // Genesis guard: the local genesis is seeded from the genesis config at init (never from a
    // peer). A peer whose block 0 differs is an incompatible/orphaned chain — refuse.
    let our_genesis = node.get_block(0)?.ok_or_else(|| "local genesis missing — node not initialized from genesis config; refusing to adopt any peer chain".to_string())?;
    if let Some(pg) = peer_blocks.iter().find(|b| b.header.height == 0) {
        if pg.hash != our_genesis.hash {
            return Err(format!("Peer {} genesis {} != ours {} — incompatible chain, refusing sync", peer_url,
                crate::textutil::short(&pg.hash, 16), crate::textutil::short(&our_genesis.hash, 16)));
        }
    }

    let local_height = node.get_tip_height()?;
    let mut synced_count = 0u64;
    for block in peer_blocks.into_iter().filter(|b| b.header.height > local_height) {
        let h = block.header.height;
        if let Err(e) = node.import_block(block) {
            // Another path (a block pushed by a peer) attached this height while we were at it:
            // not a failure of this peer, go on with the next block.
            if node.get_tip_height()? >= h {
                continue;
            }
            // FAIL CLOSED: local chain state is exactly as before this block (import rollback).
            return Err(format!("Peer {} block {} rejected — sync stopped, local chain kept intact (no reset): {}", peer_url, h, e));
        }
        synced_count += 1;
    }
    Ok(synced_count)
}

/// Blocks asked for in one request. The peer's `/blocks?from_height=` route serves at most 1000.
const SYNC_PAGE_BLOCKS: usize = 1000;
/// Requests per sync pass and peer. The next pass (seconds later) continues where this one stopped.
const MAX_SYNC_PAGES_PER_PASS: usize = 20;

/// Catch up with a peer page by page, each page starting AT our own tip.
///
/// Before this, a node above height 0 asked for the peer's newest blocks with no starting height
/// (the peer serves at most 100 that way). A node more than 100 blocks behind then received blocks
/// that did not connect to its tip, refused them, and repeated that forever; a fresh node got the
/// first 1000 blocks and then hit the same wall.
///
/// `fetch(from_height, limit)` returns the peer's blocks from `from_height` upward, oldest first,
/// at most `limit`. Asking from our tip (not tip + 1) makes the peer show the block we already
/// hold: at height 0 that is the genesis check in [`apply_peer_blocks`], above it a peer on
/// another branch is named as such instead of failing on its next block. Every block still goes
/// through the full verified import; nothing is reset.
pub(crate) async fn sync_blocks_paged<F, Fut>(node: &L1Node, peer_url: &str, page_blocks: usize, max_pages: usize, mut fetch: F) -> Result<u64, String>
where
    F: FnMut(u64, usize) -> Fut,
    Fut: std::future::Future<Output = Result<Vec<BlockV1>, String>>,
{
    let mut total = 0u64;
    for _ in 0..max_pages {
        let tip = node.get_tip_height()?;
        let page = fetch(tip, page_blocks).await?;
        let received = page.len();
        if tip > 0 {
            if let Some(theirs) = page.iter().find(|b| b.header.height == tip) {
                let ours = node.get_block(tip)?.ok_or_else(|| format!("local block {} missing", tip))?;
                if theirs.hash != ours.hash {
                    return Err(format!("Peer {} has a different block at our tip {} — not following it (local chain kept intact)", peer_url, tip));
                }
            }
        }
        let applied = apply_peer_blocks(node, peer_url, page)?;
        total += applied;
        // A short page is the peer's last one; a page that added nothing means we are level.
        if applied == 0 || received < page_blocks {
            break;
        }
    }
    Ok(total)
}

async fn fetch_blocks_from(peer_url: &str, from_height: u64, limit: usize) -> Result<Vec<BlockV1>, String> {
    let url = format!("{}/blocks?from_height={}&limit={}", peer_url, from_height, limit);
    let response = http().get(&url).timeout(SYNC_PAGE_TIMEOUT).send()
        .await
        .map_err(|e| format!("Failed to fetch from {}: {}", peer_url, e))?;
    if !response.status().is_success() {
        return Err(format!("Peer {} returned status {}", peer_url, response.status()));
    }
    let data: serde_json::Value = response
        .json()
        .await
        .map_err(|e| format!("Failed to parse response from {}: {}", peer_url, e))?;
    let blocks = data.get("blocks")
        .and_then(|b| b.as_array())
        .ok_or_else(|| "Invalid response format".to_string())?;
    let mut peer_blocks: Vec<BlockV1> = Vec::with_capacity(blocks.len());
    for block_json in blocks {
        let block: BlockV1 = serde_json::from_value(block_json.clone())
            .map_err(|e| format!("Failed to parse block: {}", e))?;
        peer_blocks.push(block);
    }
    Ok(peer_blocks)
}

async fn sync_from_peer(peer_url: &str, node: &L1Node) -> Result<u64, String> {
    let applied = sync_blocks_paged(node, peer_url, SYNC_PAGE_BLOCKS, MAX_SYNC_PAGES_PER_PASS,
        |from_height, limit| fetch_blocks_from(peer_url, from_height, limit)).await?;
    pull_finality_from_peer(peer_url, node).await;
    Ok(applied)
}

/// FINALITY_V2 proof distribution (inert while the gate is unscheduled). The peer is a byte
/// source only: heights are chosen locally, responses are size-bounded, and every proof goes
/// through the full local `verify_finality_proof` before it is persisted.
const MAX_FINALITY_PROOF_BYTES: usize = 4 * 1024 * 1024;
pub(crate) async fn pull_finality_from_peer(peer_url: &str, node: &L1Node) {
    let tip = match node.get_tip_height() { Ok(t) => t, Err(_) => return };
    if !node.v2_active(tip) { return; }
    // fetch first (async), verify after (sync) — never more than the per-pass request bound
    let mut fetched: std::collections::HashMap<u64, quantum_vault_types::FinalityProof> = std::collections::HashMap::new();
    let client = http();
    let mut h = tip;
    for _ in 0..crate::node::FINALITY_V2_MAX_PROOF_REQUESTS_PER_PASS {
        if h == 0 || !node.v2_active(h) || matches!(node.get_persisted_finality_proof(h), Ok(Some(_))) { break; }
        if let Ok(resp) = client.get(format!("{}/finality/{}", peer_url, h)).timeout(Duration::from_secs(5)).send().await {
            if let Ok(bytes) = resp.bytes().await {
                if bytes.len() <= MAX_FINALITY_PROOF_BYTES {
                    if let Ok(v) = serde_json::from_slice::<serde_json::Value>(&bytes) {
                        if let Some(p) = v.get("proof").and_then(|p| serde_json::from_value::<quantum_vault_types::FinalityProof>(p.clone()).ok()) { fetched.insert(h, p); }
                    }
                }
            }
        }
        h -= 1;
    }
    if fetched.is_empty() { return; }
    match node.pull_finality_proofs(&|height| Ok(fetched.get(&height).cloned())) {
        Ok((imported, rejected)) if imported + rejected > 0 => eprintln!("[bft] peer {}: {} finality proof(s) verified+imported, {} rejected", peer_url, imported, rejected),
        _ => {}
    }
}

/// Discover peers from a known peer
async fn discover_peers(peer_url: &str) -> Result<Vec<String>, String> {
    let url = format!("{}/peers", peer_url);
    let response = http().get(&url).timeout(Duration::from_secs(5)).send()
        .await
        .map_err(|e| format!("Failed to fetch peers from {}: {}", peer_url, e))?;
    
    if !response.status().is_success() {
        return Err(format!("Peer {} returned status {}", peer_url, response.status()));
    }
    
    let data: serde_json::Value = response
        .json()
        .await
        .map_err(|e| format!("Failed to parse peers from {}: {}", peer_url, e))?;
    
    let peers = data.get("peers")
        .and_then(|p| p.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str().map(|s| s.to_string()))
                .collect()
        })
        .unwrap_or_default();
    
    Ok(peers)
}

/// Register ourselves with a peer
async fn register_with_peer(peer_url: &str, our_url: &str, node_name: Option<&str>) -> Result<(), String> {
    let url = format!("{}/peers/register", peer_url);
    let client = http();
    
    let body = serde_json::json!({
        "peerUrl": our_url,
        "nodeName": node_name,
    });
    
    let response = client
        .post(&url)
        .json(&body)
        .timeout(Duration::from_secs(5))
        .send()
        .await
        .map_err(|e| format!("Failed to register with {}: {}", peer_url, e))?;
    
    if response.status().is_success() {
        Ok(())
    } else {
        Err(format!("Registration failed with status {}", response.status()))
    }
}

/// Start the peer sync background task with discovery
pub async fn start_peer_sync(peer_manager: Arc<PeerManager>, node: Arc<L1Node>) {
    let initial_peers = peer_manager.get_peers().await;
    
    if initial_peers.is_empty() {
        eprintln!("[peer] No peers configured, waiting for incoming connections");
    } else {
        eprintln!("[peer] Starting peer sync with {} peers", initial_peers.len());
    }
    
    // Initial sync - try each peer until one succeeds (verified import only; no reset)
    for peer in &initial_peers {
        eprintln!("[peer] Attempting initial sync from {}", peer);
        match sync_from_peer(peer, &node).await {
            Ok(count) => {
                eprintln!("[peer] Synced {} blocks from {}", count, peer);
                break;
            }
            Err(e) => {
                eprintln!("[peer] Failed to sync from {}: {}", peer, e);
            }
        }
    }
    
    // Register ourselves with known peers
    if let Some(ref self_url) = peer_manager.self_url {
        let name = peer_manager.node_name.as_deref();
        for peer in &initial_peers {
            match register_with_peer(peer, self_url, name).await {
                Ok(()) => eprintln!("[peer] Registered with {}", peer),
                Err(e) => eprintln!("[peer] Failed to register with {}: {}", peer, e),
            }
        }
    }
    
    let mut discovery_counter = 0u32;
    let mut backoff_secs = 3u64;
    const MIN_SYNC_INTERVAL: u64 = 3;
    const MAX_SYNC_INTERVAL: u64 = 15;
    const WOKEN_SYNC_MIN_GAP: Duration = Duration::from_secs(2);
    let mut last_pass = Instant::now();
    
    // Continuous sync loop
    loop {
        tokio::select! {
            _ = sleep(Duration::from_secs(backoff_secs)) => {}
            _ = peer_manager.sync_wake.notified() => {
                // Woken because a pushed block did not attach. Not more often than every
                // WOKEN_SYNC_MIN_GAP: each pass asks a peer for every block above our tip, and a
                // peer in the middle of a burst should not serve that over and over.
                let since = last_pass.elapsed();
                if since < WOKEN_SYNC_MIN_GAP { sleep(WOKEN_SYNC_MIN_GAP - since).await; }
            }
        }
        last_pass = Instant::now();

        peer_manager.drop_self_peers().await;
        let peers = peer_manager.get_active_peers().await;
        let mut had_rate_limit = false;
        
        for peer in &peers {
            match sync_from_peer(peer, &node).await {
                Ok(count) if count > 0 => {
                    eprintln!("[peer] Synced {} new blocks from {}", count, peer);
                    peer_manager.record_success(peer).await;
                    backoff_secs = MIN_SYNC_INTERVAL;
                }
                Ok(_) => {
                    peer_manager.record_success(peer).await;
                    backoff_secs = std::cmp::min(backoff_secs + 2, MAX_SYNC_INTERVAL);
                }
                Err(e) => {
                    if e.contains("429") || e.contains("Too Many Requests") {
                        had_rate_limit = true;
                    } else {
                        let should_log = peer_manager.record_failure(peer).await;
                        if should_log {
                            eprintln!("[peer] Sync error from {} (suppressing repeats): {}", peer, e);
                        }
                    }
                }
            }
        }
        
        if had_rate_limit {
            backoff_secs = std::cmp::min(backoff_secs * 2, MAX_SYNC_INTERVAL);
            eprintln!("[peer] Rate limited, backing off to {}s", backoff_secs);
        }
        
        // Peer discovery every ~60 seconds (use all peers, not just active)
        discovery_counter += 1;
        let discovery_threshold = (60 / backoff_secs).max(1) as u32;
        if discovery_counter >= discovery_threshold {
            discovery_counter = 0;
            
            let all_peers = peer_manager.get_peers().await;
            for peer in &all_peers {
                match discover_peers(peer).await {
                    Ok(new_peers) => {
                        for new_peer in new_peers {
                            if peer_manager.add_peer(new_peer.clone()).await {
                                eprintln!("[peer] Discovered new peer: {}", new_peer);
                            }
                        }
                    }
                    Err(_) => {}
                }
            }

            // Auto-discover peer names by querying their /api/stats
            let unnamed_peers: Vec<String> = {
                let names = peer_manager.peer_names.read().await;
                let peers = peer_manager.peers.read().await;
                peers.iter().filter(|p| !names.contains_key(*p)).cloned().collect()
            };
            for peer_url in &unnamed_peers {
                let stats_url = format!("{}/stats", peer_url);
                let client = http();
                if let Ok(resp) = client.get(&stats_url).timeout(Duration::from_secs(3)).send().await {
                    if let Ok(data) = resp.json::<serde_json::Value>().await {
                        if let Some(name) = data.get("node_name").or_else(|| data.get("nodeName")).and_then(|v| v.as_str()) {
                            if !name.is_empty() {
                                peer_manager.set_peer_name(peer_url, name.to_string()).await;
                                eprintln!("[peer] Discovered name for {}: {}", peer_url, name);
                            }
                        }
                    }
                }
            }
        }
    }
}

/// Blocks waiting for one peer beyond which the queue is emptied: the peer is too far behind to
/// be fed block by block and catches up with its own sync.
const BLOCK_PUSH_QUEUE_MAX: usize = 64;

static BLOCK_PUSH_QUEUED: std::sync::OnceLock<std::sync::Mutex<HashMap<String, usize>>> = std::sync::OnceLock::new();

/// Send a new block to all peers.
///
/// Each peer has its own queue and receives blocks one at a time, in the order they were
/// produced: block N + 1 is sent after the peer answered for block N. Sending every block in
/// its own task let a later block overtake an earlier one; the peer refused it (no parent yet),
/// missed it for good and had to ask for the whole range again, at the moment the producer was
/// busiest.
pub async fn broadcast_block(peers: &[String], block: &BlockV1) {
    static QUEUES: std::sync::OnceLock<std::sync::Mutex<HashMap<String, tokio::sync::mpsc::UnboundedSender<BlockV1>>>> = std::sync::OnceLock::new();
    let queues = QUEUES.get_or_init(|| std::sync::Mutex::new(HashMap::new()));
    let counts = BLOCK_PUSH_QUEUED.get_or_init(|| std::sync::Mutex::new(HashMap::new()));
    for peer in peers {
        let sender = {
            let mut queues = queues.lock().unwrap_or_else(|p| p.into_inner());
            queues.entry(peer.clone()).or_insert_with(|| {
                let (sender, receiver) = tokio::sync::mpsc::unbounded_channel();
                tokio::spawn(block_push_loop(peer.clone(), receiver));
                sender
            }).clone()
        };
        if sender.send(block.clone()).is_ok() {
            *counts.lock().unwrap_or_else(|p| p.into_inner()).entry(peer.clone()).or_insert(0) += 1;
        }
    }
}

/// What to do with the blocks still queued for a peer after one was sent. Pure, for the test.
/// A peer that did not take a block, or did not answer, will not take the ones after it either.
fn drop_rest_after(taken: bool, queued: usize) -> bool {
    !taken || queued > BLOCK_PUSH_QUEUE_MAX
}

async fn block_push_loop(peer: String, mut receiver: tokio::sync::mpsc::UnboundedReceiver<BlockV1>) {
    let url = format!("{}/blocks/import", peer);
    let counts = BLOCK_PUSH_QUEUED.get_or_init(|| std::sync::Mutex::new(HashMap::new()));
    let took_one = |n: usize| {
        let mut counts = counts.lock().unwrap_or_else(|p| p.into_inner());
        let c = counts.entry(peer.clone()).or_insert(0);
        *c = c.saturating_sub(n);
        *c
    };
    while let Some(block) = receiver.recv().await {
        let queued = took_one(1);
        let height = block.header.height;
        let taken = match http().post(&url).json(&block).timeout(Duration::from_secs(10)).send().await {
            Ok(res) if res.status().is_success() => {
                // The route answers 200 with `success: false` when the peer did not take the block.
                let taken = res.json::<serde_json::Value>().await.ok().and_then(|v| v.get("success").and_then(|s| s.as_bool())).unwrap_or(true);
                if taken {
                    eprintln!("[peer] Broadcast block {} to {}", height, url);
                } else {
                    eprintln!("[peer] {} did not take block {} (it will sync)", url, height);
                }
                taken
            }
            Ok(res) => { eprintln!("[peer] Failed to broadcast to {}: {}", url, res.status()); false }
            Err(e) => { eprintln!("[peer] Failed to broadcast to {}: {}", url, e); false }
        };
        if drop_rest_after(taken, queued) {
            let mut dropped = 0usize;
            while receiver.try_recv().is_ok() { dropped += 1; }
            took_one(dropped);
        }
    }
}

use quantum_vault_types::TxV1;

/// One HTTP client for everything this node sends to peers: connections are kept open and
/// reused (a client per request opened a new connection, and for https a new TLS session, for
/// every transaction).
fn http() -> &'static reqwest::Client {
    static CLIENT: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
    // A peer that does not answer the connection attempt (switched off, or behind a firewall that
    // drops packets) is given up after PEER_CONNECT_TIMEOUT. Without a limit the attempt lasts
    // as long as the operating system retries, about two minutes, and everything queued behind
    // it waits.
    CLIENT.get_or_init(|| reqwest::Client::builder().connect_timeout(PEER_CONNECT_TIMEOUT).build().unwrap_or_else(|_| reqwest::Client::new()))
}

/// How long a connection attempt to a peer may take.
pub(crate) const PEER_CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
/// How long one page of blocks from a peer may take, connection and body together.
const SYNC_PAGE_TIMEOUT: Duration = Duration::from_secs(90);

/// Most transactions in one `/tx/broadcast-batch` request (the receiving route refuses more).
pub const TX_GOSSIP_BATCH_MAX: usize = 64;
/// Transactions waiting to be forwarded beyond which new ones are not queued. Forwarding is best
/// effort: a peer also learns every transaction from the block that carries it.
const TX_GOSSIP_QUEUE_MAX: usize = 20_000;
/// How long forwarding waits for more transactions before sending what it has.
const TX_GOSSIP_LINGER: Duration = Duration::from_millis(25);
/// A peer that refused the batch route (an older release, or a proxy) gets single requests
/// until this much time has passed.
const TX_GOSSIP_BATCH_RETRY: Duration = Duration::from_secs(600);

static TX_GOSSIP_QUEUED: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

/// Forward a transaction to all peers.
///
/// The transaction is queued; a background task sends what has gathered to each peer in one
/// `/tx/broadcast-batch` request (single `/tx/broadcast` requests to a peer without that route).
/// One request per transaction per peer made forwarding, not block production, the limit on how
/// many transactions a node could take.
pub fn broadcast_tx(peers: &[String], tx: &TxV1) {
    use std::sync::atomic::Ordering;
    if peers.is_empty() {
        return;
    }
    static QUEUE: std::sync::OnceLock<tokio::sync::mpsc::UnboundedSender<(Vec<String>, TxV1)>> = std::sync::OnceLock::new();
    let queue = QUEUE.get_or_init(|| {
        let (sender, receiver) = tokio::sync::mpsc::unbounded_channel();
        tokio::spawn(tx_gossip_loop(receiver));
        sender
    });
    if TX_GOSSIP_QUEUED.load(Ordering::Relaxed) >= TX_GOSSIP_QUEUE_MAX {
        return;
    }
    if queue.send((peers.to_vec(), tx.clone())).is_ok() {
        TX_GOSSIP_QUEUED.fetch_add(1, Ordering::Relaxed);
    }
}

/// Group queued transactions by peer, keeping their order. Pure, for the test.
fn group_by_peer(items: Vec<(Vec<String>, TxV1)>) -> Vec<(String, Vec<TxV1>)> {
    let mut order: Vec<String> = Vec::new();
    let mut by_peer: HashMap<String, Vec<TxV1>> = HashMap::new();
    for (peers, tx) in items {
        for peer in peers {
            if !by_peer.contains_key(&peer) { order.push(peer.clone()); }
            by_peer.entry(peer).or_default().push(tx.clone());
        }
    }
    order.into_iter().map(|p| { let txs = by_peer.remove(&p).unwrap_or_default(); (p, txs) }).collect()
}

async fn tx_gossip_loop(mut receiver: tokio::sync::mpsc::UnboundedReceiver<(Vec<String>, TxV1)>) {
    use std::sync::atomic::Ordering;
    // peer → when the batch route may be tried again
    let no_batch: Arc<RwLock<HashMap<String, Instant>>> = Arc::new(RwLock::new(HashMap::new()));
    while let Some(first) = receiver.recv().await {
        sleep(TX_GOSSIP_LINGER).await;
        let mut items = vec![first];
        while items.len() < 1024 {
            match receiver.try_recv() { Ok(item) => items.push(item), Err(_) => break }
        }
        TX_GOSSIP_QUEUED.fetch_sub(items.len().min(TX_GOSSIP_QUEUED.load(Ordering::Relaxed)), Ordering::Relaxed);
        for (peer, txs) in group_by_peer(items) {
            let no_batch = no_batch.clone();
            tokio::spawn(async move {
                let mut sent = 0usize;
                for chunk in txs.chunks(TX_GOSSIP_BATCH_MAX) {
                    let singles = no_batch.read().await.get(&peer).map(|until| Instant::now() < *until).unwrap_or(false);
                    if !singles {
                        match http().post(format!("{}/tx/broadcast-batch", peer)).json(&chunk).timeout(Duration::from_secs(10)).send().await {
                            Ok(res) if res.status().is_success() => { sent += chunk.len(); continue; }
                            // no such route there (older release) or a proxy that refuses it
                            Ok(res) if matches!(res.status().as_u16(), 403 | 404 | 405) => {
                                no_batch.write().await.insert(peer.clone(), Instant::now() + TX_GOSSIP_BATCH_RETRY);
                            }
                            Ok(_) => continue,   // refused for another reason: not retried one by one
                            Err(_) => break,     // peer offline
                        }
                    }
                    for tx in chunk {
                        match http().post(format!("{}/tx/broadcast", peer)).json(tx).timeout(Duration::from_secs(5)).send().await {
                            Ok(res) if res.status().is_success() => sent += 1,
                            Ok(_) => {}          // peer may already have it
                            Err(_) => break,     // peer offline
                        }
                    }
                }
                if sent > 0 {
                    eprintln!("[peer] Forwarded {} transaction(s) to {}", sent, peer);
                }
            });
        }
    }
}

/// Forward an accepted shielded pool V2 transaction to every peer on `/shield-v2/submit`, the
/// route public proxies let through. A peer without that route (an older release) gets the
/// plain `/tx/broadcast` instead. Both are idempotent: a peer that already has the transaction
/// refuses it as a duplicate.
pub fn forward_shield_v2_tx(peers: &[String], tx: &TxV1) {
    for peer in peers {
        let base = peer.trim_end_matches('/').to_string();
        let tx_clone = tx.clone();
        tokio::spawn(async move {
            let client = http();
            let submit = client
                .post(format!("{}/shield-v2/submit", base))
                .json(&tx_clone)
                .timeout(Duration::from_secs(10))
                .send()
                .await;
            match submit {
                Ok(res) if res.status().is_success() => {
                    eprintln!("[peer] Forwarded shield_v2 tx ({}) to {}", tx_clone.tx_type, base);
                }
                Ok(res) if res.status() == reqwest::StatusCode::NOT_FOUND
                    || res.status() == reqwest::StatusCode::METHOD_NOT_ALLOWED => {
                    let _ = client
                        .post(format!("{}/tx/broadcast", base))
                        .json(&tx_clone)
                        .timeout(Duration::from_secs(10))
                        .send()
                        .await;
                }
                _ => {} // peer offline, already has it, or refused it
            }
        });
    }
}

#[cfg(test)]
mod gossip_tests {
    use super::*;

    fn tx(nonce: u64) -> TxV1 {
        TxV1 { version: 1, tx_type: "transfer".into(), from_pub_key: "aa".into(), nonce, payload: Default::default(), fee: 1.0, sig: String::new(), signed_payload: None }
    }

    #[test]
    fn queued_transactions_are_grouped_per_peer_in_order() {
        let (a, b) = ("http://a/api".to_string(), "http://b/api".to_string());
        let grouped = group_by_peer(vec![(vec![a.clone(), b.clone()], tx(1)), (vec![a.clone()], tx(2)), (vec![b.clone(), a.clone()], tx(3))]);
        let nonces = |p: &str| grouped.iter().find(|(peer, _)| peer == p).map(|(_, t)| t.iter().map(|x| x.nonce).collect::<Vec<_>>()).unwrap();
        assert_eq!(grouped.len(), 2);
        assert_eq!(nonces(&a), vec![1, 2, 3]);
        assert_eq!(nonces(&b), vec![1, 3]);
    }

    #[tokio::test]
    async fn a_node_does_not_keep_its_own_addresses_as_peers() {
        // the configured public URL is dropped from the initial list, in either spelling
        let pm = PeerManager::new(parse_peers("https://me.example,https://other.example/api"), Some("https://me.example/".into()), None);
        assert_eq!(pm.get_peers().await, vec!["https://other.example/api".to_string()]);
        assert!(!pm.add_peer("https://me.example".into()).await);
        assert!(!pm.add_peer("https://me.example/api".into()).await);
        // an address found to be this node is not added again
        pm.self_peers.write().await.insert("http://127.0.0.1:5101/api".into());
        assert!(!pm.add_peer("http://127.0.0.1:5101".into()).await);
        assert!(!pm.add_peer_with_name("http://127.0.0.1:5101/api".into(), Some("x".into())).await);
        assert!(pm.add_peer("https://third.example".into()).await);
    }
}

#[cfg(test)]
mod stall_tests {
    use super::*;

    /// A peer address that accepts no connection must cost seconds, not the operating system's
    /// two minutes: 10.255.255.1 is not routed, so the attempt gets no answer at all.
    #[tokio::test]
    async fn a_peer_that_does_not_answer_is_given_up_quickly() {
        let started = Instant::now();
        let result = fetch_blocks_from("http://10.255.255.1:5101/api", 0, 10).await;
        assert!(result.is_err());
        assert!(started.elapsed() < PEER_CONNECT_TIMEOUT + Duration::from_secs(3), "took {:?}", started.elapsed());
        let started = Instant::now();
        assert!(discover_peers("http://10.255.255.1:5101/api").await.is_err());
        assert!(started.elapsed() < Duration::from_secs(8), "took {:?}", started.elapsed());
    }

    #[test]
    fn a_peer_that_missed_a_block_is_not_sent_the_ones_after_it() {
        assert!(!drop_rest_after(true, 0));
        assert!(!drop_rest_after(true, BLOCK_PUSH_QUEUE_MAX));
        assert!(drop_rest_after(false, 3), "refused or unanswered: the rest cannot attach");
        assert!(drop_rest_after(true, BLOCK_PUSH_QUEUE_MAX + 1), "too far behind: let it sync");
    }

    /// Blocks reach a peer one at a time and in order, whatever the peer's answer times.
    #[tokio::test]
    async fn blocks_are_pushed_to_a_peer_in_order() {
        use std::sync::Mutex as StdMutex;
        let seen: Arc<StdMutex<Vec<u64>>> = Arc::new(StdMutex::new(Vec::new()));
        let seen_srv = seen.clone();
        let app = axum::Router::new().route("/api/blocks/import", axum::routing::post(move |axum::Json(b): axum::Json<BlockV1>| {
            let seen = seen_srv.clone();
            async move {
                // the earlier a block, the slower the answer: unordered sending would reorder them
                sleep(Duration::from_millis(60u64.saturating_sub(b.header.height * 10))).await;
                seen.lock().unwrap().push(b.header.height);
                axum::Json(serde_json::json!({"success": true}))
            }
        }));
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let peer = format!("http://{}/api", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::Server::from_tcp(listener).unwrap().serve(app.into_make_service()).await.unwrap(); });
        let mut block: BlockV1 = serde_json::from_value(serde_json::json!({
            "version": 1, "txs": [], "proposer_sig": "", "hash": "",
            "header": {"version": 1, "chain_id": "test", "height": 0, "time": 0, "prev_hash": "", "tx_hash": "", "proposer_pub_key": ""}
        })).unwrap();
        for h in 1..=5u64 { block.header.height = h; broadcast_block(&[peer.clone()], &block).await; }
        for _ in 0..100 { if seen.lock().unwrap().len() == 5 { break; } sleep(Duration::from_millis(50)).await; }
        assert_eq!(*seen.lock().unwrap(), vec![1, 2, 3, 4, 5]);
    }

    #[tokio::test]
    async fn the_sync_loop_can_be_woken() {
        let pm = PeerManager::new(vec![], None, None);
        pm.wake_sync();
        // a wake that came before the loop waits is kept, not lost
        tokio::time::timeout(Duration::from_millis(200), pm.sync_wake.notified()).await.expect("woken");
    }
}
