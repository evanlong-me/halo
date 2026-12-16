CREATE TABLE IF NOT EXISTS promo_code_pool (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  stripe_promo_id TEXT NOT NULL UNIQUE,
  assigned_signup_id INTEGER UNIQUE,
  assigned_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_promo_code_pool_available
  ON promo_code_pool(assigned_signup_id, id)
  WHERE assigned_signup_id IS NULL;
