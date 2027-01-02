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
SMTP_USERNAME=CHANGE_ME_BREVO_SMTP_LOGIN
SMTP_PASSWORD=CHANGE_ME_BREVO_SMTP_KEY
FROM_EMAIL=info@zaurbek.kz
SELLBIRD_WEBHOOK_URL=http://zaurbek-api:8787/api/sellbird/webhook
SELLBIRD_WEBHOOK_SECRET=$SB_SEC
EOF
fi

echo "==> 5. Building & starting zaurbek-sellbird Docker container (with Codex 0.159.3 + libatomic1)"
cd "$SB_DIR"
# Fix missing libatomic1 for Playwright and install Node.js + exact Codex CLI 0.159.3 for ChatGPT Plus
if ! grep -q "@openai/codex@0.159.3" Dockerfile; then
  sed -i '/^FROM /a RUN apt-get update && apt-get install -y --no-install-recommends libatomic1 nodejs npm && npm install -g @openai/codex@0.159.3 && rm -rf /var/lib/apt/lists/*' Dockerfile
fi
mkdir -p "$SB_DIR/data" "$SB_DIR/codex"
chmod 777 "$SB_DIR/data" "$SB_DIR/codex"
docker build -t zaurbek-sellbird .
docker rm -f zaurbek-sellbird >/dev/null 2>&1 || true
docker run -d \
  --name zaurbek-sellbird \
  --restart unless-stopped \
  --network "$NET_NAME" \
  -p 127.0.0.1:5555:5555 \
  --env-file "$SB_DIR/.env" \
  -v "$SB_DIR/data:/app/data" \
  -v "$SB_DIR/codex:/home/sellbird/.codex" \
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

sleep 4
echo ""
echo "=========================================================="
echo "  Sellbird (ChatGPT Codex 0.159.3) + Zaurbek API ready!"
echo "  Dashboard link:"
docker logs --tail 10 zaurbek-sellbird || true
echo ""
echo "  NEXT STEPS:"
echo "  1) Sign in with ChatGPT Plus:"
echo "     docker exec -it zaurbek-sellbird codex login --device-auth"
echo "  2) Train Sellbird on zaurbek.kz via ChatGPT:"
echo "     docker exec -it zaurbek-sellbird python -m sellbird train https://zaurbek.kz --provider codex --model gpt-5.5"
echo "=========================================================="
