import {syntheticDirectSource,syntheticOutputOps} from './test-fixtures/direct-execution.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import {join} from 'node:path';
import {createStore} from './backup-store.mjs';
import {createWorkflow} from './backup-workflow.mjs';
async function fixture(t,options={}){const root=await fs.mkdtemp(join(os.tmpdir(),'db-flow-'));const store=createStore({stateDir:join(root,'state')});const calls=[];
const shares={list:async()=>[{id:'share-a',label:'数据',path:join(root,'shared'),readable:true,writable:true}],resolve:async(uid,id)=>{if(id!=='share-a')throw Object.assign(new Error(),{code:'authorization_required'});return (await shares.list())[0];},authorize:async()=>true};
await fs.mkdir(join(root,'shared'));await fs.mkdir(join(root,'shared','source'));const engine={status:async()=>({duplicity:{state:'ready'},rclone:{state:'missing'}}),stop:async()=>{},run:async args=>{calls.push(args);if(args.operation==='points')return [{id:'20261212T010000Z',time:'2026-12-12T01:00:00.000Z',type:'full'}];return {completed:true};}};
const flow=createWorkflow({store,engine,shares,tempDir:join(root,'tmp'),...options,fileOps:{openDirectSource:syntheticDirectSource,...syntheticOutputOps,...options.fileOps}});t.after(async()=>{await flow.close();await fs.rm(root,{recursive:true,force:true});});
 const target=await flow.createTarget(1000,local('archive','目标'));
 const source=await flow.createSource(1000,{name:'tree',type:'directory',ext:{schemaVersion:1,shareId:'share-a',path:'source'}});
 const processor=await flow.createProcessor(1000,duplicity('FROZEN'));
 const body={name:'备份',type:'backup',targetId:target.id,processorId:processor.id,ext:{schemaVersion:1,sources:[{sourceId:source.id,mountPath:''}]}};
 const task=await flow.createTask(1000,body);
 return {root,store,flow,task,calls,shares,engine,source,processor,target,body};
}
const local=(path,name)=>({name,type:'duplicity',ext:{schemaVersion:1,location:{kind:'local',shareId:'share-a',path}}});
const native=(password='ACCESS',url='webdavs://backup.example/archive')=>({type:'duplicity',ext:{schemaVersion:1,location:{kind:'native',url,credentials:{username:'owner',password}}}});
const cloud=(path,remote='cloud')=>({type:'duplicity',ext:{schemaVersion:1,location:{kind:'rclone',path,remote}}});
const duplicity=credential=>({name:'engine',type:'duplicity',ext:{schemaVersion:1,mode:'full-and-incremental',compression:true,volumeSizeMiB:99,fullIfOlderThan:'1M',encryption:{enabled:true,credential}}});
const chain=processorId=>({name:'chain',type:'chain',ext:{schemaVersion:1,nodes:[{processorId,nodeId:'first'}]}});
const pause=ms=>new Promise(r=>setTimeout(r,ms));
async function finish(flow,run){
 for(let i=0;i<500;i++){
  const result=(await flow.runs(run.taskId)).find(r=>r.id===run.id);
  if(result&&!['queued','running','stopping'].includes(result.state))return result;
  await pause(10);
 }
 assert.fail('run did not finish');
}
const submit=(flow,task,extra={})=>flow.submit(1000,task.id,{expectedRevision:task.revision,...extra});
const execute=async(flow,task,extra)=>finish(flow,await submit(flow,task,extra));
async function useRemote(f){
 const target=await f.flow.createTarget(1000,native());
 return f.flow.updateTask(1000,f.task.id,{...f.body,targetId:target.id,expectedRevision:f.task.revision});
}
async function recovery(flow,task,point='20261212T010000Z',path='restored'){
 const source=await flow.createSource(1000,{name:'point',type:'duplicity-point',ext:{schemaVersion:1,sourceTaskId:task.id,generationId:task.generationId,point}});
 const processor=await flow.createProcessor(1000,{name:'copy',type:'nop',ext:{schemaVersion:1}});
 const target=await flow.createTarget(1000,{type:'directory',ext:{schemaVersion:1,shareId:'share-a',path,mode:'create-new'}});
 return flow.createTask(1000,{type:'restore',name:'恢复',targetId:target.id,processorId:processor.id,ext:{schemaVersion:1,sources:[{sourceId:source.id,mountPath:''}]}});
}
async function browseFixture(t){const f=await fixture(t);await f.flow.importRclone(1000,{config:'[cloud]\ntype=s3\nsecret_access_key=BROWSE-PRIVATE',names:['cloud'],expectedRevision:(await f.flow.rcloneRemotes()).revision});return {...f,revision:(await f.flow.rcloneRemotes()).revision};}
test('browsing works before target creation and validates revision and paths without creating records',async t=>{
 const f=await browseFixture(t);let calls=0,configPath;
 f.engine.browseRclone=async args=>{calls++;assert.equal(args.remote,'cloud');assert.equal(args.path,'bucket/known');configPath=args.configPath;assert.match(await fs.readFile(configPath,'utf8'),/BROWSE-PRIVATE/);return [{name:'photos',path:'bucket/known/photos',selectable:true}];};
 const body={path:'bucket/known',expectedRevision:f.revision};assert.equal(typeof f.flow.browseRclone,'function');
 const result=await f.flow.browseRclone(1000,'cloud',body);assert.deepEqual(result,{remote:'cloud',path:'bucket/known',revision:f.revision,directories:[{name:'photos',path:'bucket/known/photos',selectable:true}]});assert.equal(JSON.stringify(result).includes('PRIVATE'),false);await assert.rejects(fs.stat(configPath),{code:'ENOENT'});
 for(const [remote,patch,code] of [['cloud',{path:'../x'},'invalid_path'],['cloud',{expectedRevision:'stale'},'rclone_changed'],['missing',{},'rclone_remote_missing'],['cloud',{credentials:{}},'invalid_target']])await assert.rejects(f.flow.browseRclone(1000,remote,{...body,...patch}),{code});
 assert.equal(calls,1);assert.equal((await f.flow.targets()).length,1);assert.equal((await f.flow.tasks()).length,1);assert.deepEqual(await f.flow.runs(f.task.id),[]);
});
test('browsing limits concurrency, cancels cleanly and does not lock Remote edits',async t=>{
 const f=await browseFixture(t);const started=Promise.withResolvers();let calls=0;
 f.engine.browseRclone=({signal})=>new Promise((resolve,reject)=>{calls++;if(calls===2)started.resolve();signal.addEventListener('abort',()=>reject(Object.assign(Error(),{code:'operation_interrupted'})),{once:true});});
 const c=new AbortController(),body={path:'',expectedRevision:f.revision};const one=f.flow.browseRclone(1000,'cloud',body,c.signal),two=f.flow.browseRclone(1000,'cloud',body,c.signal);const settled=Promise.all([assert.rejects(one,{code:'operation_interrupted'}),assert.rejects(two,{code:'operation_interrupted'})]);await started.promise;
 await assert.rejects(f.flow.browseRclone(1000,'cloud',body),{code:'directory_browse_busy'});await f.flow.saveRclone(1000,'cloud',{fields:{region:'new'},expectedRevision:f.revision});c.abort();await settled;
 f.engine.browseRclone=async()=>[];const now=(await f.flow.rcloneRemotes()).revision;assert.deepEqual((await f.flow.browseRclone(1000,'cloud',{path:'',expectedRevision:now})).directories,[]);
});
test('Remote changes discard pending browsing results and shutdown waits for snapshot cleanup',async t=>{
 const f=await browseFixture(t),started=Promise.withResolvers(),finish=Promise.withResolvers();let configPath;
 f.engine.browseRclone=async args=>{configPath=args.configPath;started.resolve();return finish.promise;};
 const body={path:'',expectedRevision:f.revision};const reading=f.flow.browseRclone(1000,'cloud',body);const rejected=assert.rejects(reading,{code:'rclone_changed'});await started.promise;await f.flow.deleteRclone(1000,'cloud',{expectedRevision:f.revision});finish.resolve([]);await rejected;await assert.rejects(fs.stat(configPath),{code:'ENOENT'});
 const list=await f.flow.rcloneRemotes();await f.flow.importRclone(1000,{config:'[cloud]\ntype=s3',names:['cloud'],expectedRevision:list.revision});body.expectedRevision=(await f.flow.rcloneRemotes()).revision;const running=Promise.withResolvers();
 f.engine.browseRclone=({signal})=>new Promise((resolve,reject)=>{running.resolve();signal.addEventListener('abort',()=>reject(Object.assign(Error(),{code:'operation_interrupted'})),{once:true});});
 const pending=f.flow.browseRclone(1000,'cloud',body),aborted=assert.rejects(pending,{code:'operation_interrupted'});await running.promise;await f.flow.close();await aborted;assert.equal((await fs.readdir(join(f.root,'state'))).some(n=>n.startsWith('rclone-browse-')),false);await assert.rejects(f.flow.browseRclone(1000,'cloud',body),{code:'operation_interrupted'});
});
test('server-side personal preview is redacted and import revalidates UID and source bytes',async t=>{
 const {createRcloneSources}=await import('./backup-rclone-sources.mjs');let content='[personal]\ntype=s3\nsecret_access_key=SERVER-ONLY-SECRET\n',reads=0;
 const rcloneSources=createRcloneSources({shares:{},personal:{discover:async uid=>({sources:[{id:'standard',path:'/home/synthetic/.config/rclone/rclone.conf',state:'ready'}]}),read:async(uid,id)=>{assert.equal(uid,1000);assert.equal(id,'standard');reads++;return content;}}});
 const {flow,root}=await fixture(t,{rcloneSources});await flow.personalRclone(1000);assert.equal(reads,0);
 const preview=await flow.previewRclone(1000,{source:{kind:'personal',id:'standard'}});assert.equal(JSON.stringify(preview).includes('SERVER-ONLY-SECRET'),false);assert.ok(preview.sourceToken);
 const body={sourceToken:preview.sourceToken,names:['personal'],expectedRevision:preview.revision};await assert.rejects(flow.importRclone(1001,body),{code:'rclone_source_expired'});
 content+='region=changed\n';await assert.rejects(flow.importRclone(1000,body),{code:'rclone_source_changed'});assert.equal((await flow.rcloneRemotes()).remotes.length,0);
 content=content.replace('region=changed\n','');await flow.importRclone(1000,body);assert.match(await fs.readFile(join(root,'state/rclone.conf'),'utf8'),/SERVER-ONLY-SECRET/);
 await assert.rejects(flow.importRclone(1000,body),{code:'rclone_source_expired'});
});
test('stale revisions, old task DTOs and arbitrary overrides never execute the CLI',async t=>{
 const {flow,task,calls}=await fixture(t);
 await assert.rejects(submit(flow,task,{expectedRevision:99}),{code:'task_changed'});
 await assert.rejects(submit(flow,task,{options:{}}),{code:'invalid_task'});
 await assert.rejects(flow.createTask(1000,{shareId:'share-a',source:'source',targetId:task.targetId}),{code:'invalid_task'});
 await assert.rejects(flow.createTarget(1000,{kind:'rclone',remote:'cloud',config:'[cloud]'}),{code:'invalid_target'});
 assert.equal(calls.length,0);
});
test('source authorization is required at creation, including when binding an existing shared source',async t=>{
 const {flow,body,shares}=await fixture(t);
 await assert.rejects(flow.createSource(1000,{name:'missing',type:'directory',ext:{schemaVersion:1,shareId:'missing',path:''}}),{code:'authorization_required'});
 shares.resolve=async()=>{throw Object.assign(Error(),{code:'authorization_required'});};
 await assert.rejects(flow.createTask(1000,body),{code:'authorization_required'});
});
test('unnamed targets and tasks use the authorized share label on create and edit',async t=>{
 const {flow,body}=await fixture(t);
 const a=await flow.createTarget(1000,local('archive'));assert.equal(a.name,'数据/archive');
 const b=await flow.createTask(1000,{...body,name:''});assert.equal(b.name,'备份数据');
 const renamed=await flow.updateTask(1000,b.id,{...body,name:'  custom  ',expectedRevision:b.revision});assert.equal(renamed.name,'custom');assert.equal(renamed.generationId,b.generationId);
 const reset=await flow.updateTask(1000,b.id,{...body,name:'  ',expectedRevision:renamed.revision});assert.equal(reset.name,'备份数据');assert.equal(reset.generationId,b.generationId);
 const cleared=await flow.updateTarget(1000,a.id,{...local('archive',''),expectedRevision:a.revision});assert.equal(cleared.name,'数据/archive');
 await assert.rejects(flow.createTask(1000,{...body,name:'\n'}),{code:'invalid_task'});
});
test('unnamed sources use authorized share labels and regenerate only when cleared',async t=>{
 const {flow}=await fixture(t);
 const body={type:'directory',ext:{schemaVersion:1,shareId:'share-a',path:'photos'}};
 const source=await flow.createSource(1000,body);
 assert.equal(source.name,'数据/photos');
 const moved=await flow.updateSource(1000,source.id,{...body,name:source.name,ext:{...body.ext,path:'documents'},expectedRevision:1});
 assert.equal(moved.name,'数据/photos');
 const reset=await flow.updateSource(1000,source.id,{...body,ext:moved.ext,name:'  ',expectedRevision:2});
 assert.equal(reset.name,'数据/documents');
 const file=await flow.createSource(1000,{type:'file',ext:{schemaVersion:1,input:{kind:'shared-file',shareId:'share-a',path:'list.txt'}}});
 assert.equal(file.name,'数据/list.txt');
 await assert.rejects(flow.createSource(1000,{...body,ext:{...body.ext,shareId:'missing'}}),{code:'authorization_required'});
});
test('target connection test reads metadata without creating a task or writing backups',async t=>{
 const {flow,store,calls}=await fixture(t);const remote=await flow.createTarget(1000,native());
 assert.deepEqual(await flow.testTarget(1000,remote.id,{expectedRevision:remote.revision}),{state:'readable'});
 assert.equal(calls.at(-1).operation,'points');assert.equal((await store.listTasks()).length,1);
});
test('every local source and restore destination excludes nested repositories in either direction',async t=>{
 const {flow,task,target,body,calls}=await fixture(t);
 const file=await flow.createSource(1000,{name:'extra',type:'file',ext:{schemaVersion:1,input:{kind:'shared-file',shareId:'share-a',path:'second/one'}}});
 let current=await flow.updateTask(1000,task.id,{...body,expectedRevision:1,ext:{schemaVersion:1,sources:[{...body.ext.sources[0],mountPath:'first'},{sourceId:file.id,mountPath:'two'}]}});
 let revision=target.revision;
 for(const path of ['second','source/..archives','source/archive','']){
  revision=(await flow.updateTarget(1000,target.id,{...local(path),expectedRevision:revision})).revision;
  [current]=await flow.tasks();
  assert.equal((await execute(flow,current)).detail,'nested_repository');
 }
 const restore=await recovery(flow,current,undefined,'inside');
 assert.equal((await execute(flow,restore)).detail,'nested_repository');
 assert.equal(calls.length,0);
});
test('run cancellation covers source opening before any CLI write',async t=>{
 const started=Promise.withResolvers();
 const f=await fixture(t,{fileOps:{openDirectSource:async(_root,_path,_auth,{signal})=>{
  started.resolve();await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));signal.throwIfAborted();
 }}}),task=await useRemote(f);
 const run=await submit(f.flow,task);await started.promise;await f.flow.stopRun(1000,task.id,run.id);
 assert.equal((await finish(f.flow,run)).state,'interrupted');assert.equal(f.calls.length,0);
});
test('restore target preflight precedes extraction, unknown points fail, pinned points publish only once',async t=>{
 let exists=true,published=0;
 const f=await fixture(t,{fileOps:{preflightRestore:async()=>{if(exists)throw Object.assign(Error(),{code:'target_exists',status:409});},
  createDirectOutput:async(...args)=>{const out=await syntheticOutputOps.createDirectOutput(...args);return {...out,publish:async()=>{published++;await out.publish();}};}}}),task=await useRemote(f);
 const restore=await recovery(f.flow,task);
 assert.equal((await execute(f.flow,restore)).detail,'target_exists');assert.equal(f.calls.length,0);
 exists=false;
 const invalid=await recovery(f.flow,task,'20260101T010000Z');
 assert.equal((await execute(f.flow,invalid)).detail,'snapshot_not_allowed');assert.equal(published,0);
 await f.flow.updateProcessor(1000,f.processor.id,{expectedRevision:1,...duplicity('CHANGED')});
 const run=await execute(f.flow,restore);assert.equal(run.state,'succeeded',JSON.stringify(run));
 assert.equal(run.result.kind,'directory');assert.equal(published,1);
 assert.deepEqual(f.calls.map(a=>a.operation),['points','points','restore']);
 assert.equal(f.calls.at(-1).generation.id,task.generationId);assert.equal(f.calls.at(-1).generation.options.passphrase,'FROZEN');
});
test('source authorization is rechecked by the original source adapter before any CLI write',async t=>{
 const f=await fixture(t,{fileOps:{openDirectSource:async(root,path,authorize)=>{
  f.shares.authorize=async()=>false;await authorize(join(root,path),'read');
 }}}),task=await useRemote(f);
 assert.equal((await execute(f.flow,task)).detail,'authorization_required');assert.equal(f.calls.length,0);
});
test('multi-source native plans fail without opening or copying either source',async t=>{
 let opened=0;const f=await fixture(t,{fileOps:{openDirectSource:async()=>{opened++;throw Error();}}}),task=await useRemote(f);
 const current=await f.flow.updateTask(1000,task.id,{...f.body,targetId:task.targetId,expectedRevision:task.revision,ext:{schemaVersion:1,sources:[{sourceId:f.source.id,mountPath:'one'},{sourceId:f.source.id,mountPath:'two'}]}});
 assert.equal((await execute(f.flow,current)).detail,'execution_capability_unavailable');assert.equal(opened,0);assert.equal(f.calls.length,0);
});
test('admission freezes nested recipes and original directory input, but refreshes access passwords after waiting for points',async t=>{
 const f=await fixture(t,{operationTimeout:5000}),{flow,source,processor}=f;
 await fs.writeFile(join(f.root,'shared/source/tree'),'folder');
 const inner=await flow.createProcessor(1000,chain(processor.id)),outer=await flow.createProcessor(1000,chain(inner.id));
 const file=await flow.createSource(1000,{name:'one',type:'file',ext:{schemaVersion:1,input:{kind:'shared-file',shareId:'share-a',path:'file'}}});
 const remote=await flow.createTarget(1000,native());
 const task=await flow.createTask(1000,{...f.body,targetId:remote.id,processorId:outer.id,ext:{schemaVersion:1,sources:[{sourceId:source.id,mountPath:''}]}});
 await assert.rejects(flow.deleteSource(1000,source.id,{expectedRevision:1}),{code:'source_in_use'});
 await assert.rejects(flow.deleteProcessor(1000,processor.id,{expectedRevision:1}),{code:'processor_in_use'});
 const started=Promise.withResolvers(),release=Promise.withResolvers(),calls=[];
 f.engine.run=async args=>{
  if(args.operation==='points'){started.resolve();await release.promise;return [];}
  calls.push({...args,folder:await fs.readFile(join(args.source,'tree'),'utf8')});
  return {completed:true};
 };
 const reading=flow.points(1000,task.id,{expectedRevision:task.revision});await started.promise;
 const run=await submit(flow,task,{forceFull:true});
 try{
  await flow.updateProcessor(1000,processor.id,{...duplicity('CHANGED'),expectedRevision:1});
  await flow.updateTarget(1000,remote.id,{...native('ROTATED'),expectedRevision:1});
  await flow.updateTarget(1000,remote.id,{...native('DIFFERENT','webdavs://new.example/archive'),expectedRevision:2});
  assert.equal(calls.length,0);
 }finally{release.resolve();}
 await reading;
 const done=await finish(flow,run);assert.equal(done.state,'succeeded',JSON.stringify(done));assert.equal(done.result.kind,'restore-point');
 assert.equal(calls.length,1);const first=calls[0];assert.equal(first.generation.id,task.generationId);
 assert.equal(first.folder,'folder');assert.equal(first.source,join(f.root,'shared/source'));
 assert.equal(first.generation.options.passphrase,'FROZEN');assert.equal(first.generation.target.credentials.password,'ROTATED');
 assert.equal(first.forceFull,true);assert.match(first.repository,/backup\.example/);
 assert.equal(await fs.readFile(join(first.source,'tree'),'utf8'),'folder');
 const next=(await flow.tasks()).find(t=>t.id===task.id);assert.notEqual(next.generationId,task.generationId);
 assert.equal((await execute(flow,next)).state,'succeeded');assert.equal(calls[1].generation.options.passphrase,'CHANGED');assert.equal(calls[1].generation.target.credentials.password,'DIFFERENT');
 assert.doesNotMatch(JSON.stringify([await flow.processors(),await flow.targets(),await flow.generations(task.id),await flow.runs(task.id)]),/FROZEN|CHANGED|ROTATED|DIFFERENT/);
});
test('managed Remote edits synchronize historical paths but preserve old endpoints and separate identities',async t=>{
 const {flow,store,body}=await fixture(t);
 await flow.importRclone(1000,{config:'[cloud]\ntype=s3\nendpoint=https://same.example.test\nsecret_access_key=OLD\n[other]\ntype=s3\nendpoint=https://same.example.test\nsecret_access_key=OTHER',names:['cloud','other'],expectedRevision:(await flow.rcloneRemotes()).revision});
 let target=await flow.createTarget(1000,cloud('old'));const task=await flow.createTask(1000,{...body,targetId:target.id});
 const change=async fields=>flow.saveRclone(1000,'cloud',{fields,expectedRevision:(await flow.rcloneRemotes()).revision});
 const current=async()=>(await flow.tasks()).find(t=>t.id===task.id);
 await change({secret_access_key:'ROTATED'});assert.equal((await current()).generationId,task.generationId);
 target=await flow.updateTarget(1000,target.id,{...cloud('new'),expectedRevision:target.revision});
 await change({secret_access_key:'NEW'});
 const historical=()=>store.resolveGeneration(task.id,task.generationId);
 assert.equal((await historical()).targetSnapshot.ext.location.path,'old');assert.match((await historical()).remoteConfig,/NEW/);
 const previous=await current();await change({endpoint:'https://new.example.test'});assert.notEqual((await current()).generationId,previous.generationId);
 await assert.rejects(flow.deleteRclone(1000,'cloud',{expectedRevision:(await flow.rcloneRemotes()).revision}),{code:'rclone_in_use'});
 await flow.updateTarget(1000,target.id,{...cloud('new','other'),expectedRevision:target.revision});
 await change({secret_access_key:'NEWER'});
 assert.match((await historical()).remoteConfig,/same.example.test/);assert.doesNotMatch((await historical()).remoteConfig,/NEWER|OTHER/);
 assert.doesNotMatch(JSON.stringify(await flow.rcloneRemotes()),/OTHER|NEWER/);
});
test('accepted executions use their frozen deadline instead of the direct query budget',async t=>{
 const f=await fixture(t,{operationTimeout:1,fileOps:{openDirectSource:async(...args)=>{await pause(30);return syntheticDirectSource(...args);}}}),task=await useRemote(f);
 const result=await execute(f.flow,task);assert.equal(result.state,'succeeded',JSON.stringify(result));
});
for(const warning of [false,true])test(`confirmed backup publishes one terminal state with a ${warning?'cleanup warning':'retention result'}`,async t=>{
 const f=await fixture(t,{fileOps:{openDirectSource:syntheticDirectSource}});let task=await useRemote(f),backedUp=false;
 const point={id:'20261212T010000Z',type:'full',time:'2026-12-12T01:00:00.000Z'};
 f.engine.run=async args=>{if(args.operation==='backup'){backedUp=true;return {completed:true};}if(args.operation==='points')return backedUp?[point]:[];if(args.operation==='retention-preview'){if(warning)throw Error('synthetic cleanup failure');return {version:1,chains:[],points:[point.id]};}throw Error('unexpected operation');};
 task=await f.flow.saveTaskSettings(1000,task.id,{expectedRevision:task.revision,retention:{mode:'chains',count:2}});const terminal=[],save=f.store.saveRun;f.store.saveRun=async r=>{if(!['queued','running','stopping'].includes(r.state))terminal.push(structuredClone(r));return save(r);};
 const result=await execute(f.flow,task);assert.equal(terminal.length,1);assert.equal(result.state,'succeeded');assert.ok(result.backupSucceededAt);assert.equal(result.retention.state,warning?'warning':'succeeded');
});
test('manual retention keeps original approval private and binds it to UID, revision and generation',async t=>{
 const f=await fixture(t),task=await useRemote(f);
 const preview=await f.flow.previewRetention(1000,task.id,{expectedRevision:task.revision,retention:{mode:'all'}});
 assert.equal(preview.generationId,task.generationId);assert.equal(preview.frame,undefined);
 const body={expectedRevision:task.revision,token:preview.token};
 await assert.rejects(f.flow.cleanRetention(1001,task.id,body),{code:'retention_changed'});
 assert.deepEqual(await f.flow.cleanRetention(1000,task.id,body),{state:'succeeded',deleted:0});
 await assert.rejects(f.flow.cleanRetention(1000,task.id,body),{code:'retention_changed'});
});
test('general CRUD cannot enable or replace a schedule without binding the administrator UID',async t=>{
 const {flow,task,body}=await fixture(t);
 const schedule={mode:'cron',enabled:true,timeZone:'UTC',expression:'0 0 * * *'};
 await assert.rejects(flow.createTask(1000,{...body,schedule}),{code:'invalid_schedule'});
 assert.equal((await flow.tasks()).length,1);
 const saved=await flow.saveSchedule(1100,task.id,{schedule,expectedRevision:1});
 await assert.rejects(flow.updateTask(1000,task.id,{...body,schedule:null,expectedRevision:saved.revision}),{code:'invalid_schedule'});
 const edited=await flow.updateTask(1000,task.id,{...body,schedule,expectedRevision:saved.revision});
 assert.equal(edited.executionUid,1100);assert.equal(edited.scheduleRevision,saved.scheduleRevision);
});
test('native file connection tests use the isolated file transport without invoking Duplicity and discard superseded results',async t=>{
 const f=await fixture(t);f.engine.obscure=async password=>password==='ACCESS'?'OBSCURED':'unexpected';
 f.engine.status=async()=>assert.fail('file target probe must not check Duplicity');
 const body={...native(),type:'file'},target=await f.flow.createTarget(1000,body);
 const started=Promise.withResolvers(),release=Promise.withResolvers();
 f.engine.testRclone=async({remote,config,path})=>{
  assert.equal(remote,'artifact');assert.equal(path,'');
  assert.match(config,/url = https:\/\/backup.example\/archive/);assert.match(config,/pass = OBSCURED/);assert.doesNotMatch(config,/ACCESS/);
 };
 assert.deepEqual(await f.flow.testTarget(1000,target.id,{expectedRevision:1}),{state:'readable'});
 f.engine.testRclone=async()=>{started.resolve();await release.promise;};
 const testing=f.flow.testTarget(1000,target.id,{expectedRevision:1});
 await started.promise;
 try{await f.flow.updateTarget(1000,target.id,{...body,name:'new',expectedRevision:1});}finally{release.resolve();}
 await assert.rejects(testing,{code:'target_changed'});
 assert.deepEqual(f.calls,[]);
});
test('file Remote connection tests discard the probe if an external edit changes the selected Remote',async t=>{
 const f=await browseFixture(t);
 const target=await f.flow.createTarget(1000,{...cloud('archive'),type:'file'});
 f.engine.testRclone=async()=>fs.appendFile(join(f.root,'state','rclone.conf'),'# external\n');
 await assert.rejects(f.flow.testTarget(1000,target.id,{expectedRevision:target.revision}),{code:'rclone_changed'});
});
test('native SFTP file connection tests retain absolute paths and strict host keys',async t=>{
 const {flow,engine}=await fixture(t);
 engine.run=async()=>assert.fail('native file tests must not run Duplicity');
 const credentials={username:'u',knownHosts:'nas.example ssh-ed25519 PIN'};
 engine.testRclone=async({config,path,nativeAbsolute})=>{
  assert.equal(path,'/absolute');assert.equal(nativeAbsolute,true);assert.match(config,/shell_type = none/);assert.match(config,/known_hosts = nas.example ssh-ed25519 PIN/);
 };
 for(const url of ['SFTP://nas.example//absolute','  sftp://nas.example//absolute']){
  const target=await flow.createTarget(1000,{type:'file',ext:{schemaVersion:1,location:{kind:'native',url,credentials}}});
  assert.deepEqual(await flow.testTarget(1000,target.id,{expectedRevision:1}),{state:'readable'});
 }
});
test('a remapped directory grant after the last preflight cannot redirect publication',async t=>{
 let remapped=false,checks=0;
 const f=await fixture(t,{fileOps:{
  preflightRestore:async()=>{if(++checks===2)remapped=true;},
  publishRestore:async root=>{await fs.mkdir(join(root,'unexpected'));},
 }});
 const task=await useRemote(f),restore=await recovery(f.flow,task),replacement=join(f.root,'changed');
 await fs.mkdir(replacement);
 const original=f.shares.resolve;
 f.shares.resolve=(...args)=>remapped?Promise.resolve({path:replacement}):original(...args);
 const done=await execute(f.flow,restore);
 assert.equal(done.detail,'authorization_required');
 assert.deepEqual(await fs.readdir(replacement),[]);
});

