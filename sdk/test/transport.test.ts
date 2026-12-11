import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash, X509Certificate } from "node:crypto";
import type { AddressInfo } from "node:net";
import { createServer as createHttpServer } from "node:http";
import { fetchUnverifiedJson, PinnedTransport, TlsPinError } from "../src/transport.ts";

describe("PinnedTransport", () => {
  let server: Server;
  let url: string;
  let spki: string;

  before(async () => {
    const dir = mkdtempSync(join(tmpdir(), "pin-"));
    execFileSync("openssl", [
      "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes",
      "-keyout", join(dir, "key.pem"), "-out", join(dir, "cert.pem"),
      "-days", "1", "-subj", "/CN=test",
    ], { stdio: "ignore" });
    const cert = readFileSync(join(dir, "cert.pem"));
    spki = createHash("sha256")
      .update(new X509Certificate(cert).publicKey.export({ type: "spki", format: "der" }))
      .digest("hex");
    server = createServer({ key: readFileSync(join(dir, "key.pem")), cert }, (_q, s) => {
      s.setHeader("connection", "close"); // force a fresh handshake per request
      s.end("ok");
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    url = `https://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  });
  after(() => server.close());

  it("records the server key in observe mode", async () => {
    const t = new PinnedTransport();
    assert.equal(await (await t.fetch(url)).text(), "ok");
    assert.equal(t.observed, spki);
    await t.close();
  });

  it("connects when the key matches the pin", async () => {
    const t = new PinnedTransport(spki);
    assert.equal((await t.fetch(url)).status, 200);
    await t.close();
  });

  it("keeps checking the key on new connections (no TLS session resumption)", async () => {
    const t = new PinnedTransport(spki);
    for (let i = 0; i < 3; i++) assert.equal((await t.fetch(url)).status, 200);
    await t.close();
  });

  it("refuses a server whose key is not the attested one", async () => {
    const t = new PinnedTransport("00".repeat(32));
    await assert.rejects(t.fetch(url), (e: any) => e.cause instanceof TlsPinError || e instanceof TlsPinError);
    await t.close();
  });
});

describe("fetchUnverifiedJson", () => {
  it("reads a plain-HTTP development gateway", async () => {
    const srv = createHttpServer((_req, res) => {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ tee: "stub" }));
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    const { port } = srv.address() as AddressInfo;
    try {
      assert.deepEqual(await fetchUnverifiedJson(`http://127.0.0.1:${port}/`), { tee: "stub" });
    } finally {
      srv.close();
    }
  });
});
