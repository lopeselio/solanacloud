import base64
import dataclasses
import json
import os
import struct
import time

import base58
import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from fastapi.testclient import TestClient

from ai_cloud_server.app import create_app
from ai_cloud_server.credits import CREDIT_DOMAIN, CREDIT_LEN, InvalidCredit, parse_issuers, verify_grant

from test_app import SETTINGS

ISSUER = Ed25519PrivateKey.generate()
OTHER = Ed25519PrivateKey.generate()


def b58pub(sk: Ed25519PrivateKey) -> str:
    raw = sk.public_key().public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)
    return base58.b58encode(raw).decode()


def grant(enclave: bytes, lamports: int, credit: bytes | None = None, expires: int | None = None, sk=ISSUER) -> str:
    credit = credit or os.urandom(32)
    expires = expires if expires is not None else int(time.time()) + 3600
    msg = CREDIT_DOMAIN + credit + enclave + struct.pack("<Qq", lamports, expires)
    assert len(msg) == CREDIT_LEN
    return base64.b64encode(msg + sk.sign(msg)).decode()


@pytest.fixture
def client():
    settings = dataclasses.replace(SETTINGS, credit_issuers=b58pub(ISSUER))
    with TestClient(create_app(settings)) as c:
        yield c


def enclave_key(client) -> bytes:
    return client.app.state.key.public_bytes


def chat(client, text: str, headers: dict):
    body = json.dumps({"messages": [{"role": "user", "content": text}]})
    return client.post("/v1/chat/completions", content=body, headers={"content-type": "application/json", **headers})


def test_verify_grant_roundtrip():
    enclave, credit = os.urandom(32), os.urandom(32)
    g = verify_grant(grant(enclave, 5000, credit), parse_issuers(b58pub(ISSUER)), enclave)
    assert g.credit == base58.b58encode(credit).decode()
    assert g.lamports == 5000 and g.issuer == b58pub(ISSUER)


@pytest.mark.parametrize(
    "make, reason",
    [
        (lambda e: grant(e, 1, sk=OTHER), "accepted issuer"),
        (lambda e: grant(os.urandom(32), 1), "another enclave"),
        (lambda e: grant(e, 1, expires=int(time.time()) - 1), "expired"),
        (lambda e: "not base64!", "base64"),
        (lambda e: base64.b64encode(b"x" * 10).decode(), "wrong length"),
    ],
)
def test_verify_grant_rejects(make, reason):
    enclave = os.urandom(32)
    with pytest.raises(InvalidCredit, match=reason):
        verify_grant(make(enclave), parse_issuers(b58pub(ISSUER)), enclave)


def test_tampered_amount_is_rejected():
    enclave = os.urandom(32)
    raw = bytearray(base64.b64decode(grant(enclave, 1)))
    raw[len(CREDIT_DOMAIN) + 64] = 0xFF  # raise the lamports
    with pytest.raises(InvalidCredit, match="accepted issuer"):
        verify_grant(base64.b64encode(bytes(raw)).decode(), parse_issuers(b58pub(ISSUER)), enclave)


def test_credit_bills_under_its_id_until_used_up(client):
    credit = os.urandom(32)
    header = {"x-ai-cloud-credit": grant(enclave_key(client), 1, credit)}  # one lamport: one request
    first = chat(client, "hello", header)
    assert first.status_code == 200
    rc = first.json()["ai_cloud_receipt"]
    assert rc["session"] == base58.b58encode(credit).decode()
    assert rc["cumulative_cost"] >= 1

    second = chat(client, "again", header)
    assert second.status_code == 402
    assert "used up" in second.json()["detail"]


def test_credit_from_unknown_issuer_is_402(client):
    res = chat(client, "hi", {"x-ai-cloud-credit": grant(enclave_key(client), 10_000, sk=OTHER)})
    assert res.status_code == 402


def test_session_header_must_match_credit(client):
    credit = os.urandom(32)
    other = base58.b58encode(os.urandom(32)).decode()
    res = chat(client, "hi", {"x-ai-cloud-credit": grant(enclave_key(client), 10_000, credit), "x-ai-cloud-session": other})
    assert res.status_code == 400


def test_gateway_without_issuers_refuses_credits():
    with TestClient(create_app(SETTINGS)) as c:
        res = chat(c, "hi", {"x-ai-cloud-credit": grant(c.app.state.key.public_bytes, 10_000)})
        assert res.status_code == 400
