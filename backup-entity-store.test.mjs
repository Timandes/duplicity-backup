import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {createStore} from './backup-store.mjs';
import {entity,chain,directory,local,duplicity,backupEntities,taskBody} from './test-fixtures/entities.mjs';

async function fixture(t){
 const stateDir=await fs.mkdtemp(join(tmpdir(),'entity-test-'));
 const store=createStore({stateDir});
 t.after(async()=>{await store.close();await fs.rm(stateDir,{recursive:true,force:true});});
 return store;
}

test('old or unknown databases are refused byte for byte, with no backup or migration',async t=>{
 for(const version of [1,2,4]){
  const store=await fixture(t),file=join(store.stateDir,'backup.sqlite');
  const db=new DatabaseSync(file);
  db.exec('CREATE TABLE tasks(id TEXT PRIMARY KEY,body TEXT NOT NULL); PRAGMA user_version='+version);
  db.close();await fs.chmod(file,0o600);
  const original=await fs.readFile(file);
  await assert.rejects(store.init(),{code:'storage_unavailable'});
  assert.deepEqual(await fs.readFile(file),original);
  assert.deepEqual(await fs.readdir(store.stateDir),['backup.sqlite']);
 }
});

test('legacy fields and unsupported ext are rejected even on otherwise valid requests',async t=>{
 const store=await fixture(t);
 await assert.rejects(store.createTarget({kind:'local',name:'x',shareId:'x',path:''}),{code:'invalid_target'});
 for(const field of ['kind','path','url','credentials','config'])await assert.rejects(store.createTarget({...local(),[field]:'x'}),{code:'invalid_target'});
 const {body}=await backupEntities(store);
 for(const field of ['source','shareId','options','config'])await assert.rejects(store.createTask({...body,[field]:'x'}),{code:'invalid_task'});
 await assert.rejects(store.createSource(entity('directory',{path:'',shareId:'x',schemaVersion:2})),{code:'invalid_source'});
 await assert.rejects(store.createProcessor(entity('nop',{command:'echo'})),{code:'invalid_processor'});
});
test('generated names survive reopening and configuration import as canonical metadata',async t=>{
 const store=await fixture(t),copy=await fixture(t);
 const source=await store.createSource({...directory('a'.repeat(251)+'📷'),name:''});
 const processor=await store.createProcessor({...duplicity(),name:undefined});
 const target=await store.createTarget(local());
 const task=await store.createTask(taskBody(source.id,processor.id,target.id));
 await store.close();
 const reopened=createStore({stateDir:store.stateDir});
 try{
  await reopened.init();
  assert.equal((await reopened.resolveSource(source.id)).name,source.name);
  assert.equal((await reopened.resolveProcessor(processor.id)).name,'Duplicity · 全量与增量');
  await reopened.updateProcessor(processor.id,{...duplicity(),name:' 自定义 ',expectedRevision:1});
  assert.equal((await reopened.resolveTask(task.id)).generationId,task.generationId);
  await copy.importPrivate(await reopened.exportPrivate());
  assert.equal((await copy.resolveSource(source.id)).name,source.name);
  assert.equal((await copy.resolveProcessor(processor.id)).name,'自定义');
 }finally{await reopened.close();}
});

test('ordered repeated source bindings reject root and ancestor conflicts, traversal and dangling references',async t=>{
 const store=await fixture(t),{source,body,task}=await backupEntities(store);
 const sources=['z','a/b'].map(mountPath=>({sourceId:source.id,mountPath}));
 const edit=bindings=>store.updateTask(task.id,{...body,expectedRevision:1,ext:{schemaVersion:1,sources:bindings}});
 for(const path of ['z','z/child','../unsafe','/abs',''])await assert.rejects(edit([sources[0],{sourceId:source.id,mountPath:path}]));
 await assert.rejects(edit([]));
 await assert.rejects(edit([{sourceId:'missing',mountPath:''}]),{code:'source_not_found'});
 const next=await edit(sources);
 assert.deepEqual(next.ext.sources,sources);
 const snapshot=await store.resolveGeneration(task.id);
 assert.deepEqual(snapshot.sourcesSnapshot.map(b=>[b.mountPath,b.source.ext.path]),[['z','photos'],['a/b','photos']]);
 await assert.rejects(edit(sources),{code:'task_changed'});
 await assert.rejects(store.deleteSource(source.id,1),{code:'source_in_use'});
 await store.deleteTask(task.id,next.revision);
 await store.deleteSource(source.id,1);
 assert.deepEqual(await store.listSources(),[]);
});

