import { verifyAzureSnp, type VerifiedAzureSnp } from "./azure-snp.ts";
import { b58, hexToBytes, reportDataFor, utf8ToBytes, verifyEd25519 } from "./crypto.ts";
import type { AttestationReport, ExpectedEnclave } from "./types.ts";

const ATTEST_DOMAIN = "ai-cloud-attest:v1";

export class AttestationError extends Error {}

export interface VerifyOptions {
  /** Allow the development-only stub TEE. Defaults to false. */
  allowStub?: boolean;
}

/**
 * Checks that a report is (1) fresh for `nonce`, (2) binds the signer and TLS
 * keys, (3) carries a valid quote, and (4) matches what the chain says this
 * enclave should be running. The caller must still check that the TLS
 * connection actually used the attested key (see transport.ts). Returns the
 * verified hardware evidence (undefined for the stub TEE).
 */
export function verifyAttestation(
  report: AttestationReport,
  nonce: Uint8Array,
  expected: ExpectedEnclave,
  opts: VerifyOptions = {},
): VerifiedAzureSnp | undefined {
  const signer = b58.decode(report.signer);

  if (report.nonce !== Buffer.from(nonce).toString("hex")) {
    throw new AttestationError("nonce mismatch (stale or replayed report)");
  }
  if (!/^[0-9a-f]{64}$/.test(report.tls_spki_sha256 ?? "")) {
    throw new AttestationError("missing tls_spki_sha256");
  }
  if (report.report_data !== reportDataFor(signer, hexToBytes(report.tls_spki_sha256), nonce)) {
    throw new AttestationError("report_data does not bind signer, TLS key and nonce");
  }
  if (report.measurement !== expected.measurement) {
    throw new AttestationError(
      `measurement ${report.measurement} is not the approved onchain measurement ${expected.measurement}`,
    );
  }
  if (report.signer !== expected.signer) {
    throw new AttestationError("signer does not match the onchain Enclave.signer");
  }

  switch (report.tee) {
    case "stub": {
      if (!opts.allowStub) throw new AttestationError("stub attestation is not allowed");
      const msg = utf8ToBytes(
        [ATTEST_DOMAIN, report.tee, report.measurement, report.signer, report.report_data].join("|"),
      );
      if (!verifyEd25519(Buffer.from(report.quote, "base64"), msg, signer)) {
        throw new AttestationError("stub quote signature invalid");
      }
      return;
    }
    case "azure-snp": {
      if (!report.evidence) throw new AttestationError("azure-snp report without evidence");
      let verified;
      try {
        verified = verifyAzureSnp(report.evidence, report.report_data);
      } catch (e) {
        throw new AttestationError(`azure-snp evidence rejected: ${(e as Error).message}`);
      }
      // The claimed measurement (already checked against the chain above) must
      // be the one the hardware evidence actually produces.
      if (verified.measurement !== report.measurement) {
        throw new AttestationError("claimed measurement does not match hardware evidence");
      }
      return verified;
    }
    case "tdx":
      // Phase 2: verify the Intel DCAP quote chain + NVIDIA GPU evidence, check that
      // the quote's REPORTDATA equals report_data, and recompute the measurement
      // from MRTD/RTMRs.
      throw new AttestationError("TDX verification not implemented yet");
    default:
      throw new AttestationError(`unknown tee: ${report.tee}`);
  }
}
