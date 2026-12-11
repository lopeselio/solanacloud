use anchor_lang::prelude::*;
use anchor_lang::system_program::{transfer, Transfer};

use crate::{errors::AiCloudError, events::SessionFunded, state::*};

#[derive(Accounts)]
pub struct OpenSession<'info> {
    #[account(mut)]
    pub user: Signer<'info>,
    #[account(constraint = enclave.active @ AiCloudError::EnclaveInactive)]
    pub enclave: Account<'info, Enclave>,
    #[account(
        seeds = [MEASUREMENT_SEED, enclave.measurement.as_ref()],
        bump = measurement.bump,
        constraint = measurement.approved @ AiCloudError::MeasurementNotApproved,
    )]
    pub measurement: Account<'info, Measurement>,
    #[account(
        mut,
        seeds = [PROVIDER_SEED, enclave.operator.as_ref()],
        bump = provider.bump,
    )]
    pub provider: Account<'info, Provider>,
    #[account(
        init,
        payer = user,
        space = 8 + Session::INIT_SPACE,
        seeds = [SESSION_SEED, user.key().as_ref(), enclave.key().as_ref()],
        bump,
    )]
    pub session: Account<'info, Session>,
    pub system_program: Program<'info, System>,
}

pub fn open(ctx: Context<OpenSession>, amount: u64, duration_secs: i64) -> Result<()> {
    require!(amount > 0, AiCloudError::InvalidAmount);
    require!(duration_secs > 0, AiCloudError::InvalidDuration);

    let now = Clock::get()?.unix_timestamp;
    let expires_at = now.checked_add(duration_secs).ok_or(AiCloudError::Overflow)?;

    transfer(
        CpiContext::new(
            ctx.accounts.system_program.to_account_info(),
            Transfer {
                from: ctx.accounts.user.to_account_info(),
                to: ctx.accounts.session.to_account_info(),
            },
        ),
        amount,
    )?;

    let s = &mut ctx.accounts.session;
    s.user = ctx.accounts.user.key();
    s.enclave = ctx.accounts.enclave.key();
    s.operator = ctx.accounts.enclave.operator;
    s.signer = ctx.accounts.enclave.signer;
    s.deposited = amount;
    s.spent = 0;
    s.paid = 0;
    s.expires_at = expires_at;
    s.bump = ctx.bumps.session;

    let p = &mut ctx.accounts.provider;
    p.sessions_opened = p.sessions_opened.checked_add(1).ok_or(AiCloudError::Overflow)?;

    emit!(SessionFunded { session: s.key(), deposited: amount, expires_at });
    Ok(())
}

#[derive(Accounts)]
pub struct TopUpSession<'info> {
    #[account(mut)]
    pub user: Signer<'info>,
    #[account(
        mut,
        seeds = [SESSION_SEED, user.key().as_ref(), session.enclave.as_ref()],
        bump = session.bump,
        has_one = user @ AiCloudError::Unauthorized,
    )]
    pub session: Account<'info, Session>,
    pub system_program: Program<'info, System>,
}

/// Adds funds and optionally extends the session's expiry.
pub fn top_up(ctx: Context<TopUpSession>, amount: u64, extend_secs: i64) -> Result<()> {
    require!(amount > 0, AiCloudError::InvalidAmount);
    require!(extend_secs >= 0, AiCloudError::InvalidDuration);
    let now = Clock::get()?.unix_timestamp;
    require!(now < ctx.accounts.session.expires_at, AiCloudError::SessionExpired);

    transfer(
        CpiContext::new(
            ctx.accounts.system_program.to_account_info(),
            Transfer {
                from: ctx.accounts.user.to_account_info(),
                to: ctx.accounts.session.to_account_info(),
            },
        ),
        amount,
    )?;

    let s = &mut ctx.accounts.session;
    s.deposited = s.deposited.checked_add(amount).ok_or(AiCloudError::Overflow)?;
    s.expires_at = s.expires_at.checked_add(extend_secs).ok_or(AiCloudError::Overflow)?;

    emit!(SessionFunded { session: s.key(), deposited: s.deposited, expires_at: s.expires_at });
    Ok(())
}