test('processor DAG validates cycles, node uniqueness, references, composition and expansion limits atomically',async t=>{
 const store=await fixture(t),nop=await store.createProcessor(entity('nop'));
 const nested=await store.createProcessor(chain(nop.id,nop.id)),outer=await store.createProcessor(chain(nested.id));
 await assert.rejects(store.deleteProcessor(nop.id,1),{code:'processor_in_use'});
 await assert.rejects(store.updateProcessor(nested.id,{...chain(outer.id),expectedRevision:1}),{code:'processor_cycle'});
 await assert.rejects(store.createProcessor(chain('missing')),{code:'processor_not_found'});
 const duplicate=chain(nop.id,nop.id);duplicate.ext.nodes[1].nodeId='node-0';
 await assert.rejects(store.createProcessor(duplicate),{code:'invalid_processor'});
 const gzip=await store.createProcessor(entity('compression',{algorithm:'gzip',direction:'compress'}));
 const dup=await store.createProcessor(duplicity());
 await assert.rejects(store.createProcessor(chain(dup.id,gzip.id)),{code:'incompatible_processor'});
 await assert.rejects(store.createProcessor(chain(...Array(64).fill(nested.id))),{code:'processor_limit'});
 assert.equal((await store.resolveProcessor(nested.id)).revision,1);
 await store.deleteProcessor(outer.id,1);await store.deleteProcessor(nested.id,1);await store.deleteProcessor(nop.id,1);
 assert.deepEqual((await store.listProcessors()).map(p=>p.type),['compression','duplicity']);
});

test('nested edits replace every dependent content generation and leave admitted and historical credentials intact',async t=>{
 const store=await fixture(t),source=await store.createSource(entity('self-config',{scope:'complete-takeover'}));
 const archive=await store.createProcessor(entity('archive',{format:'json',direction:'pack'}));
 const encryption=credential=>entity('encryption',{format:'aes-256-gcm',direction:'encrypt',credential});
 const cipher=await store.createProcessor(encryption('SECRET'));
 const inner=await store.createProcessor(chain(cipher.id)),root=await store.createProcessor(chain(archive.id,inner.id));
 const target=await store.createTarget(entity('download',{fileName:'setup.bin'}));
 const create=()=>store.createTask(taskBody(source.id,root.id,target.id,{type:'export-config'}));
 const tasks=[await create(),await create()];
 await assert.rejects(store.deleteProcessor(root.id,1),{code:'processor_in_use'});
 const admitted=await store.resolveExecution(tasks[0].id);
 const secret=g=>g.processorSnapshot.ext.nodes[1].processor.ext.nodes[0].processor.ext.credential;
 await store.updateProcessor(cipher.id,{...encryption(undefined),name:'renamed',expectedRevision:1});
 assert.equal((await store.resolveTask(tasks[0].id)).generationId,tasks[0].generationId);
 await store.updateProcessor(cipher.id,{...encryption('NEW-SECRET'),expectedRevision:2});
 for(const task of tasks){
  const fresh=await store.resolveGeneration(task.id);
  assert.notEqual(fresh.id,task.generationId);
  assert.equal(secret(fresh),'NEW-SECRET');
  assert.equal(secret(await store.resolveGeneration(task.id,task.generationId)),'SECRET');
  assert.doesNotMatch(JSON.stringify([cipher,await store.listProcessors(),await store.generations(task.id),await store.listTasks()]),/SECRET/);
 }
 assert.equal(secret(admitted.generation),'SECRET');
 const copy=await fixture(t);await copy.importPrivate(await store.exportPrivate());
 assert.equal(secret(await copy.resolveGeneration(tasks[0].id,tasks[0].generationId)),'SECRET');
});

