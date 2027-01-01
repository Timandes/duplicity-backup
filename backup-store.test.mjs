import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import {join} from 'node:path';
import {createStore} from './backup-store.mjs';
async function fixture(t){const root=await fs.mkdtemp(join(os.tmpdir(),'db-store-'));const store=createStore({stateDir:join(root,'state')});await store.init();t.after(async()=>{await store.close();await fs.rm(root,{recursive:true,force:true});});return {store,root};}
const target={name:'本地',kind:'local',shareId:'share-a',path:'archive'};
const task=t=>({name:'照片',shareId:'share-a',source:'photos',targetId:t.id,options:{encryption:true,passphrase:'SECRET'}});
test('state stores secrets privately and keeps old generation after an option change',async t=>{
 const {store,root}=await fixture(t);const a=await store.createTarget(target),b=await store.createTask(task(a));
 assert.equal(JSON.stringify(b).includes('SECRET'),false);
 const old=await store.resolveGeneration(b.id,b.generationId);assert.equal(old.options.passphrase,'SECRET');
 const changed=await store.updateTask(b.id,{...task(a),source:'new',options:{encryption:true},expectedRevision:b.revision});
 assert.notEqual(changed.generationId,b.generationId);
 assert.equal((await store.resolveGeneration(b.id,b.generationId)).source,'photos');
 assert.equal((await store.resolveGeneration(b.id,changed.generationId)).options.passphrase,'SECRET');
 assert.equal((await fs.stat(join(root,'state'))).mode&0o777,0o700);
 assert.equal((await fs.stat(join(root,'state','backup.sqlite'))).mode&0o777,0o600);
});
test('target edits preserve old location and referenced targets cannot be removed',async t=>{
 const {store}=await fixture(t);const a=await store.createTarget(target),b=await store.createTask(task(a));
 await store.updateTarget(a.id,{...target,path:'new-archive',expectedRevision:a.revision});
 const updated=(await store.listTasks())[0];assert.notEqual(updated.generationId,b.generationId);
 assert.equal((await store.resolveGeneration(b.id,b.generationId)).target.path,'archive');
 await assert.rejects(store.deleteTarget(a.id,2),{code:'target_in_use'});
 await assert.rejects(store.updateTask(b.id,{...task(a),expectedRevision:b.revision}),{code:'task_changed'});
 await store.deleteTask(updated.id,updated.revision);await store.deleteTarget(a.id,2);assert.deepEqual(await store.listTasks(),[]);
});
test('name edits preserve generation, failures persist, running records become interrupted on restart',async t=>{
 const {store,root}=await fixture(t);const a=await store.createTarget(target),b=await store.createTask(task(a));
 const updated=await store.updateTask(b.id,{...task(a),name:'新名',expectedRevision:1});assert.equal(updated.generationId,b.generationId);
 await store.saveRun({id:'run-a',taskId:b.id,generationId:b.generationId,kind:'backup',state:'running',startedAt:new Date().toISOString()});
 await store.close();const reopened=createStore({stateDir:join(root,'state')});t.after(()=>reopened.close());await reopened.init();assert.equal((await reopened.listRuns(b.id))[0].state,'interrupted');
});
test('corrupt database and symlink are rejected without resetting data',async t=>{
 const root=await fs.mkdtemp(join(os.tmpdir(),'db-corrupt-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
 await fs.writeFile(join(root,'backup.sqlite'),'not a database',{mode:0o600});const store=createStore({stateDir:root});t.after(()=>store.close());await assert.rejects(store.init(),{code:'storage_unavailable'});assert.equal(await fs.readFile(join(root,'backup.sqlite'),'utf8'),'not a database');
});
test('changing a rclone endpoint preserves old location while rotating its password keeps identity',async t=>{
 const {store}=await fixture(t);const remote={name:'云端',kind:'rclone',remote:'cloud',path:'bucket/backups',config:'[cloud]\ntype=s3\nendpoint=https://old.example.com\nsecret_access_key=OLD'};
 const a=await store.createTarget(remote),b=await store.createTask(task(a));
 await store.updateTarget(a.id,{...remote,config:remote.config.replace('OLD','ROTATED'),expectedRevision:1});assert.equal((await store.listTasks())[0].generationId,b.generationId);
 await store.updateTarget(a.id,{...remote,config:remote.config.replace('old.example.com','new.example.com'),expectedRevision:2});
 const updated=(await store.listTasks())[0];assert.notEqual(updated.generationId,b.generationId);assert.match((await store.resolveGeneration(b.id,b.generationId)).target.config,/old\.example\.com/);
});
test('new private directories remain usable under the gateway 0177 creation mask',async t=>{
 const {spawnSync}=await import('node:child_process');const {pathToFileURL}=await import('node:url');
 const root=await fs.mkdtemp(join(os.tmpdir(),'db-mask-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const script=`process.umask(0o177);const {createStore}=await import(${JSON.stringify(pathToFileURL(join(process.cwd(),'backup-store.mjs')).href)});const store=createStore({stateDir:${JSON.stringify(join(root,'state'))}});await store.init();await store.close();`;
 const result=spawnSync(process.execPath,['--input-type=module','-e',script],{encoding:'utf8'});assert.equal(result.status,0,result.stderr);
});
test('query history does not hide the last backup cleanup warning',async t=>{const {store}=await fixture(t);const a=await store.createTarget(target),b=await store.createTask(task(a));await store.saveRun({id:'backup-warning',taskId:b.id,generationId:b.generationId,kind:'backup',state:'succeeded',retention:{state:'warning',detail:'retention_uncertain'}});await store.saveRun({id:'query',taskId:b.id,generationId:b.generationId,kind:'points',state:'succeeded'});assert.equal((await store.listTasks())[0].lastRun.id,'backup-warning');});

test('syncs transitive changes without duplicate generations and refreshes retired root leaves',async t=>{
 const {store,root}=await fixture(t);const {parseRcloneFile}=await import('./backup-rclone-format.mjs');
 const config='[entry]\ntype=alias\nremote=vault:old\n[vault]\ntype=crypt\nremote=leaf:data\npassword=OLD-CRYPT\npassword2=OLD-SALT\n[leaf]\ntype=smb\nhost=nas\npass=OLD-LOGIN';
 const a=await store.createTarget({kind:'rclone',remote:'entry',path:'backup',config},{rcloneManaged:true}),b=await store.createTask(task(a));
 const changed=config.replace('host=nas','host=other');
 await store.syncRcloneTargets(new Map([['entry',changed]]),{sections:parseRcloneFile(changed)});
 assert.equal((await store.generations(b.id)).length,2);assert.match((await store.resolveGeneration(b.id,b.generationId)).target.config,/host\s*=\s*nas/);
 await store.syncRcloneTargets(new Map([['entry',changed]]),{sections:parseRcloneFile(changed)});assert.equal((await store.generations(b.id)).length,2);
 // The current root no longer references the historical same-named leaf.
 const remapped='[entry]\ntype=alias\nremote=second:\n[second]\ntype=s3';
 const registry=parseRcloneFile(remapped+'\n[leaf]\ntype=smb\nhost=nas\npass=NEW-LOGIN');
 await store.syncRcloneTargets(new Map([['entry',remapped]]),{sections:registry});
 let old=(await store.resolveGeneration(b.id,b.generationId)).target.config;assert.match(old,/pass = NEW-LOGIN/);assert.match(old,/password = OLD-CRYPT/);assert.match(old,/password2 = OLD-SALT/);assert.match(old,/vault:old/);
 registry.get('leaf').pass='AFTER-ROOT-REMOVAL';registry.delete('entry');await store.syncRcloneTargets(new Map(),{sections:registry});assert.match((await store.resolveGeneration(b.id,b.generationId)).target.config,/AFTER-ROOT-REMOVAL/);
 const count=(await store.generations(b.id)).length;await store.close();const reopened=createStore({stateDir:join(root,'state')});t.after(()=>reopened.close());await reopened.init();await reopened.syncRcloneTargets(new Map([['entry',remapped]]),{sections:registry});assert.equal((await reopened.generations(b.id)).length,count);
});
