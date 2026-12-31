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
for TARGET in "http://127.0.0.1:${PORT}" "http://162.35.58.55:${PORT}" "http://10.8.0.2:${PORT}"; do
  RESP="$(curl -sS --connect-timeout 3 -X POST "${TARGET}/api/admin/cluster/deploy" \
    -H "Content-Type: application/json" \
    -d "{\"rebuild\":${REBUILD},\"by\":\"deploy-all\"}" 2>/dev/null || true)"
  if echo "$RESP" | grep -q '"success":true'; then
    echo "Sent via ${TARGET}:"
    break
  fi
done

echo "$RESP"
echo ""
if echo "$RESP" | grep -q '"success":true'; then
  echo "Deploy signal sent to ALL online VPS nodes! They will pull, build (if requested), and restart automatically."
else
  echo "Warning: local node did not confirm success. Check that sunshinewaves is running on port ${PORT}."
  exit 1
fi
