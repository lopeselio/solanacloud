use anchor_lang::prelude::*;

use crate::{errors::AiCloudError, events::EnclaveRegistered, state::*};

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct RegisterEnclaveArgs {
    pub signer: Pubkey,
    pub model: String,
    pub endpoint: String,
    pub price_per_thousand_tokens: u64,
}

#[derive(Accounts)]
pub struct RegisterEnclave<'info> {
    #[account(mut)]
    pub operator: Signer<'info>,
    #[account(
        seeds = [MEASUREMENT_SEED, measurement.hash.as_ref()],
        bump = measurement.bump,
        constraint = measurement.approved @ AiCloudError::MeasurementNotApproved,
    )]
    pub measurement: Account<'info, Measurement>,
    /// Enclaves are listed under a provider, which carries the reputation.
    #[account(
        seeds = [PROVIDER_SEED, operator.key().as_ref()],
        bump = provider.bump,
        has_one = operator @ AiCloudError::Unauthorized,
    )]
    pub provider: Account<'info, Provider>,
    #[account(
        init,
        payer = operator,
        space = 8 + Enclave::INIT_SPACE,
        seeds = [ENCLAVE_SEED, operator.key().as_ref()],
        bump,
    )]
    pub enclave: Account<'info, Enclave>,
    pub system_program: Program<'info, System>,
}

pub fn register(ctx: Context<RegisterEnclave>, args: RegisterEnclaveArgs) -> Result<()> {
    require!(args.model.len() <= MAX_MODEL_LEN, AiCloudError::StringTooLong);
    require!(args.endpoint.len() <= MAX_ENDPOINT_LEN, AiCloudError::StringTooLong);

    let e = &mut ctx.accounts.enclave;
    e.operator = ctx.accounts.operator.key();
    e.signer = args.signer;
    e.measurement = ctx.accounts.measurement.hash;
    e.model = args.model;
    e.endpoint = args.endpoint;
    e.price_per_thousand_tokens = args.price_per_thousand_tokens;
    e.active = true;
    e.bump = ctx.bumps.enclave;

    emit!(EnclaveRegistered {
        enclave: e.key(),
        operator: e.operator,
        signer: e.signer,
        measurement: e.measurement,
    });
    Ok(())
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct UpdateEnclaveArgs {
    pub endpoint: Option<String>,
    pub price_per_thousand_tokens: Option<u64>,
    pub active: Option<bool>,
}

#[derive(Accounts)]
pub struct UpdateEnclave<'info> {
    pub operator: Signer<'info>,
    #[account(
        mut,
        seeds = [ENCLAVE_SEED, operator.key().as_ref()],
        bump = enclave.bump,
        has_one = operator @ AiCloudError::Unauthorized,
    )]
    pub enclave: Account<'info, Enclave>,
}

/// Updates operational fields. Changing the signer or measurement requires
/// re-registration, since both are bound to a fresh attestation.
pub fn update(ctx: Context<UpdateEnclave>, args: UpdateEnclaveArgs) -> Result<()> {
    let e = &mut ctx.accounts.enclave;
    if let Some(endpoint) = args.endpoint {
        require!(endpoint.len() <= MAX_ENDPOINT_LEN, AiCloudError::StringTooLong);
        e.endpoint = endpoint;
    }
    if let Some(price) = args.price_per_thousand_tokens {
        e.price_per_thousand_tokens = price;
    }
    if let Some(active) = args.active {
        e.active = active;
    }
    Ok(())
}

#[derive(Accounts)]
pub struct DeregisterEnclave<'info> {
    #[account(mut)]
    pub operator: Signer<'info>,
    #[account(
        mut,
        close = operator,
        seeds = [ENCLAVE_SEED, operator.key().as_ref()],
        bump = enclave.bump,
        has_one = operator @ AiCloudError::Unauthorized,
    )]
    pub enclave: Account<'info, Enclave>,
}

pub fn deregister(_ctx: Context<DeregisterEnclave>) -> Result<()> {
    Ok(())
}
