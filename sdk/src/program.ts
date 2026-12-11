import * as anchorModule from "@coral-xyz/anchor";
import type { AnchorProvider, Program as AnchorProgram } from "@coral-xyz/anchor";
import { Ed25519Program, PublicKey } from "@solana/web3.js";
import idl from "./idl/ai_cloud.json" with { type: "json" };
import type { AiCloud } from "./idl/ai_cloud.ts";
import { b58, bytesToHex, hexToBytes } from "./crypto.ts";
import { receiptMessage } from "./receipt.ts";
import type { ExpectedEnclave, Receipt } from "./types.ts";

/**
 * Anchor, however it was loaded. Node's ESM loader sees its CommonJS build and
 * exposes everything under `default`; bundlers pick its ESM build, which has
 * named exports and no default. (Reflect.get keeps bundlers from flagging the
 * missing default export.)
 */
export const anchor = (Reflect.get(anchorModule, "default") ?? anchorModule) as Omit<typeof anchorModule, "default">;
const { BN, Program } = anchor;

export const PROGRAM_ID = new PublicKey(idl.address);

const enc = (s: string) => Buffer.from(s);

export const pdas = {
  config: () => PublicKey.findProgramAddressSync([enc("config")], PROGRAM_ID)[0],
  measurement: (hashHex: string) =>
    PublicKey.findProgramAddressSync([enc("measurement"), hexToBytes(hashHex)], PROGRAM_ID)[0],
  enclave: (operator: PublicKey) =>
    PublicKey.findProgramAddressSync([enc("enclave"), operator.toBuffer()], PROGRAM_ID)[0],
  provider: (operator: PublicKey) =>
    PublicKey.findProgramAddressSync([enc("provider"), operator.toBuffer()], PROGRAM_ID)[0],
  session: (user: PublicKey, enclave: PublicKey) =>
    PublicKey.findProgramAddressSync([enc("session"), user.toBuffer(), enclave.toBuffer()], PROGRAM_ID)[0],
};

export interface OnchainEnclave extends ExpectedEnclave {
  address: PublicKey;
  operator: PublicKey;
  model: string;
  endpoint: string;
  pricePerThousandTokens: number;
}

export interface ProviderInfo {
  address: PublicKey;
  operator: PublicKey;
  name: string;
  url: string;
  registeredAt: number;
  sessionsOpened: number;
  settlements: number;
  lamportsEarned: number;
  lastSettledAt: number;
}

/** Thin typed wrapper over the `ai_cloud` Anchor program. */
export class AiCloudProgram {
  readonly program: AnchorProgram<AiCloud>;

  constructor(readonly provider: AnchorProvider) {
    this.program = new Program<AiCloud>(idl as AiCloud, provider);
  }

  get wallet(): PublicKey {
    return this.provider.wallet.publicKey;
  }

  /** Reads the enclave + measurement and fails unless both are usable. */
  async fetchEnclave(address: PublicKey): Promise<OnchainEnclave> {
    const e = await this.program.account.enclave.fetch(address);
    if (!e.active) throw new Error("enclave is inactive");
    const measurementHex = bytesToHex(Uint8Array.from(e.measurement));
    const m = await this.program.account.measurement.fetch(pdas.measurement(measurementHex));
    if (!m.approved) throw new Error("enclave measurement has been revoked");
    return {
      address,
      operator: e.operator,
      signer: e.signer.toBase58(),
      measurement: measurementHex,
      model: e.model,
      endpoint: e.endpoint,
      pricePerThousandTokens: e.pricePerThousandTokens.toNumber(),
    };
  }

  async fetchProvider(operator: PublicKey): Promise<ProviderInfo | null> {
    const address = pdas.provider(operator);
    const p = await this.program.account.provider.fetchNullable(address);
    return p && toProviderInfo(address, p);
  }

  async fetchSession(address: PublicKey) {
    return this.program.account.session.fetchNullable(address);
  }

  // ── admin ──────────────────────────────────────────────────────────────
  initialize() {
    return this.program.methods.initialize().accountsPartial({ admin: this.wallet }).rpc();
  }

  approveMeasurement(hashHex: string, label: string) {
    return this.program.methods
      .approveMeasurement(Array.from(hexToBytes(hashHex)), label)
      .accountsPartial({ admin: this.wallet })
      .rpc();
  }

  // ── operator ───────────────────────────────────────────────────────────
  registerProvider(name: string, url: string) {
    return this.program.methods.registerProvider(name, url).accountsPartial({ operator: this.wallet }).rpc();
  }

  updateProvider(args: { name?: string; url?: string }) {
    return this.program.methods
      .updateProvider(args.name ?? null, args.url ?? null)
      .accountsPartial({ operator: this.wallet })
      .rpc();
  }

  registerEnclave(args: {
    measurementHex: string;
    signer: PublicKey;
    model: string;
    endpoint: string;
    pricePerThousandTokens: number;
  }) {
    return this.program.methods
      .registerEnclave({
        signer: args.signer,
        model: args.model,
        endpoint: args.endpoint,
        pricePerThousandTokens: new BN(args.pricePerThousandTokens),
      })
      .accountsPartial({
        operator: this.wallet,
        measurement: pdas.measurement(args.measurementHex),
        provider: pdas.provider(this.wallet),
      })
      .rpc();
  }

  /**
   * Claims a receipt's cumulative cost. The transaction carries an
   * Ed25519Program instruction that verifies the enclave's signature, which
   * `settle_usage` reads back and checks.
   */
  settleUsage(receipt: Receipt) {
    const verifyIx = Ed25519Program.createInstructionWithPublicKey({
      publicKey: b58.decode(receipt.signer),
      message: receiptMessage(receipt),
      signature: b58.decode(receipt.signature),
    });
    return this.program.methods
      .settleUsage()
      .accountsPartial({
        operator: this.wallet,
        session: new PublicKey(receipt.session),
        provider: pdas.provider(this.wallet),
      })
      .preInstructions([verifyIx])
      .rpc();
  }

  // ── user ───────────────────────────────────────────────────────────────
  async openSession(enclave: OnchainEnclave, lamports: number, durationSecs: number) {
    const session = pdas.session(this.wallet, enclave.address);
    const sig = await this.program.methods
      .openSession(new BN(lamports), new BN(durationSecs))
      .accountsPartial({
        user: this.wallet,
        enclave: enclave.address,
        measurement: pdas.measurement(enclave.measurement),
        provider: pdas.provider(enclave.operator),
        session,
      })
      .rpc();
    return { session, sig };
  }

  /** Pays the operator any recorded-but-unpaid spend, then refunds the user. */
  async closeSession(session: PublicKey) {
    const s = await this.program.account.session.fetch(session);
    return this.program.methods
      .closeSession()
      .accountsPartial({ authority: this.wallet, user: s.user, operator: s.operator, session })
      .rpc();
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function toProviderInfo(address: PublicKey, p: any): ProviderInfo {
  return {
    address,
    operator: p.operator,
    name: p.name,
    url: p.url,
    registeredAt: p.registeredAt.toNumber(),
    sessionsOpened: p.sessionsOpened.toNumber(),
    settlements: p.settlements.toNumber(),
    lamportsEarned: p.lamportsEarned.toNumber(),
    lastSettledAt: p.lastSettledAt.toNumber(),
  };
}
