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

## Attested TLS

At startup the gateway generates a P-256 TLS key and a self-signed certificate on tmpfs, inside encrypted guest memory. The SHA-256 of the certificate's public key (SPKI) is bound into every attestation:

```
report_data = sha256(signer_pubkey ‖ sha256(tls_spki) ‖ nonce)
```

The SDK fetches the attestation over a connection that records the server's key. It verifies the hardware evidence, then requires that key to equal the attested `tls_spki_sha256`. All later requests go through a transport that refuses any other key. TLS session resumption is disabled, because a resumed handshake carries no certificate to check. So a man-in-the-middle, or a TLS proxy outside the enclave, cannot read prompts: its key would not be the attested one.

## Azure SEV-SNP attestation (`tee: "azure-snp"`)

Azure confidential VMs (DCasv5 now; NCCadsH100v5 for GPUs) run a Microsoft paravisor (HCL) under the guest. The evidence chain is:

```
AMD ARK (pinned in sdk/src/amd-roots.ts)
  └─ ASK ─ VCEK                    (served by Azure THIM, identical to AMD KDS)
            └─ SNP report          ECDSA P-384, debug policy must be off
                 REPORT_DATA[0:32] = sha256(runtime JSON)
                   ├─ "user-data"  = report_data = sha256(signer ‖ sha256(tls_spki) ‖ nonce)
                   └─ "HCLAkPub"   vTPM attestation key
                        └─ TPM2 quote (qualifying data = report_data)
                             └─ PCRs 0-4, 6-9, 11-14
measurement = sha256(SNP launch measurement ‖ PCR values)
```

PCR 5 (boot config) and PCR 10 (IMA) change across reboots, so they are excluded. With the measured image (`image/`), PCR 8 carries the kernel command line, which includes the dm-verity root hash of the gateway's filesystem. So the measurement also pins the gateway code, Python and OS userland. The measurement covers the paravisor, firmware, bootloader, kernel and initrd. It changes when any of those change, for example after a kernel update. When that happens the admin must approve the new measurement onchain.

## NVIDIA H100 attestation (GPU VMs)

On NCCadsH100v5 VMs, the gateway runs with `GPU_ATTESTATION=nvidia` and adds one entry per GPU to the azure-snp evidence:

```
NVIDIA Device Identity CA (pinned in sdk/src/nvidia-roots.ts)
  └─ GH100 Identity ─ Provisioner ICA ─ GSP BROM ─ GSP FMC leaf (FWID extension)
       └─ SPDM GET_MEASUREMENTS request ‖ response, ECDSA P-384
            request nonce = report_data       (same binding as the CPU evidence)
            64 measurement blocks             (firmware, VBIOS, driver-loaded state)
            opaque FWID = leaf certificate FWID
gpu measurement = sha256(measurement blocks, in index order)
measurement     = sha256(cpu measurement ‖ gpu measurement 0 ‖ …)
```

Before vLLM can start, `gpu-cc-ready.service` checks that CC mode is on and developer-tools mode is off, then sets the GPU ready state. It is part of the measured image, so a client that accepts the measurement also gets that check. The image also pins the NVIDIA driver, vLLM and the exact model weights.

## Known gaps

- **Application code is measured only on the image path.** Gateways deployed with `deploy/azure/deploy.sh` onto a stock VM are not measured; root can change their code. Gateways booted from `image/` (dm-verity root, root hash in the PCR 8 command line) are measured. Only approve measurements from the image path. See `image/README.md`.
- **The expected measurement is learned on first boot.** It is not yet computed offline from the reproducible build manifest.
- **Microsoft's paravisor is in the trusted computing base.** This is inherent to Azure confidential VMs. Its measurement is part of ours.
- **Minimum TCB versions are not enforced**, and the VCEK certificate's chip and TCB extensions are not compared with the report.
- **AMD Milan and Genoa roots are pinned**, but there is no Genoa hardware fixture yet; the first H100 VM provides one.
- **GPU measurements are not compared with NVIDIA's reference values (RIMs), and GPU certificates are not checked for revocation (OCSP).** The GPU measurement is approved onchain like the CPU one. A GPU with different VBIOS firmware therefore gives a different measurement that needs approval.
- **GPU evidence is tied to this VM by the measured gateway code, not by the hardware.** The report_data nonce is public, so the hardware alone does not stop a different GPU elsewhere from attesting to it. The measured gateway only asks its own GPUs, and CC mode encrypts the CPU–GPU link.
- The receipt ledger is in memory. If the enclave restarts, its cumulative count starts over and falls below what has already been settled, so the operator cannot settle older usage until it catches up. Phase 3 moves the ledger into a PER.
- If the enclave key (the TEE) is compromised, it can sign for anything up to the escrow. That is why the measurement allowlist and real attestation matter.
- Payments are public SOL transfers, and session PDAs link users to enclaves. Fixing this is the privacy work in Phases 3 and 4.
