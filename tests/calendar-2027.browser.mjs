import {createRequire} from 'node:module';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import assert from 'node:assert/strict';
const {chromium}=createRequire(import.meta.url)(process.env.WEEKDAY_PLAYWRIGHT_PATH || 'playwright');
const root=fileURLToPath(new URL('../',import.meta.url));
const server=createServer(async(req,res)=>{
 const p=decodeURIComponent(new URL(req.url,'http://local').pathname),file=path.resolve(root,'.'+(p==='/'?'/index.html':p));
 if(!file.startsWith(root)){res.writeHead(403).end();return;}
 try{const data=await readFile(file);res.setHeader('Content-Type',file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':file.endsWith('.png')?'image/png':'text/html');res.end(data);}catch{res.writeHead(404).end();}
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
let browser;
try{
 browser=await chromium.launch({channel:'chrome',headless:true});
 for(const [width,height,label] of [[1440,1000,'desktop'],[390,844,'phone']]){
  const page=await browser.newPage({viewport:{width,height},timezoneId:'Asia/Shanghai',serviceWorkers:'block'});
  await page.clock.setFixedTime(new Date('2026-12-07T12:00:00+08:00'));
  await page.route('**/*',r=>new URL(r.request().url()).hostname==='127.0.0.1'?r.continue():r.abort());
  await page.route('**/api/**',r=>{
   const p=new URL(r.request().url()).pathname;
   return r.fulfill({json:p.endsWith('/session')?{user:{id:'fixture',phone:'13800000000'}}:p.endsWith('/sync')?{snapshot:{salary:{day:5},preferences:{},reminders:[]},revision:1}:{}});
  });
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.locator('#salaryCountdown').waitFor({state:'visible'});
  assert.equal(await page.locator('#salaryCountdown').textContent(),'29');
  assert.equal(await page.locator('#salaryCountdownUnit').textContent(),'天');
  assert.match(await page.locator('#salaryDate').textContent(),/1月5日/);
  if(process.env.WEEKDAY_SCREENSHOT_DIR)await page.locator('.salary-snapshot').screenshot({path:path.join(process.env.WEEKDAY_SCREENSHOT_DIR,`payday-2027-${label}.png`)});
  await page.close();console.log(`PASS ${label}: actual app on Dec 7 shows Jan 5, 29 days`);
 }
}finally{await browser?.close();await new Promise(r=>server.close(r));}