for(const scenario of ['no points','unchanged point IDs','post-write query failure'])test('retained backup cannot checkpoint before confirmation: '+scenario,async t=>{
 const f=await fixture(t,{fileOps:{openDirectSource:syntheticDirectSource}});
 const original=await useRemote(f);
 const task=await f.flow.saveTaskSettings(1000,original.id,{expectedRevision:original.revision,retention:{mode:'chains',count:1}});
 const operations=[],checkpoints=[];
 const points=scenario==='unchanged point IDs'?[{id:'20261212T010000Z',type:'full',time:'2026-12-12T01:00:00.000Z'}]:[];
 f.engine.run=async({operation})=>{
  operations.push(operation);
  if(operation==='backup')return {completed:true};
  if(operation==='points'){
   if(operations.includes('backup')){
    checkpoints.push((await f.store.listRuns(task.id))[0].backupSucceededAt);
    if(scenario==='post-write query failure')throw Object.assign(Error(),{code:'cli_auth_failed'});
   }
   return points;
  }
  if(operation==='retention-preview')return {version:1,points:points.map(p=>p.id),chains:[]};
  throw Error('unexpected operation');
 };
 const result=await execute(f.flow,task);
 assert.equal(result.state,'failed');
 assert.equal(result.detail,scenario==='post-write query failure'?'cli_auth_failed':'invalid_collections');
 assert.equal(result.backupSucceededAt,undefined);assert.equal(result.result,undefined);assert.equal(result.retention,undefined);
 assert.deepEqual(checkpoints,[undefined]);
 assert.deepEqual(operations,['points','backup','points']);
});

