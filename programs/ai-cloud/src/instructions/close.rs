use anchor_lang::prelude::*;

use crate::{errors::AiCloudError, events::SessionClosed, instructions::settle::pay_operator, state::*};

#[derive(Accounts)]
pub struct CloseSession<'info> {
    /// Either the user (after expiry + grace) or the operator (any time).
    pub authority: Signer<'info>,
    /// CHECK: receives the refund and rent; constrained to `session.user`.
    #[account(mut, address = session.user)]
    pub user: UncheckedAccount<'info>,
    /// CHECK: receives any recorded-but-unpaid spend; constrained to `session.operator`.
    #[account(mut, address = session.operator)]
    pub operator: UncheckedAccount<'info>,
    #[account(
        mut,
        seeds = [PROVIDER_SEED, session.operator.as_ref()],
        bump = provider.bump,
    )]
    pub provider: Account<'info, Provider>,
    /// Owned by this program, so a session still delegated to a rollup can't be
    /// closed: it must be committed and undelegated first.
    #[account(
        mut,
        close = user,
        seeds = [SESSION_SEED, session.user.as_ref(), session.enclave.as_ref()],
        bump = session.bump,
    )]
    pub session: Account<'info, Session>,
}

/// Pays the operator whatever was recorded but not yet paid (the net result of
/// a private session), then refunds everything else to the user.
pub fn close(ctx: Context<CloseSession>) -> Result<()> {
    let authority = ctx.accounts.authority.key();
    {
        let s = &ctx.accounts.session;
        if authority == s.user {
            let now = Clock::get()?.unix_timestamp;
            let unlock = s.expires_at.checked_add(SETTLE_GRACE_SECS).ok_or(AiCloudError::Overflow)?;
            require!(now >= unlock, AiCloudError::SessionNotExpired);
        } else {
            require_keys_eq!(authority, s.operator, AiCloudError::Unauthorized);
        }
    }

    let paid_now = pay_operator(
        &mut ctx.accounts.session,
        &ctx.accounts.operator.to_account_info(),
        &mut ctx.accounts.provider,
    )?;

    let s = &ctx.accounts.session;
    emit!(SessionClosed {
        session: s.key(),
        refunded: s.deposited - s.spent,
        paid_at_close: paid_now,
    });
    Ok(())
}
