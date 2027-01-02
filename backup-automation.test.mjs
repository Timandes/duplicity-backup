import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs/promises';import os from 'node:os';import {join} from 'node:path';import {createStore} from './backup-store.mjs';
const pause=ms=>new Promise(r=>setTimeout(r,ms));
async function fixture(t,runner,options={}){const {createAutomation}=await import('./backup-automation.mjs').catch(()=>({}));assert.equal(typeof createAutomation,'function','persistent background automation must be implemented');const root=await fs.mkdtemp(join(os.tmpdir(),'db-auto-')),store=createStore({stateDir:join(root,'state')});await store.init();
 const target=await store.createTarget({type:'duplicity',ext:{schemaVersion:1,location:{kind:'native',url:'s3://synthetic/archive'}}});
 const source=await store.createSource({name:'tree',type:'directory',ext:{schemaVersion:1,shareId:'source',path:''}});
 const processor=await store.createProcessor({name:'encrypted',type:'duplicity',ext:{schemaVersion:1,mode:'full-and-incremental',compression:true,volumeSizeMiB:100,fullIfOlderThan:'1M',encryption:{enabled:true,credential:'key'}}});
 const create=()=>store.createTask({name:'files',type:'backup',targetId:target.id,processorId:processor.id,ext:{schemaVersion:1,sources:[{sourceId:source.id,mountPath:''}]}});
 const task=await create();
 const auto=createAutomation({store,execute:runner,...options});await auto.init();t.after(async()=>{await auto.close();await store.close();await fs.rm(root,{recursive:true,force:true});});return {auto,store,task,create};}
