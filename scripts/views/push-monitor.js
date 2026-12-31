import {getInstallationId, supportsPushNotifications} from '../services/push.js';
import {escapeHtml as esc} from '../utils/format.js';

const endpoint = '/api/admin/push-monitor';
const kinds = {salary:'发薪提醒',salary_daily:'工资倒计时',reminder:'事项提醒',repeat:'循环事项',
  cycle:'周期建议',snooze:'稍后提醒',checkin:'上班打卡',clockout:'下班打卡',diagnostic:'定向测试'};
const labels = {on:'开',off:'关',granted:'已允许',denied:'已拒绝',default:'未授权',unsupported:'不支持',
  active:'有效',none:'无',expired:'失效'};
const filters = [
  ['全部用户',() => true],['存在异常',u => u.alerts.length],['已收到推送',u => u.count],
  ['已关闭推送',u => u.status === '全部关闭'],['无推送记录',u => !u.messages.length]
];
const stamp = ms => ms ? new Date(ms+28800000).toISOString().slice(5,19).replace('T',' ') : '未知';
const flag = v => v === true ? '开' : v === false ? '关' : '未知';
const switches = s => `应用 ${labels[s.app] || '未知'} · 权限 ${labels[s.permission] || '未知'} · 订阅 ${labels[s.subscription] || '未知'}`;

export async function reportDevice() {
  const supported = supportsPushNotifications();
  const registration = supported && await navigator.serviceWorker.getRegistration();
  const subscribed = registration ? Boolean(await registration.pushManager.getSubscription()) : null;
  await fetch('/api/push/state',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({installationId:getInstallationId(),permission:supported ? Notification.permission : 'unsupported',subscribed})});
}

function renderMessage(m) {
  return `<article><b>${esc(kinds[m.kind] || '推送')} · #${esc(m.id.slice(0,10))}</b>
    ${m.received ? `<span>${m.counted ? '首次接收' : '已计入其他日期'} ${stamp(m.received)}</span>` : ''}
    ${m.attempts.map(a => `<p>${esc(a.device)} · ${esc(a.status)} ${a.received ? stamp(a.received) : esc(a.reason)}
      <small>推送时　${esc(switches(a.state))}${a.state.at ? ' · 状态记录于 '+stamp(a.state.at) : ''}</small></p>`).join('')}</article>`;
}

function renderUser(u,today) {
  const r = u.rules;
  const received = u.messages.filter(m => m.counted), other = u.messages.filter(m => !m.counted);
  return `<details class="pm-user"><summary>
    <span>${esc(u.phone)}<small>用户 ${esc(u.id)}</small></span>
    <span>${esc(u.status)}<small>${u.devices.length} 台设备</small></span>
    <strong>${u.messages.length ? '收到 '+u.count+' 条' : '无推送记录'}</strong>
    ${u.alerts.length ? `<em>${u.alerts.map(esc).join('　')}</em>` : ''}
    </summary><section>
    <h3>${today ? '最新已知状态' : '当日结束时已知状态'}</h3>
    ${u.devices.map(d => `<p>${esc(d.device)} · ${stamp(d.at)}<small>${esc(switches(d))}</small></p>`).join('') || '<p>未收到设备状态</p>'}
    ${r ? `<small>倒计时 ${flag(r.daily)} · 周期建议 ${flag(r.cycle)} · 上班 ${flag(r.checkin)} · 下班 ${flag(r.clockout)}<br>事项提醒　开 ${r.reminders} · 关 ${r.disabled}</small>` : ''}
    <h3>当天收到 · ${u.count}</h3>${received.map(renderMessage).join('') || '<p>暂无设备回执确认的新消息</p>'}
    ${other.length ? `<details><summary>其他记录及原因 · ${other.length}</summary>${other.map(renderMessage).join('')}</details>` : ''}
    </section></details>`;
}

