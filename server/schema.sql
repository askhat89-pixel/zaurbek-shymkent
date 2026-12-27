-- Zaurbek (Shymkent) — Production PostgreSQL / Supabase Schema
-- Compatible with ИП БАТЫРХАН (УСН) & ТОО «Electicity SHYM» (ҚҚС 16%, ЭСФ)

CREATE TABLE IF NOT EXISTS products (
  id TEXT PRIMARY KEY,
  seller_id TEXT NOT NULL CHECK (seller_id IN ('ip', 'too')),
  sku TEXT,
  category TEXT NOT NULL DEFAULT 'electro',
  title_kk TEXT NOT NULL,
  title_ru TEXT,
  price INTEGER NOT NULL CHECK (price >= 0),
  wholesale_price INTEGER,
  cost_price INTEGER NOT NULL DEFAULT 0,
  weight_kg REAL NOT NULL DEFAULT 0,
  volume_m3 REAL NOT NULL DEFAULT 0,
  heavy INTEGER NOT NULL DEFAULT 0,
  manufacturer TEXT,
  certificate TEXT,
  attrs_json TEXT,
  stock INTEGER NOT NULL DEFAULT 0,
  unit TEXT NOT NULL DEFAULT 'дана',
  image_url TEXT,
  source TEXT NOT NULL DEFAULT 'manual',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY,
  access_token TEXT NOT NULL,
  seller_id TEXT NOT NULL CHECK (seller_id IN ('ip', 'too')),
  status_index INTEGER NOT NULL DEFAULT 0, -- -1=awaiting_payment, 0=new, 1=packing, 2=courier, 3=delivered
  payment_status TEXT NOT NULL DEFAULT 'awaiting_payment' CHECK (payment_status IN ('awaiting_payment', 'paid', 'refunded', 'cancelled')),
  pay_method TEXT NOT NULL,                -- card, qr, installment, cod, invoice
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
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  paid_at TIMESTAMPTZ,
  onec_synced_at TIMESTAMPTZ,
  onec_doc_number TEXT,
  onec_last_error TEXT,
  idempotency_key TEXT UNIQUE,
  user_id TEXT,
  cashback_credited INTEGER NOT NULL DEFAULT 0,
  weight_kg REAL NOT NULL DEFAULT 0,
  volume_m3 REAL NOT NULL DEFAULT 0,
  delivery_mode TEXT DEFAULT 'light',
  refunded_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS order_events (
  id BIGSERIAL PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  actor TEXT NOT NULL,     -- buyer, seller, telegram, system
  event_type TEXT NOT NULL,
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  phone TEXT UNIQUE NOT NULL,
  email TEXT,
  password_hash TEXT,
  account_type TEXT NOT NULL DEFAULT 'individual' CHECK (account_type IN ('individual', 'ip', 'too', 'company')),
  name TEXT,
  company_name TEXT,
  company_bin TEXT,
  company_iban TEXT,
  company_contact TEXT,
  bonus INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS otp_codes (
  phone TEXT PRIMARY KEY,
  code_hash TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS seller_users (
  id TEXT PRIMARY KEY,
  phone TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT 'manager' CHECK (role IN ('admin', 'manager', 'warehouse', 'courier')),
  password_hash TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS seller_sessions (
  token_hash TEXT PRIMARY KEY,
  seller_user_id TEXT NOT NULL REFERENCES seller_users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_orders_seller_status ON orders(seller_id, status_index);
CREATE INDEX IF NOT EXISTS idx_orders_created ON orders(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_order_events_order ON order_events(order_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_products_seller ON products(seller_id, category);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE TABLE IF NOT EXISTS sync_logs (
  id BIGSERIAL PRIMARY KEY,
  direction TEXT NOT NULL, -- 1c_to_site, site_to_1c, csv_import, xml_import
  status TEXT NOT NULL DEFAULT 'ok', -- ok, partial, error
  items_total INTEGER NOT NULL DEFAULT 0,
  items_ok INTEGER NOT NULL DEFAULT 0,
  items_failed INTEGER NOT NULL DEFAULT 0,
  summary TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_seller_sessions_user ON seller_sessions(seller_user_id);
CREATE TABLE IF NOT EXISTS cashback_ledger (
  id BIGSERIAL PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  order_id TEXT NOT NULL,
  amount INTEGER NOT NULL,
  entry_type TEXT NOT NULL CHECK (entry_type IN ('earn', 'reversal', 'spend')),
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_sync_logs_created ON sync_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_cashback_user ON cashback_ledger(user_id, created_at DESC);

-- Note for Supabase: Enable RLS if exposing tables directly to the browser.
-- With server/server.js, keep DB access strictly server-side using DATABASE_URL.