async function finish(store,id){for(let i=0;i<300;i++){const r=(await store.listRuns(id)).find(r=>!['queued','running','stopping'].includes(r.state));if(r)return r;await pause(10);}throw Error('background run did not complete');}
test('accepted requests return queued/running IDs and finish without an HTTP request lifetime',async t=>{let release;const gate=new Promise(r=>release=r);const {auto,store,task}=await fixture(t,async()=>gate);const run=await auto.submit(1000,task.id,{expectedRevision:task.revision});assert.ok(['queued','running'].includes(run.state));assert.ok(run.id);release();assert.equal((await finish(store,task.id)).state,'succeeded');});
test('different generations execute concurrently while one generation remains exclusive',async t=>{let active=0,peak=0,release;const gate=new Promise(r=>release=r);const {auto,store,task,create}=await fixture(t,async()=>{active++;peak=Math.max(peak,active);await gate;active--;});t.after(()=>release());const second=await create();await Promise.all([auto.submit(1000,task.id,{expectedRevision:task.revision}),auto.submit(1000,second.id,{expectedRevision:second.revision})]);for(let i=0;i<300&&active<2;i++)await pause(10);const observed=peak;release();assert.equal(observed,2);await finish(store,task.id);await finish(store,second.id);});
test('replace waits for the old executor cleanup before starting the replacement',async t=>{let active=0,peak=0,count=0;const {auto,store,task}=await fixture(t,async(_u,_task,_g,_run,signal)=>{active++;peak=Math.max(peak,active);const n=++count;if(n===1){await new Promise(r=>signal.addEventListener('abort',r,{once:true}));await pause(30);}active--;signal.throwIfAborted();});const current=await store.saveTaskSettings(task.id,{execution:{timeoutSeconds:10,overlapPolicy:'replace'},expectedRevision:task.revision});await auto.submit(1000,current.id,{expectedRevision:current.revision});await pause(20);const next=await auto.submit(1000,current.id,{expectedRevision:current.revision});for(let i=0;i<200;i++){const r=(await store.listRuns(task.id)).find(r=>r.id===next.id);if(r.state==='succeeded')break;await pause(10);}assert.equal(peak,1);assert.equal(count,2);assert.equal((await store.listRuns(task.id)).find(r=>r.id===next.id).state,'succeeded');});
test('a timeout aborts execution and only releases the slot after cleanup',async t=>{
 const cleaning=Promise.withResolvers(),release=Promise.withResolvers();let cleaned=false;
 const {auto,store,task}=await fixture(t,async(_u,_t,_g,_r,signal)=>{
  await new Promise(r=>signal.addEventListener('abort',r,{once:true}));cleaning.resolve();await release.promise;cleaned=true;signal.throwIfAborted();
 });
 t.after(()=>release.resolve());
 const current=await store.saveTaskSettings(task.id,{expectedRevision:task.revision,execution:{timeoutSeconds:1,overlapPolicy:'skip'}});
 await auto.submit(1000,current.id,{expectedRevision:current.revision});await cleaning.promise;
 assert.equal(cleaned,false);assert.equal(auto.activeCount,1);assert.equal((await store.listRuns(task.id))[0].state,'running');
 release.resolve();const done=await finish(store,task.id);assert.equal(done.state,'failed');assert.equal(done.detail,'cli_timeout');assert.equal(cleaned,true);
 // Durable terminal state can become readable before the pump's finally tick.
 for(let i=0;i<300&&auto.activeCount;i++)await pause(10);assert.equal(auto.activeCount,0);
});
test('FIFO scheduled concurrency and stop queued requests are durable',async t=>{const started=[];let release;const gate=new Promise(r=>release=r);const {auto,store,task,create}=await fixture(t,async(_uid,t)=>{started.push(t.id);await gate;});await store.saveSettings({scheduledConcurrency:1});const other=await create();const schedule={enabled:true,mode:'cron',timeZone:'UTC',expression:'0 0 * * *'};await store.saveSchedule(task.id,schedule,task.revision,1000);await store.saveSchedule(other.id,schedule,other.revision,1000);await auto.submit(1000,task.id,{expectedRevision:task.revision},{trigger:'schedule'});const waiting=await auto.submit(1000,other.id,{expectedRevision:other.revision},{trigger:'schedule'});await pause(20);assert.deepEqual(started,[task.id]);await auto.stop(other.id,waiting.id);release();await finish(store,task.id);assert.equal((await store.listRuns(other.id))[0].state,'canceled');});
test('real cron registration starts only new occurrences and disabling prevents new admissions',async t=>{let count=0;const {auto,store,task}=await fixture(t,async()=>{count++;});const current=await auto.saveSchedule(1000,task.id,{expectedRevision:task.revision,schedule:{enabled:true,mode:'cron',timeZone:'UTC',expression:'* * * * * *'}});for(let i=0;i<150&&count===0;i++)await pause(20);assert.ok(count>0);await auto.saveSchedule(1000,task.id,{expectedRevision:current.revision,schedule:null});const stopped=count;await pause(1200);assert.equal(count,stopped);});
test('replace across a changed generation waits until old cleanup has completed',async t=>{let count=0,cleaning=false,overlap=false;const {auto,store,task}=await fixture(t,async(_u,_t,_g,_r,signal)=>{if(++count===1){await new Promise(r=>signal.addEventListener('abort',r,{once:true}));cleaning=true;await pause(150);cleaning=false;signal.throwIfAborted();}else overlap=cleaning;});let current=await store.saveTaskSettings(task.id,{execution:{timeoutSeconds:20,overlapPolicy:'replace'},expectedRevision:task.revision});await auto.submit(1000,current.id,{expectedRevision:current.revision});for(let i=0;i<100&&!count;i++)await pause(10);await store.updateSource(task.ext.sources[0].sourceId,{name:'tree',type:'directory',ext:{schemaVersion:1,shareId:'source',path:'new-source'},expectedRevision:1});current=await store.resolveTask(task.id);const next=await auto.submit(1000,current.id,{expectedRevision:current.revision});for(let i=0;i<300;i++){if((await store.listRuns(task.id)).find(r=>r.id===next.id)?.state==='succeeded')break;await pause(10);}assert.equal(count,2);assert.equal(overlap,false);});
test('disabling a schedule durably cancels its queued occurrence without starting it',async t=>{let release;const gate=new Promise(r=>release=r),started=[];const {auto,store,task,create}=await fixture(t,async(_u,t)=>{started.push(t.id);await gate;});const other=await create();await store.saveSettings({scheduledConcurrency:1});const schedule={enabled:true,mode:'cron',timeZone:'UTC',expression:'0 0 * * *'};await store.saveSchedule(task.id,schedule,task.revision,1000);const second=await store.saveSchedule(other.id,schedule,other.revision,1000);await auto.submit(1000,task.id,{expectedRevision:task.revision},{trigger:'schedule'});const queued=await auto.submit(1000,other.id,{expectedRevision:second.revision},{trigger:'schedule'});await auto.saveSchedule(1000,other.id,{expectedRevision:second.revision,schedule:null});release();await finish(store,task.id);const result=await finish(store,other.id);assert.equal(result.id,queued.id);assert.equal(result.state,'canceled');assert.deepEqual(started,[task.id]);});
test('admission validates forceFull and pins the recovery repository while the backup is active',async t=>{
 const started=Promise.withResolvers(),release=Promise.withResolvers(),order=[];
 const {auto,store,task}=await fixture(t,async(_uid,task,g,run,signal,sourceGeneration)=>{
  order.push([task.type,g.id,sourceGeneration?.id]);
  if(task.type==='backup'){started.resolve();await release.promise;}
 });
 const source=await store.createSource({name:'point',type:'duplicity-point',ext:{schemaVersion:1,sourceTaskId:task.id,generationId:task.generationId,point:'20261212T010000Z'}});
 const processor=await store.createProcessor({name:'copy',type:'nop',ext:{schemaVersion:1}});
 const target=await store.createTarget({type:'directory',ext:{schemaVersion:1,shareId:'source',path:'restored',mode:'create-new'}});
 const restore=await store.createTask({name:'point',type:'restore',targetId:target.id,processorId:processor.id,ext:{schemaVersion:1,sources:[{sourceId:source.id,mountPath:''}]}});
 for(const [item,value] of [[task,1],[restore,true],[restore,false]])await assert.rejects(auto.submit(1000,item.id,{expectedRevision:1,forceFull:value}),{code:'invalid_task'});
 await auto.submit(1000,task.id,{expectedRevision:task.revision,forceFull:true});
 await started.promise;
 try{
  await auto.submit(1000,restore.id,{expectedRevision:restore.revision});
  await pause(50);
  assert.deepEqual(order,[['backup',task.generationId,undefined]]);
  assert.equal(auto.pendingCount,1);
 }finally{release.resolve();}
 assert.equal((await finish(store,restore.id)).state,'succeeded');
 assert.deepEqual(order.at(-1),['restore',restore.generationId,task.generationId]);
});

