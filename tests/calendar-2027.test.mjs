import test from 'node:test';
import assert from 'node:assert/strict';
import {isChinaWorkday,CalendarUnavailableError} from '../scripts/utils/workday-calendar.js';
import {getNextSalaryParts,getSalaryExecutionParts,daysBetweenParts} from '../scripts/utils/payday.js';
import {getNextSalaryDate,getDaysUntil,formatLocalDateInput} from '../scripts/utils/date.js';
const parts=s=>{const [year,month,day]=s.split('-').map(Number);return {year,month,day};};
const key=p=>`${p.year}-${String(p.month).padStart(2,'0')}-${String(p.day).padStart(2,'0')}`;
test('2026 final payday advances to Jan 5 2027; frontend and shared Worker calculation agree',()=>{
 for(const [today,target,n] of [['2026-12-04','2026-12-04',0],['2026-12-05','2027-01-05',31],['2026-12-07','2027-01-05',29],['2026-12-31','2027-01-05',5],['2027-01-01','2027-01-05',4],['2027-01-05','2027-01-05',0],['2027-01-06','2027-02-04',29]]){
  const p=parts(today),date=new Date(p.year,p.month-1,p.day,12);
  const result=getNextSalaryParts(p,5);
  assert.equal(key(result),target);assert.equal(daysBetweenParts(p,result),n);
  const front=getNextSalaryDate(5,date);assert.equal(formatLocalDateInput(front),target);assert.equal(getDaysUntil(front,date),n);
 }
});
test('all official 2027 holiday days and five makeup days',()=>{
 for(const [first,last] of [['01-01','01-03'],['02-05','02-13'],['04-03','04-05'],['05-01','05-05'],['06-09','06-09'],['09-15','09-15'],['10-01','10-07']]){
  for(let d=new Date(`2027-${first}T00:00:00Z`);d<=new Date(`2027-${last}T00:00:00Z`);d.setUTCDate(d.getUTCDate()+1))assert.equal(isChinaWorkday(parts(d.toISOString().slice(0,10))),false);
 }
 for(const value of ['01-31','02-14','05-08','09-26','10-09'])assert.equal(isChinaWorkday(parts('2027-'+value)),true,value);
 assert.equal(isChinaWorkday(parts('2027-01-04')),true);
});
test('twelve nominal fifths retain backward-only rules',()=>{
 const expected=['01-05','02-04','03-05','04-02','04-30','06-04','07-05','08-05','09-03','09-30','11-05','12-03'];
 expected.forEach((v,i)=>assert.equal(key(getSalaryExecutionParts(2027,i+1,5)),'2027-'+v));
 assert.equal(key(getSalaryExecutionParts(2027,1,1)),'2026-12-31');
 assert.equal(key(getSalaryExecutionParts(2027,2,14)),'2027-02-14');
});
test('unknown 2028 remains guarded instead of inventing workdays',()=>{
 assert.throws(()=>getSalaryExecutionParts(2028,1,5),CalendarUnavailableError);
 assert.equal(getNextSalaryDate(5,new Date(2027,11,4,12)),null);
});

import {renderSalaryPanel} from '../scripts/views/render.js';
import {DEFAULT_STATE} from '../scripts/config.js';
import {processSalaryEntry,processDailyCountdownEntry} from '../workers/salary-notifier/src/index.js';
import webpush from '../workers/salary-notifier/node_modules/web-push/src/index.js';
test('actual shared desktop/mobile render shows 29 days, with salary data untouched',()=>{
 const state=structuredClone(DEFAULT_STATE);state.salary.day=5;state.salary.amount='fixture';state.salary.notification.enabled=true;
 const before=structuredClone(state);
 const refs=Object.fromEntries(['salaryStatus','salaryDate','salaryReminderDate','salaryReminderState','salaryAmountDisplay','salaryAccountDisplay','salaryCountdown','salaryCountdownUnit','salaryDaySelect','salaryAmountInput','salaryAccountInput'].map(k=>[k,{}]));
 renderSalaryPanel(state,refs,new Date(2026,11,7,12));
 assert.equal(refs.salaryCountdown.textContent,'29');assert.equal(refs.salaryCountdownUnit.textContent,'天');
 assert.match(refs.salaryDate.textContent,/1月5日|1月05日/);assert.deepEqual(state,before);
});
test('actual Worker functions send daily cross-year countdown and January salary; guard unknown year',async t=>{
 const sent=[],writes=[];t.mock.method(console,'warn',()=>{});
 t.mock.method(webpush,'sendNotification',async (_s,p)=>sent.push(JSON.parse(p)));
 const env={APP_URL:'https://example.test',DB:{
   prepare(sql) {
     return {bind(...args) {
       return {async run() {writes.push({sql,args});return {meta:{changes:1}};}};
     }};
   }
 }};
 const entry={installation_id:'fixture',enabled:1,daily_enabled:1,salary_day:5,lead_days:0,reminder_hour:9,timezone:'Asia/Shanghai',endpoint:'https://example.test/push',p256dh:'test',auth:'test'};
 await processDailyCountdownEntry(entry,env,new Date('2026-12-07T02:00:00Z'));
 assert.equal(sent[0].title,'距离发工资还有29天');assert.match(sent[0].body,/1月5日/);
 await processDailyCountdownEntry(entry,env,new Date('2027-01-05T02:00:00Z'));
 assert.equal(sent[1].title,'今天发工资');
 await processSalaryEntry(entry,env,new Date('2027-01-05T01:00:00Z'));
 assert.equal(sent[2].tag,'salary-2027-01-05');
 const n=writes.length;
 await processDailyCountdownEntry(entry,env,new Date('2028-01-05T02:00:00Z'));
 await processSalaryEntry(entry,env,new Date('2028-01-05T01:00:00Z'));
 assert.equal(sent.length,3);assert.equal(writes.length,n);
});
