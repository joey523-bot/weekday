import { deliver, excluded } from './monitor.js';

import { clockoutFor, clockDate, timeText } from '../../../scripts/utils/clockout.js';
export const CLOCKOUT_SELECT = `SELECT user_id, revision, json_extract(snapshot_data,'$.preferences.clockout') AS clockout FROM account_sync`;
// Keep existing clock-out keys. Clock-ins use a separate key in the same
// TEXT column so the per-device claim cannot suppress that evening's reminder.
function attendanceForTick(record, now, includeUpcoming) {
  if (!record?.clockout) return null;
  let raw;
  try { raw=typeof record.clockout==='string'?JSON.parse(record.clockout):record.clockout; }
  catch { return null; }
  if (!raw || raw.enabled===false) return null;
  const date=clockDate(now);
  const result=clockoutFor(raw,date,now);
  const due = result.status === 'due' && now.getTime() - Date.parse(result.dueAt) < 3600000;
  const upcoming = includeUpcoming && result.status === 'countdown' && result.remaining === 1;
  if (raw.pushEnabled !== false && (due || upcoming)) {
    return {...result,date,key:date};
  }
  if (raw.earnings?.checkin===false || result.status!=='missing' || result.check==null) return null;
  const dueAt=date+'T'+timeText(result.check)+':00+08:00';
  const elapsed=now.getTime()-Date.parse(dueAt);
  if (elapsed<0 || elapsed>=60000) return null;
  return {date,dueAt,key:'checkin:'+date,checkin:true};
}

export function attendanceCandidate(record, now = new Date()) {
  return attendanceForTick(record, now, false);
}

export function clockoutCandidate(record,now=new Date()) {
  const result=attendanceCandidate(record,now);
  return result?.checkin?null:result;
}

export async function processClockoutAccount(record,env,now=new Date()) {
 const candidate = attendanceForTick(record, now, true);
 if (!candidate) return;
 if (candidate.status === 'countdown') {
   // Only this account waits. Reserve nothing until the updated plan is due.
   const delay = Date.parse(candidate.dueAt) - Date.now();
   if (delay > 0) await new Promise(resolve => setTimeout(resolve, delay));
   record = await env.DB.prepare(`${CLOCKOUT_SELECT} WHERE user_id=?`).bind(record.user_id).first();
   now = new Date();
   const current = clockoutCandidate(record, now);
   if (!current || current.dueAt !== candidate.dueAt) return;
 }
  await excluded(env,record.user_id,candidate.checkin?'checkin':'clockout',candidate.key);
 const devices=await env.DB.prepare(`SELECT * FROM salary_push_subscriptions WHERE user_id=? AND enabled=1 AND permission='granted'`).bind(record.user_id).all();
 for(const device of devices.results||[]) {
  const claim=await env.DB.prepare(`INSERT OR IGNORE INTO clockout_deliveries(user_id,installation_id,day,status,attempted_at)
   SELECT ?,?,?,'claimed',? WHERE EXISTS(SELECT 1 FROM account_sync WHERE user_id=? AND revision=?)`)
   .bind(record.user_id,device.installation_id,candidate.key,now.toISOString(),record.user_id,record.revision).run();
  if(claim.meta.changes!==1)continue;
  const [live,subscription]=await Promise.all([
   env.DB.prepare(`${CLOCKOUT_SELECT} WHERE user_id=?`).bind(record.user_id).first(),
   env.DB.prepare(`SELECT * FROM salary_push_subscriptions WHERE user_id=? AND installation_id=? AND enabled=1 AND permission='granted'`).bind(record.user_id,device.installation_id).first()]);
  const next=attendanceCandidate(live,now);
  if(!subscription||!next||next.key!==candidate.key||next.dueAt!==candidate.dueAt){await env.DB.prepare(`DELETE FROM clockout_deliveries WHERE user_id=? AND installation_id=? AND day=? AND status='claimed'`).bind(record.user_id,device.installation_id,candidate.key).run();continue;}
  let status='sent';try {await deliver(env,subscription,candidate.checkin?'checkin':'clockout',candidate.key,{endpoint:subscription.endpoint,keys:{p256dh:subscription.p256dh,auth:subscription.auth}},JSON.stringify(next.checkin ? {
    title:'今天打卡了吗？',body:'上班了记得打个卡，休假的话也告诉我一声吧～',
    tag:'checkin-'+next.date,url:env.APP_URL||'/'
  } : {title:'可以打卡下班了',body:`今天${next.time}可以打卡下班，记得完成公司考勤。`,tag:`clockout-${candidate.key}`,url:env.APP_URL||'/'}),{TTL:300});}
  catch(error){status='failed-or-unknown';if([404,410].includes(error.statusCode))await env.DB.prepare(`UPDATE salary_push_subscriptions SET enabled=0 WHERE user_id=? AND installation_id=?`).bind(record.user_id,device.installation_id).run();}
  await env.DB.prepare(`UPDATE clockout_deliveries SET status=? WHERE user_id=? AND installation_id=? AND day=?`).bind(status,record.user_id,device.installation_id,candidate.key).run();
 }
}
