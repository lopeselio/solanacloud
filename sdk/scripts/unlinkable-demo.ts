/**
 * Unlinkable sessions on devnet: your main wallet pays for inference, but no
 * transaction on Solana connects it to the session or the enclave.
 *
 *   1. main wallet → fresh session wallet: private transfer through MagicBlock's
 *      TEE rollup (recipient encrypted; paid out later in 3 pieces of native
 *      SOL from a shared queue vault)
 *   2. the session wallet runs a private session (see private-demo.ts)
 *   3. the refund goes back to the main wallet the same private way
 *   4. check: every transaction touching the session wallet, and the main wallet
 *      is in none of them
 *
 * Needs the SolanaCloud enclave listed on devnet (run `pnpm demo` with
 * RPC_URL=devnet first). Each session wallet's key is saved under
 * ~/.config/solanacloud/session-wallets; SESSION_WALLET=<that file> resumes
 * at step 3 (refund) with it.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { ed25519 } from "@noble/curves/ed25519.js";
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, Transaction, VersionedTransaction } from "@solana/web3.js";
import {
  AiCloudClient,
  AiCloudProgram,
  DELEGATION_PROGRAM,
  PROGRAM_ID,
  RollupProgram,
  anchor,
  buildPrivateTransfer,
  counterparties,
  crankTransferQueue,
  delegateSession,
  pdas,
  signAndSend,
  solHoldings,
  teeConnection,
  tokenBalance,
  unwrapSol,
  waitForDelivery,
  waitForOwner,
  waitForRollupSession,
} from "../src/index.ts";

const RPC = process.env.RPC_URL ?? "https://api.devnet.solana.com";
const MAIN_KEYPAIR = process.env.MAIN_KEYPAIR ?? `${homedir()}/.config/solana/id.json`;
const OPERATOR_KEYPAIR = process.env.OPERATOR_KEYPAIR ?? `${homedir()}/.config/solanacloud/operator.json`;
const FUNDING = 0.06 * LAMPORTS_PER_SOL;
const DEPOSIT = 0.03 * LAMPORTS_PER_SOL;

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
async function onRollup(kp: Keypair) {
  const { connection } = await teeConnection(kp.publicKey, async (m) => ed25519.sign(m, kp.secretKey.slice(0, 32)));
  return new RollupProgram(connection, new KeypairWallet(kp));
}
const step = (n: number, msg: string) => console.log(`\n[${n}] ${msg}`);
const sol = (l: bigint | number) => `${(Number(l) / LAMPORTS_PER_SOL).toFixed(4)} SOL`;
const short = (k: PublicKey) => `${k.toBase58().slice(0, 8)}…`;

async function main() {
  const mainKp = load(MAIN_KEYPAIR);
  const operatorKp = load(OPERATOR_KEYPAIR);
  if (process.env.SESSION_WALLET) {
    const burner = load(process.env.SESSION_WALLET);
    console.log(`main wallet    ${mainKp.publicKey.toBase58()}\nsession wallet ${burner.publicKey.toBase58()} (resumed)`);
    return refundAndCheck(mainKp, operatorKp, burner);
  }
  const burner = Keypair.generate();
  // It will hold funds: keep the key so a failed run can be recovered.
  const dir = `${homedir()}/.config/solanacloud/session-wallets`;
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(`${dir}/${burner.publicKey.toBase58()}.json`, JSON.stringify(Array.from(burner.secretKey)), { mode: 0o600 });
  console.log(`main wallet    ${mainKp.publicKey.toBase58()}\nsession wallet ${burner.publicKey.toBase58()} (fresh, key in ${dir})`);

  step(1, `Main wallet privately sends ${sol(FUNDING)} to the session wallet (3 pieces, 5–30 s delays)`);
  const fund = await buildPrivateTransfer({ from: mainKp.publicKey, to: burner.publicKey, amount: FUNDING });
  const fundTx = Transaction.from(Buffer.from(fund.transactionBase64, "base64"));
  const visible = fundTx.compileMessage().accountKeys.some((k) => k.equals(burner.publicKey));
  const fundSig = await signAndSend(fund, [mainKp], base);
  console.log(`    sent ${fundSig.slice(0, 16)}…; session wallet among its accounts: ${visible}`);
  await crankTransferQueue();
  const expected = BigInt(FUNDING) - BigInt(fund.fees?.tokens ?? 0);
  const t = Date.now();
  await waitForDelivery(base, burner.publicKey, expected, {
    onProgress: (b) => console.log(`    session wallet holds ${sol(b)} (${Math.round((Date.now() - t) / 1000)} s)`),
  });
  const wrapped = await tokenBalance(base, burner.publicKey);
  if (wrapped > 0n) {
    // A piece too small for rent arrives as wrapped SOL; unwrap it.
    const sponsor = (await base.getBalance(burner.publicKey)) > 10_000 ? burner : operatorKp;
    await unwrapSol(base, burner, sponsor);
  }
  console.log(`    session wallet: ${sol(await base.getBalance(burner.publicKey))} native, ready to pay its own fees`);

  step(2, "The session wallet runs a private session with the enclave");
  const user = onBase(burner);
  const operator = onBase(operatorKp);
  const enclaveAddr = pdas.enclave(operatorKp.publicKey);
  const enclave = await user.fetchEnclave(enclaveAddr);
  const { session } = await user.openSession(enclave, DEPOSIT, 3600);
  await delegateSession(user, enclaveAddr);
  await waitForOwner(base, session, DELEGATION_PROGRAM);
  const userRollup = await onRollup(burner);
  await waitForRollupSession(userRollup, session);
  await userRollup.createPermission(session);
  const client = new AiCloudClient({ program: user, enclave: enclaveAddr, session });
  const report = await client.connect();
  console.log(`    attestation ok (tee=${report.tee}); session ${short(session)} private in the TEE rollup`);
  const operatorRollup = await onRollup(operatorKp);
  for (const prompt of ["who paid for this?", "nobody can tell"]) {
    const res = await client.chat([{ role: "user", content: prompt }]);
    await operatorRollup.recordUsage(res.ai_cloud_receipt);
    console.log(`    > ${prompt}  (cumulative ${res.ai_cloud_receipt.cumulative_cost} lamports, recorded privately)`);
  }
  await client.close();
  await userRollup.closePermission(session);
  await userRollup.undelegate(session);
  await waitForOwner(base, session, PROGRAM_ID);
  await operator.closeSession(session);
  console.log(`    closed: operator paid once on Solana, rest refunded to the session wallet`);

  await refundAndCheck(mainKp, operatorKp, burner);
}

async function refundAndCheck(mainKp: Keypair, operatorKp: Keypair, burner: Keypair) {
  step(3, "The session wallet privately returns what's left to the main wallet");
  const left = await base.getBalance(burner.publicKey);
  // Fees, plus rent for the wrapped-SOL account and the delegated shuttle the builder opens (~0.004 SOL).
  const reserve = 0.01 * LAMPORTS_PER_SOL;
  const refund = left - reserve;
  const mainBefore = await solHoldings(base, mainKp.publicKey);
  let expectedBack: bigint | undefined;
  if (refund > 0) {
    const back = await buildPrivateTransfer({ from: burner.publicKey, to: mainKp.publicKey, amount: refund, split: 2 });
    await signAndSend(back, [burner], base);
    await crankTransferQueue();
    expectedBack = mainBefore + BigInt(refund) - BigInt(back.fees?.tokens ?? 0);
    console.log(`    sent ${sol(refund)} back privately; delivery runs in the background`);
  } else {
    console.log(`    nothing left above the reserve (${sol(left)}); already refunded`);
  }

  step(4, "Linkability check: every account in every Solana transaction that touched the session wallet");
  const seen = await counterparties(base, burner.publicKey);
  const linked = seen.has(mainKp.publicKey.toBase58());
  console.log(`    ${seen.size} distinct accounts; main wallet among them: ${linked}`);
  console.log(`    operator among them: ${seen.has(operatorKp.publicKey.toBase58())} (it serves the session and is paid at close)`);
  if (linked) throw new Error("the main wallet is linked to the session wallet onchain");

  if (expectedBack !== undefined) {
    const mainAfter = await waitForDelivery(base, mainKp.publicKey, expectedBack, { timeoutMs: 120_000 }).catch(() => null);
    console.log(
      mainAfter === null
        ? "    refund still in the queue (it lands within the delay window; do not resend)"
        : `    refund arrived: main wallet +${sol(mainAfter - mainBefore)}`,
    );
  }
  console.log("\nDone: paid from the main wallet, used from a wallet nobody can tie to it.");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
