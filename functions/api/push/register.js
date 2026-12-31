import { optional, observe } from '../../_utils/push-monitor.js';
import { accountNotificationPreferences } from "../../_utils/notification-sync.js";
import { badRequest, json } from "../../_utils/http.js";
import { normalizePushPayload } from "../../_utils/push.js";
import { requireSession } from "../../_utils/auth.js";

export async function onRequestPost(context) {
  const session = await requireSession(context);
  if (session.response) return session.response;
  if (!context.env.DB) {
    return badRequest("缺少 D1 绑定 DB", 503);
  }

  const body = await context.request.json().catch(() => null);
  if (!body) {
    return badRequest("请求体必须是合法 JSON");
  }

  const payload = normalizePushPayload(body);
  if (!payload.installationId) {
    return badRequest("缺少 installationId");
  }

  if (!payload.endpoint || !payload.p256dh || !payload.auth) {
    return badRequest("缺少完整的 push subscription");
  }

  // The account snapshot is authoritative; stale/old devices cannot restore local settings.
  const shared = await accountNotificationPreferences(context.env.DB, session.session.user_id);
  if (shared) {
    payload.reminderHour = shared.hour;
    payload.dailyCountdownEnabled = shared.dailyCountdownEnabled;
  }
  const now = new Date().toISOString();
  const userAgent = context.request.headers.get("user-agent") || "";

  const subscriptionStatement = context.env.DB.prepare(
    `
      INSERT INTO salary_push_subscriptions (
        installation_id,
        endpoint,
        p256dh,
        auth,
        salary_day,
        lead_days,
        reminder_hour,
        timezone,
        enabled,
        permission,
        app_name,
        user_agent,
        user_id,
        created_at,
        updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(installation_id) DO UPDATE SET
        endpoint = excluded.endpoint,
        p256dh = excluded.p256dh,
        auth = excluded.auth,
        salary_day = excluded.salary_day,
        lead_days = excluded.lead_days,
        reminder_hour = excluded.reminder_hour,
        timezone = excluded.timezone,
        enabled = 1,
        permission = excluded.permission,
        app_name = excluded.app_name,
        user_agent = excluded.user_agent,
        user_id = excluded.user_id,
        updated_at = excluded.updated_at
    `
  )
    .bind(
      payload.installationId,
      payload.endpoint,
      payload.p256dh,
      payload.auth,
      payload.salaryDay,
      payload.leadDays,
      payload.reminderHour,
      "Asia/Shanghai",
      payload.permission,
      payload.appName,
      userAgent,
      session.session.user_id,
      now,
      now
    );

  const statements = [subscriptionStatement];
  if (payload.dailyCountdownEnabled !== undefined) {
    statements.push(context.env.DB.prepare(`
      INSERT INTO salary_daily_push_rules (installation_id, enabled, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT(installation_id) DO UPDATE SET enabled = excluded.enabled, updated_at = excluded.updated_at
    `).bind(payload.installationId, payload.dailyCountdownEnabled ? 1 : 0, now));
  }
  await context.env.DB.batch(statements);
  await optional(() => observe(context.env.DB,session.session.user_id,payload.installationId,
    {app:'on',permission:['granted','denied','default'].includes(payload.permission) ? payload.permission : 'unknown',subscription:'active'}));

  return json({
    ok: true,
    installationId: payload.installationId,
    syncedAt: now
  });
}
