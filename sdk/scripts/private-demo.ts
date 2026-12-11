/**
 * Private session on devnet, through MagicBlock's TEE-backed ephemeral rollup:
 *
 *   base:   user opens an escrowed session and delegates it to the TEE validator
 *   rollup: user restricts it to (user, operator); each request's enclave-signed
 *           receipt is recorded there by the operator, invisible to the base
 *           layer and to anyone else
 *   rollup: user ends the private session (commit + undelegate)
 *   base:   operator closes it: one payout for the net spend, refund to the user
 *
 * Needs the SolanaCloud enclave listed on devnet (run `pnpm demo` with
 * RPC_URL=devnet first). Uses the same persistent operator key as the demo.
 */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { ed25519 } from "@noble/curves/ed25519.js";
import {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  Transaction,
  VersionedTransaction,
  sendAndConfirmTransaction,
} from "@solana/web3.js";
import {
  AiCloudClient,
  AiCloudProgram,
  DELEGATION_PROGRAM,
  PROGRAM_ID,
  RollupProgram,
  anchor,
  delegateSession,
  fetchUnverifiedJson,
  pdas,
  teeConnection,
  waitForOwner,
  waitForRollupSession,
} from "../src/index.ts";

const RPC = process.env.RPC_URL ?? "https://api.devnet.solana.com";
const ADMIN_KEYPAIR = process.env.ADMIN_KEYPAIR ?? `${homedir()}/.config/solana/id.json`;
const OPERATOR_KEYPAIR = process.env.OPERATOR_KEYPAIR ?? `${homedir()}/.config/solanacloud/operator.json`;

const load = (path: string) => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(path, "utf8"))));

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

const base = new Connection(RPC, "confirmed");
const onBase = (kp: Keypair) =>
  new AiCloudProgram(new anchor.AnchorProvider(base, new KeypairWallet(kp), { commitment: "confirmed" }));
const signer = (kp: Keypair) => async (m: Uint8Array) => ed25519.sign(m, kp.secretKey.slice(0, 32));
async function onRollup(kp: Keypair) {
  const { connection } = await teeConnection(kp.publicKey, signer(kp));
  return new RollupProgram(connection, new KeypairWallet(kp));
}

const step = (n: number, msg: string) => console.log(`\n[${n}] ${msg}`);
const ms = (t: number) => `${Date.now() - t} ms`;

async function main() {
  const admin = load(ADMIN_KEYPAIR);
  const operatorKp = load(OPERATOR_KEYPAIR);
  const userKp = Keypair.generate();
  const strangerKp = Keypair.generate();
  await sendAndConfirmTransaction(
    base,
    new Transaction().add(
      SystemProgram.transfer({ fromPubkey: admin.publicKey, toPubkey: userKp.publicKey, lamports: 0.1 * LAMPORTS_PER_SOL }),
    ),
    [admin],
  );

  const user = onBase(userKp);
  const operator = onBase(operatorKp);
  const enclaveAddr = pdas.enclave(operatorKp.publicKey);
  const enclave = await user.fetchEnclave(enclaveAddr);
  console.log(`program ${PROGRAM_ID.toBase58()}\nenclave ${enclaveAddr.toBase58()} (${enclave.endpoint})`);

  step(1, "Base: user opens a 0.05 SOL session and delegates it to the TEE rollup");
  const { session } = await user.openSession(enclave, 0.05 * LAMPORTS_PER_SOL, 3600);
  await delegateSession(user, enclaveAddr);
  await waitForOwner(base, session, DELEGATION_PROGRAM);
  console.log(`    session ${session.toBase58()} now owned by the delegation program on base`);

  step(2, "Rollup: user logs in to the TEE and restricts the session to (user, operator)");
  const userRollup = await onRollup(userKp);
  await waitForRollupSession(userRollup, session);
  await userRollup.createPermission(session);
  console.log("    permission created: only the user and the operator can read the session");

  step(3, "Client attests the enclave, then chats; the operator records each receipt in the rollup");
  const client = new AiCloudClient({ program: user, enclave: enclaveAddr, session });
  const report = await client.connect();
  console.log(`    attestation ok (tee=${report.tee}), TLS pinned to ${report.tls_spki_sha256.slice(0, 16)}…`);
  const operatorRollup = await onRollup(operatorKp);
  for (const prompt of ["hello from a private session", "what does the base layer see?", "nothing per request"]) {
    const res = await client.chat([{ role: "user", content: prompt }]);
    const t = Date.now();
    await operatorRollup.recordUsage(res.ai_cloud_receipt);
    console.log(`    > ${prompt}\n      receipt cumulative=${res.ai_cloud_receipt.cumulative_cost} lamports, recorded in rollup in ${ms(t)}`);
  }
  await client.close();
  const inRollup = (await operatorRollup.fetchSession(session))!;
  console.log(`    rollup view (operator): spent=${inRollup.spent} paid=${inRollup.paid}`);

  step(4, "Privacy: what others see while the session is private");
  const baseInfo = await base.getAccountInfo(session);
  const baseView = baseInfo && operator.program.coder.accounts.decode("session", baseInfo.data);
  console.log(`    base layer: owner=${baseInfo?.owner.toBase58().slice(0, 8)}… spent=${baseView?.spent ?? "?"} (no per-request updates)`);
  const strangerRollup = await onRollup(strangerKp);
  const strangerView = await strangerRollup.fetchSession(session).catch((e: Error) => `error: ${e.message.slice(0, 80)}`);
  console.log(`    stranger in the TEE: ${strangerView === null ? "account not visible" : JSON.stringify(strangerView)}`);

  step(5, "Rollup: user ends the private session (close permission, commit + undelegate)");
  await userRollup.closePermission(session);
  const { baseSig } = await userRollup.undelegate(session);
  await waitForOwner(base, session, PROGRAM_ID);
  console.log(`    committed to base in ${baseSig.slice(0, 16)}…; session is back under the program`);

  step(6, "Base: operator closes the session: one payout for the net spend, refund to the user");
  const before = await operator.fetchProvider(operatorKp.publicKey);
  const committed = (await operator.fetchSession(session))!;
  await operator.closeSession(session);
  const after = (await operator.fetchProvider(operatorKp.publicKey))!;
  console.log(`    committed spent=${committed.spent}, paid at close=${after.lamportsEarned - before!.lamportsEarned} lamports`);
  console.log(`    ${after.name}: ${after.sessionsOpened} sessions, ${after.settlements} settlements, ${after.lamportsEarned} lamports earned`);

  const report2 = await fetchUnverifiedJson<{ cumulative_cost: number }>(`${enclave.endpoint}/v1/sessions/${session.toBase58()}`);
  if (report2.cumulative_cost !== Number(committed.spent)) throw new Error("committed spend differs from the enclave's latest receipt");
  console.log("\nDone: three requests, one base-layer payout.");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
