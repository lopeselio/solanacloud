"""Prepaid credit grants.

A billing service (run by the operator, outside the enclave) sells credits
for x402 or RingPay payments and signs a grant. The client sends the grant
with each request in the `X-AI-Cloud-Credit` header, and the gateway bills
the request against it. The signed message is a fixed 98-byte layout:

    "ai-cloud-credit:v1" (18) | credit id (32) | enclave signer (32) |
    lamports u64 LE | expires_at i64 LE (unix seconds)

The header carries base64(message || ed25519 signature). The credit id is a
fresh random 32 bytes chosen by the client; receipts use it as their session,
so a credit's spend accumulates like a session's and stays in the enclave.
Only grants signed by a configured issuer, for this enclave, are accepted.
"""
from __future__ import annotations

import base64
import binascii
import struct
import time
from dataclasses import dataclass

import base58
from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey

CREDIT_DOMAIN = b"ai-cloud-credit:v1"
CREDIT_LEN = 98
SIGNATURE_LEN = 64


class InvalidCredit(ValueError):
    pass


@dataclass(frozen=True)
class CreditGrant:
    credit: str  # base58, used as the receipt session
    enclave: bytes
    lamports: int
    expires_at: int
    issuer: str


def parse_issuers(value: str) -> dict[str, Ed25519PublicKey]:
    issuers = {}
    for item in filter(None, (s.strip() for s in value.split(","))):
        raw = base58.b58decode(item)
        if len(raw) != 32:
            raise ValueError(f"credit issuer {item} is not a 32-byte pubkey")
        issuers[item] = Ed25519PublicKey.from_public_bytes(raw)
    return issuers


def verify_grant(
    header: str,
    issuers: dict[str, Ed25519PublicKey],
    enclave: bytes,
    now: float | None = None,
) -> CreditGrant:
    try:
        raw = base64.b64decode(header.strip(), validate=True)
    except (binascii.Error, ValueError) as e:
        raise InvalidCredit("credit grant must be base64") from e
    if len(raw) != CREDIT_LEN + SIGNATURE_LEN:
        raise InvalidCredit("credit grant has the wrong length")
    msg, sig = raw[:CREDIT_LEN], raw[CREDIT_LEN:]
    if not msg.startswith(CREDIT_DOMAIN):
        raise InvalidCredit("not a credit grant")

    for name, key in issuers.items():
        try:
            key.verify(sig, msg)
            issuer = name
            break
        except InvalidSignature:
            continue
    else:
        raise InvalidCredit("credit grant is not signed by an accepted issuer")

    off = len(CREDIT_DOMAIN)
    credit, grant_enclave = msg[off : off + 32], msg[off + 32 : off + 64]
    lamports, expires_at = struct.unpack("<Qq", msg[off + 64 :])
    if grant_enclave != enclave:
        raise InvalidCredit("credit grant is for another enclave")
    if expires_at <= (time.time() if now is None else now):
        raise InvalidCredit("credit grant has expired")
    return CreditGrant(
        credit=base58.b58encode(credit).decode(),
        enclave=grant_enclave,
        lamports=lamports,
        expires_at=expires_at,
        issuer=issuer,
    )
