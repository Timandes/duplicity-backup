import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {createStore} from './backup-store.mjs';
import {backupEntities,entity,taskBody} from './test-fixtures/entities.mjs';

async function fixture(t){
 const root=await fs.mkdtemp(join(os.tmpdir(),'db-independent-')),stateDir=join(root,'state');
 let store=createStore({stateDir});
 t.after(async()=>{await store.close();await fs.rm(root,{recursive:true,force:true});});
 await store.init();
 return {store,...await backupEntities(store),reopen:async()=>{
  await store.close();store=createStore({stateDir});await store.init();return store;
 }};
}
test('new backup tasks have keep-all, no schedule, execution settings and independent revisions',async t=>{const {store,task,body}=await fixture(t);assert.equal(task.type,'backup');assert.deepEqual(task.retention,{mode:'all'});assert.equal(task.schedule,null);assert.deepEqual(task.execution,{timeoutSeconds:21600,overlapPolicy:'skip'});const changed=await store.updateTask(task.id,{...body,name:'renamed',retention:{mode:'chains',count:2},expectedRevision:task.revision});assert.equal(changed.generationId,task.generationId);assert.equal(changed.executionRevision,task.executionRevision);assert.deepEqual(changed.retention,{mode:'chains',count:2});});
test('restore tasks and retained point sources pin the old generation',async t=>{
 const {store,task,source}=await fixture(t);
 const point=await store.createSource(entity('duplicity-point',{sourceTaskId:task.id,generationId:task.generationId,point:'20261229T010000Z'}));
 const nop=await store.createProcessor(entity('nop'));
 const target=await store.createTarget(entity('directory',{shareId:'restore',path:'new',mode:'create-new'}));
 const restored=await store.createTask(taskBody(point.id,nop.id,target.id,{type:'restore'}));
 assert.equal(restored.type,'restore');
 assert.equal(restored.ext.sources[0].sourceId,point.id);
 assert.equal(JSON.stringify(restored).includes('passphrase'),false);
 await store.updateSource(source.id,{...entity('directory',{shareId:'new',path:''}),expectedRevision:source.revision});
 const current=(await store.listTasks()).find(t=>t.id===task.id);
 assert.notEqual(current.generationId,task.generationId);
 assert.equal((await store.resolveExecution(restored.id)).sourceGeneration.id,task.generationId);
 await assert.rejects(store.deleteTask(task.id,current.revision),{code:'task_in_use'});
 await store.deleteTask(restored.id,restored.revision);
 await assert.rejects(store.deleteTask(task.id,current.revision),{code:'task_in_use'});
 await store.deleteSource(point.id,point.revision);
 await store.deleteTask(task.id,current.revision);
});
test('schedule and concurrency settings persist, waiting requests are canceled on restart',async t=>{const f=await fixture(t);await f.store.saveSettings({scheduledConcurrency:3});const task=await f.store.saveSchedule(f.task.id,{enabled:true,mode:'cron',timeZone:'UTC',expression:'*/5 * * * * *'},f.task.revision,1000);assert.equal(task.executionRevision,f.task.executionRevision);await f.store.saveRun({id:'queued',taskId:task.id,generationId:task.generationId,kind:'backup',state:'queued'});const again=await f.reopen();assert.equal((await again.settings()).scheduledConcurrency,3);assert.equal((await again.listTasks())[0].schedule.expression,'*/5 * * * * *');assert.equal((await again.listRuns(task.id))[0].state,'canceled');});
for(const version of [1,2])test('schema '+version+' is rejected without conversion, backups or data loss',async t=>{
 const root=await fs.mkdtemp(join(os.tmpdir(),'db-schema-')),stateDir=join(root,'state');
 await fs.mkdir(stateDir,{mode:0o700});
 const file=join(stateDir,'backup.sqlite'),db=new DatabaseSync(file);
 db.exec("CREATE TABLE tasks(id TEXT PRIMARY KEY,body TEXT NOT NULL); INSERT INTO tasks VALUES('keep','sentinel'); PRAGMA user_version="+version);
 db.close();await fs.chmod(file,0o600);
 const before=await fs.readFile(file),store=createStore({stateDir});
 t.after(async()=>{await store.close();await fs.rm(root,{recursive:true,force:true});});
 await assert.rejects(store.init(),{code:'storage_unavailable'});
 assert.deepEqual(await fs.readFile(file),before);
 assert.deepEqual(await fs.readdir(stateDir),['backup.sqlite']);
});
test('restart preserves a durable successful backup checkpoint and marks only cleanup uncertain',async t=>{const f=await fixture(t);const checkpoint='2026-12-29T01:00:00.000Z';await f.store.saveRun({id:'checkpointed',taskId:f.task.id,generationId:f.task.generationId,kind:'backup',state:'running',backupSucceededAt:checkpoint});const store=await f.reopen(),run=(await store.listRuns(f.task.id))[0];assert.equal(run.state,'succeeded');assert.equal(run.backupSucceededAt,checkpoint);assert.deepEqual(run.retention,{state:'warning',detail:'retention_uncertain'});});
