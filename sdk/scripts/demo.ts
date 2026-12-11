/**
 * End-to-end demo, on localnet or devnet:
 *   admin approves the enclave image → operator lists its enclave under its
 *   provider → user discovers offerings onchain and routes to the best one that
 *   passes attestation → opens an escrowed session → chats → operator settles
 *   with an enclave-signed receipt that the program verifies → the provider's
 *   reputation grows.
 *
 * On devnet (RPC_URL=https://api.devnet.solana.com) the operator keypair is
 * kept in ~/.config/solanacloud/operator.json so its provider and reputation
 * persist across runs. Accounts are funded from the admin wallet.
 *
 * Point SERVER_URL at an Azure confidential VM to run against real SEV-SNP
 * attestation (stub attestation is then rejected).
 *
 * Prereqs (see README):
 *   solana-test-validator --reset --bpf-program <PROGRAM_ID> ../target/deploy/ai_cloud.so
 *   (cd ../server && BACKEND=echo uv run python -m ai_cloud_server --no-tls --port 8080)
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import anchor from "@coral-xyz/anchor";
import {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  Transaction,
  VersionedTransaction,
} from "@solana/web3.js";
import {
  AiCloudProgram,
  connectBest,
  fetchUnverifiedJson,
  listOfferings,
  pdas,
  rankOfferings,
} from "../src/index.ts";

const RPC = process.env.RPC_URL ?? "http://127.0.0.1:8899";
const SERVER = process.env.SERVER_URL ?? "http://127.0.0.1:8080";
const ADMIN_KEYPAIR = process.env.ADMIN_KEYPAIR ?? `${homedir()}/.config/solana/id.json`;
const LOCAL = /127\.0\.0\.1|localhost/.test(RPC);
const OPERATOR_KEYPAIR = process.env.OPERATOR_KEYPAIR ?? `${homedir()}/.config/solanacloud/operator.json`;
const PROVIDER_NAME = process.env.PROVIDER_NAME ?? "SolanaCloud";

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

const loadKeypair = (path: string) =>
  Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(path, "utf8"))));

/** A fresh operator per run on localnet; a persistent one elsewhere, so reputation carries over. */
function operatorKeypair(): Keypair {
  if (LOCAL) return Keypair.generate();
  if (!existsSync(OPERATOR_KEYPAIR)) {
    mkdirSync(OPERATOR_KEYPAIR.replace(/\/[^/]+$/, ""), { recursive: true });
    writeFileSync(OPERATOR_KEYPAIR, JSON.stringify(Array.from(Keypair.generate().secretKey)), { mode: 0o600 });
  }
  return loadKeypair(OPERATOR_KEYPAIR);
}

/** Airdrop on localnet; transfer from the admin wallet elsewhere (faucets are rate-limited). */
async function fund(from: Keypair, to: PublicKey, sol: number) {
  if ((await connection.getBalance(to)) >= sol * LAMPORTS_PER_SOL) return;
  if (LOCAL) {
    const sig = await connection.requestAirdrop(to, sol * LAMPORTS_PER_SOL);
    await connection.confirmTransaction({ signature: sig, ...(await connection.getLatestBlockhash()) });
    return;
  }
  const tx = new Transaction().add(
    SystemProgram.transfer({ fromPubkey: from.publicKey, toPubkey: to, lamports: sol * LAMPORTS_PER_SOL }),
  );
  await anchor.web3.sendAndConfirmTransaction(connection, tx, [from], { commitment: "confirmed" });
}

const step = (n: number, msg: string) => console.log(`\n[${n}] ${msg}`);

