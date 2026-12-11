/**
 * Uses a real attestation captured from an Azure Standard_DC2as_v5
 * confidential VM (AMD Milan, SEV-SNP), and checks that tampering with any
 * link in the chain is rejected.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { X509Certificate } from "node:crypto";
import { verifyAttestation } from "../src/attestation.ts";
import { verifyAzureSnp } from "../src/azure-snp.ts";
import type { AttestationReport } from "../src/types.ts";

const fixture: AttestationReport = JSON.parse(
  readFileSync(new URL("./fixtures/azure-snp-report.json", import.meta.url), "utf8"),
);
const clone = (): AttestationReport => structuredClone(fixture);
const nonce = Buffer.from(fixture.nonce, "hex");
const expected = { measurement: fixture.measurement, signer: fixture.signer };

function mutateB64(s: string, offset: number): string {
  const b = Buffer.from(s, "base64");
  b[offset] ^= 0x01;
  return b.toString("base64");
}

describe("azure-snp (real hardware evidence)", () => {
  it("verifies end to end and reproduces the measurement", () => {
    const v = verifyAzureSnp(fixture.evidence!, fixture.report_data);
    assert.equal(v.measurement, fixture.measurement);
    verifyAttestation(fixture, nonce, expected); // no allowStub needed
  });

  it("rejects a measurement that is not approved onchain", () => {
    assert.throws(
      () => verifyAttestation(fixture, nonce, { ...expected, measurement: "00".repeat(32) }),
      /measurement/,
    );
  });

  it("rejects a tampered SNP report (signature)", () => {
    const r = clone();
    r.evidence!.hcl_report = mutateB64(r.evidence!.hcl_report, 32 + 0x90); // measurement byte
    assert.throws(() => verifyAzureSnp(r.evidence!, r.report_data), /SNP report signature invalid/);
  });

  it("rejects tampered runtime data", () => {
    const r = clone();
    // inside the runtime JSON: HCL header (32) + SNP report (1184) + runtime header (20)
    r.evidence!.hcl_report = mutateB64(r.evidence!.hcl_report, 32 + 1184 + 20 + 40);
    assert.throws(() => verifyAzureSnp(r.evidence!, r.report_data), /runtime data not bound/);
  });

  it("rejects a report produced for different report_data (replay)", () => {
    assert.throws(() => verifyAzureSnp(fixture.evidence!, "11".repeat(32)), /user-data/);
  });

  it("rejects PCR values that do not match the quote", () => {
    const r = clone();
    r.evidence!.tpm_quote.pcr_values = mutateB64(r.evidence!.tpm_quote.pcr_values, 0);
    assert.throws(() => verifyAzureSnp(r.evidence!, r.report_data), /PCR values do not match/);
  });

  it("rejects a tampered TPM quote", () => {
    const r = clone();
    r.evidence!.tpm_quote.message = mutateB64(r.evidence!.tpm_quote.message, 20);
    assert.throws(() => verifyAzureSnp(r.evidence!, r.report_data), /quote signature invalid/);
  });

  it("rejects a VCEK chain that does not lead to a pinned AMD root", () => {
    const r = clone();
    // Replace the chain with only the ASK plus an unpinned self-signed "root".
    const ask = r.evidence!.cert_chain.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/)![0];
    const fakeRoot = new X509Certificate(r.evidence!.vcek_cert); // not self-signed → no ARK found
    r.evidence!.cert_chain = ask + "\n" + fakeRoot.toString();
    assert.throws(() => verifyAzureSnp(r.evidence!, r.report_data), /ASK and ARK|unknown AMD root/);
  });

  it("rejects a VCEK swapped for another key", () => {
    const r = clone();
    r.evidence!.vcek_cert = r.evidence!.cert_chain.match(
      /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/,
    )![0]; // the ASK is not signed by itself
    assert.throws(() => verifyAzureSnp(r.evidence!, r.report_data), /VCEK not signed/);
  });

  it("rejects a claimed measurement that differs from the evidence", () => {
    const r = clone();
    r.measurement = "ab".repeat(32);
    assert.throws(
      () => verifyAttestation(r, nonce, { ...expected, measurement: r.measurement }),
      /does not match hardware evidence/,
    );
  });

  it("rejects GPU evidence that attests to a different nonce", () => {
    const gpu = JSON.parse(readFileSync(new URL("./fixtures/nvidia-h100-sample.json", import.meta.url), "utf8"));
    const r = clone();
    r.evidence!.gpus = [{ attestation_report: gpu.attestation_report, cert_chain: gpu.cert_chain }];
    assert.throws(() => verifyAzureSnp(r.evidence!, r.report_data), /nonce/);
    assert.throws(() => verifyAttestation(r, nonce, expected), /rejected/);
  });
});
