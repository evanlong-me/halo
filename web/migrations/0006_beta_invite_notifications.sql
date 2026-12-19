CREATE TABLE IF NOT EXISTS beta_invite_notifications (
  member_id INTEGER PRIMARY KEY,
  email TEXT NOT NULL,
  version TEXT NOT NULL,
  sent_at INTEGER NOT NULL,
  message_id TEXT,
  FOREIGN KEY (member_id) REFERENCES waitlist_signups(id)
);

CREATE INDEX IF NOT EXISTS idx_beta_invite_notifications_sent_at
  ON beta_invite_notifications(sent_at DESC);
