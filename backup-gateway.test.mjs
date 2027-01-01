import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import {join} from 'node:path';
import {createGatewayApp} from './backup-gateway.mjs';
import {createLanDiscovery} from './backup-lan-discovery.mjs';

test('discovery API protects access and runs independently of HTTP requests and Remote saves',async t=>{
 const root=await fs.mkdtemp(join(os.tmpdir(),'db-discovery-api-'));
 const discovery=createLanDiscovery({defaults:async()=>({mode:'bridge',cidr:'',source:'unavailable',gateway:'',interface:''}),discover:async({signal})=>new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true})),probe:async()=>true});
 const app=createGatewayApp({lanDiscovery:discovery,stateDir:join(root,'state'),tempDir:join(root,'tmp'),shares:{list:async()=>[]},engine:{status:async()=>({duplicity:{state:'ready'},rclone:{state:'ready'}}),stop:async()=>{},obscure:async()=> 'obscured'}});
 const server=http.createServer(app);await new Promise(r=>server.listen(0,'127.0.0.1',r));
 t.after(async()=>{await discovery.close();await app.locals.workflow.close();await new Promise(r=>server.close(r));await fs.rm(root,{recursive:true,force:true});});
 const origin='http://127.0.0.1:'+server.address().port,url=origin+'/app/duplicity-backup/api/',identity={'x-trim-userid':'1000','x-trim-isadmin':'true'};
 assert.equal((await fetch(url+'rclone/discovery/defaults')).status,401);
 assert.equal((await fetch(url+'rclone/discovery',{headers:{...identity,'x-trim-isadmin':'false'}})).status,403);
 const status=await fetch(url+'status',{headers:identity}),csrf=status.headers.get('X-DB-CSRF');
 const call=(path,body,extra={})=>fetch(url+path,{method:'POST',headers:{...identity,Origin:origin,'X-DB-CSRF':csrf,'Content-Type':'application/json',...extra},body:JSON.stringify(body)});
 const defaults=await fetch(url+'rclone/discovery/defaults',{headers:identity});assert.equal(defaults.status,200);assert.equal((await defaults.json()).source,'unavailable');
 assert.equal((await call('rclone/discovery',{cidr:'127.0.0.1/32',port:445},{'X-DB-CSRF':''})).status,403);
 assert.equal((await call('rclone/discovery',{cidr:'127.0.0.1/32',port:445},{Origin:'http://foreign.test'})).status,403);
 assert.equal((await call('rclone/discovery',{cidr:'127.0.0.1/32',port:445,password:'bad'})).status,400);
 const accepted=await (await call('rclone/discovery',{cidr:'127.0.0.1/32',port:445})).json();assert.equal(accepted.job.status,'discovering');
 const repeated=await (await call('rclone/discovery',{cidr:'127.0.0.2/32',port:445})).json();assert.equal(repeated.job.id,accepted.job.id);
 const current=await (await fetch(url+'rclone/discovery',{headers:identity})).json();assert.equal(current.job.status,'discovering');
 const config=await (await fetch(url+'rclone/remotes',{headers:identity})).json();
 assert.equal((await call('rclone/remotes',{name:'while-scanning',fields:{type:'smb',host:'127.0.0.1'},expectedRevision:config.revision})).status,200);
 assert.equal((await call('rclone/discovery/stop',{id:'stale'})).status,409);
 assert.equal((await (await call('rclone/discovery/stop',{id:accepted.job.id})).json()).job.status,'cancelled');
});
test('directory endpoint requires administrator and CSRF and cancels disconnected requests',async t=>{
 const root=await fs.mkdtemp(join(os.tmpdir(),'db-browse-api-')),started=Promise.withResolvers(),aborted=Promise.withResolvers();let wait=false;
 const app=createGatewayApp({stateDir:join(root,'state'),tempDir:join(root,'tmp'),shares:{list:async()=>[]},engine:{status:async()=>({}),stop:async()=>{},browseRclone:async({signal})=>{if(!wait)return [{name:'folder',path:'bucket/folder',selectable:true}];started.resolve();return new Promise((resolve,reject)=>signal.addEventListener('abort',()=>{aborted.resolve();reject(Object.assign(Error(),{code:'operation_interrupted'}));},{once:true}));}}});
 const server=http.createServer(app);await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(async()=>{await app.locals.workflow.close();await new Promise(r=>server.close(r));await fs.rm(root,{recursive:true,force:true});});
 const origin='http://127.0.0.1:'+server.address().port,url=origin+'/app/duplicity-backup/api/',identity={'x-trim-userid':'1000','x-trim-isadmin':'true'},status=await fetch(url+'status',{headers:identity}),csrf=status.headers.get('X-DB-CSRF');
 const revision=(await app.locals.workflow.importRclone(1000,{config:'[cloud]\ntype=s3\nsecret_access_key=SERVER-SECRET',names:['cloud'],expectedRevision:(await app.locals.workflow.rcloneRemotes()).revision})).revision;
 const body={path:'bucket',expectedRevision:revision},headers={...identity,Origin:origin,'Content-Type':'application/json','X-DB-CSRF':csrf};const post=extra=>fetch(url+'rclone/remotes/cloud/directories',{method:'POST',headers:{...headers,...extra},body:JSON.stringify(body)});
 assert.equal((await fetch(url+'rclone/remotes/cloud/directories',{method:'POST'})).status,401);assert.equal((await post({'x-trim-isadmin':'false'})).status,403);assert.equal((await post({'X-DB-CSRF':''})).status,403);assert.equal((await post({Origin:'https://foreign.test'})).status,403);
 const response=await post({});assert.equal(response.status,200);assert.deepEqual(await response.json(),{remote:'cloud',path:'bucket',revision,directories:[{name:'folder',path:'bucket/folder',selectable:true}]});
 wait=true;const req=http.request(url+'rclone/remotes/cloud/directories',{method:'POST',headers});req.on('error',()=>{});req.end(JSON.stringify(body));await started.promise;req.destroy();await aborted.promise;
});
test('gateway requires administrator identity, origin and session CSRF token',async t=>{
 const root=await fs.mkdtemp(join(os.tmpdir(),'db-api-'));const app=createGatewayApp({stateDir:join(root,'state'),tempDir:join(root,'tmp'),shares:{list:async()=>[],resolve:async()=>{throw Object.assign(new Error(),{code:'authorization_required',status:403});}},engine:{status:async()=>({duplicity:{state:'ready'},rclone:{state:'missing'}}),stop:async()=>{}}});
 const server=http.createServer(app);await new Promise((r,j)=>{server.once('error',j);server.listen(0,'127.0.0.1',r);});t.after(async()=>{await app.locals.workflow.close();await new Promise(r=>server.close(r));await fs.rm(root,{recursive:true,force:true});});
 const url='http://127.0.0.1:'+server.address().port+'/app/duplicity-backup/api/';
 assert.equal((await fetch(url+'status')).status,401);
 const headers={'x-trim-userid':'1000','x-trim-isadmin':'true'};const response=await fetch(url+'status',{headers});assert.equal(response.status,200);const csrf=response.headers.get('X-DB-CSRF');assert.match(csrf,/^[a-f0-9]{64}$/);
 const post=(extra)=>fetch(url+'targets',{method:'POST',headers:{...headers,'Content-Type':'application/json',...extra},body:JSON.stringify({name:'a',kind:'local',shareId:'missing',path:''})});
 assert.equal((await post({})).status,403);assert.equal((await post({Origin:'https://foreign.test','X-DB-CSRF':csrf})).status,403);
 assert.equal((await post({Origin:'http://127.0.0.1:'+server.address().port,'X-DB-CSRF':csrf})).status,403);
});
test('fnOS portless proxy Host accepts management ports with a user-bound CSRF token',async t=>{
 const root=await fs.mkdtemp(join(os.tmpdir(),'db-proxy-api-'));
 const app=createGatewayApp({stateDir:join(root,'state'),tempDir:join(root,'tmp'),shares:{list:async()=>[]},engine:{status:async()=>({}),stop:async()=>{}}});
 const server=http.createServer(app);await new Promise(r=>server.listen(0,'127.0.0.1',r));
 t.after(async()=>{await app.locals.workflow.close();await new Promise(r=>server.close(r));await fs.rm(root,{recursive:true,force:true});});
 const url='http://127.0.0.1:'+server.address().port+'/app/duplicity-backup/api/';
 const identity={'x-trim-userid':'1000','x-trim-isadmin':'true',Host:'nas.example.test'};
 // Node fetch discards a custom Host; use raw HTTP to model the fnOS proxy.
 const call=(path,method,headers,body)=>new Promise((resolve,reject)=>{
  const req=http.request(url+path,{method,headers:Object.fromEntries(Object.entries(headers).filter(([,v])=>v!==undefined))},res=>{
   let data='';res.on('data',chunk=>data+=chunk);res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,body:JSON.parse(data)}));
  });req.once('error',reject);req.end(body);
 });
 const response=await call('status','GET',identity),token=response.headers['x-db-csrf'];
 const post=extra=>call('targets','POST',{...identity,'Content-Type':'application/json','X-DB-CSRF':token,...extra},JSON.stringify({name:'proxy-test',kind:'native',url:'s3://test-bucket/archive'}));
 for(const origin of ['http://nas.example.test:5666','https://nas.example.test:5667']){
  const saved=await post({Origin:origin});assert.equal(saved.status,200);assert.equal(saved.body.name,'proxy-test');
 }
 const rejected=[
  {Origin:'http://foreign.test:5666'}, {Origin:'null'}, {Origin:'http://nas.example.test:5666/path'},
  {Origin:'http://nas.example.test:5666','X-DB-CSRF':'0'.repeat(64)},
  {Origin:'http://nas.example.test:5666','X-DB-CSRF':undefined},
  {Origin:'http://nas.example.test:5666','x-trim-userid':'1001'},
  {Origin:'http://nas.example.test:5666','Sec-Fetch-Site':'cross-site'},
  {Origin:'http://nas.example.test:5666','Sec-Fetch-Site':'same-site'},
  {Origin:'http://nas.example.test:5666',Host:'nas.example.test:9999'},
  {Origin:['http://nas.example.test:5666','http://nas.example.test:5666']},
  {Origin:'http://nas.example.test:5666','X-DB-CSRF':[token,token]},
  {Origin:'http://nas.example.test:5666','Sec-Fetch-Site':['same-origin','same-origin']},
 ];
 for(const headers of rejected){const result=await post(headers);assert.equal(result.status,403);assert.equal(result.body.error,'same_origin_required');}
 assert.equal((await call('targets','GET',identity)).body.length,2);
});
test('rclone management stays behind administrator and CSRF checks and redacts imported secrets',async t=>{
 const root=await fs.mkdtemp(join(os.tmpdir(),'db-rclone-api-'));const app=createGatewayApp({stateDir:join(root,'state'),tempDir:join(root,'tmp'),shares:{list:async()=>[]},engine:{status:async()=>({}),stop:async()=>{}}});
 const server=http.createServer(app);await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(async()=>{await app.locals.workflow.close();await new Promise(r=>server.close(r));await fs.rm(root,{recursive:true,force:true});});
 const origin='http://127.0.0.1:'+server.address().port,url=origin+'/app/duplicity-backup/api/',identity={'x-trim-userid':'1000','x-trim-isadmin':'true'};
 assert.equal((await fetch(url+'rclone/remotes')).status,401);assert.equal((await fetch(url+'rclone/remotes',{headers:{...identity,'x-trim-isadmin':'false'}})).status,403);
 const status=await fetch(url+'status',{headers:identity}),token=status.headers.get('X-DB-CSRF');const call=(path,body,extra={})=>fetch(url+path,{method:'POST',headers:{...identity,Origin:origin,'Content-Type':'application/json','X-DB-CSRF':token,...extra},body:JSON.stringify(body)});
 const config='[api]\ntype=s3\nsecret_access_key=API-SECRET';assert.equal((await call('rclone/import/preview',{config},{'X-DB-CSRF':''})).status,403);
 const preview=await (await call('rclone/import/preview',{config})).json();assert.equal(preview.remotes[0].name,'api');
 const imported=await (await call('rclone/import',{config,names:['api'],expectedRevision:preview.revision})).json();assert.equal(imported.remotes[0].name,'api');assert.equal(JSON.stringify(imported).includes('API-SECRET'),false);
});
