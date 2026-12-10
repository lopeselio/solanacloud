import { randomBytes } from "node:crypto";
import type { PublicKey } from "@solana/web3.js";
import { verifyAttestation } from "./attestation.js";
import { utf8ToBytes } from "./crypto.js";
import type { AiCloudProgram, OnchainEnclave } from "./program.js";
import { NO_SESSION, ReceiptError, verifyReceipt } from "./receipt.js";
import type { AttestationReport, ChatCompletion, ChatMessage, Receipt } from "./types.js";

export const SESSION_HEADER = "x-ai-cloud-session";

export interface ClientOptions {
  program: AiCloudProgram;
  enclave: PublicKey;
  /** Session PDA to bill against. Without it, receipts use the all-zero session. */
  session?: PublicKey;
  /** Override the onchain endpoint (e.g. for local port-forwarding). */
  endpoint?: string;
  allowStub?: boolean;
  fetch?: typeof fetch;
}

/**
 * Talks only to an enclave that the chain says is approved and that proves
 * (through a fresh attestation) it runs the approved image. It then checks
 * every response's receipt.
 */
export class AiCloudClient {
  private enclave?: OnchainEnclave;
  private endpoint?: string;
  private lastReceipt?: Receipt;
  private readonly fetch: typeof fetch;

  constructor(private readonly opts: ClientOptions) {
    this.fetch = opts.fetch ?? globalThis.fetch;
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

    const res = await this.fetch(`${endpoint}/v1/attestation?nonce=${nonce.toString("hex")}`);
    if (!res.ok) throw new Error(`attestation request failed: ${res.status}`);
    const report = (await res.json()) as AttestationReport;

    verifyAttestation(report, nonce, enclave, { allowStub: this.opts.allowStub });

    this.enclave = enclave;
    this.endpoint = endpoint;
    return report;
  }

  async chat(
    messages: ChatMessage[],
    params: Record<string, unknown> = {},
  ): Promise<ChatCompletion> {
    if (!this.enclave || !this.endpoint) throw new Error("call connect() first");

    const body = utf8ToBytes(JSON.stringify({ model: this.enclave.model, messages, ...params }));
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (this.opts.session) headers[SESSION_HEADER] = this.opts.session.toBase58();

    const res = await this.fetch(`${this.endpoint}/v1/chat/completions`, {
      method: "POST",
      headers,
      body,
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
    const expectedSession = this.opts.session?.toBase58() ?? NO_SESSION;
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
