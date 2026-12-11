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
    /// Cumulative cost proven by enclave-signed receipts.
    pub spent: u64,
    /// Lamports already transferred to the operator. `paid <= spent <= deposited`.
    /// Inside a private rollup `spent` grows while `paid` stays put; the
    /// difference is paid out on the base layer when the session is closed.
    pub paid: u64,
    pub expires_at: i64,
    pub bump: u8,
}

impl Session {
    /// Applies a verified receipt: checks it is for this session and signer and
    /// advances `spent`. Replaying an older receipt is a no-op.
    pub fn apply_receipt(&mut self, session_key: Pubkey, receipt: &crate::receipt::VerifiedReceipt) -> Result<u64> {
        use crate::errors::AiCloudError;
        require_keys_eq!(receipt.signer, self.signer, AiCloudError::ReceiptSignerMismatch);
        require_keys_eq!(receipt.session, session_key, AiCloudError::ReceiptSessionMismatch);
        let cumulative = receipt.cumulative_cost;
        require!(cumulative >= self.spent, AiCloudError::SpendNotMonotonic);
        require!(cumulative <= self.deposited, AiCloudError::ExceedsDeposit);
        self.spent = cumulative;
        Ok(cumulative)
    }

    /// Lamports owed to the operator that have not been transferred yet.
    pub fn unpaid(&self) -> u64 {
        self.spent.saturating_sub(self.paid)
    }
}

/// Members of a private session's ephemeral permission: the user and the operator.
pub const SESSION_PERMISSION_MEMBERS: usize = 2;
