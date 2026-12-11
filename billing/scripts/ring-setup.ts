/**
 * One-time devnet setup for RingPay credit (Helius Privacy Rings):
 *
 *   - the operator's shielded identity (derived from OPERATOR_KEYPAIR) is
 *     registered, so it can receive private payments, and its read-only key file
 *     (viewing + nullifier keys, no spending key) is written for the billing service;
 *   - the payer (MAIN_KEYPAIR) shields DEPOSIT lamports into its private balance.
 *
 *   API_KEY=<helius> ZOLANA_NETWORK=devnet pnpm tsx scripts/ring-setup.ts
 *
 * Deposits are public (address and amount); payments out of the balance are not.
 */
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { createSprClient, initializePoseidon } from "@heliuslabs/spr";
import { RingSession, clientConfigFromEnv, fund, loadShieldedKeypair, writeKeyFile } from "@ringstack/core";

const home = (p: string) => p.replace(/^~(?=\/)/, homedir());
const OPERATOR_KEYPAIR = home(process.env.OPERATOR_KEYPAIR ?? "~/.config/solanacloud/operator.json");
const MAIN_KEYPAIR = home(process.env.MAIN_KEYPAIR ?? "~/.config/solana/id.json");
const KEY_FILE = process.env.VENDOR_KEY_FILE ?? "operator.ringd-key.json";
const DEPOSIT = BigInt(process.env.DEPOSIT ?? "3000000");
// The main wallet funds the operator's fees (ringstack's fund() reads this).
process.env.ZOLANA_FUNDER_KEYPAIR ??= MAIN_KEYPAIR;

await initializePoseidon();
const client = await createSprClient(clientConfigFromEnv());

const operator = await RingSession.open(client, await loadShieldedKeypair(OPERATOR_KEYPAIR));
const opLamports = (await client.solanaRpc.getBalance(operator.owner).send()).value;
if (opLamports < 10_000_000n) await fund(client, operator.owner, 20_000_000n);
const reg = await operator.register();
console.log(`operator  ${operator.owner} ${reg ? `registered (${reg.signature})` : "already registered"}`);
if (!existsSync(KEY_FILE)) {
  await writeKeyFile(KEY_FILE, operator.keypair);
  console.log(`          wrote read-only keys to ${KEY_FILE}`);
}

const payer = await RingSession.open(client, await loadShieldedKeypair(MAIN_KEYPAIR));
if (payer.balance() < DEPOSIT) {
  const dep = await payer.deposit(DEPOSIT - payer.balance());
  await payer.sync();
  console.log(`payer     ${payer.owner} deposited (${dep.signature})`);
}
console.log(`payer     private balance ${payer.balance()} lamports`);
console.log(`\nbilling .env:\n  VENDOR_KEY_FILE=${KEY_FILE}\n  VENDOR_ADDRESS=${operator.owner}\n  ZOLANA_NETWORK=devnet\n  API_KEY=<helius>`);
