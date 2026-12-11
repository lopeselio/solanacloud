/**
 * Prepaid credits: pay a billing service with x402 (public USDC) or RingPay
 * (a Helius Privacy Rings transfer, amount hidden), receive a grant signed by
 * the operator, and send it with each request in `X-AI-Cloud-Credit`.
 *
 * The grant is a fixed 98-byte message (server/ai_cloud_server/credits.py):
 *
 *   "ai-cloud-credit:v1" (18) | credit id (32) | enclave signer (32) |
 *   lamports u64 LE | expires_at i64 LE (unix seconds)
 *
 * sent as base64(message || ed25519 signature). The credit id is random and
 * chosen by the client; the enclave bills receipts under it, as a session.
 */
import { randomBytes } from "node:crypto";
import { ed25519 } from "@noble/curves/ed25519.js";
import { b58, utf8ToBytes, verifyEd25519 } from "./crypto.ts";

export const CREDIT_HEADER = "x-ai-cloud-credit";
export const CREDIT_DOMAIN = utf8ToBytes("ai-cloud-credit:v1");
export const CREDIT_LEN = 98;

/** x402 v2 headers. */
export const X402_PAYMENT_HEADER = "payment-signature";
export const X402_REQUIRED_HEADER = "payment-required";
export const X402_RESPONSE_HEADER = "payment-response";
/** RingPay 402 headers (ringstack's @ringstack/paywall). */
export const RINGPAY_PAYMENT_HEADER = "ringpay-payment";
export const RINGPAY_REQUEST_HEADER = "ringpay-request";

export class CreditError extends Error {
  override name = "CreditError";
}

export interface CreditFields {
  /** Credit id, base58 (32 bytes). */
  credit: string;
  /** Enclave receipt-signer pubkey, base58. */
  enclave: string;
  lamports: bigint;
  /** Unix seconds. */
  expiresAt: number;
}

export interface CreditGrant extends CreditFields {
  /** The header value: base64(message || signature). */
  header: string;
  signature: Uint8Array;
}

export const newCreditId = (): string => b58.encode(randomBytes(32));

function key32(b58str: string, what: string): Uint8Array {
  let raw: Uint8Array;
  try {
    raw = b58.decode(b58str);
  } catch {
    throw new CreditError(`${what} is not base58`);
  }
  if (raw.length !== 32) throw new CreditError(`${what} is not 32 bytes`);
  return raw;
}

export function encodeCredit(f: CreditFields): Uint8Array {
  const msg = new Uint8Array(CREDIT_LEN);
  const view = new DataView(msg.buffer);
  msg.set(CREDIT_DOMAIN, 0);
  let off = CREDIT_DOMAIN.length;
  msg.set(key32(f.credit, "credit id"), off);
  msg.set(key32(f.enclave, "enclave"), off + 32);
  view.setBigUint64(off + 64, f.lamports, true);
  view.setBigInt64(off + 72, BigInt(f.expiresAt), true);
  return msg;
}

/** Billing side: sign a grant with the issuer's ed25519 secret key (32-byte seed or 64-byte Solana key). */
export function signCredit(f: CreditFields, issuerSecret: Uint8Array): CreditGrant {
  const msg = encodeCredit(f);
  const signature = ed25519.sign(msg, issuerSecret.slice(0, 32));
  const header = Buffer.concat([msg, signature]).toString("base64");
  return { ...f, header, signature };
}

/** Parse a grant header. With `issuer`, also require its signature. */
export function parseCredit(header: string, issuer?: string): CreditGrant {
  const raw = Buffer.from(header.trim(), "base64");
  if (raw.length !== CREDIT_LEN + 64) throw new CreditError("credit grant has the wrong length");
  const msg = raw.subarray(0, CREDIT_LEN);
  if (!msg.subarray(0, CREDIT_DOMAIN.length).equals(CREDIT_DOMAIN)) throw new CreditError("not a credit grant");
  const signature = new Uint8Array(raw.subarray(CREDIT_LEN));
  if (issuer && !verifyEd25519(signature, msg, key32(issuer, "issuer"))) {
    throw new CreditError("credit grant is not signed by the issuer");
  }
  const off = CREDIT_DOMAIN.length;
  const view = new DataView(msg.buffer, msg.byteOffset, msg.byteLength);
  return {
    credit: b58.encode(msg.subarray(off, off + 32)),
    enclave: b58.encode(msg.subarray(off + 32, off + 64)),
    lamports: view.getBigUint64(off + 64, true),
    expiresAt: Number(view.getBigInt64(off + 72, true)),
    header: header.trim(),
    signature,
  };
}

/** What the billing service answers with 402: one quote, payable either way. */
export interface CreditQuote {
  error: "payment_required";
  credit: string;
  lamports: string;
  /** Why an attached payment was refused, when one was. */
  reason?: string;
  /** x402 v2 PaymentRequired (also in the PAYMENT-REQUIRED header). */
  x402?: unknown;
  /** RingPay challenge (@ringstack/paywall PaymentChallenge), when the service accepts RingPay. */
  ringpay?: { ringpay: string; nonce: string; price: string; mint: string; expiresAt: string };
}

/** Pays a quote and returns the headers that prove it. */
export interface CreditPayer {
  readonly method: "x402" | "ringpay";
  pay(quote: CreditQuote): Promise<Record<string, string>>;
}

export interface Purchase {
  grant: CreditGrant;
  method: CreditPayer["method"];
  /** Settlement transaction signature. */
  transaction?: string;
}

/**
 * Buy `lamports` of credit for `credit` from the billing service at `url`.
 * Checks that the grant is the one asked for (and, with `issuer`, its signature).
 */
export async function buyCredits(
  url: string,
  req: { credit?: string; lamports: bigint },
  payer: CreditPayer,
  opts: { issuer?: string; fetch?: typeof fetch } = {},
): Promise<Purchase> {
  const f = opts.fetch ?? globalThis.fetch;
  const credit = req.credit ?? newCreditId();
  const endpoint = `${url.replace(/\/$/, "")}/v1/credits`;
  const body = JSON.stringify({ credit, lamports: req.lamports.toString() });
  const post = (headers: Record<string, string> = {}) =>
    f(endpoint, { method: "POST", headers: { "content-type": "application/json", ...headers }, body });

  const first = await post();
  if (first.status !== 402) throw new CreditError(`expected 402 from the billing service, got ${first.status}`);
  const quote = (await first.json()) as CreditQuote;
  if (quote.credit !== credit || quote.lamports !== req.lamports.toString()) {
    throw new CreditError("the quote is for a different credit");
  }

  const paid = await post(await payer.pay(quote));
  if (!paid.ok) {
    const detail = await paid.text();
    throw new CreditError(`payment refused (${paid.status}): ${detail.slice(0, 300)}`);
  }
  const out = (await paid.json()) as { grant: string; transaction?: string };
  const grant = parseCredit(out.grant, opts.issuer);
  if (grant.credit !== credit || grant.lamports !== req.lamports) {
    throw new CreditError("the grant does not match the purchase");
  }
  return { grant, method: payer.method, transaction: out.transaction };
}
