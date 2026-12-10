use anchor_lang::prelude::*;

use crate::{errors::AiCloudError, events::MeasurementUpdated, state::*};

#[derive(Accounts)]
#[instruction(hash: [u8; 32])]
pub struct ApproveMeasurement<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(
        seeds = [CONFIG_SEED],
        bump = config.bump,
        has_one = admin @ AiCloudError::Unauthorized,
    )]
    pub config: Account<'info, Config>,
    #[account(
        init,
        payer = admin,
        space = 8 + Measurement::INIT_SPACE,
        seeds = [MEASUREMENT_SEED, hash.as_ref()],
        bump,
    )]
    pub measurement: Account<'info, Measurement>,
    pub system_program: Program<'info, System>,
}

pub fn approve(ctx: Context<ApproveMeasurement>, hash: [u8; 32], label: String) -> Result<()> {
    require!(label.len() <= MAX_LABEL_LEN, AiCloudError::StringTooLong);
    let m = &mut ctx.accounts.measurement;
    m.hash = hash;
    m.approved = true;
    m.label = label;
    m.bump = ctx.bumps.measurement;
    emit!(MeasurementUpdated { hash, approved: true });
    Ok(())
}

#[derive(Accounts)]
pub struct SetMeasurementApproval<'info> {
    pub admin: Signer<'info>,
    #[account(
        seeds = [CONFIG_SEED],
        bump = config.bump,
        has_one = admin @ AiCloudError::Unauthorized,
    )]
    pub config: Account<'info, Config>,
    #[account(
        mut,
        seeds = [MEASUREMENT_SEED, measurement.hash.as_ref()],
        bump = measurement.bump,
    )]
    pub measurement: Account<'info, Measurement>,
}

/// Revoke (or re-approve) a measurement, e.g. after a vulnerability in the image.
pub fn set_approval(ctx: Context<SetMeasurementApproval>, approved: bool) -> Result<()> {
    let m = &mut ctx.accounts.measurement;
    m.approved = approved;
    emit!(MeasurementUpdated { hash: m.hash, approved });
    Ok(())
}
