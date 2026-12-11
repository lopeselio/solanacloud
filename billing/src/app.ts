/**
 * Credit billing: sells prepaid inference credit for an enclave, paid either
 *
 *   - with x402 (exact scheme, USDC on Solana devnet, settled by a facilitator): public, or
 *   - with RingPay (a Helius Privacy Rings transfer, ringstack's paywall): amount hidden,
 *
 * and answers a grant signed with the operator key, which the enclave gateway
 * checks (CREDIT_ISSUERS). The service never sees prompts: the client sends
 * those to the enclave over attested TLS, with the grant.
 *
 *   POST /v1/credits {credit, lamports}
 *     no payment header  → 402 {x402, ringpay} (+ PAYMENT-REQUIRED, RingPay-Request headers)
 *     PAYMENT-SIGNATURE  → verify + settle with the facilitator → 200 {grant, transaction}
 *     RingPay-Payment    → verify the vendor's output and order memo → 200 {grant, transaction}
 *   GET /v1/credits/info  → issuer, enclave, prices
 */
import type { Paywall } from "@ringstack/paywall";
import type { x402ResourceServer } from "@x402/core/server";
import { decodePaymentSignatureHeader, encodePaymentRequiredHeader, encodePaymentResponseHeader } from "@x402/core/http";
import {
  CREDIT_HEADER,
  RINGPAY_PAYMENT_HEADER,
  RINGPAY_REQUEST_HEADER,
  X402_PAYMENT_HEADER,
  X402_REQUIRED_HEADER,
  X402_RESPONSE_HEADER,
  signCredit,
  type CreditQuote,
} from "../../sdk/src/credits.ts";
import { b58 } from "../../sdk/src/crypto.ts";

export { CREDIT_HEADER };

