import type { AzureSnpEvidence } from "./azure-snp.ts";

export interface AttestationReport {
  version: number;
  tee: "stub" | "azure-snp" | "tdx" | string;
  /** hex sha256 measurement; must equal the onchain Measurement.hash */
  measurement: string;
  /** base58 ed25519 receipt-signing key; must equal Enclave.signer */
  signer: string;
  /** hex sha256 of the enclave TLS key's SPKI ("00"×32 without TLS) */
  tls_spki_sha256: string;
  nonce: string;
  report_data: string;
  /** base64 quote (stub) */
  quote: string;
  /** structured hardware evidence (azure-snp) */
  evidence?: AzureSnpEvidence;
  model: string;
  price_per_1k_tokens: number;
}

export interface Receipt {
  session: string;
  request_hash: string;
  response_hash: string;
  prompt_tokens: number;
  completion_tokens: number;
  cost: number;
  cumulative_cost: number;
  signer: string;
  /** base58 ed25519 signature over the 147-byte v2 message */
  signature: string;
  version: number;
}

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface ChatCompletion {
  id: string;
  model: string;
  choices: { index: number; message: ChatMessage; finish_reason: string }[];
  usage: { prompt_tokens: number; completion_tokens: number; total_tokens: number };
  ai_cloud_receipt: Receipt;
}

/** What the client expects of an enclave, taken from the chain. */
export interface ExpectedEnclave {
  measurement: string;
  signer: string;
}
