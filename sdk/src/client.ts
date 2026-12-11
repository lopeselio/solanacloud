import { randomBytes } from "node:crypto";
import type { PublicKey } from "@solana/web3.js";
import { AttestationError, verifyAttestation } from "./attestation.ts";
import { CREDIT_HEADER, CreditError, type CreditGrant, parseCredit } from "./credits.ts";
import { utf8ToBytes } from "./crypto.ts";
import { checkGpuRevocation } from "./nvidia-ocsp.ts";
import { verifyGpuRims } from "./nvidia-rim.ts";
import type { AiCloudProgram, OnchainEnclave } from "./program.ts";
import { NO_SESSION, ReceiptError, verifyReceipt } from "./receipt.ts";
import { PinnedTransport, TlsPinError } from "./transport.ts";
import type { AttestationReport, ChatCompletion, ChatMessage, Receipt } from "./types.ts";

export const SESSION_HEADER = "x-ai-cloud-session";

export interface ClientOptions {
  program: AiCloudProgram;
  enclave: PublicKey;
  /** Session PDA to bill against. Without it, receipts use the all-zero session. */
  session?: PublicKey;
  /**
   * A prepaid credit grant (from `buyCredits`) to bill requests against instead of
   * a session. Its id becomes the receipts' session. Pass the operator as `creditIssuer`
   * to check the grant's signature as well.
   */
  credit?: string;
  creditIssuer?: string;
  /** Override the onchain endpoint (e.g. for local port-forwarding). */
  endpoint?: string;
  /** Accept stub attestation and plain-HTTP gateways (local development only). */
  allowStub?: boolean;
  /** Custom fetch for plain-HTTP gateways (tests). HTTPS always uses the pinned transport. */
  fetch?: typeof fetch;
  /**
   * Check each attested GPU with NVIDIA's online services: its measurements
   * against the signed reference values (RIMs), and its certificates and the
   * RIMs' against NVIDIA's OCSP responder. Defaults to true.
   */
  checkGpuOnline?: boolean;
}

/** RIMs are immutable per ID, so one cache serves every client in the process. */
const rimCache = new Map<string, string>();

/** The subset of fetch the client uses; satisfied by both global fetch and undici. */
interface MinimalResponse {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
  text(): Promise<string>;
}
type FetchFn = (
  url: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string },
) => Promise<MinimalResponse>;

/**
 * Talks only to an enclave that the chain says is approved and that proves
 * (through a fresh attestation) it runs the approved image. It then checks
 * every response's receipt.
 */
export class AiCloudClient {
  private enclave?: OnchainEnclave;
  private endpoint?: string;
  private lastReceipt?: Receipt;
  private transport?: PinnedTransport;
  private send?: FetchFn;

  private session?: PublicKey;
  private credit?: CreditGrant;

  constructor(private readonly opts: ClientOptions) {
    this.session = opts.session;
    if (opts.credit) this.useCredit(opts.credit, opts.creditIssuer);
  }

  /** Bill later requests against a prepaid credit grant instead of a session. */
  useCredit(header: string, issuer?: string): void {
    this.credit = parseCredit(header, issuer);
    this.session = undefined;
    this.lastReceipt = undefined;
  }

  /**
   * Bill later requests against `session` (a session PDA for this enclave).
   * Lets you route first, then open a session with the enclave you picked.
   */
  useSession(session: PublicKey): void {
    this.session = session;
    this.credit = undefined;
  }

  get attestedEnclave(): OnchainEnclave | undefined {
    return this.enclave;
  }

  get latestReceipt(): Receipt | undefined {
    return this.lastReceipt;
  }

