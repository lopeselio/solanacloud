from __future__ import annotations

import os
from dataclasses import dataclass


@dataclass(frozen=True)
class Settings:
    backend: str
    vllm_url: str
    model: str
    price_per_1k_tokens: int
    attestation: str
    gpu_attestation: str
    stub_image_id: str
    enclave_key_path: str | None
    credit_issuers: str = ""

    @classmethod
    def from_env(cls) -> "Settings":
        return cls(
            backend=os.getenv("BACKEND", "echo"),
            vllm_url=os.getenv("VLLM_URL", "http://127.0.0.1:8001"),
            model=os.getenv("MODEL", "meta-llama/Llama-3.1-8B-Instruct"),
            price_per_1k_tokens=int(os.getenv("PRICE_PER_1K_TOKENS", "10000")),
            attestation=os.getenv("ATTESTATION", "stub"),
            gpu_attestation=os.getenv("GPU_ATTESTATION", "none"),
            stub_image_id=os.getenv("STUB_IMAGE_ID", "ai-cloud-server:v0.1.0"),
            enclave_key_path=os.getenv("ENCLAVE_KEY_PATH") or None,
            credit_issuers=os.getenv("CREDIT_ISSUERS", ""),
        )
