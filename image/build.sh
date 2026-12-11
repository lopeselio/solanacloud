#!/usr/bin/env bash
# Build the measured gateway image for Azure confidential VMs.
#
#   sudo image/build.sh <server-src-dir> [out-dir]
#   DEBUG_SSH_PUBKEY="ssh-ed25519 ..." sudo -E image/build.sh ...   # debug variant
#   GPU=nvidia sudo -E image/build.sh ...                           # H100 variant
#
# The GPU variant adds NVIDIA's open driver (Canonical-signed modules for the
# Azure kernel), vLLM in its own venv and the model weights. Everything sits
# on the verity root, so the measurement also pins the driver, vLLM and the
# exact weights.
#
# Runs on Ubuntu 24.04 (x86_64). Produces <out>/disk.vhd, a Gen2 fixed VHD:
#
#   p1 ESP     shim (MS-signed) → grub (Ubuntu-signed) → signed kernel + initrd
#   p2 root    squashfs, read-only, contains the gateway
#   p3 verity  dm-verity hash tree for p2
#
# The verity root hash is on the kernel command line in grub.cfg. Grub
# measures the command line into PCR 8 and the kernel and initrd into PCR 9,
# so any change to the gateway code changes the attested measurement.
set -euo pipefail

SERVER_SRC=$(realpath "${1:?usage: build.sh <server-src-dir> [out-dir]}")
OUT=$(realpath -m "${2:-/var/tmp/ai-cloud-image}")
HERE=$(cd "$(dirname "$0")" && pwd)
SUITE=noble
MIRROR=http://azure.archive.ubuntu.com/ubuntu

# Fixed identifiers so the same inputs give the same disk layout.
ESP_ID=A1C10D00                     # vfat volume id → fs-uuid A1C1-0D00
ESP_UUID=A1C1-0D00
DISK_GUID=6a1c10d0-0000-4000-8000-000000000000
ESP_PARTUUID=6a1c10d0-0000-4000-8000-000000000001
ROOT_PARTUUID=6a1c10d0-0000-4000-8000-000000000002
VERITY_PARTUUID=6a1c10d0-0000-4000-8000-000000000003
VERITY_SALT=00000000000000000000000000000000000000000000000000000000a1c10d00
VERITY_UUID=6a1c10d0-0000-4000-8000-0000000000aa
export SOURCE_DATE_EPOCH=${SOURCE_DATE_EPOCH:-1767225600}  # 2026-01-01

GPU=${GPU:-none}
NVIDIA_DRIVER=595
VLLM_VERSION=0.33.0
PYPI_SNAPSHOT=2026-11-20T00:00:00Z  # uv resolves vLLM's dependencies as of this date
MODEL_REPO=Qwen/Qwen3-4B-Instruct-2507
MODEL_REVISION=cdbee75f17c01a7cc42f958dc650907174af0554
MODEL_NAME=qwen3-4b-instruct
[[ $GPU == none || $GPU == nvidia ]] || { echo "GPU must be none or nvidia" >&2; exit 1; }

log() { printf '\n==> %s\n' "$*"; }

[[ $EUID -eq 0 ]] || { echo "run as root" >&2; exit 1; }

log "host tools"
DEBIAN_FRONTEND=noninteractive apt-get -qq install -y \
  debootstrap squashfs-tools cryptsetup-bin gdisk dosfstools mtools qemu-utils rsync >/dev/null

ROOTFS=$OUT/rootfs
cleanup() {
  for m in dev/pts dev proc sys; do mountpoint -q "$ROOTFS/$m" && umount -l "$ROOTFS/$m"; done
  return 0
}
trap cleanup EXIT
cleanup
rm -rf "$OUT" && mkdir -p "$OUT"

log "debootstrap $SUITE"
debootstrap --variant=minbase --components=main,restricted,universe \
  --include=systemd,systemd-sysv,udev,dbus,ca-certificates \
  "$SUITE" "$ROOTFS" "$MIRROR" >/dev/null

# NVIDIA's server driver user space lives in multiverse; CPU images don't need it.
COMPONENTS="main restricted universe$([[ $GPU == nvidia ]] && echo " multiverse" || true)"
cat > "$ROOTFS/etc/apt/sources.list" <<EOF
deb $MIRROR $SUITE $COMPONENTS
deb $MIRROR $SUITE-updates $COMPONENTS
deb $MIRROR $SUITE-security $COMPONENTS
EOF

for m in dev dev/pts proc sys; do mount --bind "/$m" "$ROOTFS/$m"; done
cp /etc/resolv.conf "$ROOTFS/etc/resolv.conf"
in_root() { chroot "$ROOTFS" /usr/bin/env -i PATH=/usr/sbin:/usr/bin:/sbin:/bin HOME=/root \
  DEBIAN_FRONTEND=noninteractive SOURCE_DATE_EPOCH="$SOURCE_DATE_EPOCH" "$@"; }

