import {previewServer,demoState} from '../tools/income-preview.mjs';
import {createRequire} from 'node:module';
import assert from 'node:assert/strict';
const {chromium}=createRequire(import.meta.url)(process.env.WEEKDAY_PLAYWRIGHT_PATH||'playwright');
const browser=await chromium.launch({headless:true,executablePath:process.env.WEEKDAY_BROWSER_EXECUTABLE});
const errors=[];
async function run(snapshot,fn) {
  const server=previewServer(snapshot);
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const origin='http://127.0.0.1:'+server.address().port;
  const ctx=await browser.newContext({timezoneId:'Asia/Shanghai',serviceWorkers:'block',viewport:{width:390,height:844}});
  await ctx.route('**/*',r=>r.request().url().startsWith(origin)?r.continue():r.abort());
  const p=await ctx.newPage();p.setDefaultTimeout(4500);
  p.on('pageerror',e=>{errors.push(e.message);console.error(e.message)});
  try{
    await p.goto(origin);await p.waitForSelector('#homeClockout');
    await p.waitForTimeout(400);
    await fn(p,origin);
    assert.deepEqual(errors,[]);
  }catch(e){
    console.log((await p.locator('body').innerText()).slice(0,650));
    await p.screenshot({path:'/private/tmp/earn-err.png'});throw e;
  }finally{await ctx.close();server.close();}
}
const shot=(p,name)=>p.screenshot({path:'/private/tmp/earn-review-'+name+'.png',animations:'disabled'});
const close=(p,id)=>p.locator('#'+id+' [data-close-dialog]').first().click();
const sync=async p=>(await (await p.request.get(new URL('/api/account/sync',p.url()).href)).json()).snapshot.preferences.clockout;

