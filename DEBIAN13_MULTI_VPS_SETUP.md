# Multi-VPS Offload & Failover Setup (Main VPS + Debian 13 VPS Without Dedicated IPv4)

This setup lets **VPS 1 (Main, `162.35.58.55`)** and **VPS 2 (Debian 13, no dedicated IPv4)** both store and run the full `sunshineWAVES` site, sync live chat/presence/Watch Parties/bans/ads in real time through **Aiven Postgres `LISTEN/NOTIFY`**, offload traffic to whichever node is fastest, and fail over automatically — **without Cloudflare Tunnel**.

---

## 1. Install Bun & Clone the App on Debian 13 (VPS 2)

SSH into your Debian 13 VPS and run:

```bash
sudo apt update && sudo apt install -y curl git unzip rsync ca-certificates caddy wireguard
curl -fsSL https://bun.sh/install | bash
export PATH="$HOME/.bun/bin:$PATH"
echo 'export PATH="$HOME/.bun/bin:$PATH"' >> ~/.bashrc

git clone https://github.com/bacontheoverseer/sunshineWAVES.git ~/sunshineWAVES
cd ~/sunshineWAVES
bun install
bun run build
```

---

## 2. Configure `.env` on BOTH VPSes

Copy your existing `.env` from **VPS 1** to **VPS 2** (keep the exact same `AIVEN_DATABASE_URL`, `JWT_SECRET`, `OPENAI_API_KEY`, `TAKO_KEY`, etc.), then add:

### On VPS 1 (Main):
```env
NODE_ID=vps1-main
NODE_ROLE=primary
CLUSTER_NODES=https://operationcookie.xyz,https://node2.operationcookie.xyz
```

### On VPS 2 (Debian 13):
```env
NODE_ID=vps2-debian13
NODE_ROLE=secondary
CLUSTER_NODES=https://operationcookie.xyz,https://node2.operationcookie.xyz
```

---

## 3. Run `sunshineWAVES` as a systemd Service on Debian 13

Create `/etc/systemd/system/sunshinewaves.service`:

```ini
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
```

Enable and start it:
```bash
sudo systemctl daemon-reload
sudo systemctl enable --now sunshinewaves
curl http://127.0.0.1:3100/api/health
```

---

## 4. Connect VPS 2 Without Cloudflare Tunnel (Pick Option A or Option B — or Both!)

### Option A — Direct Caddy + Public IPv6 (`AAAA` Record) *(Simplest + True Failover)*
1. Find your Debian 13 VPS's public IPv6 address:
   ```bash
   ip -6 addr show scope global
   ```
2. Add an **`AAAA` DNS record** for `node2.operationcookie.xyz` pointing to that IPv6 address.
   - *(Tip: If your DNS is on Cloudflare, turning on the normal orange-cloud proxy for that `AAAA` record automatically bridges IPv4-only school Chromebooks to your IPv6 VPS with **no `cloudflared` daemon**.)*
3. Configure `/etc/caddy/Caddyfile` on Debian 13:
   ```caddy
   node2.operationcookie.xyz {
       reverse_proxy 127.0.0.1:3100
   }
   ```
   Then reload Caddy:
   ```bash
   sudo systemctl reload caddy
   curl https://node2.operationcookie.xyz/api/health
   ```

### Option B — Self-Hosted WireGuard Mesh Into VPS 1 Caddy *(100% Zero Cloudflare, Works on All IPv4 & FreeDNS Domains)*
If you want VPS 1 (`162.35.58.55`) to offload traffic directly to VPS 2 over an encrypted WireGuard link (zero Cloudflare):
1. Generate WireGuard keys on both VPSes (`wg genkey | tee privatekey | wg pubkey > publickey`).
2. **VPS 1 (`/etc/wireguard/wg0.conf`):**
   ```ini
   [Interface]
   Address = 10.8.0.1/24
   ListenPort = 51820
   PrivateKey = <VPS1_PRIVATE_KEY>

   [Peer]
   PublicKey = <VPS2_PUBLIC_KEY>
   AllowedIPs = 10.8.0.2/32
   ```
3. **VPS 2 (`/etc/wireguard/wg0.conf`):**
   ```ini
   [Interface]
   Address = 10.8.0.2/24
   PrivateKey = <VPS2_PRIVATE_KEY>

   [Peer]
   PublicKey = <VPS1_PUBLIC_KEY>
   Endpoint = 162.35.58.55:51820
   AllowedIPs = 10.8.0.1/32
   PersistentKeepalive = 25
   ```
4. Bring both up (`sudo systemctl enable --now wg-quick@wg0`) and update your VPS 1 Caddy `reverse_proxy` line to load-balance across both servers automatically:
   ```caddy
   reverse_proxy 127.0.0.1:3100 10.8.0.2:3100 {
       lb_policy least_conn
       health_uri /api/health
       health_interval 10s
       health_timeout 3s
       fail_duration 30s
   }
   ```
   If VPS 2 goes offline, Caddy instantly routes 100% back to VPS 1. Combine Option A (`AAAA` failover) + Option B (WireGuard offload) for both fast offloading on every domain AND full survival if VPS 1 goes offline!

---

## 5. Sync Local `data/` Files From Main VPS → Debian 13 (Backup Mirror)

Aiven Postgres already syncs all accounts, CloudSync saves, Cookie Master, ads config, clans, shop, and bans automatically. To also mirror any local `data/` files on disk every 2 minutes:

```bash
# On VPS 2:
crontab -e
*/2 * * * * rsync -az --delete root@162.35.58.55:/root/sunshineWAVES/data/ /root/sunshineWAVES/data/ >/dev/null 2>&1
```
