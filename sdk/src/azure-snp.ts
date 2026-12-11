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
import { extensionInteger, extensionValue } from "./x509-ext.ts";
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

/** SEV-SNP TCB_VERSION fields (Milan/Genoa layout). */
export interface TcbVersion {
  bootloader: number;
  tee: number;
  snp: number;
  microcode: number;
}

const tcbAt = (report: Buffer, off: number): TcbVersion => ({
  bootloader: report[off],
  tee: report[off + 1],
  snp: report[off + 6],
  microcode: report[off + 7],
});

/** AMD's VCEK extensions: the TCB the key was derived for, and the chip it belongs to. */
const VCEK_OIDS = {
  bootloader: "1.3.6.1.4.1.3704.1.3.1",
  tee: "1.3.6.1.4.1.3704.1.3.2",
  snp: "1.3.6.1.4.1.3704.1.3.3",
  microcode: "1.3.6.1.4.1.3704.1.3.8",
  hwid: "1.3.6.1.4.1.3704.1.4",
  product: "1.3.6.1.4.1.3704.1.2",
} as const;

/**
 * Minimum TCB per processor line, compared with the report's `reported_tcb`
 * (the TCB the VCEK is issued for). Values from CCF's SNP platform guide
 * ("reasonable minimum values" as of March 2026): Milan db18000000000004,
 * Genoa 541700000000000a. Milan's matches AMD-SB-3019 (TCB[SNP] 0x18,
 * microcode 0x...DB). Turin uses a different TCB layout and has no floor here.
 * https://ccf.dev/main/operations/platforms/snp.html
 */
export const MIN_TCB: Record<string, TcbVersion | undefined> = {
  Milan: { bootloader: 0x04, tee: 0x00, snp: 0x18, microcode: 0xdb },
  Genoa: { bootloader: 0x0a, tee: 0x00, snp: 0x17, microcode: 0x54 },
};

const REPORT_MASK_CHIP_ID = 1 << 1;

/**
 * The VCEK must be the key for this chip at this TCB: its hwID extension
 * equals the report's chip_id and its SPL extensions equal `reported_tcb`.
 * Otherwise a genuine VCEK for another chip, or for older firmware, could
 * vouch for the report. Returns the processor line ("Milan", "Genoa").
 */
export function checkVcekBinding(report: Buffer, vcek: X509Certificate): { product: string; reportedTcb: TcbVersion } {
  if (report.readUInt32LE(0x48) & REPORT_MASK_CHIP_ID) throw new SnpError("chip_id is masked; can't bind the VCEK");
  const hwid = extensionValue(vcek, VCEK_OIDS.hwid);
  if (!hwid || hwid.length !== 64) throw new SnpError("VCEK has no hwID extension");
  if (!hwid.equals(report.subarray(0x1a0, 0x1e0))) throw new SnpError("VCEK belongs to a different chip");

  const reportedTcb = tcbAt(report, 0x180);
  for (const field of ["bootloader", "tee", "snp", "microcode"] as const) {
    const certified = extensionInteger(vcek, VCEK_OIDS[field]);
    if (certified !== reportedTcb[field]) {
      throw new SnpError(`VCEK was issued for ${field} ${certified}, report says ${reportedTcb[field]}`);
    }
  }
  // IA5String "Milan-B0": keep the processor line.
  const raw = extensionValue(vcek, VCEK_OIDS.product)?.toString("latin1") ?? "";
  const product = (raw.match(/(Milan|Genoa|Turin)/) ?? [])[1];
  if (!product) throw new SnpError(`unknown processor line in VCEK: ${JSON.stringify(raw)}`);
  return { product, reportedTcb };
}

/** Rejects a TCB below the floor for its processor line (no floor: no check). */
export function checkMinimumTcb(product: string, tcb: TcbVersion, floors = MIN_TCB): void {
  const min = floors[product];
  if (!min) return;
  for (const field of ["bootloader", "tee", "snp", "microcode"] as const) {
    if (tcb[field] < min[field]) {
      throw new SnpError(`${product} ${field} ${tcb[field]} is below the minimum ${min[field]}`);
    }
  }
}

export interface SnpVerifyOptions {
  /** Override the TCB floors (tests, or a stricter policy). */
  minTcb?: Record<string, TcbVersion | undefined>;
}

export interface VerifiedAzureSnp {
  measurement: string;
  /** measurement of the CPU side alone */
  cpuMeasurement: string;
  snpMeasurement: string;
  gpus: VerifiedGpu[];
  pcrValues: Record<number, string>;
  product: string;
  reportedTcb: TcbVersion;
}

export function verifyAzureSnp(
  evidence: AzureSnpEvidence,
  reportDataHex: string,
  opts: SnpVerifyOptions = {},
): VerifiedAzureSnp {
  const hcl = b64(evidence.hcl_report);
  if (hcl.subarray(0, 4).toString() !== "HCLA") throw new SnpError("not an Azure HCL report");
  const report = hcl.subarray(HCL_HEADER_LEN, HCL_HEADER_LEN + SNP_REPORT_LEN);

  // 1. Genuine AMD hardware signed this report.
  const vcek = verifyAmdChain(evidence.vcek_cert, evidence.cert_chain);
  verifySnpReportSignature(report, vcek);
  if (report.readBigUInt64LE(0x08) & POLICY_DEBUG_BIT) throw new SnpError("guest debugging is enabled");
  const { product, reportedTcb } = checkVcekBinding(report, vcek);
  checkMinimumTcb(product, reportedTcb, opts.minTcb);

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
    product,
    reportedTcb,
    pcrValues: Object.fromEntries(
      q.pcrs.map((p, i) => [p, pcrValues.subarray(i * 32, i * 32 + 32).toString("hex")]),
    ),
  };
}
