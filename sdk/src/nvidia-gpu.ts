/**
 * Verifier for NVIDIA Hopper (H100) confidential-computing attestation, as
 * returned by NVML nvmlDeviceGetConfComputeGpuAttestationReport and
 * nvmlDeviceGetConfComputeGpuCertificate.
 *
 * The report is an SPDM 1.1 GET_MEASUREMENTS request (37 bytes, carrying our
 * nonce) followed by the response, signed by the GPU's attestation key:
 *
 *   NVIDIA Device Identity CA (pinned) → GH100 Identity → Provisioner ICA
 *     → GSP BROM → GSP FMC leaf (FWID extension) → ECDSA P-384 signature
 *     over request ‖ response-without-signature
 *
 * The gateway uses report_data as the GPU nonce, so a GPU report is bound to
 * the same signer key, TLS key and client nonce as the CPU evidence.
 *
 * The GPU measurements are folded into the enclave measurement that an admin
 * approves onchain. nvidia-rim.ts additionally checks them against NVIDIA's
 * signed reference values (RIMs), which needs the network.
 */
import { X509Certificate, createHash, verify as cryptoVerify } from "node:crypto";
import { NVIDIA_DEVICE_ROOT } from "./nvidia-roots.ts";
import { extensionValue } from "./x509-ext.ts";

export class GpuError extends Error {}

export interface GpuEvidence {
  /** hex: SPDM GET_MEASUREMENTS request ‖ response */
  attestation_report: string;
  /** PEM chain from the GPU, leaf first, root last */
  cert_chain: string;
}

export interface VerifiedGpu {
  /** sha256 over all measurement blocks, in index order */
  measurement: string;
  measurements: string[];
  driverVersion: string;
  vbiosVersion: string;
  /** board identifiers, used to find the VBIOS RIM */
  project: string;
  projectSku: string;
  chipSku: string;
  fwid: string;
}

const REQUEST_LEN = 37;
const SIGNATURE_LEN = 96;
const SPDM_GET_MEASUREMENTS = 0xe0;
const SPDM_MEASUREMENTS = 0x60;
const CHAIN_LEN = 5;
const OPAQUE = { DRIVER_VERSION: 3, VBIOS_VERSION: 6, CHIP_SKU: 15, PROJECT: 17, PROJECT_SKU: 18, FWID: 20 } as const;
const TCG_DICE_FWID_OIDS = ["2.23.133.5.4.1", "2.23.133.5.4.1.1"];

interface ParsedReport {
  nonce: Buffer;
  measurements: Map<number, Buffer>;
  opaque: Map<number, Buffer>;
  signed: Buffer;
  signature: Buffer;
}

export function parseGpuReport(raw: Buffer): ParsedReport {
  const fail = (m: string): never => {
    throw new GpuError(`malformed GPU report: ${m}`);
  };
  if (raw.length < REQUEST_LEN + 8 + SIGNATURE_LEN) fail("too short");
  if (raw[1] !== SPDM_GET_MEASUREMENTS) fail("request is not GET_MEASUREMENTS");
  const nonce = raw.subarray(4, 36);
  const resp = raw.subarray(REQUEST_LEN);
  if (resp[1] !== SPDM_MEASUREMENTS) fail("response is not MEASUREMENTS");

  const blocks = resp[4];
  const recordLen = resp.readUIntLE(5, 3);
  let i = 8;
  const record = resp.subarray(i, i + recordLen);
  i += recordLen;
  i += 32; // responder nonce
  const opaqueLen = resp.readUInt16LE(i);
  i += 2;
  const opaqueRaw = resp.subarray(i, i + opaqueLen);
  i += opaqueLen;
  if (resp.length - i !== SIGNATURE_LEN) fail("unexpected trailing data");
  const signature = resp.subarray(i);

  const measurements = new Map<number, Buffer>();
  for (let j = 0; j < record.length; ) {
    const index = record[j];
    if (record[j + 1] !== 1) fail("measurement block is not DMTF");
    const size = record.readUInt16LE(j + 2);
    const m = record.subarray(j + 4, j + 4 + size);
    const valueSize = m.readUInt16LE(1);
    if (valueSize + 3 !== size) fail("measurement size mismatch");
    measurements.set(index, m.subarray(3));
    j += 4 + size;
  }
  if (measurements.size !== blocks) fail("block count mismatch");

  const opaque = new Map<number, Buffer>();
  for (let k = 0; k < opaqueRaw.length; ) {
    const type = opaqueRaw.readUInt16LE(k);
    const size = opaqueRaw.readUInt16LE(k + 2);
    opaque.set(type, opaqueRaw.subarray(k + 4, k + 4 + size));
    k += 4 + size;
  }
  return { nonce, measurements, opaque, signed: raw.subarray(0, raw.length - SIGNATURE_LEN), signature };
}

