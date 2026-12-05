//! Solana bridge verification: SOL → qSOL (deposit) and qSOL → SOL payout verification.
//!
//! Built on the Bitcoin bridge's pattern (`bridge_btc.rs`), not the EVM one: there is NO on-chain
//! program. Each user gets their own deposit address (derived by the relayer, registered with the
//! daemon, bound to one RougeChain recipient); the daemon only watches. Withdrawals are paid by an
//! external relayer from a custody wallet and verified here before they are marked fulfilled.
//!
//! What a deposit is. Solana is account-based, so a deposit is not an "output": it is the NET
//! lamport change of the watched address in one finalized, successful transaction, read from that
//! transaction's own `preBalances` / `postBalances`. Only a positive change counts, so the
//! relayer's sweep out of the address (a negative change) can never be mistaken for a deposit.
//! SPL tokens and wrapped SOL live in separate token accounts and are ignored.
//!
//! Safety properties, mirroring the BTC bridge:
//!
//!   1. **Recipient binding.** The credited recipient is the one bound to the deposit address in
//!      the daemon's own store. Nothing a depositor or a third party submits can redirect a mint.
//!
//!   2. **Finalized only.** Every read uses commitment `finalized` (a rooted, irreversible slot).
//!      There is no confirmation count to tune and nothing can be minted on a fork.
//!
//!   3. **Two-provider cross-check.** A deposit is credited only when two independent RPC
//!      providers return the same transaction with the same lamport change in the same slot. If
//!      the second provider is missing or unreachable we fail CLOSED (credit is delayed, never
//!      lost) unless `QV_SOL_ALLOW_SINGLE_PROVIDER=true`.
//!
//!   4. **Payout bound to its withdrawal.** A payout must carry the withdrawal's id in a Memo
//!      instruction, be signed by custody, and pay the destination the owed lamports (or the owed
//!      lamports minus that transaction's own network fee, capped). One payment can therefore
//!      never settle two withdrawals.
//!
//! The daemon holds NO Solana key. Units: 1 qSOL unit == 1 lamport (9 decimals), exact, no dust.

use serde::Deserialize;

pub const QSOL_SYMBOL: &str = "qSOL";

/// The SPL Memo program (v2). A payout names its withdrawal in one instruction of this program.
pub const MEMO_PROGRAM_ID: &str = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";

/// Smallest deposit that is credited (lamports). Smaller transfers are ignored: every credit is a
/// RougeChain transaction, so this is what stops dust from being turned into chain spam.
pub const DEFAULT_MIN_DEPOSIT_LAMPORTS: u64 = 1_000_000; // 0.001 SOL
/// Flat fee kept from each deposit (lamports). It pays for moving the deposit into custody, so the
/// bridge stays fully backed: qSOL minted = lamports received − this fee.
pub const DEFAULT_DEPOSIT_FEE_LAMPORTS: u64 = 10_000; // 0.00001 SOL
/// Smallest qSOL withdrawal admitted (lamports). Kept above Solana's rent-exempt minimum for an
/// empty account (890 880 lamports) with room for the network fee, so a payout to a brand-new
/// address cannot fail.
pub const DEFAULT_MIN_WITHDRAW_LAMPORTS: u64 = 2_000_000; // 0.002 SOL
/// Largest network fee a payout may deduct from what the withdrawer receives (lamports).
pub const DEFAULT_MAX_NETWORK_FEE_LAMPORTS: u64 = 100_000; // 0.0001 SOL
/// Newest Solana transaction format this code reads. Mainnet carries legacy, v0 and v1
/// transactions; all three report accounts and balances in the same shape. A provider refuses to
/// return a NEWER format than this, so such a deposit is never credited by mistake: it stays
/// uncredited (and logged) until this is raised.
const MAX_TRANSACTION_VERSION: u8 = 1;
/// How many of an address's newest transactions one scan looks at.
const SCAN_SIGNATURE_LIMIT: u32 = 50;

// ── Configuration ──

fn env_u64(name: &str, default: u64) -> u64 {
    std::env::var(name).ok().and_then(|v| v.trim().parse().ok()).unwrap_or(default)
}

/// Custody address withdrawals are paid from. From `QV_BRIDGE_SOL_CUSTODY`. Unset, empty or not a
/// valid Solana address disables the Solana bridge (fail closed). Watch-only: no key is held here.
pub fn sol_custody_address() -> Option<String> {
    let a = std::env::var("QV_BRIDGE_SOL_CUSTODY").ok()?.trim().to_string();
    if validate_sol_address(&a).is_ok() { Some(a) } else { None }
}

/// Solana cluster: "mainnet" (default), "devnet" or "testnet". From `QV_BRIDGE_SOL_NETWORK`.
pub fn sol_network() -> String {
    std::env::var("QV_BRIDGE_SOL_NETWORK")
        .ok()
        .map(|s| s.trim().to_lowercase())
        .filter(|s| s == "mainnet" || s == "devnet" || s == "testnet")
        .unwrap_or_else(|| "mainnet".to_string())
}

