import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeClockout,clockoutFor,planDay,previewLeave} from '../scripts/utils/clockout.js';
import {monthPlan,incomeAt,salaryValue} from '../scripts/utils/earnings.js';
import {attendanceCandidate} from '../workers/salary-notifier/src/clockout.js';

const date='2026-12-14';
const time=t=>new Date(date+'T'+t+'+08:00');
const rule=(mode='end',minutes=120,kind='paid')=>({id:'r',mode,minutes,kind,from:date,to:date});
const fixed=(start,end,kind='paid')=>({...rule('range',0,kind),start,end});
const setup=(record='09:30',mode='flex',leave=[])=>normalizeClockout({mode,records:{[date]:record},earnings:{leave}});
const due=c=>clockoutFor(c,date,time('14:00')).time;
const value=(c,t)=>incomeAt(monthPlan(c,'23000',date),time(t));
test('formatted salary is read without mutating legacy text or inventing an amount',()=>{
 for(const s of ['¥20,000 元','2万元','￥２０，０００',20000])assert.equal(salaryValue(s),20000);
 for(const s of ['','0','20k+奖金','10-20','1,00','-100','500.123'])assert.equal(salaryValue(s),null);
 const old={mode:'fixed',records:{[date]:'09:23'},pushEnabled:false,dates:{[date]:{kind:'work',start:'08:00',end:'17:00'}}};
 const c=normalizeClockout(old);assert.deepEqual(c.records,old.records);assert.deepEqual(c.dates,old.dates);
 assert.equal(c.earnings.checkin,true);assert.equal(c.earnings.lunchStart,'12:00');assert.equal(c.pushEnabled,false);
 assert.deepEqual(normalizeClockout(c),c);
});
test('daily and month totals tick once per second, pause at lunch, and stop at the day cap',()=>{
 const c=setup('09:00');
 const plan=monthPlan(c,'23,000 元',date);
 assert.equal(plan.count,23);
 const first=incomeAt(plan,time('14:00:00')),next=incomeAt(plan,time('14:00:01'));
 assert.equal(first.today.value,500);assert.equal(first.earned,9500);
 assert.equal(next.today.value.toFixed(2),'500.03');assert.equal(next.earned.toFixed(2),'9500.03');
 assert.equal(value(c,'12:00').earned,value(c,'12:59').earned);
 assert.equal(value(c,'23:00').today.value,1000);
 assert.equal(incomeAt(plan,new Date('2026-12-01T08:59+08:00')).earned,0);
 assert.equal(incomeAt(plan,new Date('2026-12-31T23:59+08:00')).earned,23000);
});
test('missing is provisional, actual punch is counted once, fixed lateness and unpaid leave never double deduct',()=>{
 const c=setup(null,'fixed');assert.ok(value(c,'17:00').today.estimated);assert.equal(Object.keys(c.records).length,0);
 assert.equal(value(c,'18:00').today.value,1000);
 c.records[date]='09:30';assert.equal(value(c,'18:00').today.value,937.5);
 assert.equal(value(c,'18:00').target,22937.5);
 c.earnings.leave=[fixed('09:00','09:30')];assert.equal(value(c,'18:00').today.value,1000);
 c.earnings.leave[0].kind='unpaid';assert.equal(value(c,'18:00').today.value,937.5);
 c.records[date]='09:00';assert.equal(value(c,'18:00').today.value,937.5);
});
test('paid and unpaid tails follow flex; explicit ranges stay fixed',()=>{
 const c=setup('09:30','flex',[rule()]);
 assert.equal(due(c),'16:30');assert.equal(value(c,'16:30').today.value,750);assert.equal(value(c,'18:30').today.value,1000);
 c.earnings.leave[0].kind='unpaid';assert.equal(due(c),'16:30');assert.equal(value(c,'18:30').today.value,750);
 c.earnings.leave=[fixed('16:00','18:00')];assert.equal(due(c),'18:30');
 c.earnings.leave=[fixed('09:00','09:30')];assert.equal(due(c),'18:00');
 c.dates[date]={kind:'work',start:'09:00',end:'19:00'};assert.equal(due(c),'19:00');
});
test('full day, multi-day, makeup work, duplicate and lunch exclusion',()=>{
 const c=setup();
 const full={...rule('all'),from:'2026-10-08',to:'2026-10-12'};
 const batch=previewLeave(c,full);assert.equal(batch.days.length,4);assert.equal(batch.skipped,1);
 c.dates['2026-10-10']={kind:'rest',start:'09:00',end:'18:00'};assert.equal(previewLeave(c,full).days.length,3);
 c.earnings.leave=[rule('all')];assert.equal(clockoutFor(c,date).status,'leave');
 assert.equal(value(c,'18:00').today.value,1000);
 c.earnings.leave[0].kind='unpaid';assert.equal(value(c,'18:00').today.total,0);
 c.earnings.leave=[];assert.equal(previewLeave(c,fixed('11:30','13:30')).days[0].minutes,60);
 assert.throws(()=>previewLeave(c,fixed('12:01','12:59')),/午休/);
 c.earnings.leave=[rule()];assert.throws(()=>previewLeave(c,{...fixed('16:30','17:00'),id:'b'}),/重叠/);
 assert.equal(planDay(c,date).departure,990);
});
test('missing punch check follows planned return and independent switches',()=>{
 const c=setup(null);c.pushEnabled=false;
 const check=t=>attendanceCandidate({clockout:c},time(t))?.checkin;
 assert.equal(check('09:59'),undefined);assert.equal(check('10:00'),true);assert.equal(check('10:01'),undefined);
 c.earnings.leave=[fixed('09:00','12:00')];assert.equal(check('10:00'),undefined);assert.equal(check('14:00'),true);
 c.earnings.leave=[rule('all')];assert.equal(check('10:00'),undefined);
 c.earnings.leave=[];c.week[0].start='13:00';assert.equal(check('10:00'),undefined);assert.equal(check('14:00'),true);
 c.earnings.checkin=false;assert.equal(check('14:00'),undefined);
 c.earnings.checkin=true;c.records[date]='13:00';assert.equal(check('14:00'),undefined);
});
test('flex punch after lunch retains the entire tail and never overpays',()=>{
 const c=setup('13:00','flex',[rule('end',120,'unpaid')]);
 assert.equal(due(c),'20:00');
 assert.equal(value(c,'22:00').today.unpaid,120);
 assert.equal(value(c,'22:00').today.value,750);
 c.earnings.leave[0].kind='paid';
 assert.equal(value(c,'20:00').today.value,750);
 assert.equal(value(c,'21:00').today.value,875);
 assert.equal(value(c,'22:00').today.value,1000);
});
test('overtime does not create a second wage, explicit net hours and lunch are honored',()=>{
 const c=setup('09:00');
 c.week[0]={kind:'overtime',start:'09:00',end:'20:00'};
 assert.equal(planDay(c,date).normal,480);
 assert.equal(value(c,'18:00').today.value,1000);
 assert.equal(value(c,'20:00').today.value,1000);
 c.earnings.netMinutes=420;c.earnings.lunchEnd='12:00';
 assert.equal(planDay(c,date).paid,420);
 assert.equal(value(c,'16:00').today.value,1000);
 assert.equal(monthPlan(c,'',date).salary,null);
});
