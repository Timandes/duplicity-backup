import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createStore} from './backup-store.mjs';
import {createWorkflow} from './backup-workflow.mjs';
import {createOpenWrt,openWrtDigest} from './backup-openwrt.mjs';
import {captureConfiguration} from './backup-openwrt-uci.mjs';
import {entity,duplicity,taskBody} from './test-fixtures/entities.mjs';
const point='20270102T010000Z',type='openwrt-dns-static';
const connection={host:'router.test',auth:'password',password:'PRIVATE-SSH',knownHosts:'router.test ssh-ed25519 AAAA'};
const role="config dhcp 'lan'\n option ignore '1'\n";
const domain="config domain\n option name 'nas.home'\n option ip '192.168.1.4'\n";
async function fixture(t,{empty=false}={}){
 const root=await fs.mkdtemp(join(tmpdir(),'openwrt-flow-')),store=createStore({stateDir:join(root,'state')});let text=role+domain,writes=0;
 let saved=JSON.stringify(captureConfiguration(empty?role:role+domain,type));
 const openwrt=createOpenWrt({execute:async request=>{
  if(request.operation==='snapshot')return {text,digest:openWrtDigest(text),running:false,enabled:false,fingerprint:'SHA256:test'};
  if(request.expected!==openWrtDigest(text))throw Object.assign(Error(),{code:'openwrt_target_changed'});
  text=request.candidate;writes++;return {applied:true,running:false};
 }});
 const engine={status:async()=>({duplicity:{state:'ready'},rclone:{state:'missing'}}),stop:async()=>{},run:async args=>{
  if(args.operation==='points')return [{id:point,time:'2027-01-02T01:00:00.000Z',type:'full'}];
  if(args.operation==='restore'){await fs.mkdir(args.destination);await fs.writeFile(join(args.destination,type+'.json'),saved);}
  return {completed:true};
 }};
 const flow=createWorkflow({store,engine,shares:{list:async()=>[]},openwrt,tempDir:join(root,'tmp')});
 t.after(async()=>{await flow.close();await fs.rm(root,{recursive:true,force:true});});
 const source=await flow.createSource(1000,entity(type,{connection})),processor=await flow.createProcessor(1000,duplicity()),repository=await flow.createTarget(1000,entity('duplicity',{location:{kind:'native',url:'webdavs://archive.test/backup',credentials:{}}}));
 const backup=await flow.createTask(1000,taskBody(source.id,processor.id,repository.id));
 const recovery=await flow.createSource(1000,entity('duplicity-point',{sourceTaskId:backup.id,generationId:backup.generationId,point}));
 const nop=await flow.createProcessor(1000,entity('nop')),target=await flow.createTarget(1000,entity(type,{connection}));
 const restore=await flow.createTask(1000,taskBody(recovery.id,nop.id,target.id,{type:'restore'}));
 return {flow,store,source,target,restore,backup,engine,root,get text(){return text;},get writes(){return writes;},changeTarget:()=>{text+='\n# external change\n';},changePackage:()=>{saved=JSON.stringify(captureConfiguration(role,type));}};
}
async function finish(flow,run){for(let i=0;i<200;i++){const current=(await flow.runs(run.taskId)).find(r=>r.id===run.id);if(!['queued','running','stopping'].includes(current.state))return current;await new Promise(r=>setTimeout(r,10));}assert.fail('run did not finish');}
test('preview is read-only and execution requires a bound one-use confirmation',async t=>{
 const f=await fixture(t),body={expectedRevision:f.restore.revision};
 await assert.rejects(f.flow.submit(1000,f.restore.id,body),{code:'openwrt_confirmation_required'});
 assert.equal(typeof f.flow.previewOpenWrtRestore,'function');
 const preview=await f.flow.previewOpenWrtRestore(1000,f.restore.id,body);
 assert.equal(preview.point,point);
 assert.equal(preview.sourceCount,1);assert.equal(preview.targetCount,1);assert.equal(f.writes,0);
 assert.doesNotMatch(JSON.stringify(preview),/PRIVATE-SSH|candidate|knownHosts/);
 await assert.rejects(f.flow.submit(1001,f.restore.id,{...body,confirmationToken:preview.token}),{code:'openwrt_confirmation_expired'});
 const run=await f.flow.submit(1000,f.restore.id,{...body,confirmationToken:preview.token});
 const result=await finish(f.flow,run);assert.equal(result.state,'succeeded');assert.equal(result.result.recordCount,1);assert.equal(result.result.running,false);
 assert.equal(f.writes,1);assert.ok(f.text.includes(role));
 await assert.rejects(f.flow.submit(1000,f.restore.id,{...body,confirmationToken:preview.token}),{code:'openwrt_confirmation_expired'});
});
test('target or recovered-package changes invalidate a confirmed restore before publication',async t=>{
 for(const mutation of ['changeTarget','changePackage']){
  const f=await fixture(t),body={expectedRevision:f.restore.revision};
  assert.equal(typeof f.flow.previewOpenWrtRestore,'function');
  const preview=await f.flow.previewOpenWrtRestore(1000,f.restore.id,body);f[mutation]();
  const result=await finish(f.flow,await f.flow.submit(1000,f.restore.id,{...body,confirmationToken:preview.token}));
  assert.equal(result.state,'failed');assert.equal(result.detail,'openwrt_target_changed');assert.equal(f.writes,0);
 }
});
test('an explicit zero-record package clears only native domain entries after confirmation',async t=>{
 const f=await fixture(t,{empty:true});assert.equal(typeof f.flow.previewOpenWrtRestore,'function');
 const preview=await f.flow.previewOpenWrtRestore(1000,f.restore.id,{expectedRevision:f.restore.revision});assert.equal(preview.sourceCount,0);assert.equal(preview.targetCount,1);
 const run=await f.flow.submit(1000,f.restore.id,{expectedRevision:f.restore.revision,confirmationToken:preview.token});
 assert.equal((await finish(f.flow,run)).state,'succeeded');assert.equal(f.text,role);assert.equal(f.writes,1);
});
test('saved SSH source and target connection tests are read-only',async t=>{
 const f=await fixture(t);assert.equal(typeof f.flow.testSource,'function');
 assert.equal((await f.flow.testSource(1000,f.source.id,{expectedRevision:f.source.revision})).count,1);
 assert.equal((await f.flow.testTarget(1000,f.target.id,{expectedRevision:f.target.revision})).state,'ready');assert.equal(f.writes,0);
});
test('expired previews cannot admit work',async t=>{
 const f=await fixture(t),body={expectedRevision:f.restore.revision};
 const preview=await f.flow.previewOpenWrtRestore(1000,f.restore.id,body),future=Date.now()+300001;
 t.mock.method(Date,'now',()=>future);
 await assert.rejects(f.flow.submit(1000,f.restore.id,{...body,confirmationToken:preview.token}),{code:'openwrt_confirmation_expired'});assert.equal(f.writes,0);
});
test('restart marks an in-flight SSH restore as uncertain instead of implying it made no changes',async t=>{
 const f=await fixture(t),run={id:'interrupted-ssh-restore',taskId:f.restore.id,generationId:f.restore.generationId,kind:'restore',state:'running',trigger:'manual'};
 await f.store.saveRun(run);await f.flow.close();
 const reopened=createStore({stateDir:f.store.stateDir});
 try{await reopened.init();const result=(await reopened.listRuns(f.restore.id))[0];assert.equal(result.detail,'openwrt_restore_uncertain');}finally{await reopened.close();}
});


test('SSH category backup retains original guarding and uses only bounded control source files',{skip:process.platform!=='linux'},async t=>{
 const f=await fixture(t),run=f.engine.run;let observed;
 f.engine.run=async args=>{if(args.operation==='backup'){
  observed=args;assert.ok(Number.isInteger(args.sourceFd));assert.equal(args.allowSourceMismatch,true);await args.sourceCheck(args.source+'/'+type+'.json');
  const names=await fs.readdir(args.source);assert.deepEqual(names,[type+'.json']);assert.equal(JSON.parse(await fs.readFile(join(args.source,names[0]))).category,'dns-domain');
 }return run(args);};
 const completed=await finish(f.flow,await f.flow.submit(1000,f.backup.id,{expectedRevision:f.backup.revision}));assert.equal(completed.state,'succeeded',JSON.stringify(completed));assert.ok(observed);
 assert.deepEqual(await fs.readdir(join(f.root,'tmp/operations')),[]);
});