pub fn sol_min_deposit_lamports() -> u64 {
    env_u64("QV_BRIDGE_SOL_MIN_DEPOSIT_LAMPORTS", DEFAULT_MIN_DEPOSIT_LAMPORTS)
}
pub fn sol_deposit_fee_lamports() -> u64 {
    env_u64("QV_BRIDGE_SOL_DEPOSIT_FEE_LAMPORTS", DEFAULT_DEPOSIT_FEE_LAMPORTS)
}
pub fn sol_min_withdraw_lamports() -> u64 {
    env_u64("QV_BRIDGE_SOL_MIN_WITHDRAW_LAMPORTS", DEFAULT_MIN_WITHDRAW_LAMPORTS)
}
pub fn sol_max_network_fee_lamports() -> u64 {
    env_u64("QV_BRIDGE_SOL_MAX_NETWORK_FEE_LAMPORTS", DEFAULT_MAX_NETWORK_FEE_LAMPORTS)
}

fn allow_single_provider() -> bool {
    std::env::var("QV_SOL_ALLOW_SINGLE_PROVIDER").map(|v| v == "true").unwrap_or(false)
}

/// RPC endpoints to cross-check, primary first. `QV_SOL_RPC_PRIMARY` / `QV_SOL_RPC_SECONDARY`
/// override the defaults. Only mainnet has a default second provider; on devnet/testnet a second
/// one must be configured (or single-provider explicitly allowed).
fn rpc_bases() -> Vec<String> {
    let (d1, d2): (&str, Option<&str>) = match sol_network().as_str() {
        "devnet" => ("https://api.devnet.solana.com", None),
        "testnet" => ("https://api.testnet.solana.com", None),
        _ => ("https://api.mainnet-beta.solana.com", Some("https://solana-rpc.publicnode.com")),
    };
    let from_env = |name: &str| {
        std::env::var(name).ok().map(|s| s.trim().trim_end_matches('/').to_string()).filter(|s| !s.is_empty())
    };
    let mut bases = vec![from_env("QV_SOL_RPC_PRIMARY").unwrap_or_else(|| d1.to_string())];
    if let Some(s) = from_env("QV_SOL_RPC_SECONDARY").or_else(|| d2.map(str::to_string)) {
        bases.push(s);
    }
    bases
}

// ── Amount rules (pure) ──

/// qSOL to mint for a deposit of `lamports`: None when it is below the minimum (ignored), else
/// the deposit minus the flat deposit fee.
pub fn deposit_mint_units(lamports: u64, min_deposit: u64, deposit_fee: u64) -> Option<u64> {
    if lamports < min_deposit {
        return None;
    }
    let units = lamports.checked_sub(deposit_fee)?;
    if units == 0 { None } else { Some(units) }
}

/// API admission check for a qSOL withdrawal amount (lamports).
pub fn check_sol_withdraw_minimum(amount_lamports: u64, min_lamports: u64) -> Result<(), String> {
    if amount_lamports < min_lamports {
        return Err(format!(
            "qSOL withdrawal of {} lamports is below the minimum of {} lamports (the Solana network fee is deducted from the amount you receive)",
            amount_lamports, min_lamports
        ));
    }
    Ok(())
}

// ── Base58 / addresses ──

const B58: &[u8; 58] = b"123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

/// Decode a base58 (Bitcoin alphabet) string. None on any character outside the alphabet.
pub fn b58_decode(s: &str) -> Option<Vec<u8>> {
    let mut out: Vec<u8> = Vec::with_capacity(s.len());
    for c in s.bytes() {
        let mut carry = B58.iter().position(|&b| b == c)? as u32;
        for byte in out.iter_mut() {
            carry += (*byte as u32) * 58;
            *byte = (carry & 0xff) as u8;
            carry >>= 8;
        }
        while carry > 0 {
            out.push((carry & 0xff) as u8);
            carry >>= 8;
        }
    }
    // Each leading '1' is one leading zero byte.
    for _ in s.bytes().take_while(|&c| c == b'1') {
        out.push(0);
    }
    out.reverse();
    Some(out)
}

/// A Solana address is the base58 encoding of exactly 32 bytes (32–44 characters). Case matters:
/// it must never be lowercased.
pub fn validate_sol_address(addr: &str) -> Result<(), String> {
    if addr.is_empty() {
        return Err("empty Solana address".to_string());
    }
    if addr != addr.trim() || addr.len() < 32 || addr.len() > 44 {
        return Err("Solana address length is out of range".to_string());
    }
    match b58_decode(addr) {
        Some(b) if b.len() == 32 => Ok(()),
        Some(_) => Err("Solana address does not decode to 32 bytes".to_string()),
        None => Err("Solana address has invalid characters".to_string()),
    }
}

/// A transaction signature is the base58 encoding of exactly 64 bytes.
pub fn valid_signature(sig: &str) -> bool {
    sig.len() >= 64 && sig.len() <= 90 && matches!(b58_decode(sig), Some(b) if b.len() == 64)
}

/// A qSOL withdrawal destination: a valid address that is not the custody wallet itself (a
/// payout from custody to custody moves nothing and could not be verified).
pub fn validate_sol_destination(dest: &str, custody: Option<&str>) -> Result<(), String> {
    validate_sol_address(dest)?;
    if custody == Some(dest) {
        return Err("the destination is the bridge's own custody address".to_string());
    }
    Ok(())
}

