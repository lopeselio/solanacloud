import assert from "node:assert/strict";
import { test } from "node:test";
import { ed25519 } from "@noble/curves/ed25519.js";
import type { Paywall } from "@ringstack/paywall";
import type { x402ResourceServer } from "@x402/core/server";
import { encodePaymentSignatureHeader } from "@x402/core/http";
import { newCreditId, parseCredit } from "../../sdk/src/credits.ts";
import { b58 } from "../../sdk/src/crypto.ts";
import { createBilling, lamportsToSol, x402Amount } from "../src/app.ts";

const seed = new Uint8Array(32).fill(9);
const operatorSecret = new Uint8Array([...seed, ...ed25519.getPublicKey(seed)]);
const issuer = b58.encode(operatorSecret.slice(32));
const enclave = b58.encode(new Uint8Array(32).fill(1));
const NET = "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1";

function fakeX402(opts: { valid?: boolean; settle?: boolean } = {}) {
  const calls = { verify: 0, settle: 0 };
  const server = {
    async buildPaymentRequirements(c: { payTo: string; price: { asset: string; amount: string } }) {
      return [{ scheme: "exact", network: NET, payTo: c.payTo, asset: c.price.asset, amount: c.price.amount, maxTimeoutSeconds: 120, extra: {} }];
    },
    async createPaymentRequiredResponse(accepts: unknown[], resource: unknown) {
      return { x402Version: 2, accepts, resource };
    },
    findMatchingRequirements(reqs: { amount: string }[], payload: { accepted: { amount: string } }) {
      return reqs.find((r) => r.amount === payload.accepted.amount);
    },
    async verifyPayment() {
      calls.verify++;
      return opts.valid === false ? { isValid: false, invalidReason: "nope" } : { isValid: true };
    },
    async settlePayment() {
      calls.settle++;
      return opts.settle === false
        ? { success: false, errorReason: "boom", transaction: "", network: NET }
        : { success: true, transaction: "5igTx", network: NET };
    },
  };
  return { server: server as unknown as x402ResourceServer, calls };
}

const payload = (amount: string) =>
  encodePaymentSignatureHeader({ x402Version: 2, accepted: { scheme: "exact", network: NET, amount }, payload: {} } as never);

const post = (body: unknown, headers: Record<string, string> = {}) =>
  new Request("http://billing.test/v1/credits", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });

function billing(x = fakeX402(), ringpay?: Paywall) {
  return createBilling({
    operatorSecret,
    enclaveSigner: enclave,
    x402: { server: x.server, network: NET, asset: "USDC", decimals: 6, perSol: 150_000_000n },
    ringpay,
    now: () => 1_800_000_000_000,
  });
}

test("amount helpers", () => {
  assert.equal(lamportsToSol(1_500_000n), "0.0015");
  assert.equal(lamportsToSol(2_000_000_000n), "2");
  assert.equal(x402Amount(1_000_000n, 150_000_000n), 150_000n); // 0.001 SOL = 0.15 USDC
  assert.equal(x402Amount(1n, 150_000_000n), 1n); // rounds up
});

test("an unpaid request gets a quote for both methods", async () => {
  const ring = { challenge: (resource: string, price: string) => ({ ringpay: `ringpay:x?r=${resource}`, nonce: "n", price, mint: "SOL", expiresAt: "" }) };
  const handle = billing(fakeX402(), ring as unknown as Paywall);
  const credit = newCreditId();
  const res = await handle(post({ credit, lamports: "1000000" }));
  assert.equal(res.status, 402);
  const body = await res.json();
  assert.equal(body.credit, credit);
  assert.equal(body.x402.accepts[0].amount, "150000");
  assert.equal(body.ringpay.price, "0.001");
  assert.ok(res.headers.get("payment-required"));
  assert.match(res.headers.get("ringpay-request")!, new RegExp(`credit ${credit} 1000000`));
});

test("an x402 payment is verified, settled and answered with a signed grant", async () => {
  const x = fakeX402();
  const handle = billing(x);
  const credit = newCreditId();
  const res = await handle(post({ credit, lamports: "1000000" }, { "payment-signature": payload("150000") }));
  assert.equal(res.status, 200);
  const out = await res.json();
  const grant = parseCredit(out.grant, issuer);
  assert.equal(grant.credit, credit);
  assert.equal(grant.enclave, enclave);
  assert.equal(grant.lamports, 1_000_000n);
  assert.equal(grant.expiresAt, 1_800_000_000 + 86_400);
  assert.equal(out.transaction, "5igTx");
  assert.deepEqual(x.calls, { verify: 1, settle: 1 });

  const again = await handle(post({ credit, lamports: "1000000" }, { "payment-signature": payload("150000") }));
  assert.equal(again.status, 409);
});

test("an underpaying or invalid x402 payment is refused without settling", async () => {
  const x = fakeX402();
  const res = await billing(x)(post({ credit: newCreditId(), lamports: "1000000" }, { "payment-signature": payload("1") }));
  assert.equal(res.status, 402);
  assert.match((await res.json()).reason, /does not match/);
  const bad = fakeX402({ valid: false });
  const res2 = await billing(bad)(post({ credit: newCreditId(), lamports: "1000000" }, { "payment-signature": payload("150000") }));
  assert.equal(res2.status, 402);
  assert.equal(bad.calls.settle, 0);
});

test("a failed settlement frees the credit id", async () => {
  const handle = billing(fakeX402({ settle: false }));
  const credit = newCreditId();
  const res = await handle(post({ credit, lamports: "1000000" }, { "payment-signature": payload("150000") }));
  assert.equal(res.status, 402);
  assert.match((await res.json()).reason, /settlement failed: boom/);
  assert.equal((await handle(post({ credit, lamports: "1000000" }))).status, 402); // not 409
});

test("a RingPay payment must be for this credit and amount", async () => {
  const seen: string[] = [];
  const ring = {
    challenge: () => ({}),
    async verify(sig: string, resource: string) {
      seen.push(resource);
      if (sig !== "goodSig") throw new Error("no valid payment to this vendor");
      return { amount: 1_000_000n, nonce: "n" };
    },
  };
  const handle = billing(fakeX402(), ring as unknown as Paywall);
  const credit = newCreditId();
  const bad = await handle(post({ credit, lamports: "1000000" }, { "ringpay-payment": "badSig" }));
  assert.equal(bad.status, 402);
  const ok = await handle(post({ credit, lamports: "1000000" }, { "ringpay-payment": "goodSig" }));
  assert.equal(ok.status, 200);
  const out = await ok.json();
  assert.equal(out.method, "ringpay");
  assert.equal(parseCredit(out.grant, issuer).lamports, 1_000_000n);
  assert.deepEqual(seen, [`credit ${credit} 1000000`, `credit ${credit} 1000000`]);
});

test("bad bodies and amounts are 400", async () => {
  const handle = billing();
  assert.equal((await handle(post({ credit: "xyz", lamports: "1000" }))).status, 400);
  assert.equal((await handle(post({ credit: newCreditId(), lamports: "1" }))).status, 400);
  assert.equal((await handle(post({ credit: newCreditId(), lamports: "99999999999999" }))).status, 400);
});
