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
 │  Provider[operator] ─ name, reputation written only by the program              │
 │  Session[user, enclave] ─ escrowed lamports, spent, paid, expiry                │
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

## Private sessions (MagicBlock PER)

A session can run inside a MagicBlock Private Ephemeral Rollup, on MagicBlock's TEE validator. Per-request accounting then happens off the base layer and stays private, and only the net result settles on Solana.

| Step | Where | Instruction | Who signs |
|---|---|---|---|
| Open, escrow lamports | base | `open_session` | user |
| Hand the session to the TEE validator | base | `delegate_session` (also pre-funds the permission rent) | user |
| Restrict reads and tx visibility to user + operator | rollup | `create_session_permission` | user or operator |
| Per request: verify the enclave receipt, advance `spent` | rollup | `[Ed25519Program, record_usage]` | operator |
| Optional checkpoint | rollup | `commit_session` | user or operator |
| End the private session | rollup | `close_session_permission`, `undelegate_session` | user or operator |
| Pay the net, refund the rest | base | `close_session` | operator, or user after expiry |

Why this shape:

- **Every writable account in a rollup transaction must be delegated.** So `record_usage` writes only the session: it moves no lamports and doesn't touch the provider. `Session.paid` records what has already been paid out. `close_session` pays `spent - paid` once and credits reputation.
- **While delegated, the base-layer copy is owned by the delegation program.** Settle, top-up and close are refused on it, and nobody can pay out or refund in the middle of a private session.
- **Receipts are checked exactly as on the base layer.** The Ed25519 precompile and instruction introspection run inside the rollup, so the same checks apply: signer pinned at open, this session, monotonic, capped by the deposit.

What stays public: opening (user, enclave, deposit), delegation, and the final committed `spent` with its payout. The number, timing and size of individual requests do not reach the base layer. In the devnet demo, the base copy shows `spent=0` until the end, and a stranger logged in to the TEE can't read the account.

Gaps:

- **Trust in MagicBlock's TEE validator.** We authenticate to it with the signed-challenge login, but we don't yet check its TDX quote against an allowlisted measurement (`verifyTeeRpcIntegrity` checks that the quote is genuine, not which code runs).
- **Liveness.** If the rollup stalls, the session stays delegated and its escrow is locked until it is undelegated. The program has no base-layer timeout of its own.
- **Commit budget.** Without the fee-vault path, a delegation accepts at most ten plain commits, so checkpoints are sparse by design.
- **Linkability.** Who opens a session is visible at open and close. Funding the session wallet privately (next section) hides who stands behind it.

## Unlinkable funding (Phase 4)

A session's user doesn't have to be the wallet that pays. `sdk/src/payments.ts` funds a fresh session wallet through MagicBlock's Private Payments API on the TEE cluster (`devnet-private`):

```
main wallet ──(Solana tx: deposit into a shared queue vault; recipient encrypted)──▶ queue [WSOL, TEE validator]
queue ──(TEE rollup crank: pieces released after random 5–30 s delays)──▶ Solana payouts from the vault
                                                                      ──▶ session wallet (native SOL)
session wallet ── open / delegate / private session / close ──▶ enclave   (as in the previous section)
session wallet ──(same private route)──▶ main wallet                    (refund)
```

`pnpm -C sdk unlinkable-demo` runs it on devnet against the live enclave. In the last run, 0.06 SOL reached a fresh wallet in three 0.02 SOL pieces 12–15 s after the send. The wallet then ran a two-request private session, and the 0.047 SOL refund reached the main wallet in two pieces about 8 s after its send. Every Solana transaction that touched the session wallet together names 45 accounts, and the main wallet is not one of them. What we checked:

- **Solana.** The funding transaction doesn't name the recipient. The payouts are signed by the TEE validator and name neither sender nor sender-specific accounts. They share only infrastructure with the deposit: the validator, the queue vault, the rent PDA and the program config.
- **The TEE rollup.** The rollup's RPC needs a signed-challenge login, but any key can log in. For a stranger's key it returns each transaction reduced to three keys: the validator, MagicRoot and the address asked about. The enqueue (naming the sender) and the release (naming the recipient) share nothing else.
- **Not the public rollups.** The same API on a public cluster (`devnet`) also hides the recipient on Solana, but its rollup transaction names sender and recipient in cleartext, and anyone can read it over the public RPC. `payments.ts` defaults to the private cluster for that reason.

Wrapped SOL goes out as native lamports to a plain wallet when a piece covers rent, so the session wallet can pay its own fees on arrival. No unwrap and no fee sponsor are needed.

Gaps:

