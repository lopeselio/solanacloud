import "server-only";
import anchor from "@coral-xyz/anchor";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import { cacheLife } from "next/cache";
import { AiCloudProgram, PROGRAM_ID, pdas } from "@sdk/program.ts";
import { listOfferings, rankOfferings } from "@sdk/marketplace.ts";
import { bytesToHex } from "@sdk/crypto.ts";
import type { Listing, Marketplace } from "./types";

export const CLUSTER = "devnet";
export const RPC_URL = process.env.SOLANA_RPC_URL ?? "https://api.devnet.solana.com";
export const PROGRAM = PROGRAM_ID.toBase58();

export const explorer = (address: string) => `https://explorer.solana.com/address/${address}?cluster=${CLUSTER}`;

/** Read-only: the wallet never signs anything. */
function readOnlyProgram(): AiCloudProgram {
  const wallet = {
    publicKey: Keypair.generate().publicKey,
    signTransaction: () => Promise.reject(new Error("read-only")),
    signAllTransactions: () => Promise.reject(new Error("read-only")),
  };
  const connection = new Connection(RPC_URL, "confirmed");
  return new AiCloudProgram(new anchor.AnchorProvider(connection, wallet as never, { commitment: "confirmed" }));
}

/** Active, approved offerings with their provider's reputation; refreshed every few minutes. */
export async function getMarketplace(): Promise<Marketplace> {
  "use cache";
  cacheLife("minutes");
  const fetchedAt = new Date().toISOString();
  try {
    const offers = rankOfferings(await listOfferings(readOnlyProgram()), "reputation");
    const listings: Listing[] = offers.map((o) => ({
      enclave: o.enclave.address.toBase58(),
      endpoint: o.enclave.endpoint,
      model: o.enclave.model,
      measurement: o.enclave.measurement,
      pricePerThousandTokens: o.enclave.pricePerThousandTokens,
      provider: o.provider.address.toBase58(),
      providerName: o.provider.name,
      sessionsOpened: o.provider.sessionsOpened,
      settlements: o.provider.settlements,
      lamportsEarned: o.provider.lamportsEarned,
    }));
    return { ok: true, listings, fetchedAt };
  } catch (e) {
    return { ok: false, listings: [], fetchedAt, error: (e as Error).message };
  }
}

export interface OnchainMatch {
  enclave: string;
  provider: string;
  measurementApproved: boolean;
  measurementMatches: boolean;
}

/**
 * Finds the listed enclave whose receipt signer is `signer`. Not cached: the
 * verifier must see the chain as it is now (a measurement can be revoked).
 */
export async function findListedEnclave(signer: string, measurementHex: string): Promise<OnchainMatch | null> {
  const program = readOnlyProgram();
  const signerKey = new PublicKey(signer);
  // Enclave layout: 8-byte discriminator, operator (32), signer (32).
  const accounts = await program.program.account.enclave.all([
    { memcmp: { offset: 8 + 32, bytes: signerKey.toBase58() } },
  ]);
  const listed = accounts.find((a) => a.account.active);
  if (!listed) return null;
  const listedMeasurement = bytesToHex(Uint8Array.from(listed.account.measurement));
  const m = await program.program.account.measurement.fetchNullable(pdas.measurement(listedMeasurement));
  return {
    enclave: listed.publicKey.toBase58(),
    provider: pdas.provider(listed.account.operator).toBase58(),
    measurementApproved: Boolean(m?.approved),
    measurementMatches: listedMeasurement === measurementHex,
  };
}
