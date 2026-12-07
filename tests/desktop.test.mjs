import test from 'node:test';
import assert from 'node:assert/strict';
import {botanicalDay,validPlant,fetchBotanical,readBotanicalCache} from '../scripts/services/botanical.js';
import {additionalPlants} from '../functions/_utils/botanical-reserve.js';
import {onRequestGet} from '../functions/api/botanical/today.js';
const plant={title:'桂花',summary:'花草资料',source:'https://zh.wikipedia.org/wiki/桂花',image:'https://upload.wikimedia.org/test.jpg',imageSource:'https://commons.wikimedia.org/wiki/File:test',author:'Author',license:'CC BY-SA 4.0',licenseUrl:'https://creativecommons.org/licenses/by-sa/4.0/'};
test('online plant cache validates links, preserves daily selection, and rejects duplicate replacement',async()=>{
 const oldFetch=global.fetch,oldStorage=global.localStorage;const m=new Map();global.localStorage={getItem:k=>m.get(k),setItem:(k,v)=>m.set(k,v)};
 try{assert.match(botanicalDay(),/^\d{4}-\d{2}-\d{2}$/);assert.ok(validPlant(plant));assert.ok(!validPlant({...plant,image:'javascript:alert(1)'}));global.fetch=async()=>Response.json({plant});await fetchBotanical();assert.equal(readBotanicalCache().plant.title,'桂花');await assert.rejects(fetchBotanical('桂花'));global.fetch=async()=>{throw Error('offline')};await assert.rejects(fetchBotanical());assert.equal(readBotanicalCache().plant.title,'桂花');}finally{global.fetch=oldFetch;global.localStorage=oldStorage;}
});
test('online endpoint uses plant-only records, online summary and licensed photos; failures remain explicit',async()=>{
 const old=global.fetch;const record={id:123,name:'Osmanthus fragrans',preferred_common_name:'桂花',iconic_taxon_name:'Plantae',wikipedia_url:plant.source,wikipedia_summary:'<b>桂花</b>的来源摘要',default_photo:{id:4,license_code:'cc0',medium_url:plant.image,attribution_name:'Author'}};
 try{global.fetch=async()=>Response.json({results:[record]});let r=await onRequestGet({request:new Request('https://test/api/botanical/today')});assert.equal(r.status,200);assert.equal((await r.json()).plant.summary,'桂花的来源摘要');global.fetch=async()=>Response.json({results:[{...record,iconic_taxon_name:'Insecta'}]});r=await onRequestGet({request:new Request('https://test/api/botanical/today')});assert.equal(r.status,200);assert.equal((await r.json()).cached,true);global.fetch=async()=>{throw Error('offline')};r=await onRequestGet({request:new Request('https://test/api/botanical/today')});assert.equal(r.status,200);assert.equal((await r.json()).cached,true);}finally{global.fetch=old;}
});

test('first open during rate limit returns attributed real recovery content; shared backoff avoids more upstream calls',async()=>{
 const oldFetch=global.fetch,oldCaches=global.caches;let calls=0;const values=new Map();global.caches={default:{match:async key=>values.get(key.url)?.clone(),put:async(key,response)=>values.set(key.url,response.clone())}};
 global.fetch=async()=>{calls++;return new Response('',{status:429})};
 try{const first=await onRequestGet({request:new Request('https://test/api/botanical/today')});const a=await first.json();assert.equal(first.status,200);assert.equal(a.cached,true);assert.ok(validPlant(a.plant));assert.ok(a.collectedAt);const next=await onRequestGet({request:new Request('https://test/api/botanical/today?exclude='+encodeURIComponent(a.plant.title))});const b=await next.json();assert.notEqual(a.plant.title,b.plant.title);assert.equal(calls,1);}finally{global.fetch=oldFetch;global.caches=oldCaches;}
});

test('continuous browsing excludes history and reports exhaustion instead of silently repeating',async()=>{
 const oldFetch=global.fetch,oldCaches=global.caches;
 const pool=Array.from({length:12},(_,i)=>({...plant,title:'植物'+i,recordSource:'https://www.inaturalist.org/taxa/'+(1000+i)}));
 global.caches={default:{match:async key=>key.url.includes('online-pool-v3')?Response.json({plants:pool,savedAt:Date.now(),date:'2026-10-21'}):undefined,put:async()=>{}}};global.fetch=async()=>Response.json({results:[]});
 const {recoveryPlants:initial}=await import('../functions/_utils/botanical-cache.js');const seen=[...initial,...additionalPlants].map(p=>'inat:'+p.recordSource.split('/').at(-1));try{for(let i=0;i<12;i++){const r=await onRequestGet({request:new Request('https://test/api/botanical/today?seen='+encodeURIComponent(JSON.stringify(seen)))});const {plant:p}=await r.json();assert.ok(p);const key='inat:'+p.recordSource.split('/').at(-1);assert.ok(!seen.includes(key));seen.push(key);} // Recovery records remain eligible until viewed too.
 const {recoveryPlants}=await import('../functions/_utils/botanical-cache.js');seen.push(...recoveryPlants.map(p=>'inat:'+p.recordSource.split('/').at(-1)));
 const last=await onRequestGet({request:new Request('https://test/api/botanical/today?seen='+encodeURIComponent(JSON.stringify(seen)))});assert.equal(last.status,409);assert.equal((await last.json()).code,'NO_UNSEEN_PLANTS');
 }finally{global.fetch=oldFetch;global.caches=oldCaches;}
});

