export const dayMs = 86400000;
export const chinaDay = ms => new Date(ms + 8 * 3600000).toISOString().slice(0, 10);
export const retentionStart = ms => Date.parse(chinaDay(ms) + 'T00:00:00+08:00') - 29 * dayMs;
export const unknown = { app:'unknown', permission:'unknown', subscription:'unknown' };

export async function digest(value) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2,'0')).join('');
}

// Device observations and account rules are independent timelines. Empty device = account.
export async function observe(db, owner, device, state, at = Date.now()) {
  if (!owner) return;
  const data = JSON.stringify(state);
  // At most one identical observation per day, but preserve all state transitions.
  await db.prepare(`INSERT INTO push_observations(user_id,device,at,state)
    SELECT ?,?,?,? WHERE ? IS NOT (SELECT state FROM push_observations
    WHERE user_id=? AND device=? AND at>=? ORDER BY at DESC,id DESC LIMIT 1)`)
    .bind(owner,device,at,data,data,owner,device,at-dayMs).run();
}

export async function lastState(db, owner, device) {
  const row = await db.prepare(`SELECT state,at FROM push_observations
    WHERE user_id=? AND device=? ORDER BY at DESC,id DESC LIMIT 1`).bind(owner,device).first();
  return row?.state ? { ...JSON.parse(row.state), at:row.at } : null;
}

// Never place alerting or diagnostics on the notification/account write success path.
export async function optional(job) {
  try { return await job(); } catch { console.warn('Push monitoring unavailable'); }
}

export function observeRules(db, owner, snapshot) {
  const clock = snapshot.preferences?.clockout;
  const toggle = value => typeof value === 'boolean' ? value : undefined;
  const flags = {
    daily:toggle(snapshot.salary?.notification?.dailyCountdownEnabled),
    cycle:toggle(snapshot.preferences?.cycle?.pushEnabled),
    checkin:clock && clock.enabled !== false && clock.earnings?.checkin !== false,
    clockout:clock && clock.enabled !== false && clock.pushEnabled !== false
  };
  const items = (snapshot.reminders || []).filter(r => !r.completed && r.repeat?.status !== 'history');
  flags.reminders = items.filter(r => r.notificationEnabled).length;
  flags.disabled = items.length - flags.reminders;
  return observe(db,owner,'',flags);
}

export async function purge(db, now = Date.now()) {
  const start = retentionStart(now);
  await db.prepare('DELETE FROM push_events WHERE attempted < ?').bind(start).run();
  // Retain one last known state per installation at the boundary, never backfill an earlier date.
  await db.prepare(`DELETE FROM push_observations WHERE at < ? AND id NOT IN
    (SELECT id FROM (SELECT id, row_number() OVER
    (PARTITION BY user_id,device ORDER BY at DESC,id DESC) rn FROM push_observations WHERE at < ?) WHERE rn=1)`)
    .bind(start,start).run();
}