test('source edits propagate, metadata stays in the same generation and invalid task capabilities roll back',async t=>{
 const store=await fixture(t),{source,task,processor,body}=await backupEntities(store);
 await store.updateSource(source.id,{...directory(),name:'renamed',expectedRevision:1});
 assert.equal((await store.resolveTask(task.id)).generationId,task.generationId);
 await store.updateSource(source.id,{...directory('new'),expectedRevision:2});
 const current=await store.resolveTask(task.id);
 assert.notEqual(current.generationId,task.generationId);
 await assert.rejects(store.updateSource(source.id,{...directory('stale'),expectedRevision:2}),{code:'source_changed'});
 await assert.rejects(store.updateProcessor(processor.id,{...entity('nop'),expectedRevision:1}));
 await assert.rejects(store.createTask({...body,retention:{mode:'files',count:2}}),{code:'invalid_retention'});
 assert.equal((await store.resolveProcessor(processor.id)).type,'duplicity');
 assert.equal((await store.generations(task.id)).length,2);
});

test('restore source pins a matching backup generation, and blocks deletion until unbound',async t=>{
 const store=await fixture(t),{task}=await backupEntities(store);
 const point=sourceTaskId=>entity('duplicity-point',{sourceTaskId,generationId:task.generationId,point:'20251231T111111Z'});
 const other=await backupEntities(store);
 await assert.rejects(store.createSource(point(other.task.id)),{code:'generation_not_found'});
 const source=await store.createSource(point(task.id)),nop=await store.createProcessor(entity('nop'));
 const target=await store.createTarget(entity('directory',{shareId:'out',path:'new',mode:'create-new'}));
 const restore=await store.createTask(taskBody(source.id,nop.id,target.id,{type:'restore'}));
 assert.equal((await store.resolveExecution(restore.id)).sourceGeneration.id,task.generationId);
 await assert.rejects(store.deleteTask(task.id,1),{code:'task_in_use'});
 await store.deleteTask(restore.id,1);await store.deleteSource(source.id,1);await store.deleteTask(task.id,1);
});

test('private import validates historical definitions and live graph before replacement, pauses schedules and omits active work',async t=>{
 const store=await fixture(t),copy=await fixture(t);
 const {task}=await backupEntities(store);
 await store.saveSchedule(task.id,{mode:'cron',timeZone:'UTC',expression:'0 0 * * *',enabled:true},1,1000);
 await store.saveSettings({scheduledConcurrency:4});
 await store.saveRun({id:'active',kind:'backup',taskId:task.id,generationId:task.generationId,state:'queued'});
 const data=await store.exportPrivate();
 assert.doesNotMatch(JSON.stringify(data),/"active"/);
 const original=await backupEntities(copy);
 for(const mutate of [
  v=>v.schemaVersion=2,v=>v.sources=[],v=>v.processors.push(v.processors[0]),v=>v.generations[0].processorSnapshot.type='shell',
  v=>v.tasks[0].id='../outside',v=>v.tasks[0].ext.sources[0].mountPath='../outside',v=>v.generations[0].targetSnapshot.ext.location.path='../escape',
  v=>v.generations[0].sourcesSnapshot[0].source.ext.path='different',v=>v.tasks[0].generationId='missing'
 ]){
  const invalid=structuredClone(data);mutate(invalid);
  await assert.rejects(copy.importPrivate(invalid));
  assert.equal((await copy.listTasks())[0].id,original.task.id);
 }
 await copy.importPrivate(data);
 assert.equal((await copy.resolveTask(task.id)).schedule.enabled,false);
 assert.equal((await copy.settings()).scheduledConcurrency,4);
 assert.deepEqual(await copy.listRuns(task.id),[]);
 await assert.rejects(store.importPrivate(data),{code:'operation_busy'});
});

