import {previewLeave, timeText, validDate, schedule} from '../utils/clockout.js';
import {durationText} from '../utils/earnings.js';


const kindName = r => r.kind==='paid'?'带薪休假':'事假';
function describe(r) {
  if (r.mode==='all') return r.from===r.to?'全天':r.from+' 至 '+r.to+' · 全天';
  return r.mode==='range'?r.start+'–'+r.end:'下班前 '+durationText(r.minutes);
}
function options(name,pairs,selected) {
  return `<div class="leave-options">${pairs.map(([key,label])=>
    `<label><input type="radio" name="${name}" value="${key}" ${key===selected?'checked':''}><span>${label}</span></label>`).join('')}</div>`;
}

export function setupLeave({detail,makeDialog,current,commit,refresh}) {
  const dialog=makeDialog('leaveDialog','记录请假');
  const content=dialog.lastElementChild;
  const confirm=makeDialog('leaveRevoke','撤销请假');
  let selected;
  function list(date) {
    selected=date;
    const c=current(), box=detail.querySelector('[data-leave-list]');
    const items=c.earnings.leave.filter(r=>r.from<=date&&r.to>=date);
    box.innerHTML=`<button type="button" data-add-leave class="button button--secondary">＋ 记录请假</button>
      ${items.map(r=>`<div class="leave-row">
        <span>${kindName(r)}<small>${describe(r)}</small></span>
        <button type="button" data-edit-leave="${r.id}">修改</button>
        <button type="button" data-revoke="${r.id}">撤销</button></div>`).join('')}`;
  }
  detail.addEventListener('click',e=>{
    const button=e.target.closest('button');
    if(!button)return;
    if(button.hasAttribute('data-add-leave'))return open();
    const id=button.dataset.editLeave||button.dataset.revoke;
    if(!id)return;
    const r=current().earnings.leave.find(x=>x.id===id);
    if(!r){list(selected);return;}
    if(button.dataset.editLeave)return open(r);
    const area=confirm.lastElementChild;
    area.innerHTML=`<p>${kindName(r)} · ${describe(r)}</p>
      <p>${r.from!==r.to?'将撤销整段多日请假。':''}收入和下班安排会重新计算。</p>
      <div class="button-row"><button class="button button--secondary" data-close-dialog>保留</button>
      <button class="button button--primary" data-confirm-revoke>确认撤销</button></div><p role="status"></p>`;
    const remove=area.querySelector('[data-confirm-revoke]');
    remove.onclick=async()=>{
      const c=current();
      remove.disabled=true;
      try{
        checkCurrent(c,r);
        c.earnings.leave=c.earnings.leave.filter(x=>x.id!==id);
        await commit(c);
        confirm.close();refresh(selected);
      }catch(err){area.querySelector('[role=status]').textContent=err.message;remove.disabled=false;}
    };
    confirm.showModal();
  });
  function checkCurrent(c,original) {
    if(original && JSON.stringify(c.earnings.leave.find(r=>r.id===original.id))!==JSON.stringify(original))
      throw Error('这条记录已经变化，请关闭后重新查看。');
  }
  function open(original) {
    const id=original?.id||crypto.randomUUID();
    const r=original||{kind:'paid',mode:'end',from:selected,to:selected,minutes:120};
    dialog.querySelector('h2').textContent=original?'修改请假':'记录请假';
    const time=(name,label,value)=>`<label class="field">${label}<input class="input" type="time" name="${name}" value="${value}"></label>`;
    const multi=r.from!==r.to;
    content.innerHTML=`<form class="stack-form leave-form" novalidate>
      ${options('span',[['one','单日'],['many','连续多日']],multi?'many':'one')}
      <div class="leave-dates">
       <label class="field"><span data-from-label>日期</span><input class="input" type="date" name="from" value="${r.from}"></label>
       <label class="field" data-to>结束日期<input class="input" type="date" name="to" value="${r.to}"></label>
      </div>
      <p class="form-note" data-schedule></p>
      <fieldset><legend>假期类型</legend>${options('kind',[['paid','带薪休假'],['unpaid','事假']],r.kind)}</fieldset>
      <fieldset data-when><legend>请假时间</legend>${options('mode',[['all','全天'],['range','指定时段'],['end','下班前']],r.mode)}</fieldset>
      <div class="leave-inputs" data-range>${time('start','开始时间',r.start||'09:00')}${time('end','结束时间',r.end||'10:00')}</div>
      <div class="leave-inputs" data-duration>
       <label class="field">提前几小时<input class="input" name="hours" type="number" min="0" max="23" value="${Math.floor((r.minutes||120)/60)}"></label>
       <label class="field">分钟<input class="input" name="minutes" type="number" min="0" max="59" value="${(r.minutes||120)%60}"></label>
      </div>
      <p class="form-note" data-hint></p>
      <section class="leave-summary" aria-live="polite"></section>
      <p role="alert" class="leave-error"></p>
      <button class="button button--primary" type="submit">${original?'保存修改':'保存请假'}</button>
    </form>`;
    const form=content.firstElementChild;
    const get=s=>form.querySelector(s), error=get('[role=alert]'), summary=get('.leave-summary'),save=get('[type=submit]');
    let saving=false;
    function preview() {
      const c=current(), data=new FormData(form);
      const many=data.get('span')==='many', mode=many?'all':data.get('mode');
      const from=data.get('from'),to=many?data.get('to'):from;
      get('[data-from-label]').textContent=many?'开始日期':'日期';
      get('[data-to]').hidden=!many;
      get('[data-when]').hidden=many;
      get('[data-range]').hidden=mode!=='range';
      get('[data-duration]').hidden=mode!=='end';
      get('[data-hint]').textContent=many?'按全天登记，自动跳过休息日。修改或撤销将应用于整段日期。':
        {all:'全天休假，无需打卡。',range:'保留指定时间，自动扣除午休。',end:'从当天应下班时间倒推，午休不计入假期。'}[mode];
      get('[data-schedule]').textContent='';
      error.textContent='';summary.replaceChildren();summary.hidden=true;save.disabled=true;
      try {
        if(!validDate(from)||!validDate(to)||from>to)throw Error('请选择有效的起止日期');
        const {working,day}=schedule(c,from);
        get('[data-schedule]').textContent=many?'按个人排班和工作日日历计算':working?
          `计划 ${day.start}–${day.end}　午休 ${c.earnings.lunchStart}–${c.earnings.lunchEnd}`:'当天休息';
        const rule={id,from,to,mode,kind:data.get('kind')};
        if(mode==='range') Object.assign(rule,{start:data.get('start'),end:data.get('end')});
        if(mode==='end'){
          for(const key of ['hours','minutes'])if(!data.get(key)||!form.elements[key].validity.valid)throw Error('请输入有效时长，分钟为 0 至 59');
          rule.minutes=Number(data.get('hours'))*60+Number(data.get('minutes'));
        }
        checkCurrent(c,original);
        const result=previewLeave(c,rule);
        const {plan,part}=result.days[0];
        const departure=plan.departure===null?'全天休假，无需打卡':timeText(plan.departure)+' 可下班';
        const reminder=plan.allDay?'当天免提醒':!c.pushEnabled?'下班提醒已关闭':
          !plan.record?'打卡后启用下班提醒':'下班提醒 '+timeText(plan.departure);
        summary.innerHTML=many?`<b>共请假 ${result.days.length} 个工作日</b>
          <p>跳过 ${result.skipped} 个休息日 · ${rule.kind==='paid'?'带薪时段照常累计':'请假日不计薪'} · 免打卡</p>
          <details><summary>查看计入日期</summary>${result.days.map(x=>x.date).join('、')}</details>`:
          `<b>${departure}</b>
          <p>本次请假　${timeText(part.a)}–${timeText(part.b)} · ${durationText(part.duration)}</p>
          <p>当日计薪　${durationText(plan.paid)} · ${rule.kind==='paid'?'带薪时段照常累计':'事假期间暂停'}</p>
          <p>${reminder}${plan.estimated?'，按计划暂估':''}</p>
          ${(plan.override||plan.day.kind==='overtime')&&!plan.allDay?'<p>已保留手动指定或固定加班的下班时间。</p>':''}`;
        summary.hidden=false;save.disabled=saving;
        return {...c,earnings:result.earnings};
      }catch(err){error.textContent=err.message;}
    }
    form.oninput=e=>{
      if(e.target.name==='from'&&form.elements.to.value<e.target.value)form.elements.to.value=e.target.value;
      preview();
    };
    form.onsubmit=async e=>{
      e.preventDefault();
      if(saving)return;
      const c=preview();if(!c)return;
      saving=true;save.disabled=true;
      try {
        await commit(c);
        const first=c.earnings.leave.find(x=>x.id===id).from;
        dialog.close();refresh(first);
      }catch(err){error.textContent=err.message;saving=false;save.disabled=false;}
    };
    preview();dialog.showModal();
  }
  return {list};
}
