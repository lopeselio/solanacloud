use anchor_lang::prelude::*;

#[event]
pub struct MeasurementUpdated {
    pub hash: [u8; 32],
    pub approved: bool,
}

#[event]
pub struct EnclaveRegistered {
    pub enclave: Pubkey,
    pub operator: Pubkey,
    pub signer: Pubkey,
    pub measurement: [u8; 32],
}

#[event]
pub struct SessionFunded {
    pub session: Pubkey,
    pub deposited: u64,
    pub expires_at: i64,
}

#[event]
pub struct UsageSettled {
    pub session: Pubkey,
    pub cumulative_spent: u64,
    pub delta: u64,
}

#[event]
pub struct SessionClosed {
    pub session: Pubkey,
    pub refunded: u64,
    /// Recorded spend paid to the operator by the close itself (net settlement).
    pub paid_at_close: u64,
}

#[event]
pub struct UsageRecorded {
    pub session: Pubkey,
    pub cumulative_spent: u64,
}

#[event]
pub struct SessionDelegated {
    pub session: Pubkey,
    pub validator: Option<Pubkey>,
}

#[event]
pub struct ProviderRegistered {
    pub provider: Pubkey,
    pub operator: Pubkey,
}
