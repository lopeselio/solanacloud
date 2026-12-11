//! Private sessions on a MagicBlock Private Ephemeral Rollup (PER).
//!
//! Lifecycle, and where each step runs:
//! 1. `delegate_session` (base): the user hands the session PDA to the TEE
//!    validator. While delegated, the base copy is owned by the delegation
//!    program, so nothing on the base layer (settle, top-up, close) can touch it.
//! 2. `create_session_permission` (rollup): only the user and the operator can
//!    read the session or see its transactions.
//! 3. `record_usage` (rollup, per request): advances `spent` from enclave-signed
//!    receipts. No lamports move.
//! 4. `commit_session` (rollup, optional): checkpoints the session to the base
//!    layer.
//! 5. `close_session_permission` then `undelegate_session` (rollup): commits
//!    the final state and returns the session to this program.
//! 6. `close_session` (base): pays the operator the net amount once and
//!    refunds the user.

use anchor_lang::prelude::*;
use anchor_lang::system_program::{transfer, Transfer};
use ephemeral_rollups_sdk::{
    access_control::{
        instructions::{CloseEphemeralPermissionCpi, CreateEphemeralPermissionCpi},
        structs::{
            EphemeralMembersArgs, EphemeralPermission, Member, PERMISSION_SEED, TX_BALANCES_FLAG,
            TX_LOGS_FLAG, TX_MESSAGE_FLAG,
        },
    },
    anchor::{commit, delegate},
    consts::{EPHEMERAL_VAULT_ID, MAGIC_PROGRAM_ID, PERMISSION_PROGRAM_ID},
    cpi::DelegateConfig,
    ephem::{FoldableIntentBuilder, MagicIntentBundleBuilder},
};

use crate::{errors::AiCloudError, events::SessionDelegated, state::*};

/// Lamports the session carries onto the rollup to pay for its permission account.
pub const PERMISSION_RENT: u64 =
    ephemeral_rollups_sdk::ephemeral_accounts::rent(EphemeralPermission::size_of(SESSION_PERMISSION_MEMBERS) as u32);

#[delegate]
#[derive(Accounts)]
pub struct DelegateSession<'info> {
    #[account(mut)]
    pub user: Signer<'info>,
    /// CHECK: only used to derive the session address.
    pub enclave: UncheckedAccount<'info>,
    /// CHECK: the session PDA for (user, enclave). The delegation program
    /// requires it to be owned by this program, so it must already exist.
    #[account(mut, del, seeds = [SESSION_SEED, user.key().as_ref(), enclave.key().as_ref()], bump)]
    pub session: UncheckedAccount<'info>,
    /// CHECK: the TEE validator to delegate to; forwarded to the delegation program.
    pub validator: Option<UncheckedAccount<'info>>,
    pub system_program: Program<'info, System>,
}

pub fn delegate_session(ctx: Context<DelegateSession>) -> Result<()> {
    let session = &ctx.accounts.session;
    require_keys_eq!(*session.owner, crate::ID, AiCloudError::SessionNotOwned);
    {
        let data = session.try_borrow_data()?;
        let s = Session::try_deserialize(&mut &data[..])?;
        require!(Clock::get()?.unix_timestamp < s.expires_at, AiCloudError::SessionExpired);
    }

    // The session pays for its own ephemeral permission on the rollup. Any
    // unused lamports come back to the user when the session is closed.
    transfer(
        CpiContext::new(
            ctx.accounts.system_program.to_account_info(),
            Transfer { from: ctx.accounts.user.to_account_info(), to: session.to_account_info() },
        ),
        PERMISSION_RENT,
    )?;

    let user = ctx.accounts.user.key();
    let enclave = ctx.accounts.enclave.key();
    let validator = ctx.accounts.validator.as_ref().map(|v| v.key());
    ctx.accounts.delegate_session(
        &ctx.accounts.user,
        &[SESSION_SEED, user.as_ref(), enclave.as_ref()],
        DelegateConfig { validator, ..Default::default() },
    )?;
    emit!(SessionDelegated { session: ctx.accounts.session.key(), validator });
    Ok(())
}

