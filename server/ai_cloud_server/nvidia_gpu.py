"""NVIDIA H100 confidential-computing evidence, collected through NVML.

For each GPU we ask for an SPDM attestation report whose nonce is our
report_data, so the GPU evidence is bound to the same signer key, TLS key
and client nonce as the CPU evidence. The verifier (sdk/src/nvidia-gpu.ts)
checks the chain to NVIDIA's root and folds the GPU measurements into the
enclave measurement.

At startup we refuse to run unless the GPUs are in CC mode with developer
tools off. Because this code is part of the measured image, clients get that
guarantee through the measurement. `python -m ai_cloud_server.nvidia_gpu
--set-ready` then lets CUDA workloads (vLLM) start.
"""
from __future__ import annotations

import sys
import threading
from types import ModuleType

from cryptography import x509
from cryptography.hazmat.primitives.serialization import Encoding


class GpuAttestationError(RuntimeError):
    pass


def _cert_chain_pem(raw: bytes) -> str:
    """NVML returns the chain as PEM text on current drivers; accept DER too."""
    if raw.lstrip().startswith(b"-----BEGIN"):
        return raw.decode("ascii")
    certs = []
    while raw:
        # DER SEQUENCE with a long-form length: 0x30 0x82 <len16>
        if raw[0] != 0x30 or raw[1] != 0x82:
            raise GpuAttestationError("unrecognised GPU certificate chain encoding")
        n = 4 + int.from_bytes(raw[2:4], "big")
        certs.append(x509.load_der_x509_certificate(raw[:n]).public_bytes(Encoding.PEM).decode())
        raw = raw[n:]
    return "".join(certs)


class NvidiaGpus:
    def __init__(self, nvml: ModuleType | None = None):
        if nvml is None:
            import pynvml as nvml  # provided by nvidia-ml-py; needs the NVIDIA driver
        self._nvml = nvml
        self._lock = threading.Lock()
        nvml.nvmlInit()
        state = nvml.nvmlSystemGetConfComputeState()
        if state.ccFeature != nvml.NVML_CC_SYSTEM_FEATURE_ENABLED:
            raise GpuAttestationError("GPU confidential computing is not enabled")
        if state.devToolsMode != nvml.NVML_CC_SYSTEM_DEVTOOLS_MODE_OFF:
            raise GpuAttestationError("GPU developer tools mode is on")
        self._handles = [nvml.nvmlDeviceGetHandleByIndex(i) for i in range(nvml.nvmlDeviceGetCount())]
        if not self._handles:
            raise GpuAttestationError("no GPUs found")

    def __len__(self) -> int:
        return len(self._handles)

    def set_ready(self) -> None:
        self._nvml.nvmlSystemSetConfComputeGpusReadyState(self._nvml.NVML_CC_ACCEPTING_CLIENT_REQUESTS_TRUE)

    def evidence(self, report_data: bytes) -> list[dict]:
        if len(report_data) != 32:
            raise ValueError("GPU nonce must be 32 bytes")
        out = []
        with self._lock:
            for h in self._handles:
                rep = self._nvml.nvmlDeviceGetConfComputeGpuAttestationReport(h, report_data)
                report = bytes(rep.attestationReport[: rep.attestationReportSize])
                cert = self._nvml.nvmlDeviceGetConfComputeGpuCertificate(h)
                chain = bytes(cert.attestationCertChain[: cert.attestationCertChainSize])
                if report[4:36] != report_data:
                    raise GpuAttestationError("GPU did not use our nonce")
                out.append({"attestation_report": report.hex(), "cert_chain": _cert_chain_pem(chain)})
        return out


def main(argv: list[str]) -> int:
    gpus = NvidiaGpus()
    if "--set-ready" in argv:
        gpus.set_ready()
        print(f"{len(gpus)} GPU(s) in CC mode, devtools off: ready state set")
    else:
        print(f"{len(gpus)} GPU(s) in CC mode, devtools off")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))