test('admission keeps a private generation and policy snapshot while public runs expose no credential material',async t=>{
 const store=await fixture(t);
 const {task}=await backupEntities(store,{processor:duplicity({encryption:{enabled:true,credential:'PRIVATE'}})});
 const run={id:'job',state:'queued',taskId:task.id,generationId:task.generationId,kind:'backup',trigger:'manual'};
 await store.saveRun(run);
 await store.saveTaskSettings(task.id,{expectedRevision:1,execution:{timeoutSeconds:10,overlapPolicy:'skip'}});
 await store.saveRun({...run,state:'running'});
 const [saved]=await store.listRuns(task.id);
 assert.equal(saved.executionSnapshot.execution.timeoutSeconds,21600);
 assert.equal(saved.executionSnapshot.generationId,task.generationId);
 assert.doesNotMatch(JSON.stringify([saved,await store.listTasks()]),/PRIVATE/);
 await assert.rejects(store.deleteRun(task.id,run.id,2),{code:'operation_busy'});
 await assert.rejects(store.deleteTask(task.id,2),{code:'operation_busy'});
 const other=await backupEntities(store);
 await assert.rejects(store.saveRun({...run,taskId:other.task.id}),{code:'generation_not_found'});
 await store.saveRun({...run,state:'succeeded'});
 await store.deleteRun(task.id,run.id,2);
 assert.deepEqual(await store.listRuns(task.id),[]);
});

test('configuration export requires the complete encrypted recipe and rejects plaintext publication',async t=>{
 const store=await fixture(t);
 const source=await store.createSource(entity('self-config',{scope:'complete-takeover'}));
 const target=await store.createTarget(entity('file',{location:local().ext.location}));
 const archive=await store.createProcessor(entity('archive',{format:'json',direction:'pack'}));
 const gzip=await store.createProcessor(entity('compression',{algorithm:'gzip',direction:'compress'}));
 const encrypt=await store.createProcessor(entity('encryption',{format:'aes-256-gcm',direction:'encrypt',credential:'SECRET'}));
 const task=processor=>taskBody(source.id,processor.id,target.id,{type:'export-config',retention:{mode:'files',count:2}});
 await assert.rejects(store.createTask(task(archive)),{code:'incompatible_processor'});
 const recipe=await store.createProcessor(chain(archive.id,gzip.id,encrypt.id));
 assert.equal((await store.createTask(task(recipe))).retention.count,2);
 await assert.rejects(store.createTask({...task(recipe),type:'backup'}));
});

test('offline snapshot validation rejects invalid references without a live store',async t=>{
 const {validatePrivateSnapshot}=await import('./backup-store.mjs');
 const store=await fixture(t);
 await backupEntities(store);
 const data=await store.exportPrivate();
 await store.close();
 assert.deepEqual(validatePrivateSnapshot(data),data);
 data.tasks[0].processorId='missing';
 assert.throws(()=>validatePrivateSnapshot(data),{code:'invalid_snapshot'});
});

test('optional nop steps preserve encrypted export semantics and credentials must fit the package byte limit',async t=>{
 const store=await fixture(t);
 const nop=await store.createProcessor(entity('nop'));
 const archive=await store.createProcessor(entity('archive',{format:'json',direction:'pack'}));
 const encryption=credential=>entity('encryption',{format:'aes-256-gcm',direction:'encrypt',credential});
 const cipher=await store.createProcessor(encryption('ok'));
 const recipe=await store.createProcessor(chain(nop.id,archive.id,nop.id,cipher.id));
 const target=await store.createTarget(entity('download',{fileName:'config'}));
 const source=await store.createSource(entity('self-config',{scope:'complete-takeover'}));
 await store.createTask(taskBody(source.id,recipe.id,target.id,{type:'export-config'}));
 await assert.rejects(store.createProcessor(encryption('密'.repeat(1400))),{code:'credential_missing'});
});

test('runs reject embedded private generation details before exposing history',async t=>{
 const store=await fixture(t),{task}=await backupEntities(store,{processor:duplicity({encryption:{enabled:true,credential:'SECRET'}})});
 const generation=await store.resolveGeneration(task.id);
 await assert.rejects(store.saveRun({id:'bad',taskId:task.id,generationId:generation.id,kind:'backup',state:'succeeded',result:{generation}}),{code:'invalid_run'});
 assert.deepEqual(await store.listRuns(task.id),[]);
});

