#!/usr/bin/env bash
set -euo pipefail

# Zaurbek.kz — 1-command installer for Sellbird (AI B2B outreach) on VPS (93.171.232.209)
# Run on VPS:
#   cd /opt/zaurbek && git pull origin main && bash server/setup-sellbird.sh

REPO_DIR="/opt/zaurbek"
ENV_FILE="$REPO_DIR/server/.env"
SB_DIR="/opt/sellbird"
NET_NAME="zaurbek-net"

echo "==> 1. Updating Zaurbek repo & network"
cd "$REPO_DIR"
git pull origin main
docker network inspect "$NET_NAME" >/dev/null 2>&1 || docker network create "$NET_NAME"

echo "==> 2. Cloning / updating official Sellbird repo ($SB_DIR)"
if [ ! -d "$SB_DIR/.git" ]; then
  git clone https://github.com/ethanplusai/sellbird.git "$SB_DIR"
else
  (cd "$SB_DIR" && git pull origin main || true)
fi

echo "==> 3. Configuring shared webhook secret in $ENV_FILE"
touch "$ENV_FILE"
if ! grep -q '^SELLBIRD_WEBHOOK_SECRET=' "$ENV_FILE"; then
  SB_SEC="zb_sb_$(openssl rand -hex 16)"
  echo "SELLBIRD_WEBHOOK_SECRET=$SB_SEC" >> "$ENV_FILE"
else
  SB_SEC="$(grep '^SELLBIRD_WEBHOOK_SECRET=' "$ENV_FILE" | head -n1 | cut -d= -f2-)"
fi
if ! grep -q '^SELLBIRD_INBOUND_URL=' "$ENV_FILE"; then
  echo "SELLBIRD_INBOUND_URL=http://zaurbek-sellbird:5555/api/inbound" >> "$ENV_FILE"
fi

echo "==> 4. Creating $SB_DIR/.env with info@zaurbek.kz mail settings (if missing)"
if [ ! -f "$SB_DIR/.env" ]; then
  cp "$SB_DIR/.env.example" "$SB_DIR/.env" 2>/dev/null || touch "$SB_DIR/.env"
  cat <<EOF >> "$SB_DIR/.env"

# --- Zaurbek.kz Mail (Brevo SMTP + ImprovMX) & Webhook ---
SMTP_HOST=smtp-relay.brevo.com
SMTP_PORT=587
SMTP_USER=CHANGE_ME_BREVO_SMTP_LOGIN
SMTP_PASS=CHANGE_ME_BREVO_SMTP_KEY
FROM_EMAIL=info@zaurbek.kz
SELLBIRD_WEBHOOK_URL=http://zaurbek-api:8787/api/sellbird/webhook
SELLBIRD_WEBHOOK_SECRET=$SB_SEC
EOF
fi

echo "==> 5. Building & starting zaurbek-sellbird Docker container (127.0.0.1:5555)"
cd "$SB_DIR"
# Fix missing libatomic1 in python:3.12-slim for playwright driver node binary
if ! grep -q "libatomic1" Dockerfile; then
  sed -i '/^FROM /a RUN apt-get update && apt-get install -y --no-install-recommends libatomic1 && rm -rf /var/lib/apt/lists/*' Dockerfile
fi
docker build -t zaurbek-sellbird .
docker rm -f zaurbek-sellbird >/dev/null 2>&1 || true
docker run -d \
  --name zaurbek-sellbird \
  --restart unless-stopped \
  --network "$NET_NAME" \
  -p 127.0.0.1:5555:5555 \
  --env-file "$SB_DIR/.env" \
  -v "$SB_DIR/data:/app/data" \
  zaurbek-sellbird

echo "==> 6. Rebuilding & restarting zaurbek-api with Sellbird webhook support"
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

sleep 3
echo ""
echo "=========================================================="
echo "  Sellbird + Zaurbek API installed!"
echo "  API health:"
curl -s http://127.0.0.1:8787/api/health || true
echo ""
echo ""
echo "  NEXT STEPS:"
echo "  1) Put your info@zaurbek.kz password into /opt/sellbird/.env:"
echo "     nano /opt/sellbird/.env   (replace CHANGE_ME_INFO_PASSWORD)"
echo "     docker restart zaurbek-sellbird"
echo "  2) Open Sellbird Dashboard via SSH tunnel from your PC:"
echo "     ssh -L 5555:127.0.0.1:5555 root@93.171.232.209"
echo "     -> http://127.0.0.1:5555"
echo "  3) Train Sellbird on zaurbek.kz:"
echo "     docker exec -it zaurbek-sellbird sellbird train https://zaurbek.kz"
echo "=========================================================="
