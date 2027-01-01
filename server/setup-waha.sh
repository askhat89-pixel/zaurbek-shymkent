#!/usr/bin/env bash
set -euo pipefail

# Zaurbek.kz — 1-command setup for FREE self-hosted WhatsApp (WAHA) + backend update
# Run on VPS (93.171.232.209):
#   bash /opt/zaurbek/server/setup-waha.sh

REPO_DIR="/opt/zaurbek"
ENV_FILE="$REPO_DIR/server/.env"
NET_NAME="zaurbek-net"

echo "==> 1. Updating repo in $REPO_DIR"
cd "$REPO_DIR"
git pull origin main

echo "==> 2. Creating shared Docker network ($NET_NAME)"
docker network inspect "$NET_NAME" >/dev/null 2>&1 || docker network create "$NET_NAME"

echo "==> 3. Configuring WAHA_URL & WAHA_API_KEY in $ENV_FILE"
touch "$ENV_FILE"
if ! grep -q '^WAHA_API_KEY=' "$ENV_FILE"; then
  WAHA_KEY="zb_waha_$(openssl rand -hex 16)"
  echo "WAHA_API_KEY=$WAHA_KEY" >> "$ENV_FILE"
else
  WAHA_KEY="$(grep '^WAHA_API_KEY=' "$ENV_FILE" | head -n1 | cut -d= -f2-)"
fi
if ! grep -q '^WAHA_URL=' "$ENV_FILE"; then
  echo "WAHA_URL=http://zaurbek-waha:3000" >> "$ENV_FILE"
fi
if ! grep -q '^WAHA_SESSION=' "$ENV_FILE"; then
  echo "WAHA_SESSION=default" >> "$ENV_FILE"
fi

echo "==> 4. Starting free self-hosted WAHA container (zaurbek-waha)"
docker rm -f zaurbek-waha >/dev/null 2>&1 || true
docker run -d \
  --name zaurbek-waha \
  --restart unless-stopped \
  --network "$NET_NAME" \
  -p 127.0.0.1:3005:3000 \
  -e "WHATSAPP_DEFAULT_ENGINE=NOWEB" \
  -e "WAHA_API_KEY=$WAHA_KEY" \
  -e "WAHA_DASHBOARD_ENABLED=true" \
  -v zaurbek_waha_sessions:/app/.sessions \
  devlikeapro/waha:latest

echo "==> 5. Rebuilding and restarting zaurbek-api on $NET_NAME"
cd "$REPO_DIR/server"
docker build -t zaurbek-api .
docker rm -f zaurbek-api >/dev/null 2>&1 || true
docker run -d \
  --name zaurbek-api \
  --restart unless-stopped \
  --network "$NET_NAME" \
  -p 127.0.0.1:8787:8787 \
  --env-file "$ENV_FILE" \
  -v "$REPO_DIR/server/data:/app/data" \
  zaurbek-api

echo "==> 6. Waiting for WAHA & starting default session..."
sleep 6
curl -s -X POST "http://127.0.0.1:3005/api/sessions/start" \
  -H "Content-Type: application/json" \
  -H "X-Api-Key: $WAHA_KEY" \
  -d '{"name":"default"}' >/dev/null 2>&1 || true

echo ""
echo "=========================================================="
echo "  WAHA + Zaurbek API updated successfully!"
echo "  Health check:"
curl -s http://127.0.0.1:8787/api/health || true
echo ""
echo ""
echo "  To link your store WhatsApp (1-time QR scan):"
echo "  1) Save QR image: curl -s -H \"X-Api-Key: $WAHA_KEY\" \"http://127.0.0.1:3005/api/default/auth/qr?format=image\" -o /tmp/wa_qr.png"
echo "  2) Or open SSH tunnel from your PC: ssh -L 3005:127.0.0.1:3005 root@93.171.232.209"
echo "     then open http://localhost:3005/dashboard/ (API Key is in /opt/zaurbek/server/.env)"
echo "=========================================================="