/// Shared by the permission instructions; runs on the rollup.
#[derive(Accounts)]
pub struct SessionPermission<'info> {
    /// The session's user or operator.
    pub authority: Signer<'info>,
    #[account(
        mut,
        seeds = [SESSION_SEED, session.user.as_ref(), session.enclave.as_ref()],
        bump = session.bump,
        constraint = authority.key() == session.user || authority.key() == session.operator
            @ AiCloudError::Unauthorized,
    )]
    pub session: Account<'info, Session>,
    /// CHECK: derived under the permission program; it validates the account.
    #[account(
        mut,
        seeds = [PERMISSION_SEED, session.key().as_ref()],
        bump,
        seeds::program = PERMISSION_PROGRAM_ID,
    )]
    pub permission: UncheckedAccount<'info>,
    /// CHECK: address-constrained.
    #[account(address = PERMISSION_PROGRAM_ID)]
    pub permission_program: UncheckedAccount<'info>,
    /// CHECK: address-constrained.
    #[account(mut, address = EPHEMERAL_VAULT_ID)]
    pub ephemeral_vault: UncheckedAccount<'info>,
    /// CHECK: address-constrained.
    #[account(address = MAGIC_PROGRAM_ID)]
    pub magic_program: UncheckedAccount<'info>,
}

/// Makes the session private: only the user and the operator can read it or
/// see its transactions on the rollup. Idempotent, since clients retry.
pub fn create_session_permission(ctx: Context<SessionPermission>) -> Result<()> {
    if ctx.accounts.permission.lamports() > 0 {
        return Ok(());
    }
    let s = &ctx.accounts.session;
    let flags = TX_LOGS_FLAG | TX_MESSAGE_FLAG | TX_BALANCES_FLAG;
    let members = vec![Member { flags, pubkey: s.user }, Member { flags, pubkey: s.operator }];
    let seeds: &[&[u8]] = &[SESSION_SEED, s.user.as_ref(), s.enclave.as_ref(), &[s.bump]];
    CreateEphemeralPermissionCpi {
        payer: s.to_account_info(),
        permissioned_account: s.to_account_info(),
        permission: ctx.accounts.permission.to_account_info(),
        vault: ctx.accounts.ephemeral_vault.to_account_info(),
        magic_program: ctx.accounts.magic_program.to_account_info(),
        permission_program: ctx.accounts.permission_program.to_account_info(),
        args: EphemeralMembersArgs { is_private: true, members },
    }
    .invoke_signed(&[seeds])?;
    Ok(())
}

/// Closes the permission before the session leaves the rollup; its rent goes
/// back to the session. Idempotent.
pub fn close_session_permission(ctx: Context<SessionPermission>) -> Result<()> {
    if ctx.accounts.permission.lamports() == 0 {
        return Ok(());
    }
    let s = &ctx.accounts.session;
    let seeds: &[&[u8]] = &[SESSION_SEED, s.user.as_ref(), s.enclave.as_ref(), &[s.bump]];
    CloseEphemeralPermissionCpi {
        payer: s.to_account_info(),
        permissioned_account: s.to_account_info(),
        permission: ctx.accounts.permission.to_account_info(),
        vault: ctx.accounts.ephemeral_vault.to_account_info(),
        magic_program: ctx.accounts.magic_program.to_account_info(),
        permission_program: ctx.accounts.permission_program.to_account_info(),
        authority: s.to_account_info(),
        authority_is_signer: false,
    }
    .invoke_signed(&[seeds])?;
    Ok(())
}

#[commit]
#[derive(Accounts)]
pub struct CommitSession<'info> {
    /// The session's user or operator.
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(
        mut,
        seeds = [SESSION_SEED, session.user.as_ref(), session.enclave.as_ref()],
        bump = session.bump,
        constraint = payer.key() == session.user || payer.key() == session.operator
            @ AiCloudError::Unauthorized,
    )]
    pub session: Account<'info, Session>,
}

/// Checkpoints the session's accounting to the base layer without leaving the rollup.
pub fn commit_session(ctx: Context<CommitSession>) -> Result<()> {
    MagicIntentBundleBuilder::new(
        ctx.accounts.payer.to_account_info(),
        ctx.accounts.magic_context.to_account_info(),
        ctx.accounts.magic_program.to_account_info(),
    )
    .commit(&[ctx.accounts.session.to_account_info()])
    .build_and_invoke()?;
    Ok(())
}

/// Commits the final state and returns the session to this program on the
/// base layer, where `close_session` settles it. Either party can end the
/// private session; the base layer's close rules still apply.
pub fn undelegate_session(ctx: Context<CommitSession>) -> Result<()> {
    MagicIntentBundleBuilder::new(
        ctx.accounts.payer.to_account_info(),
        ctx.accounts.magic_context.to_account_info(),
        ctx.accounts.magic_program.to_account_info(),
    )
    .commit_and_undelegate(&[ctx.accounts.session.to_account_info()])
    .build_and_invoke()?;
    Ok(())
}
