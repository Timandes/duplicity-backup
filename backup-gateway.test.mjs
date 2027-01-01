import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import {join} from 'node:path';
import {createStore} from './backup-store.mjs';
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
 const status=await fetch(url+'status',{headers:identity}),csrf=status.headers.get('X-DB-CSRF'),instance=(await status.json()).configurationInstance;
 const call=(path,body,extra={})=>fetch(url+path,{method:'POST',headers:{...identity,Origin:origin,'X-DB-CSRF':csrf,'X-DB-Instance':instance,'Content-Type':'application/json',...extra},body:JSON.stringify(body)});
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
 const origin='http://127.0.0.1:'+server.address().port,url=origin+'/app/duplicity-backup/api/',identity={'x-trim-userid':'1000','x-trim-isadmin':'true'},status=await fetch(url+'status',{headers:identity}),csrf=status.headers.get('X-DB-CSRF'),instance=(await status.json()).configurationInstance;
 const revision=(await app.locals.workflow.importRclone(1000,{config:'[cloud]\ntype=s3\nsecret_access_key=SERVER-SECRET',names:['cloud'],expectedRevision:(await app.locals.workflow.rcloneRemotes()).revision})).revision;
 const body={path:'bucket',expectedRevision:revision},headers={...identity,Origin:origin,'Content-Type':'application/json','X-DB-CSRF':csrf,'X-DB-Instance':instance};const post=extra=>fetch(url+'rclone/remotes/cloud/directories',{method:'POST',headers:{...headers,...extra},body:JSON.stringify(body)});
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
 const post=(extra)=>fetch(url+'targets',{method:'POST',headers:{...headers,'Content-Type':'application/json',...extra},body:JSON.stringify({name:'a',type:'duplicity',ext:{schemaVersion:1,location:{kind:'local',shareId:'missing',path:''}}})});
 assert.equal((await post({})).status,403);assert.equal((await post({Origin:'https://foreign.test','X-DB-CSRF':csrf})).status,403);
 assert.equal((await post({Origin:'http://127.0.0.1:'+server.address().port,'X-DB-CSRF':csrf,'X-DB-Instance':(await response.json()).configurationInstance})).status,403);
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
 const post=extra=>call('targets','POST',{...identity,'Content-Type':'application/json','X-DB-CSRF':token,'X-DB-Instance':response.body.configurationInstance,...extra},JSON.stringify({name:'proxy-test',type:'duplicity',ext:{schemaVersion:1,location:{kind:'native',url:'s3://test-bucket/archive'}}}));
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
 const status=await fetch(url+'status',{headers:identity}),token=status.headers.get('X-DB-CSRF'),instance=(await status.json()).configurationInstance;const call=(path,body,extra={})=>fetch(url+path,{method:'POST',headers:{...identity,Origin:origin,'Content-Type':'application/json','X-DB-CSRF':token,'X-DB-Instance':instance,...extra},body:JSON.stringify(body)});
 const config='[api]\ntype=s3\nsecret_access_key=API-SECRET';assert.equal((await call('rclone/import/preview',{config},{'X-DB-CSRF':''})).status,403);
 const preview=await (await call('rclone/import/preview',{config})).json();assert.equal(preview.remotes[0].name,'api');
 const imported=await (await call('rclone/import',{config,names:['api'],expectedRevision:preview.revision})).json();assert.equal(imported.remotes[0].name,'api');assert.equal(JSON.stringify(imported).includes('API-SECRET'),false);
});
import {setTimeout as delay} from 'node:timers/promises';
import {encodeConfigPackage,decodeConfigPackage,packageLimit} from './backup-config-package.mjs';
import {entity,chain,taskBody} from './test-fixtures/entities.mjs';

