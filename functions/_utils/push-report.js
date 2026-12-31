import {chinaDay, dayMs, retentionStart} from './push-monitor.js';

export function statusOf(devices) {
  const count = devices.length;
  const off = devices.filter(d => d.app === 'off' || d.permission === 'denied').length;
  const on = devices.filter(d => d.app === 'on' && d.permission === 'granted' && d.subscription === 'active').length;
  if (!count) return '状态未知';
  if (off === count) return '全部关闭';
  if (on === count) return '全部开启';
  if (off && on) return '部分关闭';
  return '状态未知';
}

// Fold attempts per installation, independent of account-level deduplication.
// A newer acceptance clears provider errors but cannot prove device receipt.
export function incidents(events, until) {
  let failure, missing = 0, gap;
  for (const e of events) {
    if (e.attempted > until || e.result === 'skipped') continue;
    if (e.received && e.received <= until) {
      missing = 0;
      gap = null;
      failure = null;
    } else if (e.accepted && e.accepted <= until) {
      failure = null;
      const due = e.accepted + 1800000;
      if (due <= until && ++missing === 3) gap = {since:due,label:'连续 3 次未确认收到'};
    } else if (['failed','service'].includes(e.result) && failure?.type !== e.result) {
      failure = {type:e.result,since:e.attempted,label:e.result === 'service' ? '推送服务异常' : '发送失败'};
    }
  }
  return [failure,gap].filter(Boolean);
}

function by(rows, field) {
  const groups = new Map();
  for (const row of rows) {
    if (!groups.has(row[field])) groups.set(row[field],[]);
    groups.get(row[field]).push(row);
  }
  return groups;
}

function delivery(e, device) {
  const status = e.received ? '已收到' : e.result === 'skipped' ? '未发送' :
    e.result === 'failed' || (e.result === 'service' && e.reason.includes('返回')) ? '发送失败' : '未确认收到';
  return {device,status,received:e.received,state:JSON.parse(e.snapshot),
    reason:e.received ? '' : e.reason || (e.accepted ? '已受理，未收到设备回执' : '受理结果未知')};
}

export async function report(db, admin, date, badgeOnly, now = Date.now()) {
  const from = Date.parse(date+'T00:00:00+08:00'), until = Math.min(now,from+dayMs-1);
  const start = retentionStart(now);
  const base = 'SELECT user_id,device,attempted,accepted,received,result';
  const [read, events] = await Promise.all([
    db.prepare('SELECT seen FROM push_monitor_reads WHERE admin=?').bind(admin).first(),
    db.prepare(base + (badgeOnly ? '' : ',message,kind,reason,snapshot') +
      ' FROM push_events WHERE attempted>=? AND attempted<=? ORDER BY attempted,id').bind(start,now).all()
  ]);
  const grouped = by(events.results,'user_id');
  const unread = [...grouped.values()].some(rows =>
    [...by(rows,'device').values()].some(list => incidents(list,now).some(i => i.since > (read?.seen || 0))));
  const today = chinaDay(now);
  if (badgeOnly) return {unread,today};
  const [accounts, history] = await Promise.all([
    db.prepare(`SELECT id,CASE WHEN length(username)=11 AND username NOT GLOB '*[^0-9]*'
      THEN substr(username,1,3)||'****'||substr(username,8) ELSE '未绑定手机号' END AS phone
      FROM users WHERE created_at <= ? ORDER BY id`).bind(new Date(until).toISOString()).all(),
    db.prepare(`SELECT user_id,device,state,at FROM (
      SELECT *,row_number() OVER (PARTITION BY user_id,device ORDER BY at DESC,id DESC) rn
      FROM push_observations WHERE at<=?) WHERE rn=1 ORDER BY device`).bind(until).all()
  ]);
  const states = by(history.results,'user_id');
  const users = accounts.results.map(account => {
    const rows = grouped.get(account.id) || [];
    const observed = states.get(account.id) || [];
    const devices = [], alerts = [], messages = [];
    const label = id => '设备 '+id.slice(-8);
    let rules;
    for (const row of observed) {
      if (row.device) devices.push({device:label(row.device),...JSON.parse(row.state),at:row.at});
      else rules = JSON.parse(row.state);
    }
    for (const [id,list] of by(rows,'device')) {
      for (const incident of incidents(list,until)) alerts.push(label(id)+' · '+incident.label);
    }
    for (const [id, attempts] of by(rows,'message')) {
      const first = attempts.reduce((ms,e) => Math.min(ms,e.received || Infinity),Infinity);
      const counted = first >= from && first <= until;
      // Retain a device's own date even when another device received it a day earlier.
      if (!counted && !attempts.some(e => (e.received || e.attempted) >= from && (e.received || e.attempted) <= until)) continue;
      messages.push({id,kind:attempts[0].kind,received:Number.isFinite(first) ? first : null,counted,
        attempts:attempts.map(e => delivery(e,label(e.device)))});
    }
    messages.sort((a,b) => Number(b.counted)-Number(a.counted) || b.received-a.received);
    return {id:account.id,phone:account.phone,status:statusOf(devices),rules,devices,alerts,messages,
      count:messages.filter(m => m.counted).length};
  });
  users.sort((a,b) => b.alerts.length-a.alerts.length || b.count-a.count);
  return {today,date,earliest:chinaDay(start),users,unread};
}
