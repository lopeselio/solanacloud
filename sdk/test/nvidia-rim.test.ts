/**
 * NVIDIA's real RIMs for the sample H100 report (driver 550.90.07, VBIOS
 * 96.00.9F.00.01), as served by rim.attestation.nvidia.com. The driver RIM's
 * signer expired on 2026-06-01 and the VBIOS RIM's was issued on 2026-01-07,
 * so these checks run at a fixed date inside both windows.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { verifyGpuEvidence } from "../src/nvidia-gpu.ts";
import { checkGpuAgainstRims, parseRim, rimIdsFor, verifyGpuRims } from "../src/nvidia-rim.ts";

const fx = JSON.parse(readFileSync(new URL("./fixtures/nvidia-h100-sample.json", import.meta.url), "utf8"));
const gpu = verifyGpuEvidence({ attestation_report: fx.attestation_report, cert_chain: fx.cert_chain }, fx.nonce);
const DRIVER = "NV_GPU_DRIVER_GH100_550.90.07";
const VBIOS = "NV_GPU_VBIOS_1010_0200_882_96009F0001";
const rimJson = (id: string) =>
  JSON.parse(readFileSync(new URL(`./fixtures/nvidia-rims/${id}.json`, import.meta.url), "utf8"));
const xmlOf = (id: string) => Buffer.from(rimJson(id).rim, "base64").toString("utf8");
const AT = new Date("2026-03-01T00:00:00Z");

describe("nvidia RIMs (real reference values)", () => {
  it("derives the RIM IDs NVIDIA files this GPU under", () => {
    assert.deepEqual(rimIdsFor(gpu), { driver: DRIVER, vbios: VBIOS });
  });

  it("verifies both RIMs and matches every active measurement", () => {
    const driver = parseRim(xmlOf(DRIVER), AT);
    const vbios = parseRim(xmlOf(VBIOS), AT);
    assert.equal(driver.version, "550.90.07");
    assert.equal(vbios.version, "96.00.9F.00.01");
    assert.equal(checkGpuAgainstRims(gpu, driver, vbios), 33);
  });

  it("fetches through the RIM service and caches", async () => {
    const urls: string[] = [];
    const fetch = async (url: string) => {
      urls.push(url);
      const id = decodeURIComponent(url.split("/").pop()!);
      return { ok: true, status: 200, json: async () => rimJson(id) };
    };
    const cache = new Map<string, string>();
    assert.equal((await verifyGpuRims(gpu, { fetch, now: AT, cache, revocation: false })).checked, 33);
    await verifyGpuRims(gpu, { fetch, now: AT, cache, revocation: false });
    assert.equal(urls.length, 2);
  });

  it("rejects a GPU measurement that differs from the reference value", () => {
    const driver = parseRim(xmlOf(DRIVER), AT);
    const vbios = parseRim(xmlOf(VBIOS), AT);
    const changed = { ...gpu, measurements: [...gpu.measurements] };
    changed.measurements[7] = "00".repeat(48);
    assert.throws(() => checkGpuAgainstRims(changed, driver, vbios), /driver measurement 7 does not match/);
  });

  it("rejects a RIM for another driver version", () => {
    const driver = parseRim(xmlOf(DRIVER), AT);
    const vbios = parseRim(xmlOf(VBIOS), AT);
    assert.throws(() => checkGpuAgainstRims({ ...gpu, driverVersion: "550.90.08" }, driver, vbios), /driver RIM is for/);
  });

  it("rejects an edited golden value", () => {
    const xml = xmlOf(DRIVER);
    const i = xml.indexOf('active="True"');
    const at = xml.indexOf('Hash0="', i) + 7;
    const edited = xml.slice(0, at) + (xml[at] === "0" ? "1" : "0") + xml.slice(at + 1);
    assert.throws(() => parseRim(edited, AT), /signature invalid/);
  });

  it("ignores golden values smuggled in a comment", () => {
    // C14N drops comments, so the signature still verifies; the DOM must not read them.
    const xml = xmlOf(DRIVER).replace(
      "<ns0:Payload>",
      `<ns0:Payload><!-- <ns0:Resource type="Measurement" index="0" active="True" alternatives="1" ns2:Hash0="${"ab".repeat(48)}"/> -->`,
    );
    const rim = parseRim(xml, AT);
    assert.equal(rim.measurements.has(0), false);
  });

  it("rejects an expired RIM signing certificate", () => {
    assert.throws(() => parseRim(xmlOf(DRIVER), new Date("2026-12-11T00:00:00Z")), /not valid at/);
  });

  it("rejects a RIM chain that does not end at NVIDIA's root", () => {
    // Swap the GH100 CA for the VBIOS RIM's L3 certificate: the chain no longer links.
    const certs = (x: string) => [...x.matchAll(/<ds:X509Certificate>([^<]+)</g)].map((m) => m[1]);
    const xml = xmlOf(DRIVER);
    const forged = xml.replace(certs(xml)[2], certs(xmlOf(VBIOS))[1]);
    assert.throws(() => parseRim(forged, AT), /not signed by its issuer/);
  });
});
