// Run with node tools/income-preview.mjs. In-memory demo, no real auth, external
// services or push. An optional port argument of 0 selects a free loopback port.
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {extname} from 'node:path';
import {DEFAULT_STATE} from '../scripts/config.js';
import {pathToFileURL} from 'node:url';

export function demoState(){
  const state=structuredClone(DEFAULT_STATE);
  state.salary.amount='20,000 元';
  state.salary.day=5;
  state.preferences.clockout={enabled:true,mode:'flex',pushEnabled:true,records:{'2026-12-14':'09:30'}};
  return state;
}

export function previewServer(snapshot=demoState()) {
  let revision=1;
  return createServer(async(req,res)=>{
    const host='127.0.0.1:'+req.socket.localPort;
    if(req.headers.host!==host || (req.headers.origin && req.headers.origin!=='http://'+host))return res.writeHead(403).end();
    const path=new URL(req.url,'http://'+host).pathname;
    const json=v=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify(v));};
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Content-Security-Policy',"default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; worker-src 'none'; frame-ancestors 'none'");
    res.setHeader('Permissions-Policy','geolocation=()');
    try{
      if(path==='/api/auth/session')return json({user:{id:'income-demo',nickname:'本地预览'}});
      if(path==='/api/account/sync'){
        if(req.method==='PUT'){
          let input='';
          for await(const chunk of req){input+=chunk;if(input.length>256000)return res.writeHead(413).end();}
          const data=JSON.parse(input);
          if(data.baseRevision!==revision){res.statusCode=409;return json({conflict:true,revision});}
          snapshot=data.snapshot;revision++;
        }
        return json({snapshot,revision});
      }
      if(path.startsWith('/api/')){res.statusCode=503;return json({error:'演示环境未连接外部服务'});}
      const name=path==='/'?'/index.html':path;
      if(!/^\/(?:index\.html|manifest\.webmanifest|(?:assets|styles|scripts)\/[a-zA-Z0-9_./-]+)$/.test(name)||name.includes('..'))return res.writeHead(404).end();
      const type={'.js':'text/javascript','.css':'text/css','.html':'text/html','.svg':'image/svg+xml','.webmanifest':'application/manifest+json','.png':'image/png','.jpg':'image/jpeg'}[extname(name)];
      if(!type)return res.writeHead(404).end();
      let data=await readFile(new URL('..'+name,import.meta.url));
      if(name==='/index.html')data=data.toString().replace('</head>',`<script>
        const RealDate = Date, start=RealDate.now();
        window.Date=class extends RealDate{
          constructor(...args){super(...(args.length?args:[Date.now()]))}
          static now(){return RealDate.parse("2026-12-14T15:00:00+08:00")+RealDate.now()-start}
        };
        </script><style>.brand::after{content:"模拟 · 12/14";font-size:11px;letter-spacing:0;font-weight:400}</style></head>`);
      res.writeHead(200,{'Content-Type':type}).end(data);
    }catch{res.writeHead(404).end();}
  });
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  const server=previewServer();
  server.listen(Number(process.argv[2]||8798),'127.0.0.1',()=>console.log('http://127.0.0.1:'+server.address().port));
}
