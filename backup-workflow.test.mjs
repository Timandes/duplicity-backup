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
const flow=createWorkflow({store,engine,shares,tempDir:join(root,'tmp'),...options});t.after(async()=>{await flow.close();await fs.rm(root,{recursive:true,force:true});});const a=await flow.createTarget(1000,{name:'目标',kind:'local',shareId:'share-a',path:'archive'});const task=await flow.createTask(1000,{name:'备份',shareId:'share-a',source:'source',targetId:a.id,options:{}});return {root,store,flow,task,calls,shares,engine};}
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
test('stale revisions are rejected before executing CLI',async t=>{const {flow,task,calls}=await fixture(t);await assert.rejects(flow.backup(1000,task.id,{expectedRevision:99}),{code:'task_changed'});assert.equal(calls.length,0);});
test('source nesting into local repository is rejected before any backup',async t=>{const {flow,task,store}=await fixture(t);const a=(await store.listTargets())[0];await flow.updateTarget(1000,a.id,{name:'目标',kind:'local',shareId:'share-a',path:'source/archive',expectedRevision:a.revision});const updated=(await store.listTasks())[0];await assert.rejects(flow.backup(1000,task.id,{expectedRevision:updated.revision}),{code:'nested_repository'});});
test('restoring unknown recovery point is rejected and failure is recorded',async t=>{const {flow,task,store}=await fixture(t,{fileOps:{preflightRestore:async()=>{}}});const remote=await store.createTarget({name:'S3',kind:'native',url:'s3://test-bucket/archive',credentials:{}});const current=await store.updateTask(task.id,{name:task.name,shareId:task.shareId,source:task.source,targetId:remote.id,options:{},expectedRevision:task.revision});await assert.rejects(flow.restore(1000,task.id,{expectedRevision:current.revision,generationId:current.generationId,point:'20260101T010000Z',shareId:'share-a',destination:'new'}),{code:'snapshot_not_allowed'});const runs=await store.listRuns(task.id);assert.equal(runs[0].state,'failed');});
test('no authorization prevents task creation',async t=>{const {flow,task}=await fixture(t);await assert.rejects(flow.createTask(1000,{...task,shareId:'missing'}),{code:'authorization_required'});});
test('unnamed targets and tasks use the authorized share label on create and edit',async t=>{
 const {flow,task}=await fixture(t);
 const a=await flow.createTarget(1000,{kind:'local',shareId:'share-a',path:'archive'});assert.equal(a.name,'数据/archive');
 const b=await flow.createTask(1000,{shareId:'share-a',source:'source',targetId:a.id});assert.equal(b.name,'备份数据');
 const renamed=await flow.updateTask(1000,b.id,{name:'  custom  ',shareId:'share-a',source:'source',targetId:a.id,expectedRevision:b.revision});assert.equal(renamed.name,'custom');assert.equal(renamed.generationId,b.generationId);
 const reset=await flow.updateTask(1000,b.id,{name:'  ',shareId:'share-a',source:'source',targetId:a.id,expectedRevision:renamed.revision});assert.equal(reset.name,'备份数据');assert.equal(reset.generationId,b.generationId);
 const cleared=await flow.updateTarget(1000,a.id,{name:'',kind:'local',shareId:'share-a',path:'archive',expectedRevision:a.revision});assert.equal(cleared.name,'数据/archive');
 await assert.rejects(flow.createTask(1000,{name:'\n',shareId:'share-a',source:'source',targetId:a.id}),{code:'invalid_task'});
 assert.equal(task.name,'备份');
});
test('target connection test reads metadata without creating a task or writing backups',async t=>{
 const {flow,store,calls}=await fixture(t);const remote=await flow.createTarget(1000,{name:'远端',kind:'native',url:'s3://test-bucket/archive',credentials:{}});
 assert.deepEqual(await flow.testTarget(1000,remote.id,{expectedRevision:remote.revision}),{state:'readable'});assert.equal(calls.at(-1).operation,'points');assert.equal((await store.listTasks()).length,1);
});
async function useRemote(f){const a=await f.store.createTarget({name:'远端',kind:'native',url:'s3://bucket/archive',credentials:{}});return f.store.updateTask(f.task.id,{name:f.task.name,source:f.task.source,shareId:f.task.shareId,targetId:a.id,options:{},expectedRevision:f.task.revision});}
test('dot-prefixed child names do not bypass source and repository nesting protection',async t=>{
 const f=await fixture(t),a=(await f.store.listTargets())[0];await f.flow.updateTarget(1000,a.id,{name:a.name,kind:'local',shareId:a.shareId,path:'source/..archives',expectedRevision:a.revision});const updated=(await f.store.listTasks())[0];await assert.rejects(f.flow.backup(1000,f.task.id,{expectedRevision:updated.revision}),{code:'nested_repository'});
});
test('request cancellation covers source staging before any CLI write',async t=>{
 const f=await fixture(t,{fileOps:{stageSource:async(_root,_path,_stage,_auth,{signal})=>{await new Promise(r=>setTimeout(r,80));if(signal.aborted)throw Object.assign(new Error(),{code:'operation_interrupted'});return {sourcePath:'/synthetic'};}}}),task=await useRemote(f),controller=new AbortController();
 const pending=f.flow.backup(1000,task.id,{expectedRevision:task.revision},controller.signal);setTimeout(()=>controller.abort(),10);await assert.rejects(pending,{code:'operation_interrupted'});assert.equal(f.calls.length,0);
});
test('restore target is checked before repository extraction',async t=>{
 const f=await fixture(t,{fileOps:{preflightRestore:async()=>{throw Object.assign(new Error(),{code:'target_exists',status:409});}}}),task=await useRemote(f);
 await assert.rejects(f.flow.restore(1000,task.id,{expectedRevision:task.revision,point:'20261212T010000Z',shareId:task.shareId,destination:'existing'}),{code:'target_exists'});assert.equal(f.calls.length,0);
});
test('source authorization is rechecked after staging before remote writes',async t=>{
 let revoked=false;const f=await fixture(t,{fileOps:{stageSource:async()=>{revoked=true;return {sourcePath:'/synthetic'};}}}),task=await useRemote(f);
 f.shares.authorize=async()=>{if(revoked)throw Object.assign(new Error(),{code:'authorization_required',status:403});return true;};
 await assert.rejects(f.flow.backup(1000,task.id,{expectedRevision:task.revision}),{code:'authorization_required'});assert.equal(f.calls.length,0);
});
test('managed rclone file edits synchronize targets and retain historical endpoints',async t=>{
 const {flow,store,root,calls}=await fixture(t);const initial=await flow.rcloneRemotes();
 await flow.importRclone(1000,{config:'[cloud]\ntype=s3\nendpoint=https://old.example.test\nsecret_access_key=OLD',names:['cloud'],expectedRevision:initial.revision});
 const target=await flow.createTarget(1000,{kind:'rclone',remote:'cloud',path:'archive'});const task=await flow.createTask(1000,{shareId:'share-a',source:'source',targetId:target.id});
 let list=await flow.rcloneRemotes();await flow.saveRclone(1000,'cloud',{fields:{secret_access_key:'ROTATED',env_auth:'false'},expectedRevision:list.revision});let current=(await flow.tasks()).find(t=>t.id===task.id);assert.equal(current.generationId,task.generationId);
 list=await flow.rcloneRemotes();await flow.saveRclone(1000,'cloud',{fields:{endpoint:'https://new.example.test'},expectedRevision:list.revision});current=(await flow.tasks()).find(t=>t.id===task.id);assert.notEqual(current.generationId,task.generationId);
 assert.match((await store.resolveGeneration(task.id,task.generationId)).target.config,/old.example.test/);assert.match((await store.resolveGeneration(task.id,task.generationId)).target.config,/ROTATED/);
 await assert.rejects(flow.deleteRclone(1000,'cloud',{expectedRevision:(await flow.rcloneRemotes()).revision}),{code:'rclone_in_use'});
 assert.equal(JSON.stringify(await flow.rcloneRemotes()).includes('ROTATED'),false);assert.match(await fs.readFile(join(root,'state','rclone.conf'),'utf8'),/new.example.test/);
});
test('legacy same-name rclone targets migrate on startup without changing tasks or generations',async t=>{
 const {flow,store,task:local}=await fixture(t);const config='[cloud]\ntype=s3\nendpoint=https://one.example.test';
 const a=await store.createTarget({name:'legacy-a',kind:'rclone',remote:'cloud',path:'archive',config}),b=await store.createTarget({name:'legacy-b',kind:'rclone',remote:'cloud',path:'archive',config:config.replace('one.example','two.example')});
 const first=await store.createTask({name:'first',shareId:'share-a',source:'source',targetId:a.id}),second=await store.createTask({name:'second',shareId:'share-a',source:'source',targetId:b.id});
 const targets=await flow.targets();assert.notEqual(targets.find(t=>t.id===a.id).remote,targets.find(t=>t.id===b.id).remote);const tasks=await flow.tasks();assert.equal(tasks.find(t=>t.id===first.id).generationId,first.generationId);assert.equal(tasks.find(t=>t.id===second.id).generationId,second.generationId);assert.equal(tasks.find(t=>t.id===local.id).generationId,local.generationId);
 const remotes=await flow.rcloneRemotes();assert.equal(remotes.remotes.length,2);assert.deepEqual(await flow.targets(),targets);
});
test('password rotation follows the same managed Remote across historical paths but not independent remotes',async t=>{
 const {flow,store}=await fixture(t);let list=await flow.rcloneRemotes();await flow.importRclone(1000,{config:'[cloud]\ntype=s3\nendpoint=https://same.example.test\nsecret_access_key=OLD\n[other]\ntype=s3\nendpoint=https://same.example.test\nsecret_access_key=OTHER',names:['cloud','other'],expectedRevision:list.revision});
 let target=await flow.createTarget(1000,{kind:'rclone',remote:'cloud',path:'old'});const task=await flow.createTask(1000,{shareId:'share-a',source:'source',targetId:target.id});const oldId=task.generationId;
 target=await flow.updateTarget(1000,target.id,{kind:'rclone',remote:'cloud',path:'new',expectedRevision:target.revision});
 list=await flow.rcloneRemotes();await flow.saveRclone(1000,'cloud',{fields:{secret_access_key:'NEW'},expectedRevision:list.revision});
 let historical=await store.resolveGeneration(task.id,oldId);assert.equal(historical.target.path,'old');assert.match(historical.target.config,/NEW/);
 target=(await flow.targets()).find(t=>t.id===target.id);await flow.updateTarget(1000,target.id,{kind:'rclone',remote:'other',path:'new',expectedRevision:target.revision});historical=await store.resolveGeneration(task.id,oldId);assert.match(historical.target.config,/NEW/);assert.doesNotMatch(historical.target.config,/OTHER/);
 const changed=await flow.rcloneRemotes();await flow.saveRclone(1000,'cloud',{fields:{secret_access_key:'NEWER'},expectedRevision:changed.revision});assert.match((await store.resolveGeneration(task.id,oldId)).target.config,/NEWER/);assert.match((await store.resolveTarget(target.id)).config,/OTHER/);
});
test('legacy alias migration keeps historical paths connected for future credential rotation',async t=>{
 const {flow,store}=await fixture(t);let target=await store.createTarget({name:'legacy',kind:'rclone',remote:'cloud',path:'old',config:'[cloud]\ntype=s3\nendpoint=https://same.example.test\nsecret_access_key=OLD'});const task=await store.createTask({name:'legacy',shareId:'share-a',source:'source',targetId:target.id});
 await store.updateTarget(target.id,{name:'legacy',kind:'rclone',remote:'cloud',path:'new',config:target.config??'[cloud]\ntype=s3\nendpoint=https://same.example.test\nsecret_access_key=OLD',expectedRevision:target.revision});
 target=(await flow.targets()).find(t=>t.id===target.id);const before=await flow.rcloneRemotes();await flow.saveRclone(1000,target.remote,{fields:{secret_access_key:'NEW'},expectedRevision:before.revision});const historical=await store.resolveGeneration(task.id,task.generationId);assert.equal(historical.target.path,'old');assert.equal(historical.target.remote,target.remote);assert.match(historical.target.config,/NEW/);
});
test('accepted executions use their frozen deadline instead of the legacy query budget',async t=>{const f=await fixture(t,{operationTimeout:1,fileOps:{stageSource:async()=>{await new Promise(r=>setTimeout(r,30));return {sourcePath:'/synthetic'};}}}),task=await useRemote(f);const run=await f.flow.submit(1000,task.id,{expectedRevision:task.revision});let result;for(let i=0;i<200;i++){result=(await f.store.listRuns(task.id)).find(r=>r.id===run.id);if(!['queued','running','stopping'].includes(result?.state))break;await new Promise(r=>setTimeout(r,10));}assert.equal(result.state,'succeeded',JSON.stringify(result));});
test('background restore executes its pinned backup generation and publishes to the requested new path',async t=>{let published=false;const f=await fixture(t,{fileOps:{preflightRestore:async()=>{},publishRestore:async()=>{published=true;return {published:true};}}}),task=await useRemote(f);const restore=await f.flow.createTask(1000,{type:'restore',name:'background restore',targetId:task.targetId,config:{sourceTaskId:task.id,generationId:task.generationId,point:'20261212T010000Z',shareId:'share-a',destination:'restored'}});const run=await f.flow.submit(1000,restore.id,{expectedRevision:restore.revision});let result;for(let i=0;i<200;i++){result=(await f.store.listRuns(restore.id)).find(r=>r.id===run.id);if(!['queued','running','stopping'].includes(result?.state))break;await new Promise(r=>setTimeout(r,10));}assert.equal(result.state,'succeeded',JSON.stringify({result,calls:f.calls.map(c=>c.operation)}));assert.equal(published,true);});
for(const warning of [false,true])test(`background backup publishes one terminal state together with its ${warning?'cleanup warning':'retention result'}`,async t=>{
 const f=await fixture(t,{fileOps:{stageSource:async()=>({sourcePath:'/synthetic'})}});let task=await useRemote(f),backedUp=false;const point={id:'20261212T010000Z',type:'full',time:'2026-12-12T01:00:00.000Z'};
 f.engine.run=async args=>{if(args.operation==='backup'){backedUp=true;return {};}if(args.operation==='points')return backedUp?[point]:[];if(args.operation==='retention-preview'){if(warning)throw Error('synthetic cleanup failure');return {version:1,chains:[],points:[point.id]};}throw Error('unexpected operation');};
 task=await f.flow.saveTaskSettings(1000,task.id,{expectedRevision:task.revision,retention:{mode:'chains',count:2}});const terminal=[],save=f.store.saveRun;f.store.saveRun=async r=>{if(!['queued','running','stopping'].includes(r.state))terminal.push(structuredClone(r));return save(r);};
 await f.flow.submit(1000,task.id,{expectedRevision:task.revision});for(let i=0;i<300&&!terminal.length;i++)await new Promise(r=>setTimeout(r,10));await f.flow.close();assert.equal(terminal.length,1,'only automation may publish a terminal state');assert.equal(terminal[0].state,'succeeded');assert.ok(terminal[0].backupSucceededAt);assert.equal(terminal[0].retention.state,warning?'warning':'succeeded');
});

