import { ed25519 } from "@noble/curves/ed25519.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, concatBytes, hexToBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import bs58 from "bs58";

export { bytesToHex, hexToBytes, utf8ToBytes };

export const sha256Hex = (data: Uint8Array | string): string =>
  bytesToHex(sha256(typeof data === "string" ? utf8ToBytes(data) : data));

export const reportDataFor = (signer: Uint8Array, nonce: Uint8Array): string =>
  bytesToHex(sha256(concatBytes(signer, nonce)));

export const verifyEd25519 = (sig: Uint8Array, msg: Uint8Array, pubkey: Uint8Array): boolean => {
  try {
    return ed25519.verify(sig, msg, pubkey);
  } catch {
    return false;
  }
};

export const b58: { encode(b: Uint8Array): string; decode(s: string): Uint8Array } = bs58;
