/**
 * Uses NVIDIA's own sample H100 attestation (nvtrust) and checks that
 * tampering with the report, the nonce or the certificate chain is rejected.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { verifyGpuEvidence, type GpuEvidence } from "../src/nvidia-gpu.ts";

const fx = JSON.parse(readFileSync(new URL("./fixtures/nvidia-h100-sample.json", import.meta.url), "utf8"));
const ev: GpuEvidence = { attestation_report: fx.attestation_report, cert_chain: fx.cert_chain };
const flip = (hex: string, byte: number) => {
  const b = Buffer.from(hex, "hex");
  b[byte] ^= 0x01;
  return b.toString("hex");
};

describe("nvidia h100 evidence", () => {
  it("verifies NVIDIA's sample report", () => {
    const v = verifyGpuEvidence(ev, fx.nonce);
    assert.equal(v.measurements.length, 64);
    assert.equal(v.driverVersion, "550.90.07");
    assert.match(v.vbiosVersion, /^96\.00\.9F\.00\.01$/);
    assert.match(v.measurement, /^[0-9a-f]{64}$/);
  });

  it("rejects a different nonce", () => {
    assert.throws(() => verifyGpuEvidence(ev, "00".repeat(32)), /nonce/);
  });

  it("rejects a tampered nonce in the signed request", () => {
    const bad = { ...ev, attestation_report: flip(ev.attestation_report, 10) };
    const nonce = Buffer.from(bad.attestation_report, "hex").subarray(4, 36).toString("hex");
    assert.throws(() => verifyGpuEvidence(bad, nonce), /signature/);
  });

  it("rejects a tampered measurement", () => {
    assert.throws(() => verifyGpuEvidence({ ...ev, attestation_report: flip(ev.attestation_report, 37 + 8 + 10) }, fx.nonce), /signature/);
  });

  it("rejects a chain that does not end at NVIDIA", () => {
    const pems = ev.cert_chain.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g)!;
    // Drop the GH100 Identity certificate: the provisioner no longer chains to the root.
    const broken = [pems[0], pems[1], pems[2], pems[2], pems[4]].join("\n");
    assert.throws(() => verifyGpuEvidence({ ...ev, cert_chain: broken }, fx.nonce), /not signed/);
  });

  it("rejects a leaf from another GPU", () => {
    const pems = ev.cert_chain.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g)!;
    const swapped = [pems[1], pems[1], pems[2], pems[3], pems[4]].join("\n");
    assert.throws(() => verifyGpuEvidence({ ...ev, cert_chain: swapped }, fx.nonce), /not signed|FWID|firmware/);
  });
});
