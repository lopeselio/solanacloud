import assert from "node:assert/strict";
import { test } from "node:test";
import { ed25519 } from "@noble/curves/ed25519.js";
import {
  CREDIT_LEN,
  CreditError,
  type CreditPayer,
  buyCredits,
  encodeCredit,
  newCreditId,
  parseCredit,
  signCredit,
} from "../src/credits.ts";
import { b58 } from "../src/crypto.ts";

const seed = new Uint8Array(32).fill(3);
const issuer = b58.encode(ed25519.getPublicKey(seed));
const enclave = b58.encode(new Uint8Array(32).fill(5));
const fields = { credit: newCreditId(), enclave, lamports: 123_456n, expiresAt: 1_900_000_000 };

test("grant layout matches the gateway's 98-byte message", () => {
  const msg = encodeCredit(fields);
  assert.equal(msg.length, CREDIT_LEN);
  assert.equal(Buffer.from(msg.subarray(0, 18)).toString(), "ai-cloud-credit:v1");
  assert.equal(Buffer.from(msg).readBigUInt64LE(82), 123_456n);
  assert.equal(Buffer.from(msg).readBigInt64LE(90), 1_900_000_000n);
});

test("sign and parse round-trip, with issuer check", () => {
  const g = signCredit(fields, seed);
  const p = parseCredit(g.header, issuer);
  assert.deepEqual({ ...p, signature: undefined, header: undefined }, { ...fields, signature: undefined, header: undefined });
});

test("a tampered amount or another issuer is refused", () => {
  const raw = Buffer.from(signCredit(fields, seed).header, "base64");
  raw[82] ^= 0xff;
  assert.throws(() => parseCredit(raw.toString("base64"), issuer), CreditError);
  const other = signCredit(fields, new Uint8Array(32).fill(4));
  assert.throws(() => parseCredit(other.header, issuer), /not signed by the issuer/);
});

test("buyCredits: quote, pay, grant", async () => {
  const calls: Record<string, string>[] = [];
  const fetchMock = (async (_url: string, init: RequestInit) => {
    const headers = init.headers as Record<string, string>;
    const body = JSON.parse(init.body as string);
    calls.push(headers);
    if (!headers["payment-signature"]) {
      return new Response(JSON.stringify({ error: "payment_required", credit: body.credit, lamports: body.lamports, x402: {} }), { status: 402 });
    }
    const g = signCredit({ credit: body.credit, enclave, lamports: BigInt(body.lamports), expiresAt: 1_900_000_000 }, seed);
    return new Response(JSON.stringify({ grant: g.header, transaction: "sig" }), { status: 200 });
  }) as typeof fetch;
  const payer: CreditPayer = { method: "x402", pay: async () => ({ "payment-signature": "paid" }) };

  const out = await buyCredits("https://billing.test", { lamports: 5000n }, payer, { issuer, fetch: fetchMock });
  assert.equal(out.grant.lamports, 5000n);
  assert.equal(out.transaction, "sig");
  assert.equal(calls.length, 2);
});

test("buyCredits refuses a grant for a different amount", async () => {
  const fetchMock = (async (_url: string, init: RequestInit) => {
    const headers = init.headers as Record<string, string>;
    const body = JSON.parse(init.body as string);
    if (!headers["payment-signature"]) {
      return new Response(JSON.stringify({ error: "payment_required", credit: body.credit, lamports: body.lamports }), { status: 402 });
    }
    const g = signCredit({ credit: body.credit, enclave, lamports: 1n, expiresAt: 1_900_000_000 }, seed);
    return new Response(JSON.stringify({ grant: g.header }), { status: 200 });
  }) as typeof fetch;
  const payer: CreditPayer = { method: "x402", pay: async () => ({ "payment-signature": "paid" }) };
  await assert.rejects(buyCredits("https://b", { lamports: 5000n }, payer, { fetch: fetchMock }), /does not match/);
});