// ── RPC response shapes (`getTransaction`, encoding "json") ──

#[derive(Deserialize, Debug, Clone, Default)]
struct LoadedAddresses {
    #[serde(default)]
    writable: Vec<String>,
    #[serde(default)]
    readonly: Vec<String>,
}

#[derive(Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
struct TxMeta {
    /// null on success.
    #[serde(default)]
    err: Option<serde_json::Value>,
    fee: u64,
    pre_balances: Vec<u64>,
    post_balances: Vec<u64>,
    #[serde(default)]
    loaded_addresses: Option<LoadedAddresses>,
}

#[derive(Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
struct MsgHeader {
    num_required_signatures: u8,
}

#[derive(Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
struct Instruction {
    program_id_index: usize,
    /// base58
    #[serde(default)]
    data: String,
}

#[derive(Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
struct Message {
    account_keys: Vec<String>,
    header: MsgHeader,
    #[serde(default)]
    instructions: Vec<Instruction>,
}

#[derive(Deserialize, Debug, Clone)]
struct TxBody {
    message: Message,
    #[serde(default)]
    signatures: Vec<String>,
}

/// One finalized transaction as an RPC provider reports it.
#[derive(Deserialize, Debug, Clone)]
pub struct SolTx {
    slot: u64,
    /// None when the provider has pruned the status metadata: treated as unverifiable.
    #[serde(default)]
    meta: Option<TxMeta>,
    transaction: TxBody,
}

#[derive(Deserialize, Debug, Clone)]
struct SignatureInfo {
    signature: String,
    #[serde(default)]
    err: Option<serde_json::Value>,
}

impl SolTx {
    fn meta(&self) -> Result<&TxMeta, String> {
        self.meta.as_ref().ok_or_else(|| "transaction has no status metadata".to_string())
    }

    /// Every account of the transaction in balance order: the message's static keys, then the
    /// addresses loaded from lookup tables (writable, then readonly). `preBalances` and
    /// `postBalances` are indexed exactly like this.
    fn account_keys(&self) -> Result<Vec<&str>, String> {
        let meta = self.meta()?;
        let mut keys: Vec<&str> = self.transaction.message.account_keys.iter().map(String::as_str).collect();
        if let Some(l) = &meta.loaded_addresses {
            keys.extend(l.writable.iter().map(String::as_str));
            keys.extend(l.readonly.iter().map(String::as_str));
        }
        if keys.len() != meta.pre_balances.len() || keys.len() != meta.post_balances.len() {
            return Err("transaction balances do not line up with its accounts".to_string());
        }
        Ok(keys)
    }

    /// Whether Solana recorded an error for the transaction (Err when that cannot be read).
    fn failed(&self) -> Result<bool, String> {
        Ok(!matches!(self.meta()?.err, None | Some(serde_json::Value::Null)))
    }

    fn succeeded(&self) -> Result<(), String> {
        if self.failed()? { Err("transaction failed on Solana".to_string()) } else { Ok(()) }
    }

    /// Net lamport change of `address` in this transaction; None if it is not one of its accounts.
    fn lamport_delta(&self, address: &str) -> Result<Option<i128>, String> {
        let keys = self.account_keys()?;
        let meta = self.meta()?;
        Ok(keys
            .iter()
            .position(|k| *k == address)
            .map(|i| meta.post_balances[i] as i128 - meta.pre_balances[i] as i128))
    }

    /// Lamports this transaction deposited into `address`: its net change, when positive, in a
    /// successful transaction. 0 for anything else (a sweep out, an unrelated mention).
    pub fn deposit_into(&self, address: &str) -> Result<u64, String> {
        self.succeeded()?;
        match self.lamport_delta(address)? {
            Some(d) if d > 0 => u64::try_from(d).map_err(|_| "deposit amount out of range".to_string()),
            _ => Ok(0),
        }
    }

    /// Every account whose balance rose in this successful transaction, with the rise.
    pub fn credited_accounts(&self) -> Result<Vec<(String, u64)>, String> {
        self.succeeded()?;
        let keys = self.account_keys()?;
        let meta = self.meta()?;
        Ok(keys
            .iter()
            .enumerate()
            .filter(|(i, _)| meta.post_balances[*i] > meta.pre_balances[*i])
            .map(|(i, k)| (k.to_string(), meta.post_balances[i] - meta.pre_balances[i]))
            .collect())
    }

    fn is_signer(&self, address: &str) -> bool {
        let n = self.transaction.message.header.num_required_signatures as usize;
        self.transaction.message.account_keys.iter().take(n).any(|k| k == address)
    }

    /// The UTF-8 texts of the transaction's top-level Memo instructions.
    fn memos(&self) -> Result<Vec<String>, String> {
        let keys = self.account_keys()?;
        Ok(self
            .transaction
            .message
            .instructions
            .iter()
            .filter(|ix| keys.get(ix.program_id_index).copied() == Some(MEMO_PROGRAM_ID))
            .filter_map(|ix| b58_decode(&ix.data))
            .filter_map(|b| String::from_utf8(b).ok())
            .collect())
    }
}

