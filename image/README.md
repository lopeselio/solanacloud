# Measured gateway image (Azure confidential VMs)

`build.sh` produces a Gen2 VHD in which **the gateway code is part of the attested measurement**.

```
p1 ESP      shimx64 (Microsoft-signed) → grubx64 (Ubuntu-signed) → vmlinuz (Ubuntu-signed) + initrd
            grub.cfg: root=/dev/mapper/root roothash=<verity root hash> ...
p2 root     squashfs, read-only: Ubuntu 24.04 minimal + Python + the gateway
p3 verity   dm-verity hash tree over p2
```

How the chain is measured, with Secure Boot on:

| What | Measured into | So |
|---|---|---|
| shim, grub, kernel (EFI apps) | PCR 4 | boot chain is fixed |
| every grub command, incl. the kernel command line with `roothash=` | PCR 8 | the verity root hash is fixed |
| kernel, initrd, grub.cfg files | PCR 9 | initrd (which enforces verity) is fixed |
| root filesystem blocks | dm-verity, checked against `roothash` on every read | any change to the gateway, Python or OS breaks the boot |

The SDK's measurement covers SNP launch measurement plus PCRs 0–4, 6–9 and 11–14. Changing a single byte of gateway code therefore changes the measurement, and clients refuse the enclave until the admin approves the new measurement onchain.

The production image has **no login path**: no SSH server, no Azure guest agent, a locked root account and no passwords. `/etc` is read-only, and `/var`, `/tmp` and `/root` are tmpfs in encrypted guest memory. The only listening service is the gateway on 8080. Boot readiness is reported to Azure by a tiny wire-server client (`files/azure-report-ready.py`) instead of the guest agent.

## Build

On an Ubuntu 24.04 x86_64 machine (the builder VM works):

```bash
sudo image/build.sh server /var/tmp/img                                       # production
DEBUG_SSH_PUBKEY="$(cat key.pub)" sudo -E image/build.sh server /var/tmp/img-dbg   # debug: adds SSH + sudo user
```

GPU variant for NCCadsH100v5 (H100 in confidential-computing mode):

```bash
GPU=nvidia sudo -E image/build.sh server /var/tmp/img-gpu
```

It adds NVIDIA's open driver (Canonical-signed modules for the Azure kernel), vLLM (pinned, dependencies resolved as of a fixed date) and the model weights at a pinned Hugging Face revision. All of them sit on the verity root, so the measurement pins the driver, the inference engine and the exact weights. Boot order: `nvidia-persistenced` → `gpu-cc-ready` (refuses unless CC mode is on and devtools mode is off) → `vllm` (127.0.0.1:8001) → gateway (`BACKEND=vllm`, `GPU_ATTESTATION=nvidia`).

`manifest.json` lists the kernel, the verity root hash and the SHA-256 of each component.

**Reproducibility:** two independent builds from the same inputs gave identical kernel, initrd, grub.cfg and root squashfs (verity root hash `e8f84911…`). The script strips Python bytecode and uv install timestamps, links the dbus machine-id, runs dracut in `--reproducible` mode and uses `SOURCE_DATE_EPOCH`. Still missing: apt is not pinned to a snapshot (`snapshot.ubuntu.com`), and uv/Python downloads are not pinned by hash. Builds on different days can therefore differ.

The debug variant has a different root hash and so a different measurement. It cannot pass as production.

## Deploy

Confidential VMs cannot boot from a plain uploaded disk. Use an Azure Compute Gallery image:

```bash
# 1. upload disk.vhd as a page blob (azcopy ... --blob-type PageBlob)
# 2. gallery image definition: --os-state Specialized --hyper-v-generation V2 \
#      --features SecurityType=ConfidentialVMSupported
# 3. az sig image-version create ... --os-vhd-uri <blob>
# 4. az vm create --image <version-id> --specialized \
#      --security-type ConfidentialVM --os-disk-security-encryption-type VMGuestStateOnly \
#      --enable-secure-boot true --enable-vtpm true --size Standard_DC2as_v5
```

Then read the measurement from the first attestation, check it against what you expect, and approve it onchain with `approve_measurement`.

## Known limits

- **Trust on first boot for the measurement value.** Clients cannot yet compute the expected PCR values offline from `manifest.json`; the admin reads them from the first boot. Computing PCR 4/8/9 from the event-log recipe is future work.
- **Runtime compromise.** An attacker who exploits the gateway process gets code execution in RAM. The measurement proves what booted, not what is running now.
