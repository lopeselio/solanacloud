# solana-ai-cloud

An experiment: a private AI inference cloud on Solana. It is modeled on NEAR AI Cloud.

- **Confidential inference:** models run inside TEEs (Intel TDX plus NVIDIA H100 confidential compute). The host cannot read prompts or outputs.
- **Onchain attestation registry:** a Solana program keeps an allowlist of approved enclave measurements. Operators register enclaves against it.
- **Escrowed pay-per-use:** users fund a session. Operators settle only with receipts signed inside the enclave, which the program checks onchain.
- **Private routing and agent state (planned):** MagicBlock Private Ephemeral Rollups.
- **Private payments (planned):** we still have to evaluate this layer.

> Status: **Phase 2a**. Settlement only pays out against enclave-signed receipts, which the program verifies onchain. The attestation is still a stub (an ed25519 key stands in for a TDX/NVIDIA quote), so this is not production-safe yet.

## Layout

| Path | What |
|---|---|
| `programs/ai-cloud` | Anchor program: measurement registry, enclave registry, session escrow, settlement |
| `tests/` | Anchor integration tests |
| `server/` | OpenAI-compatible inference gateway that runs in the enclave (FastAPI → vLLM, or echo backend) |
| `sdk/` | TypeScript client: verifies attestation against the chain, then calls the model, then verifies the signed receipts |
| `docs/` | Architecture and roadmap |

## Quick start

Requires the Solana CLI, Anchor 0.32, Node 22+ with pnpm, and [uv](https://docs.astral.sh/uv/).

```bash
# 1. Program: build and test
pnpm install
anchor build
anchor test

# 2. Local chain with the program loaded (terminal 1)
solana-test-validator --reset \
  --bpf-program D2RpdkrHaUV7jSko56Te5XSkvkPGxPZMKc3nN8o46XXt target/deploy/ai_cloud.so

# 3. Enclave gateway: echo backend, stub attestation (terminal 2)
cd server && uv sync && BACKEND=echo uv run uvicorn ai_cloud_server.app:app --port 8080

# 4. End-to-end demo (terminal 3)
cd sdk && pnpm install && pnpm demo
```

The demo approves the image measurement, registers the enclave, and opens a 0.1 SOL session. It then attests the enclave against the chain, sends two chat calls, checks each signed receipt, and settles the spend onchain.

Unit tests: `cd server && uv run pytest`, `cd sdk && pnpm test`.

See [docs/architecture.md](docs/architecture.md) and [docs/roadmap.md](docs/roadmap.md).
