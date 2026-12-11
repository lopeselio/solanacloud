/**
 * Run the credit billing service (see app.ts). Configuration: .env.example.
 */
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { HTTPFacilitatorClient, x402ResourceServer } from "@x402/core/server";
import { USDC_DEVNET_ADDRESS } from "@x402/svm";
import { ExactSvmScheme } from "@x402/svm/exact/server";
import { SOLANA_DEVNET } from "../../sdk/src/x402.ts";
import { createBilling } from "./app.ts";
import { serve } from "./http.ts";

const env = (name: string, fallback?: string): string => {
  const v = process.env[name]?.trim() || fallback;
  if (v === undefined) throw new Error(`set ${name} (see .env.example)`);
  return v;
};
const expand = (p: string) => p.replace(/^~(?=\/)/, homedir());

const operatorSecret = Uint8Array.from(JSON.parse(readFileSync(expand(env("OPERATOR_KEYPAIR")), "utf8")) as number[]);
const enclaveSigner = env("ENCLAVE_SIGNER");

const facilitator = new HTTPFacilitatorClient({ url: env("X402_FACILITATOR", "https://x402.org/facilitator") });
const server = new x402ResourceServer(facilitator).register(SOLANA_DEVNET, new ExactSvmScheme());
await server.initialize();
const usdcPerSol = BigInt(Math.round(Number(env("USDC_PER_SOL", "150")) * 1e6));

let ringpay: import("@ringstack/paywall").Paywall | undefined;
if (process.env.VENDOR_KEY_FILE && process.env.VENDOR_ADDRESS) {
  const { createSprClient, initializePoseidon } = await import("@heliuslabs/spr");
  const { clientConfigFromEnv, networkFromEnv, readKeyFile } = await import("@ringstack/core");
  const { Paywall } = await import("@ringstack/paywall");
  const { address } = await import("@solana/kit");
  await initializePoseidon();
  const keys = await readKeyFile(expand(process.env.VENDOR_KEY_FILE));
  ringpay = new Paywall({
    client: await createSprClient(clientConfigFromEnv()),
    vendor: { address: keys.address, viewingSecret: keys.viewingSecret },
    recipient: address(process.env.VENDOR_ADDRESS),
    cluster: networkFromEnv(),
    label: "SolanaCloud inference credit",
  });
}

const handle = createBilling({
  operatorSecret,
  enclaveSigner,
  x402: { server, network: SOLANA_DEVNET, asset: USDC_DEVNET_ADDRESS, decimals: 6, perSol: usdcPerSol },
  ringpay,
  publicUrl: process.env.PUBLIC_URL,
});

const port = Number(env("PORT", "8402"));
createServer(serve(handle)).listen(port, env("HOST", "127.0.0.1"), () => {
  console.log(`billing on :${port}  x402 (USDC devnet)${ringpay ? " + RingPay (Helius Privacy Rings)" : ""}  enclave ${enclaveSigner}`);
});
