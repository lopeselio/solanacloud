import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Keypair } from "@solana/web3.js";
import { connectBest, rankOfferings, type Offering } from "../src/marketplace.ts";
import type { AiCloudProgram } from "../src/program.ts";

function offer(name: string, price: number, earned: number): Offering {
  const operator = Keypair.generate().publicKey;
  return {
    enclave: {
      address: Keypair.generate().publicKey,
      operator,
      signer: Keypair.generate().publicKey.toBase58(),
      measurement: "00".repeat(32),
      model: "m",
      endpoint: `https://${name}.example:8080`,
      pricePerThousandTokens: price,
    },
    provider: {
      address: Keypair.generate().publicKey,
      operator,
      name,
      url: "",
      registeredAt: 1,
      sessionsOpened: 0,
      settlements: 0,
      lamportsEarned: earned,
      lastSettledAt: 0,
    },
  };
}

const names = (os: Offering[]) => os.map((o) => o.provider.name);

describe("marketplace ranking", () => {
  const a = offer("cheap-new", 5_000, 0);
  const b = offer("cheap-proven", 5_000, 9_000);
  const c = offer("pricey-proven", 20_000, 50_000);

  it("ranks by price, breaking ties by verified earnings", () => {
    assert.deepEqual(names(rankOfferings([c, a, b], "price")), ["cheap-proven", "cheap-new", "pricey-proven"]);
  });

  it("ranks by reputation, breaking ties by price", () => {
    assert.deepEqual(names(rankOfferings([a, b, c], "reputation")), ["pricey-proven", "cheap-proven", "cheap-new"]);
  });

  it("does not mutate its input", () => {
    const input = [c, a, b];
    rankOfferings(input);
    assert.deepEqual(names(input), ["pricey-proven", "cheap-new", "cheap-proven"]);
  });
});

describe("marketplace routing", () => {
  it("skips every enclave that fails and explains why", async () => {
    const program = {
      fetchEnclave: async () => {
        throw new Error("enclave measurement has been revoked");
      },
    } as unknown as AiCloudProgram;
    await assert.rejects(
      connectBest(program, [offer("one", 1, 0), offer("two", 2, 0)]),
      /no listed enclave passed attestation \(one: enclave measurement has been revoked; two: .*revoked\)/,
    );
  });

  it("fails clearly when nothing is listed", async () => {
    await assert.rejects(connectBest({} as AiCloudProgram, []), /no listed enclave passed attestation$/);
  });
});
