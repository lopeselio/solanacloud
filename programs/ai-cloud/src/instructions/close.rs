use anchor_lang::prelude::*;

use crate::{errors::AiCloudError, events::SessionClosed, state::*};

#[derive(Accounts)]
pub struct CloseSession<'info> {
    /// Either the user (after expiry + grace) or the operator (any time).
    pub authority: Signer<'info>,
    /// CHECK: receives the refund and rent; constrained to `session.user`.
    #[account(mut, address = session.user)]
    pub user: UncheckedAccount<'info>,
    #[account(
        mut,
        close = user,
        seeds = [SESSION_SEED, session.user.as_ref(), session.enclave.as_ref()],
        bump = session.bump,
    )]
    pub session: Account<'info, Session>,
}

pub fn close(ctx: Context<CloseSession>) -> Result<()> {
    let s = &ctx.accounts.session;
    let authority = ctx.accounts.authority.key();

    if authority == s.user {
        let now = Clock::get()?.unix_timestamp;
        let unlock = s.expires_at.checked_add(SETTLE_GRACE_SECS).ok_or(AiCloudError::Overflow)?;
        require!(now >= unlock, AiCloudError::SessionNotExpired);
    } else {
        require_keys_eq!(authority, s.operator, AiCloudError::Unauthorized);
    }

    emit!(SessionClosed {
        session: s.key(),
        refunded: s.deposited - s.spent,
    });
    Ok(())
}
