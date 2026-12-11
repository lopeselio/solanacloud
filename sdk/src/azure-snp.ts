/**
 * Verifier for Azure confidential VM (AMD SEV-SNP + paravisor) evidence, as
 * produced by server/ai_cloud_server/azure_snp.py.
 *
 *   AMD ARK (pinned) → ASK → VCEK → SNP report
 *   SNP REPORT_DATA[0:32] == sha256(runtime JSON)
 *   runtime JSON["user-data"] == our report_data (binds signer + nonce)
 *   runtime JSON HCLAkPub → TPM quote (qualifying data = report_data) → PCRs
 *   measurement = sha256(SNP launch measurement || PCR values)
 *
 * With GPUs attached, each GPU's H100 report must use report_data as its
 * nonce, and the measurement also covers the GPU measurements:
 *   measurement = sha256(cpu measurement || gpu measurement 0 || ...)
 */
import { X509Certificate, createHash, createPublicKey, verify as cryptoVerify } from "node:crypto";
import { AMD_ARKS } from "./amd-roots.ts";
import { verifyQuote } from "./tpm.ts";
import { verifyGpuEvidence, type GpuEvidence, type VerifiedGpu } from "./nvidia-gpu.ts";

export class SnpError extends Error {}

export interface AzureSnpEvidence {
  hcl_report: string;
  tpm_quote: { message: string; signature: string; pcrs: number[]; pcr_values: string };
  vcek_cert: string;
  cert_chain: string;
  /** NVIDIA H100 evidence, one entry per GPU (absent on CPU-only VMs) */
  gpus?: GpuEvidence[];
}

/** PCRs the measurement must cover: everything stable across reboots. */
export const AZURE_MEASURED_PCRS = [0, 1, 2, 3, 4, 6, 7, 8, 9, 11, 12, 13, 14];

const HCL_HEADER_LEN = 32;
const SNP_REPORT_LEN = 1184;
const SNP_SIGNED_LEN = 0x2a0;
const POLICY_DEBUG_BIT = 1n << 19n;

const b64 = (s: string) => Buffer.from(s, "base64");

function splitPems(chain: string): string[] {
  return chain.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) ?? [];
}

/** ASK and VCEK must chain to a pinned AMD root. Returns the VCEK. */
export function verifyAmdChain(vcekPem: string, chainPem: string): X509Certificate {
  const vcek = new X509Certificate(vcekPem);
  const chain = splitPems(chainPem).map((p) => new X509Certificate(p));
  const ark = chain.find((c) => c.subject === c.issuer);
  const ask = chain.find((c) => c.subject !== c.issuer);
  if (!ark || !ask) throw new SnpError("certificate chain must contain ASK and ARK");

  const fp = ark.fingerprint256.replace(/:/g, "").toLowerCase();
  const pinned = Object.values(AMD_ARKS).find((r) => r.sha256 === fp);
  if (!pinned) throw new SnpError(`unknown AMD root ${fp}`);
  const pinnedArk = new X509Certificate(pinned.pem);

  if (!pinnedArk.verify(pinnedArk.publicKey)) throw new SnpError("ARK self-signature invalid");
  if (!ask.verify(pinnedArk.publicKey)) throw new SnpError("ASK not signed by AMD root");
  if (!vcek.verify(ask.publicKey)) throw new SnpError("VCEK not signed by ASK");
  const now = new Date();
  for (const c of [ask, vcek]) {
    if (new Date(c.validFrom) > now || new Date(c.validTo) < now) throw new SnpError("certificate expired");
  }
  return vcek;
}

/** ECDSA P-384 over the first 0x2A0 bytes; r and s are 72-byte little-endian fields. */
export function verifySnpReportSignature(report: Buffer, vcek: X509Certificate): void {
  if (report.readUInt32LE(0x34) !== 1) throw new SnpError("unexpected SNP signature algorithm");
  const le = (off: number) => Buffer.from(report.subarray(off, off + 48)).reverse();
  const sig = Buffer.concat([le(SNP_SIGNED_LEN), le(SNP_SIGNED_LEN + 72)]);
  const ok = cryptoVerify(
    "sha384",
    report.subarray(0, SNP_SIGNED_LEN),
    { key: vcek.publicKey, dsaEncoding: "ieee-p1363" },
    sig,
  );
  if (!ok) throw new SnpError("SNP report signature invalid");
}

