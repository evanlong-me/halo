CREATE TABLE IF NOT EXISTS halo_feedback (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_id TEXT NOT NULL UNIQUE,
  client_report_id TEXT NOT NULL UNIQUE,
  source TEXT NOT NULL DEFAULT 'user_manual',
  category TEXT NOT NULL DEFAULT 'other',
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  contact TEXT NOT NULL DEFAULT '',
  session_id TEXT,
  run_id TEXT,
  app_version TEXT NOT NULL DEFAULT '',
  app_build INTEGER,
  os_version TEXT NOT NULL DEFAULT '',
  control_model TEXT NOT NULL DEFAULT '',
  log_count INTEGER NOT NULL DEFAULT 0,
  r2_key TEXT,
  payload_json TEXT,
  status TEXT NOT NULL DEFAULT 'open',
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_halo_feedback_created_at
  ON halo_feedback(created_at DESC);

CREATE INDEX IF NOT EXISTS idx_halo_feedback_session_id
  ON halo_feedback(session_id);