for(const unrelated of [false,true])test('automatic cleanup requires a confirmed point in its preview'+(unrelated?' even when another point appears':''),async t=>{
 const f=await fixture(t,{fileOps:{openDirectSource:syntheticDirectSource}});
 const original=await useRemote(f);
 const task=await f.flow.saveTaskSettings(1000,original.id,{expectedRevision:original.revision,retention:{mode:'chains',count:1}});
 const [a,b,c,d]=['01','02','03','04'].map(day=>({id:'202612'+day+'T010000Z',type:'full',time:'2026-12-'+day+'T01:00:00.000Z'}));
 const visible=unrelated?[a,b,d]:[a,b],operations=[];
 let lists=0;
 f.engine.run=async({operation})=>{
  operations.push(operation);
  if(operation==='backup')return {completed:true};
  if(operation==='points'){
   if(++lists===1)return [a,b];
   if(lists===2)return [a,b,c];
   return visible.slice();
  }
  if(operation==='retention-preview')return {version:1,points:visible.map(p=>p.id),chains:visible.slice(0,-1).map(p=>({id:p.id,points:[p.id]}))};
  if(operation==='retention-clean'){visible.splice(0,visible.length-1);return {completed:true};}
  throw Error('unexpected operation');
 };
 const run=await execute(f.flow,task);
 assert.equal(run.state,'succeeded');assert.ok(run.backupSucceededAt);assert.equal(run.result.kind,'restore-point');
 assert.deepEqual(run.retention,{state:'warning',detail:'retention_uncertain'});
 assert.deepEqual(operations,['points','backup','points','points','retention-preview']);
 assert.deepEqual(visible,unrelated?[a,b,d]:[a,b]);
});

