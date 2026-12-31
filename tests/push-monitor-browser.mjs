import {previewServer} from '../tools/income-preview.mjs';
import {createRequire} from 'node:module';
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
const {chromium}=createRequire(import.meta.url)(process.env.WEEKDAY_PLAYWRIGHT_PATH||'playwright');
const browser=await chromium.launch({headless:true,executablePath:process.env.WEEKDAY_BROWSER_EXECUTABLE});
const server=previewServer();
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const origin='http://127.0.0.1:'+server.address().port;
const dir='output/playwright/push-monitor';
await mkdir(dir,{recursive:true});
const today='2026-12-31';
const now=Date.parse(today+'T10:05:32+08:00');
const state={app:'on',permission:'granted',subscription:'active'};
const blank={id:'DEMO-003',phone:'138****0030',status:'状态未知',devices:[],alerts:[],messages:[],count:0};
const users=[
  {...blank,id:'DEMO-001',phone:'138****0010',status:'部分关闭',count:1,alerts:['设备 6f76a832 · 连续 3 次未确认收到'],
   devices:[{device:'设备 742afbaa',at:now,...state},{device:'设备 6f76a832',at:now,...state,permission:'denied'}],
   messages:[{id:'183b2fed11',kind:'clockout',received:now,counted:true,attempts:[
     {device:'设备 742afbaa',state,received:now,status:'已收到'},
     {device:'设备 6f76a832',state,received:null,status:'未确认收到',reason:'已受理，未收到设备回执'}]}]},
  {...blank,id:'DEMO-002',phone:'138****0020',status:'全部关闭'},blank
];
try {
  for (const width of [390,1440,320,400]) {
    const ctx=await browser.newContext({serviceWorkers:'block',viewport:{width,height:900}});
    const p=await ctx.newPage(), errors=[];
    let unread=true,checked=false;
    p.setDefaultTimeout(5000);
    p.on('pageerror',e=>errors.push(e.message));
    await p.route('**/*',r=>{
      const req=r.request(),url=new URL(req.url());
      if(url.origin!==origin)return r.abort();
      if(url.pathname!=='/api/admin/push-monitor')return r.continue();
      checked=true;
      if(width===400)return r.fulfill({status:403,json:{}});
      if(req.method()==='POST')unread=false;
      return r.fulfill({json:{users,today,date:url.searchParams.get('date')||today,earliest:'2026-12-02',unread}});
    });
    await p.goto(origin);
    await p.locator('[data-switch-view=settings]:visible').first().click();
    const entry=p.locator('#pushMonitorEntry');
    if(width===400){
      assert.ok(checked);assert.equal(await entry.count(),0);
      console.log('ordinary user hidden');await ctx.close();continue;
    }
    await p.locator('#pushMonitorEntry.pm-unread').waitFor();
    await entry.click();
    const root=p.locator('#pushMonitor'),items=root.locator('.pm-user');
    await items.first().waitFor();
    assert.equal(await items.count(),3);assert.equal(unread,false);
    assert.equal(await p.locator('.pm-unread').count(),0);
    for (const [i,total] of [[1,1],[2,1],[3,1],[4,2],[0,3]]) {
      await root.locator('[data-filter="'+i+'"]').click();assert.equal(await items.count(),total);
    }
    await items.first().locator('summary').first().click();
    assert.match(await items.first().innerText(),/未确认收到/);
    assert.ok(await root.evaluate(el=>[el,el.querySelector('.lifestyle-dialog-body')].every(n=>n.scrollWidth<=n.clientWidth+1)));
    await p.screenshot({path:dir+'/'+width+'.png',animations:'disabled'});
    await root.locator('input').fill('2026-12-30');
    await items.first().waitFor();
    await items.first().locator('summary').first().click();
    await items.first().getByText('当日结束时已知状态').waitFor();
    await root.locator('[data-close-dialog]').click();
    await entry.click();await items.first().waitFor();
    assert.equal(await root.locator('input').inputValue(),today);
    assert.deepEqual(errors,[]);
    console.log('monitor PASS',width);await ctx.close();
  }
} finally {server.close();await browser.close();}
