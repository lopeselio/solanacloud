# SolanaCloud

An experiment: a private AI inference cloud on Solana, at [solanacloud.dev](https://solanacloud.dev). It is modeled on NEAR AI Cloud, and it responds to the Solana Foundation's [request for an open AI inference marketplace](https://solana.com/request-for-startups#ai-inference-marketplace): every response comes with proof of the exact code and model that produced it.

- **Confidential inference:** models run inside TEEs (AMD SEV-SNP confidential VMs plus NVIDIA H100 confidential compute). The host cannot read prompts or outputs.
- **Onchain attestation registry:** a Solana program keeps an allowlist of approved enclave measurements. Operators register enclaves against it.
- **Escrowed pay-per-use:** users fund a session. Operators settle only with receipts signed inside the enclave, which the program checks onchain.
- **Private routing and agent state (planned):** MagicBlock Private Ephemeral Rollups.
- **Private payments (planned):** we still have to evaluate this layer.

> **Try it:** [solanacloud.dev](https://solanacloud.dev) verifies the production enclave live. To verify it yourself, without trusting the website: `cd sdk && pnpm i && pnpm attest api.solanacloud.dev`.

> Status: **Phase 2d** (H100 support built, awaiting its first boot). The gateway runs on an Azure AMD SEV-SNP confidential VM. The SDK verifies the hardware evidence all the way to AMD's root before sending a prompt. Settlement only pays out against enclave-signed receipts, which the program verifies onchain. Prompts travel over TLS that terminates inside the enclave, at a key the attestation binds. With the measured image (`image/`), the gateway code itself is part of the attested measurement. This is still an experiment and not production-safe (see docs/architecture.md).

## Layout

| Path | What |
|---|---|
| `programs/ai-cloud` | Anchor program: measurement registry, enclave registry, session escrow, settlement |
| `tests/` | Anchor integration tests |
| `server/` | OpenAI-compatible inference gateway that runs in the enclave (FastAPI → vLLM, or echo backend) |
| `sdk/` | TypeScript client: verifies attestation against the chain, then calls the model, then verifies the signed receipts |
| `web/` | solanacloud.dev: landing page and live verifier (Next.js on Vercel) |
| `image/` | Reproducible dm-verity VM image for Azure confidential VMs (measured gateway) |
| `deploy/` | Quick deploy onto a stock confidential VM (not measured; for development) |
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
cd server && uv sync && BACKEND=echo uv run python -m ai_cloud_server --no-tls --port 8080

# 4. End-to-end demo (terminal 3)
cd sdk && pnpm install && pnpm demo
```

The demo approves the image measurement, registers the enclave, and opens a 0.1 SOL session. It then attests the enclave against the chain, sends two chat calls, checks each signed receipt, and settles the spend onchain.

### Run against an Azure confidential VM

```bash
deploy/azure/deploy.sh azureuser@<vm-ip>          # installs and starts the gateway (ATTESTATION=azure-snp)
SERVER_URL=https://<vm-ip>:8080 pnpm -C sdk demo  # attested TLS; stub attestation is rejected
```

The VM must be an AMD SEV-SNP confidential VM (for example `Standard_DC2as_v5` with `--security-type ConfidentialVM`) running Ubuntu 24.04's `cvm` image.

Unit tests: `cd server && uv run pytest`, `cd sdk && pnpm test`.

See [docs/architecture.md](docs/architecture.md) and [docs/roadmap.md](docs/roadmap.md).