async function serving(t){
 const root=await fs.mkdtemp(join(os.tmpdir(),'db-config-api-'));
 const store=createStore({stateDir:join(root,'state')});
 const app=createGatewayApp({store,tempDir:join(root,'tmp'),shares:{},engine:{status:async()=>({duplicity:{state:'missing'},rclone:{state:'missing'}}),stop:async()=>{}}});
 const server=http.createServer(app);
 await new Promise((resolve,reject)=>{server.on('error',reject);server.listen(0,'127.0.0.1',resolve);});
 t.after(async()=>{await app.locals.workflow.close();await new Promise(r=>server.close(r));await fs.rm(root,{recursive:true,force:true});});
 const origin='http://127.0.0.1:'+server.address().port,url=origin+'/app/duplicity-backup/api/';
 const identity={'x-trim-userid':'1000','x-trim-isadmin':'true'};
 const token=async user=>(await fetch(url+'status',{headers:{...identity,'x-trim-userid':user}})).headers.get('X-DB-CSRF');
 const instance=(await (await fetch(url+'status',{headers:identity})).json()).configurationInstance;
 const headers={...identity,Origin:origin,'X-DB-CSRF':await token('1000'),'X-DB-Instance':instance};
 const call=(path,body,extra={},method=body===undefined?'GET':'POST')=>fetch(url+path,{method,headers:{...headers,'Content-Type':Buffer.isBuffer(body)?'application/octet-stream':'application/json',...extra},body:Buffer.isBuffer(body)?body:JSON.stringify(body)});
 const json=async(...args)=>{const response=await call(...args);const value=await response.json();assert.equal(response.status,200,JSON.stringify(value));return value;};
 return {json,call,url,headers,token,flow:app.locals.workflow,store,server};
}
test('canonical task execution streams UID-bound encrypted Chinese filename downloads and guarded configuration takeover',async t=>{
 const {json,call,token,headers}=await serving(t),password='synthetic-export-key';
 const source=await json('sources',entity('self-config',{scope:'complete-takeover'}));
 const archive=await json('processors',entity('archive',{direction:'pack',format:'json'}));
 const seal=await json('processors',entity('encryption',{direction:'encrypt',format:'aes-256-gcm',credential:password}));
 const processor=await json('processors',chain(archive.id,seal.id));
 assert.doesNotMatch(JSON.stringify(await json('processors')),/synthetic-export-key/);
 const target=await json('targets',entity('download',{fileName:'配置 1 (a).bin'}));
 const task=await json('tasks',taskBody(source.id,processor.id,target.id,{type:'export-config'}));
 for(const path of ['backup','restore'])assert.equal((await call('tasks/'+task.id+'/'+path,{expectedRevision:1})).status,404);
 for(const [path,id] of [['sources',source.id],['processors',seal.id]])assert.equal((await call(path+'/'+id,{expectedRevision:1},{},'DELETE')).status,409);
 const requested=await json('tasks/'+task.id+'/execute',{expectedRevision:1});
 let run;
 for(let i=0;i<300;i++){
  [run]=await json('tasks/'+task.id+'/runs');
  if(run.id===requested.id&&run.state==='succeeded')break;
  await delay(10);
 }
 assert.equal(run.state,'succeeded',JSON.stringify(run));
 const download={token:run.result.downloadToken},other={'x-trim-userid':'1001','X-DB-CSRF':await token('1001')};
 assert.equal((await call('download',download,other)).status,404);
 assert.equal((await call('download',download,{'X-DB-CSRF':''})).status,403);
 const response=await call('download',download);
 assert.equal(response.status,200);
 assert.match(response.headers.get('content-disposition'),/^attachment; filename="[ -~]+"; filename\*=UTF-8''%E9%85%8D%E7%BD%AE%201%20%28a%29.bin$/);
 assert.match(response.headers.get('cache-control'),/no-store/);assert.equal(Number(response.headers.get('content-length')),run.result.size);
 const bytes=Buffer.from(await response.arrayBuffer());
 assert.equal((await decodeConfigPackage(bytes,password)).tasks[0].id,task.id);
 const upload='config/import/upload';
 for(const [extra,status] of [[{'x-trim-isadmin':'false'},403],[{'X-DB-CSRF':''},403],[{Origin:'http://foreign.test'},403],[{'Content-Encoding':'gzip'},415],[{'Content-Type':'text/plain'},415]]){
  assert.equal((await call(upload,bytes,extra)).status,status);
 }
 const {uploadId}=await json(upload,bytes);
 assert.equal((await call('config/import/preview',{uploadId,password},other)).status,409);
 const info=await json('config/import/preview',{uploadId,password});
 assert.equal(info.counts.tasks,1);assert.doesNotMatch(JSON.stringify(info),/synthetic-export-key/);
 const accepted=await json('config/import/apply',{token:info.token});assert.equal(accepted.state,'running');
 let result;
 for(let i=0;i<300;i++){
  ({operation:result}=await json('config/import/status'));if(result?.state!=='running')break;
  await delay(10);
 }
 assert.equal(result.operationId,accepted.operationId);assert.equal(result.state,'succeeded');
 headers['X-DB-Instance']=(await json('status')).configurationInstance;
 assert.deepEqual(await json('tasks/'+task.id+'/runs'),[]);
 assert.equal((await call('download',download)).status,404);
});
test('binary upload accepts more than the JSON limit and rejects excessive declared lengths before body reads',async t=>{
 const {url,headers,call}=await serving(t),path='config/import/upload';
 assert.equal((await call(path,Buffer.alloc(150000))).status,200);
 const code=await new Promise((resolve,reject)=>{
  const request=http.request(url+path,{method:'POST',headers:{...headers,'Content-Type':'application/octet-stream','Content-Length':packageLimit+1}},res=>{res.resume();resolve(res.statusCode);request.destroy();});
  request.on('error',reject);request.setTimeout(3000,()=>request.destroy(Error('waited for oversized input')));request.flushHeaders();
 });
 assert.equal(code,413);
});

