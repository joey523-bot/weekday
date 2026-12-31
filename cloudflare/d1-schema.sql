CREATE TABLE IF NOT EXISTS salary_push_subscriptions (
  installation_id TEXT PRIMARY KEY,
  endpoint TEXT NOT NULL,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  salary_day INTEGER NOT NULL DEFAULT 15,
  lead_days INTEGER NOT NULL DEFAULT 0,
  reminder_hour INTEGER NOT NULL DEFAULT 9,
  timezone TEXT NOT NULL DEFAULT 'Asia/Shanghai',
  enabled INTEGER NOT NULL DEFAULT 1,
  permission TEXT NOT NULL DEFAULT 'default',
  app_name TEXT NOT NULL DEFAULT '星期',
  user_id TEXT NOT NULL DEFAULT '',
  user_agent TEXT NOT NULL DEFAULT '',
  last_sent_key TEXT NOT NULL DEFAULT '',
  last_sent_at TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_salary_push_enabled
  ON salary_push_subscriptions (enabled, reminder_hour);

CREATE INDEX IF NOT EXISTS idx_salary_push_user
  ON salary_push_subscriptions (user_id, installation_id);

CREATE TABLE IF NOT EXISTS reminder_push_rules (
  installation_id TEXT NOT NULL,
  reminder_id TEXT NOT NULL,
  title TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT '其他',
  reminder_date TEXT NOT NULL,
  lead_days INTEGER NOT NULL DEFAULT 0,
  reminder_hour INTEGER NOT NULL DEFAULT 9,
  enabled INTEGER NOT NULL DEFAULT 1,
  last_sent_key TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (installation_id, reminder_id)
);

CREATE INDEX IF NOT EXISTS idx_reminder_push_due
  ON reminder_push_rules (enabled, reminder_date, reminder_hour);

CREATE TABLE IF NOT EXISTS push_delivery_attempts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  installation_id TEXT NOT NULL,
  reminder_id TEXT NOT NULL DEFAULT '',
  event_type TEXT NOT NULL,
  cycle_key TEXT NOT NULL,
  status TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  attempted_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_push_delivery_attempts_recent
  ON push_delivery_attempts (installation_id, attempted_at DESC);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL COLLATE NOCASE UNIQUE,
  password_hash TEXT NOT NULL,
  password_salt TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS auth_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_auth_sessions_expiry ON auth_sessions (expires_at);

CREATE TABLE IF NOT EXISTS auth_rate_limits (
  key TEXT PRIMARY KEY,
  failures INTEGER NOT NULL DEFAULT 0,
  window_started_at TEXT NOT NULL,
  locked_until TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS account_sync (
  user_id TEXT PRIMARY KEY,
  snapshot_data TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS salary_daily_push_rules (
  installation_id TEXT PRIMARY KEY,
  enabled INTEGER NOT NULL DEFAULT 0,
  last_sent_key TEXT NOT NULL DEFAULT '',
  last_sent_at TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);

-- Additive, local candidate only. Apply before Pages/Worker release.
CREATE TABLE IF NOT EXISTS reminder_snoozes (
  user_id TEXT NOT NULL,
  reminder_id TEXT NOT NULL,
  token TEXT NOT NULL,
  mode TEXT NOT NULL CHECK(mode IN ('once', 'hourly')),
  next_at TEXT NOT NULL,
  until_at TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL,
  PRIMARY KEY(user_id, reminder_id)
);
CREATE TABLE IF NOT EXISTS reminder_snooze_deliveries (
  token TEXT NOT NULL,
  installation_id TEXT NOT NULL,
  occurrence TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'claimed',
  attempted_at TEXT NOT NULL,
  PRIMARY KEY(token, installation_id, occurrence)
);
CREATE INDEX IF NOT EXISTS idx_snooze_active ON reminder_snoozes(active, next_at);

CREATE TABLE IF NOT EXISTS cycle_suggestion_deliveries (
 id TEXT PRIMARY KEY,
 user_id TEXT NOT NULL,
 installation_id TEXT NOT NULL,
 anchor_tokens TEXT NOT NULL,
 status TEXT NOT NULL,
 attempted_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS cycle_suggestion_owner ON cycle_suggestion_deliveries(user_id, installation_id);
CREATE TABLE IF NOT EXISTS cycle_suggestion_seen (
 user_id TEXT NOT NULL,
 installation_id TEXT NOT NULL,
 event_token TEXT NOT NULL,
 delivery_id TEXT NOT NULL,
 PRIMARY KEY(user_id, installation_id, event_token)
);

-- Additive migration. Apply only with separately approved production release.
CREATE TABLE IF NOT EXISTS recurring_reminder_deliveries (
  user_id TEXT NOT NULL,
  series_id TEXT NOT NULL,
  scheduled_date TEXT NOT NULL,
  installation_id TEXT NOT NULL,
  reminder_id TEXT NOT NULL,
  status TEXT NOT NULL,
  attempted_at TEXT NOT NULL,
  PRIMARY KEY (user_id, series_id, scheduled_date, installation_id)
);
CREATE INDEX IF NOT EXISTS idx_recurring_reminder_delivery_recent
  ON recurring_reminder_deliveries (user_id, attempted_at DESC);

CREATE TABLE IF NOT EXISTS clockout_deliveries (
 user_id TEXT NOT NULL,
 installation_id TEXT NOT NULL,
 day TEXT NOT NULL,
 status TEXT NOT NULL,
 attempted_at TEXT NOT NULL,
 PRIMARY KEY(user_id, installation_id, day)
);

-- No business reminder or subscription changes. Only explicitly seeded, expiring, single-use diagnostic jobs.
CREATE TABLE IF NOT EXISTS push_diagnostic_runs (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  installation_id TEXT NOT NULL,
  reminder_id TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL,
  attempted_at TEXT NOT NULL DEFAULT '',
  results TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS password_recovery (
 id TEXT PRIMARY KEY, user_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
 code_hash TEXT NOT NULL, code_encrypted TEXT NOT NULL, created_at INTEGER NOT NULL,
 issued_at INTEGER, expires_at INTEGER, consumed_at INTEGER, redemption TEXT,
 issued_by TEXT
);
CREATE TABLE IF NOT EXISTS recovery_limits (
 key TEXT PRIMARY KEY, bucket INTEGER NOT NULL, count INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS admin_passkeys(id TEXT PRIMARY KEY,user_id TEXT NOT NULL,public_key TEXT NOT NULL,counter INTEGER NOT NULL,transports TEXT NOT NULL,created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS admin_challenges(id TEXT PRIMARY KEY,user_id TEXT NOT NULL,challenge TEXT NOT NULL,kind TEXT NOT NULL,expires_at INTEGER NOT NULL,session_id TEXT);
CREATE TABLE IF NOT EXISTS admin_emergency(user_id TEXT PRIMARY KEY,code_hash TEXT NOT NULL,created_at INTEGER NOT NULL,consumed_at INTEGER,redemption TEXT);

-- No subscription keys, message text, phone numbers or raw receipt tokens.
CREATE TABLE IF NOT EXISTS push_observations (
 id INTEGER PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 device TEXT NOT NULL, at INTEGER NOT NULL, state TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS push_state_time ON push_observations(user_id,device,at DESC,id DESC);
CREATE TABLE IF NOT EXISTS push_events (
 id INTEGER PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 device TEXT NOT NULL, message TEXT NOT NULL, kind TEXT NOT NULL,
 attempted INTEGER NOT NULL, snapshot TEXT NOT NULL, result TEXT NOT NULL,
 reason TEXT NOT NULL DEFAULT '', receipt_hash TEXT UNIQUE,
 accepted INTEGER, received INTEGER, reported INTEGER
);
CREATE INDEX IF NOT EXISTS push_events_time ON push_events(attempted);
CREATE INDEX IF NOT EXISTS push_events_device ON push_events(user_id,device,message);
CREATE UNIQUE INDEX IF NOT EXISTS push_skip_once ON push_events(user_id,device,message) WHERE result='skipped';
CREATE TABLE IF NOT EXISTS push_monitor_reads (
 admin TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, seen INTEGER NOT NULL
);
