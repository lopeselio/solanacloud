use anchor_lang::prelude::*;

use crate::{errors::AiCloudError, events::ProviderRegistered, state::*};

#[derive(Accounts)]
pub struct RegisterProvider<'info> {
    #[account(mut)]
    pub operator: Signer<'info>,
    #[account(
        init,
        payer = operator,
        space = 8 + Provider::INIT_SPACE,
        seeds = [PROVIDER_SEED, operator.key().as_ref()],
        bump,
    )]
    pub provider: Account<'info, Provider>,
    pub system_program: Program<'info, System>,
}

pub fn register(ctx: Context<RegisterProvider>, name: String, url: String) -> Result<()> {
    require!(!name.is_empty() && name.len() <= MAX_NAME_LEN, AiCloudError::StringTooLong);
    require!(url.len() <= MAX_URL_LEN, AiCloudError::StringTooLong);
    let p = &mut ctx.accounts.provider;
    p.operator = ctx.accounts.operator.key();
    p.name = name;
    p.url = url;
    p.registered_at = Clock::get()?.unix_timestamp;
    p.bump = ctx.bumps.provider;
    emit!(ProviderRegistered { provider: p.key(), operator: p.operator });
    Ok(())
}

#[derive(Accounts)]
pub struct UpdateProvider<'info> {
    pub operator: Signer<'info>,
    #[account(
        mut,
        seeds = [PROVIDER_SEED, operator.key().as_ref()],
        bump = provider.bump,
        has_one = operator @ AiCloudError::Unauthorized,
    )]
    pub provider: Account<'info, Provider>,
}

/// Name and URL only; the counters are written by the program alone.
pub fn update(ctx: Context<UpdateProvider>, name: Option<String>, url: Option<String>) -> Result<()> {
    let p = &mut ctx.accounts.provider;
    if let Some(name) = name {
        require!(!name.is_empty() && name.len() <= MAX_NAME_LEN, AiCloudError::StringTooLong);
        p.name = name;
    }
    if let Some(url) = url {
        require!(url.len() <= MAX_URL_LEN, AiCloudError::StringTooLong);
        p.url = url;
    }
    Ok(())
}