for(const kind of ['draft','missing'])test('real Cron records failed admission for a '+kind+' Remote without using cached credentials',async t=>{
 const f=await fixture(t),{flow,engine,body}=f;
 engine.status=async()=>({rclone:{state:'ready'},duplicity:{state:'ready'}});
 const config='[cloud]\ntype=sftp\nhost=nas.test\nknown_hosts=nas.test ssh-ed25519 OLD-KEY\npass=PRIVATE\n';
 const {revision}=await flow.importRclone(1000,{config,names:['cloud'],expectedRevision:(await flow.rcloneRemotes()).revision});
 const target=await flow.createTarget(1000,cloud('private'));
 const task=await flow.createTask(1000,{...body,targetId:target.id});
 if(kind==='draft')await flow.importRclone(1000,{config:'[cloud]\ntype=sftp\nhost=nas.test\n',names:['cloud'],replace:true,expectedRevision:revision});
 else await fs.writeFile(join(f.root,'state','rclone.conf'),'');
 await assert.rejects(submit(flow,task),{code:'rclone_not_ready'});
 assert.deepEqual(await flow.runs(task.id),[]);
 const schedule={mode:'cron',enabled:true,timeZone:'UTC',expression:'* * * * * *'};
 const saved=await flow.saveSchedule(1001,task.id,{expectedRevision:1,schedule});
 let runs=[];
 for(let i=0;i<160&&!runs.length;i++){await pause(20);runs=await flow.runs(task.id);}
 assert.ok(runs.length,'the scheduled occurrence disappeared');
 const current=(await flow.tasks()).find(item=>item.id===task.id);
 assert.equal(current.state,'failed');
 await flow.saveSchedule(1001,task.id,{expectedRevision:saved.revision,schedule:null});
 runs=await flow.runs(task.id);
 for(const run of runs){
  assert.equal(run.state,'failed');assert.equal(run.detail,'rclone_not_ready');
  assert.equal(run.trigger,'schedule');assert.equal(run.executionUid,1001);
  assert.equal(run.triggerKey,'UTC|'+run.localKey);assert.ok(run.finishedAt&&run.scheduledAt);
  assert.equal(run.scheduleRevision,saved.scheduleRevision);
  assert.equal(run.generationId,task.generationId);assert.equal(run.startedAt,undefined);
 }
 assert.equal(new Set(runs.map(run=>run.triggerKey)).size,runs.length);
 assert.doesNotMatch(JSON.stringify(runs),/OLD-KEY|PRIVATE/);
 assert.deepEqual(f.calls,[]);
});
test('workflow refuses enabling schedules on expiring browser downloads',async t=>{
 const {flow,body}=await fixture(t);
 const processor=await flow.createProcessor(1000,{name:'archive',type:'archive',ext:{schemaVersion:1,direction:'pack',format:'json'}});
 const target=await flow.createTarget(1000,{type:'download',ext:{schemaVersion:1,fileName:'archive.bin'}});
 const task=await flow.createTask(1000,{...body,processorId:processor.id,targetId:target.id});
 await assert.rejects(flow.saveSchedule(1000,task.id,{expectedRevision:1,schedule:{mode:'cron',enabled:true,timeZone:'UTC',expression:'* * * * * *'}}),{code:'invalid_schedule'});
 assert.equal((await flow.tasks()).find(t=>t.id===task.id).schedule,null);
});

