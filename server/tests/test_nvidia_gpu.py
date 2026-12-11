"""GPU evidence collection against a fake NVML that serves NVIDIA's sample H100 report."""
import json
from pathlib import Path
from types import SimpleNamespace

import pytest

from ai_cloud_server.azure_snp import gpu_measurement
from ai_cloud_server.nvidia_gpu import GpuAttestationError, NvidiaGpus

SAMPLE = json.loads((Path(__file__).parents[2] / "sdk/test/fixtures/nvidia-h100-sample.json").read_text())
REPORT = bytes.fromhex(SAMPLE["attestation_report"])
NONCE = bytes.fromhex(SAMPLE["nonce"])


class FakeNvml:
    NVML_CC_SYSTEM_FEATURE_ENABLED = 1
    NVML_CC_SYSTEM_DEVTOOLS_MODE_OFF = 0
    NVML_CC_ACCEPTING_CLIENT_REQUESTS_TRUE = 1

    def __init__(self, cc=1, devtools=0, gpus=1):
        self.state = SimpleNamespace(environment=1, ccFeature=cc, devToolsMode=devtools)
        self.gpus = gpus
        self.ready = 0

    def nvmlInit(self): ...
    def nvmlSystemGetConfComputeState(self): return self.state
    def nvmlDeviceGetCount(self): return self.gpus
    def nvmlDeviceGetHandleByIndex(self, i): return i
    def nvmlSystemSetConfComputeGpusReadyState(self, s): self.ready = s

    def nvmlDeviceGetConfComputeGpuAttestationReport(self, h, nonce):
        # A real GPU signs over our nonce; the fixture was signed over NVIDIA's.
        assert nonce == NONCE
        return SimpleNamespace(attestationReport=list(REPORT) + [0] * 100, attestationReportSize=len(REPORT))

    def nvmlDeviceGetConfComputeGpuCertificate(self, h):
        raw = SAMPLE["cert_chain"].encode()
        return SimpleNamespace(attestationCertChain=list(raw), attestationCertChainSize=len(raw))


def test_collects_evidence_bound_to_nonce():
    gpus = NvidiaGpus(FakeNvml())
    [ev] = gpus.evidence(NONCE)
    assert ev["attestation_report"] == SAMPLE["attestation_report"]
    assert ev["cert_chain"].count("BEGIN CERTIFICATE") == 5


def test_refuses_without_cc_mode():
    with pytest.raises(GpuAttestationError, match="not enabled"):
        NvidiaGpus(FakeNvml(cc=0))


def test_refuses_devtools_mode():
    with pytest.raises(GpuAttestationError, match="developer tools"):
        NvidiaGpus(FakeNvml(devtools=1))


def test_set_ready():
    nvml = FakeNvml()
    NvidiaGpus(nvml).set_ready()
    assert nvml.ready == 1


def test_gpu_measurement_matches_sdk():
    # The SDK's verifyGpuEvidence() gives this value for NVIDIA's sample report.
    assert gpu_measurement(REPORT).hex() == "d2e0f10327ad8d1a9811653fcb998095c5e41400b7ef17646bd1a0c78e496c34"
