"""AMD SEV-SNP attestation on Azure confidential VMs (DCasv5 / NCCadsH100v5).

Azure runs a paravisor (HCL) under the guest, so there is no /dev/sev-guest.
Evidence comes through the vTPM instead:

1. We write 64 bytes of user data to NV index 0x01400002. The HCL then
   regenerates the SNP report, available at NV index 0x01400001:

       HCL header (32) | SNP report (1184) | runtime header (20) | runtime JSON

   with SNP REPORT_DATA[0:32] = sha256(runtime JSON). The JSON carries our
   user data ("user-data") and the vTPM attestation key ("HCLAkPub").
2. That key signs a TPM2 quote over the boot-chain PCRs, with our report_data
   as qualifying data.
3. AMD's VCEK certificate chain comes from Azure's THIM endpoint.

The verifier checks AMD root → VCEK → SNP report → runtime JSON →
(user-data == our report_data) and (AK → quote → PCRs). The measurement is
sha256(SNP launch measurement || PCR values), so it covers both the
paravisor and the guest boot chain.
"""
from __future__ import annotations

import base64
import hashlib
import json
import subprocess
import tempfile
import threading
import time
import urllib.request
from pathlib import Path
from typing import TYPE_CHECKING

from .attestation import AttestationProvider
from .keys import EnclaveKey

if TYPE_CHECKING:
    from .nvidia_gpu import NvidiaGpus

HCL_REPORT_INDEX = "0x1400001"
USER_DATA_INDEX = "0x1400002"
AK_HANDLE = "0x81000003"
THIM_URL = "http://169.254.169.254/metadata/THIM/amd/certification"

# PCRs that are stable across reboots on Azure CVMs. PCR 5 (boot config) and
# PCR 10 (IMA runtime log) change every boot, so they are excluded.
MEASURED_PCRS: tuple[int, ...] = (0, 1, 2, 3, 4, 6, 7, 8, 9, 11, 12, 13, 14)

HCL_HEADER_LEN = 32
SNP_REPORT_LEN = 1184
SNP_MEASUREMENT = slice(0x90, 0xC0)


FRESH_REPORT_ATTEMPTS = 50
FRESH_REPORT_DELAY_S = 0.02


def hcl_user_data(hcl_report: bytes) -> bytes:
    """The 64 bytes of user data the HCL report was generated for."""
    rt = hcl_report[HCL_HEADER_LEN + SNP_REPORT_LEN :]
    size = int.from_bytes(rt[16:20], "little")
    runtime = json.loads(rt[20 : 20 + size])
    return bytes.fromhex(runtime["user-data"])


def snp_measurement(hcl_report: bytes) -> bytes:
    snp = hcl_report[HCL_HEADER_LEN : HCL_HEADER_LEN + SNP_REPORT_LEN]
    return snp[SNP_MEASUREMENT]


def combined_measurement(snp_meas: bytes, pcr_values: bytes) -> bytes:
    return hashlib.sha256(snp_meas + pcr_values).digest()


def gpu_measurement(report: bytes) -> bytes:
    """sha256 over the SPDM measurement blocks, in index order (matches the SDK)."""
    resp = report[37:]
    record = resp[8 : 8 + int.from_bytes(resp[5:8], "little")]
    blocks: dict[int, bytes] = {}
    i = 0
    while i < len(record):
        size = int.from_bytes(record[i + 2 : i + 4], "little")
        m = record[i + 4 : i + 4 + size]
        blocks[record[i]] = m[3 : 3 + int.from_bytes(m[1:3], "little")]
        i += 4 + size
    h = hashlib.sha256()
    for k in sorted(blocks):
        h.update(blocks[k])
    return h.digest()


