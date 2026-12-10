//! Enclave usage receipts, verified through the native Ed25519 program.
//!
//! The operator sends a transaction of the form
//!   [ Ed25519Program(verify receipt), ai_cloud::settle_usage ]
//! The runtime checks the signature in the first instruction. This module
//! reads that instruction back (instructions sysvar) and checks that it
//! verified *our* signer over *this* session's receipt.
//!
//! Receipt v2 layout (147 bytes, integers little-endian):
//!   0   domain            "ai-cloud-receipt:v2" (19)
//!   19  session           Pubkey (32)
//!   51  request_hash      [u8; 32]
//!   83  response_hash     [u8; 32]
//!   115 prompt_tokens     u64
//!   123 completion_tokens u64
//!   131 cost              u64
//!   139 cumulative_cost   u64
use anchor_lang::prelude::*;

use crate::errors::AiCloudError;

pub const RECEIPT_DOMAIN: &[u8; 19] = b"ai-cloud-receipt:v2";
pub const RECEIPT_LEN: usize = 147;

const SESSION_OFF: usize = 19;
const CUMULATIVE_OFF: usize = 139;

/// Header (2 bytes) + one Ed25519SignatureOffsets struct (7 × u16).
const ED25519_HEADER_LEN: usize = 2 + 14;
const SIG_LEN: usize = 64;
const PUBKEY_LEN: usize = 32;
/// Offset instruction index meaning "this same instruction".
const THIS_IX: u16 = u16::MAX;

#[derive(Debug, PartialEq, Eq)]
pub struct VerifiedReceipt {
    pub signer: Pubkey,
    pub session: Pubkey,
    pub cumulative_cost: u64,
}

fn read_u16(data: &[u8], at: usize) -> u16 {
    u16::from_le_bytes([data[at], data[at + 1]])
}

fn slice(data: &[u8], off: u16, len: usize) -> Result<&[u8]> {
    let off = off as usize;
    data.get(off..off.checked_add(len).ok_or(AiCloudError::InvalidReceipt)?)
        .ok_or_else(|| error!(AiCloudError::InvalidReceipt))
}

/// Parses the data of an Ed25519Program instruction that verifies exactly one
/// signature whose pubkey, signature and message all live in that same
/// instruction (so they cannot be swapped for bytes from elsewhere).
pub fn parse_ed25519_receipt(data: &[u8]) -> Result<VerifiedReceipt> {
    require!(data.len() >= ED25519_HEADER_LEN, AiCloudError::InvalidReceipt);
    require!(data[0] == 1, AiCloudError::InvalidReceipt);

    let sig_off = read_u16(data, 2);
    let sig_ix = read_u16(data, 4);
    let pk_off = read_u16(data, 6);
    let pk_ix = read_u16(data, 8);
    let msg_off = read_u16(data, 10);
    let msg_len = read_u16(data, 12) as usize;
    let msg_ix = read_u16(data, 14);

    require!(
        sig_ix == THIS_IX && pk_ix == THIS_IX && msg_ix == THIS_IX,
        AiCloudError::InvalidReceipt
    );
    slice(data, sig_off, SIG_LEN)?;
    let pk = slice(data, pk_off, PUBKEY_LEN)?;
    require!(msg_len == RECEIPT_LEN, AiCloudError::InvalidReceipt);
    let msg = slice(data, msg_off, RECEIPT_LEN)?;
    require!(&msg[..RECEIPT_DOMAIN.len()] == RECEIPT_DOMAIN, AiCloudError::InvalidReceipt);

    let session = Pubkey::try_from(&msg[SESSION_OFF..SESSION_OFF + 32]).unwrap();
    let mut cum = [0u8; 8];
    cum.copy_from_slice(&msg[CUMULATIVE_OFF..CUMULATIVE_OFF + 8]);

    Ok(VerifiedReceipt {
        signer: Pubkey::try_from(pk).unwrap(),
        session,
        cumulative_cost: u64::from_le_bytes(cum),
    })
}

/// Loads the instruction right before the current one, requires it to be an
/// Ed25519Program verification, and returns the receipt it verified.
pub fn load_verified_receipt(instructions_sysvar: &AccountInfo) -> Result<VerifiedReceipt> {
    use solana_instructions_sysvar::{load_current_index_checked, load_instruction_at_checked};

    let current = load_current_index_checked(instructions_sysvar)?;
    require!(current > 0, AiCloudError::MissingReceipt);
    let ix = load_instruction_at_checked((current - 1) as usize, instructions_sysvar)?;
    require_keys_eq!(ix.program_id, solana_sdk_ids::ed25519_program::ID, AiCloudError::MissingReceipt);
    parse_ed25519_receipt(&ix.data)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn receipt(session: &Pubkey, cumulative: u64) -> Vec<u8> {
        let mut m = Vec::with_capacity(RECEIPT_LEN);
        m.extend_from_slice(RECEIPT_DOMAIN);
        m.extend_from_slice(session.as_ref());
        m.extend_from_slice(&[1u8; 32]);
        m.extend_from_slice(&[2u8; 32]);
        for v in [10u64, 20, 300, cumulative] {
            m.extend_from_slice(&v.to_le_bytes());
        }
        m
    }

    /// Same layout as web3.js `Ed25519Program.createInstructionWithPublicKey`.
    fn ed25519_ix(pk: &Pubkey, msg: &[u8], idx: u16) -> Vec<u8> {
        let pk_off = ED25519_HEADER_LEN as u16;
        let sig_off = pk_off + 32;
        let msg_off = sig_off + 64;
        let mut d = vec![1u8, 0];
        for v in [sig_off, idx, pk_off, idx, msg_off, msg.len() as u16, idx] {
            d.extend_from_slice(&v.to_le_bytes());
        }
        d.extend_from_slice(pk.as_ref());
        d.extend_from_slice(&[0u8; 64]);
        d.extend_from_slice(msg);
        d
    }

    #[test]
    fn parses_valid_receipt() {
        let (pk, session) = (Pubkey::new_unique(), Pubkey::new_unique());
        let r = parse_ed25519_receipt(&ed25519_ix(&pk, &receipt(&session, 4242), THIS_IX)).unwrap();
        assert_eq!(r, VerifiedReceipt { signer: pk, session, cumulative_cost: 4242 });
    }

    #[test]
    fn rejects_cross_instruction_offsets() {
        let (pk, session) = (Pubkey::new_unique(), Pubkey::new_unique());
        assert!(parse_ed25519_receipt(&ed25519_ix(&pk, &receipt(&session, 1), 0)).is_err());
    }

    #[test]
    fn rejects_wrong_domain_and_length() {
        let (pk, session) = (Pubkey::new_unique(), Pubkey::new_unique());
        let mut bad = receipt(&session, 1);
        bad[0] = b'X';
        assert!(parse_ed25519_receipt(&ed25519_ix(&pk, &bad, THIS_IX)).is_err());
        let short = &receipt(&session, 1)[..100];
        assert!(parse_ed25519_receipt(&ed25519_ix(&pk, short, THIS_IX)).is_err());
    }

    #[test]
    fn rejects_truncated_data() {
        assert!(parse_ed25519_receipt(&[1, 0, 0]).is_err());
        let (pk, session) = (Pubkey::new_unique(), Pubkey::new_unique());
        let full = ed25519_ix(&pk, &receipt(&session, 1), THIS_IX);
        assert!(parse_ed25519_receipt(&full[..full.len() - 1]).is_err());
    }
}
