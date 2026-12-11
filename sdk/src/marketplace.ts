/**
 * Discovery and routing across independent providers.
 *
 * Everything here comes from the chain: which enclaves are listed, what they
 * charge, whether their image is still approved, and their provider's
 * reputation (sessions, verified settlements, lamports earned), which only the
 * program can write. Attestation then decides whether a listed enclave is
 * actually trustworthy right now.
 */
import { AiCloudClient, type ClientOptions } from "./client.ts";
import { bytesToHex } from "./crypto.ts";
import { type AiCloudProgram, type OnchainEnclave, type ProviderInfo, pdas, toProviderInfo } from "./program.ts";
import type { AttestationReport } from "./types.ts";

export interface Offering {
  enclave: OnchainEnclave;
  provider: ProviderInfo;
}

export interface OfferingFilter {
  /** Exact model name, as the enclave lists it. */
  model?: string;
  maxPricePerThousandTokens?: number;
}

/** Active enclaves with an approved measurement and a provider, matching `filter`. */
export async function listOfferings(program: AiCloudProgram, filter: OfferingFilter = {}): Promise<Offering[]> {
  const enclaves = (await program.program.account.enclave.all()).filter(
    (e) =>
      e.account.active &&
      (filter.model === undefined || e.account.model === filter.model) &&
      (filter.maxPricePerThousandTokens === undefined ||
        e.account.pricePerThousandTokens.toNumber() <= filter.maxPricePerThousandTokens),
  );
  if (enclaves.length === 0) return [];

  const measurementHex = enclaves.map((e) => bytesToHex(Uint8Array.from(e.account.measurement)));
  const providerAddrs = enclaves.map((e) => pdas.provider(e.account.operator));
  const [measurements, providers] = await Promise.all([
    program.program.account.measurement.fetchMultiple(measurementHex.map((h) => pdas.measurement(h))),
    program.program.account.provider.fetchMultiple(providerAddrs),
  ]);

  const out: Offering[] = [];
  enclaves.forEach((e, i) => {
    const m = measurements[i];
    const p = providers[i];
    if (!m?.approved || !p) return;
    out.push({
      enclave: {
        address: e.publicKey,
        operator: e.account.operator,
        signer: e.account.signer.toBase58(),
        measurement: measurementHex[i],
        model: e.account.model,
        endpoint: e.account.endpoint,
        pricePerThousandTokens: e.account.pricePerThousandTokens.toNumber(),
      },
      provider: toProviderInfo(providerAddrs[i], p),
    });
  });
  return out;
}

export type RankBy = "price" | "reputation";

/**
 * "price": cheapest first, then the more proven provider.
 * "reputation": most lamports earned through verified receipts first, then cheapest.
 */
export function rankOfferings(offers: Offering[], by: RankBy = "price"): Offering[] {
  const price = (o: Offering) => o.enclave.pricePerThousandTokens;
  const earned = (o: Offering) => o.provider.lamportsEarned;
  return [...offers].sort((a, b) =>
    by === "price" ? price(a) - price(b) || earned(b) - earned(a) : earned(b) - earned(a) || price(a) - price(b),
  );
}

export interface Skipped {
  offering: Offering;
  error: string;
}

export interface Routed {
  client: AiCloudClient;
  offering: Offering;
  report: AttestationReport;
  /** Offerings tried first that failed attestation or were unreachable. */
  skipped: Skipped[];
}

/**
 * Attests offerings in order and returns a connected client for the first one
 * that passes. An unreachable or unverifiable enclave is skipped, never used.
 */
export async function connectBest(
  program: AiCloudProgram,
  offers: Offering[],
  opts: Omit<ClientOptions, "program" | "enclave" | "session"> = {},
): Promise<Routed> {
  const skipped: Skipped[] = [];
  for (const offering of offers) {
    const client = new AiCloudClient({ ...opts, program, enclave: offering.enclave.address });
    try {
      const report = await client.connect();
      return { client, offering, report, skipped };
    } catch (e) {
      await client.close().catch(() => {});
      skipped.push({ offering, error: (e as Error).message });
    }
  }
  const why = skipped.map((s) => `${s.offering.provider.name}: ${s.error}`).join("; ");
  throw new Error(`no listed enclave passed attestation${why ? ` (${why})` : ""}`);
}