class AzureSnpAttestation(AttestationProvider):
    tee = "azure-snp"

    def __init__(self, key: EnclaveKey, gpus: "NvidiaGpus | None" = None):
        super().__init__(key)
        self._lock = threading.Lock()
        self._gpus = gpus
        self._thim: dict | None = None
        self._measurement: bytes | None = None

    # ── helpers ────────────────────────────────────────────────────────────
    @staticmethod
    def _run(*args: str) -> None:
        subprocess.run(args, check=True, capture_output=True)

    def _ensure_user_data_index(self) -> None:
        try:
            self._run("tpm2_nvreadpublic", USER_DATA_INDEX)
        except subprocess.CalledProcessError:
            self._run("tpm2_nvdefine", "-C", "o", USER_DATA_INDEX, "-s", "64")

    def _thim_certs(self) -> dict:
        if self._thim is None:
            req = urllib.request.Request(THIM_URL, headers={"Metadata": "true"})
            with urllib.request.urlopen(req, timeout=10) as r:
                self._thim = json.load(r)
        return self._thim

    def _collect(self, report_data: bytes) -> dict:
        """HCL report with user-data = report_data, plus a TPM quote over it."""
        with self._lock, tempfile.TemporaryDirectory() as tmp:
            t = Path(tmp)
            (t / "ud").write_bytes(report_data.ljust(64, b"\0"))
            self._ensure_user_data_index()
            self._run("tpm2_nvwrite", "-C", "o", "-i", str(t / "ud"), USER_DATA_INDEX)
            # The paravisor regenerates the report asynchronously: until it has,
            # reads return the previous report (with someone else's user data).
            want = report_data.ljust(64, b"\0")
            for _ in range(FRESH_REPORT_ATTEMPTS):
                self._run("tpm2_nvread", "-C", "o", "-o", str(t / "hcl"), HCL_REPORT_INDEX)
                if hcl_user_data((t / "hcl").read_bytes()) == want:
                    break
                time.sleep(FRESH_REPORT_DELAY_S)
            else:
                raise RuntimeError("HCL report was not regenerated for our user data")

            pcr_sel = "sha256:" + ",".join(map(str, MEASURED_PCRS))
            self._run(
                "tpm2_quote", "-c", AK_HANDLE, "-l", pcr_sel, "-g", "sha256",
                "-q", report_data.hex(),
                "-m", str(t / "msg"), "-s", str(t / "sig"),
                "-o", str(t / "pcrs"), "-F", "values",
            )
            return {
                "hcl_report": (t / "hcl").read_bytes(),
                "quote_msg": (t / "msg").read_bytes(),
                "quote_sig": (t / "sig").read_bytes(),
                "pcr_values": (t / "pcrs").read_bytes(),
            }

    # ── AttestationProvider ────────────────────────────────────────────────
    def measurement(self) -> bytes:
        if self._measurement is None:
            ev = self._collect(b"\0" * 32)
            self._measurement = self._full_measurement(ev, b"\0" * 32)
        return self._measurement

    def _full_measurement(self, ev: dict, rd: bytes, gpus: list[dict] | None = None) -> bytes:
        cpu = combined_measurement(snp_measurement(ev["hcl_report"]), ev["pcr_values"])
        if not self._gpus:
            return cpu
        if gpus is None:
            gpus = self._gpus.evidence(rd)
        h = hashlib.sha256(cpu)
        for g in gpus:
            h.update(gpu_measurement(bytes.fromhex(g["attestation_report"])))
        return h.digest()

    def quote(self, report_data: bytes) -> bytes:  # pragma: no cover - unused
        raise NotImplementedError("azure-snp returns structured evidence via report()")

    def report(self, nonce: bytes) -> dict:
        rd = self.report_data(nonce)
        ev = self._collect(rd)
        thim = self._thim_certs()
        gpus = self._gpus.evidence(rd) if self._gpus else []
        measurement = self._full_measurement(ev, rd, gpus)
        b64 = lambda b: base64.b64encode(b).decode()  # noqa: E731
        return {
            "version": 2,
            "tee": self.tee,
            "measurement": measurement.hex(),
            "signer": self.key.pubkey_b58,
            "tls_spki_sha256": self.tls_spki_sha256.hex(),
            "nonce": nonce.hex(),
            "report_data": rd.hex(),
            "quote": "",
            "evidence": {
                "hcl_report": b64(ev["hcl_report"]),
                "tpm_quote": {
                    "message": b64(ev["quote_msg"]),
                    "signature": b64(ev["quote_sig"]),
                    "pcrs": list(MEASURED_PCRS),
                    "pcr_values": b64(ev["pcr_values"]),
                },
                "vcek_cert": thim["vcekCert"],
                "cert_chain": thim["certificateChain"],
                **({"gpus": gpus} if gpus else {}),
            },
        }
