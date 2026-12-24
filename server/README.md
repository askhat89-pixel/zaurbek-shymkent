# Заурбек Backend API — Ортақ сервер, база және Telegram хабарлама

Бұл папка **«Заурбек»** (Сатып алушы) және **«Заурбек Бизнес PRO»** (Сатушы) қосымшаларын бір ортақ базаға қосады:
- **База:** әдепкі бойынша **SQLite** (Node.js 22 ішіндегі `node:sqlite`, ешқандай қосымша орнатусыз!), ал `DATABASE_URL` берсеңіз — **PostgreSQL / Supabase**.
- **B2B қауіпсіздік:** `invoice` («Счет на оплату») тапсырыстары серверде міндетті түрде `awaiting_payment` (`statusIndex: -1`) болып сақталады. `✓ Ақша түсті` басылмайынша сервер тапсырысты жинауға жібермейді (`409 Conflict`).
- **ҚҚС 16%:** серверде автоматты түрде есептеледі (`round(total * 16 / 116)`).
- **Telegram хабарлама:** жаңа тапсырыс пен **`✓ Ақша түсті`** батырмасы `@zaurbek_shym_bot` чатына бірден барады.

## 1. Локалды тексеру (5 секунд)
```bash
cd server
cp .env.example .env
# .env ішіне SELLER_API_KEY, TELEGRAM_BOT_TOKEN, TELEGRAM_ADMIN_CHAT_ID жазыңыз
npm start
```

Автоматты E2E тест:
```bash
SELLER_API_KEY=test-seller-key-123 PORT=8787 node --no-warnings server.js &
SELLER_API_KEY=test-seller-key-123 API_BASE=http://127.0.0.1:8787 npm test
```

## 2. Интернетке шығару (Render.com — 1 басумен)
1. [Render.com](https://render.com) → **New → Blueprint** → `askhat89-pixel/zaurbek-shymkent` репозиториясын таңдаңыз (`server/render.yaml` автоматты оқылады).
2. Тек екі айнымалыны енгізіңіз:
   - `TELEGRAM_BOT_TOKEN` — `@BotFather`-дан алған **жаңа** токен
   - `TELEGRAM_ADMIN_CHAT_ID` — сіздің Telegram chat ID
3. `SELLER_API_KEY` және `TELEGRAM_WEBHOOK_SECRET` Render өзі қауіпсіз генерациялайды.
4. Дайын HTTPS URL-ді (мысалы, `https://zaurbek-backend.onrender.com`) екі қосымшаға енгізіңіз:
   - **Сатушы PRO → Дүкен → «Сервер & Telegram»**: Server URL + `SELLER_API_KEY`
   - **Сатып алушы → Профиль → «Онлайн сервер»**: Server URL (немесе сілтемеге `?api=https://zaurbek-backend.onrender.com` қосу)

## 3. Telegram батырмаларын («✓ Ақша түсті») тікелей Telegram-нан істету
Сервер HTTPS-пен іске қосылған соң бір рет webhook тіркеңіз:
```bash
curl -X POST "https://api.telegram.org/bot<TOKEN>/setWebhook" \
  -H "Content-Type: application/json" \
  -d '{
    "url": "https://zaurbek-backend.onrender.com/api/telegram/webhook",
    "secret_token": "<TELEGRAM_WEBHOOK_SECRET>"
  }'
```
Содан кейін жаңа B2B тапсырыс келгенде **тура Telegram ішінен `✓ Ақша түсті`** батырмасын баса аласыз — база да, Сатушы PRO да, Сатып алушы экраны да бірден жаңарады!
