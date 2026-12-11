/**
 * Unlinkable session funding through MagicBlock's Private Payments API.
 *
 * A session's user doesn't have to be your main wallet. Fund a fresh "session
 * wallet" with a private transfer: the transaction you sign on Solana carries
 * the recipient only in encrypted form, and MagicBlock's TEE rollup delivers
 * the amount later, split into pieces at random delays, from a shared queue
 * vault. On Solana the session wallet's money comes from that vault, not from
 * you; inside the rollup, a stranger sees each transaction reduced to the
 * address they asked about.
 *
 * Use the private (TEE) cluster. On MagicBlock's public rollups the queued
 * transfer's transaction names sender and recipient in cleartext, readable by
 * anyone through the rollup's RPC.
 *
 * Wrapped SOL is paid out as native lamports to a plain wallet when the piece
 * covers rent, so the session wallet can pay its own fees on arrival.
 */
import { ed25519 } from "@noble/curves/ed25519.js";
import {
  deriveTransferQueue,
  ensureTransferQueueCrankIx,
  magicFeeVaultPdaFromValidator,
} from "@magicblock-labs/ephemeral-rollups-sdk";
import {
  createCloseAccountInstruction,
  getAssociatedTokenAddressSync,
  NATIVE_MINT,
} from "@solana/spl-token";
import { type Connection, Keypair, type PublicKey, Transaction, VersionedTransaction } from "@solana/web3.js";
import { TEE_VALIDATOR, teeConnection } from "./private.ts";

export const PAYMENTS_API = "https://payments.magicblock.app";
export const WSOL_MINT = NATIVE_MINT;

export interface BuiltTransaction {
  kind: string;
  version: "legacy" | "v0";
  transactionBase64: string;
  sendTo: "base" | "ephemeral";
  sendRpcEndpoint?: string;
  recentBlockhash: string;
  lastValidBlockHeight: number;
  requiredSigners: string[];
  validator: string;
  fees?: { lamports: string; tokens: string };
}

export interface PrivateTransferArgs {
  from: PublicKey;
  to: PublicKey;
  /** Base units (lamports for wrapped SOL). */
  amount: number;
  mint?: PublicKey;
  /** Number of pieces the delivery is split into (1–15). */
  split?: number;
  minDelayMs?: number;
  maxDelayMs?: number;
  /** Correlates the delivery; travels encrypted. */
  clientRefId?: bigint;
  cluster?: "devnet-private" | "mainnet-private";
}

