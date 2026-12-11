/** Just enough DER to build OCSP requests and read OCSP responses and certificates. */

export interface Tlv {
  tag: number;
  /** whole element, header included */
  raw: Buffer;
  /** contents only */
  value: Buffer;
}

export class DerError extends Error {}

export function readTlv(b: Buffer, at = 0): Tlv {
  if (at + 2 > b.length) throw new DerError("truncated DER");
  const tag = b[at];
  if ((tag & 0x1f) === 0x1f) throw new DerError("multi-byte DER tags are not supported");
  let len = b[at + 1];
  let hdr = 2;
  if (len & 0x80) {
    const n = len & 0x7f;
    if (n === 0 || n > 4) throw new DerError("bad DER length");
    len = b.readUIntBE(at + 2, n);
    hdr += n;
  }
  if (at + hdr + len > b.length) throw new DerError("truncated DER");
  return { tag, raw: b.subarray(at, at + hdr + len), value: b.subarray(at + hdr, at + hdr + len) };
}

/** The elements inside a constructed value. */
export function children(t: Tlv | Buffer): Tlv[] {
  const v = Buffer.isBuffer(t) ? t : t.value;
  const out: Tlv[] = [];
  for (let at = 0; at < v.length; ) {
    const c = readTlv(v, at);
    out.push(c);
    at += c.raw.length;
  }
  return out;
}

export function encode(tag: number, ...parts: Buffer[]): Buffer {
  const body = Buffer.concat(parts);
  const n = body.length;
  let len: Buffer;
  if (n < 0x80) len = Buffer.from([n]);
  else {
    const bytes: number[] = [];
    for (let v = n; v > 0; v = Math.floor(v / 256)) bytes.unshift(v & 0xff);
    len = Buffer.from([0x80 | bytes.length, ...bytes]);
  }
  return Buffer.concat([Buffer.from([tag]), len, body]);
}

export const seq = (...parts: Buffer[]) => encode(0x30, ...parts);
export const octets = (b: Buffer) => encode(0x04, b);

export function oid(dotted: string): Buffer {
  const p = dotted.split(".").map(Number);
  const body = [40 * p[0] + p[1]];
  for (const n of p.slice(2)) {
    const bytes = [n & 0x7f];
    for (let v = Math.floor(n / 128); v > 0; v = Math.floor(v / 128)) bytes.unshift((v & 0x7f) | 0x80);
    body.push(...bytes);
  }
  return encode(0x06, Buffer.from(body));
}

export function oidString(t: Tlv): string {
  if (t.tag !== 0x06) throw new DerError("expected an OID");
  const b = t.value;
  const parts = [Math.floor(b[0] / 40), b[0] % 40];
  for (let i = 1, v = 0; i < b.length; i++) {
    v = v * 128 + (b[i] & 0x7f);
    if (!(b[i] & 0x80)) {
      parts.push(v);
      v = 0;
    }
  }
  return parts.join(".");
}

/** GeneralizedTime YYYYMMDDHHMMSS[.fff]Z */
export function generalizedTime(t: Tlv): Date {
  if (t.tag !== 0x18) throw new DerError("expected GeneralizedTime");
  const m = t.value.toString("latin1").match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(?:\.\d+)?Z$/);
  if (!m) throw new DerError("bad GeneralizedTime");
  return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]));
}

/** Issuer name, subject name, serial and public-key bits of a certificate. */
export function certParts(der: Buffer): { serial: Buffer; issuer: Buffer; subject: Buffer; publicKeyBits: Buffer } {
  const tbs = children(children(readTlv(der))[0]);
  const i = tbs[0].tag === 0xa0 ? 1 : 0; // optional [0] version
  const spki = children(tbs[i + 5]);
  if (spki[1].tag !== 0x03) throw new DerError("bad SubjectPublicKeyInfo");
  return {
    serial: tbs[i].value,
    issuer: tbs[i + 2].raw,
    subject: tbs[i + 4].raw,
    publicKeyBits: spki[1].value.subarray(1), // drop the unused-bits byte
  };
}
