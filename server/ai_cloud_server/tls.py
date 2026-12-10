"""TLS identity generated inside the enclave.

The private key is created at startup and written only to a private tmpfs
directory, which lives in encrypted guest memory on a confidential VM. Clients
do not trust the certificate through a CA. They pin it, because its SPKI hash
is bound into the hardware attestation's report_data.
"""
from __future__ import annotations

import datetime as dt
import hashlib
import os
import tempfile
from dataclasses import dataclass
from pathlib import Path

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import NameOID


@dataclass(frozen=True)
class TlsIdentity:
    cert_path: str
    key_path: str
    spki_sha256: bytes


def spki_sha256(cert: x509.Certificate) -> bytes:
    spki = cert.public_key().public_bytes(
        serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo
    )
    return hashlib.sha256(spki).digest()


def generate_tls_identity(directory: str | None = None) -> TlsIdentity:
    d = Path(directory or tempfile.mkdtemp(prefix="ai-cloud-tls-", dir=_tmpfs()))
    d.mkdir(parents=True, exist_ok=True)
    os.chmod(d, 0o700)

    key = ec.generate_private_key(ec.SECP256R1())
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "ai-cloud-enclave")])
    now = dt.datetime.now(dt.timezone.utc)
    cert = (
        x509.CertificateBuilder()
        .subject_name(name)
        .issuer_name(name)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - dt.timedelta(minutes=5))
        .not_valid_after(now + dt.timedelta(days=30))
        .sign(key, hashes.SHA256())
    )

    key_path, cert_path = d / "key.pem", d / "cert.pem"
    key_path.write_bytes(
        key.private_bytes(
            serialization.Encoding.PEM,
            serialization.PrivateFormat.PKCS8,
            serialization.NoEncryption(),
        )
    )
    os.chmod(key_path, 0o600)
    cert_path.write_bytes(cert.public_bytes(serialization.Encoding.PEM))
    return TlsIdentity(str(cert_path), str(key_path), spki_sha256(cert))


def _tmpfs() -> str | None:
    return "/run" if os.access("/run", os.W_OK) else None
