/**
 * Attested TLS transport.
 *
 * The enclave's TLS certificate is self-signed. It is trusted because the
 * hardware attestation binds sha256(SPKI) into report_data, not because of a
 * CA. The client first connects with `PinnedTransport()` (observe mode), which
 * records the peer key, and fetches the attestation over that connection.
 * After verifying it, the client requires the observed key to equal the
 * attested one, then sends every further request through
 * `PinnedTransport(attestedHash)`, which refuses any other key.
 */
import { createHash } from "node:crypto";
import type { TLSSocket } from "node:tls";
import { Agent, buildConnector, fetch as undiciFetch } from "undici";

export class TlsPinError extends Error {}

export function socketSpkiSha256(socket: TLSSocket): string {
  const cert = socket.getPeerX509Certificate();
  if (!cert) throw new TlsPinError("no peer certificate");
  const spki = cert.publicKey.export({ type: "spki", format: "der" });
  return createHash("sha256").update(spki).digest("hex");
}

export class PinnedTransport {
  /** SPKI hash of the last server key seen (observe mode). */
  observed?: string;
  private readonly agent: Agent;

  constructor(readonly expected?: string) {
    // No TLS session resumption: a resumed handshake carries no certificate,
    // and every connection must present (and be checked against) the key.
    const connect = buildConnector({ rejectUnauthorized: false, maxCachedSessions: 0 });
    this.agent = new Agent({
      connect: (opts, cb) =>
        connect(opts, (err, socket) => {
          if (err) return cb(err, null);
          try {
            const seen = socketSpkiSha256(socket as TLSSocket);
            if (this.expected && seen !== this.expected) {
              socket!.destroy();
              return cb(new TlsPinError(`TLS key ${seen} is not the attested key`), null);
            }
            this.observed = seen;
            cb(null, socket!);
          } catch (e) {
            socket?.destroy();
            cb(e as Error, null);
          }
        }),
    });
  }

  fetch = (url: string, init?: Parameters<typeof undiciFetch>[1]) =>
    undiciFetch(url, { ...init, dispatcher: this.agent });

  close(): Promise<void> {
    return this.agent.close();
  }
}

/**
 * For an operator reading *its own* gateway (no attestation check). Never use
 * it to send prompts.
 */
export async function fetchUnverifiedJson<T = unknown>(url: string): Promise<T> {
  if (url.startsWith("http://")) {
    // Local development gateways (stub attestation) serve plain HTTP.
    const res = await undiciFetch(url);
    if (!res.ok) throw new Error(`${url}: ${res.status}`);
    return (await res.json()) as T;
  }
  const t = new PinnedTransport();
  try {
    const res = await t.fetch(url);
    if (!res.ok) throw new Error(`${url}: ${res.status}`);
    return (await res.json()) as T;
  } finally {
    await t.close();
  }
}
