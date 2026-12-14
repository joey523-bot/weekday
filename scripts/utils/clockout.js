import {normalizeDay, normalizeEarnings, validDate, validTime, timeText, planDay, clockDate} from './work-plan.js';
export * from './work-plan.js';

export function normalizeClockout(raw) {
  const entries = (obj,check,convert) => Object.fromEntries(Object.entries(obj||{})
    .filter(([key,value])=>validDate(key)&&check(value)).slice(-400).map(([key,value])=>[key,convert(value)]));
  return {version:1,enabled:true,mode:raw?.mode==='fixed'?'fixed':'flex',pushEnabled:raw?.pushEnabled!==false,
    week:Array.from({length:7},(_,i)=>normalizeDay(raw?.week?.[i])),
    dates:entries(raw?.dates,value=>value&&typeof value==='object',normalizeDay),
    records:entries(raw?.records,validTime,value=>value),earnings:normalizeEarnings(raw?.earnings)};
}

export function clockoutFor(raw,date=clockDate(),now=new Date()) {
  if (!validDate(date)) return {status:'invalid',message:'请选择有效日期'};
  let p;
  try {p=planDay(normalizeClockout(raw),date,{attendanceOnly:true});}
  catch(error){return {status:error.name==='CalendarUnavailableError'?'calendar_wait':'invalid',message:error.message};}
  const {day,record}=p;
  if (!p.working) return {status:'rest',day};
  if (p.allDay) return {status:'leave',day};
  if (!record) return {status:'missing',day,check:p.check};
  const time=timeText(p.departure),dueAt=date+'T'+time+':00+08:00';
  const remaining=Math.ceil((Date.parse(dueAt)-now.getTime())/60000);
  return {status:remaining<=0?'due':'countdown',time,dueAt,remaining,day,record,
    source:p.override?'仅此日期':day.kind==='overtime'?'固定加班':p.departure!==p.target?'请假调整':p.flex?'弹性时间':'固定时间'};
}
