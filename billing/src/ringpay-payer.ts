/**
 * Pay a credit quote with RingPay: a private transfer from a Helius Privacy
 * Rings balance (default ring), with the quote's order id in the encrypted
 * memo. The amount, the asset and the memo are hidden onchain; who pays whom is
 * not (in the default ring the sender signs and the recipient's view tag shows).
 */
import { SOL_MINT } from "@heliuslabs/spr";
import { parsePaymentRequest, payRequest, prepareRequest, type RingSession } from "@ringstack/core";
import type { Cluster } from "@ringstack/core/receipt";
import { CreditError, type CreditPayer, type CreditQuote, RINGPAY_PAYMENT_HEADER } from "../../sdk/src/credits.ts";

export interface RingPayerOptions {
  cluster: Cluster;
  /** Refuse quotes above this many lamports. */
  maxLamports: bigint;
  /** Only pay this recipient (the operator's registered address), when set. */
  recipient?: string;
}

export function ringPayer(session: RingSession, opts: RingPayerOptions): CreditPayer {
  return {
    method: "ringpay",
    async pay(quote: CreditQuote) {
      if (!quote.ringpay) throw new CreditError("the billing service offers no RingPay payment");
      const request = parsePaymentRequest(quote.ringpay.ringpay);
      if (request.mint !== SOL_MINT) throw new CreditError("RingPay credit must be paid in SOL");
      if (opts.recipient && request.recipient !== opts.recipient) throw new CreditError(`unexpected payee ${request.recipient}`);
      // Checks cluster, the payee's registration and converts the amount, without paying.
      const { amount } = await prepareRequest(session, request, { cluster: opts.cluster });
      if (amount !== BigInt(quote.lamports)) throw new CreditError(`asked to pay ${amount}, quote is ${quote.lamports} lamports`);
      if (amount > opts.maxLamports) throw new CreditError(`quote ${amount} exceeds the limit ${opts.maxLamports}`);
      const paid = await payRequest(session, request, { cluster: opts.cluster });
      return { [RINGPAY_PAYMENT_HEADER]: paid.payment.signature };
    },
  };
}
