/**
 * OCSP (RFC 6960) revocation check for one certificate, as NVIDIA's verifier
 * does it: a SHA-384 CertID, a fresh nonce, and a response signed either by
 * the issuer itself or by a responder certificate the issuer signed for
 * OCSP signing.
 */
import { X509Certificate, createHash, randomBytes, verify as cryptoVerify } from "node:crypto";
import { certParts, children, encode, generalizedTime, octets, oid, oidString, readTlv, seq, type Tlv } from "./der.ts";

export class OcspError extends Error {}

const SHA384 = "2.16.840.1.101.3.4.2.2";
const NONCE = "1.3.6.1.5.5.7.48.1.2";
const BASIC = "1.3.6.1.5.5.7.48.1.1";
const OCSP_SIGNING = "1.3.6.1.5.5.7.3.9";
const SIG_HASH: Record<string, string> = {
  "1.2.840.10045.4.3.2": "sha256",
  "1.2.840.10045.4.3.3": "sha384",
  "1.2.840.10045.4.3.4": "sha512",
  "1.2.840.113549.1.1.11": "sha256",
  "1.2.840.113549.1.1.12": "sha384",
  "1.2.840.113549.1.1.13": "sha512",
};
const STATUS = ["successful", "malformedRequest", "internalError", "tryLater", "", "sigRequired", "unauthorized"];
/** How far a responder's clock may run ahead of ours. */
const SKEW_MS = 5 * 60_000;

export type OcspFetch = (
  url: string,
  init: { method: "POST"; headers: Record<string, string>; body: Uint8Array },
) => Promise<{ ok: boolean; status: number; arrayBuffer(): Promise<ArrayBuffer> }>;

export interface OcspOptions {
  /** Responder URL; defaults to the one in the certificate's AIA extension. */
  url?: string;
  fetch?: OcspFetch;
  now?: Date;
  /** Fixed nonce (tests); otherwise 32 random bytes. */
  nonce?: Buffer;
}

export interface OcspResult {
  status: "good";
  thisUpdate: Date;
  nextUpdate?: Date;
}

function certId(cert: X509Certificate, issuer: X509Certificate): Buffer {
  const c = certParts(cert.raw);
  const i = certParts(issuer.raw);
  if (!c.issuer.equals(i.subject)) throw new OcspError("issuer certificate does not match");
  const h = (b: Buffer) => createHash("sha384").update(b).digest();
  return seq(
    seq(oid(SHA384), Buffer.from([0x05, 0x00])),
    octets(h(i.subject)),
    octets(h(i.publicKeyBits)),
    encode(0x02, c.serial),
  );
}

export function buildOcspRequest(cert: X509Certificate, issuer: X509Certificate, nonce: Buffer): Buffer {
  const ext = seq(seq(oid(NONCE), octets(octets(nonce))));
  return seq(seq(seq(seq(certId(cert, issuer))), encode(0xa2, ext)));
}

function ocspUrl(cert: X509Certificate): string {
  const m = (cert.infoAccess ?? "").match(/OCSP - URI:(\S+)/);
  if (!m) throw new OcspError("certificate names no OCSP responder");
  return m[1];
}

const NONE = Buffer.alloc(0);
const explicit = (t: Tlv | undefined, tag: number) => (t && t.tag === tag ? children(t)[0] : undefined);

