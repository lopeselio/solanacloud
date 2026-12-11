# Roadmap

| Phase | Goal | Done when |
|---|---|---|
| 1 ✅ | OpenAI-compatible gateway, stub attestation, Anchor registry + escrow, TS SDK | SDK runs end to end on localnet with the echo backend |
| 2a ✅ | Onchain ed25519 receipt checks in `settle_usage` | A forged, tampered, replayed or misdirected receipt is rejected onchain |
| 2b ✅ | Real Azure SEV-SNP confidential VM; SDK verifies AMD root → SNP report → vTPM quote → PCRs | Real evidence verifies, and every tampered link is rejected (tested against captured hardware evidence) |
| 2c-1 ✅ | Attested TLS: enclave-generated key bound into report_data; SDK pins it | MITM or a TLS proxy outside the enclave is refused (tested); demo runs over HTTPS against Azure |
| 2c-2 ✅ | Measured, reproducible app image: dm-verity root, root hash on the grub cmdline (PCR 8), no login path; bit-for-bit reproducible builds | Prod and debug images attest different measurements; the demo runs against the production image |
| 2c-3 | Offline measurement prediction from the build manifest; apt snapshot pinning. Done: VCEK bound to chip and TCB, minimum TCB per processor line; NVIDIA RIM and OCSP checks for GPUs | Anyone can rebuild the image and compute the measurement to approve |
| 2d | Confidential H100 (NCCadsH100v5, quota approved in westeurope) + NVIDIA GPU attestation + vLLM. Done: SDK verifier (tested on NVIDIA's sample report), gateway NVML collection, GPU image variant. Pending: first boot on an H100 | A real model is served with GPU evidence verified by the SDK |
| 2e ✅ | Marketplace on devnet: Provider accounts with program-written reputation (sessions, verified settlements, lamports earned); SDK discovery, ranking and routing past enclaves that fail attestation; solanacloud.dev shows live listings and checks the enclave is listed under an approved measurement | An impostor listing the approved image at a lower price is skipped; reputation only moves on verified receipts. Known gap: a provider can inflate reputation by paying itself |
| 3 ✅ | Sessions moved onto a MagicBlock Private Ephemeral Rollup (devnet TEE validator): per-request receipts verified and recorded in the rollup, readable only by user and operator; net settlement on L1 at close | Per-request accounting happens in the PER; only net settlement reaches L1 (`pnpm -C sdk private-demo`: 3 requests, 1 payout, base copy unchanged until commit). Open: TDX quote allowlist, rollup liveness fallback, enclave ledger persistence |
| 4 ✅ | Private payments: session wallets funded and refunded through MagicBlock's Private Payments API on the TEE cluster (queued, split, delayed WSOL paid out as native SOL) | You cannot link a funding wallet to an enclave usage session onchain (`pnpm -C sdk unlinkable-demo`: no Solana transaction touching the session wallet names the main wallet; the TEE rollup shows strangers only redacted transactions). Open: timing and amount correlation in a small anonymity set, TEE validator allowlist |
| 4b | Prepaid credit: a billing service sells per-enclave credit over x402 (USDC on devnet) and RingPay (Helius Privacy Rings via ringstack); the enclave enforces operator-signed grants. Done: x402 end to end on devnet against a local gateway. Pending: RingPay run on devnet (needs a Helius API key), gateway image rebuild | `pnpm -C billing credits-demo` buys credit, spends it, and the gateway refuses once it is used up; with RingPay the amount is not visible onchain |

## Cost notes (rough guesses; check them before relying on them)

- GPU is nearly the whole bill. One confidential H100 running 24/7 likely costs a few thousand USD a month.
- Onchain costs at experiment scale (rent plus transactions) are probably tens of USD a month.