test('incomplete Remote definitions are excluded from the ready cache and cannot back a generation',async t=>{
 const store=await fixture(t);
 const snapshot=await store.exportPrivate();
 snapshot.rcloneDefinitions=[{id:'draft',config:'[draft]\ntype = sftp\nhost = host\n'}];
 await store.importPrivate(snapshot);
 assert.deepEqual((await store.exportPrivate()).remoteConfigs,[]);
 await assert.rejects(store.importPrivate({...snapshot,remoteConfigs:snapshot.rcloneDefinitions}),{code:'invalid_snapshot'});
 const target=entity('duplicity',{location:{kind:'rclone',remote:'draft',path:'backup'}});
 await assert.rejects(store.createTarget(target),{code:'rclone_not_ready'});
});

test('expired remote cache entries are not exported once removed from the available catalog',async t=>{
 const store=await fixture(t);
 await store.setRemoteConfigs(new Map([['old','[old]\ntype = s3\nsecret_access_key = EXPIRED']]));
 await store.setRemoteConfigs(new Map());
 assert.deepEqual((await store.exportPrivate()).remoteConfigs,[]);
});

test('run history accepts public receipts and refuses private native and rclone data at every level',async t=>{
 const store=await fixture(t),{task}=await backupEntities(store);
 const run={id:'receipt',taskId:task.id,generationId:task.generationId,kind:'backup',state:'succeeded'};
 const receipt={kind:'file',artifactId:'artifact-a',completedAt:'2027-01-01T01:00:00Z',size:123};
 await store.saveRun({...run,result:receipt});
 for(const key of ['accessKey','secret_access_key','pass','bearer_token','access_key_id','session_token','known_hosts','future_secret']){
  const secret={[key]:'PRIVATE'};
  for(const patch of [{result:secret},{result:{artifactId:secret}},{retention:secret},secret,{targetName:secret}]){
   await assert.rejects(store.saveRun({...run,...patch}),{code:'invalid_run'});
  }
 }
 assert.deepEqual((await store.listRuns(task.id))[0].result,receipt);
 assert.doesNotMatch(JSON.stringify([await store.listRuns(task.id),await store.listTasks()]),/PRIVATE/);
});

test('offline validation and import require current native access credentials to match, independent of old endpoints',async t=>{
 const {validatePrivateSnapshot}=await import('./backup-store.mjs');
 const store=await fixture(t),copy=await fixture(t);
 const target=(host,password)=>entity('duplicity',{location:{kind:'native',url:'webdavs://'+host+'/path',credentials:{username:'user',password}}});
 const {task,target:initial}=await backupEntities(store,{target:target('old','OLD')});
 await store.updateTarget(initial.id,{...target('new','ACTIVE'),expectedRevision:1});
 const data=await store.exportPrivate();
 await copy.importPrivate(data);
 assert.equal((await copy.resolveGeneration(task.id,task.generationId)).targetSnapshot.ext.location.credentials.password,'OLD');
 data.generations[1].targetSnapshot.ext.location.credentials.password='STALE';
 assert.throws(()=>validatePrivateSnapshot(data),{code:'invalid_snapshot'});
 await assert.rejects(copy.importPrivate(data),{code:'invalid_snapshot'});
 assert.equal((await copy.resolveGeneration(task.id)).targetSnapshot.ext.location.credentials.password,'ACTIVE');
});

test('current rclone access secrets must agree with the remote catalog while historical endpoints keep their own credentials',async t=>{
 const {validatePrivateSnapshot}=await import('./backup-store.mjs');
 const store=await fixture(t),copy=await fixture(t);
 const sync=(host,secret)=>store.setRemoteConfigs(new Map([['cloud','[cloud]\ntype=s3\nendpoint=https://'+host+'\nsecret_access_key='+secret]]));
 await sync('old','OLD');
 const {task}=await backupEntities(store,{target:entity('duplicity',{location:{kind:'rclone',remote:'cloud',path:'backup'}})});
 await sync('new','ACTIVE');
 const data=await store.exportPrivate();
 data.remoteConfigs[0].config='[cloud]\ntype = s3\nsecret_access_key = ACTIVE\nendpoint = https://new\n';
 await copy.importPrivate(data);
 assert.match((await copy.resolveGeneration(task.id,task.generationId)).remoteConfig,/OLD/);
 data.remoteConfigs[0].config=data.remoteConfigs[0].config.replace('ACTIVE','STALE');
 assert.throws(()=>validatePrivateSnapshot(data),{code:'invalid_snapshot'});
 await assert.rejects(copy.importPrivate(data),{code:'invalid_snapshot'});
 assert.match((await copy.resolveExecution(task.id)).generation.remoteConfig,/ACTIVE/);
});

