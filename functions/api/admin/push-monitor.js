import {admin,reply,sameOrigin} from '../../_utils/recovery.js';
import {chinaDay,retentionStart} from '../../_utils/push-monitor.js';
import {report} from '../../_utils/push-report.js';

export async function onRequestGet(c) {
  const access = await admin(c);
  if (access.response) return access.response;
  const params = new URL(c.request.url).searchParams;
  const now = Date.now(), date = params.get('date') || chinaDay(now);
  const from = Date.parse(date+'T00:00:00+08:00');
  if (!Number.isFinite(from) || from < retentionStart(now) || from > now || date !== chinaDay(from))
    return reply({error:'仅可查看最近 30 天'},400);
  return reply(await report(c.env.DB,access.session.user_id,date,params.has('badge'),now));
}

export async function onRequestPost(c) {
  if (!sameOrigin(c)) return reply({},403);
  const access = await admin(c);
  if (access.response) return access.response;
  const now = Date.now();
  const data = await report(c.env.DB,access.session.user_id,chinaDay(now),false,now);
  await c.env.DB.prepare(`INSERT INTO push_monitor_reads(admin,seen) VALUES(?,?)
    ON CONFLICT(admin) DO UPDATE SET seen=max(seen,excluded.seen)`).bind(access.session.user_id,now).run();
  return reply({...data,unread:false});
}
