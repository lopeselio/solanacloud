use anchor_lang::prelude::*;

pub const CONFIG_SEED: &[u8] = b"config";
pub const MEASUREMENT_SEED: &[u8] = b"measurement";
pub const ENCLAVE_SEED: &[u8] = b"enclave";
pub const SESSION_SEED: &[u8] = b"session";
pub const PROVIDER_SEED: &[u8] = b"provider";

pub const MAX_LABEL_LEN: usize = 32;
pub const MAX_MODEL_LEN: usize = 64;
pub const MAX_ENDPOINT_LEN: usize = 128;
pub const MAX_NAME_LEN: usize = 32;
pub const MAX_URL_LEN: usize = 128;

/// After expiry, the operator has this long to settle before the user can close.
pub const SETTLE_GRACE_SECS: i64 = 60 * 60;

/// Global program configuration.
#[account]
#[derive(InitSpace)]
pub struct Config {
    pub admin: Pubkey,
    pub bump: u8,
}

/// An approved enclave image. `hash` is the SHA-256 of the TEE measurement
/// (e.g. TDX MRTD/RTMRs + GPU firmware) produced by a reproducible build.
#[account]
#[derive(InitSpace)]
pub struct Measurement {
    pub hash: [u8; 32],
    pub approved: bool,
    #[max_len(MAX_LABEL_LEN)]
    pub label: String,
    pub bump: u8,
}

/// A marketplace provider: one per operator, kept across enclave
/// re-registrations so reputation survives image upgrades. Only the program
/// writes the counters, from sessions it escrows and receipts it verifies.
#[account]
#[derive(InitSpace)]
pub struct Provider {
    pub operator: Pubkey,
    #[max_len(MAX_NAME_LEN)]
    pub name: String,
    #[max_len(MAX_URL_LEN)]
    pub url: String,
    pub registered_at: i64,
    /// Sessions users have funded against this provider's enclaves.
    pub sessions_opened: u64,
    /// Settlements that paid out against a verified enclave receipt.
    pub settlements: u64,
    /// Total lamports earned through verified receipts.
    pub lamports_earned: u64,
    pub last_settled_at: i64,
    pub bump: u8,
}

/// A running enclave operated by `operator`.
#[account]
#[derive(InitSpace)]
pub struct Enclave {
    pub operator: Pubkey,
    /// ed25519 key generated inside the TEE; signs usage receipts and is bound
    /// to the attestation report's user data.
    pub signer: Pubkey,
    pub measurement: [u8; 32],
    #[max_len(MAX_MODEL_LEN)]
    pub model: String,
    #[max_len(MAX_ENDPOINT_LEN)]
    pub endpoint: String,
    /// Lamports charged per 1,000 tokens (prompt + completion).
    pub price_per_thousand_tokens: u64,
    pub active: bool,
    pub bump: u8,
}

/// Escrowed usage session between a user and an enclave.
/// Lamports held = rent + (deposited - spent).
#[account]
#[derive(InitSpace)]
pub struct Session {
    pub user: Pubkey,
    pub enclave: Pubkey,
    /// Copied from the enclave at open time so the session can be settled or
    /// closed even if the enclave is later deregistered.
    pub operator: Pubkey,
    /// Enclave receipt-signing key at open time. `settle_usage` only pays out
    /// against receipts signed by this key.
    pub signer: Pubkey,
    pub deposited: u64,
    pub spent: u64,
    pub expires_at: i64,
    pub bump: u8,
}