test('reports indirect target impact and synchronizes transitive changes on startup exactly once',async t=>{
 const f=await fixture(t);const config='[leaf]\ntype=smb\nhost=nas\npass=PRIVATE\n[vault]\ntype=crypt\nremote=leaf:data\npassword=CRYPT-PRIVATE\n[entry]\ntype=alias\nremote=vault:\n[other]\ntype=alias\nremote=leaf:other';
 let list=await f.flow.rcloneRemotes();await f.flow.importRclone(1000,{config,names:['leaf','vault','entry','other'],expectedRevision:list.revision});
 const target=await f.flow.createTarget(1000,{kind:'rclone',remote:'entry',path:'backup'}),second=await f.flow.createTarget(1000,{kind:'rclone',remote:'other',path:'backup'});
 const a=await f.flow.createTask(1000,{shareId:'share-a',source:'source',targetId:target.id});
 list=await f.flow.rcloneRemotes();const leaf=list.remotes.find(r=>r.name==='leaf');assert.deepEqual(leaf.targets.map(t=>[t.via,t.direct,t.taskCount]),[['entry',false,1],['other',false,0]]);
 assert.equal(list.remotes.find(r=>r.name==='entry').targets[0].direct,true);assert.equal(JSON.stringify(list).includes('PRIVATE'),false);
 await assert.rejects(f.flow.deleteRclone(1000,'leaf',{expectedRevision:list.revision}),{code:'rclone_in_use'});await assert.rejects(f.flow.deleteRclone(1000,'entry',{expectedRevision:list.revision}),{code:'rclone_in_use'});
 // Simulate a crash after config atomic write but before workflow/store sync.
 const file=join(f.root,'state','rclone.conf');await fs.writeFile(file,(await fs.readFile(file,'utf8')).replace('host = nas','host = moved'),{mode:0o600});
 await f.flow.init();assert.equal((await f.store.generations(a.id)).length,2);await f.flow.init();assert.equal((await f.store.generations(a.id)).length,2);
 assert.match((await f.store.resolveGeneration(a.id,a.generationId)).target.config,/host = nas/);assert.match((await f.store.resolveTarget(target.id)).config,/host = moved/);assert.ok(second.id);
});
test('passes composite browse policy and complete snapshot through the engine boundary',async t=>{
 const f=await browseFixture(t);await f.flow.importRclone(1000,{config:'[wrapper]\ntype=alias\nremote=cloud:bucket',names:['wrapper'],expectedRevision:f.revision});
 f.engine.browseRclone=async({remote,path,browsePolicy,configPath})=>{assert.equal(remote,'wrapper');assert.equal(path,'logical');assert.equal(browsePolicy.requireNonemptyEvidence,true);const content=await fs.readFile(configPath,'utf8');assert.match(content,/\[wrapper\]/);assert.match(content,/\[cloud\]/);return [];};
 await f.flow.browseRclone(1000,'wrapper',{path:'logical',expectedRevision:(await f.flow.rcloneRemotes()).revision});
});
test('composite execution URLs retain Target paths beneath combine mappings',async t=>{
 const f=await fixture(t);f.engine.status=async()=>({duplicity:{state:'ready'},rclone:{state:'ready'}});await f.flow.importRclone(1000,{config:'[leaf]\ntype=s3\n[root]\ntype=combine\nupstreams=pool=leaf:bucket',names:['leaf','root'],expectedRevision:(await f.flow.rcloneRemotes()).revision});
 const target=await f.flow.createTarget(1000,{kind:'rclone',remote:'root',path:'pool/backups'});await f.flow.testTarget(1000,target.id,{expectedRevision:target.revision});assert.equal(f.calls.at(-1).repository,'rclone://root:/pool/backups');
});
test('incomplete current dependencies block new backups while historical restore metadata remains usable',async t=>{
 const f=await fixture(t,{fileOps:{stageSource:async()=>({sourcePath:'/synthetic'})}});f.engine.status=async()=>({duplicity:{state:'ready'},rclone:{state:'ready'}});
 await f.flow.importRclone(1000,{config:'[leaf]\ntype=sftp\nhost=nas\nknown_hosts=TRUSTED\n[root]\ntype=alias\nremote=leaf:data',names:['leaf','root'],expectedRevision:(await f.flow.rcloneRemotes()).revision});
 const target=await f.flow.createTarget(1000,{kind:'rclone',remote:'root',path:'backup'}),task=await f.flow.createTask(1000,{shareId:'share-a',source:'source',targetId:target.id});
 await f.flow.importRclone(1000,{config:'[leaf]\ntype=sftp\nhost=nas',names:['leaf'],replace:true,expectedRevision:(await f.flow.rcloneRemotes()).revision});
 await assert.rejects(f.flow.backup(1000,task.id,{expectedRevision:task.revision}),{code:'rclone_not_ready'});assert.equal(f.calls.length,0);
 assert.equal((await f.flow.points(1000,task.id,{expectedRevision:task.revision,generationId:task.generationId})).points.length,1);
});
test('retired historical closure is size-preflighted before leaf credentials are saved',async t=>{
 const f=await fixture(t);const names=['s0','s1','s2','s3','root'],input=names.slice(0,4).map(name=>'['+name+']\ntype=sftp\nhost='+name+'\nknown_hosts=TRUSTED\n').join('')+'[root]\ntype=union\nupstreams=s0: s1: s2: s3:\n';
 await f.flow.importRclone(1000,{config:input,names,expectedRevision:(await f.flow.rcloneRemotes()).revision});const target=await f.flow.createTarget(1000,{kind:'rclone',remote:'root',path:'data'}),task=await f.flow.createTask(1000,{shareId:'share-a',source:'source',targetId:target.id});
 await f.flow.importRclone(1000,{config:'[root]\ntype=alias\nremote=s0:data',names:['root'],replace:true,expectedRevision:(await f.flow.rcloneRemotes()).revision});
 for(let i=0;i<3;i++)await f.flow.saveRclone(1000,'s'+i,{fields:{known_hosts:'K'.repeat(16384)},expectedRevision:(await f.flow.rcloneRemotes()).revision});
 const file=join(f.root,'state','rclone.conf'),before=await fs.readFile(file,'utf8');
 await assert.rejects(f.flow.saveRclone(1000,'s3',{fields:{known_hosts:'K'.repeat(16384)},expectedRevision:(await f.flow.rcloneRemotes()).revision}),{code:'rclone_snapshot_too_large'});
 assert.equal(await fs.readFile(file,'utf8'),before);await f.flow.init();assert.ok(Buffer.byteLength((await f.store.resolveGeneration(task.id,task.generationId)).target.config)<=65536);
});
test('preexisting oversized private snapshots remain repairable through normal Remote edits',async t=>{
 const f=await fixture(t),{DatabaseSync}=await import('node:sqlite'),{createHash}=await import('node:crypto'),{parseRcloneFile,serializeRclone}=await import('./backup-rclone-format.mjs');
 const names=['s0','s1','s2','s3','root'],input=names.slice(0,4).map(name=>'['+name+']\ntype=sftp\nhost='+name+'\nknown_hosts=TRUSTED\n').join('')+'[root]\ntype=union\nupstreams=s0: s1: s2: s3:\n';
 await f.flow.importRclone(1000,{config:input,names,expectedRevision:(await f.flow.rcloneRemotes()).revision});const target=await f.flow.createTarget(1000,{kind:'rclone',remote:'root',path:'data'}),task=await f.flow.createTask(1000,{shareId:'share-a',source:'source',targetId:target.id});
 const historical=await f.store.resolveGeneration(task.id,task.generationId);await f.flow.close();
 const text='K'.repeat(16384),state=join(f.root,'state'),hostFile=join(state,'rclone-hosts',createHash('sha256').update(text).digest('hex')+'.known_hosts');await fs.writeFile(hostFile,text+'\n',{mode:0o600});
 const physical=parseRcloneFile(await fs.readFile(join(state,'rclone.conf'),'utf8')),logical=parseRcloneFile(historical.target.config);for(const name of names.slice(0,4)){physical.get(name).known_hosts_file=hostFile;logical.get(name).known_hosts=text;}
 await fs.writeFile(join(state,'rclone.conf'),serializeRclone(physical),{mode:0o600});historical.target.config=serializeRclone(logical);assert.ok(Buffer.byteLength(historical.target.config)>65536);
 const db=new DatabaseSync(join(state,'backup.sqlite'));db.prepare('UPDATE generations SET body=? WHERE id=?').run(JSON.stringify(historical),historical.id);db.close();
 const store=createStore({stateDir:state}),flow=createWorkflow({store,engine:f.engine,shares:f.shares,tempDir:join(f.root,'tmp2')});t.after(()=>flow.close());await flow.init();assert.equal((await flow.rcloneRemotes()).remotes.find(r=>r.name==='root').ready,false);
 await flow.saveRclone(1000,'s0',{fields:{known_hosts:'TRUSTED'},expectedRevision:(await flow.rcloneRemotes()).revision});await flow.init();assert.equal((await flow.rcloneRemotes()).remotes.find(r=>r.name==='root').ready,true);assert.ok(Buffer.byteLength((await store.resolveGeneration(task.id,task.generationId)).target.config)<=65536);
});
test('legacy primitive values survive migration initialization restart and unmatched history reads',async t=>{
 const f=await fixture(t);f.engine.status=async()=>({duplicity:{state:'ready'},rclone:{state:'ready'}});
 const target=await f.store.createTarget({kind:'rclone',remote:'legacy',path:'bucket',config:'[legacy]\ntype=s3\nenv_auth=\nsession_token='+ 'x'.repeat(4097)}),task=await f.store.createTask({name:'旧配置',shareId:'share-a',source:'source',targetId:target.id,options:{}});
 await f.flow.init();const current=await f.store.resolveTarget(target.id);assert.equal(current.rcloneManaged,true);assert.match(current.config,/session_token = x{4097}/);
 await f.flow.close();await fs.writeFile(join(f.root,'state','rclone.conf'),'',{mode:0o600});const store=createStore({stateDir:join(f.root,'state')}),flow=createWorkflow({store,engine:f.engine,shares:f.shares,tempDir:join(f.root,'legacy-tmp')});t.after(()=>flow.close());await flow.init();assert.equal((await flow.points(1000,task.id,{expectedRevision:(await store.resolveTask(task.id)).revision,generationId:task.generationId})).points.length,1);
});
