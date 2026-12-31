# Multi-VPS Copy-Paste Setup (Main VPS + Debian 13 VPS)

Every step below is a direct copy-paste command (run as `root` — no `sudo`, no manual file editing).

---

## Step 1 — Run on Debian 13 (VPS 2): Install & Build

```bash
apt update && apt install -y curl git unzip rsync ca-certificates caddy wireguard && \
curl -fsSL https://bun.sh/install | bash && \
export PATH="$HOME/.bun/bin:$PATH" && \
echo 'export PATH="$HOME/.bun/bin:$PATH"' >> ~/.bashrc && \
git clone https://github.com/bacontheoverseer/sunshineWAVES.git ~/sunshineWAVES && \
cd ~/sunshineWAVES && \
bun install && \
bun run build
```

---

## Step 2 — Run on Debian 13 (VPS 2): Copy `.env` from Main VPS & Set Node ID

*(It will ask for your Main VPS `162.35.58.55` root password once.)*

```bash
scp root@162.35.58.55:/root/sunshineWAVES/.env ~/sunshineWAVES/.env && \
cat << 'EOF' >> ~/sunshineWAVES/.env

NODE_ID=vps2-debian13
NODE_ROLE=secondary
CLUSTER_NODES=https://operationcookie.xyz,https://node2.operationcookie.xyz
EOF
```

---

## Step 3 — Run on Main VPS (`162.35.58.55`): Update Repo & Set Node ID

```bash
cd ~/sunshineWAVES && git pull origin main && bun run build && \
cat << 'EOF' >> ~/sunshineWAVES/.env

NODE_ID=vps1-main
NODE_ROLE=primary
CLUSTER_NODES=https://operationcookie.xyz,https://node2.operationcookie.xyz
EOF
```

---

## Step 4 — Run on Debian 13 (VPS 2): Auto-Start Service

```bash
cat << 'EOF' > /etc/systemd/system/sunshinewaves.service
[Unit]
Description=Operation Cookie (sunshineWAVES)
After=network.target

[Service]
Type=simple
User=root
WorkingDirectory=/root/sunshineWAVES
Environment=NODE_ENV=production
Environment=PORT=3100
ExecStart=/root/.bun/bin/bun run index.mjs
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload && systemctl enable --now sunshinewaves && sleep 2 && curl http://127.0.0.1:3100/api/health
```

---

## Step 5 — Connect VPS 2 to VPS 1 Over WireGuard (100% Self-Hosted, No Dedicated IPv4 Needed)

### 5A. Run on Main VPS (`162.35.58.55`) — prints `VPS1_PUB` (copy it):
```bash
apt update && apt install -y wireguard && \
wg genkey | tee /etc/wireguard/privatekey | wg pubkey > /etc/wireguard/publickey && \
echo "VPS1_PUB=$(cat /etc/wireguard/publickey)"
```

### 5B. Run on Debian 13 (VPS 2) — prints `VPS2_PUB` (copy it):
```bash
wg genkey | tee /etc/wireguard/privatekey | wg pubkey > /etc/wireguard/publickey && \
echo "VPS2_PUB=$(cat /etc/wireguard/publickey)"
```

### 5C. Run on Main VPS (`162.35.58.55`) — replace `PASTE_VPS2_PUB_HERE`:
```bash
VPS2_PUB="PASTE_VPS2_PUB_HERE"
cat << EOF > /etc/wireguard/wg0.conf
[Interface]
Address = 10.8.0.1/24
ListenPort = 51820
PrivateKey = $(cat /etc/wireguard/privatekey)

[Peer]
PublicKey = ${VPS2_PUB}
AllowedIPs = 10.8.0.2/32
EOF
chmod 600 /etc/wireguard/wg0.conf && systemctl enable --now wg-quick@wg0
```

### 5D. Run on Debian 13 (VPS 2) — replace `PASTE_VPS1_PUB_HERE`:
```bash
VPS1_PUB="PASTE_VPS1_PUB_HERE"
cat << EOF > /etc/wireguard/wg0.conf
[Interface]
Address = 10.8.0.2/24
PrivateKey = $(cat /etc/wireguard/privatekey)

[Peer]
PublicKey = ${VPS1_PUB}
Endpoint = 162.35.58.55:51820
AllowedIPs = 10.8.0.1/32
PersistentKeepalive = 25
EOF
chmod 600 /etc/wireguard/wg0.conf && systemctl enable --now wg-quick@wg0 && ping -c 3 10.8.0.1
```

### 5E. Run on Main VPS (`162.35.58.55`) — test VPS 2 health over WireGuard:
```bash
curl http://10.8.0.2:3100/api/health
```
Once that returns `"ok": true`, update your Caddy `reverse_proxy` on VPS 1 from `reverse_proxy 127.0.0.1:3100` to:
```bash
sed -i 's|reverse_proxy 127.0.0.1:3100|reverse_proxy 127.0.0.1:3100 10.8.0.2:3100 {\n        lb_policy least_conn\n        health_uri /api/health\n        health_interval 10s\n        health_timeout 3s\n        fail_duration 30s\n    }|g' /etc/caddy/Caddyfile && systemctl reload caddy
```

---

## Step 6 — (Optional) Direct IPv6 Public Access on Debian 13 (So VPS 2 Works Even If Main VPS Dies)

Run on Debian 13 (VPS 2) to print your IPv6 address (add an `AAAA` DNS record for `node2.operationcookie.xyz` pointing to it) and configure Caddy:

```bash
ip -6 addr show scope global | grep inet6 && \
cat << 'EOF' > /etc/caddy/Caddyfile
node2.operationcookie.xyz {
    reverse_proxy 127.0.0.1:3100
}
EOF
systemctl enable --now caddy && systemctl reload caddy
```

---

## Step 7 — Auto-Mirror Local `data/` Files Every 2 Minutes (Run on Debian 13)

```bash
(crontab -l 2>/dev/null; echo "*/2 * * * * rsync -az --delete root@162.35.58.55:/root/sunshineWAVES/data/ /root/sunshineWAVES/data/ >/dev/null 2>&1") | crontab -
```
