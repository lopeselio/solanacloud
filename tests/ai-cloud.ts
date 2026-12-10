import * as anchor from "@coral-xyz/anchor";
import { Program, BN } from "@coral-xyz/anchor";
import { Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram } from "@solana/web3.js";
import { createHash } from "crypto";
import { expect } from "chai";
import { AiCloud } from "../target/types/ai_cloud";

const seed = (s: string) => Buffer.from(s);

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

  const expectError = async (p: Promise<unknown>, code: string) => {
    try {
      await p;
      expect.fail(`expected ${code}`);
    } catch (e: any) {
      expect(String(e)).to.include(code);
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
  });

  it("settles cumulative usage and rejects bad settlements", async () => {
    const before = await conn.getBalance(operator.publicKey);
    const settle = (n: number, signer = operator) =>
      program.methods
        .settleUsage(new BN(n))
        .accounts({ operator: signer.publicKey, session: sessionPda })
        .signers([signer])
        .rpc();

    await settle(100_000);
    await settle(250_000);
    await expectError(settle(200_000), "SpendNotMonotonic");
    await expectError(settle(2 * LAMPORTS_PER_SOL), "ExceedsDeposit");
    await expectError(settle(300_000, user), "Unauthorized");

    const s = await program.account.session.fetch(sessionPda);
    expect(s.spent.toNumber()).to.eq(250_000);
    const after = await conn.getBalance(operator.publicKey);
    // operator pays tx fees, so check the gain is close to 250k lamports
    expect(after - before).to.be.greaterThan(250_000 - 50_000);
  });

  it("blocks the user from closing before expiry", async () => {
    await expectError(
      program.methods
        .closeSession()
        .accounts({ authority: user.publicKey, user: user.publicKey, session: sessionPda })
        .signers([user])
        .rpc(),
      "SessionNotExpired",
    );
  });

  it("lets the operator close and refunds the user", async () => {
    const before = await conn.getBalance(user.publicKey);
    await program.methods
      .closeSession()
      .accounts({ authority: operator.publicKey, user: user.publicKey, session: sessionPda })
      .signers([operator])
      .rpc();
    const after = await conn.getBalance(user.publicKey);
    expect(after - before).to.be.greaterThan(LAMPORTS_PER_SOL - 250_000);
    expect(await conn.getAccountInfo(sessionPda)).to.eq(null);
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
