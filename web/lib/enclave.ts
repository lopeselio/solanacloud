import "server-only";
import { createHash, randomBytes } from "node:crypto";
import type { TLSSocket } from "node:tls";
import bs58 from "bs58";
import { Agent, buildConnector, fetch } from "undici";
import { verifyAzureSnp } from "@sdk/azure-snp.ts";
import { CLUSTER, findListedEnclave } from "./chain";
import type { Attested, ChatResult, Step } from "./types";

export type { Attested, ChatResult };

export const ENCLAVE_HOST = process.env.ENCLAVE_HOST ?? "api.solanacloud.dev";
export const ENCLAVE_PORT = Number(process.env.ENCLAVE_PORT ?? 8080);
const BASE = `https://${ENCLAVE_HOST}:${ENCLAVE_PORT}`;

function spkiSha256(socket: TLSSocket): string {
  const cert = socket.getPeerX509Certificate();
  if (!cert) throw new Error("no peer certificate");
  return createHash("sha256").update(cert.publicKey.export({ type: "spki", format: "der" })).digest("hex");
}

/**
 * One TLS connection per request, no session resumption. The enclave's
 * certificate is self-signed: trust comes from the attestation, not from a CA.
 * With `pin`, the handshake fails before any request bytes are sent unless the
 * server presents the attested key.
 */
function transport(pin?: string) {
  let observed: string | undefined;
  const connect = buildConnector({ rejectUnauthorized: false, maxCachedSessions: 0 });
  const agent = new Agent({
    pipelining: 0,
    connect: (opts, cb) =>
      connect(opts, (err, socket) => {
        if (err) return cb(err, null);
        try {
          observed = spkiSha256(socket as TLSSocket);
        } catch (e) {
          socket.destroy();
          return cb(e as Error, null);
        }
        if (pin && observed !== pin) {
          socket.destroy();
          return cb(new Error("TLS key is not the attested key"), null);
        }
        cb(null, socket);
      }),
  });
  return { agent, observed: () => observed };
}

export async function attest(): Promise<Attested> {
  const started = Date.now();
  const nonce = randomBytes(32).toString("hex");
  const steps: Step[] = [];
  const done = (extra: Partial<Attested> = {}): Attested => ({
    ok: false,
    steps,
    nonce,
    host: ENCLAVE_HOST,
    elapsedMs: Date.now() - started,
    ...extra,
  });

  const t = transport();
  let r: any;
  try {
    const res = await fetch(`${BASE}/v1/attestation?nonce=${nonce}`, {
      dispatcher: t.agent,
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) throw new Error(`gateway returned HTTP ${res.status}`);
    r = await res.json();
  } catch (e) {
    return done({ error: `Could not reach the enclave: ${(e as Error).message}` });
  } finally {
    await t.agent.close().catch(() => {});
  }

  const fail = (id: string, label: string, detail: string) => {
    steps.push({ id, label, ok: false, detail });
    return done({ error: detail });
  };
  const pass = (id: string, label: string, detail: string) => steps.push({ id, label, ok: true, detail });

  if (r.nonce !== nonce) return fail("fresh", "Fresh report", "nonce mismatch: stale or replayed report");
  pass("fresh", "Fresh report", `Answers our random nonce ${nonce.slice(0, 16)}…`);

  let signer: Uint8Array;
  try {
    signer = bs58.decode(r.signer);
  } catch {
    return fail("binding", "Keys bound to the hardware report", "invalid signer key");
  }
  const rd = createHash("sha256")
    .update(signer)
    .update(Buffer.from(r.tls_spki_sha256, "hex"))
    .update(Buffer.from(nonce, "hex"))
    .digest("hex");
  if (rd !== r.report_data) {
    return fail("binding", "Keys bound to the hardware report", "report_data does not bind signer, TLS key and nonce");
  }
  pass("binding", "Keys bound to the hardware report", "report_data = sha256(receipt key ‖ TLS key ‖ nonce)");

  if (r.tee !== "azure-snp" || !r.evidence) {
    return fail("hardware", "Genuine AMD SEV-SNP hardware", `unsupported TEE: ${r.tee}`);
  }
  let v;
  try {
    v = verifyAzureSnp(r.evidence, r.report_data);
  } catch (e) {
    return fail("hardware", "Genuine AMD SEV-SNP hardware", (e as Error).message);
  }
  pass("hardware", "Genuine AMD SEV-SNP hardware", "AMD root → VCEK → SNP report signature; VCEK bound to this chip and its TCB, firmware at or above AMD's minimum; debug off, secure boot on");
  pass("boot", "Measured boot chain", "vTPM quote over PCRs 0–4, 6–9, 11–14, signed for our report_data");
  if (v.gpus.length > 0) {
    pass("gpu", "Genuine NVIDIA H100 in CC mode", `${v.gpus.length} GPU report(s) chain to NVIDIA's root and sign our nonce`);
  }
  if (v.measurement !== r.measurement) {
    return fail("measurement", "Measurement matches the evidence", "claimed measurement differs from hardware evidence");
  }
  pass("measurement", "Measurement matches the evidence", v.measurement);

  if (t.observed() !== r.tls_spki_sha256) {
    return fail("tls", "TLS terminates inside the enclave", "the connection used a different TLS key");
  }
  pass("tls", "TLS terminates inside the enclave", `attested key ${r.tls_spki_sha256.slice(0, 16)}…`);

  const onchainLabel = `Listed and approved on Solana ${CLUSTER}`;
  let listed;
  try {
    listed = await findListedEnclave(r.signer, v.measurement);
  } catch (e) {
    return fail("onchain", onchainLabel, `could not read the chain: ${(e as Error).message}`);
  }
  if (!listed) return fail("onchain", onchainLabel, "no active enclave is registered with this signer key");
  if (!listed.measurementMatches) {
    return fail("onchain", onchainLabel, "the registered measurement differs from the attested one");
  }
  if (!listed.measurementApproved) return fail("onchain", onchainLabel, "the measurement is not approved (or was revoked)");
  pass("onchain", onchainLabel, `enclave ${listed.enclave.slice(0, 8)}…: same signer, approved measurement`);

  return done({
    ok: true,
    measurement: v.measurement,
    cpuMeasurement: v.cpuMeasurement,
    signer: r.signer,
    tlsKey: r.tls_spki_sha256,
    gpus: v.gpus.map((g) => ({ measurement: g.measurement, driver: g.driverVersion, vbios: g.vbiosVersion })),
    enclave: listed.enclave,
  });
}

/** Attest first, then send the prompt over a connection pinned to the attested key. */
export async function chat(prompt: string): Promise<ChatResult> {
  const attestation = await attest();
  if (!attestation.ok) return { attestation, error: "Not sending the prompt: attestation failed." };
  const t = transport(attestation.tlsKey);
  try {
    const res = await fetch(`${BASE}/v1/chat/completions`, {
      method: "POST",
      dispatcher: t.agent,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ messages: [{ role: "user", content: prompt }], max_tokens: 256 }),
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) throw new Error(`gateway returned HTTP ${res.status}`);
    const j: any = await res.json();
    return {
      attestation,
      reply: j.choices?.[0]?.message?.content ?? "",
      model: j.model,
      receipt: j.ai_cloud_receipt,
    };
  } catch (e) {
    return { attestation, error: (e as Error).message };
  } finally {
    await t.agent.close().catch(() => {});
  }
}
