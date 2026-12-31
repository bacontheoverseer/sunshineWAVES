#!/usr/bin/env bash
set -euo pipefail

# Operation Cookie (sunshineWAVES) — One-Command Worker Node Installer
# Works on any Debian / Ubuntu VPS (even without dedicated IPv4!)
#
# Usage:
#   curl -fsSL https://raw.githubusercontent.com/bacontheoverseer/sunshineWAVES/main/scripts/install-node.sh | bash -s -- \
#     --id vps3-germany --location "germany" --wg-ip 10.8.0.3 --main-ip 162.35.58.55

MAIN_IP="162.35.58.55"
NODE_ID=""
NODE_LOCATION=""
WG_IP=""
REPO_URL="https://github.com/bacontheoverseer/sunshineWAVES.git"
APP_DIR="/root/sunshineWAVES"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --id|--name) NODE_ID="$2"; shift 2 ;;
    --location) NODE_LOCATION="$2"; shift 2 ;;
    --wg-ip) WG_IP="$2"; shift 2 ;;
    --main-ip) MAIN_IP="$2"; shift 2 ;;
    *) shift ;;
  esac
done

echo "=================================================="
echo "  Operation Cookie — Worker Node Installer"
echo "=================================================="

if [[ -z "$NODE_ID" ]]; then
  read -r -p "Node ID (e.g. vps2-france, vps3-germany): " NODE_ID
fi
NODE_ID="$(echo "$NODE_ID" | tr '[:upper:]' '[:lower:]' | tr -cd 'a-z0-9_-')"
[[ -z "$NODE_ID" ]] && NODE_ID="node-$(hostname -s | tr '[:upper:]' '[:lower:]' | tr -cd 'a-z0-9_-')"

if [[ -z "$NODE_LOCATION" ]]; then
  read -r -p "Location label for Status page (e.g. france, germany, new york): " NODE_LOCATION
fi
NODE_LOCATION="$(echo "$NODE_LOCATION" | tr '[:upper:]' '[:lower:]')"
[[ -z "$NODE_LOCATION" ]] && NODE_LOCATION="$NODE_ID"

if [[ -z "$WG_IP" ]]; then
  read -r -p "WireGuard private IP for this node (e.g. 10.8.0.2, 10.8.0.3): " WG_IP
fi
[[ -z "$WG_IP" ]] && WG_IP="10.8.0.2"

echo ""
echo "[1/6] Installing system packages..."
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq curl git unzip rsync ca-certificates wireguard

echo "[2/6] Installing Bun..."
if [[ ! -x "$HOME/.bun/bin/bun" ]]; then
  curl -fsSL https://bun.sh/install | bash
fi
export PATH="$HOME/.bun/bin:$PATH"
grep -q '\.bun/bin' "$HOME/.bashrc" 2>/dev/null || echo 'export PATH="$HOME/.bun/bin:$PATH"' >> "$HOME/.bashrc"

echo "[3/6] Cloning / updating sunshineWAVES & building..."
if [[ -d "$APP_DIR/.git" ]]; then
  cd "$APP_DIR"
  git pull origin main
else
  git clone "$REPO_URL" "$APP_DIR"
  cd "$APP_DIR"
fi
bun install
bun run build

echo "[4/6] Copying app environment variables & WireGuard key from Main VPS ($MAIN_IP)..."
echo "      (Enter your Main VPS root password when prompted)"
MAIN_INFO="$(ssh -o StrictHostKeyChecking=accept-new "root@${MAIN_IP}" '
  PID=$(pgrep -f "index\.mjs" | head -n 1)
  if [ -n "$PID" ] && [ -r "/proc/$PID/environ" ]; then
    tr "\0" "\n" < "/proc/$PID/environ" | grep -E "^(AIVEN_|DATABASE_|JWT_|OPENAI_|TAKO_|STRIPE_|TURNSTILE_|RESEND_|POSTHOG_|VITE_|ASSET_|ADMIN_|OWNER_|USE_SUPABASE|SOUNDCLOUD_|SPOTIFY_|YOUTUBE_|CLOUDSYNC_)"
  fi
  echo "___WG_PUB___$(cat /etc/wireguard/publickey 2>/dev/null || true)"
')"

MAIN_WG_PUB="$(echo "$MAIN_INFO" | grep '^___WG_PUB___' | sed 's/^___WG_PUB___//')"
echo "$MAIN_INFO" | grep -v '^___WG_PUB___' > "$APP_DIR/.env"

cat << EOF >> "$APP_DIR/.env"
NODE_ID=${NODE_ID}
NODE_ROLE=secondary
NODE_LOCATION=${NODE_LOCATION}
CLUSTER_NODES=https://operationcookie.xyz,https://${NODE_ID}.internal
EOF

echo "[5/6] Configuring WireGuard ($WG_IP -> $MAIN_IP:51820)..."
mkdir -p /etc/wireguard
if [[ ! -f /etc/wireguard/privatekey ]]; then
  wg genkey | tee /etc/wireguard/privatekey | wg pubkey > /etc/wireguard/publickey
fi
LOCAL_WG_PUB="$(cat /etc/wireguard/publickey)"

if [[ -n "$MAIN_WG_PUB" ]]; then
  cat << EOF > /etc/wireguard/wg0.conf
[Interface]
Address = ${WG_IP}/24
PrivateKey = $(cat /etc/wireguard/privatekey)

[Peer]
PublicKey = ${MAIN_WG_PUB}
Endpoint = ${MAIN_IP}:51820
AllowedIPs = 10.8.0.1/32
PersistentKeepalive = 25
EOF
  chmod 600 /etc/wireguard/wg0.conf
  systemctl enable --now wg-quick@wg0 2>/dev/null || systemctl restart wg-quick@wg0
fi

echo "[6/6] Installing & starting sunshinewaves systemd service..."
cat << EOF > /etc/systemd/system/sunshinewaves.service
[Unit]
Description=Operation Cookie (sunshineWAVES) - ${NODE_ID}
After=network.target

[Service]
Type=simple
User=root
WorkingDirectory=${APP_DIR}
Environment=NODE_ENV=production
Environment=PORT=3100
ExecStart=/root/.bun/bin/bun run index.mjs
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable --now sunshinewaves
systemctl restart sunshinewaves
chmod +x "$APP_DIR/scripts/deploy-all.sh" 2>/dev/null || true
ln -sf "$APP_DIR/scripts/deploy-all.sh" /usr/local/bin/deploy-all 2>/dev/null || true
sleep 4

echo ""
echo "Local health check:"
curl -s http://127.0.0.1:3100/api/health || true
echo ""
echo ""
echo "=================================================="
echo "  NODE INSTALLED! NOW RUN THIS 1 COMMAND ON MAIN VPS ($MAIN_IP):"
echo "=================================================="
echo ""
echo "curl -fsSL https://raw.githubusercontent.com/bacontheoverseer/sunshineWAVES/main/scripts/manage-nodes.sh | bash -s -- add --id ${NODE_ID} --ip ${WG_IP} --pubkey '${LOCAL_WG_PUB}'"
echo ""
echo "=================================================="
