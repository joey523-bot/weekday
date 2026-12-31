import webpush from 'web-push';
import {digest, lastState, observe, optional, unknown} from '../../../functions/_utils/push-monitor.js';

export function blocked(state) {
  if (state.app === 'off') return '设备通知已关';
  if (state.permission === 'denied') return '系统权限已关';
  if (state.subscription === 'expired') return '订阅失效';
  if (state.permission === 'unsupported') return '设备不支持';
  if (state.subscription === 'none') return '无有效订阅';
  return '';
}

async function begin(db, device, kind, key, state, skip) {
  const owner = device.user_id, id = device.installation_id;
  const message = (await digest(JSON.stringify([owner,kind,key]))).slice(0,24);
  const token = skip ? null : crypto.randomUUID();
  const hash = token ? await digest(token) : null;
  const stamp = Date.now();
  const result = await db.prepare(`INSERT OR IGNORE INTO push_events
    (user_id,device,message,kind,attempted,snapshot,result,reason,receipt_hash)
    SELECT ?,?,?,?,?,?,?,?,? WHERE ?=0 OR NOT EXISTS
    (SELECT 1 FROM push_events WHERE user_id=? AND device=? AND message=?) RETURNING id`)
    .bind(owner,id,message,kind,stamp,JSON.stringify(state),skip?'skipped':'pending',skip,hash,
      skip ? 1 : 0,owner,id,message).first();
  if (token && result?.id) return {token,id:result.id};
}

export async function skipDevice(env, device, kind, key, reason) {
  if (!device.user_id) return;
  await optional(async () => {
    const state = await lastState(env.DB,device.user_id,device.installation_id) || unknown;
    await begin(env.DB,device,kind,key,state,blocked(state) || reason);
  });
}

// Account jobs normally select only eligible installations. Observe the excluded
// ones only once a rule is actually due, never by projecting future schedules.
export async function excluded(env, owner, kind, key) {
  await optional(async () => {
    const rows = await env.DB.prepare(`SELECT json_group_array(installation_id) AS ids FROM (
      SELECT installation_id FROM salary_push_subscriptions WHERE user_id=? AND (enabled=0 OR permission!='granted')
      UNION SELECT DISTINCT device FROM push_observations o WHERE user_id=? AND device!=''
        AND NOT EXISTS (SELECT 1 FROM salary_push_subscriptions s WHERE s.installation_id=o.device)
    )`).bind(owner,owner).first();
    for (const id of JSON.parse(rows?.ids || '[]'))
      await skipDevice(env,{user_id:owner,installation_id:id},kind,key,'无可用订阅');
  });
}

export async function deliver(env, device, kind, key, subscription, payload, options) {
  const db = env.DB;
  const attempt = device.user_id && await optional(async () => {
    const prior = await lastState(db,device.user_id,device.installation_id);
    const state = prior || {app:'on',permission:device.permission || 'unknown',subscription:'active'};
    if (!prior) {
      state.at = Date.now();
      await observe(db,device.user_id,device.installation_id,
        {app:state.app,permission:state.permission,subscription:state.subscription},state.at);
    }
    return begin(db,device,kind,key,state,'');
  });
  // Monitoring failures must not cause a retry or suppress an existing notification.
  const body = attempt ? JSON.stringify({...JSON.parse(payload),receipt:attempt.token}) : payload;
  async function finish(result,reason,accepted=null) {
    if (attempt) await optional(() => db.prepare(`UPDATE push_events SET result=?,reason=?,accepted=? WHERE id=?`)
      .bind(result,reason,accepted,attempt.id).run());
  }
  try {
    const response = await webpush.sendNotification(subscription,body,options);
    await finish('accepted','',Date.now());
    return response;
  } catch (error) {
    const status = Number(error?.statusCode);
    const expired = [404,410].includes(status);
    const service = !status || status >= 500 || status === 429;
    await finish(service ? 'service' : 'failed', expired ? '订阅失效' :
      !status ? '推送服务未响应，结果未知' : '推送服务返回 '+status);
    if (expired && device.user_id) await optional(() => observe(db,device.user_id,device.installation_id,
      {app:'on',permission:device.permission || 'unknown',subscription:'expired'}));
    throw error;
  }
}
