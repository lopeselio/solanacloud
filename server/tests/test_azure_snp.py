"""Fresh-report handling, using the real Azure HCL report from the SDK fixture."""
import base64
import json
from pathlib import Path

import pytest

from ai_cloud_server import azure_snp
from ai_cloud_server.azure_snp import AzureSnpAttestation, hcl_user_data

FIXTURE = json.loads((Path(__file__).parents[2] / "sdk/test/fixtures/azure-snp-report.json").read_text())
HCL = base64.b64decode(FIXTURE["evidence"]["hcl_report"])
REPORT_DATA = bytes.fromhex(FIXTURE["report_data"])


def test_reads_user_data_from_real_report():
    assert hcl_user_data(HCL) == REPORT_DATA.ljust(64, b"\0")


def fake_tpm(monkeypatch, stale_reads: int):
    """A vTPM whose paravisor needs `stale_reads` reads before the new report appears."""
    reads = {"n": 0}
    stale = HCL.replace(REPORT_DATA.hex().upper().encode(), b"AB" * 32)
    assert stale != HCL

    def run(*args: str) -> None:
        if args[0] == "tpm2_nvread":
            reads["n"] += 1
            Path(args[args.index("-o") + 1]).write_bytes(stale if reads["n"] <= stale_reads else HCL)
        elif args[0] == "tpm2_quote":
            for flag in ("-m", "-s", "-o"):
                Path(args[args.index(flag) + 1]).write_bytes(b"x")

    monkeypatch.setattr(AzureSnpAttestation, "_run", staticmethod(run))
    monkeypatch.setattr(AzureSnpAttestation, "_ensure_user_data_index", lambda self: None)
    monkeypatch.setattr(azure_snp, "FRESH_REPORT_DELAY_S", 0)
    return reads


def provider() -> AzureSnpAttestation:
    p = AzureSnpAttestation.__new__(AzureSnpAttestation)
    import threading
    p._lock = threading.Lock()
    return p


def test_waits_for_the_regenerated_report(monkeypatch):
    reads = fake_tpm(monkeypatch, stale_reads=3)
    ev = provider()._collect(REPORT_DATA)
    assert ev["hcl_report"] == HCL
    assert reads["n"] == 4


def test_gives_up_instead_of_serving_a_stale_report(monkeypatch):
    fake_tpm(monkeypatch, stale_reads=10_000)
    with pytest.raises(RuntimeError, match="not regenerated"):
        provider()._collect(REPORT_DATA)