- **Timing and amounts.** Unlinkability holds only within the set of transfers moving through the queue at the same time. On devnet that set is close to empty, so the send time and the matching amount (0.06 out, 3 × 0.02 in) link the two sides. For real cover, use round denominations, more pieces and delays of minutes to hours (up to 31 days), and don't open the session the moment the funds land.
- **The crank.** On devnet-private the queue's recurring crank was not running, and the API's `/transfer-queue/ensure-crank` route fails with "Missing token query param". Transfers sat in the queue for over 30 minutes until we called `ensureTransferQueueCrank` on the rollup ourselves. `payments.ts` now does that from a throwaway key after each send and while waiting.
- **Cost.** A private wrapped-SOL transfer costs about 0.0046 SOL in rent and fees on top of the amount, or about 0.0092 SOL from a fresh wallet (wrapped-SOL account plus delegated shuttle).
- **Trust.** The recipient is hidden from Solana and from other rollup users, not from MagicBlock's TEE validator. As with private sessions, we don't yet check that validator's TDX quote against an allowlist.
- **The operator still sees the session wallet.** It serves the session and is paid at close, as it would be for any user. It learns nothing about the funding wallet.

## Prepaid credit (x402 and Helius Privacy Rings)

Instead of an escrowed session, a client can buy credit up front and spend it at one enclave. The operator's billing service (`billing/`) sells it and accepts two payment methods:

