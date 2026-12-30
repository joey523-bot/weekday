import {clockDate, timeText} from '../utils/clockout.js';
import {monthPlan,incomeAt,durationText,money,percent} from '../utils/earnings.js';


const eyeIcon = '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round"><path d="M2 12Q12 -3 22 12Q12 27 2 12Z"/><circle cx="12" cy="12" r="3"/><path class="eye-slash" d="M3 3L21 21"/></svg>';

function tile(period) {
  return `<button class="income-cell income-${period}" type="button" data-period="${period}">
    <span>${period==='today'?'今日':'本月'}已赚</span>
    <strong></strong><span class="income-progress"><span><i></i></span><small></small></span>
  </button>`;
}

export function setupEarnings(duo, getState, makeDialog) {
  const detail=makeDialog('incomeDetail','收入明细');
  duo.classList.add('with-income');
  duo.insertAdjacentHTML('beforeend',tile('today')+tile('month')+
    `<button type="button" class="income-eye" aria-label="显示收入金额">${eyeIcon}</button>`);
  const eye=duo.querySelector('.income-eye');
  const cells=[...duo.querySelectorAll('[data-period]')];
  const body=detail.lastElementChild;
  let visible=false, needsSalary=false, cached, lastClock, lastSalary, lastDate, active;
  const masked=(value,precision=2)=>visible?money(value,precision):'••••';
  function clear() {
    visible=false;
    if(detail.open)detail.close();
    body.replaceChildren();
    if(duo.isConnected)render();
  }
  document.addEventListener('visibilitychange',()=>{
    if(document.hidden)clear();
  });
  window.addEventListener('pagehide',clear);
  function summary(now) {
    const {preferences:{clockout},salary:{amount}}=getState();
    const date=clockDate(now);
    if(!cached || lastClock!==clockout || lastSalary!==amount || lastDate!==date){
      cached=monthPlan(clockout,amount,date);
      lastClock=clockout; lastSalary=amount; lastDate=date;
    }
    return incomeAt(cached,now);
  }
  function render() {
    let state,problem;
    try{state=summary(new Date());}
    catch(e){problem=e.message;}
    const noSalary=needsSalary=!problem&&!cached.salary;
    duo.classList.toggle('income-visible',visible);
    eye.disabled=!!problem||noSalary;
    eye.setAttribute('aria-label',visible?'隐藏收入金额':'显示收入金额');
    for(const el of cells){
      const today=el.dataset.period==='today';
      const value=today?state?.today.value:state?.earned;
      const total=today?state?.today.total:state?.target;
      const ratio=percent(value,total);
      const pct=ratio.toFixed(2)+'%';
      let label=problem?'查看提示':noSalary?'设置收入':today&&!state.today.working?'休息日':
        !total?(today&&state.today.unpaid===state.today.normal?'今日事假':'无计薪'):'';
      const precision=label?2:Math.min(8,Math.max(2,Math.ceil(Math.log10((state.today.normal||480)*60/cached.daily))));
      el.classList.toggle('income-empty',!!label);
      el.querySelector('strong').textContent=label||(visible?money(value,precision):pct);
      el.querySelector('strong').classList.toggle('money-long',el.querySelector('strong').textContent.length>11);
      el.querySelector('i').style.width=ratio+'%';
      el.querySelector('small').textContent=!label&&visible?pct:'';
    }
    if(detail.open)renderDetail(state,problem);
  }
  function toggle(){visible=!visible;render();}
  eye.onclick=toggle;
  function renderDetail(state,problem) {
    if(problem){body.textContent=problem;return;}
    const {today,days,earned,target}=state;
    const daily=active==='today', row=(name,value)=>`<div class="income-line"><span>${name}</span><b>${value}</b></div>`;
    const value=daily?today.value:earned;
    const expected=daily?today.total:target;
    const normal=daily?(today.working?cached.daily:0):cached.salary;
    const precision=Math.min(8,Math.max(2,Math.ceil(Math.log10((today.normal||480)*60/cached.daily))));
    // Avoid replacing the focused privacy button or resetting list scroll on a tick.
    const key=[active,lastDate,visible].join('/');
    if(body.dataset.key!==key || body._plan!==cached || !body.firstElementChild){
      body.dataset.key=key;body._plan=cached;
      body.innerHTML=`<div class="income-title">${daily?today.date:cached.month}
        <button type="button" class="income-eye" aria-label="${visible?'隐藏':'显示'}收入金额">${eyeIcon}</button></div>
        <div class="income-live"></div>
        ${row(daily?'预计今日可赚':'预计本月可赚',masked(expected))}
        ${row('预计少赚',masked(Math.max(0,normal-expected)))}
        ${daily ? today.working ? row('当日计薪时长',durationText(today.paid))+
          row('迟到未计薪',durationText(today.missed))+row('事假',durationText(today.unpaid))+
          today.parts.map(p=>row(p.kind==='paid'?'带薪休假':'事假时段',timeText(p.a)+'–'+timeText(p.b))).join('')+
          (today.estimated?'<p class="form-note">还未打卡，按计划暂估。补录后自动重算。</p>':'')
          :'<p>今天休息</p>':
          row('本月工作日',cached.count+' 天')+'<p class="form-note">截至现在，未打卡的工作日按计划暂估。</p><div class="income-days"></div>'}
        <p class="form-note">按正常月薪和排班估算，不含额外加班收入。</p>`;
      body.querySelector('button').onclick=toggle;
      if(!daily)body.querySelector('.income-days').innerHTML=days.filter(d=>d.date<=today.date&&d.working)
        .map(d=>row(d.date.slice(5)+(d.estimated?' · 暂估':'')+(d.parts.length?' · 有请假':''),masked(d.value))).join('');
    }
    body.classList.toggle('income-visible',visible);
    body.querySelector('.income-live').innerHTML=row(daily?'今日已赚':'本月已赚',masked(value,precision))+
      (daily&&today.working?row('已计薪',durationText(Math.floor(today.elapsed/60))):'');
    if(!daily&&today.working)body.querySelector('.income-days .income-line:last-child b').textContent=masked(today.value,precision);
  }
  for(const el of cells) el.onclick=()=>{
    active=el.dataset.period;
    if(needsSalary){
      document.querySelector('#settingsSalary').showModal();return;
    }
    detail.querySelector('h2').textContent=active==='today'?'今日收入':'本月收入';
    detail.showModal();render();
  };
  return render;
}
