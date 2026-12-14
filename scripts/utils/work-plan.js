import { isChinaWorkday } from './workday-calendar.js';

export const validTime = value => typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
export const minute = value => Number(value.slice(0,2))*60+Number(value.slice(3));
export const timeText = value => `${String(Math.floor(value/60)).padStart(2,'0')}:${String(value%60).padStart(2,'0')}`;
const shanghaiDay = new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai'});
export function clockDate(now = new Date()) { return shanghaiDay.format(now); }
export function clockTime(now = new Date()) { return new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(now); }
export function validDate(value) {return typeof value==='string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value+'T00:00:00Z')) && new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value;}
export function normalizeDay(raw) {
 const start=validTime(raw?.start)?raw.start:'09:00', end=validTime(raw?.end)&&minute(raw.end)>minute(start)?raw.end:'18:00';
 return {kind:['auto','work','overtime','rest'].includes(raw?.kind)?raw.kind:'auto',start,end:minute(end)>minute(start)?end:'23:59'};
}

export function validLeave(r) {
  if (!r || !validDate(r.from) || !validDate(r.to) || r.from > r.to ||
      !['paid','unpaid'].includes(r.kind) || typeof r.id !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(r.id)) return false;
  if (r.mode === 'all') return true;
  if (r.from !== r.to) return false;
  if (r.mode === 'end') return Number.isInteger(r.minutes) && r.minutes > 0 && r.minutes < 1440;
  return r.mode === 'range' && validTime(r.start) && validTime(r.end) && r.start < r.end;
}

export function normalizeEarnings(raw = {}) {
  const lunch = validTime(raw?.lunchStart) && validTime(raw?.lunchEnd) && raw.lunchStart <= raw.lunchEnd;
  return {
    lunchStart: lunch ? raw.lunchStart : '12:00',
    lunchEnd: lunch ? raw.lunchEnd : '13:00',
    netMinutes: Number.isInteger(raw?.netMinutes) && raw.netMinutes > 0 && raw.netMinutes < 1440 ? raw.netMinutes : 0,
    checkin: raw?.checkin !== false,
    leave: Array.isArray(raw?.leave) ? raw.leave.filter(validLeave).map(r=>({
      id:r.id,kind:r.kind,from:r.from,to:r.to,mode:r.mode,
      ...(r.mode==='range'?{start:r.start,end:r.end}:r.mode==='end'?{minutes:r.minutes}:{})
    })) : []
  };
}

export function schedule(c, date) {
  const weekday = (new Date(date+'T12:00:00Z').getUTCDay()+6)%7;
  const override = c.dates[date];
  const day = override || c.week[weekday];
  let working = day.kind !== 'rest';
  if (day.kind === 'auto') {
    const [year,month,d] = date.split('-').map(Number);
    working = isChinaWorkday({year,month,day:d});
  }
  return {day,working,override:!!override,weekly:c.week[weekday]};
}

export function* datesBetween(from,to) {
  if (!validDate(from) || !validDate(to) || from > to) throw Error('请检查起止日期');
  for (let ms=Date.parse(from);ms<=Date.parse(to);ms+=86400000) yield new Date(ms).toISOString().slice(0,10);
}

const inside = (t,r) => r.a <= t && t < r.b;
const span = (a,b) => Array.from({length:Math.max(0,b-a)},(_,i)=>a+i);

// Minute slots represent [t,t+1). Paid slots are compressed into runs before
// rendering so a one-second tick never needs to reconstruct a whole month.
export function planDay(c,date,{attendanceOnly=false}={}) {
  const {day,working,override} = schedule(c,date);
  if (!working) return {date,day,working,parts:[]};
  const {lunchStart,lunchEnd,netMinutes,leave} = c.earnings;
  const lunch = {a:minute(lunchStart),b:minute(lunchEnd)};
  const start = minute(day.start), end = minute(day.end);
  const record = c.records[date], arrival = record ? minute(record) : start;
  const fixedTarget = override || day.kind === 'overtime';
  const flex = !fixedTarget && c.mode === 'flex';
  const rules = leave.filter(r=>r.from<=date && date<=r.to);
  const fixed = rules.filter(r=>r.mode==='range').map(r=>({...r,a:minute(r.start),b:minute(r.end)}));
  const regular = (a,b) => span(a,b).filter(t=>!inside(t,lunch));
  const planned = regular(start,end);
  // A manually changed departure or an overtime extension must not raise the normal wage.
  const normal = Math.min(planned.length,netMinutes || (day.kind==='overtime'?480:planned.length));
  const full = rules.some(r=>r.mode==='all');
  // Preserve the original wall-clock flex offset on days without an early absence.
  const late = full ? 0 : fixed.some(r=>r.a<arrival)
    ? regular(start,arrival).filter(t=>!fixed.some(r=>inside(t,r))).length
    : Math.max(0,arrival-start);
  const target = end + (flex ? late : 0);
  if (target>=1440 || !normal) throw Error(target>=1440?'下班时间超出当天，请手动调整':'请检查工作时段和午休时间');
  const slots = target===end ? planned : regular(start,target);
  const parts = [...fixed];
  for (const r of rules) {
    if (r.mode === 'range') continue;
    const a = r.mode==='all' ? start : slots[slots.length-r.minutes];
    if (a===undefined) throw Error('请假时长超出当天工作时段');
    parts.push({...r,a,b:target});
  }
  parts.sort((a,b)=>a.a-b.a);
  for (const [i,r] of parts.entries()) {
    if (r.a<start || r.b>target) throw Error('请假时间超出当天班次，请调整时段');
    if (i && parts[i-1].b>r.a) throw Error('请假时段重叠，请修改原记录');
    r.duration = slots.filter(t=>inside(t,r)).length;
    if (!r.duration) throw Error('请假时段全部在午休内');
  }
  const free = t=>!parts.some(r=>inside(t,r));
  const first = slots.find(free), last = slots.findLast(free);
  const allDay = first===undefined;
  const departure = allDay ? null : !fixedTarget && parts.some(r=>r.b===target) ? last+1 : target;
  // Missing punches use the plan for estimates only. A start-of-day absence
  // moves the check to one hour after the first expected return.
  let check = first>start || start>600 ? first+60 : 600;
  if (allDay || record || check>=departure || !free(check) || inside(check,lunch)) check=null;
  if(attendanceOnly)return {day,working,allDay,record,check,departure,target,override,flex};
  // A flex arrival after lunch can shift the wall clock by more than the
  // missed working time. Reserve the recorded tail before capping ordinary
  // work, so those extra minutes do not erase an unpaid or paid absence.
  const tail = flex && parts.find(r=>r.mode==='end');
  const untilTail = tail ? Math.max(0, normal-tail.duration) : normal;
  const runs=[];
  let paid=0,unpaid=0,missed=0,accounted=0;
  for (const t of slots) {
    const part = parts.find(r=>inside(t,r));
    if (!part && t<arrival && flex) continue;
    if (tail && t<tail.a && accounted>=untilTail) continue;
    if (accounted++>=normal) break;
    if (part?.kind==='unpaid') {unpaid++;continue;}
    if (!part && t<arrival) {missed++;continue;}
    paid++;
    if (runs.at(-1)?.b===t) runs.at(-1).b++;
    else runs.push({a:t,b:t+1});
  }
  return {date,working,day,record,parts,normal,paid,unpaid,missed,runs,target,departure,allDay,check,
    estimated:!record&&!allDay,override,flex};
}

export function previewLeave(c,rule) {
  if (!validLeave(rule)) throw Error('请检查请假日期与时间，多日请假请选择全天');
  const earnings = {...c.earnings,leave:[...c.earnings.leave.filter(r=>r.id!==rule.id),rule]};
  const result=[];
  let skipped=0;
  for (const date of datesBetween(rule.from,rule.to)) {
    let p;
    try { p=planDay({...c,earnings},date); } catch (err) {throw Error(date+' · '+err.message);}
    if (!p.working) { skipped++; continue; }
    const part=p.parts.find(r=>r.id===rule.id);
    result.push({date,minutes:part.duration,part,plan:p});
  }
  if (!result.length) throw Error('所选日期没有工作日，无需请假');
  return {earnings,days:result,skipped};
}
