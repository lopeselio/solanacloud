use anchor_lang::prelude::*;

pub mod errors;
pub mod events;
pub mod instructions;
pub mod state;

use instructions::*;

declare_id!("D2RpdkrHaUV7jSko56Te5XSkvkPGxPZMKc3nN8o46XXt");

#[program]
pub mod ai_cloud {
    use super::*;

    pub fn initialize(ctx: Context<Initialize>) -> Result<()> {
        instructions::initialize::handler(ctx)
    }
}
