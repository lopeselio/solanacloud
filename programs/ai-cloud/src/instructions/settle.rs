use anchor_lang::prelude::*;

use crate::{errors::AiCloudError, events::UsageSettled, state::*};

#[derive(Accounts)]
pub struct SettleUsage<'info> {
    #[account(mut)]
    pub operator: Signer<'info>,
    #[account(
        mut,
        seeds = [SESSION_SEED, session.user.as_ref(), session.enclave.as_ref()],
        bump = session.bump,
        has_one = operator @ AiCloudError::Unauthorized,
    )]
    pub session: Account<'info, Session>,
}

/// Operator claims usage up to `cumulative_spent` (total, not delta), so
/// replaying an old settlement is a no-op rather than a double charge.
///
/// Phase 1 trusts the operator up to the escrow cap. Phase 2 will require an
/// ed25519 receipt from `enclave.signer` via instruction introspection.
pub fn settle(ctx: Context<SettleUsage>, cumulative_spent: u64) -> Result<()> {
    let s = &mut ctx.accounts.session;
    require!(cumulative_spent >= s.spent, AiCloudError::SpendNotMonotonic);
    require!(cumulative_spent <= s.deposited, AiCloudError::ExceedsDeposit);

    let delta = cumulative_spent - s.spent;
    if delta > 0 {
        let session_info = s.to_account_info();
        let operator_info = ctx.accounts.operator.to_account_info();
        **session_info.try_borrow_mut_lamports()? = session_info
            .lamports()
            .checked_sub(delta)
            .ok_or(AiCloudError::Overflow)?;
        **operator_info.try_borrow_mut_lamports()? = operator_info
            .lamports()
            .checked_add(delta)
            .ok_or(AiCloudError::Overflow)?;
        s.spent = cumulative_spent;
    }

    emit!(UsageSettled { session: s.key(), cumulative_spent, delta });
    Ok(())
}