test('an accepted import survives loss of the HTTP response and retries keep its operation identity',async t=>{
 const {flow,json,url,headers}=await serving(t),password='synthetic';
 const bytes=await encodeConfigPackage({schemaVersion:3,sources:[],processors:[],targets:[],tasks:[],generations:[],remoteConfigs:[],rcloneDefinitions:[],settings:{scheduledConcurrency:6}},password);
 const {uploadId}=await json('config/import/upload',bytes);
 const {token}=await json('config/import/preview',{uploadId,password});
 const accepted=Promise.withResolvers(),finish=Promise.withResolvers(),bind=flow.forInstance;
 t.mock.method(flow,'forInstance',instance=>{
  const scoped=bind(instance);
  return {...scoped,applyConfig:async(...args)=>{
   const result=await scoped.applyConfig(...args);
   accepted.resolve(result);await finish.promise;return result;
  }};
 });
 const request=http.request(url+'config/import/apply',{method:'POST',headers:{...headers,'Content-Type':'application/json'}});
 request.on('error',()=>{});request.end(JSON.stringify({token}));
 const first=await accepted.promise;
 request.destroy();finish.resolve();
 for(let i=0;i<200;i++){
  const {operation}=await json('config/import/status');
  if(operation?.state==='succeeded')break;
  await delay(10);
 }
 const {operation}=await json('config/import/status');
 assert.equal(operation.state,'succeeded');assert.equal(operation.operationId,first.operationId);
 const current={'X-DB-Instance':(await json('status')).configurationInstance};
 assert.deepEqual(await json('settings',undefined,current),{scheduledConcurrency:6});
 await json('settings',{scheduledConcurrency:4},current,'PUT');
 assert.deepEqual(await json('config/import/apply',{token}),operation);
 assert.deepEqual(await json('settings',undefined,current),{scheduledConcurrency:4});
});

