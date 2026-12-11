"""Attestation providers.

Every provider returns a report that binds the enclave's receipt-signing key
and its TLS key to a client-supplied nonce:

    report_data = sha256(signer_pubkey (32) || sha256(tls_spki) (32) || nonce)

A client that verifies the quote then knows three things. The report is
fresh. Receipts are signed by code running in the attested image. And the TLS
connection terminates inside that image. Without TLS, the middle field is 32
zero bytes.
"""
from __future__ import annotations

import base64
import hashlib
import os
import tempfile
from abc import ABC, abstractmethod
from pathlib import Path

from .keys import EnclaveKey

ATTEST_DOMAIN = "ai-cloud-attest:v1"


NO_TLS = b"\0" * 32


def report_data_for(signer: bytes, tls_spki_sha256: bytes, nonce: bytes) -> bytes:
    assert len(signer) == 32 and len(tls_spki_sha256) == 32
    return hashlib.sha256(signer + tls_spki_sha256 + nonce).digest()


def stub_quote_message(tee: str, measurement: str, signer: str, report_data: str) -> bytes:
    """Message the stub provider signs. The nonce is bound through report_data."""
    return "|".join([ATTEST_DOMAIN, tee, measurement, signer, report_data]).encode()


class AttestationProvider(ABC):
    tee: str

    def __init__(self, key: EnclaveKey):
        self.key = key
        #: sha256 of the TLS certificate's SubjectPublicKeyInfo (set by the launcher)
        self.tls_spki_sha256: bytes = NO_TLS

    def report_data(self, nonce: bytes) -> bytes:
        return report_data_for(self.key.public_bytes, self.tls_spki_sha256, nonce)

    @abstractmethod
    def measurement(self) -> bytes:
        """32-byte measurement hash, as registered onchain in Measurement.hash."""

    @abstractmethod
    def quote(self, report_data: bytes) -> bytes:
        """Raw hardware quote over report_data."""

    def report(self, nonce: bytes) -> dict:
        rd = self.report_data(nonce)
        measurement = self.measurement().hex()
        return {
            "version": 2,
            "tee": self.tee,
            "measurement": measurement,
            "signer": self.key.pubkey_b58,
            "tls_spki_sha256": self.tls_spki_sha256.hex(),
            "nonce": nonce.hex(),
            "report_data": rd.hex(),
            "quote": base64.b64encode(self.quote(rd)).decode(),
        }


class StubAttestation(AttestationProvider):
    """Development-only provider: the 'quote' is self-signed by the enclave key.

    It has the same shape as a real report, so the SDK and onchain flows can
    be built now, but it proves nothing about the hardware.
    """

    tee = "stub"

    def __init__(self, key: EnclaveKey, image_id: str):
        super().__init__(key)
        self._measurement = hashlib.sha256(image_id.encode()).digest()

    def measurement(self) -> bytes:
        return self._measurement

    def quote(self, report_data: bytes) -> bytes:
        msg = stub_quote_message(
            self.tee,
            self._measurement.hex(),
            self.key.pubkey_b58,
            report_data.hex(),
        )
        return self.key.sign(msg)


class TdxAttestation(AttestationProvider):
    """Intel TDX quote via the Linux configfs-tsm interface.

    UNTESTED: this is the Phase 2 target. GPU (NVIDIA H100 CC) evidence has to
    be collected separately via nvtrust and bundled with this quote.
    """

    tee = "tdx"
    TSM_ROOT = Path("/sys/kernel/config/tsm/report")

    # TDX quote v4 layout: 48-byte header, then the TD report body.
    _BODY = 48
    _MRTD = _BODY + 16 + 48 + 48 + 8 + 8 + 8  # after TEE_TCB_SVN, MRSEAM, MRSIGNERSEAM, attrs, xfam
    _RTMR0 = _MRTD + 48 * 4  # after MRTD, MRCONFIGID, MROWNER, MROWNERCONFIG

    def __init__(self, key: EnclaveKey):
        super().__init__(key)
        self._measurement: bytes | None = None

    def quote(self, report_data: bytes) -> bytes:
        entry = Path(tempfile.mkdtemp(dir=self.TSM_ROOT))
        try:
            (entry / "inblob").write_bytes(report_data.ljust(64, b"\0"))
            return (entry / "outblob").read_bytes()
        finally:
            os.rmdir(entry)

    def measurement(self) -> bytes:
        if self._measurement is None:
            q = self.quote(b"\0" * 32)
            mrtd = q[self._MRTD : self._MRTD + 48]
            rtmrs = q[self._RTMR0 : self._RTMR0 + 48 * 4]
            self._measurement = hashlib.sha256(mrtd + rtmrs).digest()
        return self._measurement


def make_provider(kind: str, key: EnclaveKey, stub_image_id: str, gpu: str = "none") -> AttestationProvider:
    if gpu not in ("none", "nvidia"):
        raise ValueError(f"unknown GPU attestation: {gpu}")
    if gpu == "nvidia" and kind != "azure-snp":
        raise ValueError("GPU attestation is only supported with azure-snp")
    if kind == "stub":
        return StubAttestation(key, stub_image_id)
    if kind == "tdx":
        return TdxAttestation(key)
    if kind == "azure-snp":
        from .azure_snp import AzureSnpAttestation

        gpus = None
        if gpu == "nvidia":
            from .nvidia_gpu import NvidiaGpus

            gpus = NvidiaGpus()
        return AzureSnpAttestation(key, gpus)
    raise ValueError(f"unknown attestation provider: {kind}")