// ── HTTP ──

fn http_client() -> reqwest::Client {
    reqwest::Client::builder()
        .user_agent("RougeChain-bridge/1.0")
        .timeout(std::time::Duration::from_secs(15))
        .build()
        .unwrap_or_else(|_| reqwest::Client::new())
}

async fn rpc(
    client: &reqwest::Client,
    base: &str,
    method: &str,
    params: serde_json::Value,
) -> Result<serde_json::Value, String> {
    let body = serde_json::json!({ "jsonrpc": "2.0", "id": 1, "method": method, "params": params });
    let resp = client.post(base).json(&body).send().await.map_err(|e| format!("Solana RPC unreachable: {}", e.without_url()))?;
    if !resp.status().is_success() {
        return Err(format!("Solana RPC returned HTTP {}", resp.status()));
    }
    let v: serde_json::Value = resp.json().await.map_err(|e| format!("bad JSON from Solana RPC: {}", e.without_url()))?;
    if let Some(e) = v.get("error") {
        if !e.is_null() {
            return Err(format!("Solana RPC error: {}", e.get("message").and_then(|m| m.as_str()).unwrap_or("unknown")));
        }
    }
    v.get("result").cloned().ok_or_else(|| "Solana RPC response has no result".to_string())
}

/// A finalized transaction by signature; Ok(None) when the provider does not have it finalized.
/// The provider must return the transaction that was asked for (its first signature is checked).
async fn fetch_tx(client: &reqwest::Client, base: &str, signature: &str) -> Result<Option<SolTx>, String> {
    let result = rpc(
        client,
        base,
        "getTransaction",
        serde_json::json!([signature, { "encoding": "json", "commitment": "finalized", "maxSupportedTransactionVersion": MAX_TRANSACTION_VERSION }]),
    )
    .await?;
    if result.is_null() {
        return Ok(None);
    }
    let tx: SolTx = serde_json::from_value(result).map_err(|e| format!("bad transaction JSON from Solana RPC: {}", e))?;
    if tx.transaction.signatures.first().map(String::as_str) != Some(signature) {
        return Err("Solana RPC returned a different transaction than the one requested".to_string());
    }
    Ok(Some(tx))
}

/// The newest finalized, successful signatures that mention `address`.
async fn fetch_signatures(client: &reqwest::Client, base: &str, address: &str) -> Result<Vec<String>, String> {
    let result = rpc(
        client,
        base,
        "getSignaturesForAddress",
        serde_json::json!([address, { "limit": SCAN_SIGNATURE_LIMIT, "commitment": "finalized" }]),
    )
    .await?;
    let infos: Vec<SignatureInfo> =
        serde_json::from_value(result).map_err(|e| format!("bad signature list from Solana RPC: {}", e))?;
    Ok(infos
        .into_iter()
        .filter(|i| matches!(i.err, None | Some(serde_json::Value::Null)))
        .map(|i| i.signature)
        .collect())
}

// ── Deposits ──

/// A verified deposit into a watched address.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SolAddressDeposit {
    pub signature: String,
    pub address: String,
    /// Lamports the address gained in that transaction (before the deposit fee).
    pub lamports: u64,
    pub slot: u64,
}

/// The cross-check rule (pure): both providers must report the same positive lamport change for
/// `address` in the same slot.
fn agreed_deposit(primary: &SolTx, secondary: &SolTx, address: &str) -> Result<u64, String> {
    let a = primary.deposit_into(address)?;
    let b = secondary.deposit_into(address)?;
    if a != b {
        return Err(format!("provider disagreement on amount ({} vs {} lamports) — refusing to credit", a, b));
    }
    if primary.slot != secondary.slot {
        return Err("provider disagreement on the transaction's slot — refusing to credit".to_string());
    }
    Ok(a)
}

/// Fetch one transaction from the primary provider and, when it is a deposit for at least one
/// address accepted by `watched`, cross-check it on the second provider. Returns the verified
/// deposits (possibly none).
async fn verified_deposits_of(
    client: &reqwest::Client,
    bases: &[String],
    signature: &str,
    watched: &(dyn Fn(&str) -> bool + Sync),
) -> Result<Vec<SolAddressDeposit>, String> {
    let primary = match fetch_tx(client, &bases[0], signature).await? {
        Some(t) => t,
        None => return Err("transaction is not finalized yet (or unknown to the provider)".to_string()),
    };
    // A transaction that failed on Solana moved nothing; that is final. Anything else that
    // cannot be read (e.g. missing metadata) is an error, so it is retried, never written off.
    if primary.failed()? {
        return Ok(vec![]);
    }
    let candidates: Vec<(String, u64)> =
        primary.credited_accounts()?.into_iter().filter(|(a, _)| watched(a)).collect();
    if candidates.is_empty() {
        return Ok(vec![]);
    }
    let secondary = match bases.get(1) {
        Some(sec) => match fetch_tx(client, sec, signature).await {
            Ok(Some(t)) => Some(t),
            Ok(None) => return Err("second Solana provider does not have the transaction finalized yet".to_string()),
            Err(e) => {
                if allow_single_provider() { None } else { return Err(format!("second Solana provider could not confirm the deposit ({})", e)); }
            }
        },
        None => {
            if allow_single_provider() {
                None
            } else {
                return Err("no second Solana provider is configured (set QV_SOL_RPC_SECONDARY) — refusing to credit on a single source".to_string());
            }
        }
    };
    let mut out = Vec::new();
    for (address, lamports) in candidates {
        let lamports = match &secondary {
            Some(sec) => agreed_deposit(&primary, sec, &address)?,
            None => lamports,
        };
        if lamports > 0 {
            out.push(SolAddressDeposit { signature: signature.to_string(), address, lamports, slot: primary.slot });
        }
    }
    Ok(out)
}

