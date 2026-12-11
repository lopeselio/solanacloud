/** Minimal reader for X.509 extension values (Node's X509Certificate doesn't expose arbitrary ones). */
import type { X509Certificate } from "node:crypto";

export function encodeOid(oid: string): Buffer {
  const parts = oid.split(".").map(Number);
  const body = [40 * parts[0] + parts[1]];
  for (const n of parts.slice(2)) {
    const bytes = [n & 0x7f];
    for (let v = Math.floor(n / 128); v > 0; v = Math.floor(v / 128)) bytes.unshift((v & 0x7f) | 0x80);
    body.push(...bytes);
  }
  return Buffer.from([0x06, body.length, ...body]);
}

export function derLen(b: Buffer, at: number): { len: number; hdr: number } {
  if (b[at] < 0x80) return { len: b[at], hdr: 1 };
  const n = b[at] & 0x7f;
  return { len: b.readUIntBE(at + 1, n), hdr: 1 + n };
}

/**
 * The raw OCTET STRING contents of the extension with `oid`, or null. Finds
 * the OID followed by an optional `critical` BOOLEAN and an OCTET STRING, so
 * an OID that is a prefix of another (".3.1" vs ".3.10") can't match by accident.
 */
export function extensionValue(cert: X509Certificate, oid: string): Buffer | null {
  const der = cert.raw;
  const enc = encodeOid(oid);
  for (let at = der.indexOf(enc); at >= 0; at = der.indexOf(enc, at + 1)) {
    let p = at + enc.length;
    if (der[p] === 0x01) p += 3;
    if (der[p] !== 0x04) continue;
    const { len, hdr } = derLen(der, p + 1);
    return der.subarray(p + 1 + hdr, p + 1 + hdr + len);
  }
  return null;
}

/** An extension whose value is a DER INTEGER (AMD's SPL extensions). */
export function extensionInteger(cert: X509Certificate, oid: string): number | null {
  const v = extensionValue(cert, oid);
  if (!v || v[0] !== 0x02) return null;
  const { len, hdr } = derLen(v, 1);
  return v.subarray(1 + hdr, 1 + hdr + len).reduce((acc, b) => acc * 256 + b, 0);
}
