#!/usr/bin/env bash
set -euo pipefail

# Operation Cookie (sunshineWAVES) — Main VPS Node Manager
# Easily add, remove, or list worker VPS nodes (updates WireGuard + Caddy GeoIP routing automatically!)
#
# Examples (run on Main VPS 162.35.58.55):
#   Add web node:    curl -fsSL https://raw.githubusercontent.com/bacontheoverseer/sunshineWAVES/main/scripts/manage-nodes.sh | bash -s -- add --id vps3-germany --ip 10.8.0.4 --pubkey "PUBKEY"
#   Remove web node: curl -fsSL https://raw.githubusercontent.com/bacontheoverseer/sunshineWAVES/main/scripts/manage-nodes.sh | bash -s -- remove --id vps2-debian13
#   Set CookieMC:    curl -fsSL https://raw.githubusercontent.com/bacontheoverseer/sunshineWAVES/main/scripts/manage-nodes.sh | bash -s -- set-mc --ip 10.8.0.3 --pubkey "PUBKEY"
#   List nodes:      curl -fsSL https://raw.githubusercontent.com/bacontheoverseer/sunshineWAVES/main/scripts/manage-nodes.sh | bash -s -- list

REGISTRY="/etc/sunshine-nodes.tsv"
MC_CONFIG="/etc/sunshine-cookiemc.tsv"
MAIN_PUBLIC_IP="162.35.58.55"
ACTION="${1:-list}"
shift || true

NODE_ID=""
NODE_IP=""
NODE_PUBKEY=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --id|--name) NODE_ID="$2"; shift 2 ;;
    --ip|--wg-ip) NODE_IP="$2"; shift 2 ;;
    --pubkey) NODE_PUBKEY="$2"; shift 2 ;;
    --main-ip) MAIN_PUBLIC_IP="$2"; shift 2 ;;
    *) shift ;;
  esac
done

touch "$REGISTRY"

# Seed existing France node from current wg0.conf if registry is empty
if [[ ! -s "$REGISTRY" && -f /etc/wireguard/wg0.conf ]]; then
  EXISTING_PUB="$(grep -m1 '^PublicKey' /etc/wireguard/wg0.conf | awk '{print $3}' || true)"
  EXISTING_IP="$(grep -m1 '^AllowedIPs' /etc/wireguard/wg0.conf | awk '{print $3}' | cut -d'/' -f1 || true)"
  if [[ -n "$EXISTING_PUB" && -n "$EXISTING_IP" ]]; then
    echo -e "vps2-debian13\t${EXISTING_IP}\t${EXISTING_PUB}" >> "$REGISTRY"
  fi
fi

rebuild_configs() {
  mkdir -p /etc/wireguard
  if [[ ! -f /etc/wireguard/privatekey ]]; then
    wg genkey | tee /etc/wireguard/privatekey | wg pubkey > /etc/wireguard/publickey
  fi

  # 1. Rebuild /etc/wireguard/wg0.conf
  cat << EOF > /etc/wireguard/wg0.conf
[Interface]
Address = 10.8.0.1/24
ListenPort = 51820
PrivateKey = $(cat /etc/wireguard/privatekey)
EOF

  while IFS=$'\t' read -r id ip pub; do
    [[ -z "$id" || -z "$ip" || -z "$pub" ]] && continue
    cat << EOF >> /etc/wireguard/wg0.conf

# ${id}
[Peer]
PublicKey = ${pub}
AllowedIPs = ${ip}/32
EOF
  done < "$REGISTRY"

  # Also include dedicated CookieMC peer (Minecraft-only, never added to web proxy pool)
  if [[ -s "$MC_CONFIG" ]]; then
    IFS=$'\t' read -r mc_ip mc_pub < "$MC_CONFIG" || true
    if [[ -n "${mc_ip:-}" && -n "${mc_pub:-}" ]]; then
      cat << EOF >> /etc/wireguard/wg0.conf

# cookiemc-eaglercraft
[Peer]
PublicKey = ${mc_pub}
AllowedIPs = ${mc_ip}/32
EOF
    fi
  fi

  chmod 600 /etc/wireguard/wg0.conf
  (ufw allow 51820/udp 2>/dev/null || true)
  systemctl enable --now wg-quick@wg0 2>/dev/null || true
  if wg show wg0 >/dev/null 2>&1; then
    wg syncconf wg0 <(wg-quick strip wg0)
  else
    systemctl restart wg-quick@wg0
  fi

  # 2. Rebuild /etc/caddy/Caddyfile with GeoIP matchers + failover for all nodes
  cp /etc/caddy/Caddyfile /etc/caddy/Caddyfile.bak 2>/dev/null || true

  ALL_WORKER_UPSTREAMS=""
  while IFS=$'\t' read -r id ip pub; do
    [[ -z "$id" || -z "$ip" ]] && continue
    ALL_WORKER_UPSTREAMS="${ALL_WORKER_UPSTREAMS} ${ip}:3100"
  done < "$REGISTRY"

  cat << 'EOF' > /etc/caddy/Caddyfile
{
  on_demand_tls {
    ask http://127.0.0.1:5555/allow
  }
}

http://127.0.0.1:5555 {
  handle /allow {
    respond "ok" 200
  }
}