/// Result of scanning one watched address.
pub struct AddressScan {
    /// Verified deposits into the address among its newest transactions.
    pub deposits: Vec<SolAddressDeposit>,
    /// Signatures that were examined and are NOT deposits into it (sweeps, mentions). A finalized
    /// transaction never changes, so the caller may skip these from now on.
    pub not_deposits: Vec<String>,
    /// Transactions that could not be verified this time (signature, reason). They are retried on
    /// the next scan; the caller should make a persistent one visible to the operator.
    pub unverified: Vec<(String, String)>,
}

/// Scan a watched deposit address: list its newest finalized transactions and verify every one
/// that `skip` does not already know. Provider trouble on one transaction leaves it for the next
/// cycle (`unverified`); it is never reported as "not a deposit".
pub async fn scan_sol_address_deposits(address: &str, skip: &(dyn Fn(&str) -> bool + Sync)) -> Result<AddressScan, String> {
    let bases = rpc_bases();
    let client = http_client();
    let signatures = fetch_signatures(&client, &bases[0], address).await?;
    let mut scan = AddressScan { deposits: vec![], not_deposits: vec![], unverified: vec![] };
    for sig in signatures {
        if skip(&sig) {
            continue;
        }
        match verified_deposits_of(&client, &bases, &sig, &|a| a == address).await {
            Ok(d) if d.is_empty() => scan.not_deposits.push(sig),
            Ok(d) => scan.deposits.extend(d),
            Err(e) => scan.unverified.push((sig, e)), // retried next cycle
        }
    }
    Ok(scan)
}

/// Verify the deposits one named transaction made into watched addresses (the manual-claim path,
/// for a deposit the periodic scan missed). `watched` says whether an address is an assigned
/// deposit address.
pub async fn verify_sol_deposit_tx(signature: &str, watched: &(dyn Fn(&str) -> bool + Sync)) -> Result<Vec<SolAddressDeposit>, String> {
    let signature = signature.trim();
    if !valid_signature(signature) {
        return Err("invalid Solana transaction signature".to_string());
    }
    verified_deposits_of(&http_client(), &rpc_bases(), signature, watched).await
}

// ── Payouts ──

/// Which rule accepted a payout.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PayoutRule {
    /// The destination received at least the full owed amount (custody paid the network fee).
    FullAmount,
    /// The destination received the owed amount minus this transaction's own network fee.
    FeeDeducted,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PayoutVerdict {
    pub paid_lamports: u64,
    pub fee_lamports: u64,
    pub rule: PayoutRule,
}

/// Pure payout acceptance rule. A payout settles the withdrawal `withdrawal_id` when:
///   * the transaction succeeded;
///   * `custody` signed it and its balance fell;
///   * it carries a Memo instruction whose text is exactly `withdrawal_id`;
///   * `dest` gained lamports, and EITHER gained ≥ `owed`, OR gained + the transaction's fee ≥
///     `owed` with that fee ≤ `max_fee`. The fee is the one Solana recorded for the transaction,
///     never a figure supplied by the relayer.
fn evaluate_payout(
    tx: &SolTx,
    custody: &str,
    dest: &str,
    owed: u64,
    max_fee: u64,
    withdrawal_id: &str,
) -> Result<PayoutVerdict, String> {
    tx.succeeded()?;
    if dest == custody {
        return Err("payout destination is the custody address".to_string());
    }
    if !tx.is_signer(custody) {
        return Err("payout was not signed by the custody address".to_string());
    }
    match tx.lamport_delta(custody)? {
        Some(d) if d < 0 => {}
        _ => return Err("payout did not come out of the custody address".to_string()),
    }
    if withdrawal_id.is_empty() || !tx.memos()?.iter().any(|m| m == withdrawal_id) {
        return Err("payout does not name this withdrawal in a memo".to_string());
    }
    let paid = match tx.lamport_delta(dest)? {
        Some(d) if d > 0 => u64::try_from(d).map_err(|_| "paid amount out of range".to_string())?,
        _ => return Err(format!("payout pays nothing to {}", dest)),
    };
    let fee = tx.meta()?.fee;
    if paid >= owed {
        return Ok(PayoutVerdict { paid_lamports: paid, fee_lamports: fee, rule: PayoutRule::FullAmount });
    }
    if fee > max_fee {
        return Err(format!(
            "payout network fee {} lamports exceeds the {} lamport cap (QV_BRIDGE_SOL_MAX_NETWORK_FEE_LAMPORTS)",
            fee, max_fee
        ));
    }
    if paid.saturating_add(fee) < owed {
        return Err(format!(
            "payout paid {} lamports to {} plus {} lamports network fee, less than the {} owed",
            paid, dest, fee, owed
        ));
    }
    Ok(PayoutVerdict { paid_lamports: paid, fee_lamports: fee, rule: PayoutRule::FeeDeducted })
}