async function api<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(`${PAYMENTS_API}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = (await res.json()) as T & { error?: { code: string; message: string } };
  if (!res.ok || json.error) {
    throw new Error(`payments API ${path}: ${json.error?.code ?? res.status} ${json.error?.message ?? ""}`.trim());
  }
  return json;
}

/**
 * Builds a private base→base transfer (unsigned). Wraps SOL from the sender
 * if needed. Build it right before signing: its blockhash expires in ~1 min.
 */
export function buildPrivateTransfer(a: PrivateTransferArgs): Promise<BuiltTransaction> {
  return api<BuiltTransaction>("/v1/spl/transfer", {
    from: a.from.toBase58(),
    to: a.to.toBase58(),
    mint: (a.mint ?? WSOL_MINT).toBase58(),
    amount: a.amount,
    visibility: "private",
    fromBalance: "base",
    toBalance: "base",
    cluster: a.cluster ?? "devnet-private",
    initIfMissing: true,
    initAtasIfMissing: true,
    split: a.split ?? 3,
    minDelayMs: String(a.minDelayMs ?? 5_000),
    maxDelayMs: String(a.maxDelayMs ?? 30_000),
    clientRefId: a.clientRefId?.toString(),
    legacy: true,
  });
}

/** Signs a builder response with `signers` and sends it where it says, then confirms. */
export async function signAndSend(built: BuiltTransaction, signers: Keypair[], base: Connection, ephemeral?: Connection) {
  if (built.sendTo === "ephemeral" && !ephemeral) throw new Error(`send to ${built.sendRpcEndpoint}: no rollup connection given`);
  const conn = built.sendTo === "ephemeral" ? ephemeral! : base;
  const raw = Buffer.from(built.transactionBase64, "base64");
  let wire: Uint8Array;
  if (built.version === "v0") {
    const tx = VersionedTransaction.deserialize(raw);
    tx.sign(signers);
    wire = tx.serialize();
  } else {
    const tx = Transaction.from(raw);
    tx.partialSign(...signers);
    wire = tx.serialize();
  }
  const signature = await conn.sendRawTransaction(wire);
  const res = await conn.confirmTransaction(
    { signature, blockhash: built.recentBlockhash, lastValidBlockHeight: built.lastValidBlockHeight },
    "confirmed",
  );
  if (res.value.err) throw new Error(`transaction ${signature} failed: ${JSON.stringify(res.value.err)}`);
  return signature;
}

/**
 * Starts the validator's recurring transfer-queue crank, which delivers queued
 * pieces once their delay has passed. Permissionless; signed by a throwaway
 * key so the call names no one. (The API's /transfer-queue/ensure-crank route
 * fails with "Missing token query param" on devnet-private.)
 */
export async function crankTransferQueue(mint: PublicKey = WSOL_MINT, validator: PublicKey = TEE_VALIDATOR) {
  const signer = Keypair.generate();
  const { connection } = await teeConnection(signer.publicKey, async (m) => ed25519.sign(m, signer.secretKey.slice(0, 32)));
  const [queue] = deriveTransferQueue(mint, validator);
  const tx = new Transaction().add(ensureTransferQueueCrankIx(signer.publicKey, queue, magicFeeVaultPdaFromValidator(validator)));
  tx.feePayer = signer.publicKey;
  tx.recentBlockhash = (await connection.getLatestBlockhash()).blockhash;
  tx.sign(signer);
  const signature = await connection.sendRawTransaction(tx.serialize(), { skipPreflight: true });
  const res = await connection.confirmTransaction(signature, "confirmed");
  if (res.value.err) throw new Error(`crank ${signature} failed: ${JSON.stringify(res.value.err)}`);
  return signature;
}

/** Token balance of `owner`'s associated account for `mint` (0 if it doesn't exist). */
export async function tokenBalance(conn: Connection, owner: PublicKey, mint: PublicKey = WSOL_MINT): Promise<bigint> {
  const ata = getAssociatedTokenAddressSync(mint, owner, true);
  const info = await conn.getTokenAccountBalance(ata, "confirmed").catch(() => null);
  return info ? BigInt(info.value.amount) : 0n;
}

/** Retries a read that failed on the network (public RPCs drop requests now and then). */
async function retried<T>(read: () => Promise<T>, tries = 4): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await read();
    } catch (e) {
      if (i >= tries) throw e;
      await new Promise((r) => setTimeout(r, 1_000 * i));
    }
  }
}

/** What a wrapped-SOL payout can have credited: native lamports plus wrapped SOL. */
export async function solHoldings(conn: Connection, owner: PublicKey): Promise<bigint> {
  const [lamports, wrapped] = await Promise.all([
    retried(() => conn.getBalance(owner, "confirmed")),
    tokenBalance(conn, owner),
  ]);
  return BigInt(lamports) + wrapped;
}

/**
 * Polls until `owner`'s SOL holdings (native + wrapped) reach `atLeast`,
 * restarting the queue crank every 30 s while waiting.
 */
export async function waitForDelivery(
  conn: Connection,
  owner: PublicKey,
  atLeast: bigint,
  { timeoutMs = 180_000, onProgress }: { timeoutMs?: number; onProgress?: (b: bigint) => void } = {},
) {
  const deadline = Date.now() + timeoutMs;
  let last = -1n;
  let cranked = 0;
  for (;;) {
    const b = await solHoldings(conn, owner);
    if (b !== last) onProgress?.(b);
    last = b;
    if (b >= atLeast) return b;
    if (Date.now() > deadline) throw new Error(`only ${b} of ${atLeast} delivered to ${owner.toBase58()} (still pending; do not resend)`);
    if (Date.now() - cranked > 30_000) {
      cranked = Date.now();
      await crankTransferQueue().catch(() => {});
    }
    await new Promise((r) => setTimeout(r, 3_000));
  }
}

/**
 * Unwraps `owner`'s wrapped SOL into native lamports by closing the token
 * account, for pieces paid out as wrapped SOL. `sponsor` (which may be
 * `owner`) pays the fee, so a wallet with zero lamports can do it.
 */
export async function unwrapSol(conn: Connection, owner: Keypair, sponsor: Keypair) {
  const ata = getAssociatedTokenAddressSync(WSOL_MINT, owner.publicKey);
  const tx = new Transaction().add(createCloseAccountInstruction(ata, owner.publicKey, owner.publicKey));
  tx.feePayer = sponsor.publicKey;
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash("confirmed");
  tx.recentBlockhash = blockhash;
  tx.sign(...(sponsor.publicKey.equals(owner.publicKey) ? [owner] : [sponsor, owner]));
  const signature = await conn.sendRawTransaction(tx.serialize());
  await conn.confirmTransaction({ signature, blockhash, lastValidBlockHeight }, "confirmed");
  return signature;
}

/**
 * Lists every account that appears in the transactions touching `address`
 * (and its wrapped-SOL account). Used to check that the funding wallet never
 * shows up next to the session wallet. Reads over raw RPC because rollup
 * deliveries land as version-1 transactions, which web3.js can't decode.
 */
export async function counterparties(conn: Connection, address: PublicKey): Promise<Set<string>> {
  const rpc = (method: string, params: unknown[]) =>
    retried(async () => {
      await new Promise((r) => setTimeout(r, 150)); // stay under public RPC rate limits
      const res = await fetch(conn.rpcEndpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      });
      const json = (await res.json()) as { result?: unknown; error?: { message: string } };
      if (json.error) throw new Error(`${method}: ${json.error.message}`);
      return json.result;
    }, 6);
  const seen = new Set<string>();
  for (const a of [address, getAssociatedTokenAddressSync(WSOL_MINT, address)]) {
    const sigs = (await rpc("getSignaturesForAddress", [a.toBase58(), { limit: 100, commitment: "confirmed" }])) as { signature: string }[];
    for (const s of sigs) {
      const tx = (await rpc("getTransaction", [
        s.signature,
        { encoding: "json", commitment: "confirmed", maxSupportedTransactionVersion: 1 },
      ])) as { transaction: { message: { accountKeys: string[] } }; meta?: { loadedAddresses?: { writable: string[]; readonly: string[] } } } | null;
      if (!tx) continue;
      for (const k of tx.transaction.message.accountKeys) seen.add(k);
      for (const k of [...(tx.meta?.loadedAddresses?.writable ?? []), ...(tx.meta?.loadedAddresses?.readonly ?? [])]) seen.add(k);
    }
  }
  return seen;
}
