import { b58, hexToBytes, sha256Hex, utf8ToBytes, verifyEd25519 } from "./crypto.js";
import type { Receipt } from "./types.js";

/** Matches programs/ai-cloud/src/receipt.rs. */
export const RECEIPT_DOMAIN = utf8ToBytes("ai-cloud-receipt:v2");
export const RECEIPT_LEN = 147;
/** The all-zero pubkey, used when no session header is sent. */
export const NO_SESSION = "11111111111111111111111111111111";

export class ReceiptError extends Error {}

/** The exact 147 bytes the enclave signs and the program parses. */
export function receiptMessage(r: Receipt): Uint8Array {
  const msg = new Uint8Array(RECEIPT_LEN);
  const view = new DataView(msg.buffer);
  const session = b58.decode(r.session);
  if (session.length !== 32) throw new ReceiptError("session must be a 32-byte pubkey");

  msg.set(RECEIPT_DOMAIN, 0);
  msg.set(session, 19);
  msg.set(hexToBytes(r.request_hash), 51);
  msg.set(hexToBytes(r.response_hash), 83);
  view.setBigUint64(115, BigInt(r.prompt_tokens), true);
  view.setBigUint64(123, BigInt(r.completion_tokens), true);
  view.setBigUint64(131, BigInt(r.cost), true);
  view.setBigUint64(139, BigInt(r.cumulative_cost), true);
  return msg;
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
