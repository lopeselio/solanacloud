/** Shared between the server verifier and client components (no server imports). */
export type Step = { id: string; label: string; ok: boolean; detail: string };

export interface Attested {
  ok: boolean;
  steps: Step[];
  error?: string;
  measurement?: string;
  cpuMeasurement?: string;
  signer?: string;
  tlsKey?: string;
  gpus?: { measurement: string; driver: string; vbios: string }[];
  nonce: string;
  host: string;
  elapsedMs: number;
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
  signature: string;
  version: number;
}

export interface ChatResult {
  attestation: Attested;
  reply?: string;
  model?: string;
  receipt?: Receipt;
  error?: string;
}