test('reports indirect target impact and synchronizes transitive changes on refresh exactly once',async t=>{
 const f=await fixture(t);const config='[leaf]\ntype=smb\nhost=nas\npass=PRIVATE\n[vault]\ntype=crypt\nremote=leaf:data\npassword=CRYPT-PRIVATE\n[entry]\ntype=alias\nremote=vault:\n[other]\ntype=alias\nremote=leaf:other';
 let list=await f.flow.rcloneRemotes();await f.flow.importRclone(1000,{config,names:['leaf','vault','entry','other'],expectedRevision:list.revision});
 const target=await f.flow.createTarget(1000,cloud('backup','entry')),second=await f.flow.createTarget(1000,cloud('backup','other'));
 const a=await f.flow.createTask(1000,{...f.body,targetId:target.id});
 list=await f.flow.rcloneRemotes();const leaf=list.remotes.find(r=>r.name==='leaf');assert.deepEqual(leaf.targets.map(t=>[t.via,t.direct,t.taskCount]),[['entry',false,1],['other',false,0]]);
 assert.equal(list.remotes.find(r=>r.name==='entry').targets[0].direct,true);assert.equal(JSON.stringify(list).includes('PRIVATE'),false);
 await assert.rejects(f.flow.deleteRclone(1000,'leaf',{expectedRevision:list.revision}),{code:'rclone_in_use'});await assert.rejects(f.flow.deleteRclone(1000,'entry',{expectedRevision:list.revision}),{code:'rclone_in_use'});
 // Simulate a crash after config atomic write but before workflow/store sync.
 const file=join(f.root,'state','rclone.conf');await fs.writeFile(file,(await fs.readFile(file,'utf8')).replace('host = nas','host = moved'),{mode:0o600});
 await f.flow.tasks();assert.equal((await f.store.generations(a.id)).length,2);await f.flow.tasks();assert.equal((await f.store.generations(a.id)).length,2);
 assert.match((await f.store.resolveGeneration(a.id,a.generationId)).remoteConfig,/host = nas/);assert.match((await f.store.resolveGeneration(a.id)).remoteConfig,/host = moved/);assert.ok(second.id);
});
test('passes composite browse policy and complete snapshot through the engine boundary',async t=>{
 const f=await browseFixture(t);await f.flow.importRclone(1000,{config:'[wrapper]\ntype=alias\nremote=cloud:bucket',names:['wrapper'],expectedRevision:f.revision});
 f.engine.browseRclone=async({remote,path,browsePolicy,configPath})=>{assert.equal(remote,'wrapper');assert.equal(path,'logical');assert.equal(browsePolicy.requireNonemptyEvidence,true);const content=await fs.readFile(configPath,'utf8');assert.match(content,/\[wrapper\]/);assert.match(content,/\[cloud\]/);return [];};
 await f.flow.browseRclone(1000,'wrapper',{path:'logical',expectedRevision:(await f.flow.rcloneRemotes()).revision});
});
test('composite execution URLs retain Target paths beneath combine mappings',async t=>{
 const f=await fixture(t);f.engine.status=async()=>({duplicity:{state:'ready'},rclone:{state:'ready'}});await f.flow.importRclone(1000,{config:'[leaf]\ntype=s3\n[root]\ntype=combine\nupstreams=pool=leaf:bucket',names:['leaf','root'],expectedRevision:(await f.flow.rcloneRemotes()).revision});
 const target=await f.flow.createTarget(1000,cloud('pool/backups','root'));await f.flow.testTarget(1000,target.id,{expectedRevision:target.revision});assert.equal(f.calls.at(-1).repository,'rclone://root:/pool/backups');
});
test('incomplete current dependencies block new backups while historical restore metadata remains usable',async t=>{
 const f=await fixture(t,{fileOps:{openDirectSource:syntheticDirectSource}});f.engine.status=async()=>({duplicity:{state:'ready'},rclone:{state:'ready'}});
 await f.flow.importRclone(1000,{config:'[leaf]\ntype=sftp\nhost=nas\nknown_hosts=TRUSTED\n[root]\ntype=alias\nremote=leaf:data',names:['leaf','root'],expectedRevision:(await f.flow.rcloneRemotes()).revision});
 const target=await f.flow.createTarget(1000,cloud('backup','root')),task=await f.flow.createTask(1000,{...f.body,targetId:target.id});
 await f.flow.importRclone(1000,{config:'[leaf]\ntype=sftp\nhost=nas',names:['leaf'],replace:true,expectedRevision:(await f.flow.rcloneRemotes()).revision});
 await assert.rejects(f.flow.submit(1000,task.id,{expectedRevision:task.revision}),{code:'rclone_not_ready'});assert.equal(f.calls.length,0);
 assert.equal((await f.flow.points(1000,task.id,{expectedRevision:task.revision,generationId:task.generationId})).points.length,1);
});
test('retired historical closure is size-preflighted before leaf credentials are saved',async t=>{
 const f=await fixture(t);const names=['s0','s1','s2','s3','root'],input=names.slice(0,4).map(name=>'['+name+']\ntype=sftp\nhost='+name+'\nknown_hosts=TRUSTED\n').join('')+'[root]\ntype=union\nupstreams=s0: s1: s2: s3:\n';
 await f.flow.importRclone(1000,{config:input,names,expectedRevision:(await f.flow.rcloneRemotes()).revision});const target=await f.flow.createTarget(1000,cloud('data','root')),task=await f.flow.createTask(1000,{...f.body,targetId:target.id});
 await f.flow.importRclone(1000,{config:'[root]\ntype=alias\nremote=s0:data',names:['root'],replace:true,expectedRevision:(await f.flow.rcloneRemotes()).revision});
 for(let i=0;i<3;i++)await f.flow.saveRclone(1000,'s'+i,{fields:{known_hosts:'K'.repeat(16384)},expectedRevision:(await f.flow.rcloneRemotes()).revision});
 const file=join(f.root,'state','rclone.conf'),before=await fs.readFile(file,'utf8');
 await assert.rejects(f.flow.saveRclone(1000,'s3',{fields:{known_hosts:'K'.repeat(16384)},expectedRevision:(await f.flow.rcloneRemotes()).revision}),{code:'rclone_snapshot_too_large'});
 assert.equal(await fs.readFile(file,'utf8'),before);await f.flow.init();assert.ok(Buffer.byteLength((await f.store.resolveGeneration(task.id,task.generationId)).remoteConfig)<=65536);
});