test('an idle HTTP client cannot edit, execute or schedule an imported fork with identical IDs, revisions and generation',async t=>{
 const {json,call,headers,store,url,server}=await serving(t);
 const source=await json('sources',entity('self-config',{scope:'complete-takeover'}));
 const archive=await json('processors',entity('archive',{direction:'pack',format:'json'}));
 const seal=await json('processors',entity('encryption',{direction:'encrypt',format:'aes-256-gcm',credential:'private'}));
 const processor=await json('processors',chain(archive.id,seal.id));
 const target=await json('targets',entity('file',{location:{kind:'native',url:'s3://synthetic/archive'}}));
 const body=taskBody(source.id,processor.id,target.id,{type:'export-config'});
 const task=await json('tasks',body),path='tasks/'+task.id;
 const schedule={mode:'cron',timeZone:'UTC',enabled:true,expression:'0 0 * * *'};
 const saved=await json(path+'/schedule',{expectedRevision:task.revision,schedule},{},'PUT');
 const expectedRevision=saved.revision;
 const snapshot=await store.exportPrivate(),password='synthetic';
 snapshot.tasks[0].name='Imported fork';
 assert.doesNotMatch(JSON.stringify(snapshot),/configurationInstance/);
 const {uploadId}=await json('config/import/upload',await encodeConfigPackage(snapshot,password));
 const {token}=await json('config/import/preview',{uploadId,password});
 // The gateway sees these headers before maintenance, but cannot admit
 // the write until the rest of the body arrives after replacement.
 const arrived=Promise.withResolvers(),done=Promise.withResolvers();
 server.once('request',()=>arrived.resolve());
 const delayed=http.request(url+'settings',{method:'PUT',headers:{...headers,'Content-Type':'application/json'}},res=>{
  res.resume();done.resolve(res.statusCode);
 });
 t.after(()=>delayed.destroy());
 delayed.on('error',done.reject);delayed.write('{"scheduledConcurrency":');await arrived.promise;
 const original=await json('config/import/apply',{token});
 let operation;
 for(let i=0;i<300;i++){
  ({operation}=await json('config/import/status'));if(operation?.state!=='running')break;
  await delay(10);
 }
 assert.equal(operation.state,'succeeded');
 delayed.end('7}');assert.equal(await done.promise,409);
 const newer=(await json('status')).configurationInstance;
 assert.match(newer,/^[0-9a-f-]{36}$/);assert.notEqual(newer,headers['X-DB-Instance']);
 const fresh={'X-DB-Instance':newer};
 assert.equal((await json('config/import/apply',{token})).operationId,original.operationId);
 for(const [route,data,method,extra] of [
  ['tasks',undefined,'GET'],[path,{...body,name:'stale',expectedRevision},'PUT'],
  [path+'/execute',{expectedRevision},'POST'],[path+'/schedule',{expectedRevision,schedule},'PUT'],
  ['config/import/apply',{token},'POST',fresh]
 ]){
  const response=await call(route,data,extra,method);
  assert.equal(response.status,409,route);assert.deepEqual(await response.json(),{error:'configuration_instance_changed'});
 }
 const [imported]=await json('tasks',undefined,fresh);
 assert.equal(imported.name,'Imported fork');assert.equal(imported.revision,expectedRevision);
 assert.equal(imported.generationId,task.generationId);assert.equal(imported.schedule.enabled,false);
 assert.deepEqual(await json('settings',undefined,fresh),{scheduledConcurrency:2});
 assert.deepEqual(await json(path+'/runs',undefined,fresh),[]);
 const reviewed=await json(path+'/schedule',{expectedRevision,schedule},fresh,'PUT');
 assert.equal(reviewed.schedule.enabled,true);
});
test('gateway rejects omitted and duplicate instance preconditions even with valid CSRF',async t=>{
 const {headers,url}=await serving(t),{'X-DB-Instance':id,...base}=headers;
 for(const extra of [{},{'X-DB-Instance':[id,id]}]){
  const result=await new Promise((resolve,reject)=>{
   const request=http.request(url+'settings',{method:'PUT',headers:{...base,...extra,'Content-Type':'application/json'}},res=>{res.resume();resolve(res.statusCode);});
   request.on('error',reject);request.end('{"scheduledConcurrency":6}');
  });
  assert.equal(result,409);
 }
});
