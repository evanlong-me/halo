CREATE TABLE IF NOT EXISTS waitlist_signups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE,
  auth_token TEXT NOT NULL UNIQUE,
  unsubscribe_token TEXT NOT NULL UNIQUE,
  locale TEXT NOT NULL DEFAULT 'zh' CHECK (locale IN ('zh', 'en')),
  workflow TEXT NOT NULL DEFAULT 'general' CHECK (workflow IN ('general', 'dev', 'research', 'automation', 'design')),
  preferred_provider TEXT NOT NULL DEFAULT 'any',
  active INTEGER NOT NULL DEFAULT 1,
  verified_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_waitlist_auth_token
  ON waitlist_signups(auth_token);

CREATE INDEX IF NOT EXISTS idx_waitlist_unsubscribe_token
  ON waitlist_signups(unsubscribe_token);

CREATE INDEX IF NOT EXISTS idx_waitlist_active
  ON waitlist_signups(active) WHERE active = 1;

CREATE TABLE IF NOT EXISTS email_verifications (
  email TEXT PRIMARY KEY,
  code_hash TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER NOT NULL,
  cooldown_until INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
