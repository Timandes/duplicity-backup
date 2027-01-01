import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import {join} from 'node:path';
import {createStore} from './backup-store.mjs';
async function fixture(t){const root=await fs.mkdtemp(join(os.tmpdir(),'db-store-'));const store=createStore({stateDir:join(root,'state')});await store.init();t.after(async()=>{await store.close();await fs.rm(root,{recursive:true,force:true});});return {store,root};}
import {entity,local,duplicity,backupEntities} from './test-fixtures/entities.mjs';
test('state stores secrets privately and keeps old generation after an option change',async t=>{
 const {store,root}=await fixture(t);
 const {task,processor}=await backupEntities(store,{processor:duplicity({encryption:{enabled:true,credential:'SECRET'}})});
 assert.doesNotMatch(JSON.stringify([task,processor,await store.generations(task.id)]),/SECRET/);
 const old=await store.resolveGeneration(task.id);assert.equal(old.processorSnapshot.ext.encryption.credential,'SECRET');
 await store.updateProcessor(processor.id,{...duplicity({volumeSizeMiB:300,encryption:{enabled:true}}),expectedRevision:1});
 const changed=await store.resolveGeneration(task.id);
 assert.notEqual(changed.id,old.id);
 assert.equal((await store.resolveGeneration(task.id,old.id)).processorSnapshot.ext.volumeSizeMiB,200);
 assert.equal(changed.processorSnapshot.ext.encryption.credential,'SECRET');
 assert.equal((await fs.stat(join(root,'state'))).mode&0o777,0o700);
 assert.equal((await fs.stat(join(root,'state','backup.sqlite'))).mode&0o777,0o600);
});
test('target edits preserve old location and referenced targets cannot be removed',async t=>{
 const {store}=await fixture(t);const {target:a,task:b,body}=await backupEntities(store);
 await store.updateTarget(a.id,{...local('new-archive'),expectedRevision:a.revision});
 const updated=(await store.listTasks())[0];assert.notEqual(updated.generationId,b.generationId);
 assert.equal((await store.resolveGeneration(b.id,b.generationId)).targetSnapshot.ext.location.path,'archive');
 await assert.rejects(store.deleteTarget(a.id,2),{code:'target_in_use'});
 await assert.rejects(store.updateTask(b.id,{...body,expectedRevision:b.revision}),{code:'task_changed'});
 await store.deleteTask(updated.id,updated.revision);await store.deleteTarget(a.id,2);assert.deepEqual(await store.listTasks(),[]);
});
test('name edits preserve generation, failures persist, running records become interrupted on restart',async t=>{
 const {store,root}=await fixture(t);const {task:b,body}=await backupEntities(store);
 const updated=await store.updateTask(b.id,{...body,name:'新名',expectedRevision:1});assert.equal(updated.generationId,b.generationId);
 await store.saveRun({id:'run-a',taskId:b.id,generationId:b.generationId,kind:'backup',state:'running',startedAt:new Date().toISOString()});
 await store.close();const reopened=createStore({stateDir:join(root,'state')});t.after(()=>reopened.close());await reopened.init();assert.equal((await reopened.listRuns(b.id))[0].state,'interrupted');
 assert.equal((await reopened.resolveGeneration(b.id)).sourcesSnapshot[0].source.ext.path,'photos');
});
test('corrupt database and symlink are rejected without resetting data',async t=>{
 const root=await fs.mkdtemp(join(os.tmpdir(),'db-corrupt-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
 await fs.writeFile(join(root,'backup.sqlite'),'not a database',{mode:0o600});const store=createStore({stateDir:root});t.after(()=>store.close());await assert.rejects(store.init(),{code:'storage_unavailable'});assert.equal(await fs.readFile(join(root,'backup.sqlite'),'utf8'),'not a database');
});
test('changing a rclone endpoint preserves old location while rotating its password keeps identity',async t=>{
 const {store}=await fixture(t);const target=entity('duplicity',{location:{kind:'rclone',remote:'cloud',path:'bucket/backups'}});
 const config='[cloud]\ntype=s3\nendpoint=https://old.example.com\nsecret_access_key=OLD';
 const sync=value=>store.setRemoteConfigs(new Map([['cloud',value]]));
 await assert.rejects(sync(config+'\n[other]\ntype=s3'));
 await assert.rejects(sync('[cloud]\ntype=sftp\nhost=x\nknown_hosts_file=/private'));
 await sync(config);
 const {task:b}=await backupEntities(store,{target});
 await sync(config.replace('OLD','ROTATED'));assert.equal((await store.listTasks())[0].generationId,b.generationId);
 await sync(config.replace('old.example.com','new.example.com'));
 const updated=(await store.listTasks())[0];assert.notEqual(updated.generationId,b.generationId);
 const g=await store.resolveGeneration(b.id,b.generationId);
 assert.match(g.remoteConfig,/old\.example\.com/);assert.match(g.remoteConfig,/ROTATED/);
 assert.doesNotMatch(JSON.stringify([await store.listTargets(),await store.generations(b.id)]),/ROTATED|OLD|secret_access_key/);
});
test('native credentials rotate only on the same connection and never appear in listings',async t=>{
 const {store}=await fixture(t);
 const target=(username,password)=>entity('duplicity',{location:{kind:'native',url:'webdavs://host/path',credentials:{username,password}}});
 const {task, target:a}=await backupEntities(store,{target:target('user','OLD')});
 await store.updateTarget(a.id,{...target('user','ROTATED'),expectedRevision:1});
 assert.equal((await store.resolveGeneration(task.id)).id,task.generationId);
 await store.updateTarget(a.id,{...target('other','NEW'),expectedRevision:2});
 assert.notEqual((await store.resolveGeneration(task.id)).id,task.generationId);
 assert.equal((await store.resolveGeneration(task.id,task.generationId)).targetSnapshot.ext.location.credentials.password,'ROTATED');
 assert.doesNotMatch(JSON.stringify([await store.listTargets(),await store.generations(task.id)]),/ROTATED|OLD|NEW/);
});
test('unsafe state file links, modes and replacement inodes are rejected',async t=>{
 for(const mutate of [f=>fs.chmod(f,0o644),f=>fs.link(f,f+'.link'),async f=>{await fs.rename(f,f+'.orig');await fs.symlink(f+'.orig',f);},async f=>{await fs.rename(f,f+'.orig');await fs.copyFile(f+'.orig',f);}]){
  const {store}=await fixture(t);await mutate(join(store.stateDir,'backup.sqlite'));
  await assert.rejects(store.listSources(),{code:'storage_unavailable'});
 }
});
test('new private directories remain usable under the gateway 0177 creation mask',async t=>{
 const {spawnSync}=await import('node:child_process');const {pathToFileURL}=await import('node:url');
 const root=await fs.mkdtemp(join(os.tmpdir(),'db-mask-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const script=`process.umask(0o177);const {createStore}=await import(${JSON.stringify(pathToFileURL(join(process.cwd(),'backup-store.mjs')).href)});const store=createStore({stateDir:${JSON.stringify(join(root,'state'))}});await store.init();await store.close();`;
 const result=spawnSync(process.execPath,['--input-type=module','-e',script],{encoding:'utf8'});assert.equal(result.status,0,result.stderr);
});
test('query history does not hide the last backup cleanup warning',async t=>{const {store}=await fixture(t);const {task:b}=await backupEntities(store);await store.saveRun({id:'backup-warning',taskId:b.id,generationId:b.generationId,kind:'backup',state:'succeeded',retention:{state:'warning',detail:'retention_uncertain'}});await store.saveRun({id:'query',taskId:b.id,generationId:b.generationId,kind:'points',state:'succeeded'});assert.equal((await store.listTasks())[0].lastRun.id,'backup-warning');});

test('generated names and native URL suffixes survive repeated database reopening',async t=>{
 const {store}=await fixture(t);
 const native=entity('duplicity',{location:{kind:'native',url:'s3://bucket/path//'}},'');
 const {task}=await backupEntities(store,{target:native});
 await store.createTarget({...local('folder '),name:''});
 await store.createTarget(entity('download',{fileName:' report.bin '},''));
 await store.close();
 for(let i=0;i<2;i++){
  const reopened=createStore({stateDir:store.stateDir});
  try{
   await reopened.init();
   assert.deepEqual((await reopened.listTargets()).map(t=>t.name),['s3://bucket/path','share-a/folder','report.bin']);
   assert.equal((await reopened.resolveGeneration(task.id)).targetSnapshot.ext.location.url,'s3://bucket/path');
  }finally{await reopened.close();}
 }
});
test('a committed export survives restart while file retention is pending',async t=>{
 const {store}=await fixture(t);
 const source=await store.createSource(entity('self-config',{scope:'complete-takeover'}));
 const pack=await store.createProcessor(entity('archive',{format:'json',direction:'pack'}));
 const seal=await store.createProcessor(entity('encryption',{format:'aes-256-gcm',direction:'encrypt',credential:'synthetic'}));
 const processor=await store.createProcessor(entity('chain',{nodes:[pack,seal].map(p=>({nodeId:p.id,processorId:p.id}))}));
 const target=await store.createTarget(entity('file',{location:{kind:'local',shareId:'backup',path:'archive'}}));
 const task=await store.createTask({name:'export',type:'export-config',processorId:processor.id,targetId:target.id,ext:{schemaVersion:1,sources:[{sourceId:source.id,mountPath:''}]}});
 const result={kind:'file',artifactId:'artifact',completed:true,completedAt:new Date().toISOString()};
 await store.saveRun({id:'active',taskId:task.id,generationId:task.generationId,kind:task.type,state:'running',backupSucceededAt:result.completedAt,result});
 await store.close();
 const reopened=createStore({stateDir:store.stateDir});t.after(()=>reopened.close());
 const [run]=await reopened.listRuns(task.id);assert.equal(run.state,'succeeded');assert.equal(run.retention.state,'warning');assert.deepEqual(run.result,result);
});

test('syncs transitive changes without duplicate generations and refreshes retired root leaves',async t=>{
 const {store,root}=await fixture(t);const {parseRcloneFile}=await import('./backup-rclone-format.mjs');
 const config='[entry]\ntype=alias\nremote=vault:old\n[vault]\ntype=crypt\nremote=leaf:data\npassword=OLD-CRYPT\npassword2=OLD-SALT\n[leaf]\ntype=smb\nhost=nas\npass=OLD-LOGIN';
 await store.setRemoteConfigs(new Map([['entry',config]]));const {task:b}=await backupEntities(store,{target:entity('duplicity',{location:{kind:'rclone',remote:'entry',path:'backup'}})});
 const changed=config.replace('host=nas','host=other');
 await store.setRemoteConfigs(new Map([['entry',changed]]),{sections:parseRcloneFile(changed)});
 assert.equal((await store.generations(b.id)).length,2);assert.match((await store.resolveGeneration(b.id,b.generationId)).remoteConfig,/host\s*=\s*nas/);
 await store.setRemoteConfigs(new Map([['entry',changed]]),{sections:parseRcloneFile(changed)});assert.equal((await store.generations(b.id)).length,2);
 // The current root no longer references the historical same-named leaf.
 const remapped='[entry]\ntype=alias\nremote=second:\n[second]\ntype=s3';
 const registry=parseRcloneFile(remapped+'\n[leaf]\ntype=smb\nhost=nas\npass=NEW-LOGIN');
 await store.setRemoteConfigs(new Map([['entry',remapped]]),{sections:registry});
 let old=(await store.resolveGeneration(b.id,b.generationId)).remoteConfig;assert.match(old,/pass = NEW-LOGIN/);assert.match(old,/password = OLD-CRYPT/);assert.match(old,/password2 = OLD-SALT/);assert.match(old,/vault:old/);
 registry.get('leaf').pass='AFTER-ROOT-REMOVAL';registry.delete('entry');await store.setRemoteConfigs(new Map(),{sections:registry});assert.match((await store.resolveGeneration(b.id,b.generationId)).remoteConfig,/AFTER-ROOT-REMOVAL/);
 const count=(await store.generations(b.id)).length;await store.close();const reopened=createStore({stateDir:join(root,'state')});t.after(()=>reopened.close());await reopened.init();await reopened.setRemoteConfigs(new Map([['entry',remapped]]),{sections:registry});assert.equal((await reopened.generations(b.id)).length,count);
});
