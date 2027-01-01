import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs/promises';import os from 'node:os';import {join} from 'node:path';import http from 'node:http';
import {createStore} from './backup-store.mjs';import {createWorkflow} from './backup-workflow.mjs';import {createGatewayApp,PREFIX} from './backup-gateway.mjs';import {startProxy} from './docker/proxy.mjs';
async function fixture(t){
 const root=await fs.mkdtemp(join(os.tmpdir(),'db-connection-')),store=createStore({stateDir:join(root,'state')}),calls=[];
 const engine={status:async()=>({duplicity:{state:'missing'},rclone:{state:'ready'}}),stop:async()=>{},testRclone:async args=>{calls.push(args);},run:async()=>assert.fail('must not run Duplicity')};
 const flow=createWorkflow({store,engine,shares:{list:async()=>[]},tempDir:join(root,'tmp')});t.after(async()=>{await flow.close();await fs.rm(root,{recursive:true,force:true});});
 await flow.importRclone(1000,{config:'[cloud]\ntype=s3\nsecret_access_key=PRIVATE\n[incomplete]\ntype=sftp\nhost=nas.example\n',names:['cloud','incomplete'],expectedRevision:(await flow.rcloneRemotes()).revision});
 return {root,store,engine,flow,calls,revision:(await flow.rcloneRemotes()).revision};
}
test('standalone test works with zero targets tasks and missing Duplicity',async t=>{
 const f=await fixture(t);f.engine.status=async()=>assert.fail('probe must not discover Duplicity');
 for(const [path,want] of [[undefined,''],['/',''],['bucket/照片 folder','bucket/照片 folder']]){
  const result=await f.flow.testRclone(1000,'cloud',{expectedRevision:f.revision,...(path===undefined?{}:{path})});
  assert.deepEqual({...result,testedAt:undefined},{state:'readable',remote:'cloud',path:want,testedAt:undefined});assert.ok(Number.isFinite(Date.parse(result.testedAt)));
  assert.equal(f.calls.at(-1).path,want);assert.equal(f.calls.at(-1).remote,'cloud');assert.match(f.calls.at(-1).config,/\[cloud\]/);assert.doesNotMatch(f.calls.at(-1).config,/\[incomplete\]/);
 }
 assert.deepEqual(await f.store.listTasks(),[]);assert.deepEqual(await f.store.listTargets(),[]);
});
test('standalone composite tests freeze the complete selected closure without unrelated secrets',async t=>{
 const f=await fixture(t);
 await f.flow.importRclone(1000,{config:'[alias]\ntype=alias\nremote=encrypted:\n[encrypted]\ntype=crypt\nremote=pool:\npassword=CRYPT-KEY\n[pool]\ntype=union\nupstreams=left: right:\n[left]\ntype=sftp\nhost=left.example\nknown_hosts=left.example ssh-ed25519 LEFT\n[right]\ntype=sftp\nhost=right.example\nknown_hosts=right.example ssh-ed25519 RIGHT\n',names:['alias','encrypted','pool','left','right'],expectedRevision:f.revision});
 const revision=(await f.flow.rcloneRemotes()).revision;
 await f.flow.testRclone(1000,'alias',{expectedRevision:revision,path:'backups'});
 const config=f.calls.at(-1).config;
 for(const name of ['alias','encrypted','pool','left','right'])assert.ok(config.includes('['+name+']'));
 assert.match(config,/LEFT/);assert.match(config,/RIGHT/);assert.doesNotMatch(config,/PRIVATE|\[cloud\]|\[incomplete\]/);
 assert.deepEqual(await f.store.listTargets(),[]);assert.deepEqual(await f.store.listTasks(),[]);
});
test('invalid requests and stale missing or incomplete remotes never launch a probe',async t=>{
 const f=await fixture(t),body={expectedRevision:f.revision};
 for(const path of ['../x','/absolute','a//b','remote:x','a\\b','-option',null,42])await assert.rejects(f.flow.testRclone(1000,'cloud',{...body,path}),{code:'invalid_path'});
 await assert.rejects(f.flow.testRclone(1000,'cloud',{...body,config:'PRIVATE'}),{code:'invalid_rclone_config'});
 await assert.rejects(f.flow.testRclone(1000,'cloud',{expectedRevision:'stale'}),{code:'rclone_changed'});
 await assert.rejects(f.flow.testRclone(1000,'missing',body),{code:'rclone_remote_missing'});
 await assert.rejects(f.flow.testRclone(1000,'incomplete',body),{code:'rclone_not_ready'});assert.equal(f.calls.length,0);
});
test('config edits are excluded during testing and externally changed bytes invalidate the result',async t=>{
 const f=await fixture(t);let release,started;const ready=new Promise(r=>{started=r;});f.engine.testRclone=async()=>{started();await new Promise(r=>{release=r;});};
 const testing=f.flow.testRclone(1000,'cloud',{expectedRevision:f.revision});await ready;
 await assert.rejects(f.flow.saveRclone(1000,'cloud',{fields:{region:'new'},expectedRevision:f.revision}),{code:'operation_busy'});
 await fs.appendFile(join(f.root,'state','rclone.conf'),'# external change\n');release();await assert.rejects(testing,{code:'rclone_changed'});
});
test('cancellation and service lifetime abort standalone tests',async t=>{
 for(const stop of [false,true]){
  const f=await fixture(t);let started;const ready=new Promise(r=>{started=r;});f.engine.testRclone=async({signal})=>{started();await new Promise(r=>signal.addEventListener('abort',r,{once:true}));};
  const controller=new AbortController(),running=f.flow.testRclone(1000,'cloud',{expectedRevision:f.revision},controller.signal),assertion=assert.rejects(running,{code:'operation_interrupted'});await ready;
  if(stop)await f.flow.close();else controller.abort();await assertion;
 }
});
test('unexpected probe diagnostics are reduced to a safe public error',async t=>{
 const f=await fixture(t);f.engine.testRclone=async()=>{throw Object.assign(new Error('PRIVATE'),{code:'private_secret'});};
 await assert.rejects(f.flow.testRclone(1000,'cloud',{expectedRevision:f.revision}),{code:'cli_failed',message:'cli_failed'});
});
test('fnOS gateway and Docker proxy expose guarded standalone tests',async t=>{
 const f=await fixture(t),app=createGatewayApp({workflow:f.flow}),server=http.createServer(app),socket=join(f.root,'gateway.sock');await new Promise(r=>server.listen(socket,r));
 const proxy=await startProxy({socketPath:socket,uid:1000,host:'127.0.0.1',port:0});t.after(async()=>{await proxy.close();await new Promise(r=>server.close(r));});
 const origin='http://127.0.0.1:'+proxy.server.address().port,base=origin+PREFIX+'/api/';const status=await fetch(base+'status'),csrf=status.headers.get('X-DB-CSRF'),instance=(await status.json()).configurationInstance;
 const post=headers=>fetch(base+'rclone/remotes/cloud/test',{method:'POST',headers:{'Content-Type':'application/json',Origin:origin,...headers},body:JSON.stringify({expectedRevision:f.revision,path:'bucket'})});
 assert.equal((await post({})).status,403);assert.equal(f.calls.length,0);
 const result=await post({'X-DB-CSRF':csrf,'X-DB-Instance':instance});assert.equal(result.status,200);assert.equal((await result.json()).path,'bucket');assert.equal(f.calls.length,1);
 const direct=await new Promise(resolve=>http.get({socketPath:socket,path:PREFIX+'/api/status'},res=>{res.resume();resolve(res.statusCode);}));assert.equal(direct,401);
});