try{
  await run(demoState(),async(p,origin)=>{
    const q=s=>p.locator(s), click=async s=>q(s).first().click(),txt=s=>q(s).innerText();
    assert.match(await txt('.income-today'),/%/);
    assert.doesNotMatch(await txt('.with-income'),/¥/);
    await shot(p,'phone');
    await click('.with-income .income-eye');
    const before=await q('.income-cell strong').allTextContents();
    assert.ok(before.every(v=>v.startsWith('¥')));
    await p.waitForTimeout(1200);
    assert.ok((await q('.income-cell strong').allTextContents()).every((v,i)=>v!==before[i]));
    await shot(p,'visible');
    for(const width of [320,390,768,1090,1100,1440]){
      await p.setViewportSize({width,height:900});
      const boxes=await p.evaluate(()=>['.income-today','#homeClockout','.income-month','.salary-snapshot'].map(s=>{
        const e=document.querySelector(s),b=e.getBoundingClientRect();
        return [b.x,b.y,e.scrollWidth-e.clientWidth];
      }));
      const [a,b,c,d]=boxes;
      const salary=await p.locator('.salary-snapshot').evaluate(el=>['.salary-snapshot__header','#salaryCountdown','#salaryDate'].map(s=>el.querySelector(s).getBoundingClientRect().y));
      assert.ok(salary[0]<salary[1]&&salary[1]<salary[2]);
      console.log('layout PASS',width);
      assert.ok(boxes.every(x=>x[2]<=1));
      if(width<1100)assert.ok(a[1]===b[1]&&c[1]===d[1]&&a[0]<b[0]&&a[1]<c[1]);
      else assert.ok(d[0]<a[0]&&a[0]<c[0]&&c[0]<b[0]&&a[1]===d[1]);
      if(width===320||width===1440)await shot(p,String(width));
    }
    await click('.income-month');await q('#incomeDetail .income-days').waitFor();
    await close(p,'incomeDetail');
    await p.setViewportSize({width:390,height:844});
    await p.reload();await q('.income-today').waitFor();
    assert.doesNotMatch(await txt('.with-income'),/¥/);
    await click('.income-today');assert.doesNotMatch(await txt('#incomeDetail'),/¥/);await close(p,'incomeDetail');
    await click('#homeClockout');await click('[data-add-leave]');
    const preview=()=>txt('.leave-summary');
    assert.match(await preview(),/16:30 可下班/);await shot(p,'leave');
    await click('[name=kind][value=unpaid]');assert.match(await preview(),/6小时/);
    await click('#leaveDialog [type=submit]');await q('#leaveDialog').waitFor({state:'hidden'});
    assert.equal((await sync(p)).earnings.leave.length,1);
    assert.match(await txt('#clockoutDetail'),/16:30可下班/);
    await p.reload();await click('#homeClockout');await click('[data-edit-leave]');
    assert.ok(await q('[name=kind][value=unpaid]').isChecked());
    await click('[name=kind][value=paid]');await click('#leaveDialog [type=submit]');
    await click('[data-add-leave]');assert.match(await txt('.leave-error'),/重叠/);
    await click('[name=mode][value=range]');await q('#leaveDialog [name=start]').fill('11:30');await q('#leaveDialog [name=end]').fill('13:30');
    assert.match(await preview(),/1小时/);await click('#leaveDialog [type=submit]');
    await q('#leaveDialog').waitFor({state:'hidden'});assert.equal((await sync(p)).earnings.leave.length,2);
    const adjust=q('#clockoutDetail details').filter({hasText:'调整这一天'});
    await adjust.locator('summary').click();
    await adjust.locator('[name=d-end]').fill('14:00');
    await adjust.locator('[type=submit]').click();
    await adjust.locator('[data-clock-feedback]').filter({hasText:'重叠'}).waitFor();
    assert.equal((await sync(p)).dates['2026-12-14'],undefined);
    await adjust.locator('summary').click();
    await click('[data-revoke]');await click('[data-confirm-revoke]');await q('#leaveRevoke').waitFor({state:'hidden'});
    assert.equal((await sync(p)).earnings.leave.length,1);
    await click('[data-add-leave]');await click('[name=span][value=many]');
    await q('#leaveDialog [name=from]').fill('2026-12-18');await q('#leaveDialog [name=to]').fill('2026-12-21');
    assert.match(await preview(),/2 个工作日/);await shot(p,'many');
    await click('#leaveDialog [type=submit]');await q('#leaveDialog').waitFor({state:'hidden'});
    assert.match(await txt('#clockoutDetail'),/全天休假/);
    const other=await p.context().browser().newPage({viewport:{width:1366,height:900},serviceWorkers:'block'});
    await other.route('**/*',r=>r.request().url().startsWith(origin)?r.continue():r.abort());
    await other.goto(origin);await other.locator('#homeClockout').click();
    await other.locator('[data-clock-date]').fill('2026-12-21');
    assert.match(await other.locator('#clockoutDetail').innerText(),/全天休假/);
    await other.close();
    await click('[data-revoke]');await click('[data-confirm-revoke]');await q('#leaveRevoke').waitFor({state:'hidden'});
    assert.equal((await sync(p)).earnings.leave.length,1);
    // The same release and account must expose both features on both layouts.
    await close(p,'clockoutDetail');
    const saved = await sync(p);
    for (const width of [390,1440]) {
      await p.setViewportSize({width,height:844});
      await click('[data-switch-view=settings]:visible');
      await click('[data-open-dialog=imageStudioDialog]');
      await q('#imageStudioDialog[open]').waitFor();
      assert.ok(await q('#imageStudioDialog [data-tool]').count() >= 4);
      await close(p,'imageStudioDialog');
      await click('[data-switch-view=overview]:visible');
      await q('.income-today:visible').waitFor();
      await click('#homeClockout');
      await q('[data-add-leave]').waitFor();
      await close(p,'clockoutDetail');
      assert.deepEqual(await sync(p),saved);
    }
    console.log('PASS image studio, earnings and leave coexist without changing attendance');
    console.log('PASS existing account, visibility, ticking, leave, overlap, multiple days and second device');
  });
  const fresh=demoState();delete fresh.preferences.clockout;fresh.salary.amount='';
  await run(fresh,async p=>{
    await p.locator('.income-today').click();await p.locator('#salaryAmountInput').fill('12,000 元');
    await p.locator('#salaryForm [type=submit]').click();await close(p,'settingsSalary');
    await p.locator('[data-switch-view=settings]:visible').first().click();
    const open=()=>p.locator('[data-open-dialog=clockoutSettings]').click();
    await open();
    assert.ok(await p.locator('[name=checkin]').isChecked());
    assert.equal(await p.locator('[name=lunchStart]').inputValue(),'12:00');
    await p.locator('[name=checkin]').uncheck();
    await p.locator('[name=lunchEnd]').fill('13:30');
    await p.locator('#clockoutSettings [type=submit]').click();
    await p.locator('#clockoutSettings [data-clock-feedback]').filter({hasText:'已保存并同步'}).waitFor();
    await p.reload();await p.locator('[data-switch-view=settings]:visible').first().click();await open();
    assert.equal(await p.locator('[name=lunchEnd]').inputValue(),'13:30');
    assert.ok(!await p.locator('[name=checkin]').isChecked());
    assert.ok(await p.locator('[name=pushEnabled]').isChecked());
    assert.equal((await sync(p)).earnings.checkin,false);
    console.log('PASS new account, no salary, first defaults, separate toggles and reopen');
  });
}finally{await browser.close()}
