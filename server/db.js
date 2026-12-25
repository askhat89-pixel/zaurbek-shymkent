import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function sha256(str) {
  return crypto.createHash('sha256').update(String(str)).digest('hex');
}

function mapUserRow(r) {
  if (!r) return null;
  return {
    id: r.id,
    phone: r.phone,
    accountType: r.account_type || 'individual',
    name: r.name || '',
    companyName: r.company_name || '',
    companyBin: r.company_bin || '',
    companyIban: r.company_iban || '',
    companyContact: r.company_contact || '',
    bonus: Number(r.bonus || 0),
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
      INSERT INTO products (id, seller_id, sku, category, title_kk, title_ru, price, wholesale_price, stock, unit, image_url, source, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        seller_id=excluded.seller_id, sku=excluded.sku, category=excluded.category,
        title_kk=excluded.title_kk, title_ru=excluded.title_ru, price=excluded.price,
        wholesale_price=excluded.wholesale_price, stock=excluded.stock, unit=excluded.unit,
        image_url=COALESCE(NULLIF(excluded.image_url, ''), products.image_url),
        source=excluded.source, updated_at=excluded.updated_at
    `).run(
      String(p.id), p.sellerId === 'too' ? 'too' : 'ip', p.sku || '', p.category || 'electro',
      p.titleKk || p.title || 'Тауар', p.titleRu || p.titleKk || p.title || '',
      Math.max(0, Math.round(Number(p.price) || 0)),
      p.wholesalePrice != null ? Math.max(0, Math.round(Number(p.wholesalePrice) || 0)) : null,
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
        created_at, paid_at, updated_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    `).run(
      o.id, o.accessToken, o.sellerId, o.statusIndex, o.paymentStatus, o.payMethod, o.payLabel,
      o.deliveryType, o.districtId, o.address, o.phone, o.buyer,
      o.companyBin, o.companyName, o.companyIban, o.companyContact,
      JSON.stringify(o.items), o.itemsText, o.subtotal, o.wholesaleDiscount, o.discount, o.deliveryFee,
      o.total, o.vat16, o.bonusEarned, now, o.paymentStatus === 'paid' ? now : null, now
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
    this.db.prepare(`
      INSERT INTO otp_codes (phone, code_hash, expires_at, attempts)
      VALUES (?, ?, ?, 0)
      ON CONFLICT(phone) DO UPDATE SET code_hash=excluded.code_hash, expires_at=excluded.expires_at, attempts=0
    `).run(phone, sha256(code), expiresAt);
    return { expiresAt };
  }

  async verifyOtpAndLogin(phone, code, profile = {}) {
    const row = this.db.prepare('SELECT * FROM otp_codes WHERE phone = ?').get(phone);
    if (!row) {
      throw Object.assign(new Error('Алдымен SMS-код сұратыңыз'), { status: 400 });
    }
    if (new Date(row.expires_at).getTime() < Date.now()) {
      throw Object.assign(new Error('Кодтың уақыты біткен. Қайта сұратыңыз'), { status: 400 });
    }
    if (row.attempts >= 5) {
      throw Object.assign(new Error('Тым көп қате әрекет. Жаңа код сұратыңыз'), { status: 429 });
    }
    if (row.code_hash !== sha256(code)) {
      this.db.prepare('UPDATE otp_codes SET attempts = attempts + 1 WHERE phone = ?').run(phone);
      throw Object.assign(new Error('Қате SMS-код'), { status: 401 });
    }
    this.db.prepare('DELETE FROM otp_codes WHERE phone = ?').run(phone);

    const now = nowIso();
    let user = this.db.prepare('SELECT * FROM users WHERE phone = ?').get(phone);
    const accType = ['ip', 'too'].includes(profile.accountType) ? profile.accountType : (profile.accountType === 'company' ? 'too' : 'individual');
    if (!user) {
      const uid = 'u_' + crypto.randomBytes(8).toString('hex');
      this.db.prepare(`
        INSERT INTO users (id, phone, account_type, name, company_name, company_bin, company_iban, company_contact, bonus, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
      `).run(
        uid, phone, accType,
        profile.name || '', profile.companyName || '', profile.companyBin || '',
        profile.companyIban || '', profile.companyContact || '', now, now
      );
      user = this.db.prepare('SELECT * FROM users WHERE id = ?').get(uid);
    } else if (profile.accountType || profile.name || profile.companyName || profile.companyBin) {
      this.db.prepare(`
        UPDATE users SET
          account_type = ?,
          name = COALESCE(NULLIF(?, ''), name),
          company_name = COALESCE(NULLIF(?, ''), company_name),
          company_bin = COALESCE(NULLIF(?, ''), company_bin),
          company_iban = COALESCE(NULLIF(?, ''), company_iban),
          company_contact = COALESCE(NULLIF(?, ''), company_contact),
          updated_at = ?
        WHERE id = ?
      `).run(
        profile.accountType ? accType : user.account_type,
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

  async verifyOtpAndLogin(phone, code, profile = {}) {
    const { rows } = await this.pool.query('SELECT * FROM otp_codes WHERE phone=$1', [phone]);
    const row = rows[0];
    if (!row) throw Object.assign(new Error('Алдымен SMS-код сұратыңыз'), { status: 400 });
    if (new Date(row.expires_at).getTime() < Date.now()) throw Object.assign(new Error('Кодтың уақыты біткен'), { status: 400 });
    if (row.attempts >= 5) throw Object.assign(new Error('Тым көп қате әрекет'), { status: 429 });
    if (row.code_hash !== sha256(code)) {
      await this.pool.query('UPDATE otp_codes SET attempts = attempts + 1 WHERE phone=$1', [phone]);
      throw Object.assign(new Error('Қате SMS-код'), { status: 401 });
    }
    await this.pool.query('DELETE FROM otp_codes WHERE phone=$1', [phone]);
    const accType = ['ip', 'too'].includes(profile.accountType) ? profile.accountType : (profile.accountType === 'company' ? 'too' : 'individual');
    let ures = await this.pool.query('SELECT * FROM users WHERE phone=$1', [phone]);
    let user = ures.rows[0];
    if (!user) {
      const uid = 'u_' + crypto.randomBytes(8).toString('hex');
      const ins = await this.pool.query(
        `INSERT INTO users (id, phone, account_type, name, company_name, company_bin, company_iban, company_contact)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
        [uid, phone, accType, profile.name || '', profile.companyName || '', profile.companyBin || '', profile.companyIban || '', profile.companyContact || '']
      );
      user = ins.rows[0];
    } else if (profile.accountType || profile.name || profile.companyName || profile.companyBin) {
      const upd = await this.pool.query(
        `UPDATE users SET
           account_type=$1,
           name=COALESCE(NULLIF($2,''), name),
           company_name=COALESCE(NULLIF($3,''), company_name),
           company_bin=COALESCE(NULLIF($4,''), company_bin),
           company_iban=COALESCE(NULLIF($5,''), company_iban),
           company_contact=COALESCE(NULLIF($6,''), company_contact),
           updated_at=NOW()
         WHERE id=$7 RETURNING *`,
        [profile.accountType ? accType : user.account_type, profile.name || '', profile.companyName || '', profile.companyBin || '', profile.companyIban || '', profile.companyContact || '', user.id]
      );
      user = upd.rows[0];
    }
    const sessionToken = crypto.randomBytes(24).toString('base64url');
    const sessExp = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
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

}

export async function createStore({ databaseUrl, sqlitePath }) {
  const store = databaseUrl ? new PostgresStore(databaseUrl) : new SqliteStore(sqlitePath || './data/zaurbek.sqlite');
  await store.init();
  await store.seedIfEmpty();
  return store;
}
