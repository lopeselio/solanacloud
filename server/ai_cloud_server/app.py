"""OpenAI-compatible gateway that runs inside the enclave.

Run with `python -m ai_cloud_server`, which serves attested TLS (see tls.py).

Endpoints:
    GET  /v1/attestation?nonce=<hex>  fresh attestation report bound to the nonce
    GET  /v1/models                   served model
    POST /v1/chat/completions         completion + `ai_cloud_receipt`
    GET  /v1/sessions/{session}       latest signed receipt (what the operator settles with)

Send the onchain Session PDA (base58) in the `X-AI-Cloud-Session` header so
that receipts accumulate per session and can be settled onchain. Or send a
prepaid credit grant in `X-AI-Cloud-Credit` (see credits.py): receipts then
accumulate under the credit id, and a request is refused with 402 once the
credit is used up or expired.
"""
from __future__ import annotations

import json
from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException, Query, Request

from .attestation import make_provider
from .backends import make_backend
from .config import Settings
from .credits import InvalidCredit, parse_issuers, verify_grant
from .keys import EnclaveKey
from .receipts import InvalidSession, Ledger, session_bytes

SESSION_HEADER = "x-ai-cloud-session"
CREDIT_HEADER = "x-ai-cloud-credit"
MAX_NONCE_BYTES = 64


def create_app(settings: Settings | None = None, tls_spki_sha256: bytes | None = None) -> FastAPI:
    settings = settings or Settings.from_env()
    key = EnclaveKey.load_or_generate(settings.enclave_key_path)
    attestation = make_provider(settings.attestation, key, settings.stub_image_id, settings.gpu_attestation)
    if tls_spki_sha256 is not None:
        attestation.tls_spki_sha256 = tls_spki_sha256
    backend = make_backend(settings.backend, settings.model, settings.vllm_url)
    ledger = Ledger(key, settings.price_per_1k_tokens)
    issuers = parse_issuers(settings.credit_issuers)

    @asynccontextmanager
    async def lifespan(_: FastAPI):
        yield
        await backend.aclose()

    app = FastAPI(title="solana-ai-cloud enclave gateway", lifespan=lifespan)
    app.state.settings = settings
    app.state.key = key
    app.state.ledger = ledger

    @app.get("/v1/attestation")
    def get_attestation(nonce: str = Query(..., description="hex-encoded client nonce")):
        try:
            nonce_bytes = bytes.fromhex(nonce)
        except ValueError:
            raise HTTPException(400, "nonce must be hex")
        if not 16 <= len(nonce_bytes) <= MAX_NONCE_BYTES:
            raise HTTPException(400, f"nonce must be 16..{MAX_NONCE_BYTES} bytes")
        report = attestation.report(nonce_bytes)
        report["model"] = settings.model
        report["price_per_1k_tokens"] = settings.price_per_1k_tokens
        return report

    @app.get("/v1/models")
    def list_models():
        return {"object": "list", "data": [{"id": settings.model, "object": "model"}]}

    @app.post("/v1/chat/completions")
    async def chat_completions(request: Request):
        raw = await request.body()
        session = request.headers.get(SESSION_HEADER)
        if session:  # validate before spending GPU time
            try:
                session_bytes(session)
            except InvalidSession as e:
                raise HTTPException(400, str(e))
        credit = request.headers.get(CREDIT_HEADER)
        if credit:
            if not issuers:
                raise HTTPException(400, "this gateway accepts no credit grants")
            try:
                grant = verify_grant(credit, issuers, key.public_bytes)
            except InvalidCredit as e:
                raise HTTPException(402, str(e))
            if session and session != grant.credit:
                raise HTTPException(400, "session header does not match the credit")
            session = grant.credit
            # In-flight requests can overshoot by their own cost; the check is per request.
            if ledger.spent(session) >= grant.lamports:
                raise HTTPException(402, "credit used up")
        try:
            body = json.loads(raw)
        except json.JSONDecodeError:
            raise HTTPException(400, "invalid JSON")
        if body.get("stream"):
            raise HTTPException(501, "streaming is not supported yet")

        result = await backend.complete(body)
        content = result["choices"][0]["message"].get("content") or ""
        usage = result.get("usage", {})
        receipt = ledger.issue(
            session=session,
            request_body=raw,
            response_content=content,
            prompt_tokens=int(usage.get("prompt_tokens", 0)),
            completion_tokens=int(usage.get("completion_tokens", 0)),
        )
        result["ai_cloud_receipt"] = receipt.to_dict()
        return result

    @app.get("/v1/sessions/{session}")
    def latest_receipt(session: str):
        receipt = ledger.latest(session)
        if receipt is None:
            raise HTTPException(404, "no receipts for this session")
        return receipt.to_dict()

    return app
