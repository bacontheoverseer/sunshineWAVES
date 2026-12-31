#!/usr/bin/env bash
set -euo pipefail

# Operation Cookie (sunshineWAVES) — One-Command Cluster Deploy
# Run on ANY VPS to pull & restart (or full build & restart) EVERY server in the network at once!
#
# Fast backend pull + restart everywhere (~3s):
#   deploy-all
#
# Full frontend build + restart everywhere (~60s):
#   deploy-all --build

REBUILD="false"
PORT="${PORT:-3100}"

for arg in "$@"; do
  case "$arg" in
    --build|-b|build|full) REBUILD="true" ;;
  esac
done

echo "Triggering cluster-wide deploy (rebuild=${REBUILD})..."
RESP=""
PAYLOAD="{\"rebuild\":${REBUILD},\"by\":\"deploy-all\"}"

# 1. Try direct local loopback (works on France / native systemd VPSes)
RESP="$(curl -sS --connect-timeout 2 -X POST "http://127.0.0.1:${PORT}/api/admin/cluster/deploy" \
  -H "Content-Type: application/json" \
  -d "$PAYLOAD" 2>/dev/null || true)"

# 2. If running on Main VPS (Docker container), call loopback inside the container directly
if ! echo "$RESP" | grep -q '"success":true' && command -v docker >/dev/null 2>&1; then
  CID="$(docker ps -q --filter "publish=${PORT}" | head -n 1 || true)"
  if [[ -z "$CID" ]]; then
    CID="$(docker ps --format '{{.ID}} {{.Names}}' | grep -i -E 'sunshine|cookie|waves' | awk '{print $1}' | head -n 1 || true)"
  fi
  if [[ -n "$CID" ]]; then
    echo "Found local Docker container (${CID}), triggering cluster deploy..."
    RESP="$(docker exec "$CID" sh -c "curl -sS -X POST http://127.0.0.1:${PORT}/api/admin/cluster/deploy -H 'Content-Type: application/json' -d '${PAYLOAD}' || bun -e 'const r=await fetch(\"http://127.0.0.1:${PORT}/api/admin/cluster/deploy\",{method:\"POST\",headers:{\"content-type\":\"application/json\"},body:JSON.stringify({rebuild:${REBUILD},by:\"deploy-all\"})});console.log(await r.text())'" 2>/dev/null || true)"
  fi
fi

echo "$RESP"
echo ""
if echo "$RESP" | grep -q '"success":true'; then
  echo "Deploy signal sent to ALL online VPS nodes! They will pull, build (if requested), and restart automatically."
else
  echo "Warning: local node did not confirm success. Check that sunshinewaves is running on port ${PORT}."
  exit 1
fi