/// Verify a qSOL → SOL payout before marking a withdrawal fulfilled: the transaction must be
/// finalized and pass `evaluate_payout`. Uses the primary provider, as the BTC bridge does: this
/// runs after the relayer already paid, and the payout is bounded by the burn that preceded it.
pub async fn verify_sol_payout(
    signature: &str,
    custody: &str,
    dest: &str,
    owed_lamports: u64,
    withdrawal_id: &str,
) -> Result<PayoutVerdict, String> {
    let signature = signature.trim();
    if !valid_signature(signature) {
        return Err("invalid Solana payout signature".to_string());
    }
    let bases = rpc_bases();
    let tx = fetch_tx(&http_client(), &bases[0], signature)
        .await?
        .ok_or("payout is not finalized yet")?;
    evaluate_payout(&tx, custody, dest, owed_lamports, sol_max_network_fee_lamports(), withdrawal_id)
}

#[cfg(test)]
mod tests {
    use super::*;

    const CUSTODY: &str = "4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T";
    const DEST: &str = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
    const DEPOSIT: &str = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";
    const OTHER: &str = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
    const SYSTEM: &str = "11111111111111111111111111111111";
    const WD: &str = "aa11aa11aa11aa11aa11aa11aa11aa11aa11aa11aa11aa11aa11aa11aa11aa11";

    fn b58_encode(bytes: &[u8]) -> String {
        let mut digits: Vec<u8> = vec![];
        for &b in bytes {
            let mut carry = b as u32;
            for d in digits.iter_mut() {
                carry += (*d as u32) << 8;
                *d = (carry % 58) as u8;
                carry /= 58;
            }
            while carry > 0 {
                digits.push((carry % 58) as u8);
                carry /= 58;
            }
        }
        let mut s: String = bytes.iter().take_while(|&&b| b == 0).map(|_| '1').collect();
        s.extend(digits.iter().rev().map(|&d| B58[d as usize] as char));
        s
    }

    /// A transaction over `keys` (first `signers` sign) with the given balances and optional memo.
    fn tx(keys: &[&str], signers: u8, pre: &[u64], post: &[u64], fee: u64, memo: Option<&str>) -> SolTx {
        let mut keys: Vec<String> = keys.iter().map(|s| s.to_string()).collect();
        let mut pre = pre.to_vec();
        let mut post = post.to_vec();
        let mut instructions = vec![];
        if let Some(m) = memo {
            keys.push(MEMO_PROGRAM_ID.to_string());
            pre.push(1);
            post.push(1);
            instructions.push(serde_json::json!({ "programIdIndex": keys.len() - 1, "accounts": [], "data": b58_encode(m.as_bytes()) }));
        }
        serde_json::from_value(serde_json::json!({
            "slot": 1000,
            "meta": { "err": null, "fee": fee, "preBalances": pre, "postBalances": post },
            "transaction": {
                "signatures": ["sig"],
                "message": { "accountKeys": keys, "header": { "numRequiredSignatures": signers }, "instructions": instructions }
            }
        }))
        .unwrap()
    }

    /// Custody pays `paid` to DEST with network fee `fee`, naming `memo`.
    fn payout(paid: u64, fee: u64, memo: Option<&str>) -> SolTx {
        tx(&[CUSTODY, DEST, SYSTEM], 1, &[10_000_000_000, 0, 1], &[10_000_000_000 - paid - fee, paid, 1], fee, memo)
    }

    #[test]
    fn base58_and_addresses() {
        assert_eq!(b58_decode(SYSTEM).unwrap(), vec![0u8; 32]);
        assert_eq!(b58_decode("2g").unwrap(), vec![0x61]); // "a"
        assert_eq!(b58_decode("StV1DL6CwTryKyV").unwrap(), b"hello world".to_vec());
        assert_eq!(b58_encode(b"hello world"), "StV1DL6CwTryKyV");
        assert!(b58_decode("0OIl").is_none());
        for a in [CUSTODY, DEST, DEPOSIT, OTHER, SYSTEM, MEMO_PROGRAM_ID] {
            assert!(validate_sol_address(a).is_ok(), "{a}");
            assert_eq!(b58_encode(&b58_decode(a).unwrap()), a);
        }
        assert!(validate_sol_address("").is_err());
        assert!(validate_sol_address("abc").is_err());
        assert!(validate_sol_address(&format!(" {}", DEST)).is_err());
        assert!(validate_sol_address("0x1234567890abcdef1234567890abcdef12345678").is_err());
        assert!(validate_sol_address("bc1q4963wmznu5xjqq623v5d34ne0w78p0g0e83vvc").is_err());
        // Lowercasing an address breaks it or changes it: it must be kept verbatim.
        assert_ne!(b58_decode(&DEST.to_lowercase()), b58_decode(DEST));
        assert!(validate_sol_destination(DEST, Some(CUSTODY)).is_ok());
        assert!(validate_sol_destination(CUSTODY, Some(CUSTODY)).is_err());
        assert!(!valid_signature(DEST));
        assert!(valid_signature(&b58_encode(&[7u8; 64])));
    }

