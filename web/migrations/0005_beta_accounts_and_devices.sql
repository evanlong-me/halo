ALTER TABLE waitlist_signups ADD COLUMN beta_override INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS device_bindings (
  member_id INTEGER PRIMARY KEY,
  device_fingerprint_hash TEXT NOT NULL,
  device_name TEXT NOT NULL,
  os_version TEXT NOT NULL DEFAULT '',
  arch TEXT NOT NULL DEFAULT 'arm64',
  app_version TEXT NOT NULL DEFAULT '',
  session_token_hash TEXT NOT NULL UNIQUE,
  bound_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  revoked INTEGER NOT NULL DEFAULT 0,
  FOREIGN KEY (member_id) REFERENCES waitlist_signups(id)
);

CREATE INDEX IF NOT EXISTS idx_device_bindings_fingerprint
  ON device_bindings(device_fingerprint_hash);

CREATE INDEX IF NOT EXISTS idx_device_bindings_session
  ON device_bindings(session_token_hash);

CREATE TABLE IF NOT EXISTS beta_download_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  member_id INTEGER NOT NULL,
  version TEXT NOT NULL,
  artifact_key TEXT NOT NULL,
  route TEXT NOT NULL,
  country TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_beta_download_logs_member
  ON beta_download_logs(member_id, created_at);
