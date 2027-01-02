import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createStore, calcVat16, stripSecretOrderFields } from './db.js';
import { createTelegramNotifier, escHtml } from './telegram.js';
import { createSmsSender } from './sms.js';
import { createAuthChannels } from './auth_channels.js';
import { createPaymentGateway } from './payments.js';
import { createAiSmetaService } from './ai_smeta.js';
import { calcDeliveryFee, calcCashback, CASHBACK_RATE } from './commerce_rules.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Minimal .env loader (no external dotenv dependency needed)
function loadDotEnv() {
  const envPath = path.join(__dirname, '.env');
  if (!fs.existsSync(envPath)) return;
  for (const raw of fs.readFileSync(envPath, 'utf-8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const k = line.slice(0, eq).trim();
    const v = line.slice(eq + 1).trim().replace(/^['"]|['"]$/g, '');
    if (!(k in process.env)) process.env[k] = v;
  }
}
loadDotEnv();

const PORT = Number(process.env.PORT || 8787);
const SELLER_API_KEY = process.env.SELLER_API_KEY || '';
const ONEC_API_KEY = process.env.ONEC_API_KEY || '';
const SELLER_ADMIN_PHONE = process.env.SELLER_ADMIN_PHONE || '';
const SELLER_ADMIN_PASSWORD = process.env.SELLER_ADMIN_PASSWORD || '';
const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || '';
const TELEGRAM_ADMIN_CHAT_ID = process.env.TELEGRAM_ADMIN_CHAT_ID || '';
const TELEGRAM_WEBHOOK_SECRET = process.env.TELEGRAM_WEBHOOK_SECRET || '';
const CORS_ORIGINS = (process.env.CORS_ORIGINS || '*').split(',').map(s => s.trim()).filter(Boolean);

function normalizePhone(raw) {
  let d = String(raw || '').replace(/\D/g, '');
  if (d.length === 11 && d.startsWith('8')) d = '7' + d.slice(1);
  if (d.length === 10 && d.startsWith('7')) d = '7' + d;
  if (d.length !== 11 || !d.startsWith('7')) return '';
  return '+' + d;
}

const sellerLoginAttempts = new Map(); // key -> { count, lockUntil }
function checkSellerRateLimit(key) {
  const rec = sellerLoginAttempts.get(key);
  if (!rec) return 0;
  if (rec.lockUntil && rec.lockUntil > Date.now()) return Math.ceil((rec.lockUntil - Date.now()) / 1000);
  if (rec.lockUntil && rec.lockUntil <= Date.now()) { sellerLoginAttempts.delete(key); return 0; }
  return 0;
}
function recordSellerLoginFail(key) {
  const rec = sellerLoginAttempts.get(key) || { count: 0, lockUntil: 0 };
  rec.count += 1;
  if (rec.count >= 5) { rec.lockUntil = Date.now() + 60 * 1000; rec.count = 0; }
  sellerLoginAttempts.set(key, rec);
  return rec.lockUntil > Date.now() ? Math.ceil((rec.lockUntil - Date.now()) / 1000) : 0;
}
function clearSellerLoginFail(key) { sellerLoginAttempts.delete(key); }

const ENTITIES = {
  ip: {
    id: 'ip',
    name: 'ИП ZAURBEK',
    taxMode: 'УСН (ҚҚС-сыз)',
    bin: '991227301723',
    kbe: '19',
    knp: '710',
    bank: 'АО "Kaspi Bank"',
    bik: 'CASPKZKA',
    iban: 'KZ87 722S 0000 5866 6592',
    address: 'Шымкент қ., Арғынбеков көш., 5/7, 1–2 қабат',
    phone: '+7 (702) 210-05-32',
    vatRate: 0,
  },
  too: {
    id: 'too',
    name: 'ТОО «Electicity SHYM»',
    taxMode: 'ҚҚС 16% • ЭСФ',
    bin: '231240012624',
    kbe: '17',
    knp: '710',
    bank: 'АО «БанкЦентрКредит»',
    bik: 'KCJBKZKX',
    iban: 'KZ74 8562 2031 3488 6649',
    director: 'Пулатов Мадиёр Оринбасарович',
    address: 'Казахстан, Туркестанская область, Сарыагашский район, Акжарский сельский округ, село Акжар, улица О.Турганбек, дом 74',
    phone: '+7 (702) 210-05-32',
    vatRate: 16,
  },
};

function safeEqual(a, b) {
  if (!a || !b) return false;
  const ab = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  if (ab.length !== bb.length) return false;
  return crypto.timingSafeEqual(ab, bb);
}

function getCorsOrigin(reqOrigin) {
  if (CORS_ORIGINS.includes('*')) return reqOrigin || '*';
  if (reqOrigin && CORS_ORIGINS.includes(reqOrigin)) return reqOrigin;
  return CORS_ORIGINS[0] || 'https://zaurbek.kz,https://www.zaurbek.kz,https://askhat89-pixel.github.io';
}

function setCors(req, res) {
  res.setHeader('Access-Control-Allow-Origin', getCorsOrigin(req.headers.origin));
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,PUT,DELETE,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, x-seller-key, x-1c-key, x-telegram-bot-api-secret-token, x-payment-webhook-secret');
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(body);
}

async function readRawBody(req, limitBytes = 6 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', chunk => {
      size += chunk.length;
      if (size > limitBytes) {
        reject(Object.assign(new Error('Body too large'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf-8')));
    req.on('error', reject);
  });
}

async function readJson(req, limitBytes = 6 * 1024 * 1024) {
  const raw = await readRawBody(req, limitBytes);
  if (!raw) return {};
  try { return JSON.parse(raw); }
  catch { throw Object.assign(new Error('Invalid JSON'), { status: 400 }); }
}

async function readFormOrJson(req) {
  const ct = String(req.headers['content-type'] || '').toLowerCase();
  const raw = await readRawBody(req, 1024 * 1024);
  if (!raw) return {};
  if (ct.includes('application/x-www-form-urlencoded')) {
    return Object.fromEntries(new URLSearchParams(raw).entries());
  }
  try { return JSON.parse(raw); }
  catch { return Object.fromEntries(new URLSearchParams(raw).entries()); }
}

function getBearerFromReq(req) {
  const h = req.headers.authorization || '';
  return h.startsWith('Bearer ') ? h.slice(7).trim() : '';
}

async function getSellerAuth(req) {
  const suppliedKey = req.headers['x-seller-key'] || '';
  if (SELLER_API_KEY && suppliedKey && safeEqual(suppliedKey, SELLER_API_KEY)) {
    return { mode: 'apiKey', user: { id: 'owner_api_key', phone: normalizePhone(SELLER_ADMIN_PHONE) || 'API-KEY', name: 'Владелец (API Key)', role: 'admin', active: true } };
  }
  const token = getBearerFromReq(req);
  if (token) {
    const sellerUser = await store.getSellerSessionUser(token);
    if (sellerUser) return { mode: 'session', token, user: sellerUser };
  }
  return null;
}

async function requireSeller(req, res, { adminOnly = false } = {}) {
  const auth = await getSellerAuth(req);
  if (!auth) {
    const hasConfigured = Boolean(SELLER_API_KEY) || (await store.countSellerUsers()) > 0;
    if (!hasConfigured) {
      sendJson(res, 503, { error: 'Сатушы авторизациясы серверде бапталмаған (SELLER_ADMIN_PHONE/PASSWORD немесе SELLER_API_KEY орнатыңыз)' });
      return null;
    }
    sendJson(res, 401, { error: 'Рұқсат жоқ: сатушы аккаунтымен кіріңіз' });
    return null;
  }
  if (adminOnly && auth.user.role !== 'admin') {
    sendJson(res, 403, { error: 'Бұл әрекет тек әкімшіге (Admin) рұқсат етілген' });
    return null;
  }
  return auth;
}

async function requireOneCOrSeller(req, res) {
  const oneCKey = String(req.headers['x-1c-key'] || '').trim();
  const authHeader = String(req.headers.authorization || '').trim();
  const bearer = authHeader.toLowerCase().startsWith('bearer ') ? authHeader.slice(7).trim() : '';
  if (ONEC_API_KEY && (safeEqual(oneCKey, ONEC_API_KEY) || safeEqual(bearer, ONEC_API_KEY))) {
    return { mode: '1c_key', actor: '1c_agent', user: { id: '1c_agent', role: 'admin', name: '1C Sync Agent' } };
  }
  const sellerAuth = await getSellerAuth(req);
  if (sellerAuth) {
    return { ...sellerAuth, actor: sellerAuth.user?.phone || 'seller' };
  }
  const hasConfigured = Boolean(ONEC_API_KEY) || Boolean(SELLER_API_KEY) || (await store.countSellerUsers()) > 0;
  if (!hasConfigured) {
    sendJson(res, 503, { error: '1С API кілті серверде бапталмаған (ONEC_API_KEY орнатыңыз)' });
    return null;
  }
  sendJson(res, 401, { error: 'Рұқсат жоқ: жарамды X-1C-Key немесе сатушы сессиясы қажет' });
  return null;
}

function fmtMoney(n) {
  return `${Number(n || 0).toLocaleString('ru-RU').replaceAll(',', ' ')} ₸`;
}

function renderInvoiceHtml(order) {
  const ent = ENTITIES[order.sellerId] || ENTITIES.too;
  const net = order.total - order.vat16;
  const rows = (order.items || []).map((it, idx) => {
    const qty = Number(it.qty || 1);
    const price = Number(it.price || 0);
    return `<tr>
      <td>${idx + 1}</td>
      <td>${escHtml(it.title || it.name || 'Тауар')}</td>
      <td style="text-align:right">${qty}</td>
      <td style="text-align:right">${fmtMoney(price)}</td>
      <td style="text-align:right"><b>${fmtMoney(qty * price)}</b></td>
    </tr>`;
  }).join('');
  const badge = order.paymentStatus === 'paid'
    ? '<span style="background:#dcfce7;color:#15803d;padding:4px 10px;border-radius:99px;font-weight:700">✓ ТӨЛЕНДІ</span>'
    : '<span style="background:#fef3c7;color:#b45309;padding:4px 10px;border-radius:99px;font-weight:700">⏳ ТӨЛЕМ КҮТІЛУДЕ</span>';

  return `<!doctype html><html lang="kk"><head><meta charset="utf-8"><title>СЧЕТ НА ОПЛАТУ № ${escHtml(order.id)}</title>
  <style>body{font-family:system-ui,-apple-system,sans-serif;max-width:780px;margin:24px auto;padding:24px;color:#0f172a}
  table{width:100%;border-collapse:collapse;margin:16px 0}th,td{border:1px solid #cbd5e1;padding:8px;font-size:13px}
  th{background:#f1f5f9;text-align:left}.box{border:1px solid #cbd5e1;border-radius:10px;padding:12px;margin:10px 0;font-size:13px}
  @media print{.no-print{display:none}}</style></head><body>
  <div style="display:flex;justify-content:space-between;align-items:center">
    <h2 style="margin:0">СЧЕТ НА ОПЛАТУ № ${escHtml(order.id)}</h2>${badge}
  </div>
  <p style="color:#64748b;font-size:13px">Күні / Дата: ${escHtml(order.date)} • КНП: ${ent.knp}</p>
  <div class="box"><b>Жеткізуші / Поставщик:</b><br>${escHtml(ent.name)} • БИН: ${ent.bin} • КБе: ${ent.kbe}<br>
    ИИК: ${ent.iban} • ${escHtml(ent.bank)} • БИК: ${ent.bik}<br>${escHtml(ent.address)}</div>
  <div class="box"><b>Сатып алушы / Покупатель:</b><br>${escHtml(order.companyName || order.buyer)}
    ${order.companyBin ? `<br>БИН/ИИН: ${escHtml(order.companyBin)}` : ''}
    ${order.companyIban ? `<br>ИИК: ${escHtml(order.companyIban)}` : ''}
    <br>Телефон: ${escHtml(order.phone)}</div>
  <table><thead><tr><th>#</th><th>Тауар атауы</th><th>Саны</th><th>Бағасы</th><th>Сомасы</th></tr></thead><tbody>${rows}</tbody></table>
  <div style="text-align:right;font-size:14px;line-height:1.8">
    ${order.vat16 > 0 ? `ҚҚС-сыз / Без НДС: ${fmtMoney(net)}<br>ҚҚС 16% / НДС 16%: <b>${fmtMoney(order.vat16)}</b><br>` : 'ҚҚС-сыз / Без НДС<br>'}
    <span style="font-size:18px;font-weight:800">Төлеуге / Итого: ${fmtMoney(order.total)}</span>
  </div>
  <p class="no-print" style="margin-top:20px"><button onclick="window.print()" style="padding:10px 18px;font-weight:700;cursor:pointer">🖨 PDF / Басып шығару</button></p>
  <p style="color:#94a3b8;font-size:11px;margin-top:24px">Ескерту: демо-реквизиттер. Нақты төлем алдында сатушы реквизиттерін тексеріңіз.</p>
  </body></html>`;
}

const store = await createStore({
  databaseUrl: process.env.DATABASE_URL || '',
  sqlitePath: process.env.SQLITE_PATH || path.join(__dirname, 'data', 'zaurbek.sqlite'),
});
if (SELLER_ADMIN_PHONE && SELLER_ADMIN_PASSWORD) {
  const existingCount = await store.countSellerUsers();
  if (existingCount === 0) {
    const np = normalizePhone(SELLER_ADMIN_PHONE);
    if (np) await store.ensureSellerAdmin(np, SELLER_ADMIN_PASSWORD, 'Бас әкімші');
  }
}
const tg = createTelegramNotifier({
  botToken: TELEGRAM_BOT_TOKEN,
  adminChatId: TELEGRAM_ADMIN_CHAT_ID,
});
const sms = createSmsSender({
  mobizonApiKey: process.env.MOBIZON_API_KEY || '',
  mobizonSender: process.env.MOBIZON_SENDER || '',
  mobizonDomain: process.env.MOBIZON_DOMAIN || 'api.mobizon.kz',
  webhookUrl: process.env.SMS_WEBHOOK_URL || '',
  webhookToken: process.env.SMS_WEBHOOK_TOKEN || '',
  demoModeEnv: process.env.SMS_DEMO_MODE || '',
});
const tgLoginTokens = new Map();
const tgChatToLoginToken = new Map();
const authChannels = createAuthChannels({
  emailFrom: process.env.EMAIL_FROM || 'Zaurbek.kz <noreply@zaurbek.kz>',
  resendApiKey: process.env.RESEND_API_KEY || '',
  brevoApiKey: process.env.BREVO_API_KEY || '',
  emailWebhookUrl: process.env.EMAIL_WEBHOOK_URL || '',
  emailWebhookToken: process.env.EMAIL_WEBHOOK_TOKEN || '',
  wahaUrl: process.env.WAHA_URL || '',
  wahaApiKey: process.env.WAHA_API_KEY || '',
  wahaSession: process.env.WAHA_SESSION || 'default',
  whatsappCloudToken: process.env.WHATSAPP_CLOUD_TOKEN || '',
  whatsappPhoneId: process.env.WHATSAPP_PHONE_ID || '',
  greenApiInstanceId: process.env.GREEN_API_INSTANCE_ID || '',
  greenApiToken: process.env.GREEN_API_TOKEN || '',
  greenApiUrl: process.env.GREEN_API_URL || 'https://api.green-api.com',
  whatsappWebhookUrl: process.env.WHATSAPP_WEBHOOK_URL || '',
  whatsappWebhookToken: process.env.WHATSAPP_WEBHOOK_TOKEN || '',
  storeWhatsappPhone: process.env.STORE_WHATSAPP_PHONE || '77022100532',
  demoModeEnv: process.env.OTP_DEMO_MODE || '',
});
const payments = createPaymentGateway({
  freedomMerchantId: process.env.FREEDOMPAY_MERCHANT_ID || '',
  freedomSecretKey: process.env.FREEDOMPAY_SECRET_KEY || '',
  freedomTestMode: process.env.FREEDOMPAY_TEST_MODE ?? '1',
  freedomApiUrl: process.env.FREEDOMPAY_API_URL || 'https://api.freedompay.money/init_payment.php',
  halykClientId: process.env.HALYK_EPAY_CLIENT_ID || '',
  halykClientSecret: process.env.HALYK_EPAY_CLIENT_SECRET || '',
  halykTerminalId: process.env.HALYK_EPAY_TERMINAL_ID || '',
  halykTestMode: process.env.HALYK_EPAY_TEST_MODE ?? '1',
  kaspiPayLink: process.env.KASPI_PAY_LINK || 'https://pay.kaspi.kz/pay/lknrghn3',
  kaspiApiUrl: process.env.KASPI_PAY_API_URL || '',
  kaspiApiToken: process.env.KASPI_PAY_TOKEN || '',
  kaspiWebhookSecret: process.env.KASPI_WEBHOOK_SECRET || '',
  webhookSecret: process.env.PAYMENT_WEBHOOK_SECRET || '',
  publicBaseUrl: process.env.PUBLIC_BASE_URL || '',
  storeSiteUrl: process.env.STORE_SITE_URL || 'https://zaurbek.kz',
});
const aiSmeta = createAiSmetaService({
  geminiApiKey: process.env.GEMINI_API_KEY || '',
  geminiModel: process.env.GEMINI_MODEL || 'gemini-2.5-flash',
  openaiApiKey: process.env.OPENAI_API_KEY || '',
  openaiModel: process.env.OPENAI_MODEL || 'gpt-4o-mini',
});

function fmtKztWa(n) {
  return Math.round(Number(n) || 0).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ') + ' ₸';
}

function formatOrderWhatsAppReceipt(order, { paid = false } = {}) {
  const isToo = String(order.sellerId || '').toLowerCase() === 'too';
  const sellerLine = isToo
    ? 'ТОО «Electicity SHYM» (БИН 231240012624 • ҚҚС 16%)'
    : 'ИП ZAURBEK (ИИН 991227301723 • УСН)';
  const items = Array.isArray(order.items) ? order.items : [];
  const itemsLines = items.length
    ? items.map((it, idx) => {
        const qty = Math.max(1, Number(it.qty) || 1);
        const price = Number(it.price) || 0;
        const unit = it.unit || 'дана';
        return `${idx + 1}. ${it.title || it.code || 'Тауар'} × ${qty} ${unit} = ${fmtKztWa(price * qty)}`;
      }).join('\n')
    : (order.itemsText || '—');
  const isPickup = order.deliveryType === 'pickup';
  const delivLine = isPickup
    ? 'Дүкеннен алып кету (Тегін • Арғынбеков көш., 5/7)'
    : `Курьермен жеткізу (${fmtKztWa(order.deliveryFee || 0)}) • ${order.address || 'Шымкент'}`;
  const statusLine = paid
    ? '✅ *ТӨЛЕНДІ* (төлем расталды, тапсырыс жинауға жіберілді!)'
    : '⏳ *Төлем күтілуде* (төлем түскен соң WhatsApp-қа растау жібереміз)';
  const header = paid
    ? `✅ *ТӨЛЕМ СӘТТІ ҚАБЫЛДАНДЫ!*\n🧾 *ЗАУРБЕК — Төленген чек #${order.id}*`
    : `🧾 *ЗАУРБЕК (Шымкент) — Тапсырыс чегі #${order.id}*`;
  const lines = [
    header,
    `📅 Күні: ${order.date || new Date().toLocaleString('ru-RU')}`,
    `🏢 Сатушы: ${sellerLine}`,
    order.buyer ? `👤 Алушы: ${order.buyer}` : '',
    `📦 Алу: ${delivLine}`,
    '',
    '*Тауарлар:*',
    itemsLines,
    '',
    Number(order.vat16) > 0 ? `🏛 ҚҚС (16%): ${fmtKztWa(order.vat16)}` : '',
    `💰 *${paid ? 'Төленген сома' : 'Жалпы сомасы'}: ${fmtKztWa(order.total)}*`,
    `💳 Төлем тәсілі: ${order.payLabel || order.payMethod || 'Kaspi Pay / QR'}`,
    `📌 *Төлем күйі:* ${statusLine}`,
    '',
    '📍 Шымкент қ., Арғынбеков көш., 5/7 (09:00–19:00)',
    '📞 +7 (702) 210-05-32 • 🌐 https://zaurbek.kz',
  ].filter(v => v !== '');
  return lines.join('\n');
}

async function sendOrderWhatsAppReceipt(order, { paid = false } = {}) {
  if (!order) return { sent: false, reason: 'no_order' };
  const text = formatOrderWhatsAppReceipt(order, { paid });
  const res = await authChannels.sendWhatsAppMessage(order.phone, text);
  if (res.sent) {
    try {
      await store.logOrderEvent(
        order.id,
        'whatsapp_bot',
        paid ? 'wa_paid_receipt_sent' : 'wa_order_receipt_sent',
        paid ? 'Төленген чек клиенттің WhatsApp-ына жіберілді' : 'Тапсырыс чегі клиенттің WhatsApp-ына жіберілді'
      );
    } catch {}
  }
  return { ...res, text, paid };
}

const SELLBIRD_INBOUND_URL = String(process.env.SELLBIRD_INBOUND_URL || '').trim();
const SELLBIRD_API_KEY = String(process.env.SELLBIRD_API_KEY || '').trim();
const SELLBIRD_WEBHOOK_SECRET = String(process.env.SELLBIRD_WEBHOOK_SECRET || '').trim();

async function forwardLeadToSellbird(lead) {
  if (!SELLBIRD_INBOUND_URL) return { sent: false, reason: 'not_configured' };
  try {
    const headers = { 'Content-Type': 'application/json' };
    if (SELLBIRD_API_KEY) headers['Authorization'] = `Bearer ${SELLBIRD_API_KEY}`;
    const r = await fetch(SELLBIRD_INBOUND_URL, {
      method: 'POST',
      headers,
      body: JSON.stringify({ source: 'zaurbek.kz', ...lead }),
      signal: AbortSignal.timeout(8000),
    });
    return { sent: r.ok, status: r.status };
  } catch (err) {
    return { sent: false, error: err.message };
  }
}

const server = http.createServer(async (req, res) => {
  setCors(req, res);
  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  // Support HEAD requests cleanly across all GET endpoints (Googlebot, uptime monitors)
  if (req.method === 'HEAD') {
    req.method = 'GET';
    const origEnd = res.end.bind(res);
    res.end = () => origEnd();
  }

  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  const pathname = url.pathname;

  try {
    // 1. Health & public store requisites
    if (req.method === 'GET' && pathname === '/api/health') {
      const sellerUserCount = await store.countSellerUsers();
      return sendJson(res, 200, {
        ok: true,
        service: 'zaurbek-backend',
        dbMode: store.mode,
        telegramConfigured: tg.configured,
        smsProvider: sms.provider,
        smsDemoMode: sms.demoMode,
        authChannels: authChannels.getStatus(),
        payments: payments.getPublicStatus(),
        aiSmeta: aiSmeta.getStatus(),
        sellbirdConfigured: Boolean(SELLBIRD_INBOUND_URL || SELLBIRD_WEBHOOK_SECRET),
        sellerAuthConfigured: Boolean(SELLER_API_KEY) || sellerUserCount > 0,
        sellerUserCount,
        onecConfigured: Boolean(ONEC_API_KEY),
        time: new Date().toISOString(),
      });
    }

    if (req.method === 'GET' && pathname === '/api/settings/public') {
      return sendJson(res, 200, {
        entities: ENTITIES,
        vatRate: 16,
        smsProvider: sms.provider,
        smsDemoMode: sms.demoMode,
        authChannels: authChannels.getStatus(),
        payments: payments.getPublicStatus(),
        aiSmeta: aiSmeta.getStatus(),
      });
    }

    // 1a. AI-Сметашы: recognize photo / handwritten paper / messy text into structured items
    if (req.method === 'POST' && pathname === '/api/ai/smeta-parse') {
      const body = await readJson(req, 12 * 1024 * 1024);
      const out = await aiSmeta.parseSmeta({
        text: body.text || '',
        imageBase64: body.imageBase64 || '',
        mimeType: body.mimeType || 'image/jpeg',
      });
      return sendJson(res, out.ok ? 200 : (out.needsAiKey ? 200 : 400), out);
    }

    // 1b. WhatsApp / Email OTP Auth (Individual / IP / ТОО)
    const getBearer = () => {
      const h = req.headers.authorization || '';
      return h.startsWith('Bearer ') ? h.slice(7).trim() : '';
    };
    const normPhone = (raw) => {
      let d = String(raw || '').replace(/\D/g, '');
      if (d.length === 11 && d.startsWith('8')) d = '7' + d.slice(1);
      if (d.length === 10 && d.startsWith('7')) d = '7' + d;
      if (d.length !== 11 || !d.startsWith('7')) return '';
      return '+' + d;
    };
    const normEmail = (raw) => {
      const e = String(raw || '').trim().toLowerCase();
      return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e) ? e : '';
    };

    if (req.method === 'POST' && pathname === '/api/auth/request-otp') {
      const body = await readJson(req);
      const ch = ['email', 'whatsapp', 'sms'].includes(String(body.channel || '').toLowerCase())
        ? String(body.channel).toLowerCase()
        : (body.email && !body.phone ? 'email' : 'whatsapp');

      if (ch === 'email') {
        const email = normEmail(body.email);
        if (!email) return sendJson(res, 400, { error: 'Дұрыс Email мекенжайын жазыңыз (мыс: name@mail.kz)' });
        const st = authChannels.getStatus();
        const code = st.emailDemoMode ? '1234' : String(crypto.randomInt(1000, 10000));
        const { expiresAt } = await store.createOtp(email, code);
        const delivery = await authChannels.sendEmailOtp(email, code);
        return sendJson(res, 200, {
          ok: true,
          channel: 'email',
          email,
          expiresAt,
          provider: delivery.provider,
          demoMode: delivery.demoMode,
          ...(delivery.demoMode ? { demoCode: code } : {}),
        });
      }

      const phone = normPhone(body.phone);
      if (!phone) return sendJson(res, 400, { error: 'Телефон нөмірін +7 (7XX) XXX-XX-XX форматында жазыңыз' });

      if (ch === 'whatsapp') {
        const st = authChannels.getStatus();
        const code = st.whatsappDemoMode ? '1234' : String(crypto.randomInt(1000, 10000));
        const { expiresAt } = await store.createOtp(phone, code);
        const delivery = await authChannels.sendWhatsAppOtp(phone, code);
        return sendJson(res, 200, {
          ok: true,
          channel: 'whatsapp',
          phone,
          expiresAt,
          provider: delivery.provider,
          demoMode: delivery.demoMode,
          ...(delivery.waLink ? { waLink: delivery.waLink } : {}),
          ...(delivery.demoMode ? { demoCode: code } : {}),
        });
      }

      // Legacy SMS fallback (if SMS provider configured later)
      const code = sms.demoMode ? '1234' : String(crypto.randomInt(1000, 10000));
      const { expiresAt } = await store.createOtp(phone, code);
      const delivery = await sms.sendOtp(phone, code);
      return sendJson(res, 200, {
        ok: true,
        channel: 'sms',
        phone,
        expiresAt,
        provider: delivery.provider,
        demoMode: sms.demoMode,
        ...(sms.demoMode ? { demoCode: code } : {}),
      });
    }

    if (req.method === 'POST' && pathname === '/api/auth/verify-otp') {
      const body = await readJson(req);
      const ch = ['email', 'whatsapp', 'sms'].includes(String(body.channel || '').toLowerCase())
        ? String(body.channel).toLowerCase()
        : (body.email && !body.phone ? 'email' : 'whatsapp');
      const email = normEmail(body.email);
      const phone = normPhone(body.phone);
      const identifier = ch === 'email' ? email : phone;
      if (!identifier) {
        return sendJson(res, 400, { error: ch === 'email' ? 'Қате Email мекенжайы' : 'Қате телефон нөмірі' });
      }
      const code = String(body.code || '').replace(/\D/g, '');
      if (code.length !== 4) return sendJson(res, 400, { error: '4 санды растау кодын енгізіңіз' });
      const normAccType = ['ip', 'too'].includes(body.accountType) ? body.accountType : (body.accountType === 'company' ? 'too' : 'individual');
      const isBusiness = normAccType === 'ip' || normAccType === 'too';
      if (isBusiness && body.companyBin && String(body.companyBin).replace(/\D/g, '').length !== 12) {
        return sendJson(res, 400, { error: 'ИП / ТОО БСН/ИИН 12 сан болуы тиіс' });
      }
      const result = await store.verifyOtpAndLogin(identifier, code, {
        accountType: normAccType,
        phone: phone || '',
        email: email || '',
        name: String(body.name || '').slice(0, 120),
        companyName: String(body.companyName || '').slice(0, 160),
        companyBin: String(body.companyBin || '').replace(/\D/g, '').slice(0, 12),
        companyIban: String(body.companyIban || '').slice(0, 40),
        companyContact: String(body.companyContact || '').slice(0, 120),
      });
      return sendJson(res, 200, result);
    }

    if (req.method === 'POST' && pathname === '/api/auth/set-password') {
      const user = await store.getSessionUser(getBearer());
      if (!user) return sendJson(res, 401, { error: 'Авторизация қажет' });
      const body = await readJson(req);
      const pw = String(body.password || '').trim();
      if (pw.length < 4) return sendJson(res, 400, { error: 'Құпиясөз кемі 4 таңба болуы тиіс' });
      const updated = await store.setUserPassword(user.id, pw);
      return sendJson(res, 200, { ok: true, user: updated });
    }

    if (req.method === 'POST' && pathname === '/api/auth/login-password') {
      const body = await readJson(req);
      const rawLogin = String(body.login || body.phone || body.email || '').trim();
      const password = String(body.password || '');
      const identifier = rawLogin.includes('@') ? normEmail(rawLogin) : normPhone(rawLogin);
      if (!identifier || !password) {
        return sendJson(res, 400, { error: 'Логин (телефон/email) және құпиясөз енгізіңіз' });
      }
      const rlKey = 'buyer:' + identifier;
      const waitSec = checkSellerRateLimit(rlKey);
      if (waitSec > 0) return sendJson(res, 429, { error: `Тым көп қате әрекет! ${waitSec} секунд күтіңіз.` });
      const result = await store.loginUserWithPassword(identifier, password);
      if (!result) {
        const lockSec = recordSellerLoginFail(rlKey);
        return sendJson(res, 401, { error: lockSec > 0 ? `5 қате әрекет! ${lockSec} секундқа бұғатталды.` : 'Логин немесе құпиясөз қате (немесе әлі құпиясөз орнатылмаған)' });
      }
      clearSellerLoginFail(rlKey);
      return sendJson(res, 200, result);
    }

    if (req.method === 'POST' && pathname === '/api/auth/register-password') {
      const body = await readJson(req);
      const phone = normPhone(body.phone || body.login || '');
      const password = String(body.password || '').trim();
      const name = String(body.name || body.profile?.name || '').trim();
      if (!phone) return sendJson(res, 400, { error: 'Телефон нөмірін +7 (7XX) XXX-XX-XX форматында енгізіңіз' });
      if (password.length < 4) return sendJson(res, 400, { error: 'Құпиясөз кемі 4 таңба болуы тиіс' });
      const rlKey = 'reg:' + phone;
      const waitSec = checkSellerRateLimit(rlKey);
      if (waitSec > 0) return sendJson(res, 429, { error: `Тым көп әрекет! ${waitSec} секунд күтіңіз.` });
      const result = await store.registerUserWithPassword({
        phone,
        name,
        password,
        profile: {
          accountType: body.accountType || body.profile?.accountType || 'individual',
          name,
          email: body.email ? normEmail(body.email) : '',
          companyName: String(body.companyName || body.profile?.companyName || '').trim(),
          companyBin: String(body.companyBin || body.profile?.companyBin || '').replace(/\D/g, '').slice(0, 12),
          companyIban: String(body.companyIban || body.profile?.companyIban || '').trim(),
          companyContact: String(body.companyContact || body.profile?.companyContact || '').trim(),
        },
      });
      return sendJson(res, 200, { ok: true, ...result });
    }

    if (req.method === 'POST' && pathname === '/api/auth/telegram/start') {
      if (!TELEGRAM_BOT_TOKEN) {
        return sendJson(res, 503, { error: 'Telegram бот серверде бапталмаған' });
      }
      const body = await readJson(req).catch(() => ({}));
      const now = Date.now();
      for (const [k, v] of tgLoginTokens.entries()) {
        if (v.expiresAt < now) tgLoginTokens.delete(k);
      }
      const token = 'tg_' + crypto.randomBytes(12).toString('hex');
      const botUsername = String(process.env.TELEGRAM_BOT_USERNAME || 'zaurbek_shym_bot').replace(/^@+/, '');
      tgLoginTokens.set(token, {
        status: 'pending',
        createdAt: now,
        expiresAt: now + 10 * 60 * 1000,
        profile: body.profile && typeof body.profile === 'object' ? body.profile : {},
      });
      return sendJson(res, 200, {
        ok: true,
        token,
        botUsername,
        deepLink: `https://t.me/${botUsername}?start=login_${token}`,
        expiresInSec: 600,
      });
    }

    if (req.method === 'GET' && pathname === '/api/auth/telegram/poll') {
      const token = String(url.searchParams.get('token') || '').trim();
      const entry = tgLoginTokens.get(token);
      if (!entry || entry.expiresAt < Date.now()) {
        if (entry) tgLoginTokens.delete(token);
        return sendJson(res, 200, { ok: false, status: 'expired' });
      }
      if (entry.status !== 'verified') {
        return sendJson(res, 200, { ok: true, status: 'pending' });
      }
      tgLoginTokens.delete(token);
      return sendJson(res, 200, { ok: true, status: 'verified', user: entry.user, sessionToken: entry.sessionToken });
    }

    if (req.method === 'GET' && pathname === '/api/auth/cashback') {
      const user = await store.getSessionUser(getBearer());
      if (!user) return sendJson(res, 401, { error: 'Авторизация қажет' });
      const data = await store.getUserCashback(user.id);
      return sendJson(res, 200, { ok: true, rate: CASHBACK_RATE, ...data });
    }

    if (req.method === 'GET' && pathname === '/api/auth/me') {
      const user = await store.getSessionUser(getBearer());
      if (!user) return sendJson(res, 401, { error: 'Авторизация қажет' });
      return sendJson(res, 200, { user });
    }

    // Google Play / Apple App Store mandatory in-app Account Deletion
    if ((req.method === 'DELETE' && pathname === '/api/auth/me') || (req.method === 'POST' && pathname === '/api/auth/delete-account')) {
      const user = await store.getSessionUser(getBearer());
      if (!user) return sendJson(res, 401, { error: 'Авторизация қажет' });
      const deleted = await store.deleteBuyerAccount(user.id);
      return sendJson(res, 200, { ok: true, deleted });
    }

    if (req.method === 'PATCH' && pathname === '/api/auth/profile') {
      const user = await store.getSessionUser(getBearer());
      if (!user) return sendJson(res, 401, { error: 'Авторизация қажет' });
      const body = await readJson(req);
      if (['ip', 'too', 'company'].includes(body.accountType) && body.companyBin && String(body.companyBin).replace(/\D/g, '').length !== 12) {
        return sendJson(res, 400, { error: 'Компания БСН/ИИН 12 сан болуы тиіс' });
      }
      const updated = await store.updateUserProfile(user.id, body);
      return sendJson(res, 200, { user: updated });
    }

    if (req.method === 'POST' && pathname === '/api/auth/logout') {
      await store.deleteSession(getBearer());
      return sendJson(res, 200, { ok: true });
    }

    // 1c. Seller PRO Strict Authentication & Employee Allowlist
    if (req.method === 'POST' && pathname === '/api/seller/login') {
      const body = await readJson(req);
      const clientIp = String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'local').split(',')[0].trim();

      // Optional API-key login for owner
      if (body.apiKey) {
        const rlKey = `key|${clientIp}`;
        const locked = checkSellerRateLimit(rlKey);
        if (locked > 0) return sendJson(res, 429, { error: `Тым көп қате әрекет. ${locked} секунд күтіңіз`, retryAfter: locked });
        if (SELLER_API_KEY && safeEqual(body.apiKey, SELLER_API_KEY)) {
          clearSellerLoginFail(rlKey);
          return sendJson(res, 200, {
            ok: true,
            mode: 'apiKey',
            sellerUser: { id: 'owner_api_key', phone: normalizePhone(SELLER_ADMIN_PHONE) || 'API-KEY', name: 'Бас әкімші (API Key)', role: 'admin', active: true },
          });
        }
        const lockSec = recordSellerLoginFail(rlKey);
        return sendJson(res, lockSec > 0 ? 429 : 401, { error: lockSec > 0 ? `Тым көп қате әрекет. ${lockSec} сек күтіңіз` : 'Қате SELLER_API_KEY', retryAfter: lockSec || 0 });
      }

      const phone = normPhone(body.phone);
      const password = String(body.password || '');
      if (!phone || !password) {
        return sendJson(res, 400, { error: 'Телефон нөмірі мен құпиясөз (PIN) енгізіңіз' });
      }
      const rlKey = `${clientIp}|${phone}`;
      const locked = checkSellerRateLimit(rlKey);
      if (locked > 0) {
        return sendJson(res, 429, { error: `Тым көп қате әрекет. ${locked} секундтан соң қайталап көріңіз`, retryAfter: locked });
      }
      const loginRes = await store.verifySellerLogin(phone, password);
      if (!loginRes) {
        const lockSec = recordSellerLoginFail(rlKey);
        return sendJson(res, lockSec > 0 ? 429 : 401, {
          error: lockSec > 0
            ? `Қате әрекет көп! ${lockSec} секундқа бұғатталды`
            : 'Қате телефон нөмірі, құпиясөз немесе бұл нөмірге доступ жоқ',
          retryAfter: lockSec || 0,
        });
      }
      clearSellerLoginFail(rlKey);
      return sendJson(res, 200, {
        ok: true,
        mode: 'session',
        sellerUser: loginRes.sellerUser,
        sellerToken: loginRes.sellerToken,
        expiresAt: loginRes.expiresAt,
      });
    }

    if (req.method === 'GET' && pathname === '/api/seller/me') {
      const auth = await requireSeller(req, res);
      if (!auth) return;
      return sendJson(res, 200, { ok: true, mode: auth.mode, sellerUser: auth.user });
    }

    if (req.method === 'POST' && pathname === '/api/seller/logout') {
      const tok = getBearerFromReq(req);
      if (tok) await store.deleteSellerSession(tok);
      return sendJson(res, 200, { ok: true });
    }

    if (req.method === 'POST' && pathname === '/api/seller/change-password') {
      const auth = await requireSeller(req, res);
      if (!auth) return;
      if (auth.mode !== 'session') {
        return sendJson(res, 400, { error: 'API Key құпиясөзі сервердің .env баптауында өзгертіледі' });
      }
      const body = await readJson(req);
      const updated = await store.changeSellerPassword(auth.user.id, String(body.currentPassword || ''), String(body.newPassword || ''));
      return sendJson(res, 200, { ok: true, sellerUser: updated });
    }

    if (req.method === 'GET' && pathname === '/api/seller/users') {
      const auth = await requireSeller(req, res, { adminOnly: true });
      if (!auth) return;
      const users = await store.listSellerUsers();
      return sendJson(res, 200, { users });
    }

    if (req.method === 'POST' && pathname === '/api/seller/users') {
      const auth = await requireSeller(req, res, { adminOnly: true });
      if (!auth) return;
      const body = await readJson(req);
      const phone = normPhone(body.phone);
      if (!phone) return sendJson(res, 400, { error: 'Телефон нөмірін +7 (7XX) XXX-XX-XX форматында жазыңыз' });
      if (body.active === false) {
        const allU = await store.listSellerUsers();
        const activeAdmins = allU.filter(x => x.role === 'admin' && x.active);
        const target = allU.find(x => x.phone === phone);
        if (target && target.role === 'admin' && target.active && activeAdmins.length <= 1) {
          return sendJson(res, 409, { error: 'Соңғы белсенді әкімшіні өшіруге болмайды' });
        }
      }
      const user = await store.upsertSellerUser({
        phone,
        name: String(body.name || '').trim().slice(0, 100),
        role: ['admin', 'manager', 'warehouse', 'courier'].includes(body.role) ? body.role : 'manager',
        password: body.password ? String(body.password) : '',
        active: body.active !== false,
      });
      return sendJson(res, 201, { ok: true, user });
    }

    const sellerUserDelMatch = pathname.match(/^\/api\/seller\/users\/([^/]+)$/);
    if (req.method === 'DELETE' && sellerUserDelMatch) {
      const auth = await requireSeller(req, res, { adminOnly: true });
      if (!auth) return;
      const rawPhone = decodeURIComponent(sellerUserDelMatch[1]);
      const phone = normPhone(rawPhone);
      if (!phone) return sendJson(res, 400, { error: 'Қате телефон нөмірі' });
      const removed = await store.removeSellerUser(phone);
      if (!removed) return sendJson(res, 404, { error: 'Қызметкер табылмады' });
      return sendJson(res, 200, { ok: true, removed });
    }

    // 1d. Registered Buyers / Customers database (Жеке тұлға / ИП / ТОО)
    if (req.method === 'GET' && pathname === '/api/seller/customers') {
      const auth = await requireSeller(req, res);
      if (!auth) return;
      const type = String(url.searchParams.get('type') || 'all').toLowerCase();
      const q = String(url.searchParams.get('q') || '').trim();
      const limit = Number(url.searchParams.get('limit') || 200);
      const data = await store.listCustomers({ type, q, limit });
      return sendJson(res, 200, { ok: true, ...data });
    }

    // 2. Products
    if (req.method === 'GET' && pathname === '/api/products') {
      const isSeller = Boolean(await getSellerAuth(req));
      const rows = await store.listProducts({
        sellerId: url.searchParams.get('sellerId') || undefined,
        category: url.searchParams.get('category') || undefined,
        missingPhoto: url.searchParams.get('missingPhoto') === '1',
      });
      const safeRows = isSeller ? rows : rows.map(({ cost_price, ...rest }) => rest);
      return sendJson(res, 200, { products: safeRows });
    }

    // Server-rendered SEO product page (/p/:id) — real initial-HTML <title>, <meta description>, JSON-LD for Googlebot
    const ssrProdMatch = pathname.match(/^\/p\/([^/]+)$/);
    if (req.method === 'GET' && ssrProdMatch) {
      const pid = decodeURIComponent(ssrProdMatch[1]);
      const allProds = await store.listProducts({});
      const pr = allProds.find(x => String(x.id) === pid || String(x.sku || '') === pid);
      if (!pr) {
        res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<!DOCTYPE html><html lang="kk"><head><meta charset="UTF-8"><title>Тауар табылмады — Заурбек</title></head><body><h1>Тауар табылмады</h1><a href="https://zaurbek.kz/">Каталогқа оралу</a></body></html>');
        return;
      }
      const siteBase = (process.env.STORE_SITE_URL || 'https://zaurbek.kz').replace(/\/+$/, '');
      const apiProto = String(req.headers['x-forwarded-proto'] || 'https').split(',')[0].trim();
      const apiHost = String(req.headers['x-forwarded-host'] || req.headers.host || 'api.zaurbek.kz').split(',')[0].trim();
      const canonical = `${apiProto}://${apiHost}/p/${encodeURIComponent(pr.id)}`;
      const shopUrl = `${siteBase}/?product=${encodeURIComponent(pr.id)}`;
      const title = String(pr.title_ru || pr.title_kk || pr.id).trim();
      const priceNum = Math.max(0, Number(pr.price) || 0);
      const priceTxt = priceNum > 0 ? fmtKztWa(priceNum) : 'Бағасы сұраныс бойынша / Цена по запросу';
      let attrs = {};
      if (pr.attrs_json) { try { attrs = JSON.parse(pr.attrs_json) || {}; } catch {} }
      const desc = String(attrs.descRu || attrs.descKk || `${title} — ${priceTxt}. Шымкент, дүкен «Заурбек» (Арғынбеков 5/7). Жеткізу 2 000 ₸, өзі алып кету тегін.`).slice(0, 300);
      const imgUrl = pr.image_url ? (/^https?:/.test(pr.image_url) ? pr.image_url : `${siteBase}/${String(pr.image_url).replace(/^\/+/, '')}`) : `${siteBase}/icons/zaurbek-mark.png`;
      const ld = {
        '@context': 'https://schema.org',
        '@type': 'Product',
        name: title,
        sku: String(pr.sku || pr.id),
        description: desc,
        image: imgUrl,
        brand: { '@type': 'Brand', name: String(pr.manufacturer || 'Заурбек') },
        offers: {
          '@type': 'Offer',
          priceCurrency: 'KZT',
          price: String(priceNum),
          availability: Number(pr.stock) > 0 ? 'https://schema.org/InStock' : 'https://schema.org/PreOrder',
          url: shopUrl,
        },
      };
      const html = `<!DOCTYPE html>
<html lang="kk">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escHtml(title)} — ${escHtml(priceTxt)} | Заурбек (Шымкент)</title>
  <meta name="description" content="${escHtml(desc)}" />
  <link rel="canonical" href="${escHtml(canonical)}" />
  <meta property="og:type" content="product" />
  <meta property="og:title" content="${escHtml(title)} — Заурбек (Шымкент)" />
  <meta property="og:description" content="${escHtml(desc)}" />
  <meta property="og:image" content="${escHtml(imgUrl)}" />
  <meta property="og:url" content="${escHtml(canonical)}" />
  <script type="application/ld+json">${JSON.stringify(ld)}</script>
  <style>body{font-family:system-ui,-apple-system,Roboto,Arial,sans-serif;margin:0;background:#f8fafc;color:#0b2239;padding:24px 16px}.card{max-width:720px;margin:0 auto;background:#fff;border:1px solid #e2e8f0;border-radius:18px;padding:24px;box-shadow:0 8px 24px rgba(15,23,42,.06)}.img{max-width:320px;max-height:280px;object-fit:contain;display:block;margin:0 auto 18px}.price{font-size:26px;font-weight:900;color:#e07000;margin:10px 0}.btn{display:inline-block;padding:12px 20px;border-radius:12px;background:#0b2239;color:#fff;font-weight:800;text-decoration:none;margin-right:10px;margin-top:12px}.btn-wa{background:#16a34a}</style>
</head>
<body>
  <main class="card">
    <img class="img" src="${escHtml(imgUrl)}" alt="${escHtml(title)}" />
    <h1>${escHtml(title)}</h1>
    <div class="price">${escHtml(priceTxt)}</div>
    <p>${escHtml(desc)}</p>
    <p><b>Артикул:</b> ${escHtml(pr.sku || pr.id)} • <b>Өлшем бірлігі:</b> ${escHtml(pr.unit || 'дана')} • <b>Бренд:</b> ${escHtml(pr.manufacturer || 'Заурбек')}</p>
    <p>📍 Шымкент қ., Арғынбеков көш., 5/7 (09:00–19:00) • 📞 +7 (702) 210-05-32</p>
    <a class="btn" href="${escHtml(shopUrl)}">🛒 Дүкенде ашу / Купить на zaurbek.kz</a>
    <a class="btn btn-wa" href="https://wa.me/77022100532?text=${encodeURIComponent(`Сәлеметсіз бе! ${title} (${pr.sku || pr.id}) бойынша сұраймын.`)}">💬 WhatsApp</a>
  </main>
</body>
</html>`;
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'public, max-age=600' });
      res.end(html);
      return;
    }

    // Dynamic SEO sitemap.xml & Google Merchant Center feed
    if (req.method === 'GET' && pathname === '/api/seo/sitemap.xml') {
      const rows = await store.listProducts({});
      const apiProto = String(req.headers['x-forwarded-proto'] || 'https').split(',')[0].trim();
      const apiHost = String(req.headers['x-forwarded-host'] || req.headers.host || 'api.zaurbek.kz').split(',')[0].trim();
      const apiBase = `${apiProto}://${apiHost}`;
      const urls = rows.map(pr => `${apiBase}/p/${encodeURIComponent(pr.id)}`);
      const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.map(u => `  <url><loc>${escHtml(u)}</loc></url>`).join('\n')}\n</urlset>`;
      res.writeHead(200, { 'Content-Type': 'application/xml; charset=utf-8' });
      res.end(xml);
      return;
    }

    if (req.method === 'GET' && pathname === '/api/seo/merchant-feed.xml') {
      const rows = await store.listProducts({});
      const base = (process.env.STORE_SITE_URL || 'https://zaurbek.kz').replace(/\/+$/, '');
      const itemsXml = rows.map(pr => `    <item>
      <g:id>${escHtml(pr.id)}</g:id>
      <g:title>${escHtml(pr.title_ru || pr.title_kk)}</g:title>
      <g:description>${escHtml((pr.title_kk || '') + ' — Заурбек (Шымкент)')}</g:description>
      <g:link>${escHtml(base + '/?product=' + encodeURIComponent(pr.id))}</g:link>
      ${pr.image_url && /^https?:/.test(pr.image_url) ? `<g:image_link>${escHtml(pr.image_url)}</g:image_link>` : ''}
      <g:availability>${Number(pr.stock) > 0 ? 'in_stock' : 'out_of_stock'}</g:availability>
      <g:price>${Number(pr.price) || 0} KZT</g:price>
      <g:brand>${escHtml(pr.manufacturer || 'Заурбек')}</g:brand>
      <g:condition>new</g:condition>
    </item>`).join('\n');
      const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0" xmlns:g="http://base.google.com/ns/1.0"><channel><title>Заурбек — Шымкент</title><link>${base}</link><description>Электротовар және құрылыс материалдары</description>\n${itemsXml}\n</channel></rss>`;
      res.writeHead(200, { 'Content-Type': 'application/xml; charset=utf-8' });
      res.end(xml);
      return;
    }

    if (req.method === 'POST' && pathname === '/api/products') {
      if (!(await requireSeller(req, res))) return;
      const body = await readJson(req);
      if (!body.id || !(body.titleKk || body.title)) {
        return sendJson(res, 400, { error: 'id және titleKk міндетті' });
      }
      const saved = await store.upsertProduct(body);
      return sendJson(res, 201, { product: saved });
    }

    if (req.method === 'POST' && pathname === '/api/products/bulk') {
      if (!(await requireSeller(req, res))) return;
      const body = await readJson(req, 12 * 1024 * 1024);
      const list = Array.isArray(body.products) ? body.products : [];
      if (!list.length) return sendJson(res, 400, { error: 'products тізімі бос' });
      const results = [];
      let failed = 0;
      for (const item of list.slice(0, 500)) {
        if (!item || !item.id) { failed += 1; continue; }
        results.push(await store.upsertProduct(item));
      }
      const direction = String(body.source || 'csv_import');
      await store.recordSyncLog({
        direction: ['1c_to_site', 'csv_import', 'xml_import', 'paste_import'].includes(direction) ? direction : 'csv_import',
        status: failed > 0 ? 'partial' : 'ok',
        itemsTotal: list.length,
        itemsOk: results.length,
        itemsFailed: failed,
        summary: `Seller PRO импорт: ${results.length} тауар жаңартылды`,
      });
      const missingPhotoCount = results.filter(r => !r.image_url).length;
      return sendJson(res, 200, { count: results.length, failed, missingPhotoCount, products: results });
    }

    // 2b. Two-way 1C OData / HTTP Sync API
    if (req.method === 'GET' && pathname === '/api/1c/status') {
      if (!(await requireOneCOrSeller(req, res))) return;
      const st = await store.getSyncStatus();
      return sendJson(res, 200, {
        ok: true,
        onecConfigured: Boolean(ONEC_API_KEY),
        ...st,
      });
    }

    if (req.method === 'POST' && pathname === '/api/1c/sync/products') {
      if (!(await requireOneCOrSeller(req, res))) return;
      const body = await readJson(req, 16 * 1024 * 1024);
      const list = Array.isArray(body.products) ? body.products : [];
      if (!list.length) return sendJson(res, 400, { error: 'products тізімі бос' });
      let okCount = 0;
      let failed = 0;
      let missingPhotoCount = 0;
      for (const raw of list.slice(0, 1000)) {
        const id = String(raw?.id || raw?.sku || '').trim();
        const titleKk = String(raw?.titleKk || raw?.title || raw?.name || '').trim();
        if (!id || !titleKk) { failed += 1; continue; }
        const sellerId = raw?.sellerId === 'too' || raw?.entity === 'too' ? 'too' : 'ip';
        const saved = await store.upsertProduct({
          id,
          sku: String(raw?.sku || id).trim(),
          sellerId,
          category: raw?.category === 'build' || raw?.group === 'build' ? 'build' : 'electro',
          titleKk,
          titleRu: String(raw?.titleRu || titleKk).trim(),
          price: Math.max(0, Math.round(Number(raw?.price) || 0)),
          wholesalePrice: raw?.wholesalePrice != null ? Math.max(0, Math.round(Number(raw.wholesalePrice) || 0)) : null,
          costPrice: Math.max(0, Math.round(Number(raw?.costPrice ?? raw?.cost_price) || 0)),
          weightKg: Number(raw?.weightKg ?? raw?.weight_kg ?? 0) || 0,
          volumeM3: Number(raw?.volumeM3 ?? raw?.volume_m3 ?? 0) || 0,
          heavy: Boolean(raw?.heavy),
          manufacturer: raw?.manufacturer || raw?.brand || '',
          certificate: raw?.certificate || '',
          attrs: raw?.attrs || null,
          stock: Math.max(0, Math.round(Number(raw?.stock ?? raw?.qty) || 0)),
          unit: String(raw?.unit || 'дана').trim(),
          imageUrl: raw?.imageUrl || '',
          source: '1c',
        });
        okCount += 1;
        if (!saved?.image_url) missingPhotoCount += 1;
      }
      const note = body.batchInfo ? ` (${String(body.batchInfo).slice(0, 60)})` : '';
      await store.recordSyncLog({
        direction: '1c_to_site',
        status: failed > 0 ? (okCount > 0 ? 'partial' : 'error') : 'ok',
        itemsTotal: list.length,
        itemsOk: okCount,
        itemsFailed: failed,
        summary: `1С → Сайт${note}: ${okCount} тауар жаңартылды, суретсіз: ${missingPhotoCount}`,
      });
      return sendJson(res, 200, { ok: true, count: okCount, failed, missingPhotoCount });
    }

    if (req.method === 'GET' && pathname === '/api/1c/orders/pending') {
      if (!(await requireOneCOrSeller(req, res))) return;
      const onlyPaid = url.searchParams.get('onlyPaid') === '1';
      const sellerId = url.searchParams.get('sellerId') || undefined;
      const limit = Number(url.searchParams.get('limit') || 50);
      const orders = await store.listPendingOneCOrders({ onlyPaid, sellerId, limit });
      return sendJson(res, 200, {
        ok: true,
        count: orders.length,
        entities: ENTITIES,
        orders: orders.map(stripSecretOrderFields),
      });
    }

    const oneCAckMatch = pathname.match(/^\/api\/1c\/orders\/([^/]+)\/ack$/);
    if (req.method === 'POST' && oneCAckMatch) {
      const auth = await requireOneCOrSeller(req, res);
      if (!auth) return;
      const orderId = decodeURIComponent(oneCAckMatch[1]);
      const body = await readJson(req);
      const ok = body.ok !== false && !body.error;
      const updated = await store.ackOneCOrder(orderId, {
        ok,
        docNumber: String(body.docNumber || body.onecDocNumber || ''),
        docRef: String(body.docRef || ''),
        error: String(body.error || ''),
        actor: auth.actor || '1c_agent',
      });
      if (!updated) return sendJson(res, 404, { error: 'Тапсырыс табылмады' });
      await store.recordSyncLog({
        direction: 'site_to_1c',
        status: ok ? 'ok' : 'error',
        itemsTotal: 1,
        itemsOk: ok ? 1 : 0,
        itemsFailed: ok ? 0 : 1,
        summary: ok ? `Сайт → 1С: #${orderId} → ${updated.onecDocNumber}` : `Сайт → 1С қате (#${orderId}): ${updated.onecLastError}`,
      });
      return sendJson(res, 200, { ok: true, order: stripSecretOrderFields(updated) });
    }

    const photoMatch = pathname.match(/^\/api\/products\/([^/]+)\/photo$/);
    if (req.method === 'PATCH' && photoMatch) {
      if (!(await requireSeller(req, res))) return;
      const body = await readJson(req);
      if (!body.imageUrl) return sendJson(res, 400, { error: 'imageUrl міндетті' });
      const updated = await store.updateProductPhoto(decodeURIComponent(photoMatch[1]), String(body.imageUrl));
      if (!updated) return sendJson(res, 404, { error: 'Тауар табылмады' });
      return sendJson(res, 200, { product: updated });
    }

    // 3. Finance summary (Seller only)
    if (req.method === 'GET' && pathname === '/api/finance/summary') {
      if (!(await requireSeller(req, res))) return;
      return sendJson(res, 200, await store.getFinanceSummary());
    }

    // 4. Orders list (Seller only)
    if (req.method === 'GET' && pathname === '/api/orders') {
      if (!(await requireSeller(req, res))) return;
      const orders = await store.listOrders({
        sellerId: url.searchParams.get('sellerId') || undefined,
        statusIndex: url.searchParams.get('statusIndex') ?? undefined,
      });
      return sendJson(res, 200, { orders: orders.map(stripSecretOrderFields) });
    }

    // 5. Create order (Buyer public endpoint)
    if (req.method === 'POST' && pathname === '/api/orders') {
      const body = await readJson(req);
      const payMethod = ['card', 'qr', 'installment', 'cod', 'invoice', 'kaspi', 'halyk', 'freedompay'].includes(body.payMethod) ? body.payMethod : 'card';
      const isInvoice = payMethod === 'invoice';
      const sessionUser = await store.getSessionUser(getBearer());
      const rawBuyerType = body.buyerType || (sessionUser ? sessionUser.accountType : (isInvoice ? 'too' : 'individual'));
      const buyerType = ['ip', 'too', 'company'].includes(rawBuyerType) ? (rawBuyerType === 'company' ? 'too' : rawBuyerType) : 'individual';
      // Business rule: Individuals buy ONLY from ИП ZAURBEK; ИП & ТОО buyers can choose ИП or ТОО!
      const sellerId = buyerType === 'individual' ? 'ip' : (body.sellerId === 'ip' ? 'ip' : (body.sellerId === 'too' ? 'too' : (isInvoice ? 'too' : 'ip')));
      const items = Array.isArray(body.items) ? body.items.slice(0, 100) : [];
      if (!items.length) return sendJson(res, 400, { error: 'Себет бос' });
      if (isInvoice && String(body.companyBin || '').replace(/\D/g, '').length < 12) {
        return sendJson(res, 400, { error: 'Заңды тұлға үшін 12 таңбалы БСН / ИИН қажет' });
      }
      if (body.deliveryType === 'courier' || body.deliveryType === 'delivery') {
        if (!normalizePhone(body.phone || (sessionUser && sessionUser.phone) || '')) {
          return sendJson(res, 400, { error: 'Телефон нөмірін толық енгізіңіз (+7 7XX XXX-XX-XX)' });
        }
        if (String(body.address || '').trim().length < 5) {
          return sendJson(res, 400, { error: 'Курьермен жеткізу үшін мекенжайды толық жазыңыз' });
        }
      }

      // IDEMPOTENCY: return existing order if network retry sends same idempotencyKey
      const idempotencyKey = String(body.idempotencyKey || req.headers['x-idempotency-key'] || '').trim().slice(0, 120);
      if (idempotencyKey) {
        const dup = await store.getOrderByIdempotencyKey(idempotencyKey);
        if (dup) {
          return sendJson(res, 200, {
            order: stripSecretOrderFields(dup),
            accessToken: dup.accessToken,
            deduplicated: true,
          });
        }
      }

      // Unified canonical pricing: NO wholesale % discounts; 2% cashback on sold goods; unified light/heavy delivery
      const subtotal = Math.max(0, Math.round(items.reduce((s, it) => s + (Number(it.price) || 0) * Math.max(1, Number(it.qty) || 1), 0) || Number(body.subtotal) || 0));
      const wholesaleDiscount = 0;
      const discount = 0;
      const deliveryType = body.deliveryType === 'pickup' ? 'pickup' : 'delivery';
      const deliv = calcDeliveryFee({ items, deliveryType });
      const deliveryFee = deliv.fee;
      const baseTotal = Math.max(0, subtotal + deliveryFee);
      const vat16 = sellerId === 'too' ? Math.round(baseTotal * 0.16) : 0;
      const total = baseTotal + vat16;
      const cashbackEarned = calcCashback(subtotal);

      const id = (typeof body.id === 'string' && /^ZB-\d{4,7}$/.test(body.id))
        ? body.id
        : `ZB-${Math.floor(48400 + Math.random() * 51000)}`;
      const accessToken = crypto.randomBytes(18).toString('base64url');
      const itemsText = body.itemsText
        ? String(body.itemsText).slice(0, 400)
        : items.map(it => `${it.title || it.name || 'Тауар'} ×${Number(it.qty || 1)}`).join(', ');

      // P0 SECURITY: NO order is ever marked 'paid' at creation time!
      // Only a verified bank callback OR authenticated Seller confirmation («✓ Ақша түсті») can mark it paid.
      const order = await store.createOrder({
        id,
        accessToken,
        sellerId,
        statusIndex: -1,
        paymentStatus: 'awaiting_payment',
        payMethod,
        payLabel: String(body.payLabel || (isInvoice ? (sellerId === 'too' ? `Шот ТОО / ҚҚС 16% (${body.companyBin})` : `Шот ИП / ҚҚС-сыз (${body.companyBin})`) : payMethod)),
        deliveryType,
        districtId: String(body.districtId || ''),
        address: String(body.address || 'Шымкент'),
        phone: String(body.phone || ''),
        buyer: String(body.buyer || body.companyName || 'Онлайн сатып алушы'),
        companyBin: isInvoice ? String(body.companyBin || '').replace(/\D/g, '').slice(0, 12) : '',
        companyName: isInvoice ? String(body.companyName || '') : '',
        companyIban: isInvoice ? String(body.companyIban || '') : '',
        companyContact: isInvoice ? String(body.companyContact || '') : '',
        items,
        itemsText,
        subtotal,
        wholesaleDiscount,
        discount,
        deliveryFee,
        total,
        vat16,
        bonusEarned: cashbackEarned,
        idempotencyKey: idempotencyKey || null,
        userId: sessionUser ? sessionUser.id : null,
        weightKg: deliv.weightKg,
        volumeM3: deliv.volumeM3,
        deliveryMode: deliv.mode,
      });

      const telegram = await tg.notifyNewOrder(order);
      const whatsappReceipt = await sendOrderWhatsAppReceipt(order, { paid: false });
      if (SELLBIRD_INBOUND_URL) {
        forwardLeadToSellbird({
          event: 'order.created',
          orderId: order.id,
          name: order.companyName || order.buyer,
          phone: order.phone,
          company: order.companyName || '',
          bin: order.companyBin || '',
          total: order.total,
          items: order.itemsText || '',
        }).catch(() => {});
      }
      return sendJson(res, 201, {
        order: stripSecretOrderFields(order),
        accessToken,
        telegram,
        whatsappReceipt,
      });
    }

    // 6. Single order invoice HTML (token or seller auth)
    const invHtmlMatch = pathname.match(/^\/api\/orders\/([^/]+)\/invoice\.html$/);
    if (req.method === 'GET' && invHtmlMatch) {
      const order = await store.getOrderById(decodeURIComponent(invHtmlMatch[1]));
      if (!order) return sendJson(res, 404, { error: 'Тапсырыс табылмады' });
      const tok = url.searchParams.get('token') || '';
      const isSeller = Boolean(await getSellerAuth(req));
      if (!isSeller && !safeEqual(tok, order.accessToken)) {
        return sendJson(res, 401, { error: 'Рұқсат жоқ' });
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(renderInvoiceHtml(order));
      return;
    }

    // 7. Single order read (Buyer with ?token=... OR Seller with Bearer/x-seller-key)
    const orderMatch = pathname.match(/^\/api\/orders\/([^/]+)$/);
    if (req.method === 'GET' && orderMatch) {
      const order = await store.getOrderById(decodeURIComponent(orderMatch[1]));
      if (!order) return sendJson(res, 404, { error: 'Тапсырыс табылмады' });
      const tok = url.searchParams.get('token') || '';
      const isSeller = Boolean(await getSellerAuth(req));
      if (!isSeller && !safeEqual(tok, order.accessToken)) {
        return sendJson(res, 401, { error: 'Рұқсат жоқ: token немесе сатушы авторизациясы қажет' });
      }
      const events = await store.getOrderEvents(order.id);
      return sendJson(res, 200, { order: stripSecretOrderFields(order), events });
    }

    // 8. Confirm payment («✓ Ақша түсті») — Seller only
    const confirmMatch = pathname.match(/^\/api\/orders\/([^/]+)\/confirm-payment$/);
    if (req.method === 'POST' && confirmMatch) {
      if (!(await requireSeller(req, res))) return;
      const result = await store.confirmOrderPayment(decodeURIComponent(confirmMatch[1]), 'seller');
      if (!result) return sendJson(res, 404, { error: 'Тапсырыс табылмады' });
      const telegram = result.alreadyPaid ? { sent: false, reason: 'already_paid' } : await tg.notifyPaymentConfirmed(result.order, 'seller');
      const whatsappReceipt = result.alreadyPaid ? { sent: false, reason: 'already_paid' } : await sendOrderWhatsAppReceipt(result.order, { paid: true });
      return sendJson(res, 200, { order: stripSecretOrderFields(result.order), alreadyPaid: result.alreadyPaid, telegram, whatsappReceipt });
    }

    // 9. Advance status — Seller only (STRICTLY blocks unpaid orders with 409)
    const statusMatch = pathname.match(/^\/api\/orders\/([^/]+)\/status$/);
    if (req.method === 'POST' && statusMatch) {
      if (!(await requireSeller(req, res))) return;
      const body = await readJson(req);
      const updated = await store.setOrderStatus(decodeURIComponent(statusMatch[1]), body.statusIndex, 'seller', body.note || '');
      if (!updated) return sendJson(res, 404, { error: 'Тапсырыс табылмады' });
      const telegram = await tg.notifyStatusChanged(updated, updated.statusIndex);
      return sendJson(res, 200, { order: stripSecretOrderFields(updated), telegram });
    }

    // 9b. Order audit log — Seller only
    const eventsMatch = pathname.match(/^\/api\/orders\/([^/]+)\/events$/);
    if (req.method === 'GET' && eventsMatch) {
      if (!(await requireSeller(req, res))) return;
      const events = await store.getOrderEvents(decodeURIComponent(eventsMatch[1]));
      return sendJson(res, 200, { ok: true, events });
    }

    // 9c. Refund order (Admin only — reverses 2% cashback ledger!)
    const refundMatch = pathname.match(/^\/api\/orders\/([^/]+)\/refund$/);
    if (req.method === 'POST' && refundMatch) {
      const auth = await requireSeller(req, res, { adminOnly: true });
      if (!auth) return;
      const body = await readJson(req);
      const resRef = await store.refundOrder(decodeURIComponent(refundMatch[1]), auth.user?.phone || 'admin', String(body.reason || ''));
      if (!resRef) return sendJson(res, 404, { error: 'Тапсырыс табылмады' });
      return sendJson(res, 200, { ok: true, order: stripSecretOrderFields(resRef.order), alreadyRefunded: resRef.alreadyRefunded });
    }

    // 9d. Warehouse Ready-for-Pickup notification (WhatsApp via configured provider)
    const readyMatch = pathname.match(/^\/api\/orders\/([^/]+)\/ready-pickup$/);
    if (req.method === 'POST' && readyMatch) {
      const auth = await requireSeller(req, res);
      if (!auth) return;
      const orderId = decodeURIComponent(readyMatch[1]);
      const order = await store.getOrderById(orderId);
      if (!order) return sendJson(res, 404, { error: 'Тапсырыс табылмады' });
      await store.logOrderEvent(orderId, auth.user?.phone || 'warehouse', 'ready_pickup', 'Қоймада дайын — клиентке хабарлама жіберілді');
      const readyText = `✅ *Заурбек (Шымкент):* Сіздің *#${order.id}* тапсырысыңыз қоймадан алып кетуге *ДАЙЫН*!\n📍 Арғынбеков көш., 5/7 (09:00–19:00)\n📞 +7 (702) 210-05-32`;
      const waRes = await authChannels.sendWhatsAppMessage(order.phone, readyText);
      return sendJson(res, 200, { ok: true, whatsappSent: Boolean(waRes.sent), waLink: waRes.waLink, orderId });
    }

    // 9e. Full database backup snapshot (Admin only)
    if (req.method === 'GET' && pathname === '/api/admin/backup') {
      if (!(await requireSeller(req, res, { adminOnly: true }))) return;
      const snap = await store.exportBackupSnapshot();
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="zaurbek_backup_${new Date().toISOString().slice(0,10)}.json"`,
      });
      res.end(JSON.stringify(snap, null, 2));
      return;
    }

    // 10. Test Telegram notification — Seller only
    if (req.method === 'POST' && pathname === '/api/telegram/test') {
      if (!(await requireSeller(req, res))) return;
      const result = await tg.sendTestMessage();
      return sendJson(res, 200, result);
    }

    // 10b. Online Payments (Halyk ePay v2 + Freedom Pay / PayBox.kz + Generic Webhook)
    if (req.method === 'POST' && pathname === '/api/payments/init') {
      const body = await readJson(req);
      const orderId = String(body.orderId || '').trim();
      const order = orderId ? await store.getOrderById(orderId) : null;
      if (!order) return sendJson(res, 404, { error: 'Тапсырыс табылмады' });
      const isSeller = Boolean(await getSellerAuth(req));
      if (!isSeller && !safeEqual(body.accessToken || '', order.accessToken)) {
        return sendJson(res, 401, { error: 'Рұқсат жоқ: accessToken қажет' });
      }
      if (order.paymentStatus === 'paid') {
        return sendJson(res, 200, { ok: true, alreadyPaid: true, orderId: order.id });
      }
      const reqProvider = String(body.provider || '').toLowerCase();
      const chosen = ['kaspi', 'halyk', 'freedompay'].includes(reqProvider)
        ? reqProvider
        : (payments.hasKaspi ? 'kaspi' : (payments.hasHalyk ? 'halyk' : 'freedompay'));
      const opts = {
        lang: body.lang === 'ru' ? 'ru' : 'kk',
        mode: body.mode === 'qr' ? 'qr' : 'payform',
        successUrl: body.successUrl || '',
        failureUrl: body.failureUrl || '',
      };
      const initRes = chosen === 'kaspi'
        ? await payments.initKaspiPayment(order, opts)
        : (chosen === 'halyk'
          ? await payments.initHalykPayment(order, opts)
          : await payments.initFreedomPayment(order, opts));
      return sendJson(res, 200, { ok: true, orderId: order.id, ...initRes });
    }

    if (req.method === 'POST' && pathname === '/api/payments/kaspi/callback') {
      const hdr = req.headers['x-kaspi-webhook-secret'] || req.headers['x-payment-webhook-secret'] || '';
      if (!payments.verifyKaspiCallback(hdr)) {
        return sendJson(res, 401, { ok: false, error: 'Invalid Kaspi webhook secret' });
      }
      const body = await readJson(req);
      const orderId = String(body.orderId || body.order_id || url.searchParams.get('orderId') || '').trim();
      const st = String(body.status || '').toLowerCase();
      const isSuccess = body.paid === true || st === 'paid' || st === 'approved' || st === 'completed';
      if (isSuccess && orderId) {
        const r = await store.confirmOrderPayment(orderId, 'kaspi_pay');
        if (r && !r.alreadyPaid) {
          await tg.notifyPaymentConfirmed(r.order, 'kaspi_pay');
          await sendOrderWhatsAppReceipt(r.order, { paid: true });
        }
        return sendJson(res, 200, { ok: true, orderId, accepted: true, alreadyPaid: Boolean(r?.alreadyPaid) });
      }
      return sendJson(res, 200, { ok: true, orderId, accepted: false });
    }

    if (req.method === 'POST' && pathname === '/api/payments/halyk/callback') {
      const body = await readFormOrJson(req);
      const orderId = String(url.searchParams.get('orderId') || body.orderId || '').trim();
      if (!payments.verifyHalykCallback(orderId, body)) {
        return sendJson(res, 401, { ok: false, error: 'Invalid Halyk secret_hash' });
      }
      const code = String(body.code || '').toLowerCase();
      const reasonCode = String(body.reasonCode ?? '');
      const qrStatus = String(body.status || '').toUpperCase();
      const isSuccess = code === 'ok' || reasonCode === '0' || qrStatus === 'PAID';
      if (isSuccess && orderId) {
        const r = await store.confirmOrderPayment(orderId, 'halyk_epay');
        if (r && !r.alreadyPaid) {
          await tg.notifyPaymentConfirmed(r.order, 'halyk_epay');
          await sendOrderWhatsAppReceipt(r.order, { paid: true });
        }
      }
      return sendJson(res, 200, { ok: true, orderId, accepted: isSuccess });
    }

    if ((req.method === 'POST' || req.method === 'GET') && pathname === '/api/payments/freedompay/callback') {
      const params = req.method === 'GET'
        ? Object.fromEntries(url.searchParams.entries())
        : await readFormOrJson(req);
      const scriptName = 'callback';
      const sigOk = payments.verifyFreedomCallback(scriptName, params);
      if (!sigOk) {
        res.writeHead(401, { 'Content-Type': 'application/xml; charset=utf-8' });
        res.end(payments.buildFreedomXmlResponse(scriptName, { status: 'error', description: 'Invalid pg_sig' }));
        return;
      }
      const orderId = String(params.pg_order_id || '').trim();
      const pgResult = String(params.pg_result || '');
      if (pgResult === '1' && orderId) {
        const r = await store.confirmOrderPayment(orderId, 'freedompay');
        if (r && !r.alreadyPaid) {
          await tg.notifyPaymentConfirmed(r.order, 'freedompay');
          await sendOrderWhatsAppReceipt(r.order, { paid: true });
        }
      }
      res.writeHead(200, { 'Content-Type': 'application/xml; charset=utf-8' });
      res.end(payments.buildFreedomXmlResponse(scriptName, { status: 'ok', description: 'Payment processed' }));
      return;
    }

    if (req.method === 'POST' && pathname === '/api/payments/webhook') {
      const hdr = req.headers['x-payment-webhook-secret'] || '';
      if (!payments.verifyWebhookSecret(hdr)) {
        return sendJson(res, 401, { error: 'Қате немесе орнатылмаған PAYMENT_WEBHOOK_SECRET' });
      }
      const body = await readJson(req);
      const orderId = String(body.orderId || '').trim();
      if (!orderId) return sendJson(res, 400, { error: 'orderId міндетті' });
      if (body.status === 'paid' || body.paid === true) {
        const r = await store.confirmOrderPayment(orderId, String(body.provider || 'payment_webhook'));
        if (!r) return sendJson(res, 404, { error: 'Тапсырыс табылмады' });
        const telegram = r.alreadyPaid ? { sent: false, reason: 'already_paid' } : await tg.notifyPaymentConfirmed(r.order, 'payment_webhook');
        const whatsappReceipt = r.alreadyPaid ? { sent: false, reason: 'already_paid' } : await sendOrderWhatsAppReceipt(r.order, { paid: true });
        return sendJson(res, 200, { ok: true, alreadyPaid: r.alreadyPaid, order: stripSecretOrderFields(r.order), telegram, whatsappReceipt });
      }
      return sendJson(res, 200, { ok: true, ignored: true });
    }

    // 11. Telegram Bot Webhook (handles inline «✓ Ақша түсті» & status buttons!)
    if (req.method === 'POST' && pathname === '/api/telegram/webhook') {
      if (TELEGRAM_WEBHOOK_SECRET) {
        const hdr = req.headers['x-telegram-bot-api-secret-token'] || '';
        if (!safeEqual(hdr, TELEGRAM_WEBHOOK_SECRET)) {
          return sendJson(res, 401, { error: 'Invalid webhook secret' });
        }
      }
      const update = await readJson(req);

      // Capture /start or any message from pending APK subscribers (e.g. @DI17777777)
      const msg = update.message || update.edited_message;
      if (msg?.chat?.id && msg?.from?.username) {
        try {
          const dataDir = process.env.APK_DATA_DIR || (fs.existsSync('/app/data') ? '/app/data' : path.join(__dirname, 'data'));
          const subsFile = path.join(dataDir, 'apk_subscribers.json');
          let subs = { chats: [], pendingUsernames: ['DI17777777'] };
          try { subs = JSON.parse(fs.readFileSync(subsFile, 'utf8')); } catch {}
          if (!Array.isArray(subs.chats)) subs.chats = [];
          if (!Array.isArray(subs.pendingUsernames)) subs.pendingUsernames = ['DI17777777'];
          const uLow = String(msg.from.username).replace(/^@+/, '').toLowerCase();
          const isPending = subs.pendingUsernames.some(u => String(u).replace(/^@+/, '').toLowerCase() === uLow);
          const already = subs.chats.some(c => String(c.chatId) === String(msg.chat.id));
          if (isPending && !already) {
            subs.chats.push({ chatId: String(msg.chat.id), username: msg.from.username, addedAt: new Date().toISOString() });
            subs.pendingUsernames = subs.pendingUsernames.filter(u => String(u).replace(/^@+/, '').toLowerCase() !== uLow);
            fs.mkdirSync(dataDir, { recursive: true });
            fs.writeFileSync(subsFile, JSON.stringify(subs, null, 2) + '\n', 'utf8');
            if (TELEGRAM_BOT_TOKEN) {
              await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  chat_id: msg.chat.id,
                  text: `✅ @${msg.from.username} Заурбек APK жаңартулар тізіміне қосылды! Енді жаңа нұсқалар автоматты түрде осы чатқа түсіп отырады.`,
                }),
                signal: AbortSignal.timeout(8000),
              }).catch(() => {});
            }
          }
        } catch {}
      }

      // Free Telegram Login flow: /start login_<token> (or plain /start) -> request_contact -> verify session
      if (msg?.chat?.id && TELEGRAM_BOT_TOKEN) {
        const text = String(msg.text || '').trim();
        const startMatch = text.match(/^\/start(?:\s+login_(tg_[0-9a-f]+))?$/i);
        if (startMatch) {
          let loginTok = startMatch[1] || '';
          let entry = loginTok ? tgLoginTokens.get(loginTok) : null;
          // If Telegram stripped the start payload (plain /start), attach to the most recent pending login (<3 min)
          if (!entry && !loginTok) {
            let newestTok = '';
            let newestAt = 0;
            for (const [k, v] of tgLoginTokens.entries()) {
              if (v.status === 'pending' && v.expiresAt >= Date.now() && Date.now() - v.createdAt < 180000 && v.createdAt > newestAt) {
                newestTok = k;
                newestAt = v.createdAt;
              }
            }
            if (newestTok) {
              loginTok = newestTok;
              entry = tgLoginTokens.get(newestTok);
            }
          }
          if (entry && entry.expiresAt >= Date.now() && entry.status === 'pending') {
            tgChatToLoginToken.set(String(msg.chat.id), loginTok);
            await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                chat_id: msg.chat.id,
                text: '📱 <b>Zaurbek.kz жүйесіне кіру</b>\n\nНөміріңізді растау үшін төмендегі батырманы басыңыз.\n<i>Нажмите кнопку ниже, чтобы подтвердить номер для входа.</i>',
                parse_mode: 'HTML',
                reply_markup: {
                  keyboard: [[{ text: '📱 Нөмірді растау / Подтвердить номер', request_contact: true }]],
                  resize_keyboard: true,
                  one_time_keyboard: true,
                },
              }),
              signal: AbortSignal.timeout(8000),
            }).catch(() => {});
          } else {
            await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                chat_id: msg.chat.id,
                text: '👋 <b>Zaurbek.kz дүкеніне қош келдіңіз!</b>\n\nКіру үшін сайтта немесе қосымшада «Telegram арқылы кіру» батырмасын басыңыз.\n<i>Для входа нажмите «Войти через Telegram» на сайте или в приложении.</i>',
                parse_mode: 'HTML',
              }),
              signal: AbortSignal.timeout(8000),
            }).catch(() => {});
          }
          return sendJson(res, 200, { ok: true });
        }

        if (msg.contact && msg.contact.phone_number) {
          const loginTok = tgChatToLoginToken.get(String(msg.chat.id));
          const entry = loginTok ? tgLoginTokens.get(loginTok) : null;
          const ownContact = !msg.contact.user_id || !msg.from?.id || Number(msg.contact.user_id) === Number(msg.from.id);
          if (entry && entry.expiresAt >= Date.now() && entry.status === 'pending' && ownContact) {
            const cleanPhone = normPhone(msg.contact.phone_number);
            if (cleanPhone) {
              const tgName = [msg.contact.first_name || msg.from?.first_name || '', msg.contact.last_name || msg.from?.last_name || ''].filter(Boolean).join(' ').trim();
              const loginRes = await store.loginOrCreateUserByPhone(cleanPhone, { name: tgName, profile: entry.profile || {} });
              if (loginRes) {
                entry.status = 'verified';
                entry.user = loginRes.user;
                entry.sessionToken = loginRes.sessionToken;
                tgChatToLoginToken.delete(String(msg.chat.id));
                await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                    chat_id: msg.chat.id,
                    text: '✅ <b>Сәтті расталды!</b>\nЕнді сайтқа немесе қосымшаға оралыңыз — кіру автоматты аяқталады.\n\n<i>Успешно подтверждено! Вернитесь на сайт или в приложение.</i>',
                    parse_mode: 'HTML',
                    reply_markup: { remove_keyboard: true },
                  }),
                  signal: AbortSignal.timeout(8000),
                }).catch(() => {});
              }
            }
          }
          return sendJson(res, 200, { ok: true });
        }
      }

      const cb = update.callback_query;
      if (!cb) return sendJson(res, 200, { ok: true });

      const fromId = String(cb.from?.id || '');
      const allowedAdmins = String(TELEGRAM_ADMIN_CHAT_ID || '').split(',').map(s => s.trim()).filter(Boolean);
      if (allowedAdmins.length && !allowedAdmins.includes(fromId)) {
        await tg.answerCallback(cb.id, 'Тек дүкен әкімшісіне рұқсат бар', true);
        return sendJson(res, 200, { ok: true, ignored: true });
      }

      const data = String(cb.data || '');
      if (data.startsWith('paid:')) {
        const orderId = data.slice(5);
        const r = await store.confirmOrderPayment(orderId, 'telegram');
        if (!r) {
          await tg.answerCallback(cb.id, 'Тапсырыс табылмады', true);
        } else if (r.alreadyPaid) {
          await tg.answerCallback(cb.id, `#${orderId} бұрын расталған`);
        } else {
          await tg.answerCallback(cb.id, `✓ Ақша түсті расталды! #${orderId} жинауға жіберілді`);
          await tg.notifyPaymentConfirmed(r.order, 'telegram');
          await sendOrderWhatsAppReceipt(r.order, { paid: true });
        }
      } else if (data.startsWith('status:')) {
        const [, orderId, nextStr] = data.split(':');
        try {
          const updated = await store.setOrderStatus(orderId, Number(nextStr), 'telegram');
          if (!updated) await tg.answerCallback(cb.id, 'Тапсырыс табылмады', true);
          else {
            await tg.answerCallback(cb.id, `#${orderId} статусы жаңарды`);
            await tg.notifyStatusChanged(updated, updated.statusIndex);
          }
        } catch (err) {
          await tg.answerCallback(cb.id, err.message, true);
        }
      }
      return sendJson(res, 200, { ok: true });
    }

    // 12. Sellbird Webhook (lead.created, reply.received, meeting.booked, call.completed -> Telegram alert)
    if (req.method === 'POST' && pathname === '/api/sellbird/webhook') {
      if (SELLBIRD_WEBHOOK_SECRET) {
        const hdr = String(req.headers['x-sellbird-secret'] || req.headers['x-webhook-secret'] || getBearerFromReq(req) || '').trim();
        if (!safeEqual(hdr, SELLBIRD_WEBHOOK_SECRET)) {
          return sendJson(res, 401, { ok: false, error: 'Invalid Sellbird webhook secret' });
        }
      }
      const body = await readJson(req).catch(() => ({}));
      const ev = String(body.event || body.type || 'sellbird.event');
      const data = body.data && typeof body.data === 'object' ? body.data : body;
      const who = String(data.name || data.contact_name || data.email || data.phone || 'Лид');
      const company = String(data.company || data.company_name || '');
      const summary = String(data.message || data.reply || data.summary || data.note || '').slice(0, 400);
      if (TELEGRAM_BOT_TOKEN && TELEGRAM_ADMIN_CHAT_ID) {
        const lines = [
          `🕊 <b>Sellbird: ${ev}</b>`,
          `👤 ${who}${company ? ` (${company})` : ''}`,
          data.email ? `📧 ${data.email}` : '',
          data.phone ? `📞 ${data.phone}` : '',
          summary ? `💬 ${summary}` : '',
        ].filter(Boolean);
        const primaryChat = String(TELEGRAM_ADMIN_CHAT_ID).split(',')[0].trim();
        await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ chat_id: primaryChat, text: lines.join('\n'), parse_mode: 'HTML' }),
          signal: AbortSignal.timeout(8000),
        }).catch(() => {});
      }
      return sendJson(res, 200, { ok: true, received: ev });
    }

    sendJson(res, 404, { error: 'Not found' });
  } catch (err) {
    const code = err.status || 500;
    if (code >= 500) console.error('[zaurbek-backend]', err);
    sendJson(res, code, { error: err.message || 'Server error' });
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Zaurbek Backend running on http://0.0.0.0:${PORT} (db=${store.mode}, tg=${tg.configured ? 'on' : 'off'}, auth=${SELLER_API_KEY ? 'on' : 'unset'})`);
  if (TELEGRAM_BOT_TOKEN) {
    const pubBase = String(process.env.PUBLIC_BASE_URL || 'https://api.zaurbek.kz').replace(/\/+$/, '');
    const whPayload = {
      url: `${pubBase}/api/telegram/webhook`,
      allowed_updates: ['message', 'callback_query'],
    };
    if (TELEGRAM_WEBHOOK_SECRET) whPayload.secret_token = TELEGRAM_WEBHOOK_SECRET;
    fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/setWebhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(whPayload),
      signal: AbortSignal.timeout(8000),
    }).then(r => r.json()).then(j => {
      console.log('[telegram] setWebhook:', j?.ok ? 'OK' : (j?.description || 'err'));
    }).catch(() => {});
  }
});
