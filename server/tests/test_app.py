import base64
import hashlib
import json
import os

import base58
import pytest
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
from fastapi.testclient import TestClient

from ai_cloud_server.app import create_app
from ai_cloud_server.attestation import NO_TLS, report_data_for, stub_quote_message
from ai_cloud_server.tls import generate_tls_identity, spki_sha256
from ai_cloud_server.config import Settings
import struct

from ai_cloud_server.receipts import NO_SESSION, RECEIPT_LEN, Receipt, cost_lamports

SETTINGS = Settings(
    backend="echo",
    vllm_url="",
    model="test-model",
    price_per_1k_tokens=10_000,
    attestation="stub",
    gpu_attestation="none",
    stub_image_id="ai-cloud-server:v0.1.0",
    enclave_key_path=None,
)


SESSION_A = base58.b58encode(bytes(range(32))).decode()
SESSION_B = base58.b58encode(bytes(range(1, 33))).decode()


@pytest.fixture
def client():
    with TestClient(create_app(SETTINGS)) as c:
        yield c


def pubkey(b58: str) -> Ed25519PublicKey:
    return Ed25519PublicKey.from_public_bytes(base58.b58decode(b58))


def test_attestation_binds_signer_and_nonce(client):
    nonce = os.urandom(32)
    r = client.get("/v1/attestation", params={"nonce": nonce.hex()}).json()

    assert r["tee"] == "stub"
    assert r["measurement"] == hashlib.sha256(b"ai-cloud-server:v0.1.0").hexdigest()
    signer = base58.b58decode(r["signer"])
    assert r["tls_spki_sha256"] == NO_TLS.hex()
    assert r["report_data"] == report_data_for(signer, NO_TLS, nonce).hex()

    msg = stub_quote_message(r["tee"], r["measurement"], r["signer"], r["report_data"])
    pubkey(r["signer"]).verify(base64.b64decode(r["quote"]), msg)  # raises if invalid


@pytest.mark.parametrize("nonce", ["zz", "00" * 4, "00" * 65])
def test_attestation_rejects_bad_nonce(client, nonce):
    assert client.get("/v1/attestation", params={"nonce": nonce}).status_code == 400


def test_chat_returns_verifiable_receipt(client):
    body = json.dumps({"messages": [{"role": "user", "content": "hello enclave"}]}).encode()
    res = client.post(
        "/v1/chat/completions",
        content=body,
        headers={"content-type": "application/json", "x-ai-cloud-session": SESSION_A},
    ).json()

    content = res["choices"][0]["message"]["content"]
    assert content == "echo: hello enclave"

    rc = res["ai_cloud_receipt"]
    assert rc["session"] == SESSION_A
    assert rc["request_hash"] == hashlib.sha256(body).hexdigest()
    assert rc["response_hash"] == hashlib.sha256(content.encode()).hexdigest()
    total = rc["prompt_tokens"] + rc["completion_tokens"]
    assert rc["cost"] == cost_lamports(total, 10_000)

    sig = rc.pop("signature")
    receipt = Receipt(**rc)
    msg = receipt.message()
    pubkey(rc["signer"]).verify(base58.b58decode(sig), msg)

    # byte layout the Solana program parses
    assert len(msg) == RECEIPT_LEN
    assert msg[:19] == b"ai-cloud-receipt:v2"
    assert msg[19:51] == base58.b58decode(SESSION_A)
    assert struct.unpack("<Q", msg[139:147])[0] == rc["cumulative_cost"]


def test_receipts_accumulate_per_session(client):
    def call(session):
        return client.post(
            "/v1/chat/completions",
            json={"messages": [{"role": "user", "content": "hi"}]},
            headers={"x-ai-cloud-session": session},
        ).json()["ai_cloud_receipt"]

    a1, a2, b1 = call(SESSION_A), call(SESSION_A), call(SESSION_B)
    assert a2["cumulative_cost"] == a1["cost"] + a2["cost"]
    assert b1["cumulative_cost"] == b1["cost"]
    assert client.get(f"/v1/sessions/{SESSION_A}").json() == a2


def test_no_session_uses_zero_pubkey(client):
    r = client.post("/v1/chat/completions", json={"messages": [{"role": "user", "content": "x"}]})
    assert r.json()["ai_cloud_receipt"]["session"] == NO_SESSION


@pytest.mark.parametrize("session", ["not-base58-0OIl", "abc"])
def test_rejects_invalid_session(client, session):
    r = client.post(
        "/v1/chat/completions",
        json={"messages": [{"role": "user", "content": "x"}]},
        headers={"x-ai-cloud-session": session},
    )
    assert r.status_code == 400


def test_unknown_session_404(client):
    assert client.get(f"/v1/sessions/{SESSION_B}").status_code == 404


def test_streaming_not_supported(client):
    r = client.post("/v1/chat/completions", json={"messages": [], "stream": True})
    assert r.status_code == 501


def test_cost_rounds_up():
    assert cost_lamports(1, 10_000) == 10
    assert cost_lamports(1, 1) == 1
    assert cost_lamports(0, 10_000) == 0


def test_tls_key_is_bound_into_report_data(tmp_path):
    tls = generate_tls_identity(str(tmp_path))
    from cryptography import x509

    cert = x509.load_pem_x509_certificate(open(tls.cert_path, "rb").read())
    assert spki_sha256(cert) == tls.spki_sha256
    assert oct(os.stat(tls.key_path).st_mode & 0o777) == "0o600"

    with TestClient(create_app(SETTINGS, tls_spki_sha256=tls.spki_sha256)) as c:
        nonce = os.urandom(32)
        r = c.get("/v1/attestation", params={"nonce": nonce.hex()}).json()
    assert r["tls_spki_sha256"] == tls.spki_sha256.hex()
    signer = base58.b58decode(r["signer"])
    assert r["report_data"] == report_data_for(signer, tls.spki_sha256, nonce).hex()
    # a report bound to a different TLS key would not match
    assert r["report_data"] != report_data_for(signer, NO_TLS, nonce).hex()
