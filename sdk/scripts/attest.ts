/**
 * Fetch and fully verify a gateway's attestation, without touching the chain.
 * Prints the measurement an admin would approve onchain.
 *
 *   pnpm attest <host[:port]>
 */
import { randomBytes } from "node:crypto";
import { verifyAzureSnp } from "../src/azure-snp.ts";
import { PinnedTransport } from "../src/transport.ts";

const target = process.argv[2];
if (!target) {
  console.error("usage: pnpm attest <host[:port]>");
  process.exit(1);
}
const base = `https://${target.includes(":") ? target : `${target}:8080`}`;

const nonce = randomBytes(32).toString("hex");
const t = new PinnedTransport();
const r: any = await (await t.fetch(`${base}/v1/attestation?nonce=${nonce}`)).json();
await t.close();

if (r.tee !== "azure-snp") throw new Error(`unsupported tee for this tool: ${r.tee}`);
if (r.nonce !== nonce) throw new Error("nonce mismatch");
const v = verifyAzureSnp(r.evidence, r.report_data);
if (v.measurement !== r.measurement) throw new Error("claimed measurement differs from evidence");
if (t.observed !== r.tls_spki_sha256) throw new Error("TLS key is not the attested key");

console.log(
  JSON.stringify(
    {
      tee: r.tee,
      measurement: v.measurement,
      snp_measurement: v.snpMeasurement.slice(0, 24) + "…",
      pcr8_cmdline: v.pcrValues[8].slice(0, 16) + "…",
      pcr9_kernel_initrd: v.pcrValues[9].slice(0, 16) + "…",
      gpus: v.gpus.map((g) => ({
        measurement: g.measurement.slice(0, 16) + "…",
        driver: g.driverVersion,
        vbios: g.vbiosVersion,
      })),
      signer: r.signer,
      tls_key_attested: true,
    },
    null,
    2,
  ),
);