test('public run receipt validation rejects paths, wrong scalar types and unregistered kinds',async t=>{
 const store=await fixture(t),{task}=await backupEntities(store);
 const run={id:'download',taskId:task.id,generationId:task.generationId,kind:'export-config',state:'succeeded'};
 for(const result of [{kind:'shell'},{artifactId:'/data/work'},{fileName:'../temp'},{downloadToken:'/tmp/file'},{size:-1},{size:'123'},{completed:'yes'},{completedAt:'bad'},{expiresAt:123},{location:'private'}]){
  await assert.rejects(store.saveRun({...run,result}),{code:'invalid_run'});
 }
 const receipt={kind:'download',artifactId:'d-123',completed:true,downloadToken:'abcdef_0123456789-123456789',fileName:'backup.bin',expiresAt:'2027-01-02T12:34:56.789Z'};
 await store.saveRun({...run,result:receipt,retention:{state:'succeeded',deleted:0}});
 assert.deepEqual((await store.listRuns(task.id))[0].result,receipt);
});

test('resaving an admitted public run preserves its own execution snapshot without allowing edits',async t=>{
 const store=await fixture(t),{task}=await backupEntities(store);
 const admitted=await store.saveRun({id:'resave',taskId:task.id,generationId:task.generationId,kind:'backup',state:'queued'});
 await store.saveRun({...admitted,state:'running'});
 await assert.rejects(store.saveRun({...admitted,executionSnapshot:{...admitted.executionSnapshot,accessKey:'PRIVATE'}}),{code:'invalid_run'});
 assert.equal((await store.listRuns(task.id))[0].state,'running');
});

test('scheduled admission stores the complete real cron occurrence and rejects invalid time fields',async t=>{
 const {createCronAdapter}=await import('./backup-cron-adapter.mjs');
 const store=await fixture(t),{task,target}=await backupEntities(store);
 const schedule={enabled:true,mode:'cron',expression:'0 * 2 * * *',timeZone:'Europe/Berlin'};
 const scheduled=await store.saveSchedule(task.id,schedule,task.revision,1000);
 const adapter=createCronAdapter(),occurrences=[];
 t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.parse('2030-10-26T23:59:59Z')});
 try{
  adapter.register(schedule,occurrence=>occurrences.push(occurrence));
  t.mock.timers.tick(1000);
  for(let i=0;i<20;i++)await Promise.resolve();
 }finally{adapter.close();t.mock.timers.reset();}
 assert.equal(occurrences.length,1);
 const run={id:'scheduled',taskId:task.id,generationId:task.generationId,kind:'backup',state:'queued',trigger:'schedule',
  requestedAt:'2030-10-27T00:00:00.000Z',deadlineAt:'2030-10-27T06:00:00.000Z',executionUid:1000,
  executionRevision:scheduled.executionRevision,scheduleRevision:scheduled.scheduleRevision,targetName:target.name,forceFull:false,...occurrences[0]};
 await store.saveRun(run);
 for(const patch of [{nextScheduledAt:'bad'},{nextScheduledAt:42},{localKey:{}},{localKey:'2030-10-27T02:00:00.000Z'},{unknownField:'bad'}]){
  await assert.rejects(store.saveRun({...run,...patch}),{code:'invalid_run'});
 }
 const [saved]=await store.listRuns(task.id);
 assert.equal(saved.localKey,'2030-10-27T02:00:00.000');
 assert.equal(saved.nextScheduledAt,'2030-10-27T00:01:00.000Z');
 assert.equal(saved.triggerKey,'Europe/Berlin|2030-10-27T02:00:00.000');
});

