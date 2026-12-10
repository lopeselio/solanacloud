#!/usr/bin/env bash
# Deploy the gateway to an Azure confidential VM.
#   deploy/azure/deploy.sh azureuser@<ip> [ssh-key]
set -euo pipefail
HOST=${1:?usage: deploy.sh user@host [ssh-key]}
KEY=${2:-$HOME/.ssh/solana_ai_cloud_azure}
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
SSH=(ssh -i "$KEY" -o ConnectTimeout=15)

rsync -az --delete -e "ssh -i $KEY" \
  --exclude .venv --exclude .keys --exclude __pycache__ --exclude .pytest_cache \
  "$ROOT/server/" "$HOST:/tmp/ai-cloud-server/"
scp -q -i "$KEY" "$ROOT/deploy/azure/ai-cloud-gateway.service" "$HOST:/tmp/"

"${SSH[@]}" "$HOST" 'bash -s' <<'REMOTE'
set -euo pipefail
command -v tpm2_quote >/dev/null || sudo DEBIAN_FRONTEND=noninteractive apt-get -qq install -y tpm2-tools >/dev/null
command -v /usr/local/bin/uv >/dev/null || curl -LsSf https://astral.sh/uv/install.sh | sudo env UV_INSTALL_DIR=/usr/local/bin sh >/dev/null
sudo rsync -a --delete /tmp/ai-cloud-server/ /opt/ai-cloud-server/
cd /opt/ai-cloud-server && sudo /usr/local/bin/uv sync --frozen --no-dev -q
sudo install -m 644 /tmp/ai-cloud-gateway.service /etc/systemd/system/ai-cloud-gateway.service
sudo systemctl daemon-reload
sudo systemctl enable -q ai-cloud-gateway
sudo systemctl restart ai-cloud-gateway
for i in $(seq 1 30); do curl -skf https://localhost:8080/v1/models >/dev/null && break; sleep 1; done
curl -skf https://localhost:8080/v1/models && echo && echo "gateway up"
REMOTE
