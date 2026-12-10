import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { ed25519 } from "@noble/curves/ed25519.js";
import { AttestationError, verifyAttestation } from "../src/attestation.ts";
import { NO_TLS, b58, hexToBytes, reportDataFor, sha256Hex, utf8ToBytes } from "../src/crypto.ts";
import { NO_SESSION, RECEIPT_LEN, ReceiptError, receiptMessage, verifyReceipt } from "../src/receipt.ts";
import type { AttestationReport, Receipt } from "../src/types.ts";

const sk = ed25519.utils.randomSecretKey();
const pk = ed25519.getPublicKey(sk);
const signer = b58.encode(pk);
const measurement = sha256Hex("ai-cloud-server:v0.1.0");

function stubReport(nonce: Uint8Array, over: Partial<AttestationReport> = {}): AttestationReport {
  const tls = over.tls_spki_sha256 ?? NO_TLS;
  const report_data = reportDataFor(pk, hexToBytes(tls), nonce);
  const msg = utf8ToBytes(["ai-cloud-attest:v1", "stub", measurement, signer, report_data].join("|"));
  return {
    version: 1,
    tee: "stub",
    measurement,
    signer,
    tls_spki_sha256: tls,
    nonce: Buffer.from(nonce).toString("hex"),
    report_data,
    quote: Buffer.from(ed25519.sign(msg, sk)).toString("base64"),
    model: "m",
    price_per_1k_tokens: 10_000,
    ...over,
  };
}

describe("verifyAttestation", () => {
  const expected = { measurement, signer };

  it("accepts a fresh, matching stub report when stubs are allowed", () => {
    const nonce = randomBytes(32);
    verifyAttestation(stubReport(nonce), nonce, expected, { allowStub: true });
  });

  it("rejects stub reports by default", () => {
    const nonce = randomBytes(32);
    assert.throws(() => verifyAttestation(stubReport(nonce), nonce, expected), AttestationError);
  });

  it("rejects a replayed report (different nonce)", () => {
    const report = stubReport(randomBytes(32));
    assert.throws(
      () => verifyAttestation(report, randomBytes(32), expected, { allowStub: true }),
      /nonce mismatch/,
    );
  });

  it("rejects a measurement that is not the onchain one", () => {
    const nonce = randomBytes(32);
    assert.throws(
      () =>
        verifyAttestation(stubReport(nonce), nonce, { measurement: sha256Hex("evil"), signer }, {
          allowStub: true,
        }),
      /measurement/,
    );
  });

  it("rejects a report whose TLS key was swapped after signing", () => {
    const nonce = randomBytes(32);
    const r = { ...stubReport(nonce), tls_spki_sha256: "ab".repeat(32) };
    assert.throws(
      () => verifyAttestation(r, nonce, expected, { allowStub: true }),
      /report_data does not bind/,
    );
  });

  it("rejects a forged quote", () => {
    const nonce = randomBytes(32);
    const forged = stubReport(nonce, { quote: Buffer.alloc(64).toString("base64") });
    assert.throws(
      () => verifyAttestation(forged, nonce, expected, { allowStub: true }),
      /quote signature invalid/,
    );
  });
});

describe("verifyReceipt", () => {
  const body = utf8ToBytes(JSON.stringify({ messages: [{ role: "user", content: "hi" }] }));
  const content = "echo: hi";

  function signed(over: Partial<Receipt> = {}): Receipt {
    const r: Receipt = {
      session: NO_SESSION,
      request_hash: sha256Hex(body),
      response_hash: sha256Hex(content),
      prompt_tokens: 3,
      completion_tokens: 2,
      cost: 50,
      cumulative_cost: 50,
      signer,
      signature: "",
      version: 2,
      ...over,
    };
    r.signature = b58.encode(ed25519.sign(receiptMessage(r), sk));
    return r;
  }

  it("accepts a valid receipt", () => {
    verifyReceipt(signed(), body, content, signer);
  });

  it("rejects a tampered cost", () => {
    const r = { ...signed(), cumulative_cost: 1 };
    assert.throws(() => verifyReceipt(r, body, content, signer), /signature invalid/);
  });

  it("encodes the 147-byte layout the program parses", () => {
    const msg = receiptMessage(signed({ cumulative_cost: 0x0102 }));
    assert.equal(msg.length, RECEIPT_LEN);
    assert.equal(Buffer.from(msg.subarray(0, 19)).toString(), "ai-cloud-receipt:v2");
    assert.equal(Buffer.from(msg).readBigUInt64LE(139), 0x0102n);
  });

  it("rejects a receipt for a different response", () => {
    assert.throws(() => verifyReceipt(signed(), body, "other", signer), ReceiptError);
  });
});