log "dracut config (verity root, no host-only)"
mkdir -p "$ROOTFS/etc/dracut.conf.d"
cat > "$ROOTFS/etc/dracut.conf.d/90-ai-cloud.conf" <<'EOF'
hostonly="no"
add_dracutmodules+=" systemd systemd-veritysetup dm "
add_drivers+=" squashfs dm-verity hv_vmbus hv_storvsc hv_netvsc sd_mod "
omit_drivers+=" nvidia nvidia_uvm nvidia_drm nvidia_modeset nvidia_peermem "
EOF

log "packages"
in_root apt-get -qq update
# dracut first, so the kernel's postinst builds a dracut initrd (not initramfs-tools).
in_root apt-get -qq install -y --no-install-recommends dracut >/dev/null
in_root apt-get -qq install -y --no-install-recommends \
  linux-image-azure shim-signed grub-efi-amd64-signed \
  systemd-resolved tpm2-tools iproute2 curl libcryptsetup12 >/dev/null
[[ -d $ROOTFS/usr/lib/dracut/modules.d ]] && ls "$ROOTFS/usr/lib/dracut/modules.d" | grep -q veritysetup \
  || { echo "dracut has no systemd-veritysetup module" >&2; exit 1; }

if [[ $GPU == nvidia ]]; then
  log "NVIDIA $NVIDIA_DRIVER open driver (signed modules for linux-azure)"
  in_root apt-get -qq install -y --no-install-recommends \
    "linux-modules-nvidia-$NVIDIA_DRIVER-server-open-azure" \
    "nvidia-utils-$NVIDIA_DRIVER-server" "nvidia-compute-utils-$NVIDIA_DRIVER-server" \
    "libnvidia-compute-$NVIDIA_DRIVER-server" \
    gcc libc6-dev >/dev/null   # Triton compiles a small C launcher at runtime
  ls "$ROOTFS"/lib/modules/*-azure/kernel/nvidia-*/nvidia.ko* >/dev/null \
    || { echo "no prebuilt nvidia.ko for the azure kernel" >&2; exit 1; }
fi

log "gateway"
rsync -a --delete --exclude .venv --exclude .keys --exclude __pycache__ --exclude .pytest_cache \
  --exclude tests "$SERVER_SRC/" "$ROOTFS/opt/ai-cloud-server/"
in_root sh -c 'curl -LsSf https://astral.sh/uv/install.sh | env UV_INSTALL_DIR=/usr/local/bin sh >/dev/null'
EXTRAS=$([[ $GPU == nvidia ]] && echo "--extra gpu" || true)
in_root sh -c "cd /opt/ai-cloud-server && UV_PYTHON_INSTALL_DIR=/opt/uv-python \
  UV_CACHE_DIR=/tmp/uv-cache /usr/local/bin/uv sync --frozen --no-dev -q $EXTRAS"
if [[ $GPU == nvidia ]]; then
  log "vLLM $VLLM_VERSION + $MODEL_REPO@$MODEL_REVISION"
  in_root sh -c "export UV_PYTHON_INSTALL_DIR=/opt/uv-python UV_CACHE_DIR=/tmp/uv-cache
    /usr/local/bin/uv venv -q --python 3.12 /opt/vllm
    /usr/local/bin/uv pip install -q --python /opt/vllm/bin/python \
      --exclude-newer $PYPI_SNAPSHOT vllm==$VLLM_VERSION
    /opt/vllm/bin/hf download $MODEL_REPO --revision $MODEL_REVISION \
      --local-dir /opt/models/$MODEL_NAME >/dev/null"
  rm -rf "$ROOTFS/opt/models/$MODEL_NAME/.cache"   # download metadata with timestamps
