import { optional, observe } from '../../_utils/push-monitor.js';
import { badRequest, json } from "../../_utils/http.js";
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

  const installationId = String(body.installationId || "").trim();
  const endpoint = String(body.endpoint || "").trim();

  if (!installationId && !endpoint) {
    return badRequest("缺少 installationId 或 endpoint");
  }

  const now = new Date().toISOString();
  if (installationId) {
    await context.env.DB.prepare(
      `
        UPDATE salary_push_subscriptions
        SET enabled = 0, updated_at = ?
        WHERE installation_id = ? AND user_id = ?
      `
    )
      .bind(now, installationId, session.session.user_id)
      .run();
  } else {
    await context.env.DB.prepare(
      `
        UPDATE salary_push_subscriptions
        SET enabled = 0, updated_at = ?
        WHERE endpoint = ? AND user_id = ?
      `
    )
      .bind(now, endpoint, session.session.user_id)
      .run();
  }

  await optional(async () => {
    const owner = session.session.user_id;
    const row = await context.env.DB.prepare(`SELECT installation_id,permission FROM salary_push_subscriptions
      WHERE user_id=? AND ${installationId ? 'installation_id' : 'endpoint'}=? AND enabled=0`)
      .bind(owner,installationId || endpoint).first();
    if (row) await observe(context.env.DB,owner,row.installation_id,{app:'off',permission:['denied','default','granted'].includes(row.permission) ? row.permission : 'unknown',subscription:'none'});
  });
  return json({
    ok: true,
    disabledAt: now
  });
}
