# SolanaCloud

An experiment: a private AI inference cloud on Solana, at [solanacloud.dev](https://solanacloud.dev). It is modeled on NEAR AI Cloud, and it responds to the Solana Foundation's [request for an open AI inference marketplace](https://solana.com/request-for-startups#ai-inference-marketplace): every response comes with proof of the exact code and model that produced it.

- **Confidential inference:** models run inside TEEs (AMD SEV-SNP confidential VMs plus NVIDIA H100 confidential compute). The host cannot read prompts or outputs.
- **Onchain attestation registry:** a Solana program keeps an allowlist of approved enclave measurements. Operators register enclaves against it.
- **Escrowed pay-per-use:** users fund a session. Operators settle only with receipts signed inside the enclave, which the program checks onchain.
- **Private sessions:** a session can run inside a MagicBlock Private Ephemeral Rollup (TEE validator). Each request's receipt is checked there, out of view of the base layer and anyone but the user and operator, and only the net amount settles on Solana.
- **Private payments (planned):** we still have to evaluate this layer.

> **Try it:** [solanacloud.dev](https://solanacloud.dev) verifies the production enclave live. To verify it yourself, without trusting the website: `cd sdk && pnpm i && pnpm attest api.solanacloud.dev`.

> Status: **Phase 4.** Private sessions and unlinkable funding on MagicBlock run on devnet, and H100 support is built and awaiting its first boot. The gateway runs on an Azure AMD SEV-SNP confidential VM. The SDK verifies the hardware evidence all the way to AMD's root before sending a prompt. Settlement only pays out against enclave-signed receipts, which the program verifies onchain. Prompts travel over TLS that terminates inside the enclave, at a key the attestation binds. With the measured image (`image/`), the gateway code itself is part of the attested measurement. This is still an experiment and not production-safe (see docs/architecture.md).

## Layout

| Path | What |
|---|---|
| `programs/ai-cloud` | Anchor program: measurement registry, enclave registry, session escrow, settlement |
| `tests/` | Anchor integration tests |
| `server/` | OpenAI-compatible inference gateway that runs in the enclave (FastAPI → vLLM, or echo backend) |
| `sdk/` | TypeScript client: verifies attestation against the chain, then calls the model, then verifies the signed receipts |
| `billing/` | Operator's credit billing: sells prepaid credit over x402 (USDC) and RingPay (Helius Privacy Rings, via the `vendor/ringstack` submodule) |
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

The demo approves the image measurement and lists the enclave under a provider. It also lists an impostor that undercuts the price with a key the hardware never attested. The user discovers both offerings onchain, ranks them by price, and routes past the impostor once its attestation fails. Then it opens a 0.1 SOL session, sends two chat calls, checks each signed receipt, settles onchain, and shows the provider's reputation (sessions, settlements, lamports earned), which only the program can write.

### Devnet

The program is deployed on devnet at `D2RpdkrHaUV7jSko56Te5XSkvkPGxPZMKc3nN8o46XXt`. The production measurement is approved there, and the SolanaCloud provider lists the enclave at `https://api.solanacloud.dev:8080`. To run the whole flow against the real enclave:

```bash
RPC_URL=https://api.devnet.solana.com SERVER_URL=https://api.solanacloud.dev:8080 pnpm -C sdk demo
```

To run a private session through MagicBlock's devnet TEE rollup (delegate, record receipts privately, commit, net payout):

```bash
pnpm -C sdk private-demo
```

To fund that session from a fresh wallet that no Solana transaction ties to yours (private transfer in, private session, private refund out, then a linkability check):

```bash
pnpm -C sdk unlinkable-demo
```

To pay up front instead, buying credit over x402 (USDC) or RingPay (Helius Privacy Rings) and spending it at a gateway until it refuses with 402 (Node 24; `git submodule update --init` first):

```bash
(cd server && CREDIT_ISSUERS=<operator pubkey> BACKEND=echo uv run python -m ai_cloud_server --no-tls --port 8080)
cd billing && pnpm install && ENCLAVE_SIGNER=<gateway signer> OPERATOR_KEYPAIR=~/.config/solanacloud/operator.json pnpm start
pnpm -C billing credits-demo                 # METHOD=ringpay after `pnpm -C billing ring-setup` (needs a Helius API_KEY)
```

Devnet only accepts **sBPFv3** programs. Build them with Agave 4.4 or later: `cargo build-sbf --manifest-path programs/ai-cloud/Cargo.toml --arch v3` (or `pnpm build:v3`). `anchor build` still produces v0, which is fine for local tests on older validators.

### Run against an Azure confidential VM

```bash
deploy/azure/deploy.sh azureuser@<vm-ip>          # installs and starts the gateway (ATTESTATION=azure-snp)
SERVER_URL=https://<vm-ip>:8080 pnpm -C sdk demo  # attested TLS; stub attestation is rejected
```

The VM must be an AMD SEV-SNP confidential VM (for example `Standard_DC2as_v5` with `--security-type ConfidentialVM`) running Ubuntu 24.04's `cvm` image.

Unit tests: `cd server && uv run pytest`, `cd sdk && pnpm test`.

See [docs/architecture.md](docs/architecture.md) and [docs/roadmap.md](docs/roadmap.md).
