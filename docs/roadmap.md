# Roadmap

| Phase | Goal | Done when |
|---|---|---|
| 1 | OpenAI-compatible gateway, stub attestation, Anchor registry + escrow, TS SDK | SDK runs end to end on localnet with the echo backend |
| 2 | Real confidential VM (Azure NCC H100 v5 / Phala); real TDX + NVIDIA attestation verification in the SDK; onchain ed25519 receipt checks in `settle` | A forged receipt or quote is rejected |
| 3 | Sessions and routing moved onto a MagicBlock Private Ephemeral Rollup; batched settlement to L1 | Per-request accounting happens in the PER; only net settlement reaches L1 |
| 4 | Private payments layer (evaluate Helius' offering, confidential tokens, or similar) | You cannot link a funding wallet to an enclave usage session onchain |

## Cost notes (rough guesses; check them before relying on them)

- GPU is nearly the whole bill. One confidential H100 running 24/7 likely costs a few thousand USD a month.
- Onchain costs at experiment scale (rent plus transactions) are probably tens of USD a month.
