/**
 * Buy prepaid credit and spend it at an enclave, end to end on devnet:
 *
 *   1. ask the billing service for a quote (HTTP 402: x402 and RingPay options)
 *   2. pay it: METHOD=x402 (USDC, public) or METHOD=ringpay (Helius Privacy Rings, amount hidden)
 *   3. get a grant signed by the operator, bound to this enclave
 *   4. chat with the attested gateway, billing each request against the grant,
 *      until the gateway answers 402 (credit used up)
 *
 * Local run (stub attestation):
 *   (cd ../server && CREDIT_ISSUERS=<operator pubkey> uv run python -m ai_cloud_server --no-tls --port 8080)
 *   ENCLAVE_SIGNER=<gateway signer> pnpm start                       # the billing service
 *   pnpm credits-demo                                                 # METHOD=x402 by default
 *
 * Against an onchain enclave, set ENCLAVE=<enclave account> and RPC_URL instead (real attestation).
 * METHOD=ringpay needs API_KEY (Helius) and a funded private balance: run scripts/ring-setup.ts first.
 */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import { AiCloudClient } from "../../sdk/src/client.ts";
import { type CreditPayer, buyCredits } from "../../sdk/src/credits.ts";
import { AiCloudProgram, anchor } from "../../sdk/src/program.ts";
import type { AttestationReport } from "../../sdk/src/types.ts";
import { x402Payer } from "../../sdk/src/x402.ts";

const GATEWAY = process.env.GATEWAY_URL ?? "http://127.0.0.1:8080";
const BILLING = process.env.BILLING_URL ?? "http://127.0.0.1:8402";
const METHOD = process.env.METHOD ?? "x402";
const LAMPORTS = BigInt(process.env.LAMPORTS ?? "20000");
const MAIN_KEYPAIR = (process.env.MAIN_KEYPAIR ?? "~/.config/solana/id.json").replace(/^~/, homedir());
const RPC = process.env.RPC_URL ?? "https://api.devnet.solana.com";

const secret = Uint8Array.from(JSON.parse(readFileSync(MAIN_KEYPAIR, "utf8")) as number[]);
const info = (await (await fetch(`${BILLING}/v1/credits/info`)).json()) as { issuer: string; enclave: string; methods: { method: string; perSol: string }[] };
console.log(`billing   issuer ${info.issuer}, sells for enclave ${info.enclave}: ${info.methods.map((m) => m.method).join(", ")}`);

// The enclave: from the chain, or (local dev) from the stub gateway's own report.
let program: AiCloudProgram;
let enclaveAddress: PublicKey;
let allowStub = false;
if (process.env.ENCLAVE) {
  const conn = new Connection(RPC, "confirmed");
  const wallet = new anchor.Wallet(Keypair.fromSecretKey(secret));
  program = new AiCloudProgram(new anchor.AnchorProvider(conn, wallet, { commitment: "confirmed" }));
  enclaveAddress = new PublicKey(process.env.ENCLAVE);
} else {
  const nonce = Buffer.alloc(32, 1).toString("hex");
  const report = (await (await fetch(`${GATEWAY}/v1/attestation?nonce=${nonce}`)).json()) as AttestationReport & { model: string };
  if (report.tee !== "stub") throw new Error("without ENCLAVE, the demo only runs against a local stub gateway");
  enclaveAddress = Keypair.generate().publicKey;
  const local = {
    address: enclaveAddress,
    operator: new PublicKey(info.issuer),
    signer: report.signer,
    measurement: report.measurement,
    model: report.model,
    endpoint: GATEWAY,
    pricePerThousandTokens: report.price_per_1k_tokens,
  };
  program = { fetchEnclave: async () => local } as unknown as AiCloudProgram;
  allowStub = true;
  console.log(`gateway   ${GATEWAY} (local stub), signer ${report.signer}, ${report.price_per_1k_tokens} lamports / 1k tokens`);
}

let payer: CreditPayer;
if (METHOD === "x402") {
  payer = await x402Payer(secret, { rpcUrl: RPC });
} else if (METHOD === "ringpay") {
  const { createSprClient, initializePoseidon } = await import("@heliuslabs/spr");
  const { RingSession, clientConfigFromEnv, loadShieldedKeypair, networkFromEnv } = await import("@ringstack/core");
  const { ringPayer } = await import("../src/ringpay-payer.ts");
  await initializePoseidon();
  const session = await RingSession.open(await createSprClient(clientConfigFromEnv()), await loadShieldedKeypair(MAIN_KEYPAIR));
  console.log(`ring      private balance ${session.balance()} lamports`);
  payer = ringPayer(session, { cluster: networkFromEnv(), maxLamports: LAMPORTS, recipient: info.issuer });
} else {
  throw new Error("METHOD must be x402 or ringpay");
}

const t0 = Date.now();
const purchase = await buyCredits(BILLING, { lamports: LAMPORTS }, payer, { issuer: info.issuer });
console.log(`paid      ${METHOD}, ${LAMPORTS} lamports of credit in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
console.log(`          tx ${purchase.transaction}${METHOD === "x402" ? `  https://explorer.solana.com/tx/${purchase.transaction}?cluster=devnet` : ""}`);
console.log(`grant     credit ${purchase.grant.credit}, enclave ${purchase.grant.enclave}, expires ${new Date(purchase.grant.expiresAt * 1000).toISOString()}`);

const client = new AiCloudClient({ program, enclave: enclaveAddress, allowStub, credit: purchase.grant.header, creditIssuer: info.issuer });
await client.connect();
let served = 0;
for (let i = 1; i <= 200; i++) {
  try {
    await client.chat([{ role: "user", content: `Request ${i}: summarize why prepaid credit keeps prompts private.` }]);
    served++;
  } catch (e) {
    const msg = (e as Error).message;
    if (!msg.includes("402")) throw e;
    console.log(`request ${i} → ${msg.replace(/^completion failed: /, "")}`);
    break;
  }
}
const last = client.latestReceipt!;
console.log(`served    ${served} requests, receipted ${last.cumulative_cost} of ${LAMPORTS} lamports under credit ${last.session.slice(0, 8)}…`);
await client.close();
