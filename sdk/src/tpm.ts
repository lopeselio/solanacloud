/** Minimal TPM 2.0 quote parsing/verification (TPMS_ATTEST + TPMT_SIGNATURE). */
import { createHash, verify as cryptoVerify, type KeyObject } from "node:crypto";

const TPM_GENERATED_VALUE = 0xff544347;
const TPM_ST_ATTEST_QUOTE = 0x8018;
const TPM_ALG_RSASSA = 0x0014;
const TPM_ALG_SHA256 = 0x000b;

export class TpmQuoteError extends Error {}

export interface ParsedQuote {
  extraData: Buffer;
  pcrSelection: { hashAlg: number; pcrs: number[] }[];
  pcrDigest: Buffer;
}

class Reader {
  off = 0;
  constructor(private b: Buffer) {}
  u8() { return this.b.readUInt8((this.off += 1) - 1); }
  u16() { return this.b.readUInt16BE((this.off += 2) - 2); }
  u32() { return this.b.readUInt32BE((this.off += 4) - 4); }
  bytes(n: number) {
    if (this.off + n > this.b.length) throw new TpmQuoteError("truncated TPM structure");
    return this.b.subarray(this.off, (this.off += n));
  }
  tpm2b() { return this.bytes(this.u16()); }
}

export function parseQuote(msg: Buffer): ParsedQuote {
  const r = new Reader(msg);
  if (r.u32() !== TPM_GENERATED_VALUE) throw new TpmQuoteError("not TPM-generated");
  if (r.u16() !== TPM_ST_ATTEST_QUOTE) throw new TpmQuoteError("not a quote");
  r.tpm2b(); // qualifiedSigner
  const extraData = Buffer.from(r.tpm2b());
  r.bytes(17 + 8); // clockInfo + firmwareVersion

  const pcrSelection = [];
  for (let i = r.u32(); i > 0; i--) {
    const hashAlg = r.u16();
    const bitmap = r.bytes(r.u8());
    const pcrs: number[] = [];
    bitmap.forEach((byte, idx) => {
      for (let bit = 0; bit < 8; bit++) if (byte & (1 << bit)) pcrs.push(idx * 8 + bit);
    });
    pcrSelection.push({ hashAlg, pcrs });
  }
  const pcrDigest = Buffer.from(r.tpm2b());
  return { extraData, pcrSelection, pcrDigest };
}

/** Verifies an RSASSA-SHA256 TPMT_SIGNATURE over `msg` with the attestation key. */
export function verifyQuoteSignature(msg: Buffer, sig: Buffer, ak: KeyObject): void {
  const r = new Reader(sig);
  if (r.u16() !== TPM_ALG_RSASSA || r.u16() !== TPM_ALG_SHA256) {
    throw new TpmQuoteError("unsupported quote signature scheme");
  }
  if (!cryptoVerify("sha256", msg, ak, r.tpm2b())) throw new TpmQuoteError("quote signature invalid");
}

/**
 * Full check: signature, qualifying data, PCR selection, and that the PCR
 * values we were given hash to the signed pcrDigest.
 */
export function verifyQuote(args: {
  message: Buffer;
  signature: Buffer;
  ak: KeyObject;
  qualifyingData: Buffer;
  pcrs: number[];
  pcrValues: Buffer;
}): void {
  verifyQuoteSignature(args.message, args.signature, args.ak);
  const q = parseQuote(args.message);
  if (!q.extraData.equals(args.qualifyingData)) throw new TpmQuoteError("quote nonce mismatch");

  const sel = q.pcrSelection;
  if (sel.length !== 1 || sel[0].hashAlg !== TPM_ALG_SHA256) {
    throw new TpmQuoteError("expected a single sha256 PCR bank");
  }
  if (sel[0].pcrs.join(",") !== [...args.pcrs].sort((a, b) => a - b).join(",")) {
    throw new TpmQuoteError("PCR selection mismatch");
  }
  if (args.pcrValues.length !== args.pcrs.length * 32) throw new TpmQuoteError("bad PCR values length");
  const digest = createHash("sha256").update(args.pcrValues).digest();
  if (!digest.equals(q.pcrDigest)) throw new TpmQuoteError("PCR values do not match quoted digest");
}
