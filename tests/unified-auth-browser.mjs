// Local UI integration test. All APIs are fixtures; no real accounts or push sends.
// Run with WEEKDAY_PLAYWRIGHT_PATH and optionally WEEKDAY_BROWSER_EXECUTABLE.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, extname } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { DEFAULT_STATE } from '../scripts/config.js';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.WEEKDAY_PLAYWRIGHT_PATH || 'playwright');
const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const server = createServer(async (req, res) => {
  const pathname = decodeURIComponent(new URL(req.url, 'http://local').pathname);
  const path = resolve(root, '.' + (pathname === '/' ? '/index.html' : pathname));
  if (!path.startsWith(root + '/')) { res.writeHead(403).end(); return; }
  try {
    const body = await readFile(path);
    const type = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.jpg': 'image/jpeg' }[extname(path)] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type }); res.end(body);
  } catch { res.writeHead(404).end(); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;

const browser=await chromium.launch({headless:true,executablePath:process.env.WEEKDAY_BROWSER_EXECUTABLE});
try{
 for(const existing of [true,false]){
 const context=await browser.newContext({viewport:{width:390,height:844}});let loginCalls=0,registerCalls=0,failLogin=true;
 await context.route('**/*',async route=>{const u=new URL(route.request().url());if(u.origin!==origin)return route.abort();if(!u.pathname.startsWith('/api/'))return route.continue();let status=503,payload={error:'测试中未启用'};
 if(u.pathname==='/api/auth/session'){status=401;}
 if(u.pathname==='/api/auth/identify'){status=200;payload={phone:route.request().postDataJSON().phone,exists:existing};}
 if(u.pathname==='/api/auth/login'){loginCalls++;const b=route.request().postDataJSON();assert.equal(b.phone,'13800000002');assert.equal(b.password,'secret');status=401;payload={error:'手机号或密码错误'};}
 if(u.pathname==='/api/auth/register'){registerCalls++;const b=route.request().postDataJSON();assert.equal(b.password,'secret');status=503;payload={error:'模拟注册失败'};}
 return route.fulfill({status,json:payload});});
 const page=await context.newPage();await page.goto(origin);await page.locator('#accountPhoneInput').fill('13800000002');assert.equal(await page.locator('#loginPassword').isVisible(),true);assert.equal(await page.getByText('忘记密码',{exact:true}).isVisible(),true);assert.equal(await page.getByText('更换手机号',{exact:true}).count(),0);
 await page.locator('#loginPassword').fill('secret');await page.locator('#accountStartForm [type=submit]').click();
 if(existing){await page.locator('#accountStartState').filter({hasText:'手机号或密码错误'}).waitFor();assert.equal(loginCalls,1);assert.equal(await page.locator('#accountStartForm [type=submit]').isEnabled(),true);assert.equal(await page.locator('#accountSetupForm').isVisible(),false);await page.getByText('忘记密码',{exact:true}).click();assert.equal(await page.locator('dialog [name=phone]').inputValue(),'13800000002');await page.getByText('关闭',{exact:true}).click();}
 else{await page.locator('#accountSetupForm').waitFor();assert.equal(registerCalls,0);assert.equal(await page.locator('#setupPassword').inputValue(),'secret');await page.locator('#nicknameInput').fill('测试');await page.locator('#setupPasswordConfirm').fill('wrong');await page.locator('#accountSetupForm [type=submit]').click();await page.locator('#setupState').filter({hasText:'不一致'}).waitFor();assert.equal(registerCalls,0);await page.locator('#setupPasswordConfirm').fill('secret');await page.locator('#accountSetupForm [type=submit]').click();await page.locator('#setupState').filter({hasText:'模拟注册失败'}).waitFor();assert.equal(registerCalls,1);await page.getByText('返回登录',{exact:true}).click();assert.equal(await page.locator('#accountPhoneInput').inputValue(),'13800000002');}
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);console.log(existing?'PASS unified existing login/error/retry/recovery prefill':'PASS explicit registration, confirm mismatch, failed retry and back');await context.close();
 }
}finally{await browser.close();server.close();}