/** Checks a DER OCSP response for `cert`; throws unless it says the certificate is good. */
export function checkOcspResponse(
  der: Buffer,
  cert: X509Certificate,
  issuer: X509Certificate,
  nonce: Buffer,
  now = new Date(),
): OcspResult {
  const top = children(readTlv(der));
  const status = top[0].value[0];
  if (top[0].tag !== 0x0a || status !== 0) {
    throw new OcspError(`OCSP responder answered ${STATUS[status] || status}`);
  }
  const responseBytes = explicit(top[1], 0xa0);
  if (!responseBytes) throw new OcspError("OCSP response carries no responseBytes");
  const rb = children(responseBytes);
  if (oidString(rb[0]) !== BASIC) throw new OcspError("not a basic OCSP response");
  const basic = children(readTlv(rb[1].value));
  const [tbs, sigAlg, sigBits] = basic;
  const hash = SIG_HASH[oidString(children(sigAlg)[0])];
  if (!hash) throw new OcspError("unsupported OCSP signature algorithm");
  const signature = sigBits.value.subarray(1);

  // The signer is the issuer, or a responder certificate the issuer signed for OCSP.
  const certs = children(explicit(basic[3], 0xa0) ?? NONE).map((c) => new X509Certificate(c.raw));
  const signer = [issuer, ...certs].find((c) => cryptoVerify(hash, tbs.raw, c.publicKey, signature));
  if (!signer) throw new OcspError("OCSP response signature invalid");
  if (signer !== issuer) {
    if (!signer.verify(issuer.publicKey)) throw new OcspError("OCSP responder not authorized by the issuer");
    if (!(signer.keyUsage ?? []).includes(OCSP_SIGNING)) throw new OcspError("OCSP responder lacks OCSP signing");
    if (now < new Date(signer.validFrom) || now > new Date(signer.validTo)) {
      throw new OcspError("OCSP responder certificate expired");
    }
  }

  const t = children(tbs);
  let k = t[0].tag === 0xa0 ? 1 : 0; // version
  k += 2; // responderID, producedAt
  const responses = children(t[k]);
  const exts = explicit(t[k + 1], 0xa1);
  const echoed = children(exts ?? NONE)
    .map((e) => children(e))
    .find((e) => oidString(e[0]) === NONCE);
  // extnValue wraps the nonce in an OCTET STRING (RFC 8954); some responders send it bare.
  const extnValue = echoed?.[echoed.length - 1].value;
  let echoedNonce = extnValue;
  if (extnValue && extnValue[0] === 0x04) {
    try {
      const inner = readTlv(extnValue);
      if (inner.raw.length === extnValue.length) echoedNonce = inner.value;
    } catch {
      // bare nonce
    }
  }
  if (!echoedNonce || !echoedNonce.equals(nonce)) throw new OcspError("OCSP response does not echo our nonce");

  const id = certId(cert, issuer);
  const single = responses.map((r) => children(r)).find((r) => r[0].raw.equals(id));
  if (!single) throw new OcspError("OCSP response is not about this certificate");
  const [, certStatus, thisUpdateT, ...rest] = single;
  if (certStatus.tag === 0xa1) throw new OcspError(`${cert.subject.split("\n").pop()} is revoked`);
  if (certStatus.tag !== 0x80) throw new OcspError("OCSP responder does not know this certificate");
  const thisUpdate = generalizedTime(thisUpdateT);
  const nu = explicit(rest.find((r) => r.tag === 0xa0), 0xa0);
  const nextUpdate = nu ? generalizedTime(nu) : undefined;
  if (thisUpdate.getTime() > now.getTime() + SKEW_MS) throw new OcspError("OCSP response is from the future");
  if (nextUpdate && nextUpdate < now) throw new OcspError("OCSP response is stale");
  return { status: "good", thisUpdate, nextUpdate };
}

/** Asks the certificate's OCSP responder whether it is revoked. */
export async function checkOcsp(cert: X509Certificate, issuer: X509Certificate, opts: OcspOptions = {}): Promise<OcspResult> {
  const nonce = opts.nonce ?? randomBytes(32);
  const fetchFn = opts.fetch ?? (globalThis.fetch as unknown as OcspFetch);
  const post = () =>
    fetchFn(opts.url ?? ocspUrl(cert), {
      method: "POST",
      headers: { "content-type": "application/ocsp-request", accept: "application/ocsp-response" },
      body: buildOcspRequest(cert, issuer, nonce),
    });
  // One retry for network errors only; a responder's verdict is never retried.
  const res = await post().catch(async () => {
    await new Promise((r) => setTimeout(r, 500));
    return post();
  });
  if (!res.ok) throw new OcspError(`OCSP responder returned HTTP ${res.status}`);
  return checkOcspResponse(Buffer.from(await res.arrayBuffer()), cert, issuer, nonce, opts.now);
}
