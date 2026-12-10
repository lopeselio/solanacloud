"""Model backends. Each takes an OpenAI chat-completions request body and
returns an OpenAI chat-completions response (non-streaming) with `usage`."""
from __future__ import annotations

import time
import uuid
from abc import ABC, abstractmethod

import httpx


class Backend(ABC):
    def __init__(self, model: str):
        self.model = model

    @abstractmethod
    async def complete(self, body: dict) -> dict: ...

    async def aclose(self) -> None:
        return None


def _approx_tokens(text: str) -> int:
    return max(1, len(text) // 4)


class EchoBackend(Backend):
    """No GPU needed: echoes the last user message. For local development."""

    async def complete(self, body: dict) -> dict:
        messages = body.get("messages", [])
        last_user = next((m for m in reversed(messages) if m.get("role") == "user"), {})
        content = f"echo: {last_user.get('content', '')}"
        prompt_tokens = sum(_approx_tokens(str(m.get("content", ""))) for m in messages)
        completion_tokens = _approx_tokens(content)
        return {
            "id": f"chatcmpl-{uuid.uuid4().hex}",
            "object": "chat.completion",
            "created": int(time.time()),
            "model": self.model,
            "choices": [
                {
                    "index": 0,
                    "message": {"role": "assistant", "content": content},
                    "finish_reason": "stop",
                }
            ],
            "usage": {
                "prompt_tokens": prompt_tokens,
                "completion_tokens": completion_tokens,
                "total_tokens": prompt_tokens + completion_tokens,
            },
        }


class VllmBackend(Backend):
    """Proxies to a vLLM OpenAI-compatible server running inside the same enclave."""

    def __init__(self, model: str, base_url: str):
        super().__init__(model)
        self._client = httpx.AsyncClient(base_url=base_url, timeout=300)

    async def complete(self, body: dict) -> dict:
        payload = {**body, "model": self.model, "stream": False}
        r = await self._client.post("/v1/chat/completions", json=payload)
        r.raise_for_status()
        return r.json()

    async def aclose(self) -> None:
        await self._client.aclose()


def make_backend(kind: str, model: str, vllm_url: str) -> Backend:
    if kind == "echo":
        return EchoBackend(model)
    if kind == "vllm":
        return VllmBackend(model, vllm_url)
    raise ValueError(f"unknown backend: {kind}")
