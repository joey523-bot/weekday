const key='weekday:botanical-online:v1';
export const botanicalDay=(now=new Date())=>new Intl.DateTimeFormat('sv-SE').format(now);
export function validPlant(p){return p&&typeof p.title==='string'&&typeof p.summary==='string'&&typeof p.author==='string'&&typeof p.license==='string'&&['source','image','imageSource','licenseUrl'].every(k=>typeof p[k]==='string'&&/^https:\/\//.test(p[k]));}
export function readBotanicalCache(){try{const c=JSON.parse(localStorage.getItem(key));return validPlant(c?.plant)&&typeof c.day==='string'?c:null;}catch{return null;}}
export async function fetchBotanical(exclude='',{review=false}={}){
 const current=readBotanicalCache()?.plant;if(current)rememberPlant(current);
 const seen=review?[]:readSeen();
 const r=await fetch('/api/botanical/today?'+new URLSearchParams({exclude,seen:JSON.stringify(seen)}),{signal:AbortSignal.timeout(25000),cache:'no-store'});
 if(!r.ok){let data;try{data=await r.json();}catch{}const messages={NO_UNSEEN_PLANTS:'当前缓存没有未看过的花草，可以稍后换批重试，或回看已看过的。',SOURCE_RATE_LIMITED:'资料源访问受限，暂时无法补充新花草，请稍后再试。',SOURCE_RETRY_LATER:'资料正在补充或等待重试，请稍后再试。',SOURCE_UNAVAILABLE:'资料源暂时连接不上，当前花草仍保留。'};const e=Error(messages[data?.code]||'花草资料暂时连接不上');e.code=data?.code;e.retryAfter=data?.retryAfter;throw e;}const {plant,cached=false,collectedAt}=await r.json();
 if(!validPlant(plant)||plant.title===exclude||seen.includes(plantKey(plant)))throw Error('暂时没有新的花草');
 rememberPlant(plant);
 const value={day:botanicalDay(),plant,cached,collectedAt,review};let persisted=true;try{localStorage.setItem(key,JSON.stringify(value));}catch{persisted=false;}
 return {...value,persisted};
}

const historyKey='weekday:botanical-seen:v1';
export function plantKey(p){const id=p.recordSource?.match(/\/taxa\/(\d+)/)?.[1];return id?'inat:'+id:p.title;}
export function readSeen(){try{const a=JSON.parse(localStorage.getItem(historyKey));return Array.isArray(a)?a.filter(s=>typeof s==='string').slice(-500):[];}catch{return [];}}
export function rememberPlant(p){const seen=readSeen(),id=plantKey(p);if(!seen.includes(id))seen.push(id);try{localStorage.setItem(historyKey,JSON.stringify(seen.slice(-500)));}catch{}return seen.slice(-500);}
