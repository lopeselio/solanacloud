/**
 * End-to-end demo on localnet:
 *   admin approves the enclave image → operator registers its enclave →
 *   user opens an escrowed session → client attests + chats → operator settles
 *   with an enclave-signed receipt that the program verifies.
 *
 * Point SERVER_URL at an Azure confidential VM to run against real SEV-SNP
 * attestation (stub attestation is then rejected).
 *
 * Prereqs (see README):
 *   solana-test-validator --reset --bpf-program <PROGRAM_ID> ../target/deploy/ai_cloud.so
 *   (cd ../server && BACKEND=echo uv run python -m ai_cloud_server --no-tls --port 8080)
 */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import anchor from "@coral-xyz/anchor";
import {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  Transaction,
  VersionedTransaction,
} from "@solana/web3.js";
import { AiCloudClient, AiCloudProgram, fetchUnverifiedJson, pdas } from "../src/index.ts";

const RPC = process.env.RPC_URL ?? "http://127.0.0.1:8899";
const SERVER = process.env.SERVER_URL ?? "http://127.0.0.1:8080";
const ADMIN_KEYPAIR = process.env.ADMIN_KEYPAIR ?? `${homedir()}/.config/solana/id.json`;

class KeypairWallet {
  constructor(readonly payer: Keypair) {}
  get publicKey(): PublicKey {
    return this.payer.publicKey;
  }
  async signTransaction<T extends Transaction | VersionedTransaction>(tx: T): Promise<T> {
    if (tx instanceof VersionedTransaction) tx.sign([this.payer]);
    else tx.partialSign(this.payer);
    return tx;
  }
  async signAllTransactions<T extends Transaction | VersionedTransaction>(txs: T[]): Promise<T[]> {
    return Promise.all(txs.map((t) => this.signTransaction(t)));
  }
}

const connection = new Connection(RPC, "confirmed");
const as = (kp: Keypair) =>
  new AiCloudProgram(new anchor.AnchorProvider(connection, new KeypairWallet(kp), { commitment: "confirmed" }));

async function airdrop(to: PublicKey, sol: number) {
  const sig = await connection.requestAirdrop(to, sol * LAMPORTS_PER_SOL);
  await connection.confirmTransaction({ signature: sig, ...(await connection.getLatestBlockhash()) });
}

const step = (n: number, msg: string) => console.log(`\n[${n}] ${msg}`);

async function main() {
  const adminKp = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(ADMIN_KEYPAIR, "utf8"))));
  const operatorKp = Keypair.generate();
  const userKp = Keypair.generate();
  await airdrop(operatorKp.publicKey, 2);
  await airdrop(userKp.publicKey, 2);

  const admin = as(adminKp);
  const operator = as(operatorKp);
  const user = as(userKp);

  step(1, "Operator reads its own enclave's identity");
  // The operator reads its own gateway, so there is no attestation check here.
  const boot: any = await fetchUnverifiedJson(`${SERVER}/v1/attestation?nonce=${"00".repeat(32)}`);
  console.log(`    measurement ${boot.measurement}\n    signer      ${boot.signer}`);

  step(2, "Admin approves the enclave image measurement");
  if (!(await connection.getAccountInfo(pdas.config()))) await admin.initialize();
  if (!(await connection.getAccountInfo(pdas.measurement(boot.measurement)))) {
    await admin.approveMeasurement(boot.measurement, `gateway v0.1 (${boot.tee})`);
  }

  step(3, "Operator registers the enclave onchain");
  await operator.registerEnclave({
    measurementHex: boot.measurement,
    signer: new PublicKey(boot.signer),
    model: boot.model,
    endpoint: SERVER,
    pricePerThousandTokens: boot.price_per_1k_tokens,
  });
  const enclaveAddr = pdas.enclave(operatorKp.publicKey);
  console.log(`    enclave ${enclaveAddr.toBase58()}`);

  step(4, "User opens a 0.1 SOL escrowed session");
  const enclave = await user.fetchEnclave(enclaveAddr);
  const { session } = await user.openSession(enclave, 0.1 * LAMPORTS_PER_SOL, 3600);
  console.log(`    session ${session.toBase58()}`);

  step(5, "Client attests the enclave against the chain, then chats");
  // Stub attestation is only accepted when the gateway is running locally in stub mode.
  const client = new AiCloudClient({
    program: user,
    enclave: enclaveAddr,
    session,
    allowStub: boot.tee === "stub",
  });
  const report = await client.connect();
  console.log(`    attestation ok (tee=${report.tee})`);
  if (SERVER.startsWith("https://")) {
    console.log(`    TLS pinned to attested key ${report.tls_spki_sha256.slice(0, 16)}…`);
  }
  for (const prompt of ["hello from solana", "what is a TEE?"]) {
    const res = await client.chat([{ role: "user", content: prompt }]);
    const r = res.ai_cloud_receipt;
    console.log(`    > ${prompt}\n    < ${res.choices[0].message.content}`);
    console.log(`      receipt ok: cost=${r.cost} cumulative=${r.cumulative_cost} lamports`);
  }

  step(6, "Operator settles with the enclave's latest signed receipt");
  const latest: any = await fetchUnverifiedJson(`${SERVER}/v1/sessions/${session.toBase58()}`);
  await operator.settleUsage(latest);
  const s = await user.fetchSession(session);
  console.log(`    deposited=${s!.deposited} spent=${s!.spent} lamports (receipt verified onchain)`);

  step(7, "A tampered receipt is rejected onchain");
  try {
    await operator.settleUsage({ ...latest, cumulative_cost: latest.cumulative_cost * 1000 });
    throw new Error("tampered receipt was accepted!");
  } catch (e) {
    if (String(e).includes("was accepted")) throw e;
    console.log("    rejected (Ed25519 signature check failed)");
  }

  await client.close();
  console.log("\nDone.");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