async function main() {
  const adminKp = loadKeypair(ADMIN_KEYPAIR);
  const operatorKp = operatorKeypair();
  const userKp = Keypair.generate();
  console.log(`cluster ${RPC}`);
  await fund(adminKp, operatorKp.publicKey, LOCAL ? 2 : 0.2);
  await fund(adminKp, userKp.publicKey, LOCAL ? 2 : 0.15);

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

  step(3, "Operator lists the enclave under its provider");
  if (!(await operator.fetchProvider(operatorKp.publicKey))) {
    await operator.registerProvider(PROVIDER_NAME, "https://solanacloud.dev");
  }
  const enclaveAddr = pdas.enclave(operatorKp.publicKey);
  const listed = await operator.program.account.enclave.fetchNullable(enclaveAddr);
  const stale =
    listed &&
    (listed.signer.toBase58() !== boot.signer ||
      Buffer.from(listed.measurement).toString("hex") !== boot.measurement);
  if (stale) {
    // A new boot means a new signer key (and maybe a new image): relist. The provider and its reputation stay.
    await operator.program.methods.deregisterEnclave().accountsPartial({ operator: operatorKp.publicKey }).rpc();
  }
  if (!listed || stale) {
    await operator.registerEnclave({
      measurementHex: boot.measurement,
      signer: new PublicKey(boot.signer),
      model: boot.model,
      endpoint: SERVER,
      pricePerThousandTokens: boot.price_per_1k_tokens,
    });
  }
  console.log(`    provider ${pdas.provider(operatorKp.publicKey).toBase58()}\n    enclave  ${enclaveAddr.toBase58()}`);

  // An impostor lists the approved image at half the price, but its "enclave" holds a key the
  // hardware never attested. Ranked by price it comes first; attestation must reject it.
  const impostorKp = Keypair.generate();
  await fund(adminKp, impostorKp.publicKey, LOCAL ? 1 : 0.05);
  const impostor = as(impostorKp);
  await impostor.registerProvider("CheapGPU", "https://example.com");
  await impostor.registerEnclave({
    measurementHex: boot.measurement,
    signer: Keypair.generate().publicKey,
    model: boot.model,
    endpoint: SERVER,
    pricePerThousandTokens: Math.floor(boot.price_per_1k_tokens / 2),
  });

  step(4, `User discovers offerings for ${boot.model} and routes to the cheapest attested one`);
  const offers = rankOfferings(await listOfferings(user, { model: boot.model }), "price");
  for (const o of offers) {
    console.log(
      `    ${o.provider.name.padEnd(14)} ${String(o.enclave.pricePerThousandTokens).padStart(6)} lamports/1k tokens` +
        `  earned ${o.provider.lamportsEarned} over ${o.provider.settlements} settlements`,
    );
  }
  // Stub attestation is only accepted when the gateway is running locally in stub mode.
  const routed = await connectBest(user, offers, { allowStub: boot.tee === "stub" });
  for (const s of routed.skipped) console.log(`    skipped ${s.offering.provider.name}: ${s.error}`);
  const { client, report } = routed;
  const enclave = routed.offering.enclave;
  console.log(`    routed to ${routed.offering.provider.name}: attestation ok (tee=${report.tee})`);
  if (SERVER.startsWith("https://")) {
    console.log(`    TLS pinned to attested key ${report.tls_spki_sha256.slice(0, 16)}…`);
  }

  step(5, "User opens a 0.1 SOL escrowed session and chats");
  const { session } = await user.openSession(enclave, 0.1 * LAMPORTS_PER_SOL, 3600);
  client.useSession(session);
  console.log(`    session ${session.toBase58()}`);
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

  step(8, "The provider's reputation reflects only verified settlements");
  const rep = (await user.fetchProvider(routed.offering.enclave.operator))!;
  console.log(
    `    ${rep.name}: ${rep.sessionsOpened} sessions, ${rep.settlements} settlements, ${rep.lamportsEarned} lamports earned`,
  );

  await client.close();
  // Clean up the impostor's listing (its provider account stays, with no reputation).
  await impostor.program.methods.deregisterEnclave().accountsPartial({ operator: impostorKp.publicKey }).rpc();
  console.log("\nDone.");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