    #[test]
    fn deposit_is_the_positive_net_change() {
        // OTHER sends 5 SOL to the deposit address.
        let t = tx(&[OTHER, DEPOSIT, SYSTEM], 1, &[9_000_000_000, 0, 1], &[3_999_995_000, 5_000_000_000, 1], 5_000, None);
        assert_eq!(t.deposit_into(DEPOSIT).unwrap(), 5_000_000_000);
        assert_eq!(t.deposit_into(OTHER).unwrap(), 0, "the sender's balance fell");
        assert_eq!(t.deposit_into(CUSTODY).unwrap(), 0, "not part of the transaction");
        assert_eq!(t.credited_accounts().unwrap(), vec![(DEPOSIT.to_string(), 5_000_000_000)]);
    }

    #[test]
    fn sweep_out_is_not_a_deposit_into_the_swept_address() {
        // The relayer sweeps the deposit address into custody.
        let t = tx(&[DEPOSIT, CUSTODY, SYSTEM], 1, &[5_000_000_000, 100, 1], &[0, 4_999_995_100, 1], 5_000, None);
        assert_eq!(t.deposit_into(DEPOSIT).unwrap(), 0);
        assert_eq!(t.credited_accounts().unwrap(), vec![(CUSTODY.to_string(), 4_999_995_000)]);
    }

    #[test]
    fn failed_or_malformed_transactions_credit_nothing() {
        let mut t = tx(&[OTHER, DEPOSIT, SYSTEM], 1, &[9, 0, 1], &[4, 5, 1], 0, None);
        t.meta.as_mut().unwrap().err = Some(serde_json::json!({ "InstructionError": [0, "Custom"] }));
        assert!(t.deposit_into(DEPOSIT).is_err());
        assert!(t.credited_accounts().is_err());
        let mut short = tx(&[OTHER, DEPOSIT, SYSTEM], 1, &[9, 0, 1], &[4, 5, 1], 0, None);
        short.meta.as_mut().unwrap().post_balances.pop();
        assert!(short.deposit_into(DEPOSIT).is_err(), "balances must line up with accounts");
        let mut pruned = tx(&[OTHER, DEPOSIT, SYSTEM], 1, &[9, 0, 1], &[4, 5, 1], 0, None);
        pruned.meta = None;
        assert!(pruned.deposit_into(DEPOSIT).is_err());
    }

    #[test]
    fn lookup_table_accounts_are_indexed_after_static_keys() {
        // DEPOSIT is loaded from an address lookup table (versioned transaction).
        let mut t = tx(&[OTHER, SYSTEM], 1, &[9_000, 1], &[3_000, 1], 0, None);
        let m = t.meta.as_mut().unwrap();
        m.loaded_addresses = Some(LoadedAddresses { writable: vec![DEPOSIT.to_string()], readonly: vec![CUSTODY.to_string()] });
        m.pre_balances.extend([0, 50]);
        m.post_balances.extend([6_000, 50]);
        assert_eq!(t.deposit_into(DEPOSIT).unwrap(), 6_000);
        assert_eq!(t.deposit_into(CUSTODY).unwrap(), 0);
    }

    #[test]
    fn providers_must_agree() {
        let a = tx(&[OTHER, DEPOSIT, SYSTEM], 1, &[9_000, 0, 1], &[3_000, 6_000, 1], 0, None);
        assert_eq!(agreed_deposit(&a, &a.clone(), DEPOSIT).unwrap(), 6_000);
        let lying = tx(&[OTHER, DEPOSIT, SYSTEM], 1, &[9_000, 0, 1], &[2_000, 7_000, 1], 0, None);
        assert!(agreed_deposit(&lying, &a, DEPOSIT).unwrap_err().contains("disagreement on amount"));
        let mut other_slot = a.clone();
        other_slot.slot = 1001;
        assert!(agreed_deposit(&a, &other_slot, DEPOSIT).unwrap_err().contains("slot"));
        let mut failed = a.clone();
        failed.meta.as_mut().unwrap().err = Some(serde_json::json!("AccountInUse"));
        assert!(agreed_deposit(&a, &failed, DEPOSIT).is_err());
    }

    #[test]
    fn deposit_amount_rules() {
        assert_eq!(deposit_mint_units(999_999, 1_000_000, 10_000), None, "below the minimum");
        assert_eq!(deposit_mint_units(1_000_000, 1_000_000, 10_000), Some(990_000));
        assert_eq!(deposit_mint_units(5_000_000_000, 1_000_000, 10_000), Some(4_999_990_000));
        assert_eq!(deposit_mint_units(10_000, 0, 10_000), None, "nothing left after the fee");
        assert_eq!(deposit_mint_units(5_000, 0, 10_000), None);
        assert!(check_sol_withdraw_minimum(1_999_999, 2_000_000).is_err());
        assert!(check_sol_withdraw_minimum(2_000_000, 2_000_000).is_ok());
    }