test('queued historical restore refreshes connection credentials while preserving repository and GPG identity',async t=>{
 const f=await fixture(t,{fileOps:{preflightRestore:async()=>{}}}),task=await useRemote(f),restore=await recovery(f.flow,task),started=Promise.withResolvers(),release=Promise.withResolvers();t.after(()=>release.resolve());
 let first=true,observed;
 f.engine.run=async args=>{
  if(args.operation==='points'){if(first){first=false;started.resolve();await release.promise;}return [{id:'20261212T010000Z',type:'full'}];}
  if(args.operation==='restore')observed=args;return {completed:true};
 };
 const reading=f.flow.points(1000,task.id,{expectedRevision:task.revision});await started.promise;
 const run=await submit(f.flow,restore);await f.flow.updateTarget(1000,task.targetId,{...native('ROTATED-WHILE-QUEUED'),expectedRevision:1});release.resolve();await reading;
 const completed=await finish(f.flow,run);assert.equal(completed.state,'succeeded',JSON.stringify(completed));assert.equal(observed.generation.target.credentials.password,'ROTATED-WHILE-QUEUED');assert.equal(observed.generation.options.passphrase,'FROZEN');assert.equal(observed.generation.id,task.generationId);
});

test('failed remote cleanup remains visible in the durable failed run',async t=>{
 const f=await fixture(t);f.engine.status=async()=>({duplicity:{state:'ready'},rclone:{state:'ready'}});
 f.engine.runFile=async({operation})=>{if(operation==='stream-capabilities')return {Features:{PutStream:true}};throw Object.assign(Error(),{code:operation==='stream-delete'?'cli_permission_denied':'cli_timeout'});};
 const source=await f.flow.createSource(1000,{type:'self-config',ext:{schemaVersion:1,scope:'complete-takeover'}});
 const archive=await f.flow.createProcessor(1000,{type:'archive',ext:{schemaVersion:1,format:'json',direction:'pack'}}),seal=await f.flow.createProcessor(1000,{type:'encryption',ext:{schemaVersion:1,format:'aes-256-gcm',direction:'encrypt',credential:'synthetic'}});
 const processor=await f.flow.createProcessor(1000,{type:'chain',ext:{schemaVersion:1,nodes:[{processorId:archive.id,nodeId:'archive'},{processorId:seal.id,nodeId:'seal'}]}});
 const target=await f.flow.createTarget(1000,{type:'file',ext:{schemaVersion:1,location:{kind:'native',url:'s3://synthetic/bucket',credentials:{}}}});
 const task=await f.flow.createTask(1000,{name:'export',type:'export-config',processorId:processor.id,targetId:target.id,ext:{schemaVersion:1,sources:[{sourceId:source.id,mountPath:''}]}});
 const run=await execute(f.flow,task);assert.equal(run.state,'failed');assert.equal(run.detail,'cli_timeout');assert.deepEqual(run.cleanup,{state:'warning',detail:'cleanup_uncertain'});
 assert.deepEqual((await f.store.listRuns(task.id))[0].cleanup,run.cleanup);
});
