# Multi-VPS Offload & Failover Setup (Main VPS + Debian 13 VPS Without Dedicated IPv4)

This setup lets **VPS 1 (Main, `162.35.58.55`)** and **VPS 2 (Debian 13, NAT IPv4 / IPv6-only via Cloudflare Tunnel)** both store and run the full `sunshineWAVES` site, sync live chat/presence/Watch Parties/bans/ads in real time through **Aiven Postgres `LISTEN/NOTIFY`**, offload proxy traffic to whichever node is fastest, and automatically fail over if either VPS goes offline.

---

## 1. Install Bun & Clone the App on Debian 13 (VPS 2)

SSH into your Debian 13 VPS and run:

```bash
sudo apt update && sudo apt install -y curl git unzip rsync ca-certificates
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

Copy your existing `.env` from **VPS 1** to **VPS 2** (keep the exact same `AIVEN_DATABASE_URL`, `JWT_SECRET`, `OPENAI_API_KEY`, `TAKO_KEY`, etc.), then add these 3 lines:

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

> Replace `node2.operationcookie.xyz` with whatever subdomain you assign to your Debian 13 Cloudflare Tunnel below.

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
You should see `"ok": true`, `"nodeId": "vps2-debian13"`, and `"clusterSyncConnected": true`.

---

## 4. Expose Debian 13 via Cloudflare Tunnel (`cloudflared`) — No IPv4 Needed!

Because your Debian 13 VPS has no dedicated IPv4, `cloudflared` creates an outbound encrypted tunnel to Cloudflare (free, supports WebSockets for Wisp proxy, and works for IPv4-only school Chromebooks):

```bash
curl -L https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64.deb -o cloudflared.deb
sudo dpkg -i cloudflared.deb
```

1. Go to **Cloudflare Zero Trust Dashboard → Networks → Tunnels → Create a tunnel → Cloudflared**.
2. Name it `vps2-debian13`, copy the `sudo cloudflared service install <TOKEN>` command, and run it on your Debian 13 VPS.
3. In the tunnel's **Public Hostname** tab, add:
   - **Subdomain:** `node2` (e.g. `node2.operationcookie.xyz`)
   - **Type:** `HTTP`
   - **URL:** `127.0.0.1:3100`
4. Verify from any browser or terminal:
   ```bash
   curl https://node2.operationcookie.xyz/api/health
   ```

---

## 5. Sync Local `data/` Files From Main VPS → Debian 13 (Backup Mirror)

Aiven Postgres already syncs all accounts, CloudSync saves, Cookie Master, ads config, clans, shop, and bans automatically. To also mirror any local `data/` files on disk from VPS 1 to VPS 2 every 2 minutes, add a cron job on VPS 1 (or pull from VPS 2 via SSH key):

```bash
# On VPS 2 (pulls any local data/ files from VPS 1 every 2 minutes):
crontab -e
*/2 * * * * rsync -az --delete root@162.35.58.55:/root/sunshineWAVES/data/ /root/sunshineWAVES/data/ >/dev/null 2>&1
```

---

## 6. Automatic Failover if Either VPS Goes Offline

- **Proxy / Wisp offloading & failover (Already built-in, Free):** Every client automatically pings `/api/health` on every URL in `CLUSTER_NODES`, routes Wisp proxy WebSockets to whichever VPS has lower latency + lower CPU/RAM load, and fails over automatically if one stops responding.
- **Full domain failover (if Main VPS goes completely dark):**
  - In **Cloudflare → Traffic → Load Balancing**, create a Load Balancer for `operationcookie.xyz` with a health monitor on `GET /api/health` (expect HTTP 200) and two origins:
    1. `162.35.58.55` (VPS 1 Main)
    2. `node2.operationcookie.xyz` (VPS 2 Debian 13 Tunnel)
  - Set steering to **Dynamic Steering (fastest)** or **Off (failover priority)**. If either VPS goes offline, Cloudflare automatically sends 100% of traffic to the surviving VPS within ~15 seconds.