| Method | Payment | What the chain shows |
|---|---|---|
| x402 (`exact` scheme) | USDC on devnet, signed by the payer and settled by an x402 facilitator (x402.org, which also pays the fee) | payer, operator and amount |
| RingPay ([ringstack](https://github.com/lopeselio/ringstack)) | a Helius Privacy Rings transfer from the payer's private balance, with the quote's order id in the encrypted memo | payer and operator (default ring), not the amount, the asset or the order |

```
client ── POST /v1/credits {credit id, lamports} ──▶ billing     402: x402 quote + ringpay: request
client ── pay (x402 USDC, or private ring transfer) ──▶ Solana
client ── POST /v1/credits + PAYMENT-SIGNATURE | RingPay-Payment ──▶ billing
           x402: facilitator verifies and settles     RingPay: operator decrypts its own output (viewing key),
                                                       checks amount, asset and the order nonce, consumes it
billing ── grant: "ai-cloud-credit:v1" | credit | enclave signer | lamports | expires, signed by the operator
client ── chat + X-AI-Cloud-Credit: grant ──▶ enclave (attested TLS)
           checks the operator's signature (CREDIT_ISSUERS), this enclave, expiry, credit left; bills receipts under the credit id
```

The credit id is 32 random bytes chosen by the client per purchase, so one wallet's purchases share no id. The billing service never sees prompts, and the enclave never sees the payment. `pnpm -C billing credits-demo` runs it against a local gateway. In the last run, an x402 payment of 0.003 USDC settled in 2.8 s and bought 20,000 lamports of credit. The gateway served 63 requests and answered the 64th with 402 "credit used up". With RingPay, a private transfer of 20,000 lamports from a 0.003 SOL shielded balance confirmed in 10.5 s and bought the same credit, with the same 63 requests served. That transaction ([3LM2nCSJ…](https://explorer.solana.com/tx/3LM2nCSJsaXVkssHa1PG9XPVDXoDmvXzusJUxc4qNfkjswdC1iEjA2tPdmPSnWhCVKVBQnNWFWnsHW7WeNXMMkYJ?cluster=devnet)) shows the payer signing a call to the ring program and moving only fees and pool rent; no 20,000-lamport transfer to the operator is visible.

Trade-offs against escrowed sessions:

- **No refund guarantee.** Credit is paid to the operator up front. Unused credit expires with the grant (24 h by default), and nothing onchain caps what the operator keeps.
- **No onchain or PER record.** Spend is tracked in the enclave's memory, so a gateway restart resets it, in the user's favour. Per-request accounting stays private because it never leaves the enclave. MagicBlock PER is not involved in this path. It remains the option when the user wants an escrow.
- **Overshoot.** The gateway checks the remaining credit before each request, so the last request can go past the grant by its own cost. Concurrent requests can do the same.
- **Linking.** The billing service learns which payer bought which credit id, and the enclave sees that id on every request. With x402 the payer is public anyway. With RingPay the payer and operator addresses are visible in the default ring, but the amount is not. Hiding the payer too needs an anonymous custom ring, or a session wallet funded through MagicBlock's private payments.
- **Pricing.** Credit is in lamports, as the enclave bills. x402 converts at the operator's rate (`USDC_PER_SOL`). RingPay is paid in SOL, one to one.
- **Not deployed.** The production gateway image predates credit grants. They need a rebuilt image, with `CREDIT_ISSUERS` in its measured service unit, and a newly approved measurement.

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

The VCEK must belong to the reporting chip and TCB: its hwID extension must equal the report's `chip_id` (a masked chip ID is refused), and its bootloader, TEE, SNP and microcode extensions must equal `reported_tcb`. Otherwise a genuine VCEK for another chip, or for older firmware, could vouch for the report. `reported_tcb` must also meet a floor per processor line, taken from CCF's SNP guide ("reasonable minimum values" as of March 2026): Milan `db18000000000004` (microcode 0xDB, SNP 0x18, matching AMD-SB-3019) and Genoa `541700000000000a`. The production DCasv5 VM reports Milan microcode 0xDB, SNP 0x18, exactly the floor.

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

Online, when connecting, the SDK also checks each GPU with NVIDIA's services, as nvtrust's verifier does (`checkGpuOnline`, on by default):

- **Reference values (RIMs).** It fetches the driver RIM (`NV_GPU_DRIVER_GH100_<driver>`) and the VBIOS RIM (`NV_GPU_VBIOS_<project>_<project sku>_<chip sku>_<vbios>`) from `rim.attestation.nvidia.com`. Each is a SWID document signed with XML-DSig (ECDSA P-384). Its chain must end at NVIDIA's CoRIM signing root, pinned from nvtrust, and every certificate must be valid. Each active measurement index `i` must match report block `i+1` against one of the listed alternatives. Golden values are read from the parsed DOM, so a comment, which canonicalization drops from the signed bytes, can't add one. NVIDIA's sample report matches all 33 active values (driver 550.90.07, VBIOS 96.00.9F.00.01).
- **Revocation (OCSP).** It asks `ocsp.ndis.nvidia.com` about the GPU's BROM, Provisioner ICA and GH100 Identity certificates, and about each RIM's signer, L3 and GH100 CA. Requests use a SHA-384 CertID and a fresh nonce. A response must echo the nonce, be signed by the issuer or by a responder certificate the issuer signed for OCSP signing, and be current. Anything but "good" fails the connection. NVIDIA's responder doesn't cover the FMC leaf, which the GPU derives at boot.

Before vLLM can start, `gpu-cc-ready.service` checks that CC mode is on and developer-tools mode is off, then sets the GPU ready state. It is part of the measured image, so a client that accepts the measurement also gets that check. The image also pins the NVIDIA driver, vLLM and the exact model weights.

## Known gaps

- **Application code is measured only on the image path.** Gateways deployed with `deploy/azure/deploy.sh` onto a stock VM are not measured; root can change their code. Gateways booted from `image/` (dm-verity root, root hash in the PCR 8 command line) are measured. Only approve measurements from the image path. See `image/README.md`.
- **The expected measurement is learned on first boot.** It is not yet computed offline from the reproducible build manifest.
- **Microsoft's paravisor is in the trusted computing base.** This is inherent to Azure confidential VMs. Its measurement is part of ours.
- **AMD Milan and Genoa roots are pinned**, but there is no Genoa hardware fixture yet; the first H100 VM provides one.
- **AMD certificates are not checked for revocation.** AMD publishes CRLs for the ASK and VCEKs; the SDK doesn't fetch them yet. The TCB floor covers the firmware bugs AMD has published so far.
- **RIMs for older NVIDIA drivers expire.** NVIDIA re-signs RIMs for supported drivers only. The RIM for driver 550.90.07 (NVIDIA's sample report) has a signer that expired on 2026-06-01, so a GPU on that driver fails the online check. Pick a driver whose RIM is currently signed.
- **GPU evidence is tied to this VM by the measured gateway code, not by the hardware.** The report_data nonce is public, so the hardware alone does not stop a different GPU elsewhere from attesting to it. The measured gateway only asks its own GPUs, and CC mode encrypts the CPU–GPU link.
- The enclave's receipt ledger is in memory. If the enclave restarts, its cumulative count starts over and falls below what has already been recorded, so newer receipts are rejected as non-monotonic until it catches up. Private sessions keep the recorded spend in the rollup, but the enclave still needs to resume from it.
- If the enclave key (the TEE) is compromised, it can sign for anything up to the escrow. That is why the measurement allowlist and real attestation matter.
- Session PDAs link the session wallet to an enclave. Private sessions hide per-request usage (Phase 3), and private funding hides which wallet stands behind the session wallet (Phase 4), within the limits listed there.
