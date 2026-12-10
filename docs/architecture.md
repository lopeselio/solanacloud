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
4. **Receipts.** Every response carries an ed25519 receipt signed by the enclave key. The receipt has a fixed 147-byte layout:

   ```
   "ai-cloud-receipt:v2" | session | sha256(request) | sha256(response) |
   prompt_tokens | completion_tokens | cost | cumulative_cost   (u64 LE)
   ```

   The client checks every receipt against what it sent and received, and against the onchain price.
5. **Settlement.** The operator sends `[Ed25519Program(verify receipt), settle_usage]` in one transaction. The runtime checks the signature. `settle_usage` then reads that instruction back from the instructions sysvar and requires the following:
   - the signer is the `Session.signer` pinned at open time,
   - the receipt names this session,
   - the cumulative cost is at least the current spend and at most the deposit.

   The operator can therefore only claim what the attested enclave signed for. A replayed older receipt is rejected.

## Known gaps

- The attestation is a stub, so the operator could forge it. *(Phase 2, next)*
- The receipt ledger is in memory. If the enclave restarts, its cumulative count starts over and falls below what has already been settled, so the operator cannot settle older usage until it catches up. Phase 3 moves the ledger into a PER.
- If the enclave key (the TEE) is compromised, it can sign for anything up to the escrow. That is why the measurement allowlist and real attestation matter.
- Payments are public SOL transfers, and session PDAs link users to enclaves. Fixing this is the privacy work in Phases 3 and 4.
