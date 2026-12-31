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

-- Record what the server knows at migration time, never backdate a receipt or
-- treat a disabled legacy endpoint as proof that the user turned it off.
INSERT INTO push_observations(user_id,device,at,state)
SELECT s.user_id,s.installation_id,CAST(strftime('%s','now') AS INTEGER)*1000,
  json_object('app',CASE WHEN s.enabled=1 THEN 'on' ELSE 'unknown' END,
    'permission',CASE WHEN s.permission IN ('granted','denied','default') THEN s.permission ELSE 'unknown' END,
    'subscription',CASE WHEN s.enabled=1 THEN 'active' ELSE 'unknown' END)
FROM salary_push_subscriptions s JOIN users u ON u.id=s.user_id
WHERE NOT EXISTS (SELECT 1 FROM push_observations o WHERE o.user_id=s.user_id AND o.device=s.installation_id);
