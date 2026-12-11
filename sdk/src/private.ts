/**
 * Private sessions on a MagicBlock Private Ephemeral Rollup (PER).
 *
 * The session PDA is delegated to a TEE-backed rollup validator. Inside the
 * rollup only the user and the operator can read it, and every request's
 * receipt is recorded there (`record_usage`) without touching the base layer.
 * When the session ends it is committed back and `close_session` pays the
 * operator the net amount in one base-layer transaction.
 *
 * Routing: delegate and close on the base layer; permission, record, commit
 * and undelegate on the rollup endpoint.
 */
import type { Wallet } from "@coral-xyz/anchor";
import {
  EPHEMERAL_VAULT_ID,
  GetCommitmentSignature,
  MAGIC_PROGRAM_ID,
  PERMISSION_PROGRAM_ID,
  getAuthToken,
  permissionPdaFromAccount,
} from "@magicblock-labs/ephemeral-rollups-sdk";
import { Connection, Ed25519Program, PublicKey } from "@solana/web3.js";
import { b58 } from "./crypto.ts";
import { AiCloudProgram, anchor, pdas } from "./program.ts";
import { receiptMessage } from "./receipt.ts";
import type { Receipt } from "./types.ts";

/** MagicBlock's devnet TEE validator and its RPC endpoint. */
export const TEE_VALIDATOR = new PublicKey("MTEWGuqxUpYZGFJQcp8tLN7x5v9BSeoFHYWQQ3n3xzo");
export const TEE_RPC = "https://devnet-tee.magicblock.app";
export const DELEGATION_PROGRAM = new PublicKey("DELeGGvXpWV2fqJUhqcF5ZSYMS4JTLjteaAMARRSaeSh");

/** Signs a raw message with the wallet's ed25519 key (TEE login). */
export type SignMessage = (message: Uint8Array) => Promise<Uint8Array>;

/**
 * An authenticated connection to the TEE rollup. Private state is only
 * served to wallets that pass the validator's signed-challenge login, and
 * then only if the account's permission lists them.
 */
export async function teeConnection(wallet: PublicKey, signMessage: SignMessage, rpc = TEE_RPC) {
  const { token, expiresAt } = await getAuthToken(rpc, wallet, signMessage);
  const url = `${rpc}?token=${token}`;
  const connection = new Connection(url, {
    commitment: "confirmed",
    wsEndpoint: `${url.replace(/^http/, "ws")}`,
  });
  return { connection, expiresAt };
}

/**
 * The same program, but sending to the rollup. Rollup transactions skip
 * preflight: the rollup's simulation does not see every delegated account,
 * so we confirm the executed transaction and fail on its error instead.
 */
export class RollupProgram {
  readonly program: AiCloudProgram;

  constructor(
    readonly connection: Connection,
    wallet: Wallet | AiCloudProgram["provider"]["wallet"],
  ) {
    this.program = new AiCloudProgram(
      new anchor.AnchorProvider(connection, wallet as Wallet, {
        commitment: "confirmed",
        skipPreflight: true,
      }),
    );
  }

  private get methods() {
    return this.program.program.methods;
  }

  private get me() {
    return this.program.wallet;
  }

  private permissionAccounts(session: PublicKey) {
    return {
      authority: this.me,
      session,
      permission: permissionPdaFromAccount(session),
      permissionProgram: PERMISSION_PROGRAM_ID,
      ephemeralVault: EPHEMERAL_VAULT_ID,
      magicProgram: MAGIC_PROGRAM_ID,
    };
  }

  /** Restricts the session to its user and operator. Idempotent. */
  createPermission(session: PublicKey) {
    return this.methods.createSessionPermission().accountsPartial(this.permissionAccounts(session)).rpc();
  }

  closePermission(session: PublicKey) {
    return this.methods.closeSessionPermission().accountsPartial(this.permissionAccounts(session)).rpc();
  }

  /** Operator: records a receipt's cumulative cost inside the rollup (no payout). */
  recordUsage(receipt: Receipt) {
    const verifyIx = Ed25519Program.createInstructionWithPublicKey({
      publicKey: b58.decode(receipt.signer),
      message: receiptMessage(receipt),
      signature: b58.decode(receipt.signature),
    });
    return this.methods
      .recordUsage()
      .accountsPartial({ operator: this.me, session: new PublicKey(receipt.session) })
      .preInstructions([verifyIx])
      .rpc();
  }

  async fetchSession(session: PublicKey) {
    return this.program.program.account.session.fetchNullable(session);
  }

  /** Checkpoints to the base layer; resolves to the base-layer commit signature. */
  async commit(session: PublicKey) {
    const sig = await this.methods.commitSession().accountsPartial({ payer: this.me, session }).rpc();
    return { rollupSig: sig, baseSig: await GetCommitmentSignature(sig, this.connection) };
  }

  /** Commits the final state and hands the session back to the base layer. */
  async undelegate(session: PublicKey) {
    const sig = await this.methods.undelegateSession().accountsPartial({ payer: this.me, session }).rpc();
    return { rollupSig: sig, baseSig: await GetCommitmentSignature(sig, this.connection) };
  }
}

/** Base layer: the user delegates their session to the TEE validator. */
export function delegateSession(base: AiCloudProgram, enclave: PublicKey, validator = TEE_VALIDATOR) {
  return base.program.methods
    .delegateSession()
    .accountsPartial({
      user: base.wallet,
      enclave,
      session: pdas.session(base.wallet, enclave),
      validator,
    })
    .rpc();
}

/**
 * Polls the base layer until the session's owner is `owner` (the delegation
 * program after delegating, this program after undelegating).
 */
export async function waitForOwner(connection: Connection, session: PublicKey, owner: PublicKey, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const info = await connection.getAccountInfo(session, "confirmed");
    if (info?.owner.equals(owner)) return;
    if (Date.now() > deadline) {
      throw new Error(`session ${session.toBase58()} owner is ${info?.owner.toBase58() ?? "missing"}, expected ${owner.toBase58()}`);
    }
    await new Promise((r) => setTimeout(r, 1_000));
  }
}

/** Polls the rollup until it has cloned the delegated session. */
export async function waitForRollupSession(rollup: RollupProgram, session: PublicKey, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const s = await rollup.fetchSession(session).catch(() => null);
    if (s) return s;
    if (Date.now() > deadline) throw new Error(`rollup never served session ${session.toBase58()}`);
    await new Promise((r) => setTimeout(r, 1_000));
  }
}
