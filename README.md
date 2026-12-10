# solana-ai-cloud

An experiment: a private AI inference cloud on Solana. It is modeled on NEAR AI Cloud.

- **Confidential inference:** models run inside TEEs (Intel TDX plus NVIDIA H100 confidential compute). The host cannot read prompts or outputs.
- **Onchain attestation registry:** a Solana program keeps an allowlist of approved enclave measurements. Operators register enclaves against it.
- **Escrowed pay-per-use:** users fund a session, and operators settle usage against it.
- **Private routing and agent state (planned):** MagicBlock Private Ephemeral Rollups.
- **Private payments (planned):** we still have to evaluate this layer.

> Status: **Phase 1**. The attestation is a stub (an ed25519 key stands in for a TDX/NVIDIA quote), so this is not production-safe yet.

## Layout

| Path | What |
|---|---|
| `programs/ai-cloud` | Anchor program: measurement registry, enclave registry, session escrow, settlement |
| `tests/` | Anchor integration tests |
| `server/` | OpenAI-compatible inference gateway that runs in the enclave (FastAPI → vLLM, or echo backend) |
| `sdk/` | TypeScript client: verifies attestation against the chain, then calls the model, then verifies the signed receipts |
| `docs/` | Architecture and roadmap |

## Quick start

```bash
# 1. Program
pnpm install
anchor build
anchor test

# 2. Inference gateway (echo backend, stub attestation)
cd server && python3 -m venv .venv && . .venv/bin/activate
pip install -e .
BACKEND=echo uvicorn ai_cloud_server.app:app --port 8080

# 3. SDK demo
cd sdk && pnpm install && pnpm demo
```

See [docs/architecture.md](docs/architecture.md) and [docs/roadmap.md](docs/roadmap.md).
