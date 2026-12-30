import {clockDate,datesBetween,planDay,normalizeClockout} from './clockout.js';

// Accept formatted numeric amounts, never extract a plausible-looking number from a note.
export function salaryValue(value) {
  const text=String(value??'').normalize('NFKC').trim();
  const match=text.match(/^(?:人民币|¥|CNY)?\s*((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?)\s*(万)?元?$/i);
  if(!match)return null;
  const n=Number(match[1].replaceAll(',',''))*(match[2]?10000:1);
  return n>0&&Number.isSafeInteger(Math.round(n*100))?n:null;
}

export function monthPlan(raw,amount,date=clockDate()) {
  const c=normalizeClockout(raw);
  const month=date.slice(0,7);
  const [year,m]=month.split('-').map(Number);
  const last=new Date(Date.UTC(year,m,0)).getUTCDate();
  const days=[];
  for(const d of datesBetween(month+'-01',month+'-'+last)){
    try {days.push(planDay(c,d));}catch(error){throw Error(d+' · '+error.message);}
  }
  const count=days.filter(d=>d.working).length;
  const salary=salaryValue(amount);
  const daily=count&&salary?salary/count:0;
  const target=days.reduce((n,d)=>n+(d.working?daily*d.paid/d.normal:0),0);
  return {month,days,salary,count,daily,target};
}

export function incomeAt(plan,now=new Date()) {
  const date=clockDate(now);
  const seconds=(now.getTime()-Date.parse(date+'T00:00:00+08:00'))/1000;
  let earned=0;
  const days=plan.days.map(d=>{
    const total=d.working?plan.daily*d.paid/d.normal:0;
    const elapsed=!d.working||d.date>date?0:d.date<date?d.paid*60:
      d.runs.reduce((n,{a,b})=>n+Math.max(0,Math.min(seconds,b*60)-a*60),0);
    const value=d.working?plan.daily*elapsed/(d.normal*60):0;
    earned+=value;
    return {...d,total,elapsed,value};
  });
  return {days,today:days.find(d=>d.date===date),earned,target:plan.target};
}

export const durationText=n=>[Math.floor(n/60)?Math.floor(n/60)+'小时':'',n%60?n%60+'分钟':''].join('')||'0分钟';
export const money=(n,precision=2)=>'¥'+n.toLocaleString('zh-CN',{minimumFractionDigits:precision,maximumFractionDigits:precision});
export const percent=(n,total)=>total>0?Math.min(100,100*n/total):0;
