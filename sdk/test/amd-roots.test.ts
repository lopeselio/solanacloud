import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { X509Certificate } from "node:crypto";
import { AMD_ARKS } from "../src/amd-roots.ts";

describe("pinned AMD roots", () => {
  for (const [name, root] of Object.entries(AMD_ARKS)) {
    it(`${name} ARK is self-signed and matches its pin`, () => {
      const c = new X509Certificate(root.pem);
      assert.equal(c.fingerprint256.replace(/:/g, "").toLowerCase(), root.sha256);
      assert.ok(c.verify(c.publicKey));
      assert.match(c.subject, new RegExp(`CN=ARK-${name}`));
    });
  }

  it("Genoa ARK signs the Genoa ASK served by AMD KDS", () => {
    const ask = new X509Certificate(readFileSync(new URL("./fixtures/amd-genoa-ask.pem", import.meta.url)));
    assert.ok(ask.verify(new X509Certificate(AMD_ARKS.Genoa.pem).publicKey));
    assert.ok(!ask.verify(new X509Certificate(AMD_ARKS.Milan.pem).publicKey));
  });
});
