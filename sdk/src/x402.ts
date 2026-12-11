/**
 * Pay a credit quote with x402 (`exact` scheme on Solana): a USDC transfer the
 * client signs and the facilitator completes and submits. Public: payer,
 * recipient and amount are all visible onchain.
 */
import { createKeyPairSignerFromBytes } from "@solana/kit";
import { x402Client } from "@x402/core/client";
import { encodePaymentSignatureHeader } from "@x402/core/http";
import { toClientSvmSigner } from "@x402/svm";
import { ExactSvmScheme } from "@x402/svm/exact/client";
import { CreditError, type CreditPayer, type CreditQuote, X402_PAYMENT_HEADER } from "./credits.ts";

export const SOLANA_DEVNET = "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1";

export interface X402PayerOptions {
  rpcUrl?: string;
  /** Refuse to pay more than this per purchase (x402 Money, e.g. "$5"). Default "$1". */
  maxAmountPerPayment?: string;
}

/** `secretKey`: a 64-byte Solana keypair (as in id.json). */
export async function x402Payer(secretKey: Uint8Array, opts: X402PayerOptions = {}): Promise<CreditPayer> {
  const signer = await createKeyPairSignerFromBytes(secretKey);
  const client = x402Client.fromConfig({
    schemes: [{ network: "solana:*", client: new ExactSvmScheme(toClientSvmSigner(signer), opts.rpcUrl ? { rpcUrl: opts.rpcUrl } : undefined) }],
    spendControls: { maxAmountPerPayment: opts.maxAmountPerPayment ?? "$1" },
  });
  return {
    method: "x402",
    async pay(quote: CreditQuote) {
      if (!quote.x402) throw new CreditError("the billing service offers no x402 payment");
      const payload = await client.createPaymentPayload(quote.x402 as Parameters<typeof client.createPaymentPayload>[0]);
      return { [X402_PAYMENT_HEADER]: encodePaymentSignatureHeader(payload) };
    },
  };
}
