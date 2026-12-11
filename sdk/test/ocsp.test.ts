/**
 * OCSP responses recorded from NVIDIA's responder (ocsp.ndis.nvidia.com) and
 * from a local openssl test CA, each answering a request built with a fixed
 * nonce.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { X509Certificate } from "node:crypto";
import { checkOcsp, checkOcspResponse } from "../src/ocsp.ts";

const fx = (f: string) => readFileSync(new URL(`./fixtures/ocsp/${f}`, import.meta.url));
const cert = (f: string) => new X509Certificate(fx(f));
const ca = cert("ca.pem");
const good = cert("good.pem");
const revoked = cert("revoked.pem");
const NONCE = Buffer.alloc(32, 9);

const gpuChain = (
  JSON.parse(readFileSync(new URL("./fixtures/nvidia-h100-sample.json", import.meta.url), "utf8")).cert_chain as string
)
  .match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g)!
  .map((p) => new X509Certificate(p));

describe("ocsp", () => {
  it("accepts NVIDIA's real answer for the H100 Provisioner ICA", () => {
    const r = checkOcspResponse(
      fx("nvidia-provisioner-ica.resp"),
      gpuChain[2],
      gpuChain[3],
      Buffer.alloc(32, 7),
      new Date("2026-12-11T12:00:00Z"),
    );
    assert.equal(r.status, "good");
  });

  it("rejects NVIDIA's answer once it is stale", () => {
    assert.throws(
      () =>
        checkOcspResponse(fx("nvidia-provisioner-ica.resp"), gpuChain[2], gpuChain[3], Buffer.alloc(32, 7), new Date("2026-12-20T00:00:00Z")),
      /stale/,
    );
  });

  it("rejects a replayed answer (different nonce)", () => {
    assert.throws(
      () => checkOcspResponse(fx("nvidia-provisioner-ica.resp"), gpuChain[2], gpuChain[3], Buffer.alloc(32, 8), new Date("2026-12-11T12:00:00Z")),
      /nonce/,
    );
  });

  it("rejects an answer about another certificate", () => {
    assert.throws(
      () => checkOcspResponse(fx("nvidia-provisioner-ica.resp"), gpuChain[1], gpuChain[2], Buffer.alloc(32, 7), new Date("2026-12-11T12:00:00Z")),
      /not authorized by the issuer|signature invalid|not about this certificate/,
    );
  });

  it("accepts good from a delegated responder", () => {
    assert.equal(checkOcspResponse(fx("good.resp"), good, ca, NONCE).status, "good");
  });

  it("rejects a revoked certificate", () => {
    assert.throws(() => checkOcspResponse(fx("revoked.resp"), revoked, ca, NONCE), /revoked/);
  });

  it("rejects a responder without the OCSP signing EKU", () => {
    assert.throws(() => checkOcspResponse(fx("noeku.resp"), good, ca, NONCE), /lacks OCSP signing/);
  });

  it("rejects a tampered response", () => {
    const der = Buffer.from(fx("revoked.resp"));
    // Change one digit of a signed timestamp.
    const at = der.indexOf(Buffer.from("Z", "latin1")) - 1;
    der[at] ^= 0x01;
    assert.throws(() => checkOcspResponse(der, revoked, ca, NONCE), /signature invalid|GeneralizedTime/);
  });

  it("posts a SHA-384 request to the certificate's responder", async () => {
    let url = "";
    let type = "";
    const fetch = async (u: string, init: { headers: Record<string, string> }) => {
      url = u;
      type = init.headers["content-type"];
      return { ok: true, status: 200, arrayBuffer: async () => new Uint8Array(fx("good.resp")).buffer };
    };
    const r = await checkOcsp(good, ca, { fetch, nonce: NONCE });
    assert.equal(r.status, "good");
    assert.equal(url, "http://ocsp.test");
    assert.equal(type, "application/ocsp-request");
  });
});
