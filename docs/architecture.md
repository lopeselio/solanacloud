# Architecture

```
 ┌──────────────┐   1. fetch attestation (nonce)   ┌──────────────────────────────┐
 │  Client SDK  │ ───────────────────────────────▶ │  Enclave (TDX + H100 CC)     │
 │  (TS)        │ ◀── quote{measurement, signer} ─ │  ai_cloud_server (FastAPI)   │
 │              │                                  │      └─▶ vLLM                │
 │  2. check    │   3. chat completion             │                              │
 │  onchain  ───┼─────────────────────────────────▶│  signs receipt with key      │
 │  registry    │ ◀── response + signed receipt ── │  generated inside the TEE    │
 └──────┬───────┘                                  └──────────────┬───────────────┘
        │ open_session (escrow)                                   │ settle(cumulative)
        ▼                                                         ▼
 ┌─────────────────────────────────────────────────────────────────────────────────┐
 │ Solana program `ai_cloud`                                                       │
 │  Config ─ admin                                                                 │
 │  Measurement[hash] ─ approved enclave image (reproducible build → measurement)  │
 │  Enclave[operator] ─ signer pubkey, measurement, model, price                   │
 │  Session[user, enclave] ─ escrowed lamports, spent, expiry                      │
 └─────────────────────────────────────────────────────────────────────────────────┘
```

## Trust model

1. **Measurement allowlist (onchain).** The admin approves a measurement: the hash of the enclave image, built reproducibly. Anyone can rebuild the image and check the hash.
2. **Enclave registration (onchain).** An operator registers an enclave that runs an approved measurement. Registration includes the receipt-signing pubkey that was generated inside the TEE.
3. **Attestation (offchain, by the client).** Before sending a prompt, the SDK:
   - fetches a fresh attestation with a client nonce,
   - verifies the quote (Phase 1 is a stub; later phases verify the real Intel TDX and NVIDIA quote chains),
   - checks that the quote's measurement and signer match the enclave's onchain record.
4. **Receipts.** Every response carries an ed25519 receipt, signed by the enclave key, over `(request_hash, response_hash, tokens, cumulative_cost)`. The operator settles cumulative cost onchain. A user's loss is capped by the session escrow.

## Known gaps (Phase 1)

- The attestation is a stub, so the operator could forge it.
- `settle` trusts the operator up to the escrow cap. Next step: verify the enclave receipt onchain using ed25519 instruction introspection.
- Payments are public SOL transfers, and session PDAs link users to enclaves. Fixing this is the privacy work in Phases 3 and 4.