function splitPems(chain: string): X509Certificate[] {
  return (chain.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) ?? []).map(
    (p) => new X509Certificate(p),
  );
}

/** Hopper puts the FWID in the last 48 bytes of the TCG DICE extension. */
function certFwid(leaf: X509Certificate): Buffer {
  for (const oid of TCG_DICE_FWID_OIDS) {
    const value = extensionValue(leaf, oid);
    if (value) return value.subarray(value.length - 48);
  }
  throw new GpuError("GPU leaf certificate has no FWID extension");
}

/** Leaf → … → pinned NVIDIA root. Returns the leaf. */
/** The GPU's chain, leaf first, with the pinned root in place of whatever root it sent. */
export function gpuCertChain(chainPem: string): X509Certificate[] {
  const chain = splitPems(chainPem);
  if (chain.length !== CHAIN_LEN) throw new GpuError(`expected ${CHAIN_LEN} certificates, got ${chain.length}`);
  const root = new X509Certificate(NVIDIA_DEVICE_ROOT.pem);
  if (root.fingerprint256.replace(/:/g, "").toLowerCase() !== NVIDIA_DEVICE_ROOT.sha256) {
    throw new GpuError("pinned NVIDIA root is corrupt");
  }
  return [...chain.slice(0, -1), root];
}

export function verifyGpuChain(chainPem: string, now = new Date()): X509Certificate {
  const certs = gpuCertChain(chainPem);
  for (let i = 0; i < certs.length - 1; i++) {
    if (certs[i].issuer !== certs[i + 1].subject || !certs[i].verify(certs[i + 1].publicKey)) {
      throw new GpuError(`GPU certificate ${i} is not signed by its issuer`);
    }
  }
  for (const c of certs) {
    if (new Date(c.validFrom) > now || new Date(c.validTo) < now) throw new GpuError("GPU certificate expired");
  }
  return certs[0];
}

const cstr = (b: Buffer | undefined) => (b ?? Buffer.alloc(0)).toString("latin1").replace(/\0+$/, "");

/** VBIOS version bytes as NVIDIA formats them: 96.00.5E.00.01 */
function vbios(b: Buffer | undefined): string {
  if (!b || b.length < 8) return "";
  const h = Buffer.from(b.subarray(0, 8)).reverse().toString("hex").toUpperCase(); // little-endian u64
  const v = h.slice(8) + h.slice(6, 8);
  return v.match(/../g)!.join(".");
}

export function verifyGpuEvidence(ev: GpuEvidence, expectedNonceHex: string, now = new Date()): VerifiedGpu {
  const raw = Buffer.from(ev.attestation_report, "hex");
  const r = parseGpuReport(raw);

  if (r.nonce.toString("hex") !== expectedNonceHex.toLowerCase()) {
    throw new GpuError("GPU report nonce does not match report_data (stale or foreign GPU report)");
  }
  const leaf = verifyGpuChain(ev.cert_chain, now);

  const fwid = r.opaque.get(OPAQUE.FWID);
  if (!fwid || !certFwid(leaf).equals(fwid)) {
    throw new GpuError("GPU firmware ID does not match its certificate");
  }

  const ok = cryptoVerify("sha384", r.signed, { key: leaf.publicKey, dsaEncoding: "ieee-p1363" }, r.signature);
  if (!ok) throw new GpuError("GPU report signature invalid");

  const ordered = [...r.measurements.keys()].sort((a, b) => a - b).map((k) => r.measurements.get(k)!);
  const h = createHash("sha256");
  for (const m of ordered) h.update(m);
  return {
    measurement: h.digest("hex"),
    measurements: ordered.map((m) => m.toString("hex")),
    driverVersion: cstr(r.opaque.get(OPAQUE.DRIVER_VERSION)),
    vbiosVersion: vbios(r.opaque.get(OPAQUE.VBIOS_VERSION)),
    project: cstr(r.opaque.get(OPAQUE.PROJECT)),
    projectSku: cstr(r.opaque.get(OPAQUE.PROJECT_SKU)),
    chipSku: cstr(r.opaque.get(OPAQUE.CHIP_SKU)),
    fwid: fwid.toString("hex"),
  };
}
