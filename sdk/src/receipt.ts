import { b58, sha256Hex, utf8ToBytes, verifyEd25519 } from "./crypto.js";
import type { Receipt } from "./types.js";

const RECEIPT_DOMAIN = "ai-cloud-receipt:v1";

export class ReceiptError extends Error {}

export function receiptMessage(r: Receipt): Uint8Array {
  return utf8ToBytes(
    [
      RECEIPT_DOMAIN,
      r.session,
      r.request_hash,
      r.response_hash,
      r.prompt_tokens,
      r.completion_tokens,
      r.cost,
      r.cumulative_cost,
    ].join("|"),
  );
}

/**
 * Verifies that a receipt was signed by the attested enclave key and covers
 * exactly the request we sent and the response we got.
 */
export function verifyReceipt(
  r: Receipt,
  requestBody: Uint8Array,
  responseContent: string,
  expectedSigner: string,
): void {
  if (r.signer !== expectedSigner) throw new ReceiptError("receipt signer is not the attested enclave");
  if (r.request_hash !== sha256Hex(requestBody)) throw new ReceiptError("request hash mismatch");
  if (r.response_hash !== sha256Hex(responseContent)) throw new ReceiptError("response hash mismatch");
  if (!verifyEd25519(b58.decode(r.signature), receiptMessage(r), b58.decode(r.signer))) {
    throw new ReceiptError("receipt signature invalid");
  }
}
