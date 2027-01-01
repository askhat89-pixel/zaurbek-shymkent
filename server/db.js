import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function sha256(str) {
  return crypto.createHash('sha256').update(String(str)).digest('hex');
}

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `scrypt$${salt}$${hash}`;
}

export function verifyPassword(password, stored) {
  if (!stored || typeof stored !== 'string') return false;
  const parts = stored.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, hex] = parts;
  if (!salt || !hex) return false;
  try {
    const derived = crypto.scryptSync(String(password), salt, 64);
    const expected = Buffer.from(hex, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

function mapSellerUserRow(r) {
  if (!r) return null;
  return {
    id: r.id,
    phone: r.phone,
    name: r.name || '',
    role: ['admin', 'manager', 'warehouse', 'courier'].includes(r.role) ? r.role : 'manager',
    active: Boolean(Number(r.active ?? 1)),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function mapUserRow(r) {
  if (!r) return null;
  const rawPhone = String(r.phone || '');
  return {
    id: r.id,
    phone: rawPhone.startsWith('email:') ? '' : rawPhone,
    email: r.email || '',
    accountType: r.account_type || 'individual',
    name: r.name || '',
    companyName: r.company_name || '',
    companyBin: r.company_bin || '',
    companyIban: r.company_iban || '',
    companyContact: r.company_contact || '',
    bonus: Number(r.bonus || 0),
    hasPassword: Boolean(r.password_hash),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function nowIso() {
  return new Date().toISOString();
}

function fmtDateKk(iso) {
  const d = iso ? new Date(iso) : new Date();
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${dd}.${mm}.${d.getFullYear()} ${hh}:${mi}`;
}

export function calcVat16(total) {
  return Math.round((Number(total) || 0) * 16 / 116);
}

function mapOrderRow(r) {
  if (!r) return null;
  let items = [];
  try { items = JSON.parse(r.items_json || '[]'); } catch { items = []; }
  return {
    id: r.id,
    accessToken: r.access_token,
    sellerId: r.seller_id,
    statusIndex: Number(r.status_index),
    paymentStatus: r.payment_status,
    payMethod: r.pay_method,
    payLabel: r.pay_label,
    deliveryType: r.delivery_type,
    districtId: r.district_id || '',
    address: r.address,
    phone: r.phone,
    buyer: r.buyer_name || r.company_name || 'Онлайн сатып алушы',
    companyBin: r.company_bin || '',
    companyName: r.company_name || '',
    companyIban: r.company_iban || '',
    companyContact: r.company_contact || '',
    items,
    itemsText: r.items_text,
    subtotal: Number(r.subtotal),
    wholesaleDiscount: Number(r.wholesale_discount),
    discount: Number(r.discount),
    deliveryFee: Number(r.delivery_fee),
    total: Number(r.total),
    vat16: Number(r.vat_16),
    bonusEarned: Number(r.bonus_earned),
    date: fmtDateKk(r.created_at),
    createdAt: r.created_at,
    paidAt: r.paid_at || null,
    onecSyncedAt: r.onec_synced_at || null,
    onecDocNumber: r.onec_doc_number || '',
    onecLastError: r.onec_last_error || '',
    idempotencyKey: r.idempotency_key || '',
    userId: r.user_id || '',
    cashbackCredited: Boolean(r.cashback_credited),
    weightKg: Number(r.weight_kg || 0),
    volumeM3: Number(r.volume_m3 || 0),
    deliveryMode: r.delivery_mode || 'light',
    refundedAt: r.refunded_at || null,
    updatedAt: r.updated_at,
  };
}

export function stripSecretOrderFields(o) {
  if (!o) return null;
  const { accessToken, ...rest } = o;
  return rest;
}

class SqliteStore {
  constructor(sqlitePath) {
    this.mode = 'sqlite';
    this.sqlitePath = sqlitePath;
    this.db = null;
  }

  async init() {
    const { DatabaseSync } = await import('node:sqlite');
    const dir = path.dirname(path.resolve(this.sqlitePath));
    fs.mkdirSync(dir, { recursive: true });
    this.db = new DatabaseSync(path.resolve(this.sqlitePath));
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS products (
        id TEXT PRIMARY KEY,
        seller_id TEXT NOT NULL,
        sku TEXT,
        category TEXT NOT NULL DEFAULT 'electro',
        title_kk TEXT NOT NULL,
        title_ru TEXT,
        price INTEGER NOT NULL DEFAULT 0,
        wholesale_price INTEGER,
        stock INTEGER NOT NULL DEFAULT 0,
        unit TEXT NOT NULL DEFAULT 'дана',
        image_url TEXT,
        source TEXT NOT NULL DEFAULT 'manual',
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS orders (
        id TEXT PRIMARY KEY,
        access_token TEXT NOT NULL,
        seller_id TEXT NOT NULL,
        status_index INTEGER NOT NULL DEFAULT 0,
        payment_status TEXT NOT NULL DEFAULT 'awaiting_payment',
        pay_method TEXT NOT NULL,
        pay_label TEXT NOT NULL,
        delivery_type TEXT NOT NULL DEFAULT 'delivery',
        district_id TEXT,
        address TEXT NOT NULL,
        phone TEXT NOT NULL,
        buyer_name TEXT,
        company_bin TEXT,
        company_name TEXT,
        company_iban TEXT,
        company_contact TEXT,
        items_json TEXT NOT NULL,
        items_text TEXT NOT NULL,
        subtotal INTEGER NOT NULL DEFAULT 0,
        wholesale_discount INTEGER NOT NULL DEFAULT 0,
        discount INTEGER NOT NULL DEFAULT 0,
        delivery_fee INTEGER NOT NULL DEFAULT 0,
        total INTEGER NOT NULL DEFAULT 0,
        vat_16 INTEGER NOT NULL DEFAULT 0,
        bonus_earned INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        paid_at TEXT,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS order_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
        actor TEXT NOT NULL,
        event_type TEXT NOT NULL,
        note TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_orders_seller_status ON orders(seller_id, status_index);
      CREATE INDEX IF NOT EXISTS idx_orders_created ON orders(created_at DESC);
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        phone TEXT UNIQUE NOT NULL,
        account_type TEXT NOT NULL DEFAULT 'individual',
        name TEXT,
        company_name TEXT,
        company_bin TEXT,
        company_iban TEXT,
        company_contact TEXT,
        bonus INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS otp_codes (
        phone TEXT PRIMARY KEY,
        code_hash TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS sessions (
        token_hash TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS seller_users (
        id TEXT PRIMARY KEY,
        phone TEXT UNIQUE NOT NULL,
        name TEXT NOT NULL DEFAULT '',
        role TEXT NOT NULL DEFAULT 'manager',
        password_hash TEXT NOT NULL,
        active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS seller_sessions (
        token_hash TEXT PRIMARY KEY,
        seller_user_id TEXT NOT NULL REFERENCES seller_users(id) ON DELETE CASCADE,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS sync_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        direction TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'ok',
        items_total INTEGER NOT NULL DEFAULT 0,
        items_ok INTEGER NOT NULL DEFAULT 0,
        items_failed INTEGER NOT NULL DEFAULT 0,
        summary TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_seller_sessions_user ON seller_sessions(seller_user_id);
      CREATE INDEX IF NOT EXISTS idx_sync_logs_created ON sync_logs(created_at DESC);
    `);
    try { this.db.exec('ALTER TABLE users ADD COLUMN email TEXT'); } catch {}
    try { this.db.exec('ALTER TABLE users ADD COLUMN password_hash TEXT'); } catch {}
    try { this.db.exec('ALTER TABLE orders ADD COLUMN onec_synced_at TEXT'); } catch {}
    try { this.db.exec('ALTER TABLE orders ADD COLUMN onec_doc_number TEXT'); } catch {}
    try { this.db.exec('ALTER TABLE orders ADD COLUMN onec_last_error TEXT'); } catch {}
    try { this.db.exec('ALTER TABLE orders ADD COLUMN idempotency_key TEXT'); } catch {}
    try { this.db.exec('ALTER TABLE orders ADD COLUMN user_id TEXT'); } catch {}
    try { this.db.exec('ALTER TABLE orders ADD COLUMN cashback_credited INTEGER NOT NULL DEFAULT 0'); } catch {}
    try { this.db.exec('ALTER TABLE orders ADD COLUMN weight_kg REAL NOT NULL DEFAULT 0'); } catch {}
    try { this.db.exec('ALTER TABLE orders ADD COLUMN volume_m3 REAL NOT NULL DEFAULT 0'); } catch {}
    try { this.db.exec("ALTER TABLE orders ADD COLUMN delivery_mode TEXT DEFAULT 'light'"); } catch {}
    try { this.db.exec('ALTER TABLE orders ADD COLUMN refunded_at TEXT'); } catch {}
    try { this.db.exec('ALTER TABLE products ADD COLUMN cost_price INTEGER NOT NULL DEFAULT 0'); } catch {}
    try { this.db.exec('ALTER TABLE products ADD COLUMN weight_kg REAL NOT NULL DEFAULT 0'); } catch {}
    try { this.db.exec('ALTER TABLE products ADD COLUMN volume_m3 REAL NOT NULL DEFAULT 0'); } catch {}
    try { this.db.exec('ALTER TABLE products ADD COLUMN heavy INTEGER NOT NULL DEFAULT 0'); } catch {}
    try { this.db.exec('ALTER TABLE products ADD COLUMN manufacturer TEXT'); } catch {}
    try { this.db.exec('ALTER TABLE products ADD COLUMN certificate TEXT'); } catch {}
    try { this.db.exec('ALTER TABLE products ADD COLUMN attrs_json TEXT'); } catch {}
    this.db.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_idem ON orders(idempotency_key) WHERE idempotency_key IS NOT NULL AND idempotency_key != '';
      CREATE TABLE IF NOT EXISTS cashback_ledger (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT NOT NULL,
        order_id TEXT NOT NULL,
        amount INTEGER NOT NULL,
        entry_type TEXT NOT NULL,
        note TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_cashback_user ON cashback_ledger(user_id, created_at DESC);
    `);
  }

  async seedIfEmpty() {
    const cnt = this.db.prepare('SELECT COUNT(*) AS c FROM orders').get().c;
    if (cnt > 0) return;
    const now = nowIso();
    this.db.prepare(`
      INSERT INTO orders (
        id, access_token, seller_id, status_index, payment_status, pay_method, pay_label,
        delivery_type, district_id, address, phone, buyer_name,
        company_bin, company_name, company_iban, company_contact,
        items_json, items_text, subtotal, wholesale_discount, discount, delivery_fee, total, vat_16, bonus_earned,
        created_at, paid_at, updated_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    `).run(
      'ZB-48315', 'demo-seed-token-48315', 'too', -1, 'awaiting_payment', 'invoice', 'Шот / ЭСФ (200540012345)',
      'delivery', 'karatau', 'Қаратау ауд., Шымсити, 28-құрылыс', '+7 (701) 442-18-09', 'ТОО «Оңтүстік Құрылыс»',
      '200540012345', 'ТОО «Оңтүстік Құрылыс»', 'KZ12 6010 1110 0023 4567', 'buh@ontustik-stroy.kz',
      JSON.stringify([
        { title: 'Цемент M400 (50 кг)', qty: 40, price: 2350 },
        { title: 'Knauf ГКЛ 12.5 мм', qty: 20, price: 2800 },
        { title: 'Кабель ВВГнг 3×2.5 (50 м)', qty: 1, price: 34500 },
      ]),
      'Цемент M400 ×40, Knauf ГКЛ ×20, Кабель 3×2.5 ×1',
      184500, 0, 0, 0, 184500, calcVat16(184500), 0, now, null, now
    );
    this.db.prepare(`
      INSERT INTO orders (
        id, access_token, seller_id, status_index, payment_status, pay_method, pay_label,
        delivery_type, district_id, address, phone, buyer_name,
        company_bin, company_name, company_iban, company_contact,
        items_json, items_text, subtotal, wholesale_discount, discount, delivery_fee, total, vat_16, bonus_earned,
        created_at, paid_at, updated_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    `).run(
      'ZB-48290', 'demo-seed-token-48290', 'ip', 0, 'paid', 'qr', 'Kaspi QR',
      'delivery', 'abay', 'Абай ауд., Нұрсат ш/а, 19-үй, 42-п.', '+7 (702) 318-90-44', 'Ерлан Қайратұлы',
      '', '', '', '',
      JSON.stringify([
        { title: 'Кабель ВВГнг 3×2.5', qty: 1, price: 34500 },
        { title: 'Easy9 16A автомат', qty: 2, price: 2400 },
        { title: 'Valena розетка', qty: 1, price: 3000 },
      ]),
      'Кабель ВВГнг 3×2.5 ×1, Easy9 16A ×2, Valena ×1',
      42300, 0, 0, 0, 42300, 0, 2115, now, now, now
    );
  }

  async listProducts({ sellerId, category, missingPhoto } = {}) {
    let sql = 'SELECT * FROM products WHERE 1=1';
    const params = [];
    if (sellerId) { sql += ' AND seller_id = ?'; params.push(sellerId); }
    if (category) { sql += ' AND category = ?'; params.push(category); }
    if (missingPhoto) { sql += " AND (image_url IS NULL OR image_url = '')"; }
    sql += ' ORDER BY updated_at DESC';
    return this.db.prepare(sql).all(...params);
  }

  async upsertProduct(p) {
    const now = nowIso();
    this.db.prepare(`
      INSERT INTO products (id, seller_id, sku, category, title_kk, title_ru, price, wholesale_price, cost_price, weight_kg, volume_m3, heavy, manufacturer, certificate, attrs_json, stock, unit, image_url, source, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        seller_id=excluded.seller_id, sku=excluded.sku, category=excluded.category,
        title_kk=excluded.title_kk, title_ru=excluded.title_ru, price=excluded.price,
        wholesale_price=excluded.wholesale_price,
        cost_price=CASE WHEN excluded.cost_price > 0 THEN excluded.cost_price ELSE products.cost_price END,
        weight_kg=CASE WHEN excluded.weight_kg > 0 THEN excluded.weight_kg ELSE products.weight_kg END,
        volume_m3=CASE WHEN excluded.volume_m3 > 0 THEN excluded.volume_m3 ELSE products.volume_m3 END,
        heavy=excluded.heavy,
        manufacturer=COALESCE(NULLIF(excluded.manufacturer, ''), products.manufacturer),
        certificate=COALESCE(NULLIF(excluded.certificate, ''), products.certificate),
        attrs_json=COALESCE(NULLIF(excluded.attrs_json, ''), products.attrs_json),
        stock=excluded.stock, unit=excluded.unit,
        image_url=COALESCE(NULLIF(excluded.image_url, ''), products.image_url),
        source=excluded.source, updated_at=excluded.updated_at
    `).run(
      String(p.id), p.sellerId === 'too' ? 'too' : 'ip', p.sku || '', p.category || 'electro',
      p.titleKk || p.title || 'Тауар', p.titleRu || p.titleKk || p.title || '',
      Math.max(0, Math.round(Number(p.price) || 0)),
      p.wholesalePrice != null ? Math.max(0, Math.round(Number(p.wholesalePrice) || 0)) : null,
      Math.max(0, Math.round(Number(p.costPrice ?? p.cost_price) || 0)),
      Math.max(0, Number(p.weightKg ?? p.weight_kg) || 0),
      Math.max(0, Number(p.volumeM3 ?? p.volume_m3) || 0),
      p.heavy ? 1 : 0,
      String(p.manufacturer || '').slice(0, 120),
      String(p.certificate || '').slice(0, 120),
      p.attrs ? JSON.stringify(p.attrs) : (p.attrs_json || ''),
      Math.max(0, Math.round(Number(p.stock) || 0)),
      p.unit || 'дана', p.imageUrl || null, p.source || 'manual', now
    );
    return this.db.prepare('SELECT * FROM products WHERE id = ?').get(String(p.id));
  }

  async updateProductPhoto(id, imageUrl) {
    const now = nowIso();
    const res = this.db.prepare('UPDATE products SET image_url = ?, updated_at = ? WHERE id = ?').run(imageUrl, now, String(id));
    if (res.changes === 0) return null;
    return this.db.prepare('SELECT * FROM products WHERE id = ?').get(String(id));
  }

  async createOrder(o) {
    const now = nowIso();
    this.db.prepare(`
      INSERT INTO orders (
        id, access_token, seller_id, status_index, payment_status, pay_method, pay_label,
        delivery_type, district_id, address, phone, buyer_name,
        company_bin, company_name, company_iban, company_contact,
        items_json, items_text, subtotal, wholesale_discount, discount, delivery_fee, total, vat_16, bonus_earned,
        idempotency_key, user_id, weight_kg, volume_m3, delivery_mode,
        created_at, paid_at, updated_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    `).run(
      o.id, o.accessToken, o.sellerId, o.statusIndex, o.paymentStatus, o.payMethod, o.payLabel,
      o.deliveryType, o.districtId, o.address, o.phone, o.buyer,
      o.companyBin, o.companyName, o.companyIban, o.companyContact,
      JSON.stringify(o.items), o.itemsText, o.subtotal, o.wholesaleDiscount, o.discount, o.deliveryFee,
      o.total, o.vat16, o.bonusEarned,
      o.idempotencyKey || null, o.userId || null, Number(o.weightKg || 0), Number(o.volumeM3 || 0), o.deliveryMode || 'light',
      now, o.paymentStatus === 'paid' ? now : null, now
    );
    this.db.prepare('INSERT INTO order_events (order_id, actor, event_type, note, created_at) VALUES (?,?,?,?,?)')
      .run(o.id, 'buyer', 'created', o.paymentStatus === 'awaiting_payment' ? 'Счет на оплату шығарылды (төлем күтілуде)' : 'Тапсырыс рәсімделді', now);
    return mapOrderRow(this.db.prepare('SELECT * FROM orders WHERE id = ?').get(o.id));
  }

  async getOrderById(id) {
    return mapOrderRow(this.db.prepare('SELECT * FROM orders WHERE id = ?').get(id));
  }

  async listOrders({ sellerId, statusIndex } = {}) {
    let sql = 'SELECT * FROM orders WHERE 1=1';
    const params = [];
    if (sellerId === 'ip' || sellerId === 'too') { sql += ' AND seller_id = ?'; params.push(sellerId); }
    if (statusIndex !== undefined && statusIndex !== '' && statusIndex !== 'all') {
      sql += ' AND status_index = ?';
      params.push(Number(statusIndex));
    }
    sql += ' ORDER BY created_at DESC LIMIT 200';
    return this.db.prepare(sql).all(...params).map(mapOrderRow);
  }

  async confirmOrderPayment(id, actor = 'seller') {
    const existing = await this.getOrderById(id);
    if (!existing) return null;
    if (existing.paymentStatus === 'paid') return { order: existing, alreadyPaid: true };
    const now = nowIso();
    const nextStatus = existing.statusIndex < 1 ? 1 : existing.statusIndex;
    this.db.prepare(`
      UPDATE orders SET payment_status = 'paid', status_index = ?, paid_at = ?, updated_at = ? WHERE id = ?
    `).run(nextStatus, now, now, id);
    this.db.prepare('INSERT INTO order_events (order_id, actor, event_type, note, created_at) VALUES (?,?,?,?,?)')
      .run(id, actor, 'payment_confirmed', 'Ақша түсті — тапсырыс жинауға жіберілді', now);
    if (existing.userId && existing.bonusEarned > 0 && !existing.cashbackCredited) {
      this.db.prepare('INSERT INTO cashback_ledger (user_id, order_id, amount, entry_type, note, created_at) VALUES (?,?,?,?,?,?)')
        .run(existing.userId, id, existing.bonusEarned, 'earn', `Тапсырыс #${id} — 2% кэшбек`, now);
      this.db.prepare('UPDATE users SET bonus = bonus + ?, updated_at = ? WHERE id = ?')
        .run(existing.bonusEarned, now, existing.userId);
      this.db.prepare('UPDATE orders SET cashback_credited = 1 WHERE id = ?').run(id);
    }
    return { order: await this.getOrderById(id), alreadyPaid: false };
  }

  async setOrderStatus(id, statusIndex, actor = 'seller', note = '') {
    const existing = await this.getOrderById(id);
    if (!existing) return null;
    const next = Number(statusIndex);
    if (!Number.isInteger(next) || next < -1 || next > 3) {
      const err = new Error('Қате статус мәні');
      err.status = 400;
      throw err;
    }
    if (existing.paymentStatus === 'awaiting_payment' && next >= 0) {
      const err = new Error('Төлем расталмаған! Алдымен «Ақша түсті» батырмасын басыңыз.');
      err.status = 409;
      throw err;
    }
    const now = nowIso();
    this.db.prepare('UPDATE orders SET status_index = ?, updated_at = ? WHERE id = ?').run(next, now, id);
    this.db.prepare('INSERT INTO order_events (order_id, actor, event_type, note, created_at) VALUES (?,?,?,?,?)')
      .run(id, actor, 'status_changed', note || `statusIndex → ${next}`, now);
    return await this.getOrderById(id);
  }

  async getOrderEvents(orderId) {
    return this.db.prepare('SELECT id, order_id AS orderId, actor, event_type AS eventType, note, created_at AS createdAt FROM order_events WHERE order_id = ? ORDER BY id DESC').all(orderId);
  }

  async getOrderByIdempotencyKey(key) {
    if (!key) return null;
    return mapOrderRow(this.db.prepare('SELECT * FROM orders WHERE idempotency_key = ?').get(String(key)));
  }

  async refundOrder(id, actor = 'admin', reason = '') {
    const existing = await this.getOrderById(id);
    if (!existing) return null;
    if (existing.paymentStatus === 'refunded') return { order: existing, alreadyRefunded: true };
    const now = nowIso();
    this.db.prepare("UPDATE orders SET payment_status = 'refunded', status_index = -1, refunded_at = ?, updated_at = ? WHERE id = ?")
      .run(now, now, id);
    if (existing.userId && existing.cashbackCredited && existing.bonusEarned > 0) {
      this.db.prepare('INSERT INTO cashback_ledger (user_id, order_id, amount, entry_type, note, created_at) VALUES (?,?,?,?,?,?)')
        .run(existing.userId, id, -existing.bonusEarned, 'reversal', `Қайтарым #${id} — кэшбек кері алынды`, now);
      this.db.prepare('UPDATE users SET bonus = MAX(0, bonus - ?), updated_at = ? WHERE id = ?')
        .run(existing.bonusEarned, now, existing.userId);
      this.db.prepare('UPDATE orders SET cashback_credited = 0 WHERE id = ?').run(id);
    }
    this.db.prepare('INSERT INTO order_events (order_id, actor, event_type, note, created_at) VALUES (?,?,?,?,?)')
      .run(id, actor, 'refunded', reason ? `Қайтарым: ${reason}` : 'Төлем қайтарылды (Refund)', now);
    return { order: await this.getOrderById(id), alreadyRefunded: false };
  }

  async logOrderEvent(orderId, actor, eventType, note) {
    const now = nowIso();
    this.db.prepare('INSERT INTO order_events (order_id, actor, event_type, note, created_at) VALUES (?,?,?,?,?)')
      .run(String(orderId), String(actor || 'system'), String(eventType || 'note'), String(note || ''), now);
  }

  async getUserCashback(userId) {
    const u = this.db.prepare('SELECT bonus FROM users WHERE id = ?').get(String(userId));
    const ledger = this.db.prepare('SELECT id, order_id AS orderId, amount, entry_type AS entryType, note, created_at AS createdAt FROM cashback_ledger WHERE user_id = ? ORDER BY id DESC LIMIT 50').all(String(userId));
    return { balance: Number(u?.bonus || 0), ledger };
  }

  async exportBackupSnapshot() {
    const products = this.db.prepare('SELECT * FROM products').all();
    const orders = this.db.prepare('SELECT * FROM orders').all().map(o => { const { access_token, ...rest } = o; return rest; });
    const users = this.db.prepare('SELECT id, phone, email, account_type, name, company_name, company_bin, company_iban, company_contact, bonus, created_at, updated_at FROM users').all();
    const sellerUsers = this.db.prepare('SELECT id, phone, name, role, active, created_at, updated_at FROM seller_users').all();
    const syncLogs = this.db.prepare('SELECT * FROM sync_logs ORDER BY id DESC LIMIT 200').all();
    const cashbackLedger = this.db.prepare('SELECT * FROM cashback_ledger ORDER BY id DESC LIMIT 500').all();
    return { exportedAt: nowIso(), mode: 'sqlite', products, orders, users, sellerUsers, syncLogs, cashbackLedger };
  }

  async getFinanceSummary() {
    const all = await this.listOrders();
    const paid = all.filter(o => o.paymentStatus === 'paid');
    const awaiting = all.filter(o => o.paymentStatus === 'awaiting_payment');
    const refunded = all.filter(o => o.paymentStatus === 'refunded');
    const sum = arr => arr.reduce((s, o) => s + o.total, 0);
    const paidIp = paid.filter(o => o.sellerId === 'ip');
    const paidToo = paid.filter(o => o.sellerId === 'too');
    const tooPaidTotal = sum(paidToo);
    const products = this.db.prepare('SELECT id, price, cost_price, stock FROM products').all();
    const costMap = new Map(products.map(pr => [String(pr.id), Number(pr.cost_price || 0)]));
    const stockValue = products.reduce((s, pr) => s + Number(pr.price || 0) * Number(pr.stock || 0), 0);
    let cogs = 0;
    let goodsRevenue = 0;
    let deliveryRevenue = 0;
    let cashbackAccrued = 0;
    let cogsItemsCount = 0;
    let missingCostItemsCount = 0;
    let revenueWithCost = 0;
    for (const o of paid) {
      goodsRevenue += Number(o.subtotal || 0);
      deliveryRevenue += Number(o.deliveryFee || 0);
      cashbackAccrued += Number(o.bonusEarned || 0);
      for (const it of (o.items || [])) {
        const pid = String(it.productId || it.code || it.id || '');
        const qty = Math.max(1, Number(it.qty || 1));
        const cp = Number(it.costPrice || costMap.get(pid) || 0);
        if (cp > 0) {
          cogs += cp * qty;
          cogsItemsCount += 1;
          revenueWithCost += Number(it.price || 0) * qty;
        } else {
          missingCostItemsCount += 1;
        }
      }
    }
    const profitReady = cogsItemsCount > 0 && missingCostItemsCount === 0;
    // Honest accounting: NEVER show gross revenue as "Net Profit" when purchase prices (COGS) are missing!
    const grossMarginKnown = cogsItemsCount > 0 ? (revenueWithCost - cogs) : null;
    const netProfit = profitReady ? Math.max(0, goodsRevenue - cogs - cashbackAccrued) : null;
    return {
      totalOrders: all.length,
      paidCount: paid.length,
      awaitingCount: awaiting.length,
      refundedCount: refunded.length,
      paidRevenue: sum(paid),
      goodsRevenue,
      deliveryRevenue,
      refundedTotal: sum(refunded),
      awaitingInvoiceTotal: sum(awaiting),
      ipRevenue: sum(paidIp),
      tooRevenue: tooPaidTotal,
      tooVat16: calcVat16(tooPaidTotal),
      awaitingVat16: calcVat16(sum(awaiting.filter(o => o.sellerId === 'too'))),
      stockValue,
      cogs,
      cogsItemsCount,
      missingCostItemsCount,
      profitReady,
      grossMarginKnown,
      cashbackAccrued,
      netProfit,
      expensesNotice: 'Тұрақты шығындар (жалақы, жалға алу, салық) бөлек шегеріледі',
    };
  }

  async createOtp(phone, code) {
    const expiresAt = new Date(Date.now() + 5 * 60 * 1000).toISOString();
    this.db.prepare(`
      INSERT INTO otp_codes (phone, code_hash, expires_at, attempts)
      VALUES (?, ?, ?, 0)
      ON CONFLICT(phone) DO UPDATE SET code_hash=excluded.code_hash, expires_at=excluded.expires_at, attempts=0
    `).run(phone, sha256(code), expiresAt);
    return { expiresAt };
  }

  async verifyOtpAndLogin(identifier, code, profile = {}) {
    const idKey = String(identifier || '').trim().toLowerCase();
    const isEmail = idKey.includes('@');
    const row = this.db.prepare('SELECT * FROM otp_codes WHERE phone = ?').get(isEmail ? idKey : identifier);
    if (!row) {
      throw Object.assign(new Error('Алдымен растау кодын сұратыңыз'), { status: 400 });
    }
    if (new Date(row.expires_at).getTime() < Date.now()) {
      throw Object.assign(new Error('Кодтың уақыты біткен. Қайта сұратыңыз'), { status: 400 });
    }
    if (row.attempts >= 5) {
      throw Object.assign(new Error('Тым көп қате әрекет. Жаңа код сұратыңыз'), { status: 429 });
    }
    if (row.code_hash !== sha256(code)) {
      this.db.prepare('UPDATE otp_codes SET attempts = attempts + 1 WHERE phone = ?').run(isEmail ? idKey : identifier);
      throw Object.assign(new Error('Қате растау коды'), { status: 401 });
    }
    this.db.prepare('DELETE FROM otp_codes WHERE phone = ?').run(isEmail ? idKey : identifier);

    const now = nowIso();
    const emailVal = isEmail ? idKey : String(profile.email || '').trim().toLowerCase();
    const phoneKey = isEmail ? (profile.phone || `email:${idKey}`) : identifier;
    let user = isEmail
      ? this.db.prepare('SELECT * FROM users WHERE LOWER(email) = ?').get(idKey)
      : this.db.prepare('SELECT * FROM users WHERE phone = ?').get(identifier);
    if (!user && isEmail && profile.phone) {
      user = this.db.prepare('SELECT * FROM users WHERE phone = ?').get(profile.phone);
    }
    const accType = ['ip', 'too'].includes(profile.accountType) ? profile.accountType : (profile.accountType === 'company' ? 'too' : 'individual');
    if (!user) {
      const uid = 'u_' + crypto.randomBytes(8).toString('hex');
      this.db.prepare(`
        INSERT INTO users (id, phone, email, account_type, name, company_name, company_bin, company_iban, company_contact, bonus, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
      `).run(
        uid, phoneKey, emailVal || null, accType,
        profile.name || '', profile.companyName || '', profile.companyBin || '',
        profile.companyIban || '', profile.companyContact || (isEmail ? idKey : ''), now, now
      );
      user = this.db.prepare('SELECT * FROM users WHERE id = ?').get(uid);
    } else if (profile.accountType || profile.name || profile.companyName || profile.companyBin || emailVal) {
      this.db.prepare(`
        UPDATE users SET
          account_type = ?,
          email = COALESCE(NULLIF(?, ''), email),
          name = COALESCE(NULLIF(?, ''), name),
          company_name = COALESCE(NULLIF(?, ''), company_name),
          company_bin = COALESCE(NULLIF(?, ''), company_bin),
          company_iban = COALESCE(NULLIF(?, ''), company_iban),
          company_contact = COALESCE(NULLIF(?, ''), company_contact),
          updated_at = ?
        WHERE id = ?
      `).run(
        profile.accountType ? accType : user.account_type,
        emailVal || '',
        profile.name || '', profile.companyName || '', profile.companyBin || '',
        profile.companyIban || '', profile.companyContact || '', now, user.id
      );
      user = this.db.prepare('SELECT * FROM users WHERE id = ?').get(user.id);
    }

    const sessionToken = crypto.randomBytes(24).toString('base64url');
    const sessExp = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
    this.db.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
      .run(sha256(sessionToken), user.id, now, sessExp);
    return { user: mapUserRow(user), sessionToken };
  }

  async setUserPassword(userId, newPassword) {
    if (!newPassword || String(newPassword).length < 4) {
      throw Object.assign(new Error('Құпиясөз кемі 4 таңба болуы тиіс'), { status: 400 });
    }
    const existing = this.db.prepare('SELECT * FROM users WHERE id = ?').get(String(userId));
    if (!existing) return null;
    this.db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?')
      .run(hashPassword(String(newPassword)), nowIso(), String(userId));
    return mapUserRow(this.db.prepare('SELECT * FROM users WHERE id = ?').get(String(userId)));
  }

  async loginUserWithPassword(identifier, password) {
    const clean = String(identifier || '').trim();
    const isEmail = clean.includes('@');
    const row = isEmail
      ? this.db.prepare('SELECT * FROM users WHERE lower(email) = ? OR phone = ?').get(clean.toLowerCase(), 'email:' + clean.toLowerCase())
      : this.db.prepare('SELECT * FROM users WHERE phone = ?').get(clean);
    if (!row || !row.password_hash || !verifyPassword(String(password || ''), row.password_hash)) {
      return null;
    }
    const sessionToken = crypto.randomBytes(24).toString('hex');
    const now = nowIso();
    const sessExp = new Date(Date.now() + 90 * 24 * 3600 * 1000).toISOString();
    this.db.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
      .run(sha256(sessionToken), row.id, now, sessExp);
    return { user: mapUserRow(row), sessionToken };
  }

  async registerUserWithPassword({ phone, name = '', password, profile = {} }) {
    const cleanPhone = String(phone || '').trim();
    if (!cleanPhone) throw Object.assign(new Error('Телефон нөмірі қажет'), { status: 400 });
    if (!password || String(password).length < 4) {
      throw Object.assign(new Error('Құпиясөз кемі 4 таңба болуы тиіс'), { status: 400 });
    }
    const existing = this.db.prepare('SELECT * FROM users WHERE phone = ?').get(cleanPhone);
    if (existing && existing.password_hash) {
      throw Object.assign(new Error('Бұл нөмір бұрын тіркелген. Құпиясөзбен кіріңіз'), { status: 409 });
    }
    const now = nowIso();
    const accType = ['individual', 'ip', 'too'].includes(profile.accountType) ? profile.accountType : 'individual';
    const pwHash = hashPassword(String(password));
    let user = existing;
    if (!user) {
      const uid = 'u_' + crypto.randomBytes(6).toString('hex');
      this.db.prepare(`
        INSERT INTO users (id, phone, email, account_type, name, company_name, company_bin, company_iban, company_contact, bonus, password_hash, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)
      `).run(
        uid, cleanPhone, profile.email || null, accType,
        String(name || profile.name || '').trim(), profile.companyName || '', profile.companyBin || '',
        profile.companyIban || '', profile.companyContact || '', pwHash, now, now
      );
      user = this.db.prepare('SELECT * FROM users WHERE id = ?').get(uid);
    } else {
      this.db.prepare(`
        UPDATE users SET
          password_hash = ?,
          account_type = COALESCE(NULLIF(?, ''), account_type),
          name = COALESCE(NULLIF(?, ''), name),
          company_name = COALESCE(NULLIF(?, ''), company_name),
          company_bin = COALESCE(NULLIF(?, ''), company_bin),
          company_iban = COALESCE(NULLIF(?, ''), company_iban),
          updated_at = ?
        WHERE id = ?
      `).run(pwHash, accType, String(name || profile.name || '').trim(), profile.companyName || '', profile.companyBin || '', profile.companyIban || '', now, user.id);
      user = this.db.prepare('SELECT * FROM users WHERE id = ?').get(user.id);
    }
    const sessionToken = crypto.randomBytes(24).toString('hex');
    const sessExp = new Date(Date.now() + 90 * 24 * 3600 * 1000).toISOString();
    this.db.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
      .run(sha256(sessionToken), user.id, now, sessExp);
    return { user: mapUserRow(user), sessionToken };
  }

  async loginOrCreateUserByPhone(phone, { name = '', profile = {} } = {}) {
    const cleanPhone = String(phone || '').trim();
    if (!cleanPhone) return null;
    const now = nowIso();
    let user = this.db.prepare('SELECT * FROM users WHERE phone = ?').get(cleanPhone);
    const accType = ['individual', 'ip', 'too'].includes(profile.accountType) ? profile.accountType : (user?.account_type || 'individual');
    if (!user) {
      const uid = 'u_' + crypto.randomBytes(6).toString('hex');
      this.db.prepare(`
        INSERT INTO users (id, phone, email, account_type, name, company_name, company_bin, company_iban, company_contact, bonus, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
      `).run(
        uid, cleanPhone, profile.email || null, accType,
        String(name || profile.name || '').trim(), profile.companyName || '', profile.companyBin || '',
        profile.companyIban || '', profile.companyContact || '', now, now
      );
      user = this.db.prepare('SELECT * FROM users WHERE id = ?').get(uid);
    } else if (name || profile.name || profile.companyName || profile.companyBin) {
      this.db.prepare(`
        UPDATE users SET
          account_type = ?,
          name = COALESCE(NULLIF(?, ''), name),
          company_name = COALESCE(NULLIF(?, ''), company_name),
          company_bin = COALESCE(NULLIF(?, ''), company_bin),
          company_iban = COALESCE(NULLIF(?, ''), company_iban),
          updated_at = ?
        WHERE id = ?
      `).run(accType, String(name || profile.name || '').trim(), profile.companyName || '', profile.companyBin || '', profile.companyIban || '', now, user.id);
      user = this.db.prepare('SELECT * FROM users WHERE id = ?').get(user.id);
    }
    const sessionToken = crypto.randomBytes(24).toString('hex');
    const sessExp = new Date(Date.now() + 90 * 24 * 3600 * 1000).toISOString();
    this.db.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
      .run(sha256(sessionToken), user.id, now, sessExp);
    return { user: mapUserRow(user), sessionToken };
  }

  async getSessionUser(token) {
    if (!token) return null;
    const row = this.db.prepare(`
      SELECT u.*, s.expires_at AS sess_exp FROM sessions s
      JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ?
    `).get(sha256(token));
    if (!row) return null;
    if (new Date(row.sess_exp).getTime() < Date.now()) {
      this.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256(token));
      return null;
    }
    return mapUserRow(row);
  }

  async updateUserProfile(userId, patch = {}) {
    const existing = this.db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
    if (!existing) return null;
    const accType = ['individual', 'ip', 'too'].includes(patch.accountType) ? patch.accountType : (patch.accountType === 'company' ? 'too' : existing.account_type);
    const now = nowIso();
    this.db.prepare(`
      UPDATE users SET account_type=?, name=?, company_name=?, company_bin=?, company_iban=?, company_contact=?, updated_at=? WHERE id=?
    `).run(
      accType,
      patch.name !== undefined ? String(patch.name) : (existing.name || ''),
      patch.companyName !== undefined ? String(patch.companyName) : (existing.company_name || ''),
      patch.companyBin !== undefined ? String(patch.companyBin) : (existing.company_bin || ''),
      patch.companyIban !== undefined ? String(patch.companyIban) : (existing.company_iban || ''),
      patch.companyContact !== undefined ? String(patch.companyContact) : (existing.company_contact || ''),
      now, userId
    );
    return mapUserRow(this.db.prepare('SELECT * FROM users WHERE id = ?').get(userId));
  }

  async deleteSession(token) {
    if (!token) return;
    this.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256(token));
  }

  async deleteBuyerAccount(userId) {
    if (!userId) return false;
    const id = String(userId);
    this.db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
    this.db.prepare('DELETE FROM cashback_ledger WHERE user_id = ?').run(id);
    // Keep anonymized accounting order rows for KZ tax retention, unlink account ID
    this.db.prepare("UPDATE orders SET user_id = NULL WHERE user_id = ?").run(id);
    const info = this.db.prepare('DELETE FROM users WHERE id = ?').run(id);
    return Number(info?.changes || 0) > 0;
  }

  async listCustomers({ type = 'all', q = '', limit = 200 } = {}) {
    const allRows = this.db.prepare('SELECT * FROM users ORDER BY updated_at DESC').all().map(mapUserRow);
    const normT = (at) => (at === 'company' ? 'too' : (['ip', 'too'].includes(at) ? at : 'individual'));
    const counts = { all: allRows.length, individual: 0, ip: 0, too: 0 };
    for (const u of allRows) counts[normT(u.accountType)] += 1;
    let filtered = allRows;
    if (['individual', 'ip', 'too'].includes(type)) {
      filtered = filtered.filter(u => normT(u.accountType) === type);
    }
    const qs = String(q || '').trim().toLowerCase();
    if (qs) {
      filtered = filtered.filter(u =>
        [u.name, u.companyName, u.companyBin, u.phone, u.email, u.companyContact]
          .some(v => String(v || '').toLowerCase().includes(qs))
      );
    }
    return { counts, customers: filtered.slice(0, Math.max(1, Math.min(500, Number(limit) || 200))) };
  }

  async countSellerUsers() {
    return Number(this.db.prepare('SELECT COUNT(*) AS c FROM seller_users WHERE active = 1').get().c || 0);
  }

  async ensureSellerAdmin(phone, password, name = 'Бас әкімші') {
    if (!phone || !password) return null;
    const existing = this.db.prepare('SELECT * FROM seller_users WHERE phone = ?').get(phone);
    if (existing) return mapSellerUserRow(existing);
    const now = nowIso();
    const id = 'su_' + crypto.randomBytes(6).toString('hex');
    this.db.prepare(`
      INSERT INTO seller_users (id, phone, name, role, password_hash, active, created_at, updated_at)
      VALUES (?, ?, ?, 'admin', ?, 1, ?, ?)
    `).run(id, phone, name, hashPassword(password), now, now);
    return mapSellerUserRow(this.db.prepare('SELECT * FROM seller_users WHERE id = ?').get(id));
  }

  async verifySellerLogin(phone, password) {
    const row = this.db.prepare('SELECT * FROM seller_users WHERE phone = ?').get(phone);
    if (!row || !Number(row.active)) return null;
    if (!verifyPassword(password, row.password_hash)) return null;
    const sellerToken = crypto.randomBytes(28).toString('base64url');
    const now = nowIso();
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
    this.db.prepare('INSERT INTO seller_sessions (token_hash, seller_user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
      .run(sha256(sellerToken), row.id, now, expiresAt);
    return { sellerUser: mapSellerUserRow(row), sellerToken, expiresAt };
  }

  async getSellerSessionUser(token) {
    if (!token) return null;
    const row = this.db.prepare(`
      SELECT u.*, s.expires_at AS sess_exp FROM seller_sessions s
      JOIN seller_users u ON u.id = s.seller_user_id
      WHERE s.token_hash = ?
    `).get(sha256(token));
    if (!row) return null;
    if (!Number(row.active) || new Date(row.sess_exp).getTime() < Date.now()) {
      this.db.prepare('DELETE FROM seller_sessions WHERE token_hash = ?').run(sha256(token));
      return null;
    }
    return mapSellerUserRow(row);
  }

  async deleteSellerSession(token) {
    if (!token) return;
    this.db.prepare('DELETE FROM seller_sessions WHERE token_hash = ?').run(sha256(token));
  }

  async listSellerUsers() {
    return this.db.prepare('SELECT * FROM seller_users ORDER BY role ASC, created_at ASC').all().map(mapSellerUserRow);
  }

  async upsertSellerUser({ phone, name, role, password, active = true }) {
    const now = nowIso();
    const normRole = ['admin', 'manager', 'warehouse', 'courier'].includes(role) ? role : 'manager';
    const existing = this.db.prepare('SELECT * FROM seller_users WHERE phone = ?').get(phone);
    if (existing) {
      const nextHash = password ? hashPassword(password) : existing.password_hash;
      const nextActive = active ? 1 : 0;
      this.db.prepare(`
        UPDATE seller_users SET name=?, role=?, password_hash=?, active=?, updated_at=? WHERE id=?
      `).run(name || existing.name || '', normRole, nextHash, nextActive, now, existing.id);
      if (!nextActive) {
        this.db.prepare('DELETE FROM seller_sessions WHERE seller_user_id = ?').run(existing.id);
      }
      return mapSellerUserRow(this.db.prepare('SELECT * FROM seller_users WHERE id = ?').get(existing.id));
    }
    if (!password || String(password).length < 4) {
      throw Object.assign(new Error('Жаңа қызметкерге кемі 4 таңбалы PIN/құпиясөз қажет'), { status: 400 });
    }
    const id = 'su_' + crypto.randomBytes(6).toString('hex');
    this.db.prepare(`
      INSERT INTO seller_users (id, phone, name, role, password_hash, active, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, phone, name || '', normRole, hashPassword(password), active ? 1 : 0, now, now);
    return mapSellerUserRow(this.db.prepare('SELECT * FROM seller_users WHERE id = ?').get(id));
  }

  async removeSellerUser(phone) {
    const existing = this.db.prepare('SELECT * FROM seller_users WHERE phone = ?').get(phone);
    if (!existing) return null;
    if (existing.role === 'admin' && Number(existing.active)) {
      const admins = Number(this.db.prepare("SELECT COUNT(*) AS c FROM seller_users WHERE role = 'admin' AND active = 1").get().c || 0);
      if (admins <= 1) {
        throw Object.assign(new Error('Соңғы белсенді әкімшіні өшіруге болмайды'), { status: 409 });
      }
    }
    this.db.prepare('DELETE FROM seller_sessions WHERE seller_user_id = ?').run(existing.id);
    this.db.prepare('DELETE FROM seller_users WHERE id = ?').run(existing.id);
    return mapSellerUserRow(existing);
  }

  async changeSellerPassword(sellerUserId, currentPassword, newPassword) {
    const existing = this.db.prepare('SELECT * FROM seller_users WHERE id = ?').get(sellerUserId);
    if (!existing) return null;
    if (!verifyPassword(currentPassword, existing.password_hash)) {
      throw Object.assign(new Error('Қазіргі құпиясөз қате'), { status: 401 });
    }
    if (!newPassword || String(newPassword).length < 4) {
      throw Object.assign(new Error('Жаңа құпиясөз кемі 4 таңба болуы тиіс'), { status: 400 });
    }
    this.db.prepare('UPDATE seller_users SET password_hash = ?, updated_at = ? WHERE id = ?')
      .run(hashPassword(newPassword), nowIso(), sellerUserId);
    return mapSellerUserRow(this.db.prepare('SELECT * FROM seller_users WHERE id = ?').get(sellerUserId));
  }

  async recordSyncLog({ direction, status = 'ok', itemsTotal = 0, itemsOk = 0, itemsFailed = 0, summary = '' }) {
    const now = nowIso();
    this.db.prepare(`
      INSERT INTO sync_logs (direction, status, items_total, items_ok, items_failed, summary, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(String(direction || '1c_to_site'), String(status || 'ok'), Number(itemsTotal) || 0, Number(itemsOk) || 0, Number(itemsFailed) || 0, String(summary || '').slice(0, 500), now);
    return this.db.prepare('SELECT * FROM sync_logs ORDER BY id DESC LIMIT 1').get();
  }

  async getSyncStatus() {
    const productCount = Number(this.db.prepare('SELECT COUNT(*) AS c FROM products').get().c || 0);
    const missingPhotoCount = Number(this.db.prepare("SELECT COUNT(*) AS c FROM products WHERE image_url IS NULL OR image_url = ''").get().c || 0);
    const pendingOrderCount = Number(this.db.prepare("SELECT COUNT(*) AS c FROM orders WHERE onec_synced_at IS NULL AND payment_status != 'cancelled'").get().c || 0);
    const syncedOrderCount = Number(this.db.prepare('SELECT COUNT(*) AS c FROM orders WHERE onec_synced_at IS NOT NULL').get().c || 0);
    const logs = this.db.prepare('SELECT * FROM sync_logs ORDER BY id DESC LIMIT 15').all().map(r => ({
      id: r.id,
      direction: r.direction,
      status: r.status,
      itemsTotal: Number(r.items_total),
      itemsOk: Number(r.items_ok),
      itemsFailed: Number(r.items_failed),
      summary: r.summary || '',
      createdAt: r.created_at,
    }));
    return { productCount, missingPhotoCount, pendingOrderCount, syncedOrderCount, lastSync: logs[0] || null, logs };
  }

  async listPendingOneCOrders({ onlyPaid = false, sellerId, limit = 50 } = {}) {
    let sql = "SELECT * FROM orders WHERE onec_synced_at IS NULL AND payment_status != 'cancelled'";
    const params = [];
    if (onlyPaid) sql += " AND payment_status = 'paid'";
    if (sellerId) { sql += ' AND seller_id = ?'; params.push(sellerId); }
    sql += ' ORDER BY created_at ASC LIMIT ?';
    params.push(Math.max(1, Math.min(200, Number(limit) || 50)));
    return this.db.prepare(sql).all(...params).map(mapOrderRow);
  }

  async ackOneCOrder(id, { ok = true, docNumber = '', docRef = '', error = '', actor = '1c_agent' } = {}) {
    const existing = this.db.prepare('SELECT * FROM orders WHERE id = ?').get(String(id));
    if (!existing) return null;
    const now = nowIso();
    if (ok) {
      const refStr = String(docNumber || docRef || 'OK').slice(0, 120);
      this.db.prepare('UPDATE orders SET onec_synced_at = ?, onec_doc_number = ?, onec_last_error = NULL, updated_at = ? WHERE id = ?')
        .run(now, refStr, now, String(id));
      this.db.prepare('INSERT INTO order_events (order_id, actor, event_type, note, created_at) VALUES (?, ?, ?, ?, ?)')
        .run(String(id), actor, '1c_synced', `1С құжаты: ${refStr}`, now);
    } else {
      const errStr = String(error || '1С белгісіз қатесі').slice(0, 300);
      this.db.prepare('UPDATE orders SET onec_last_error = ?, updated_at = ? WHERE id = ?')
        .run(errStr, now, String(id));
      this.db.prepare('INSERT INTO order_events (order_id, actor, event_type, note, created_at) VALUES (?, ?, ?, ?, ?)')
        .run(String(id), actor, '1c_error', errStr, now);
    }
    return mapOrderRow(this.db.prepare('SELECT * FROM orders WHERE id = ?').get(String(id)));
  }

}

class PostgresStore {
  constructor(databaseUrl) {
    this.mode = 'postgres';
    this.databaseUrl = databaseUrl;
    this.pool = null;
  }

  async init() {
    const { default: pg } = await import('pg');
    this.pool = new pg.Pool({
      connectionString: this.databaseUrl,
      ssl: this.databaseUrl.includes('localhost') ? false : { rejectUnauthorized: false },
    });
    const schema = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf-8');
    await this.pool.query(schema);
    await this.pool.query('ALTER TABLE users ADD COLUMN IF NOT EXISTS email TEXT');
    await this.pool.query('ALTER TABLE users ADD COLUMN IF NOT EXISTS password_hash TEXT');
    await this.pool.query('ALTER TABLE orders ADD COLUMN IF NOT EXISTS onec_synced_at TIMESTAMPTZ');
    await this.pool.query('ALTER TABLE orders ADD COLUMN IF NOT EXISTS onec_doc_number TEXT');
    await this.pool.query('ALTER TABLE orders ADD COLUMN IF NOT EXISTS onec_last_error TEXT');
    await this.pool.query('ALTER TABLE orders ADD COLUMN IF NOT EXISTS idempotency_key TEXT');
    await this.pool.query('ALTER TABLE orders ADD COLUMN IF NOT EXISTS user_id TEXT');
    await this.pool.query('ALTER TABLE orders ADD COLUMN IF NOT EXISTS cashback_credited INTEGER NOT NULL DEFAULT 0');
    await this.pool.query('ALTER TABLE orders ADD COLUMN IF NOT EXISTS weight_kg REAL NOT NULL DEFAULT 0');
    await this.pool.query('ALTER TABLE orders ADD COLUMN IF NOT EXISTS volume_m3 REAL NOT NULL DEFAULT 0');
    await this.pool.query("ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_mode TEXT DEFAULT 'light'");
    await this.pool.query('ALTER TABLE orders ADD COLUMN IF NOT EXISTS refunded_at TIMESTAMPTZ');
    await this.pool.query('ALTER TABLE products ADD COLUMN IF NOT EXISTS cost_price INTEGER NOT NULL DEFAULT 0');
    await this.pool.query('ALTER TABLE products ADD COLUMN IF NOT EXISTS weight_kg REAL NOT NULL DEFAULT 0');
    await this.pool.query('ALTER TABLE products ADD COLUMN IF NOT EXISTS volume_m3 REAL NOT NULL DEFAULT 0');
    await this.pool.query('ALTER TABLE products ADD COLUMN IF NOT EXISTS heavy INTEGER NOT NULL DEFAULT 0');
    await this.pool.query('ALTER TABLE products ADD COLUMN IF NOT EXISTS manufacturer TEXT');
    await this.pool.query('ALTER TABLE products ADD COLUMN IF NOT EXISTS certificate TEXT');
    await this.pool.query('ALTER TABLE products ADD COLUMN IF NOT EXISTS attrs_json TEXT');
  }

  async seedIfEmpty() {
    const { rows } = await this.pool.query('SELECT COUNT(*)::int AS c FROM orders');
    if (rows[0].c > 0) return;
    await this.pool.query(
      `INSERT INTO orders (
        id, access_token, seller_id, status_index, payment_status, pay_method, pay_label,
        delivery_type, district_id, address, phone, buyer_name,
        company_bin, company_name, company_iban, company_contact,
        items_json, items_text, subtotal, wholesale_discount, discount, delivery_fee, total, vat_16, bonus_earned
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25)`,
      [
        'ZB-48315', 'demo-seed-token-48315', 'too', -1, 'awaiting_payment', 'invoice', 'Шот / ЭСФ (200540012345)',
        'delivery', 'karatau', 'Қаратау ауд., Шымсити, 28-құрылыс', '+7 (701) 442-18-09', 'ТОО «Оңтүстік Құрылыс»',
        '200540012345', 'ТОО «Оңтүстік Құрылыс»', 'KZ12 6010 1110 0023 4567', 'buh@ontustik-stroy.kz',
        JSON.stringify([
          { title: 'Цемент M400 (50 кг)', qty: 40, price: 2350 },
          { title: 'Knauf ГКЛ 12.5 мм', qty: 20, price: 2800 },
          { title: 'Кабель ВВГнг 3×2.5 (50 м)', qty: 1, price: 34500 },
        ]),
        'Цемент M400 ×40, Knauf ГКЛ ×20, Кабель 3×2.5 ×1',
        184500, 0, 0, 0, 184500, calcVat16(184500), 0
      ]
    );
  }

  async listProducts({ sellerId, category, missingPhoto } = {}) {
    const conds = ['1=1'];
    const params = [];
    if (sellerId) { params.push(sellerId); conds.push(`seller_id = $${params.length}`); }
    if (category) { params.push(category); conds.push(`category = $${params.length}`); }
    if (missingPhoto) { conds.push(`(image_url IS NULL OR image_url = '')`); }
    const { rows } = await this.pool.query(`SELECT * FROM products WHERE ${conds.join(' AND ')} ORDER BY updated_at DESC`, params);
    return rows;
  }

  async upsertProduct(p) {
    const { rows } = await this.pool.query(
      `INSERT INTO products (id, seller_id, sku, category, title_kk, title_ru, price, wholesale_price, stock, unit, image_url, source, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,NOW())
       ON CONFLICT (id) DO UPDATE SET
         seller_id=EXCLUDED.seller_id, sku=EXCLUDED.sku, category=EXCLUDED.category,
         title_kk=EXCLUDED.title_kk, title_ru=EXCLUDED.title_ru, price=EXCLUDED.price,
         wholesale_price=EXCLUDED.wholesale_price, stock=EXCLUDED.stock, unit=EXCLUDED.unit,
         image_url=COALESCE(NULLIF(EXCLUDED.image_url, ''), products.image_url),
         source=EXCLUDED.source, updated_at=NOW()
       RETURNING *`,
      [
        String(p.id), p.sellerId === 'too' ? 'too' : 'ip', p.sku || '', p.category || 'electro',
        p.titleKk || p.title || 'Тауар', p.titleRu || p.titleKk || p.title || '',
        Math.max(0, Math.round(Number(p.price) || 0)),
        p.wholesalePrice != null ? Math.max(0, Math.round(Number(p.wholesalePrice) || 0)) : null,
        Math.max(0, Math.round(Number(p.stock) || 0)),
        p.unit || 'дана', p.imageUrl || null, p.source || 'manual'
      ]
    );
    return rows[0];
  }

  async updateProductPhoto(id, imageUrl) {
    const { rows } = await this.pool.query('UPDATE products SET image_url=$1, updated_at=NOW() WHERE id=$2 RETURNING *', [imageUrl, String(id)]);
    return rows[0] || null;
  }

  async createOrder(o) {
    const { rows } = await this.pool.query(
      `INSERT INTO orders (
        id, access_token, seller_id, status_index, payment_status, pay_method, pay_label,
        delivery_type, district_id, address, phone, buyer_name,
        company_bin, company_name, company_iban, company_contact,
        items_json, items_text, subtotal, wholesale_discount, discount, delivery_fee, total, vat_16, bonus_earned, paid_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26)
      RETURNING *`,
      [
        o.id, o.accessToken, o.sellerId, o.statusIndex, o.paymentStatus, o.payMethod, o.payLabel,
        o.deliveryType, o.districtId, o.address, o.phone, o.buyer,
        o.companyBin, o.companyName, o.companyIban, o.companyContact,
        JSON.stringify(o.items), o.itemsText, o.subtotal, o.wholesaleDiscount, o.discount, o.deliveryFee,
        o.total, o.vat16, o.bonusEarned, o.paymentStatus === 'paid' ? nowIso() : null
      ]
    );
    await this.pool.query(
      'INSERT INTO order_events (order_id, actor, event_type, note) VALUES ($1,$2,$3,$4)',
      [o.id, 'buyer', 'created', o.paymentStatus === 'awaiting_payment' ? 'Счет на оплату шығарылды (төлем күтілуде)' : 'Тапсырыс рәсімделді']
    );
    return mapOrderRow(rows[0]);
  }

  async getOrderByIdempotencyKey(key) {
    if (!key) return null;
    const { rows } = await this.pool.query('SELECT * FROM orders WHERE idempotency_key = $1', [String(key)]);
    return mapOrderRow(rows[0]);
  }
  async logOrderEvent(orderId, actor, eventType, note) {
    await this.pool.query('INSERT INTO order_events (order_id, actor, event_type, note) VALUES ($1,$2,$3,$4)', [String(orderId), String(actor||'system'), String(eventType||'note'), String(note||'')]);
  }
  async refundOrder(id, actor = 'admin', reason = '') {
    const existing = await this.getOrderById(id);
    if (!existing) return null;
    if (existing.paymentStatus === 'refunded') return { order: existing, alreadyRefunded: true };
    await this.pool.query("UPDATE orders SET payment_status='refunded', status_index=-1, refunded_at=NOW(), updated_at=NOW() WHERE id=$1", [id]);
    if (existing.userId && existing.cashbackCredited && existing.bonusEarned > 0) {
      await this.pool.query(
        'INSERT INTO cashback_ledger (user_id, order_id, amount, entry_type, note) VALUES ($1,$2,$3,$4,$5)',
        [existing.userId, id, -existing.bonusEarned, 'reversal', `Қайтарым #${id} — кэшбек кері алынды`]
      );
      await this.pool.query('UPDATE users SET bonus = GREATEST(0, bonus - $1), updated_at = NOW() WHERE id = $2', [existing.bonusEarned, existing.userId]);
      await this.pool.query('UPDATE orders SET cashback_credited = 0 WHERE id = $1', [id]);
    }
    await this.pool.query('INSERT INTO order_events (order_id, actor, event_type, note) VALUES ($1,$2,$3,$4)', [id, actor, 'refunded', reason ? `Қайтарым: ${reason}` : 'Төлем қайтарылды']);
    return { order: await this.getOrderById(id), alreadyRefunded: false };
  }
  async getUserCashback(userId) {
    const u = (await this.pool.query('SELECT bonus FROM users WHERE id=$1', [String(userId)])).rows[0];
    const ledger = (await this.pool.query('SELECT id, order_id AS "orderId", amount, entry_type AS "entryType", note, created_at AS "createdAt" FROM cashback_ledger WHERE user_id=$1 ORDER BY id DESC LIMIT 50', [String(userId)])).rows;
    return { balance: Number(u?.bonus || 0), ledger };
  }
  async exportBackupSnapshot() {
    const products = (await this.pool.query('SELECT * FROM products')).rows;
    const orders = (await this.pool.query('SELECT * FROM orders')).rows.map(({access_token,...r}) => r);
    const users = (await this.pool.query('SELECT id, phone, email, account_type, name, company_name, company_bin, bonus, created_at FROM users')).rows;
    return { exportedAt: nowIso(), mode: 'postgres', products, orders, users };
  }
  async getOrderById(id) {
    const { rows } = await this.pool.query('SELECT * FROM orders WHERE id = $1', [id]);
    return mapOrderRow(rows[0]);
  }

  async listOrders({ sellerId, statusIndex } = {}) {
    const conds = ['1=1'];
    const params = [];
    if (sellerId === 'ip' || sellerId === 'too') { params.push(sellerId); conds.push(`seller_id = $${params.length}`); }
    if (statusIndex !== undefined && statusIndex !== '' && statusIndex !== 'all') {
      params.push(Number(statusIndex));
      conds.push(`status_index = $${params.length}`);
    }
    const { rows } = await this.pool.query(`SELECT * FROM orders WHERE ${conds.join(' AND ')} ORDER BY created_at DESC LIMIT 200`, params);
    return rows.map(mapOrderRow);
  }

  async confirmOrderPayment(id, actor = 'seller') {
    const existing = await this.getOrderById(id);
    if (!existing) return null;
    if (existing.paymentStatus === 'paid') return { order: existing, alreadyPaid: true };
    const nextStatus = existing.statusIndex < 1 ? 1 : existing.statusIndex;
    const { rows } = await this.pool.query(
      `UPDATE orders SET payment_status='paid', status_index=$1, paid_at=NOW(), updated_at=NOW() WHERE id=$2 RETURNING *`,
      [nextStatus, id]
    );
    await this.pool.query(
      'INSERT INTO order_events (order_id, actor, event_type, note) VALUES ($1,$2,$3,$4)',
      [id, actor, 'payment_confirmed', 'Ақша түсті — тапсырыс жинауға жіберілді']
    );
    return { order: mapOrderRow(rows[0]), alreadyPaid: false };
  }

  async setOrderStatus(id, statusIndex, actor = 'seller', note = '') {
    const existing = await this.getOrderById(id);
    if (!existing) return null;
    const next = Number(statusIndex);
    if (!Number.isInteger(next) || next < -1 || next > 3) {
      const err = new Error('Қате статус мәні');
      err.status = 400;
      throw err;
    }
    if (existing.paymentStatus === 'awaiting_payment' && next >= 0) {
      const err = new Error('Төлем расталмаған! Алдымен «Ақша түсті» батырмасын басыңыз.');
      err.status = 409;
      throw err;
    }
    const { rows } = await this.pool.query('UPDATE orders SET status_index=$1, updated_at=NOW() WHERE id=$2 RETURNING *', [next, id]);
    await this.pool.query(
      'INSERT INTO order_events (order_id, actor, event_type, note) VALUES ($1,$2,$3,$4)',
      [id, actor, 'status_changed', note || `statusIndex → ${next}`]
    );
    return mapOrderRow(rows[0]);
  }

  async getOrderEvents(orderId) {
    const { rows } = await this.pool.query(
      'SELECT id, order_id AS "orderId", actor, event_type AS "eventType", note, created_at AS "createdAt" FROM order_events WHERE order_id=$1 ORDER BY id DESC',
      [orderId]
    );
    return rows;
  }

  async getFinanceSummary() {
    const all = await this.listOrders();
    const paid = all.filter(o => o.paymentStatus === 'paid');
    const awaiting = all.filter(o => o.paymentStatus === 'awaiting_payment');
    const sum = arr => arr.reduce((s, o) => s + o.total, 0);
    const paidIp = paid.filter(o => o.sellerId === 'ip');
    const paidToo = paid.filter(o => o.sellerId === 'too');
    const tooPaidTotal = sum(paidToo);
    return {
      totalOrders: all.length,
      paidCount: paid.length,
      awaitingCount: awaiting.length,
      paidRevenue: sum(paid),
      awaitingInvoiceTotal: sum(awaiting),
      ipRevenue: sum(paidIp),
      tooRevenue: tooPaidTotal,
      tooVat16: calcVat16(tooPaidTotal),
      awaitingVat16: calcVat16(sum(awaiting.filter(o => o.sellerId === 'too'))),
    };
  }

  async createOtp(phone, code) {
    const expiresAt = new Date(Date.now() + 5 * 60 * 1000).toISOString();
    await this.pool.query(
      `INSERT INTO otp_codes (phone, code_hash, expires_at, attempts)
       VALUES ($1,$2,$3,0)
       ON CONFLICT (phone) DO UPDATE SET code_hash=EXCLUDED.code_hash, expires_at=EXCLUDED.expires_at, attempts=0`,
      [phone, sha256(code), expiresAt]
    );
    return { expiresAt };
  }

  async verifyOtpAndLogin(identifier, code, profile = {}) {
    const idKey = String(identifier || '').trim().toLowerCase();
    const isEmail = idKey.includes('@');
    const lookupKey = isEmail ? idKey : identifier;
    const { rows } = await this.pool.query('SELECT * FROM otp_codes WHERE phone=$1', [lookupKey]);
    const row = rows[0];
    if (!row) throw Object.assign(new Error('Алдымен растау кодын сұратыңыз'), { status: 400 });
    if (new Date(row.expires_at).getTime() < Date.now()) throw Object.assign(new Error('Кодтың уақыты біткен'), { status: 400 });
    if (row.attempts >= 5) throw Object.assign(new Error('Тым көп қате әрекет'), { status: 429 });
    if (row.code_hash !== sha256(code)) {
      await this.pool.query('UPDATE otp_codes SET attempts = attempts + 1 WHERE phone=$1', [lookupKey]);
      throw Object.assign(new Error('Қате растау коды'), { status: 401 });
    }
    await this.pool.query('DELETE FROM otp_codes WHERE phone=$1', [lookupKey]);
    const emailVal = isEmail ? idKey : String(profile.email || '').trim().toLowerCase();
    const phoneKey = isEmail ? (profile.phone || `email:${idKey}`) : identifier;
    const accType = ['ip', 'too'].includes(profile.accountType) ? profile.accountType : (profile.accountType === 'company' ? 'too' : 'individual');
    let ures = isEmail
      ? await this.pool.query('SELECT * FROM users WHERE LOWER(email)=$1', [idKey])
      : await this.pool.query('SELECT * FROM users WHERE phone=$1', [identifier]);
    let user = ures.rows[0];
    if (!user && isEmail && profile.phone) {
      user = (await this.pool.query('SELECT * FROM users WHERE phone=$1', [profile.phone])).rows[0];
    }
    if (!user) {
      const uid = 'u_' + crypto.randomBytes(8).toString('hex');
      const ins = await this.pool.query(
        `INSERT INTO users (id, phone, email, account_type, name, company_name, company_bin, company_iban, company_contact)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
        [uid, phoneKey, emailVal || null, accType, profile.name || '', profile.companyName || '', profile.companyBin || '', profile.companyIban || '', profile.companyContact || (isEmail ? idKey : '')]
      );
      user = ins.rows[0];
    } else if (profile.accountType || profile.name || profile.companyName || profile.companyBin || emailVal) {
      const upd = await this.pool.query(
        `UPDATE users SET
           account_type=$1,
           email=COALESCE(NULLIF($2,''), email),
           name=COALESCE(NULLIF($3,''), name),
           company_name=COALESCE(NULLIF($4,''), company_name),
           company_bin=COALESCE(NULLIF($5,''), company_bin),
           company_iban=COALESCE(NULLIF($6,''), company_iban),
           company_contact=COALESCE(NULLIF($7,''), company_contact),
           updated_at=NOW()
         WHERE id=$8 RETURNING *`,
        [profile.accountType ? accType : user.account_type, emailVal || '', profile.name || '', profile.companyName || '', profile.companyBin || '', profile.companyIban || '', profile.companyContact || '', user.id]
      );
      user = upd.rows[0];
    }
    const sessionToken = crypto.randomBytes(24).toString('base64url');
    const sessExp = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
    await this.pool.query('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1,$2,$3)', [sha256(sessionToken), user.id, sessExp]);
    return { user: mapUserRow(user), sessionToken };
  }

  async setUserPassword(userId, newPassword) {
    if (!newPassword || String(newPassword).length < 4) {
      throw Object.assign(new Error('Құпиясөз кемі 4 таңба болуы тиіс'), { status: 400 });
    }
    const { rows } = await this.pool.query(
      'UPDATE users SET password_hash=$1, updated_at=NOW() WHERE id=$2 RETURNING *',
      [hashPassword(String(newPassword)), String(userId)]
    );
    return mapUserRow(rows[0]);
  }

  async loginUserWithPassword(identifier, password) {
    const clean = String(identifier || '').trim();
    const isEmail = clean.includes('@');
    const { rows } = isEmail
      ? await this.pool.query('SELECT * FROM users WHERE lower(email)=$1 OR phone=$2 LIMIT 1', [clean.toLowerCase(), 'email:' + clean.toLowerCase()])
      : await this.pool.query('SELECT * FROM users WHERE phone=$1 LIMIT 1', [clean]);
    const row = rows[0];
    if (!row || !row.password_hash || !verifyPassword(String(password || ''), row.password_hash)) {
      return null;
    }
    const sessionToken = crypto.randomBytes(24).toString('hex');
    const sessExp = new Date(Date.now() + 90 * 24 * 3600 * 1000).toISOString();
    await this.pool.query('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1,$2,$3)', [sha256(sessionToken), row.id, sessExp]);
    return { user: mapUserRow(row), sessionToken };
  }

  async registerUserWithPassword({ phone, name = '', password, profile = {} }) {
    const cleanPhone = String(phone || '').trim();
    if (!cleanPhone) throw Object.assign(new Error('Телефон нөмірі қажет'), { status: 400 });
    if (!password || String(password).length < 4) {
      throw Object.assign(new Error('Құпиясөз кемі 4 таңба болуы тиіс'), { status: 400 });
    }
    const cur = await this.pool.query('SELECT * FROM users WHERE phone=$1 LIMIT 1', [cleanPhone]);
    const existing = cur.rows[0];
    if (existing && existing.password_hash) {
      throw Object.assign(new Error('Бұл нөмір бұрын тіркелген. Құпиясөзбен кіріңіз'), { status: 409 });
    }
    const accType = ['individual', 'ip', 'too'].includes(profile.accountType) ? profile.accountType : 'individual';
    const pwHash = hashPassword(String(password));
    let user = existing;
    if (!user) {
      const uid = 'u_' + crypto.randomBytes(6).toString('hex');
      const ins = await this.pool.query(
        `INSERT INTO users (id, phone, email, account_type, name, company_name, company_bin, company_iban, company_contact, password_hash)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
        [uid, cleanPhone, profile.email || null, accType, String(name || profile.name || '').trim(), profile.companyName || '', profile.companyBin || '', profile.companyIban || '', profile.companyContact || '', pwHash]
      );
      user = ins.rows[0];
    } else {
      const upd = await this.pool.query(
        `UPDATE users SET password_hash=$1, account_type=$2, name=COALESCE(NULLIF($3,''), name), company_name=COALESCE(NULLIF($4,''), company_name), company_bin=COALESCE(NULLIF($5,''), company_bin), company_iban=COALESCE(NULLIF($6,''), company_iban), updated_at=NOW() WHERE id=$7 RETURNING *`,
        [pwHash, accType, String(name || profile.name || '').trim(), profile.companyName || '', profile.companyBin || '', profile.companyIban || '', user.id]
      );
      user = upd.rows[0];
    }
    const sessionToken = crypto.randomBytes(24).toString('hex');
    const sessExp = new Date(Date.now() + 90 * 24 * 3600 * 1000).toISOString();
    await this.pool.query('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1,$2,$3)', [sha256(sessionToken), user.id, sessExp]);
    return { user: mapUserRow(user), sessionToken };
  }

  async loginOrCreateUserByPhone(phone, { name = '', profile = {} } = {}) {
    const cleanPhone = String(phone || '').trim();
    if (!cleanPhone) return null;
    const cur = await this.pool.query('SELECT * FROM users WHERE phone=$1 LIMIT 1', [cleanPhone]);
    let user = cur.rows[0];
    const accType = ['individual', 'ip', 'too'].includes(profile.accountType) ? profile.accountType : (user?.account_type || 'individual');
    if (!user) {
      const uid = 'u_' + crypto.randomBytes(6).toString('hex');
      const ins = await this.pool.query(
        `INSERT INTO users (id, phone, email, account_type, name, company_name, company_bin, company_iban, company_contact)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
        [uid, cleanPhone, profile.email || null, accType, String(name || profile.name || '').trim(), profile.companyName || '', profile.companyBin || '', profile.companyIban || '', profile.companyContact || '']
      );
      user = ins.rows[0];
    } else if (name || profile.name || profile.companyName || profile.companyBin) {
      const upd = await this.pool.query(
        `UPDATE users SET account_type=$1, name=COALESCE(NULLIF($2,''), name), company_name=COALESCE(NULLIF($3,''), company_name), company_bin=COALESCE(NULLIF($4,''), company_bin), company_iban=COALESCE(NULLIF($5,''), company_iban), updated_at=NOW() WHERE id=$6 RETURNING *`,
        [accType, String(name || profile.name || '').trim(), profile.companyName || '', profile.companyBin || '', profile.companyIban || '', user.id]
      );
      user = upd.rows[0];
    }
    const sessionToken = crypto.randomBytes(24).toString('hex');
    const sessExp = new Date(Date.now() + 90 * 24 * 3600 * 1000).toISOString();
    await this.pool.query('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1,$2,$3)', [sha256(sessionToken), user.id, sessExp]);
    return { user: mapUserRow(user), sessionToken };
  }

  async getSessionUser(token) {
    if (!token) return null;
    const { rows } = await this.pool.query(
      'SELECT u.*, s.expires_at AS sess_exp FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=$1',
      [sha256(token)]
    );
    const row = rows[0];
    if (!row) return null;
    if (new Date(row.sess_exp).getTime() < Date.now()) {
      await this.pool.query('DELETE FROM sessions WHERE token_hash=$1', [sha256(token)]);
      return null;
    }
    return mapUserRow(row);
  }

  async updateUserProfile(userId, patch = {}) {
    const cur = (await this.pool.query('SELECT * FROM users WHERE id=$1', [userId])).rows[0];
    if (!cur) return null;
    const accType = ['individual', 'ip', 'too'].includes(patch.accountType) ? patch.accountType : (patch.accountType === 'company' ? 'too' : cur.account_type);
    const { rows } = await this.pool.query(
      `UPDATE users SET account_type=$1, name=$2, company_name=$3, company_bin=$4, company_iban=$5, company_contact=$6, updated_at=NOW() WHERE id=$7 RETURNING *`,
      [
        accType,
        patch.name !== undefined ? String(patch.name) : (cur.name || ''),
        patch.companyName !== undefined ? String(patch.companyName) : (cur.company_name || ''),
        patch.companyBin !== undefined ? String(patch.companyBin) : (cur.company_bin || ''),
        patch.companyIban !== undefined ? String(patch.companyIban) : (cur.company_iban || ''),
        patch.companyContact !== undefined ? String(patch.companyContact) : (cur.company_contact || ''),
        userId
      ]
    );
    return mapUserRow(rows[0]);
  }

  async deleteSession(token) {
    if (!token) return;
    await this.pool.query('DELETE FROM sessions WHERE token_hash=$1', [sha256(token)]);
  }

  async deleteBuyerAccount(userId) {
    if (!userId) return false;
    const id = String(userId);
    await this.pool.query('DELETE FROM sessions WHERE user_id=$1', [id]);
    await this.pool.query('DELETE FROM cashback_ledger WHERE user_id=$1', [id]);
    await this.pool.query('UPDATE orders SET user_id = NULL WHERE user_id=$1', [id]);
    const res = await this.pool.query('DELETE FROM users WHERE id=$1', [id]);
    return Number(res?.rowCount || 0) > 0;
  }

  async countSellerUsers() {
    const { rows } = await this.pool.query('SELECT COUNT(*)::int AS c FROM seller_users WHERE active = 1');
    return Number(rows[0]?.c || 0);
  }

  async ensureSellerAdmin(phone, password, name = 'Бас әкімші') {
    if (!phone || !password) return null;
    const cur = await this.pool.query('SELECT * FROM seller_users WHERE phone=$1', [phone]);
    if (cur.rows[0]) return mapSellerUserRow(cur.rows[0]);
    const id = 'su_' + crypto.randomBytes(6).toString('hex');
    const { rows } = await this.pool.query(
      `INSERT INTO seller_users (id, phone, name, role, password_hash, active)
       VALUES ($1,$2,$3,'admin',$4,1) RETURNING *`,
      [id, phone, name, hashPassword(password)]
    );
    return mapSellerUserRow(rows[0]);
  }

  async verifySellerLogin(phone, password) {
    const { rows } = await this.pool.query('SELECT * FROM seller_users WHERE phone=$1', [phone]);
    const row = rows[0];
    if (!row || !Number(row.active)) return null;
    if (!verifyPassword(password, row.password_hash)) return null;
    const sellerToken = crypto.randomBytes(28).toString('base64url');
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
    await this.pool.query(
      'INSERT INTO seller_sessions (token_hash, seller_user_id, expires_at) VALUES ($1,$2,$3)',
      [sha256(sellerToken), row.id, expiresAt]
    );
    return { sellerUser: mapSellerUserRow(row), sellerToken, expiresAt };
  }

  async getSellerSessionUser(token) {
    if (!token) return null;
    const { rows } = await this.pool.query(
      'SELECT u.*, s.expires_at AS sess_exp FROM seller_sessions s JOIN seller_users u ON u.id=s.seller_user_id WHERE s.token_hash=$1',
      [sha256(token)]
    );
    const row = rows[0];
    if (!row) return null;
    if (!Number(row.active) || new Date(row.sess_exp).getTime() < Date.now()) {
      await this.pool.query('DELETE FROM seller_sessions WHERE token_hash=$1', [sha256(token)]);
      return null;
    }
    return mapSellerUserRow(row);
  }

  async deleteSellerSession(token) {
    if (!token) return;
    await this.pool.query('DELETE FROM seller_sessions WHERE token_hash=$1', [sha256(token)]);
  }

  async listCustomers({ type = 'all', q = '', limit = 200 } = {}) {
    const { rows } = await this.pool.query('SELECT * FROM users ORDER BY updated_at DESC LIMIT 1000');
    const allRows = rows.map(mapUserRow);
    const normT = (at) => (at === 'company' ? 'too' : (['ip', 'too'].includes(at) ? at : 'individual'));
    const counts = { all: allRows.length, individual: 0, ip: 0, too: 0 };
    for (const u of allRows) counts[normT(u.accountType)] += 1;
    let filtered = allRows;
    if (['individual', 'ip', 'too'].includes(type)) {
      filtered = filtered.filter(u => normT(u.accountType) === type);
    }
    const qs = String(q || '').trim().toLowerCase();
    if (qs) {
      filtered = filtered.filter(u =>
        [u.name, u.companyName, u.companyBin, u.phone, u.email, u.companyContact]
          .some(v => String(v || '').toLowerCase().includes(qs))
      );
    }
    return { counts, customers: filtered.slice(0, Math.max(1, Math.min(500, Number(limit) || 200))) };
  }

  async listSellerUsers() {
    const { rows } = await this.pool.query('SELECT * FROM seller_users ORDER BY role ASC, created_at ASC');
    return rows.map(mapSellerUserRow);
  }

  async upsertSellerUser({ phone, name, role, password, active = true }) {
    const normRole = ['admin', 'manager', 'warehouse', 'courier'].includes(role) ? role : 'manager';
    const cur = (await this.pool.query('SELECT * FROM seller_users WHERE phone=$1', [phone])).rows[0];
    if (cur) {
      const nextHash = password ? hashPassword(password) : cur.password_hash;
      const nextActive = active ? 1 : 0;
      const { rows } = await this.pool.query(
        'UPDATE seller_users SET name=$1, role=$2, password_hash=$3, active=$4, updated_at=NOW() WHERE id=$5 RETURNING *',
        [name || cur.name || '', normRole, nextHash, nextActive, cur.id]
      );
      if (!nextActive) {
        await this.pool.query('DELETE FROM seller_sessions WHERE seller_user_id=$1', [cur.id]);
      }
      return mapSellerUserRow(rows[0]);
    }
    if (!password || String(password).length < 4) {
      throw Object.assign(new Error('Жаңа қызметкерге кемі 4 таңбалы PIN/құпиясөз қажет'), { status: 400 });
    }
    const id = 'su_' + crypto.randomBytes(6).toString('hex');
    const { rows } = await this.pool.query(
      'INSERT INTO seller_users (id, phone, name, role, password_hash, active) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *',
      [id, phone, name || '', normRole, hashPassword(password), active ? 1 : 0]
    );
    return mapSellerUserRow(rows[0]);
  }

  async removeSellerUser(phone) {
    const cur = (await this.pool.query('SELECT * FROM seller_users WHERE phone=$1', [phone])).rows[0];
    if (!cur) return null;
    if (cur.role === 'admin' && Number(cur.active)) {
      const admins = Number((await this.pool.query("SELECT COUNT(*)::int AS c FROM seller_users WHERE role='admin' AND active=1")).rows[0]?.c || 0);
      if (admins <= 1) {
        throw Object.assign(new Error('Соңғы белсенді әкімшіні өшіруге болмайды'), { status: 409 });
      }
    }
    await this.pool.query('DELETE FROM seller_sessions WHERE seller_user_id=$1', [cur.id]);
    await this.pool.query('DELETE FROM seller_users WHERE id=$1', [cur.id]);
    return mapSellerUserRow(cur);
  }

  async changeSellerPassword(sellerUserId, currentPassword, newPassword) {
    const cur = (await this.pool.query('SELECT * FROM seller_users WHERE id=$1', [sellerUserId])).rows[0];
    if (!cur) return null;
    if (!verifyPassword(currentPassword, cur.password_hash)) {
      throw Object.assign(new Error('Қазіргі құпиясөз қате'), { status: 401 });
    }
    if (!newPassword || String(newPassword).length < 4) {
      throw Object.assign(new Error('Жаңа құпиясөз кемі 4 таңба болуы тиіс'), { status: 400 });
    }
    const { rows } = await this.pool.query(
      'UPDATE seller_users SET password_hash=$1, updated_at=NOW() WHERE id=$2 RETURNING *',
      [hashPassword(newPassword), sellerUserId]
    );
    return mapSellerUserRow(rows[0]);
  }

  async recordSyncLog({ direction, status = 'ok', itemsTotal = 0, itemsOk = 0, itemsFailed = 0, summary = '' }) {
    const { rows } = await this.pool.query(
      'INSERT INTO sync_logs (direction, status, items_total, items_ok, items_failed, summary) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *',
      [String(direction || '1c_to_site'), String(status || 'ok'), Number(itemsTotal) || 0, Number(itemsOk) || 0, Number(itemsFailed) || 0, String(summary || '').slice(0, 500)]
    );
    return rows[0];
  }

  async getSyncStatus() {
    const productCount = Number((await this.pool.query('SELECT COUNT(*)::int AS c FROM products')).rows[0]?.c || 0);
    const missingPhotoCount = Number((await this.pool.query("SELECT COUNT(*)::int AS c FROM products WHERE image_url IS NULL OR image_url = ''")).rows[0]?.c || 0);
    const pendingOrderCount = Number((await this.pool.query("SELECT COUNT(*)::int AS c FROM orders WHERE onec_synced_at IS NULL AND payment_status != 'cancelled'")).rows[0]?.c || 0);
    const syncedOrderCount = Number((await this.pool.query('SELECT COUNT(*)::int AS c FROM orders WHERE onec_synced_at IS NOT NULL')).rows[0]?.c || 0);
    const { rows } = await this.pool.query('SELECT * FROM sync_logs ORDER BY id DESC LIMIT 15');
    const logs = rows.map(r => ({
      id: r.id,
      direction: r.direction,
      status: r.status,
      itemsTotal: Number(r.items_total),
      itemsOk: Number(r.items_ok),
      itemsFailed: Number(r.items_failed),
      summary: r.summary || '',
      createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
    }));
    return { productCount, missingPhotoCount, pendingOrderCount, syncedOrderCount, lastSync: logs[0] || null, logs };
  }

  async listPendingOneCOrders({ onlyPaid = false, sellerId, limit = 50 } = {}) {
    const conds = ["onec_synced_at IS NULL", "payment_status != 'cancelled'"];
    const params = [];
    if (onlyPaid) conds.push("payment_status = 'paid'");
    if (sellerId) { params.push(sellerId); conds.push(`seller_id = $${params.length}`); }
    params.push(Math.max(1, Math.min(200, Number(limit) || 50)));
    const { rows } = await this.pool.query(
      `SELECT * FROM orders WHERE ${conds.join(' AND ')} ORDER BY created_at ASC LIMIT $${params.length}`,
      params
    );
    return rows.map(mapOrderRow);
  }

  async ackOneCOrder(id, { ok = true, docNumber = '', docRef = '', error = '', actor = '1c_agent' } = {}) {
    const cur = (await this.pool.query('SELECT * FROM orders WHERE id=$1', [String(id)])).rows[0];
    if (!cur) return null;
    if (ok) {
      const refStr = String(docNumber || docRef || 'OK').slice(0, 120);
      await this.pool.query(
        'UPDATE orders SET onec_synced_at=NOW(), onec_doc_number=$1, onec_last_error=NULL, updated_at=NOW() WHERE id=$2',
        [refStr, String(id)]
      );
      await this.pool.query(
        'INSERT INTO order_events (order_id, actor, event_type, note) VALUES ($1,$2,$3,$4)',
        [String(id), actor, '1c_synced', `1С құжаты: ${refStr}`]
      );
    } else {
      const errStr = String(error || '1С белгісіз қатесі').slice(0, 300);
      await this.pool.query(
        'UPDATE orders SET onec_last_error=$1, updated_at=NOW() WHERE id=$2',
        [errStr, String(id)]
      );
      await this.pool.query(
        'INSERT INTO order_events (order_id, actor, event_type, note) VALUES ($1,$2,$3,$4)',
        [String(id), actor, '1c_error', errStr]
      );
    }
    return mapOrderRow((await this.pool.query('SELECT * FROM orders WHERE id=$1', [String(id)])).rows[0]);
  }

}

export async function createStore({ databaseUrl, sqlitePath }) {
  const store = databaseUrl ? new PostgresStore(databaseUrl) : new SqliteStore(sqlitePath || './data/zaurbek.sqlite');
  await store.init();
  await store.seedIfEmpty();
  return store;
}
