# Заурбек (api.zaurbek.kz) — Өз серверіңізге орнату (Ubuntu / Linux)

## 1. Hoster.kz DNS жазбасы
`hoster.kz` → `zaurbek.kz` → DNS басқару → **A-жазба** қосыңыз:
- **Аты (Subdomain):** `api`
- **IP:** серверіңіздің IPv4 мекенжайы (мыс: `185.xxx.xxx.xxx`)

## 2. Серверге кодты жүктеу (SSH)
```bash
git clone https://github.com/askhat89-pixel/zaurbek-shymkent.git
cd zaurbek-shymkent/server
cp .env.example .env
nano .env
```

`.env` ішінде міндетті түрде толтырыңыз:
```env
PORT=8787
PUBLIC_BASE_URL=https://api.zaurbek.kz
STORE_SITE_URL=https://zaurbek.kz

# Сатушы авторизациясы (міндетті!)
SELLER_API_KEY=<ұзын-кездейсоқ-құпиясөз>
SELLER_ADMIN_PHONE=+77022100532
SELLER_ADMIN_PASSWORD=<кемі-8-таңбалы-құпиясөз>

# Telegram хабарламалар (@BotFather арқылы жаңа токен!)
TELEGRAM_BOT_TOKEN=
TELEGRAM_ADMIN_CHAT_ID=1005206230
TELEGRAM_WEBHOOK_SECRET=<кездейсоқ-құпиясөз>

# Нақты SMS-код (Mobizon.kz)
SMS_DEMO_MODE=0
MOBIZON_API_KEY=
MOBIZON_SENDER=

# Онлайн төлем (Halyk ePay v2 / Halyk Pay)
HALYK_EPAY_CLIENT_ID=
HALYK_EPAY_CLIENT_SECRET=
HALYK_EPAY_TERMINAL_ID=
HALYK_EPAY_TEST_MODE=1

# Онлайн төлем (Freedom Pay / PayBox.kz)
FREEDOMPAY_MERCHANT_ID=
FREEDOMPAY_SECRET_KEY=
FREEDOMPAY_TEST_MODE=1
PAYMENT_WEBHOOK_SECRET=<кездейсоқ-құпиясөз>
```

> Назар аударыңыз: `.env` файлын ешқашан GitHub-қа жүктемеңіз (`.gitignore`-да тұр).

## 3. Docker арқылы іске қосу (ең оңай тәсіл)
```bash
docker build -t zaurbek-backend .
docker run -d --name zaurbek-api --restart unless-stopped \
  -p 127.0.0.1:8787:8787 \
  -v $(pwd)/data:/app/data \
  --env-file .env \
  zaurbek-backend
```

Тексеру:
```bash
curl http://127.0.0.1:8787/api/health
```

## 4. Автоматты HTTPS (Caddy)
```bash
sudo apt install -y caddy
```
`/etc/caddy/Caddyfile`:
```caddy
api.zaurbek.kz {
    reverse_proxy 127.0.0.1:8787
}
```
Іске қосу:
```bash
sudo systemctl reload caddy
curl https://api.zaurbek.kz/api/health
```

## 5. Callback мекенжайлары (Провайдер кабинетіне)
- **Halyk ePay v2 postLink (`POST`):** `https://api.zaurbek.kz/api/payments/halyk/callback` *(автоматты түрде `?orderId=...` қосылып жіберіледі)*
- **Freedom Pay Result URL (`POST`):** `https://api.zaurbek.kz/api/payments/freedompay/callback`
- **Жалпы төлем Webhook (`POST`):** `https://api.zaurbek.kz/api/payments/webhook` (header: `x-payment-webhook-secret`)
- **Telegram Bot Webhook:**
  ```bash
  curl -X POST "https://api.telegram.org/bot<TOKEN>/setWebhook" \
    -d "url=https://api.zaurbek.kz/api/telegram/webhook" \
    -d "secret_token=<TELEGRAM_WEBHOOK_SECRET>"
  ```
