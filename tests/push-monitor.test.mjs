import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import vm from 'node:vm';
import webpush from '../workers/salary-notifier/node_modules/web-push/src/index.js';
import worker from '../workers/salary-notifier/src/index.js';
import {deliver, excluded} from '../workers/salary-notifier/src/monitor.js';
import {sha256} from '../functions/_utils/auth.js';
import {onRequestPost as receive} from '../functions/api/push/receipt.js';
import {onRequestPost as state} from '../functions/api/push/state.js';
import {onRequestGet as view,onRequestPost as open} from '../functions/api/admin/push-monitor.js';
import {observe,observeRules,purge,retentionStart,chinaDay} from '../functions/_utils/push-monitor.js';
import {statusOf} from '../functions/_utils/push-report.js';

const now = Date.parse('2026-12-31T10:00:00+08:00'), hour=3600000;
const active={app:'on',permission:'granted',subscription:'active'};
const read = name => readFileSync(new URL('../'+name,import.meta.url),'utf8');
async function fixture(t) {
  t.mock.timers.enable({apis:['Date'],now});
  const sql=new DatabaseSync(':memory:');
  t.after(()=>sql.close());
  sql.exec(read('cloudflare/d1-schema.sql'));
  sql.exec(read('cloudflare/migrations/0013-push-monitor.sql'));
  const DB={prepare(query){
    let args=[];
    const stmt=sql.prepare(query.replace(/\?(\d+)/g,'?'));
    return {bind(...values){args=values;return this;},
      async first(){return stmt.get(...args);},
      async all(){return {results:stmt.all(...args)};},
      async run(){const r=stmt.run(...args);return {meta:{changes:r.changes,last_row_id:r.lastInsertRowid}};}
    };
  }};
  const env={DB,RECOVERY_ADMIN_USER_ID:'owner',RECOVERY_KEY:'0'.repeat(64)};
  for (const [id,name] of [['owner','admin'],['person','13800001234']]) {
    sql.prepare("INSERT INTO users VALUES(?,?,'x','x','2026-01-01','2026-01-01')").run(id,name);
    sql.prepare("INSERT INTO auth_sessions VALUES(?,?,?,'2026','2030','2026')").run(id,id,await sha256(id[0].repeat(43)));
  }
  const ctx=(body=null,path='',id='owner',origin='https://test.local')=>({env,
    request:new Request('https://test.local/api/admin/push-monitor'+path,{method:body?'POST':'GET',
      headers:{Origin:origin,Cookie:'yoyuan_session='+id[0].repeat(43)},body:body?JSON.stringify(body):undefined})});
  const tokens=[];
  t.mock.method(webpush,'sendNotification',async (_,p)=>{tokens.push(JSON.parse(p).receipt);return {statusCode:201};});
  const send=(device,key)=>deliver(env,{user_id:'person',installation_id:device,permission:'granted'},'repeat',key,{},JSON.stringify({title:'Private',body:'PrivateText'}));
  const report=async(path='')=>(await view(ctx(null,path))).json();
  const person=async(path='')=>(await report(path)).users.find(u=>u.id==='person');
  return {sql,env,ctx,tokens,send,report,person};
}

test('only configured administrator can see or mark read, fail closed and validate dates',async t=>{
  const f=await fixture(t);
  assert.equal((await view(f.ctx(null,'','z'))).status,401);
  assert.equal((await view(f.ctx(null,'','person'))).status,403);
  assert.equal((await open(f.ctx({},'','person'))).status,403);
  assert.equal((await open(f.ctx({},'','owner','https://other.test'))).status,403);
  for(const date of ['2026-12-01','2027-01-01','2026-11-31'])assert.equal((await view(f.ctx(null,'?date='+date))).status,400);
  assert.equal((await f.report()).users.length,2);
  assert.equal((await f.person()).status,'状态未知');
  assert.equal((await view(f.ctx())).headers.get('cache-control'),'no-store');
  delete f.env.RECOVERY_ADMIN_USER_ID;
  assert.equal((await view(f.ctx())).status,403);
});

test('only a one-use device receipt counts, cross-midnight late report moves the account total',async t=>{
  const f=await fixture(t);
  t.mock.timers.setTime(now-11*hour);
  await f.send('phone','same');await f.send('laptop','same');
  assert.ok(f.tokens[0] && f.tokens[1] && f.tokens[0]!==f.tokens[1]);
  assert.equal((await f.person()).count,0);
  t.mock.timers.setTime(now);
  const ack=(token,received)=>receive(f.ctx({token,received},'','z'));
  await ack(crypto.randomUUID(),now);
  assert.equal((await f.person()).count,0);
  await ack(f.tokens[1],now-1000);
  assert.equal((await f.person()).count,1);
  await ack(f.tokens[0],now-10.5*hour);
  await ack(f.tokens[0],now);
  const today=await f.person(),yesterday=await f.person('?date=2026-12-30');
  assert.equal(today.count,0);assert.equal(yesterday.count,1);
  assert.equal(yesterday.messages[0].attempts.length,2);
  assert.equal(yesterday.messages[0].received,now-10.5*hour);
  assert.equal(today.phone,'138****1234');
  assert.doesNotMatch(JSON.stringify(today)+JSON.stringify(f.sql.prepare('SELECT * FROM push_events').all()),/Private|13800001234/);
  assert.ok(!JSON.stringify(today).includes(f.tokens[0]));
});