test('seen cache plus upstream failure is not reported as real exhaustion',async()=>{
 const old=global.fetch;const {recoveryPlants}=await import('../functions/_utils/botanical-cache.js');const seen=[...recoveryPlants,...additionalPlants].map(p=>'inat:'+p.recordSource.split('/').at(-1));const request=new Request('https://test/api/botanical/today?seen='+encodeURIComponent(JSON.stringify(seen)));
 try{global.fetch=async()=>new Response('',{status:429});let r=await onRequestGet({request});assert.equal(r.status,503);assert.equal((await r.json()).code,'SOURCE_RATE_LIMITED');global.fetch=async()=>{throw Error('offline')};r=await onRequestGet({request});assert.equal((await r.json()).code,'SOURCE_UNAVAILABLE');}finally{global.fetch=old;}
});
test('explicit review permits seen content without erasing discovery history',async()=>{
 const {rememberPlant,readSeen}=await import('../scripts/services/botanical.js');const oldFetch=global.fetch,oldStorage=global.localStorage;const m=new Map();global.localStorage={getItem:k=>m.get(k),setItem:(k,v)=>m.set(k,v)};const prior={...plant,title:'已看过'};
 try{rememberPlant(prior);global.fetch=async url=>{assert.deepEqual(JSON.parse(new URL(url,'https://test').searchParams.get('seen')),[]);return Response.json({plant:prior,cached:true})};await fetchBotanical('另一株',{review:true});assert.ok(readSeen().includes('已看过'));}finally{global.fetch=oldFetch;global.localStorage=oldStorage;}
});
test('unsuccessful online batches advance the search page instead of randomly rescanning old pages',async()=>{
 const oldFetch=global.fetch,oldCaches=global.caches;const state=new Map(),pages=[];global.caches={default:{match:async key=>key.url.includes('page-cursor')?state.get(key.url)?.clone():undefined,put:async(key,r)=>{if(key.url.includes('page-cursor'))state.set(key.url,r.clone())}}};global.fetch=async url=>{pages.push(new URL(url).searchParams.get('page'));return Response.json({results:[]})};
 try{for(let i=0;i<3;i++)await onRequestGet({request:new Request('https://test/api/botanical/today')});assert.deepEqual(pages,['23','24','25','26','27','28']);}finally{global.fetch=oldFetch;global.caches=oldCaches;}
});

test('after the entire October reserve is seen, rate limiting still permits every distinct new reserve species', async () => {
  const { recoveryPlants } = await import('../functions/_utils/botanical-cache.js');
  const { plantKey } = await import('../functions/_utils/botanical-source.js');
  const seen = new Set([...recoveryPlants.map(plantKey), 'inat:63512']);
  const titles = new Set([...recoveryPlants.map(p => p.title), '鸡爪槭']);
  const originalFetch = global.fetch;
  global.fetch = async () => new Response(null, {status:429});
  try {
    assert.ok(additionalPlants.length >= 80);
    for (let i = 0; i < additionalPlants.length; i++) {
      const params = new URLSearchParams({seen: JSON.stringify([...seen])});
      const response = await onRequestGet({request: new Request('https://test/api/botanical/today?' + params)});
      assert.equal(response.status, 200);
      const {plant} = await response.json();
      assert.ok(validPlant(plant));
      assert.ok(!seen.has(plantKey(plant)) && !titles.has(plant.title));
      seen.add(plantKey(plant));
      titles.add(plant.title);
    }
    const params = new URLSearchParams({seen: JSON.stringify([...seen])});
    const exhausted = await onRequestGet({request: new Request('https://test/api/botanical/today?' + params)});
    assert.equal((await exhausted.json()).code, 'SOURCE_RATE_LIMITED');
  } finally { global.fetch = originalFetch; }
});

test('background discovery fills the pool beyond both reserves even when the first search page contains only known species', async () => {
  const {recoveryPlants} = await import('../functions/_utils/botanical-cache.js');
  const {plantKey} = await import('../functions/_utils/botanical-source.js');
  const originalFetch = global.fetch, originalCaches = global.caches;
  const values = new Map(), pages = [];
  global.caches = {default:{match: async k => values.get(k.url)?.clone(), put: async(k,r)=>values.set(k.url,r.clone())}};
  const record = {id:123, preferred_common_name:'桂花',iconic_taxon_name:'Plantae',wikipedia_url:plant.source,wikipedia_summary:'桂花的来源摘要',default_photo:{id:4,license_code:'cc0',medium_url:plant.image,attribution_name:'Author'}};
  global.fetch = async input => {
    const url = new URL(input);
    if (url.searchParams.has('page')) {
      assert.equal(url.searchParams.get('taxon_id'), '47126');
      const page = url.searchParams.get('page'); pages.push(page);
      if (page === '23') return Response.json({results:[{...record,id:Number(plantKey(recoveryPlants[0]).slice(5))}]});
    }
    return Response.json({results:[record]});
  };
  try {
    let pending;
    const first = await onRequestGet({request:new Request('https://test/api/botanical/today'),waitUntil:p=>{pending=p;}});
    assert.equal(first.status,200);
    await pending;
    assert.deepEqual(pages,['23','24']);
    const ids = [...recoveryPlants,...additionalPlants].map(plantKey);
    const params = new URLSearchParams({seen:JSON.stringify(ids)});
    const next = await onRequestGet({request:new Request('https://test/api/botanical/today?'+params)});
    assert.equal(plantKey((await next.json()).plant),'inat:123');
  } finally { global.fetch=originalFetch; global.caches=originalCaches; }
});