  async connect(): Promise<AttestationReport> {
    const enclave = await this.opts.program.fetchEnclave(this.opts.enclave);
    const endpoint = (this.opts.endpoint ?? enclave.endpoint).replace(/\/$/, "");
    const nonce = randomBytes(32);

    const https = endpoint.startsWith("https://");
    if (!https && !this.opts.allowStub) {
      throw new TlsPinError("plain HTTP gateways are only allowed with allowStub (dev)");
    }

    // Observe-mode TLS: record the server key, then check it against the attestation.
    const observe = https ? new PinnedTransport() : undefined;
    const get: FetchFn = observe ? observe.fetch : (this.opts.fetch ?? globalThis.fetch);
    let report: AttestationReport;
    try {
      const res = await get(`${endpoint}/v1/attestation?nonce=${nonce.toString("hex")}`);
      if (!res.ok) throw new Error(`attestation request failed: ${res.status}`);
      report = (await res.json()) as AttestationReport;
    } finally {
      await observe?.close();
    }

    const hw = verifyAttestation(report, nonce, enclave, { allowStub: this.opts.allowStub });
    if (this.opts.checkGpuOnline !== false && hw) {
      const evidence = report.evidence?.gpus ?? [];
      await Promise.all(
        hw.gpus.map(async (gpu, i) => {
          try {
            await Promise.all([verifyGpuRims(gpu, { cache: rimCache }), checkGpuRevocation(evidence[i].cert_chain)]);
          } catch (e) {
            throw new AttestationError(`GPU ${i} failed NVIDIA's online checks: ${(e as Error).message}`);
          }
        }),
      );
    }

    if (observe) {
      if (!observe.observed || observe.observed !== report.tls_spki_sha256) {
        throw new TlsPinError("TLS connection did not terminate at the attested key");
      }
      await this.transport?.close();
      this.transport = new PinnedTransport(report.tls_spki_sha256);
      this.send = this.transport.fetch;
    } else {
      this.send = this.opts.fetch ?? globalThis.fetch;
    }

    if (this.credit && this.credit.enclave !== enclave.signer) {
      throw new CreditError("the credit grant is for another enclave");
    }
    this.enclave = enclave;
    this.endpoint = endpoint;
    return report;
  }

  async close(): Promise<void> {
    await this.transport?.close();
  }

  async chat(
    messages: ChatMessage[],
    params: Record<string, unknown> = {},
  ): Promise<ChatCompletion> {
    if (!this.enclave || !this.endpoint || !this.send) throw new Error("call connect() first");

    const bodyText = JSON.stringify({ model: this.enclave.model, messages, ...params });
    const body = utf8ToBytes(bodyText); // exactly the bytes the receipt's request_hash covers
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (this.credit) {
      if (this.credit.enclave !== this.enclave.signer) throw new CreditError("the credit grant is for another enclave");
      headers[CREDIT_HEADER] = this.credit.header;
    } else if (this.session) headers[SESSION_HEADER] = this.session.toBase58();

    const res = await this.send(`${this.endpoint}/v1/chat/completions`, {
      method: "POST",
      headers,
      body: bodyText,
    });
    if (!res.ok) throw new Error(`completion failed: ${res.status} ${await res.text()}`);
    const completion = (await res.json()) as ChatCompletion;

    const receipt = completion.ai_cloud_receipt;
    const content = completion.choices[0]?.message?.content ?? "";
    verifyReceipt(receipt, body, content, this.enclave.signer);
    this.checkBilling(receipt);

    this.lastReceipt = receipt;
    return completion;
  }

  /** Charges must follow the onchain price, and cumulative spend may only rise by `cost`. */
  private checkBilling(r: Receipt) {
    const expectedSession = this.credit?.credit ?? this.session?.toBase58() ?? NO_SESSION;
    if (r.session !== expectedSession) throw new ReceiptError("receipt is for a different session");

    const tokens = r.prompt_tokens + r.completion_tokens;
    const expectedCost = Math.ceil((tokens * this.enclave!.pricePerThousandTokens) / 1000);
    if (r.cost !== expectedCost) {
      throw new ReceiptError(`cost ${r.cost} does not match onchain price (expected ${expectedCost})`);
    }
    if (this.lastReceipt && r.cumulative_cost !== this.lastReceipt.cumulative_cost + r.cost) {
      throw new ReceiptError("cumulative cost skipped ahead of this client's usage");
    }
  }
}
