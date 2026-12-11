use anchor_lang::prelude::*;

use crate::{
    errors::AiCloudError,
    events::{UsageRecorded, UsageSettled},
    receipt::load_verified_receipt,
    state::*,
};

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
    #[account(
        mut,
        seeds = [PROVIDER_SEED, operator.key().as_ref()],
        bump = provider.bump,
    )]
    pub provider: Account<'info, Provider>,
    /// CHECK: address-constrained to the instructions sysvar.
    #[account(address = solana_sdk_ids::sysvar::instructions::ID)]
    pub instructions: UncheckedAccount<'info>,
}

/// Pays the operator up to the `cumulative_cost` of an enclave-signed receipt.
///
/// The previous instruction must be an Ed25519Program verification of a v2
/// receipt for this session, signed by `session.signer`. Because the receipt
/// carries a cumulative total, replaying an older receipt is a no-op rather
/// than a double charge.
pub fn settle(ctx: Context<SettleUsage>) -> Result<()> {
    let receipt = load_verified_receipt(&ctx.accounts.instructions.to_account_info())?;
    let key = ctx.accounts.session.key();
    let cumulative_spent = ctx.accounts.session.apply_receipt(key, &receipt)?;
    let delta = pay_operator(
        &mut ctx.accounts.session,
        &ctx.accounts.operator.to_account_info(),
        &mut ctx.accounts.provider,
    )?;
    emit!(UsageSettled { session: key, cumulative_spent, delta });
    Ok(())
}

#[derive(Accounts)]
pub struct RecordUsage<'info> {
    /// Not writable: inside an ephemeral rollup every writable account must be
    /// delegated, and the operator's wallet is not.
    pub operator: Signer<'info>,
    #[account(
        mut,
        seeds = [SESSION_SEED, session.user.as_ref(), session.enclave.as_ref()],
        bump = session.bump,
        has_one = operator @ AiCloudError::Unauthorized,
    )]
    pub session: Account<'info, Session>,
    /// CHECK: address-constrained to the instructions sysvar.
    #[account(address = solana_sdk_ids::sysvar::instructions::ID)]
    pub instructions: UncheckedAccount<'info>,
}

/// Records a receipt's cumulative cost without moving lamports. This is the
/// per-request path inside a private ephemeral rollup, where the session is
/// delegated and only it may be written; `close_session` pays the net amount
/// on the base layer. Same receipt checks as `settle_usage`.
pub fn record(ctx: Context<RecordUsage>) -> Result<()> {
    let receipt = load_verified_receipt(&ctx.accounts.instructions.to_account_info())?;
    let key = ctx.accounts.session.key();
    let cumulative_spent = ctx.accounts.session.apply_receipt(key, &receipt)?;
    emit!(UsageRecorded { session: key, cumulative_spent });
    Ok(())
}

/// Moves `session.unpaid()` lamports from the session to the operator and
/// credits the provider's reputation. Returns the amount paid.
pub(crate) fn pay_operator<'info>(
    session: &mut Account<'info, Session>,
    operator: &AccountInfo<'info>,
    provider: &mut Account<'info, Provider>,
) -> Result<u64> {
    let delta = session.unpaid();
    if delta == 0 {
        return Ok(0);
    }
    let session_info = session.to_account_info();
    **session_info.try_borrow_mut_lamports()? =
        session_info.lamports().checked_sub(delta).ok_or(AiCloudError::Overflow)?;
    **operator.try_borrow_mut_lamports()? =
        operator.lamports().checked_add(delta).ok_or(AiCloudError::Overflow)?;
    session.paid = session.spent;

    provider.settlements = provider.settlements.checked_add(1).ok_or(AiCloudError::Overflow)?;
    provider.lamports_earned = provider.lamports_earned.checked_add(delta).ok_or(AiCloudError::Overflow)?;
    provider.last_settled_at = Clock::get()?.unix_timestamp;
    Ok(delta)
}
