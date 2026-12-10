"""Enclave signing key.

Inside a real TEE the key is generated at boot and never leaves enclave
memory; its public half is bound into the attestation report. Persisting it
to disk (ENCLAVE_KEY_PATH) is a dev convenience only.
"""
from __future__ import annotations

from pathlib import Path

import base58
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey


class EnclaveKey:
    def __init__(self, private_key: Ed25519PrivateKey):
        self._sk = private_key
        self.public_bytes = private_key.public_key().public_bytes(
            serialization.Encoding.Raw, serialization.PublicFormat.Raw
        )

    @classmethod
    def load_or_generate(cls, path: str | None) -> "EnclaveKey":
        if path:
            p = Path(path)
            if p.exists():
                return cls(Ed25519PrivateKey.from_private_bytes(p.read_bytes()))
            sk = Ed25519PrivateKey.generate()
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_bytes(
                sk.private_bytes(
                    serialization.Encoding.Raw,
                    serialization.PrivateFormat.Raw,
                    serialization.NoEncryption(),
                )
            )
            p.chmod(0o600)
            return cls(sk)
        return cls(Ed25519PrivateKey.generate())

    @property
    def pubkey_b58(self) -> str:
        """Solana-style base58 pubkey, as stored in Enclave.signer onchain."""
        return base58.b58encode(self.public_bytes).decode()

    def sign(self, message: bytes) -> bytes:
        return self._sk.sign(message)
