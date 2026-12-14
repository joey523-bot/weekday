import { setupEarnings } from './earnings.js';
import { setupLeave } from './leave.js';
import { normalizeClockout, clockoutFor, clockDate, clockTime, validTime, minute, validDate } from '../utils/clockout.js';
const days=['周一','周二','周三','周四','周五','周六','周日'];
export function setupClockout(root,{getState,save,sync}) {
 const card=document.createElement('button');card.type='button';card.className='home-moon';card.id='homeClockout';card.dataset.openDialog='clockoutDetail';const salary=root.querySelector('.salary-snapshot');const duo=document.createElement('div');duo.className='countdown-duo';salary.before(duo);duo.append(salary,card);
 const makeDialog=(id,title)=>{const el=document.createElement('dialog');el.id=id;el.className='lifestyle-dialog';el.setAttribute('aria-labelledby',id+'Title');el.innerHTML=`<header class="lifestyle-dialog-head"><h2 id="${id}Title">${title}</h2><button type="button" class="lifestyle-close" data-close-dialog aria-label="关闭">×</button></header><div class="lifestyle-dialog-body"></div>`;root.append(el);return el;};
 const detail=makeDialog('clockoutDetail','下班安排'),settings=makeDialog('clockoutSettings','上下班设置');
 const entry=document.createElement('button');entry.type='button';entry.className='settings-entry';entry.dataset.openDialog='clockoutSettings';entry.innerHTML='<span>上下班设置<small>排班、午休、打卡与下班提醒</small></span><span>›</span>';root.querySelector('[data-open-dialog=settingsSalary]').after(entry);
 const renderEarnings=setupEarnings(duo,getState,makeDialog);
 let selected=clockDate();
 const current=()=>normalizeClockout(getState().preferences.clockout);
 const leave=setupLeave({detail,makeDialog,current,commit,refresh(date){selected=date;renderDetail();}});
 const field=(label,name,value)=>`<label class="field"><span class="field__label">${label}</span><input class="input" name="${name}" type="time" value="${value}" required></label>`;
 const dayFields=(day,prefix)=>`<label class="field"><span class="field__label">安排</span><select class="select" name="${prefix}kind">${[['auto','按中国实际工作日'],['work','工作'],['overtime','加班（固定下班）'],['rest','休息']].map(([key,label])=>`<option value="${key}" ${day.kind===key?'selected':''}>${label}</option>`).join('')}</select></label>${field('计划上班',prefix+'start',day.start)}${field('可下班时间',prefix+'end',day.end)}`;
 const label=result=>({disabled:'设置上下班时间',missing:'还未记录上班',rest:'今天休息',leave:'全天休假',calendar_wait:'工作日日历待更新',invalid:result.message,due:'可以打卡下班了',countdown:`还有${Math.floor(result.remaining/60)}小时${result.remaining%60}分钟`})[result.status];
 let timer;
 function render(){
  if(!card.isConnected){clearTimeout(timer);return;}
  renderEarnings();
  const result=clockoutFor(getState().preferences.clockout);card.hidden=false;
  const running=result.status==='countdown';
  if(card.dataset.clockState!==(running?'running':'text')){
   card.dataset.clockState=running?'running':'text';
   card.innerHTML='<span class="clockout-heading">距离下班</span>'+(running?'<span class="clockout-digits" aria-hidden="true"><span data-digit></span><b>:</b><span data-digit></span><b>:</b><span data-digit></span></span>':'<span class="clockout-message"></span>')+'<span class="clockout-footer"></span>';
  }
  if(running){
   const total=Math.max(0,Math.ceil((Date.parse(result.dueAt)-Date.now())/1000));
   const values=[Math.floor(total/3600),Math.floor(total/60)%60,total%60].map(v=>String(v).padStart(2,'0'));
   card.querySelectorAll('[data-digit]').forEach((node,i)=>{if(node.textContent!==values[i]){node.textContent=values[i];}});
   card.setAttribute('aria-label',`距离下班${Math.floor(total/3600)}小时${Math.floor(total/60)%60}分钟，${result.time}可下班，查看安排`);
  }else{card.querySelector('.clockout-message').textContent=label(result);card.setAttribute('aria-label',label(result)+'，查看安排');}
  card.querySelector('.clockout-footer').textContent=result.time?result.time+' 可下班':result.status==='missing'?'记录上班时间 ›':result.status==='rest'?'好好休息':'查看安排 ›';
 }
 function tick(){clearTimeout(timer);if(!card.isConnected)return;if(document.visibilityState==='visible')render();timer=setTimeout(tick,1000-Date.now()%1000+10);}
 document.addEventListener('visibilitychange',()=>{if(card.isConnected&&document.visibilityState==='visible')tick();});tick();
 function renderSettings(){const c=current();settings.lastElementChild.innerHTML=`<form class="stack-form" data-clock-form="settings"><p class="form-note">时间以当前排班为准。时间均为北京时间。</p><label class="field">模式<select name="mode" class="select"><option value="flex" ${c.mode==='flex'?'selected':''}>弹性：晚到顺延，早到不提前</option><option value="fixed" ${c.mode==='fixed'?'selected':''}>固定：按预设时间</option></select></label><div class="split-grid">${field('午休开始','lunchStart',c.earnings.lunchStart)}${field('午休结束','lunchEnd',c.earnings.lunchEnd)}</div>
 <p class="form-note">无午休时将两个时间设为相同。</p>
 <label class="field">每日正常计薪时长（分钟）<input class="input" type="number" name="netMinutes" min="1" max="1439" placeholder="按每日排班扣除午休" value="${c.earnings.netMinutes||''}"></label>
 <p class="form-note">留空自动计算。固定加班日默认最多按 8 小时计薪。</p>
 <label class="settings-toggle"><input name="checkin" type="checkbox" ${c.earnings.checkin?'checked':''}> 上班打卡提醒</label>
 <p class="form-note">未打卡时通常 10:00 提醒一次。晚班或早上请假时，改为应上班一小时后检查。</p>
 <label class="settings-toggle"><input name="pushEnabled"  type="checkbox" ${c.pushEnabled?'checked':''}> 下班提醒</label><p class="form-note">需在提醒设置中开启设备通知；提醒按分钟检查，实际送达取决于设备与网络。</p>${days.map((name,i)=>`<details><summary>${name} · ${c.week[i].start}—${c.week[i].end}</summary>${dayFields(c.week[i],`w${i}-`)}</details>`).join('')}<p class="form-note">“按中国实际工作日”包含调休；自定工作/加班/休息优先。加班不叠加晚到时间。</p><button class="button button--primary" type="submit">保存设置</button><p role="status" data-clock-feedback></p></form>`;}
 function renderDetail(){const c=current(),result=clockoutFor(c,selected),index=(new Date(selected+'T12:00:00Z').getUTCDay()+6)%7,day=c.dates[selected]||c.week[index];detail.lastElementChild.innerHTML=`<label class="field">日期<input class="input" type="date" data-clock-date value="${selected}"></label><p>${label(result)}</p><p class="form-note">每天记录一次实际上班时间即可。保存打卡后自动开启倒计时。</p><p class="form-note">${result.time?`${result.time}可下班 · ${result.source}`:result.status==='leave'?'全天免打卡和下班提醒':'实际打卡后才计算倒计时'}</p><div class="button-row"><button type="button" class="button button--primary" data-clock-now ${selected!==clockDate()||c.records[selected]?'disabled':''}>${c.records[selected]?'已记录 '+c.records[selected]:'现在上班打卡'}</button><button type="button" class="button button--secondary" data-clock-week>本周安排</button></div><p class="form-note">实际上班：${c.records[selected]||'未记录'}</p><div data-leave-list></div><details data-clock-record><summary>补录 / 修改打卡时间</summary><form class="stack-form" data-clock-form="record">${field('今天已经打过卡？填实际时间','record',c.records[selected]||clockTime())}<button class="button button--secondary" type="submit">保存打卡</button><button type="button" class="button button--secondary" data-clock-clear>清除这天的打卡记录</button><p role="status" data-clock-feedback></p></form></details><details><summary>调整这一天</summary><form class="stack-form" data-clock-form="date">${dayFields(day,'d-')}<p class="form-note">仅此日期生效，下周恢复每周安排。手动下班时间优先。请假和收入请用「记录请假」调整。</p><button type="submit" class="button button--primary">保存当天安排</button><button type="button" class="button button--secondary" data-clock-restore>恢复每周安排</button><p role="status" data-clock-feedback></p></form></details><p class="form-note" data-clock-status></p>`;
 leave.list(selected);
 if(result.status==='leave')detail.querySelector('[data-clock-now]').disabled=true;
 }
 async function commit(c){
  // A later punch, shift or lunch change can invalidate an existing range.
  // Leave the saved record untouched and identify the conflicting date.
  const before=current();
  const changed = new Set([selected,...c.earnings.leave.filter(r=>r.mode!=='all').map(r=>r.from)]);
  for(const date of changed){
   const result=clockoutFor(c,date);
   if(result.status==='invalid' && clockoutFor(before,date).status!=='invalid'){
    throw Error(date+' · '+result.message);
   }
  }
  save(c);render();await sync();
 }
 const readDay=(data,prefix)=>{const start=data.get(prefix+'start'),end=data.get(prefix+'end');if(!validTime(start)||!validTime(end)||minute(end)<=minute(start))throw Error('下班时间必须晚于上班时间，首版仅支持同日。');return {kind:data.get(prefix+'kind'),start,end};};
 root.addEventListener('click',async e=>{const b=e.target.closest('button');if(!b)return;if(b.dataset.openDialog==='clockoutSettings')renderSettings();if(b.dataset.openDialog==='clockoutDetail'){selected=clockDate();renderDetail();}try{const c=current();if(b.hasAttribute('data-clock-week')){const now=new Date(clockDate()+'T12:00:00Z');now.setUTCDate(now.getUTCDate()-(now.getUTCDay()+6)%7);detail.lastElementChild.innerHTML='<h3>本周安排</h3>'+days.map((name,i)=>{const d=new Date(now);d.setUTCDate(d.getUTCDate()+i);const date=d.toISOString().slice(0,10),r=clockoutFor(c,date);return `<button type="button" class="settings-entry" data-clock-pick="${date}"><span>${date} ${name}<small>${r.status==='rest'?'休息':r.status==='leave'?'全天休假':!r.day?r.message:`${r.day.start}—${r.day.end}`} · ${c.dates[date]?'仅此日期':'每周安排'}</small></span><span>›</span></button>`;}).join('');return;}if(b.dataset.clockPick){selected=b.dataset.clockPick;renderDetail();return;}if(b.hasAttribute('data-clock-now')){if(selected!==clockDate()||c.records[selected]||clockoutFor(c,selected).status==='leave')return;const clicked=clockTime();b.disabled=true;c.enabled=true;c.records[selected]=clicked;await commit(c);renderDetail();detail.close();}if(b.hasAttribute('data-clock-clear')){delete c.records[selected];await commit(c);renderDetail();}if(b.hasAttribute('data-clock-restore')){delete c.dates[selected];await commit(c);renderDetail();}}catch(error){if(b.hasAttribute('data-clock-now'))b.disabled=false;const out=detail.querySelector('[data-clock-status]');if(out)out.textContent=error.message;}});
 root.addEventListener('change',e=>{if(e.target.hasAttribute('data-clock-date')&&validDate(e.target.value)){selected=e.target.value;renderDetail();}});
 root.addEventListener('submit',async e=>{const form=e.target;if(!form.dataset.clockForm)return;e.preventDefault();const data=new FormData(form),c=current();try{if(form.dataset.clockForm==='settings'){c.enabled=true;c.mode=data.get('mode');c.pushEnabled=data.has('pushEnabled');
 c.earnings.checkin=data.has('checkin');
 c.earnings.lunchStart=data.get('lunchStart');c.earnings.lunchEnd=data.get('lunchEnd');
 if(c.earnings.lunchEnd<c.earnings.lunchStart)throw Error('午休结束不能早于开始');
 c.earnings.netMinutes=Number(data.get('netMinutes'));
 c.week=days.map((_,i)=>readDay(data,`w${i}-`));}else if(form.dataset.clockForm==='record'){const value=data.get('record');if(selected>clockDate()||!validTime(value)||(selected===clockDate()&&value>clockTime()))throw Error('不能把未来时间记为实际打卡。');c.enabled=true;c.records[selected]=value;}else c.dates[selected]=readDay(data,'d-');await commit(c);if(form.dataset.clockForm==='record'){renderDetail();detail.close();}else if(form.dataset.clockForm!=='settings'){renderDetail();detail.querySelector('[data-clock-status]').textContent='已保存并同步';}else form.querySelector('[data-clock-feedback]').textContent='已保存并同步';}catch(error){form.querySelector('[data-clock-feedback]').textContent=error.message;}});
 return {render};
}
