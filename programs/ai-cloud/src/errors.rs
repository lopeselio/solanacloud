use anchor_lang::prelude::*;

#[error_code]
pub enum AiCloudError {
    #[msg("Signer is not authorized for this action")]
    Unauthorized,
    #[msg("Enclave measurement is not approved")]
    MeasurementNotApproved,
    #[msg("Enclave is not active")]
    EnclaveInactive,
    #[msg("String exceeds maximum length")]
    StringTooLong,
    #[msg("Amount must be greater than zero")]
    InvalidAmount,
    #[msg("Session duration must be positive")]
    InvalidDuration,
    #[msg("Cumulative spend must not decrease")]
    SpendNotMonotonic,
    #[msg("Cumulative spend exceeds session deposit")]
    ExceedsDeposit,
    #[msg("Session has not expired yet")]
    SessionNotExpired,
    #[msg("Session has expired")]
    SessionExpired,
    #[msg("Arithmetic overflow")]
    Overflow,
}