test('three half-hour timeouts per device across days, shared read, persistence, recovery and relapse',async t=>{
  const f=await fixture(t);
  for(const i of [12,11,0.5]){
    t.mock.timers.setTime(now-hour*i);await f.send('phone',i);
  }
  t.mock.timers.setTime(now-1);assert.equal((await f.report('?badge')).unread,false);
  t.mock.timers.setTime(now);await f.send('laptop',0.5);
  await receive(f.ctx({token:f.tokens.at(-1),received:now}));
  assert.equal((await f.report('?badge')).unread,true);
  const user=(await (await open(f.ctx({}))).json()).users[0];
  assert.equal(user.count,1);assert.equal(user.alerts.length,1);
  assert.equal((await f.report('?badge')).unread,false);
  await f.send('phone',4);t.mock.timers.tick(hour);
  assert.equal((await f.report('?badge')).unread,false);
  await receive(f.ctx({token:f.tokens.at(-1),received:Date.now()}));
  assert.deepEqual((await f.person()).alerts,[]);
  for (const i of [5,6,7])await f.send('phone',i);
  t.mock.timers.tick(hour);
  assert.equal((await f.report('?badge')).unread,true);
});

test('explicit switches, denied permission, expired subscription, history and send snapshots stay separate',async t=>{
  const f=await fixture(t), db=f.env.DB, id=crypto.randomUUID();
  await observe(db,'person',id,active,now-13*hour);
  await f.send(id,'before');
  assert.equal((await state(f.ctx({installationId:id,permission:'denied',subscribed:false},'','person'))).status,200);
  await observeRules(db,'person',{preferences:{cycle:{pushEnabled:false}},reminders:[{notificationEnabled:false}]});
  const u=await f.person();
  assert.equal(u.rules.disabled,1);assert.equal(u.messages.length,1);
  assert.equal(u.status,'全部关闭');
  assert.equal((await f.person('?date=2026-12-30')).status,'全部开启');
  assert.equal((await f.person('?date=2026-12-29')).status,'状态未知');
  assert.equal(u.messages[0].attempts[0].state.permission,'granted');
  assert.equal(statusOf([active,...u.devices]),'部分关闭');
  assert.equal(statusOf([{...active,subscription:'expired'}]),'状态未知');
  for(let i=0;i<2;i++)await excluded(f.env,'person','repeat','other');
  assert.equal((await f.person()).messages.length,2);
  assert.equal((await f.person()).messages[1].attempts[0].reason,'系统权限已关');
});

test('monitor records explicit rejection, unavailable provider, and safely degrades without the migration',async t=>{
  const f=await fixture(t);
  let code=410;
  webpush.sendNotification.mock.mockImplementation(async()=>{throw Object.assign(Error('secret'),{statusCode:code});});
  await assert.rejects(f.send('phone','1'));
  assert.equal((await f.person()).devices[0].subscription,'expired');
  assert.equal((await f.person()).alerts[0],'设备 phone · 发送失败');
  await open(f.ctx({}));
  code=503;t.mock.timers.tick(1000);
  await assert.rejects(f.send('phone','2'));
  assert.equal((await f.report()).unread,true);
  assert.doesNotMatch(JSON.stringify(await f.person()),/secret/);
  f.sql.exec('DROP TABLE push_events');
  let calls=0;
  webpush.sendNotification.mock.mockImplementation(async()=>{calls++;});
  await f.send('phone','3');assert.equal(calls,1);
});

test('30 Beijing calendar days inclusive, purging preserves state at boundary',async t=>{
  const f=await fixture(t),start=retentionStart(now);
  t.mock.timers.setTime(start-1);await f.send('phone','1');
  t.mock.timers.setTime(start);await f.send('phone','2');
  t.mock.timers.setTime(now);await purge(f.env.DB,now);
  assert.equal(f.sql.prepare('SELECT count(*) n FROM push_events').get().n,1);
  assert.equal((await f.person('?date='+chinaDay(start))).status,'全部开启');
});