const everyDay={enabled:true,mode:'cron',timeZone:'UTC',expression:'0 0 * * *'};
async function exportRecipe(store){
 const source=await store.createSource(entity('self-config',{scope:'complete-takeover'}));
 const archive=await store.createProcessor(entity('archive',{format:'json',direction:'pack'}));
 const seal=await store.createProcessor(entity('encryption',{format:'aes-256-gcm',direction:'encrypt',credential:'private'}));
 const recipe=await store.createProcessor(chain(archive.id,seal.id));
 const target=await store.createTarget(entity('download',{fileName:'export.bin'}));
 return taskBody(source.id,recipe.id,target.id,{type:'export-config'});
}
test('enabled schedules cannot publish expiring downloads through create, schedule, edit or import',async t=>{
 const store=await fixture(t),body=await exportRecipe(store);
 await assert.rejects(store.createTask({...body,schedule:everyDay}),{code:'invalid_schedule'});
 const task=await store.createTask(body);
 await assert.rejects(store.saveSchedule(task.id,everyDay,1,1000),{code:'invalid_schedule'});
 const invalid=await store.exportPrivate();invalid.tasks[0].schedule=everyDay;
 await assert.rejects(store.importPrivate(invalid),{code:'invalid_snapshot'});
 const file=await store.createTarget(entity('file',local().ext));
 const next=await store.updateTask(task.id,{...body,targetId:file.id,expectedRevision:1});
 const current=await store.saveSchedule(task.id,everyDay,next.revision,1000);
 await assert.rejects(store.updateTask(task.id,{...body,expectedRevision:current.revision}),{code:'invalid_schedule'});
 await assert.rejects(store.updateTarget(file.id,{...entity('download',{fileName:'expired'}),expectedRevision:1}),{code:'invalid_schedule'});
 const copy=await fixture(t);
 await copy.importPrivate(await store.exportPrivate());
 assert.equal((await copy.resolveGeneration(task.id,task.generationId)).targetSnapshot.type,'download');
 assert.equal((await copy.resolveGeneration(task.id)).targetSnapshot.type,'file');
});
test('special-source tasks reject ignored non-root mounts at save time',async t=>{
 const store=await fixture(t),body=await exportRecipe(store);
 const {task}=await backupEntities(store);
 const point=await store.createSource(entity('duplicity-point',{sourceTaskId:task.id,generationId:task.generationId,point:'20261212T010000Z'}));
 const nop=await store.createProcessor(entity('nop'));
 const directory=await store.createTarget(entity('directory',{shareId:'share-a',path:'out',mode:'create-new'}));
 for(const record of [body,taskBody(point.id,nop.id,directory.id,{type:'restore'})]){
  record.ext.sources[0].mountPath='ignored';
  await assert.rejects(store.createTask(record),{code:'invalid_task'});
 }
});
test('clearing an S3 session token strips current and matching historical credentials only',async t=>{
 const store=await fixture(t);
 const s3=(host,credentials)=>entity('duplicity',{location:{kind:'native',url:'s3://'+host+'/archive',credentials}});
 const old={accessKey:'TEMP',secretKey:'HIDDEN',sessionToken:'TEMPORARY'};
 const {task,target}=await backupEntities(store,{target:s3('bucket',old)});
 const update=(host,credentials,expectedRevision)=>store.updateTarget(target.id,{...s3(host,credentials),expectedRevision});
 const historical=async id=>(await store.resolveGeneration(task.id,id)).targetSnapshot.ext.location.credentials;
 await update('other',{...old,sessionToken:'INDEPENDENT'},1);
 const other=(await store.resolveTask(task.id)).generationId;
 await update('bucket',old,2);
 await update('bucket',{secretKey:'NEXT'},3);
 assert.equal((await historical(task.generationId)).sessionToken,'TEMPORARY');
 const permanent={accessKey:'PERMANENT',secretKey:'REPLACED'};
 const saved=await update('bucket',{...permanent,sessionToken:null},4);
 assert.deepEqual((await store.resolveTarget(target.id)).ext.location.credentials,permanent);
 assert.deepEqual(await historical(),permanent);
 assert.deepEqual(await historical(task.generationId),permanent);
 assert.equal((await historical(other)).sessionToken,'INDEPENDENT');
 assert.doesNotMatch(JSON.stringify([saved,await store.listTargets(),await store.generations(task.id)]),/TEMPORARY|PERMANENT|REPLACED|INDEPENDENT|sessionToken/);
 await assert.rejects(store.createTarget(s3('bucket',{sessionToken:null})),{code:'invalid_target'});
});
