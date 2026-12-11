import * as anchor from "@coral-xyz/anchor";
import { Program, BN } from "@coral-xyz/anchor";
import {
  Ed25519Program,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  TransactionInstruction,
} from "@solana/web3.js";
import { createHash } from "crypto";
import { expect } from "chai";
import { AiCloud } from "../target/types/ai_cloud";

const seed = (s: string) => Buffer.from(s);

/** Receipt v2: see programs/ai-cloud/src/receipt.rs for the layout. */
function receiptMessage(session: PublicKey, cumulative: number, cost = 0): Buffer {
  const u64 = (n: number) => {
    const b = Buffer.alloc(8);
    b.writeBigUInt64LE(BigInt(n));
    return b;
  };
  return Buffer.concat([
    Buffer.from("ai-cloud-receipt:v2"),
    session.toBuffer(),
    Buffer.alloc(32, 1), // request hash
    Buffer.alloc(32, 2), // response hash
    u64(10),
    u64(20),
    u64(cost),
    u64(cumulative),
  ]);
}

const signReceipt = (signer: Keypair, session: PublicKey, cumulative: number) =>
  Ed25519Program.createInstructionWithPrivateKey({
    privateKey: signer.secretKey,
    message: receiptMessage(session, cumulative),
  });

describe("ai-cloud", () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const program = anchor.workspace.AiCloud as Program<AiCloud>;
  const conn = provider.connection;
  const admin = provider.wallet as anchor.Wallet;

  const operator = Keypair.generate();
  const user = Keypair.generate();
  const enclaveSigner = Keypair.generate();

  const measurementHash = createHash("sha256").update("ai-cloud-server:v0.1.0").digest();
  const badHash = createHash("sha256").update("unapproved-image").digest();

  const pda = (...seeds: Buffer[]) =>
    PublicKey.findProgramAddressSync(seeds, program.programId)[0];
  const configPda = pda(seed("config"));
  const measurementPda = pda(seed("measurement"), measurementHash);
  const enclavePda = pda(seed("enclave"), operator.publicKey.toBuffer());
  const sessionPda = pda(seed("session"), user.publicKey.toBuffer(), enclavePda.toBuffer());

  const airdrop = async (to: PublicKey, sol: number) => {
    const sig = await conn.requestAirdrop(to, sol * LAMPORTS_PER_SOL);
    await conn.confirmTransaction({ signature: sig, ...(await conn.getLatestBlockhash()) });
  };

  const expectError = async (p: Promise<unknown>, code: string | RegExp) => {
    try {
      await p;
      expect.fail(`expected ${code}`);
    } catch (e: any) {
      if (typeof code === "string") expect(String(e)).to.include(code);
      else expect(String(e)).to.match(code);
    }
  };

  before(async () => {
    await airdrop(operator.publicKey, 2);
    await airdrop(user.publicKey, 5);
  });

  it("initializes config", async () => {
    await program.methods.initialize().accounts({ admin: admin.publicKey }).rpc();
    const config = await program.account.config.fetch(configPda);
    expect(config.admin.toBase58()).to.eq(admin.publicKey.toBase58());
  });

  it("approves a measurement (admin only)", async () => {
    const intruder = Keypair.generate();
    await airdrop(intruder.publicKey, 1);
    await expectError(
      program.methods
        .approveMeasurement([...badHash], "evil")
        .accounts({ admin: intruder.publicKey })
        .signers([intruder])
        .rpc(),
      "Unauthorized",
    );

    await program.methods.approveMeasurement([...measurementHash], "server v0.1.0").rpc();
    const m = await program.account.measurement.fetch(measurementPda);
    expect(m.approved).to.eq(true);
    expect(m.label).to.eq("server v0.1.0");
  });

  const providerPda = pda(seed("provider"), operator.publicKey.toBuffer());

  it("requires a provider before listing an enclave", async () => {
    await expectError(
      program.methods
        .registerEnclave({
          signer: enclaveSigner.publicKey,
          model: "m",
          endpoint: "e",
          pricePerThousandTokens: new BN(1),
        })
        .accounts({ operator: operator.publicKey, measurement: measurementPda })
        .signers([operator])
        .rpc(),
      "AccountNotInitialized",
    );
  });

  it("registers a provider with zeroed reputation", async () => {
    await program.methods
      .registerProvider("Test Provider", "https://example.com")
      .accounts({ operator: operator.publicKey })
      .signers([operator])
      .rpc();
    const p = await program.account.provider.fetch(providerPda);
    expect(p.name).to.eq("Test Provider");
    expect(p.sessionsOpened.toNumber()).to.eq(0);
    expect(p.lamportsEarned.toNumber()).to.eq(0);
    expect(p.registeredAt.toNumber()).to.be.greaterThan(0);
  });

  it("registers an enclave against an approved measurement", async () => {
    await program.methods
      .registerEnclave({
        signer: enclaveSigner.publicKey,
        model: "meta-llama/Llama-3.1-8B-Instruct",
        endpoint: "http://localhost:8080",
        pricePerThousandTokens: new BN(10_000),
      })
      .accounts({ operator: operator.publicKey, measurement: measurementPda })
      .signers([operator])
      .rpc();

    const e = await program.account.enclave.fetch(enclavePda);
    expect(e.signer.toBase58()).to.eq(enclaveSigner.publicKey.toBase58());
    expect(Buffer.from(e.measurement).equals(measurementHash)).to.eq(true);
    expect(e.active).to.eq(true);
    expect(e.pricePerThousandTokens.toNumber()).to.eq(10_000);
  });

  it("opens a session with escrow", async () => {
    const amount = new BN(1 * LAMPORTS_PER_SOL);
    await program.methods
      .openSession(amount, new BN(3600))
      .accounts({ user: user.publicKey, enclave: enclavePda, measurement: measurementPda })
      .signers([user])
      .rpc();

    const s = await program.account.session.fetch(sessionPda);
    expect(s.deposited.toString()).to.eq(amount.toString());
    expect(s.operator.toBase58()).to.eq(operator.publicKey.toBase58());
    const p = await program.account.provider.fetch(providerPda, "processed");
    expect(p.sessionsOpened.toNumber()).to.eq(1);
  });

  const settle = (pre: TransactionInstruction[], signer = operator) =>
    program.methods
      .settleUsage()
      .accountsPartial({ operator: signer.publicKey, session: sessionPda })
      .preInstructions(pre)
      .signers([signer])
      .rpc();

  it("settles against enclave-signed cumulative receipts", async () => {
    const before = await conn.getBalance(operator.publicKey);
    await settle([signReceipt(enclaveSigner, sessionPda, 100_000)]);
    await settle([signReceipt(enclaveSigner, sessionPda, 250_000)]);

    const s = await program.account.session.fetch(sessionPda);
    expect(s.spent.toNumber()).to.eq(250_000);
    expect(s.signer.toBase58()).to.eq(enclaveSigner.publicKey.toBase58());
    const after = await conn.getBalance(operator.publicKey);
    // operator pays tx fees (incl. the Ed25519 signature), so allow some slack
    expect(after - before).to.be.greaterThan(250_000 - 50_000);

    // Reputation comes only from verified receipts.
    const p = await program.account.provider.fetch(providerPda);
    expect(p.settlements.toNumber()).to.eq(2);
    expect(p.lamportsEarned.toNumber()).to.eq(250_000);
    expect(p.lastSettledAt.toNumber()).to.be.greaterThan(0);
  });

  it("rejects replayed, oversized, and misdirected receipts", async () => {
    await expectError(settle([signReceipt(enclaveSigner, sessionPda, 200_000)]), "SpendNotMonotonic");
    await expectError(
      settle([signReceipt(enclaveSigner, sessionPda, 2 * LAMPORTS_PER_SOL)]),
      "ExceedsDeposit",
    );
    await expectError(
      settle([signReceipt(Keypair.generate(), sessionPda, 300_000)]),
      "ReceiptSignerMismatch",
    );
    await expectError(
      settle([signReceipt(enclaveSigner, Keypair.generate().publicKey, 300_000)]),
      "ReceiptSessionMismatch",
    );
    // A stranger has no provider account and is not the session's operator.
    await expectError(
      settle([signReceipt(enclaveSigner, sessionPda, 300_000)], user),
      /Unauthorized|AccountNotInitialized/,
    );
    const p = await program.account.provider.fetch(providerPda);
    expect(p.lamportsEarned.toNumber()).to.eq(250_000); // rejected settlements don't count
  });

  it("rejects settlement without a receipt or with a forged signature", async () => {
    await expectError(settle([]), "MissingReceipt");

    const forged = Ed25519Program.createInstructionWithPublicKey({
      publicKey: enclaveSigner.publicKey.toBytes(),
      message: receiptMessage(sessionPda, 900_000),
      signature: Buffer.alloc(64, 7),
    });
    try {
      await settle([forged]);
      expect.fail("forged signature accepted");
    } catch (e: any) {
      expect(String(e)).to.not.include("forged signature accepted");
    }
    const s = await program.account.session.fetch(sessionPda);
    expect(s.spent.toNumber()).to.eq(250_000);
  });

  it("blocks the user from closing before expiry", async () => {
    await expectError(
      program.methods
        .closeSession()
        .accountsPartial({
          authority: user.publicKey,
          user: user.publicKey,
          operator: operator.publicKey,
          session: sessionPda,
        })
        .signers([user])
        .rpc(),
      "SessionNotExpired",
    );
  });

  const record = (pre: TransactionInstruction[], signer = operator) =>
    program.methods
      .recordUsage()
      .accountsPartial({ operator: signer.publicKey, session: sessionPda })
      .preInstructions(pre)
      .signers([signer])
      .rpc();

  it("records usage from receipts without moving lamports", async () => {
    const sessionBefore = await conn.getBalance(sessionPda);
    await record([signReceipt(enclaveSigner, sessionPda, 300_000)]);
    await record([signReceipt(enclaveSigner, sessionPda, 400_000)]);

    const s = await program.account.session.fetch(sessionPda);
    expect(s.spent.toNumber()).to.eq(400_000);
    expect(s.paid.toNumber()).to.eq(250_000);
    expect(await conn.getBalance(sessionPda)).to.eq(sessionBefore);
    // Recording is not a settlement: reputation waits for the payout.
    const p = await program.account.provider.fetch(providerPda);
    expect(p.settlements.toNumber()).to.eq(2);
    expect(p.lamportsEarned.toNumber()).to.eq(250_000);
  });

  it("applies the same receipt checks when recording", async () => {
    await expectError(record([signReceipt(enclaveSigner, sessionPda, 350_000)]), "SpendNotMonotonic");
    await expectError(record([signReceipt(Keypair.generate(), sessionPda, 500_000)]), "ReceiptSignerMismatch");
    await expectError(record([signReceipt(enclaveSigner, sessionPda, 500_000)], user), "Unauthorized");
    await expectError(record([]), "MissingReceipt");
  });

  it("lets the operator close: pays the recorded net, refunds the user", async () => {
    const userBefore = await conn.getBalance(user.publicKey);
    const operatorBefore = await conn.getBalance(operator.publicKey);
    await program.methods
      .closeSession()
      .accountsPartial({
        authority: operator.publicKey,
        user: user.publicKey,
        operator: operator.publicKey,
        session: sessionPda,
      })
      .signers([operator])
      .rpc();
    const userAfter = await conn.getBalance(user.publicKey);
    const operatorAfter = await conn.getBalance(operator.publicKey);
    // 1 SOL deposited, 400k spent: the user gets the rest back (plus rent).
    expect(userAfter - userBefore).to.be.greaterThan(LAMPORTS_PER_SOL - 400_000);
    // The 150k recorded but unpaid goes to the operator, minus its tx fee.
    expect(operatorAfter - operatorBefore).to.be.greaterThan(150_000 - 10_000);
    expect(await conn.getAccountInfo(sessionPda)).to.eq(null);

    const p = await program.account.provider.fetch(providerPda);
    expect(p.settlements.toNumber()).to.eq(3);
    expect(p.lamportsEarned.toNumber()).to.eq(400_000);
  });

  it("rejects sessions once the measurement is revoked", async () => {
    await program.methods
      .setMeasurementApproval(false)
      .accounts({ measurement: measurementPda })
      .rpc();
    await expectError(
      program.methods
        .openSession(new BN(1000), new BN(60))
        .accounts({ user: user.publicKey, enclave: enclavePda, measurement: measurementPda })
        .signers([user])
        .rpc(),
      "MeasurementNotApproved",
    );
  });
});