test('SW confirms push independently from banner and click, sends no notification content',async()=>{
  const handlers={}, calls=[];
  const self={addEventListener:(key,handler)=>handlers[key]=handler,
    registration:{showNotification:async()=>{calls.push('shown');}}};
  vm.runInNewContext(read('sw.js'),{self,fetch:async(url,options)=>{calls.push([url,JSON.parse(options.body)]);return {ok:true};}});
  const receipt=crypto.randomUUID();
  let done;
  handlers.push({data:{text:()=>JSON.stringify({title:'private',receipt})},waitUntil:p=>done=p});
  await done;
  assert.ok(calls.includes('shown'));
  const [url,data]=calls.find(Array.isArray);
  assert.equal(url,'/api/push/receipt');
  assert.deepEqual(Object.keys(data).sort(),['received','token']);
  assert.equal(data.token,receipt);
});

test('legacy migration takes a current observation once and never infers an old switch or receipt',async t=>{
  const f=await fixture(t);
  f.sql.exec(`INSERT INTO salary_push_subscriptions(installation_id,user_id,endpoint,p256dh,auth,enabled,permission,created_at,updated_at)
    VALUES ('old','person','private','key','auth',0,'granted','2025','2025')`);
  const apply=()=>f.sql.exec(read('cloudflare/migrations/0013-push-monitor.sql'));
  apply();apply();
  const rows=f.sql.prepare('SELECT * FROM push_observations').all();
  assert.equal(rows.length,1);assert.equal(JSON.parse(rows[0].state).app,'unknown');
  assert.equal(f.sql.prepare('SELECT count(*) n FROM push_events').get().n,0);
});

test('real scheduled path, two devices, disabled rule, blocked device, real SW handler and admin readback',async t=>{
  const f=await fixture(t), tick=Date.parse('2026-09-28T10:00:00+08:00');
  t.mock.timers.setTime(tick);
  t.mock.method(webpush,'setVapidDetails',()=>{});
  for(const device of ['a','b','c']) {
    f.sql.prepare(`INSERT INTO salary_push_subscriptions(installation_id,user_id,endpoint,p256dh,auth,enabled,permission,created_at,updated_at)
      VALUES (?,'person',?,'key','auth',?,'granted','2025','2025')`).run(device,'https://example.test/'+device,device==='b'?0:1);
    f.sql.prepare("INSERT INTO salary_daily_push_rules(installation_id,enabled,updated_at) VALUES (?,?,'now')").run(device,device==='c'?0:1);
  }
  await observe(f.env.DB,'person','b',{...active,app:'off',subscription:'none'});
  for(let n=0;n<2;n++){
    const jobs=[];
    await worker.scheduled({scheduledTime:tick},f.env,{waitUntil:job=>jobs.push(job)});
    await Promise.all(jobs);
  }
  assert.equal(f.tokens.length,1);
  const before=await f.person();
  assert.equal(before.count,0);assert.equal(before.messages[0].kind,'salary_daily');
  assert.deepEqual(before.messages[0].attempts.map(a=>a.status).sort(),['未发送','未确认收到'].sort());
  const handlers={};
  vm.runInNewContext(read('sw.js'),{self:{addEventListener:(k,h)=>handlers[k]=h,registration:{showNotification:async()=>{}}},
    fetch:async(url,opts)=>receive(f.ctx(JSON.parse(opts.body),'','z')),Date});
  let done;
  handlers.push({data:{text:()=>webpush.sendNotification.mock.calls[0].arguments[1]},waitUntil:p=>done=p});
  await done;
  const result=await f.person();
  assert.equal(result.count,1);assert.equal(result.messages[0].attempts.length,2);
  assert.ok(result.messages[0].attempts.some(a=>a.reason==='设备通知已关'));
});

test('service worker persists failed receipt and retries original time once online',async()=>{
  const handlers={},store=new Map(),calls=[];
  const later=callback=>queueMicrotask(()=>queueMicrotask(callback));
  const db={close(){},transaction(){
    const tx={objectStore:()=>({put(row){store.set(row.token,row);return {};},
      delete(key){store.delete(key);return {};},getAll(){return {result:[...store.values()]};}})};
    later(()=>tx.oncomplete());return tx;
  }};
  const indexedDB={open(){const req={result:db};later(()=>req.onsuccess());return req;}};
  vm.runInNewContext(read('sw.js'),{indexedDB,self:{addEventListener:(k,h)=>handlers[k]=h,registration:{showNotification:async()=>{}}},
    fetch:async(url,opts)=>{calls.push(opts.body);if(calls.length===1)throw Error('offline');return {ok:true};}});
  const receipt=crypto.randomUUID();let done;
  handlers.push({data:{text:()=>JSON.stringify({receipt})},waitUntil:p=>done=p});await done;
  assert.equal(store.size,1);
  handlers.message({data:{type:'flush-push-receipts'},waitUntil:p=>done=p});await done;
  assert.equal(store.size,0);assert.equal(calls.length,2);assert.equal(calls[1],calls[0]);
});