export interface VerifiedAzureSnp {
  measurement: string;
  /** measurement of the CPU side alone */
  cpuMeasurement: string;
  snpMeasurement: string;
  gpus: VerifiedGpu[];
  pcrValues: Record<number, string>;
}

export function verifyAzureSnp(evidence: AzureSnpEvidence, reportDataHex: string): VerifiedAzureSnp {
  const hcl = b64(evidence.hcl_report);
  if (hcl.subarray(0, 4).toString() !== "HCLA") throw new SnpError("not an Azure HCL report");
  const report = hcl.subarray(HCL_HEADER_LEN, HCL_HEADER_LEN + SNP_REPORT_LEN);

  // 1. Genuine AMD hardware signed this report.
  const vcek = verifyAmdChain(evidence.vcek_cert, evidence.cert_chain);
  verifySnpReportSignature(report, vcek);
  if (report.readBigUInt64LE(0x08) & POLICY_DEBUG_BIT) throw new SnpError("guest debugging is enabled");

  // 2. The report vouches for the runtime JSON.
  const rt = hcl.subarray(HCL_HEADER_LEN + SNP_REPORT_LEN);
  const varLen = rt.readUInt32LE(16);
  const runtimeJson = rt.subarray(20, 20 + varLen);
  const rtHash = createHash("sha256").update(runtimeJson).digest();
  if (!rtHash.equals(report.subarray(0x50, 0x70))) throw new SnpError("runtime data not bound to report");
  const runtime = JSON.parse(runtimeJson.toString("utf8"));

  // 3. The runtime JSON carries our signer + nonce binding.
  const reportData = Buffer.from(reportDataHex, "hex");
  const expectedUserData = Buffer.concat([reportData, Buffer.alloc(64 - reportData.length)]);
  if (String(runtime["user-data"]).toLowerCase() !== expectedUserData.toString("hex")) {
    throw new SnpError("user-data does not match report_data (stale or foreign report)");
  }
  if (runtime["vm-configuration"]?.["secure-boot"] !== true) throw new SnpError("secure boot is off");

  // 4. The attestation key from the runtime JSON quotes the boot-chain PCRs.
  const akJwk = (runtime.keys as { kid: string; kty: string; n: string; e: string }[]).find(
    (k) => k.kid === "HCLAkPub",
  );
  if (!akJwk) throw new SnpError("no HCLAkPub in runtime data");
  const ak = createPublicKey({ key: { kty: akJwk.kty, n: akJwk.n, e: akJwk.e }, format: "jwk" });

  const q = evidence.tpm_quote;
  if (q.pcrs.join(",") !== AZURE_MEASURED_PCRS.join(",")) throw new SnpError("unexpected PCR set");
  const pcrValues = b64(q.pcr_values);
  verifyQuote({
    message: b64(q.message),
    signature: b64(q.signature),
    ak,
    qualifyingData: reportData,
    pcrs: q.pcrs,
    pcrValues,
  });

  const snpMeasurement = report.subarray(0x90, 0xc0);
  const cpuMeasurement = createHash("sha256").update(snpMeasurement).update(pcrValues).digest();

  // 5. Every attached GPU is a genuine H100 in CC mode, attesting to the same report_data.
  const gpus = (evidence.gpus ?? []).map((g) => verifyGpuEvidence(g, reportDataHex));
  let measurement = cpuMeasurement.toString("hex");
  if (gpus.length > 0) {
    const h = createHash("sha256").update(cpuMeasurement);
    for (const g of gpus) h.update(Buffer.from(g.measurement, "hex"));
    measurement = h.digest("hex");
  }
  return {
    measurement,
    cpuMeasurement: cpuMeasurement.toString("hex"),
    gpus,
    snpMeasurement: snpMeasurement.toString("hex"),
    pcrValues: Object.fromEntries(
      q.pcrs.map((p, i) => [p, pcrValues.subarray(i * 32, i * 32 + 32).toString("hex")]),
    ),
  };
}