export function setupPushMonitor(root) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'settings-entry';
  button.id = 'pushMonitorEntry';
  button.innerHTML = '<span>推送监控<small>查看设备回执和异常</small></span><span aria-hidden="true">›</span>';
  const dialog = document.createElement('dialog');
  dialog.id = 'pushMonitor';
  dialog.className = 'lifestyle-dialog';
  dialog.setAttribute('aria-labelledby','pmTitle');
  dialog.innerHTML = `<header class="lifestyle-dialog-head"><h2 id="pmTitle">推送监控</h2>
    <button type="button" class="lifestyle-close" data-close-dialog aria-label="关闭">×</button></header>
    <div class="lifestyle-dialog-body"><div class="pm-controls">
    <input aria-label="查询日期" type="date"><button type="button" data-refresh>刷新</button></div>
    <p class="form-note">北京时间 · 最近 30 天。按第一台设备的接收时间计数，回执不代表用户已读。</p>
    <div class="pm-filters">${filters.map(([label],i) => `<button type="button" data-filter="${i}">${label}</button>`).join('')}</div>
    <p role="status"></p><div class="pm-list"></div></div>`;
  const date = dialog.querySelector('input'), list = dialog.querySelector('.pm-list');
  const note = dialog.querySelector('[role=status]');
  let data, filter = 0, request = 0, authorized = false;
  function badge(value) {
    for (const el of [button,...root.querySelectorAll('[data-tab-button][data-switch-view=settings],.desktop-nav [data-switch-view=settings]')])
      el.classList.toggle('pm-unread',Boolean(value));
  }
  function render() {
    if (!data) return;
    const shown = data.users.filter(filters[filter][1]);
    dialog.querySelectorAll('[data-filter]').forEach((el,i) => el.setAttribute('aria-pressed',String(filter===i)));
    note.textContent = `${shown.length} 位用户 · ${shown.filter(u => u.alerts.length).length} 位存在异常`;
    list.innerHTML = shown.map(u => renderUser(u,data.date===data.today)).join('') || '<p>没有符合条件的用户</p>';
  }
  async function load(mode) {
    const serial = ++request, summary = mode === 'badge';
    if (!summary) {
      data = null;
      note.textContent = '正在查询…';
      list.replaceChildren();
    }
    try {
      const url = endpoint+(summary ? '?badge=1' : mode==='open' ? '' : '?date='+encodeURIComponent(date.value));
      const response = await fetch(url,{method:mode==='open' ? 'POST' : 'GET',cache:'no-store'});
      if (serial !== request) return;
      if ([401,403].includes(response.status)) {
        authorized = false;
        badge(false);
        button.remove();
        dialog.close();
        dialog.remove();
        return;
      }
      if (!response.ok) throw Error();
      const result = await response.json();
      if (serial !== request || typeof result.unread !== 'boolean') return;
      if (!button.isConnected) {
        root.querySelector('.settings-entry-group').append(button);
        root.append(dialog);
      }
      authorized = true;
      badge(result.unread);
      if (summary) return;
      data = result;
      date.min = data.earliest;
      date.max = data.today;
      date.value = data.date;
      render();
    } catch {
      if (serial === request && !summary) note.textContent = '查询失败，请刷新重试';
    }
  }
  button.onclick = () => {
    filter = 0;
    dialog.showModal();
    load('open');
  };
  dialog.onclose = () => { request++; data=null; list.replaceChildren(); };
  dialog.querySelector('[data-refresh]').onclick = () => load('date');
  date.onchange = () => load('date');
  dialog.querySelectorAll('[data-filter]').forEach((el,i) => el.onclick = () => {filter=i;render();});
  const refresh = () => { if (!dialog.open && document.visibilityState==='visible') load('badge'); };
  document.addEventListener('visibilitychange',refresh);
  window.addEventListener('online',refresh);
  setInterval(() => { if (authorized) refresh(); },60000);
  load('badge');
}
