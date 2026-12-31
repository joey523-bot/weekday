import { requireSession } from '../../_utils/auth.js';
import { sameOrigin, reply } from '../../_utils/recovery.js';
import { observe, lastState } from '../../_utils/push-monitor.js';

export async function onRequestPost(c) {
  if (!sameOrigin(c)) return reply({},403);
  const session = await requireSession(c);
  if (session.response) return session.response;
  const data = await c.request.json().catch(() => null);
  const id = data?.installationId;
  if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/i.test(id) ||
    !['granted','denied','default','unsupported'].includes(data.permission) ||
    ![true,false,null].includes(data.subscribed)) return reply({},400);
  const owner = session.session.user_id, db = c.env.DB;
  const sub = await db.prepare('SELECT enabled FROM salary_push_subscriptions WHERE user_id=? AND installation_id=?')
    .bind(owner,id).first();
  const prior = await lastState(db,owner,id);
  const app = sub?.enabled ? 'on' : prior?.app || 'unknown';
  const subscription = data.subscribed === null ? prior?.subscription || 'unknown' :
    sub?.enabled && data.subscribed ? 'active' :
    prior?.subscription === 'expired' ? 'expired' : data.subscribed === false ? 'none' : 'unknown';
  await observe(db,owner,id,{app,permission:data.permission,subscription});
  return reply({ok:true});
}