test('a rejected scheduled admission cannot be retried for the same occurrence or record a stale schedule',async t=>{
 const {auto,store,task}=await fixture(t,async()=>assert.fail('must not execute'),{
  admission:fn=>fn(()=>{throw Object.assign(Error('PRIVATE'),{code:'unsafe_detail'});})
 });
 const plan=await store.saveSchedule(task.id,{enabled:true,mode:'cron',timeZone:'UTC',expression:'0 0 * * *'},1,1000);
 const occurrence={triggerKey:'UTC|2027-01-01T00:00:00.000',scheduledAt:'2027-01-01T00:00:00.000Z'};
 const submit=scheduleRevision=>auto.submit(1000,task.id,{expectedRevision:plan.revision},{trigger:'schedule',occurrence,scheduleRevision});
 await assert.rejects(submit(1),{code:'task_changed'});
 assert.deepEqual(await store.listRuns(task.id),[]);
 const run=await submit(plan.scheduleRevision);
 assert.equal(run.state,'failed');assert.equal(run.detail,'cli_failed');
 await assert.rejects(submit(plan.scheduleRevision),{code:'operation_busy'});
 const runs=await store.listRuns(task.id);
 assert.equal(runs.length,1);assert.equal(runs[0].triggerKey,occurrence.triggerKey);
 assert.doesNotMatch(JSON.stringify(runs),/PRIVATE|unsafe_detail/);
});
