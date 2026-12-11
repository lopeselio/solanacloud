use anchor_lang::prelude::*;
use ephemeral_rollups_sdk::anchor::ephemeral;

pub mod errors;
pub mod events;
pub mod instructions;
pub mod receipt;
pub mod state;

use instructions::*;

declare_id!("D2RpdkrHaUV7jSko56Te5XSkvkPGxPZMKc3nN8o46XXt");

#[ephemeral]
#[program]
pub mod ai_cloud {
    use super::*;

    pub fn initialize(ctx: Context<Initialize>) -> Result<()> {
        instructions::initialize::handler(ctx)
    }

    pub fn approve_measurement(
        ctx: Context<ApproveMeasurement>,
        hash: [u8; 32],
        label: String,
    ) -> Result<()> {
        instructions::measurement::approve(ctx, hash, label)
    }

    pub fn set_measurement_approval(
        ctx: Context<SetMeasurementApproval>,
        approved: bool,
    ) -> Result<()> {
        instructions::measurement::set_approval(ctx, approved)
    }

    pub fn register_provider(ctx: Context<RegisterProvider>, name: String, url: String) -> Result<()> {
        instructions::provider::register(ctx, name, url)
    }

    pub fn update_provider(
        ctx: Context<UpdateProvider>,
        name: Option<String>,
        url: Option<String>,
    ) -> Result<()> {
        instructions::provider::update(ctx, name, url)
    }

    pub fn register_enclave(ctx: Context<RegisterEnclave>, args: RegisterEnclaveArgs) -> Result<()> {
        instructions::enclave::register(ctx, args)
    }

    pub fn update_enclave(ctx: Context<UpdateEnclave>, args: UpdateEnclaveArgs) -> Result<()> {
        instructions::enclave::update(ctx, args)
    }

    pub fn deregister_enclave(ctx: Context<DeregisterEnclave>) -> Result<()> {
        instructions::enclave::deregister(ctx)
    }

    pub fn open_session(ctx: Context<OpenSession>, amount: u64, duration_secs: i64) -> Result<()> {
        instructions::session::open(ctx, amount, duration_secs)
    }

    pub fn top_up_session(ctx: Context<TopUpSession>, amount: u64, extend_secs: i64) -> Result<()> {
        instructions::session::top_up(ctx, amount, extend_secs)
    }

    pub fn settle_usage(ctx: Context<SettleUsage>) -> Result<()> {
        instructions::settle::settle(ctx)
    }

    pub fn close_session(ctx: Context<CloseSession>) -> Result<()> {
        instructions::close::close(ctx)
    }

    // ── private sessions (MagicBlock PER) ──────────────────────────────────

    pub fn delegate_session(ctx: Context<DelegateSession>) -> Result<()> {
        instructions::private::delegate_session(ctx)
    }

    pub fn create_session_permission(ctx: Context<SessionPermission>) -> Result<()> {
        instructions::private::create_session_permission(ctx)
    }

    pub fn record_usage(ctx: Context<RecordUsage>) -> Result<()> {
        instructions::settle::record(ctx)
    }

    pub fn commit_session(ctx: Context<CommitSession>) -> Result<()> {
        instructions::private::commit_session(ctx)
    }

    pub fn close_session_permission(ctx: Context<SessionPermission>) -> Result<()> {
        instructions::private::close_session_permission(ctx)
    }

    pub fn undelegate_session(ctx: Context<CommitSession>) -> Result<()> {
        instructions::private::undelegate_session(ctx)
    }
}
