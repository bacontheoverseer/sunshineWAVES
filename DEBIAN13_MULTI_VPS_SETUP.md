# One-Command Multi-VPS Node Installer & Manager

Adding, swapping, or removing a server now takes **2 copy-paste commands** — zero manual file editing!

---

## Add Any New Server (Debian / Ubuntu — Even Without Dedicated IPv4)

### Step 1 — Run on the **NEW VPS**:
```bash
curl -fsSL https://raw.githubusercontent.com/bacontheoverseer/sunshineWAVES/main/scripts/install-node.sh | bash -s -- \
  --id vps3-germany \
  --location "germany" \
  --wg-ip 10.8.0.3
```
*(Pick the next unused `10.8.0.X` IP: France is `10.8.0.2`, your next node is `10.8.0.3`, then `10.8.0.4`, etc.)*

It automatically:
- Installs Bun, Git, WireGuard, clones `sunshineWAVES`, and builds it
- Pulls your `.env` secrets & WireGuard key from Main VPS (`162.35.58.55`)
- Starts `sunshinewaves.service` and verifies `/api/health`
- Prints the exact 1-line command to paste on Main VPS!

### Step 2 — Paste the printed command on **Main VPS (`162.35.58.55`)**:
```bash
curl -fsSL https://raw.githubusercontent.com/bacontheoverseer/sunshineWAVES/main/scripts/manage-nodes.sh | bash -s -- \
  add --id vps3-germany --ip 10.8.0.3 --pubkey "PASTE_KEY_FROM_STEP_1"
```
That automatically updates WireGuard + Caddy GeoIP routing + automatic failover and reloads Caddy with zero downtime!

---

## Remove / Swap Out a Server (e.g., Remove France)

Run this **1 command** on **Main VPS (`162.35.58.55`)**:
```bash
curl -fsSL https://raw.githubusercontent.com/bacontheoverseer/sunshineWAVES/main/scripts/manage-nodes.sh | bash -s -- \
  remove --id vps2-debian13
```

---

## Deploy / Update ALL Servers at Once (1 Command on ANY VPS)

- **Fast backend pull + restart everywhere (~3 seconds):**
  ```bash
  deploy-all
  ```
- **Full frontend build + restart everywhere (~60 seconds):**
  ```bash
  deploy-all --build
  ```
*(Works from any VPS without SSHing into the other servers — it broadcasts `cluster:deploy` over Aiven Postgres to every online node simultaneously!)*

---

## List All Connected Worker Nodes

Run on **Main VPS (`162.35.58.55`)**:
```bash
curl -fsSL https://raw.githubusercontent.com/bacontheoverseer/sunshineWAVES/main/scripts/manage-nodes.sh | bash -s -- list
```