https:// {
  tls {
    on_demand
  }
  handle /pulse/static/* {
    uri strip_prefix /pulse
    reverse_proxy https://us-assets.i.posthog.com {
      header_up Host us-assets.i.posthog.com
      header_up -Cookie
    }
  }
  handle /pulse/array/* {
    uri strip_prefix /pulse
    reverse_proxy https://us-assets.i.posthog.com {
      header_up Host us-assets.i.posthog.com
      header_up -Cookie
    }
  }
  handle_path /pulse/* {
    reverse_proxy https://us.i.posthog.com {
      header_up Host us.i.posthog.com
      header_up -Cookie
    }
  }
EOF

  # Dedicated CookieMC Eaglercraft WebSocket + static client routes (if configured)
  if [[ -s "$MC_CONFIG" ]]; then
    IFS=$'\t' read -r mc_ip mc_pub < "$MC_CONFIG" || true
    if [[ -n "${mc_ip:-}" ]]; then
      cat << EOF >> /etc/caddy/Caddyfile
  handle /mc {
    reverse_proxy ${mc_ip}:25565
  }
  handle /mc/* {
    reverse_proxy ${mc_ip}:25565
  }
  handle_path /mc-client/* {
    reverse_proxy ${mc_ip}:8082
  }
EOF
    fi
  fi

  while IFS=$'\t' read -r id ip pub; do
    [[ -z "$id" || -z "$ip" ]] && continue
    SAFE_MATCHER="prefer_$(echo "$id" | tr -cd 'a-zA-Z0-9_')"
    OTHER_WORKERS=""
    while IFS=$'\t' read -r oid oip opub; do
      [[ -z "$oid" || "$oid" == "$id" ]] && continue
      OTHER_WORKERS="${OTHER_WORKERS} ${oip}:3100"
    done < "$REGISTRY"
    cat << EOF >> /etc/caddy/Caddyfile
  @${SAFE_MATCHER} header_regexp Cookie sunshine_geo_node=${id}
  handle @${SAFE_MATCHER} {
    reverse_proxy ${ip}:3100 ${MAIN_PUBLIC_IP}:3100${OTHER_WORKERS} {
      lb_policy first
      health_uri /api/health
      health_interval 10s
      health_timeout 3s
      fail_duration 30s
      lb_try_duration 5s
    }
  }
EOF
  done < "$REGISTRY"

  cat << EOF >> /etc/caddy/Caddyfile
  handle {
    reverse_proxy ${MAIN_PUBLIC_IP}:3100${ALL_WORKER_UPSTREAMS} {
      lb_policy first
      health_uri /api/health
      health_interval 10s
      health_timeout 3s
      fail_duration 30s
      lb_try_duration 5s
    }
  }
}
EOF

  caddy validate --config /etc/caddy/Caddyfile
  systemctl reload caddy
}

case "$ACTION" in
  add)
    if [[ -z "$NODE_ID" || -z "$NODE_IP" || -z "$NODE_PUBKEY" ]]; then
      echo "Usage: manage-nodes.sh add --id <node-id> --ip <10.8.0.X> --pubkey <WG_PUBKEY>"
      exit 1
    fi
    grep -v "^${NODE_ID}"$'\t' "$REGISTRY" > "${REGISTRY}.tmp" || true
    echo -e "${NODE_ID}\t${NODE_IP}\t${NODE_PUBKEY}" >> "${REGISTRY}.tmp"
    mv "${REGISTRY}.tmp" "$REGISTRY"
    rebuild_configs
    echo "Added node '${NODE_ID}' (${NODE_IP}) to WireGuard + Caddy!"
    ;;
  remove|rm|delete)
    if [[ -z "$NODE_ID" ]]; then
      echo "Usage: manage-nodes.sh remove --id <node-id>"
      exit 1
    fi
    grep -v "^${NODE_ID}"$'\t' "$REGISTRY" > "${REGISTRY}.tmp" || true
    mv "${REGISTRY}.tmp" "$REGISTRY"
    rebuild_configs
    echo "Removed node '${NODE_ID}' from WireGuard + Caddy!"
    ;;
  set-mc)
    if [[ -z "$NODE_IP" || -z "$NODE_PUBKEY" ]]; then
      echo "Usage: manage-nodes.sh set-mc --ip <10.8.0.3> --pubkey <WG_PUBKEY>"
      exit 1
    fi
    echo -e "${NODE_IP}\t${NODE_PUBKEY}" > "$MC_CONFIG"
    rebuild_configs
    echo "Configured CookieMC Eaglercraft server (${NODE_IP}:25565 + :8082) on WireGuard + Caddy (/mc & /mc-client/*)!"
    ;;
  remove-mc)
    rm -f "$MC_CONFIG"
    rebuild_configs
    echo "Removed CookieMC Eaglercraft server from WireGuard + Caddy!"
    ;;
  list|ls)
    echo "=== Registered Worker Nodes ($REGISTRY) ==="
    if [[ ! -s "$REGISTRY" ]]; then
      echo "(none — only Main VPS ${MAIN_PUBLIC_IP}:3100 active)"
    else
      column -t -s $'\t' "$REGISTRY" 2>/dev/null || cat "$REGISTRY"
    fi
    if [[ -s "$MC_CONFIG" ]]; then
      echo "=== CookieMC Eaglercraft Server ($MC_CONFIG) ==="
      column -t -s $'\t' "$MC_CONFIG" 2>/dev/null || cat "$MC_CONFIG"
    fi
    ;;
  *)
    echo "Unknown command: $ACTION (use: add | remove | set-mc | remove-mc | list)"
    exit 1
    ;;
esac