    #[test]
    fn fee_deducted_payout_is_accepted() {
        let v = evaluate_payout(&payout(1_995_000, 5_000, Some(WD)), CUSTODY, DEST, 2_000_000, 100_000, WD).unwrap();
        assert_eq!(v, PayoutVerdict { paid_lamports: 1_995_000, fee_lamports: 5_000, rule: PayoutRule::FeeDeducted });
    }

    #[test]
    fn full_amount_payout_is_accepted() {
        let v = evaluate_payout(&payout(2_000_000, 5_000, Some(WD)), CUSTODY, DEST, 2_000_000, 100_000, WD).unwrap();
        assert_eq!(v.rule, PayoutRule::FullAmount);
    }

    #[test]
    fn underpaying_or_overcharging_payouts_are_rejected() {
        let short = evaluate_payout(&payout(1_990_000, 5_000, Some(WD)), CUSTODY, DEST, 2_000_000, 100_000, WD).unwrap_err();
        assert!(short.contains("less than the 2000000 owed"), "{short}");
        let fee = evaluate_payout(&payout(1_800_000, 200_000, Some(WD)), CUSTODY, DEST, 2_000_000, 100_000, WD).unwrap_err();
        assert!(fee.contains("exceeds"), "{fee}");
        let nothing = tx(&[CUSTODY, OTHER, SYSTEM], 1, &[9_000_000, 0, 1], &[6_995_000, 2_000_000, 1], 5_000, Some(WD));
        assert!(evaluate_payout(&nothing, CUSTODY, DEST, 2_000_000, 100_000, WD).unwrap_err().contains("pays nothing"));
    }

    #[test]
    fn payout_must_name_its_withdrawal() {
        let no_memo = payout(1_995_000, 5_000, None);
        assert!(evaluate_payout(&no_memo, CUSTODY, DEST, 2_000_000, 100_000, WD).unwrap_err().contains("memo"));
        // A payment made for another withdrawal of the same amount to the same address.
        let other = payout(1_995_000, 5_000, Some("bb22"));
        assert!(evaluate_payout(&other, CUSTODY, DEST, 2_000_000, 100_000, WD).unwrap_err().contains("memo"));
        assert!(evaluate_payout(&payout(1_995_000, 5_000, Some(WD)), CUSTODY, DEST, 2_000_000, 100_000, "").is_err());
        // A memo must be a Memo-program instruction, not text carried by some other program.
        let mut fake = payout(1_995_000, 5_000, Some(WD));
        fake.transaction.message.account_keys[3] = OTHER.to_string();
        assert!(evaluate_payout(&fake, CUSTODY, DEST, 2_000_000, 100_000, WD).unwrap_err().contains("memo"));
    }

    #[test]
    fn payout_must_be_signed_and_funded_by_custody() {
        // Someone else pays the destination and names the withdrawal.
        let stranger = tx(&[OTHER, DEST, SYSTEM], 1, &[9_000_000, 0, 1], &[7_000_000, 1_995_000, 1], 5_000, Some(WD));
        assert!(evaluate_payout(&stranger, CUSTODY, DEST, 2_000_000, 100_000, WD).unwrap_err().contains("signed by the custody"));
        // Custody is mentioned but did not sign.
        let mentioned = tx(&[OTHER, CUSTODY, DEST], 1, &[9_000_000, 5, 0], &[7_000_000, 5, 1_995_000], 5_000, Some(WD));
        assert!(evaluate_payout(&mentioned, CUSTODY, DEST, 2_000_000, 100_000, WD).is_err());
        // Custody co-signs but its balance does not fall.
        let cosign = tx(&[OTHER, CUSTODY, DEST], 2, &[9_000_000, 5, 0], &[7_000_000, 5, 1_995_000], 5_000, Some(WD));
        assert!(evaluate_payout(&cosign, CUSTODY, DEST, 2_000_000, 100_000, WD).unwrap_err().contains("did not come out"));
        // A failed transaction pays nothing.
        let mut failed = payout(1_995_000, 5_000, Some(WD));
        failed.meta.as_mut().unwrap().err = Some(serde_json::json!("InsufficientFundsForRent"));
        assert!(evaluate_payout(&failed, CUSTODY, DEST, 2_000_000, 100_000, WD).is_err());
        assert!(evaluate_payout(&payout(1_995_000, 5_000, Some(WD)), CUSTODY, CUSTODY, 2_000_000, 100_000, WD).is_err());
    }

    #[test]
    fn defaults() {
        assert_eq!(DEFAULT_MIN_DEPOSIT_LAMPORTS, 1_000_000);
        assert_eq!(DEFAULT_DEPOSIT_FEE_LAMPORTS, 10_000);
        assert_eq!(DEFAULT_MIN_WITHDRAW_LAMPORTS, 2_000_000);
        assert_eq!(DEFAULT_MAX_NETWORK_FEE_LAMPORTS, 100_000);
        // A minimum withdrawal still clears Solana's rent-exempt minimum after the largest fee.
        assert!(DEFAULT_MIN_WITHDRAW_LAMPORTS - DEFAULT_MAX_NETWORK_FEE_LAMPORTS > 890_880);
    }
}
