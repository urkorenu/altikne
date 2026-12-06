// Postgres schema (idempotent; executed once per cold start).
export const SCHEMA_SQL = `
-- Serialise concurrent cold starts (released automatically at the end of this batch).
SELECT pg_advisory_xact_lock(727001);

-- Postgres schema for Altikne (Neon). Idempotent: safe to run on every cold start.

CREATE TABLE IF NOT EXISTS products (
  gtin14 TEXT PRIMARY KEY,
  barcode TEXT NOT NULL,
  name TEXT NOT NULL,
  manufacturer TEXT,
  quantity TEXT,
  unit TEXT,
  source TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_products_barcode ON products(barcode);

CREATE TABLE IF NOT EXISTS chains (
  slug TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  name_he TEXT NOT NULL,
  product_count INTEGER NOT NULL DEFAULT 0,
  last_ingested_at TEXT
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  google_sub TEXT NOT NULL UNIQUE,
  email TEXT NOT NULL,
  name TEXT NOT NULL,
  avatar_url TEXT,
  trial_ends_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);

CREATE TABLE IF NOT EXISTS households (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS household_members (
  household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'owner',
  joined_at TEXT NOT NULL,
  PRIMARY KEY (household_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_household_members_user ON household_members(user_id);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  user_agent TEXT
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS oauth_states (
  state TEXT PRIMARY KEY,
  code_verifier TEXT NOT NULL,
  redirect_to TEXT NOT NULL DEFAULT '/',
  expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS subscriptions (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL DEFAULT 'lemonsqueezy',
  external_subscription_id TEXT UNIQUE,
  external_customer_id TEXT,
  variant_id TEXT,
  status TEXT NOT NULL,
  renews_at TEXT,
  ends_at TEXT,
  customer_portal_url TEXT,
  update_payment_url TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS webhook_events (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  event_name TEXT NOT NULL,
  received_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS user_products (
  household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  gtin14 TEXT NOT NULL,
  barcode TEXT NOT NULL,
  name TEXT NOT NULL,
  manufacturer TEXT,
  quantity TEXT,
  unit TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (household_id, gtin14)
);
CREATE INDEX IF NOT EXISTS idx_user_products_barcode ON user_products(household_id, barcode);

CREATE TABLE IF NOT EXISTS household_invites (
  code TEXT PRIMARY KEY,
  household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  created_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_household_invites_hh ON household_invites(household_id);

CREATE TABLE IF NOT EXISTS api_tokens (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  prefix TEXT NOT NULL,
  name TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  last_used_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_api_tokens_user ON api_tokens(user_id);

CREATE TABLE IF NOT EXISTS oauth_clients (
  client_id TEXT PRIMARY KEY,
  client_name TEXT NOT NULL,
  redirect_uris TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS oauth_auth_codes (
  code_hash TEXT PRIMARY KEY,
  client_id TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  redirect_uri TEXT NOT NULL,
  code_challenge TEXT NOT NULL,
  scope TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS oauth_access_tokens (
  token_hash TEXT PRIMARY KEY,
  refresh_token_hash TEXT UNIQUE,
  client_id TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  scope TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_oauth_tokens_user ON oauth_access_tokens(user_id);

CREATE TABLE IF NOT EXISTS inventory_items (
  household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  gtin14 TEXT NOT NULL,
  barcode TEXT NOT NULL,
  quantity DOUBLE PRECISION NOT NULL DEFAULT 0,
  min_quantity DOUBLE PRECISION NOT NULL DEFAULT 1,
  location TEXT NOT NULL DEFAULT 'מזווה',
  expiry_date TEXT,
  notes TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (household_id, gtin14)
);
CREATE INDEX IF NOT EXISTS idx_inventory_household_barcode ON inventory_items(household_id, barcode);
CREATE INDEX IF NOT EXISTS idx_inventory_household_updated ON inventory_items(household_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS scan_events (
  id BIGSERIAL PRIMARY KEY,
  household_id TEXT REFERENCES households(id) ON DELETE CASCADE,
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  gtin14 TEXT,
  barcode TEXT NOT NULL,
  delta DOUBLE PRECISION NOT NULL,
  engine TEXT,
  ms INTEGER,
  ts TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_scan_events_household_ts ON scan_events(household_id, ts DESC);
`;
