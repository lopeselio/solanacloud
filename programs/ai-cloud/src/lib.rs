use anchor_lang::prelude::*;

pub mod errors;
pub mod events;
pub mod instructions;
pub mod receipt;
pub mod state;

use instructions::*;

declare_id!("D2RpdkrHaUV7jSko56Te5XSkvkPGxPZMKc3nN8o46XXt");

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

    pub fn settle_usage(ctx: Context<SettleUsage>, cumulative_spent: u64) -> Result<()> {
        instructions::settle::settle(ctx, cumulative_spent)
    }

    pub fn close_session(ctx: Context<CloseSession>) -> Result<()> {
        instructions::close::close(ctx)
    }
}