export interface BillingConfig {
  /** 64-byte Solana keypair of the operator: signs grants and receives x402 payments. */
  operatorSecret: Uint8Array;
  /** Enclave receipt-signer pubkey (base58) the grants are bound to. */
  enclaveSigner: string;
  /** x402 resource server, registered for `network` and initialized. */
  x402?: { server: x402ResourceServer; network: string; asset: string; decimals: number; perSol: bigint };
  /** RingPay paywall (SOL), when the operator accepts Helius Privacy Rings payments. */
  ringpay?: Paywall;
  /** Grant lifetime. Default one day. */
  ttlSeconds?: number;
  minLamports?: bigint;
  maxLamports?: bigint;
  /** Public URL of this service, for the x402 resource description. */
  publicUrl?: string;
  now?: () => number;
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

/** `lamports` as SOL in decimal, exact (RingPay prices are UI units). */
export function lamportsToSol(lamports: bigint): string {
  const whole = lamports / 1_000_000_000n;
  const frac = (lamports % 1_000_000_000n).toString().padStart(9, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : `${whole}`;
}

/** Atomic units of the x402 asset for `lamports` of credit, rounded up. */
export function x402Amount(lamports: bigint, perSol: bigint): bigint {
  return (lamports * perSol + 999_999_999n) / 1_000_000_000n;
}

/** What a RingPay payment is bound to: this credit and amount. */
const ringResource = (credit: string, lamports: bigint) => `credit ${credit} ${lamports}`;

export function createBilling(cfg: BillingConfig) {
  const operator = b58.encode(cfg.operatorSecret.slice(32, 64));
  const ttl = cfg.ttlSeconds ?? 86_400;
  const min = cfg.minLamports ?? 10_000n;
  const max = cfg.maxLamports ?? 1_000_000_000n;
  const now = cfg.now ?? (() => Date.now());
  /** Credit ids already granted, and x402 payloads already settled: a payment buys one grant. */
  const granted = new Set<string>();

  const grant = (credit: string, lamports: bigint) => {
    granted.add(credit);
    return signCredit(
      { credit, enclave: cfg.enclaveSigner, lamports, expiresAt: Math.floor(now() / 1000) + ttl },
      cfg.operatorSecret,
    ).header;
  };

  async function x402Requirements(lamports: bigint) {
    const x = cfg.x402!;
    return x.server.buildPaymentRequirements({
      scheme: "exact",
      network: x.network as `${string}:${string}`,
      payTo: operator,
      price: { asset: x.asset, amount: x402Amount(lamports, x.perSol).toString() },
      maxTimeoutSeconds: 120,
    });
  }

  async function quote(credit: string, lamports: bigint, reason?: string): Promise<Response> {
    const body: CreditQuote = { error: "payment_required", credit, lamports: lamports.toString(), ...(reason ? { reason } : {}) };
    const headers: Record<string, string> = {};
    if (cfg.x402) {
      const reqs = await x402Requirements(lamports);
      const pr = await cfg.x402.server.createPaymentRequiredResponse(reqs, {
        url: `${cfg.publicUrl ?? "http://localhost"}/v1/credits`,
        description: `${lamports} lamports of inference credit`,
        mimeType: "application/json",
      });
      body.x402 = pr;
      headers[X402_REQUIRED_HEADER] = encodePaymentRequiredHeader(pr);
    }
    if (cfg.ringpay) {
      const challenge = cfg.ringpay.challenge(ringResource(credit, lamports), lamportsToSol(lamports), reason);
      body.ringpay = challenge;
      headers[RINGPAY_REQUEST_HEADER] = challenge.ringpay;
    }
    return json(402, body, headers);
  }

  async function payX402(header: string, credit: string, lamports: bigint): Promise<Response> {
    const x = cfg.x402!;
    let payload;
    try {
      payload = decodePaymentSignatureHeader(header);
    } catch {
      return quote(credit, lamports, "malformed PAYMENT-SIGNATURE");
    }
    const reqs = await x402Requirements(lamports);
    const match = x.server.findMatchingRequirements(reqs, payload);
    if (!match) return quote(credit, lamports, "payment does not match this quote");
    const verified = await x.server.verifyPayment(payload, match);
    if (!verified.isValid) return quote(credit, lamports, `payment invalid: ${verified.invalidReason ?? "unknown"}`);
    // Reserve the id before settling, so two payments can't race for one credit.
    if (granted.has(credit)) return json(409, { error: "credit id already granted" });
    granted.add(credit);
    const settled = await x.server.settlePayment(payload, match).catch((e: Error) => ({
      success: false as const,
      errorReason: e.message,
      transaction: "",
      network: x.network,
    }));
    if (!settled.success) {
      granted.delete(credit);
      return quote(credit, lamports, `settlement failed: ${settled.errorReason ?? "unknown"}`);
    }
    return json(
      200,
      { grant: grant(credit, lamports), method: "x402", transaction: settled.transaction },
      { [X402_RESPONSE_HEADER]: encodePaymentResponseHeader(settled as Parameters<typeof encodePaymentResponseHeader>[0]) },
    );
  }

  async function payRing(signature: string, credit: string, lamports: bigint): Promise<Response> {
    try {
      await cfg.ringpay!.verify(signature, ringResource(credit, lamports));
    } catch (e) {
      return quote(credit, lamports, (e as Error).message);
    }
    if (granted.has(credit)) return json(409, { error: "credit id already granted" });
    return json(200, { grant: grant(credit, lamports), method: "ringpay", transaction: signature });
  }

  return async function handle(req: Request): Promise<Response> {
    const url = new URL(req.url);
    if (req.method === "GET" && url.pathname === "/v1/credits/info") {
      return json(200, {
        issuer: operator,
        enclave: cfg.enclaveSigner,
        minLamports: min.toString(),
        maxLamports: max.toString(),
        ttlSeconds: ttl,
        methods: [
          ...(cfg.x402 ? [{ method: "x402", network: cfg.x402.network, asset: cfg.x402.asset, perSol: cfg.x402.perSol.toString() }] : []),
          ...(cfg.ringpay ? [{ method: "ringpay", asset: "SOL", perSol: "1000000000" }] : []),
        ],
      });
    }
    if (url.pathname !== "/v1/credits") return json(404, { error: "not found" });
    if (req.method !== "POST") return json(405, { error: "use POST" });

    let credit: string;
    let lamports: bigint;
    try {
      const body = (await req.json()) as { credit?: unknown; lamports?: unknown };
      credit = String(body.credit);
      if (b58.decode(credit).length !== 32) throw new Error("credit must be 32 bytes");
      lamports = BigInt(String(body.lamports));
    } catch (e) {
      return json(400, { error: `body must be {credit: base58 32 bytes, lamports}: ${(e as Error).message}` });
    }
    if (lamports < min || lamports > max) return json(400, { error: `lamports must be in ${min}..${max}` });
    if (granted.has(credit)) return json(409, { error: "credit id already granted; use a fresh one" });

    const x402Header = req.headers.get(X402_PAYMENT_HEADER);
    const ringHeader = req.headers.get(RINGPAY_PAYMENT_HEADER);
    if (x402Header && cfg.x402) return payX402(x402Header, credit, lamports);
    if (ringHeader && cfg.ringpay) return payRing(ringHeader.trim(), credit, lamports);
    return quote(credit, lamports);
  };
}