fi
rm -f "$ROOTFS/usr/local/bin/uv" "$ROOTFS/usr/local/bin/uvx"
rm -rf "$ROOTFS/tmp/uv-cache"
# Reproducibility: bytecode embeds timestamps (the root is read-only and
# PYTHONDONTWRITEBYTECODE=1, so none is needed), and uv records an install time.
find "$ROOTFS/opt" -name __pycache__ -prune -exec rm -rf {} +
for d in "$ROOTFS"/opt/{ai-cloud-server/.venv,vllm}/lib/python3*/site-packages/*.dist-info; do
  [[ -f $d/uv_cache.json ]] || continue
  rm -f "$d/uv_cache.json" && sed -i '/uv_cache.json/d' "$d/RECORD"
done

log "system config"
install -m 644 "$HERE/files/ai-cloud-gateway.service"   "$ROOTFS/etc/systemd/system/"
install -m 644 "$HERE/files/azure-report-ready.service" "$ROOTFS/etc/systemd/system/"
install -m 755 "$HERE/files/azure-report-ready.py"      "$ROOTFS/usr/local/sbin/azure-report-ready"
install -m 644 "$HERE/files/10-azure.network"           "$ROOTFS/etc/systemd/network/"
install -m 644 "$HERE/files/fstab"                      "$ROOTFS/etc/fstab"
echo ai-cloud-enclave > "$ROOTFS/etc/hostname"
: > "$ROOTFS/etc/machine-id"   # systemd provides a transient one on a read-only root
rm -f "$ROOTFS/var/lib/dbus/machine-id" && ln -s /etc/machine-id "$ROOTFS/var/lib/dbus/machine-id"
ln -sf /run/systemd/resolve/stub-resolv.conf "$ROOTFS/etc/resolv.conf"
in_root systemctl enable -q systemd-networkd systemd-resolved ai-cloud-gateway azure-report-ready
in_root passwd -l root >/dev/null

if [[ $GPU == nvidia ]]; then
  log "GPU services"
  sub() { sed -e "s/@MODEL_NAME@/$MODEL_NAME/g" -e "s/@MODEL_DIR@/$MODEL_NAME/g" "$1"; }
  [[ -f $ROOTFS/lib/systemd/system/nvidia-persistenced.service ]] \
    || { echo "nvidia-persistenced.service missing" >&2; exit 1; }
  mkdir -p "$ROOTFS/etc/systemd/system/nvidia-persistenced.service.d" \
           "$ROOTFS/etc/systemd/system/ai-cloud-gateway.service.d"
  install -m 644 "$HERE/files/gpu/nvidia-persistenced-cc.conf" \
    "$ROOTFS/etc/systemd/system/nvidia-persistenced.service.d/cc.conf"
  install -m 644 "$HERE/files/gpu/gpu-cc-ready.service" "$ROOTFS/etc/systemd/system/"
  sub "$HERE/files/gpu/vllm.service" > "$ROOTFS/etc/systemd/system/vllm.service"
  sub "$HERE/files/gpu/gateway-gpu.conf" > "$ROOTFS/etc/systemd/system/ai-cloud-gateway.service.d/gpu.conf"
  in_root systemctl enable -q nvidia-persistenced gpu-cc-ready vllm
fi

if [[ -n ${DEBUG_SSH_PUBKEY:-} ]]; then
  log "DEBUG variant: openssh + debug user (different measurement)"
  in_root apt-get -qq install -y --no-install-recommends openssh-server sudo >/dev/null
  in_root useradd -m -s /bin/bash -G sudo debug
  mkdir -p "$ROOTFS/home/debug/.ssh"
  echo "$DEBUG_SSH_PUBKEY" > "$ROOTFS/home/debug/.ssh/authorized_keys"
  in_root chown -R debug:debug /home/debug/.ssh
  echo "debug ALL=(ALL) NOPASSWD:ALL" > "$ROOTFS/etc/sudoers.d/debug"
  in_root ssh-keygen -A
  in_root systemctl enable -q ssh
  echo debug > "$OUT/VARIANT"
else
  echo production > "$OUT/VARIANT"
fi
[[ $GPU == nvidia ]] && sed -i 's/$/-gpu/' "$OUT/VARIANT"

KVER=$(basename "$(ls -1 "$ROOTFS"/boot/vmlinuz-*-azure | sort -V | tail -1)" | sed 's/^vmlinuz-//')
log "initrd for $KVER"
in_root dracut --force --quiet --reproducible --kver "$KVER" "/boot/initrd.img-$KVER"
cp "$ROOTFS/boot/vmlinuz-$KVER" "$OUT/vmlinuz"
cp "$ROOTFS/boot/initrd.img-$KVER" "$OUT/initrd.img"
cp "$ROOTFS/usr/lib/shim/shimx64.efi.signed.latest" "$OUT/BOOTX64.EFI" 2>/dev/null \
  || cp "$ROOTFS/usr/lib/shim/shimx64.efi.signed" "$OUT/BOOTX64.EFI"
cp "$ROOTFS/usr/lib/shim/mmx64.efi" "$OUT/mmx64.efi"
cp "$ROOTFS/usr/lib/grub/x86_64-efi-signed/grubx64.efi.signed" "$OUT/grubx64.efi"

in_root apt-get -qq clean
rm -rf "$ROOTFS"/var/lib/apt/lists/* "$ROOTFS"/var/log/* "$ROOTFS"/var/cache/*
cleanup

log "root squashfs + verity"
# Timestamps come from SOURCE_DATE_EPOCH (mksquashfs reads it itself).
mksquashfs "$ROOTFS" "$OUT/root.sqfs" -noappend -quiet -comp zstd -e boot
veritysetup format "$OUT/root.sqfs" "$OUT/verity.img" \
  --salt "$VERITY_SALT" --uuid "$VERITY_UUID" > "$OUT/verity.txt"
ROOTHASH=$(awk '/^Root hash:/ {print $3}' "$OUT/verity.txt")

log "ESP"
sed -e "s/@ESP_UUID@/$ESP_UUID/" -e "s/@ROOTHASH@/$ROOTHASH/" \
    -e "s/@ROOT_PARTUUID@/$ROOT_PARTUUID/" -e "s/@VERITY_PARTUUID@/$VERITY_PARTUUID/" \
    "$HERE/files/grub.cfg.in" > "$OUT/grub.cfg"
ESP_MB=256
truncate -s ${ESP_MB}M "$OUT/esp.img"
mkfs.vfat -F 32 -i "$ESP_ID" -n ESP "$OUT/esp.img" >/dev/null
export MTOOLS_SKIP_CHECK=1
mmd -i "$OUT/esp.img" ::/EFI ::/EFI/BOOT ::/EFI/ubuntu
# No fbx64.efi: shim would run the fallback loader and rewrite boot entries.
for d in BOOT ubuntu; do
  mcopy -i "$OUT/esp.img" "$OUT/grubx64.efi" "$OUT/mmx64.efi" "$OUT/grub.cfg" ::/EFI/$d/
done
mcopy -i "$OUT/esp.img" "$OUT/BOOTX64.EFI" ::/EFI/BOOT/BOOTX64.EFI
mcopy -i "$OUT/esp.img" "$OUT/BOOTX64.EFI" ::/EFI/ubuntu/shimx64.efi
mcopy -i "$OUT/esp.img" "$OUT/vmlinuz" "$OUT/initrd.img" ::/

log "disk"
mib() { echo $(( ($(stat -c %s "$1") + 1048575) / 1048576 )); }
ROOT_MB=$(mib "$OUT/root.sqfs"); VERITY_MB=$(mib "$OUT/verity.img")
DISK_MB=$(( 1 + ESP_MB + ROOT_MB + VERITY_MB + 2 ))
rm -f "$OUT/disk.raw" && truncate -s ${DISK_MB}M "$OUT/disk.raw"
sgdisk -Z -U "$DISK_GUID" \
  -n 1:2048:+${ESP_MB}M    -t 1:ef00 -u 1:$ESP_PARTUUID    -c 1:ESP \
  -n 2:0:+${ROOT_MB}M      -t 2:4f68bce3-e8cd-4db1-96e7-fbcaf984b709 -u 2:$ROOT_PARTUUID    -c 2:root \
  -n 3:0:+${VERITY_MB}M    -t 3:2c7357ed-ebd2-46d9-aec1-23d437ec2bf5 -u 3:$VERITY_PARTUUID -c 3:root-verity \
  "$OUT/disk.raw" >/dev/null
start() { sgdisk -i "$1" "$OUT/disk.raw" | awk '/First sector/ {print $3}'; }
dd if="$OUT/esp.img"    of="$OUT/disk.raw" bs=512 seek="$(start 1)" conv=notrunc status=none
dd if="$OUT/root.sqfs"  of="$OUT/disk.raw" bs=512 seek="$(start 2)" conv=notrunc status=none
dd if="$OUT/verity.img" of="$OUT/disk.raw" bs=512 seek="$(start 3)" conv=notrunc status=none

log "VHD"
qemu-img convert -f raw -O vpc -o subformat=fixed,force_size "$OUT/disk.raw" "$OUT/disk.vhd"

cat > "$OUT/manifest.json" <<EOF
{
  "variant": "$(cat "$OUT/VARIANT")",
  "kernel": "$KVER",
  "gpu": "$GPU",
  "nvidia_driver": "$([[ $GPU == nvidia ]] && echo $NVIDIA_DRIVER)",
  "vllm": "$([[ $GPU == nvidia ]] && echo $VLLM_VERSION)",
  "model": "$([[ $GPU == nvidia ]] && echo $MODEL_REPO@$MODEL_REVISION)",
  "verity_roothash": "$ROOTHASH",
  "sha256": {
    "vmlinuz": "$(sha256sum "$OUT/vmlinuz" | cut -d' ' -f1)",
    "initrd": "$(sha256sum "$OUT/initrd.img" | cut -d' ' -f1)",
    "grub_cfg": "$(sha256sum "$OUT/grub.cfg" | cut -d' ' -f1)",
    "root_sqfs": "$(sha256sum "$OUT/root.sqfs" | cut -d' ' -f1)"
  },
  "vhd_bytes": $(stat -c %s "$OUT/disk.vhd")
}
EOF
log "done"
cat "$OUT/manifest.json"
