use anchor_lang::prelude::*;

use crate::{errors::AiCloudError, events::UsageSettled, receipt::load_verified_receipt, state::*};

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
    let s = &mut ctx.accounts.session;

    require_keys_eq!(receipt.signer, s.signer, AiCloudError::ReceiptSignerMismatch);
    require_keys_eq!(receipt.session, s.key(), AiCloudError::ReceiptSessionMismatch);

    let cumulative_spent = receipt.cumulative_cost;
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

        let p = &mut ctx.accounts.provider;
        p.settlements = p.settlements.checked_add(1).ok_or(AiCloudError::Overflow)?;
        p.lamports_earned = p.lamports_earned.checked_add(delta).ok_or(AiCloudError::Overflow)?;
        p.last_settled_at = Clock::get()?.unix_timestamp;
    }

    emit!(UsageSettled { session: s.key(), cumulative_spent, delta });
    Ok(())
}
