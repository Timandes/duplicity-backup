import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {parseSource,parseTarget,publicSource,publicTarget} from './backup-model.mjs';
import {createStore,validatePrivateSnapshot} from './backup-store.mjs';
import {createSources} from './backup-sources.mjs';
import {createTargets} from './backup-targets.mjs';
import {privateData} from './backup-sources.mjs';
import {entity,duplicity,local,taskBody} from './test-fixtures/entities.mjs';
const connection={host:'router.test',auth:'password',password:'SSH_SECRET_VALUE',knownHosts:'router.test ssh-ed25519 AAAA'};
const definition=(type='openwrt-dhcp-static')=>entity(type,{connection},'');
async function fixture(t){const stateDir=await fs.mkdtemp(join(tmpdir(),'openwrt-store-'));await fs.chmod(stateDir,0o700);const store=createStore({stateDir});await store.init();t.after(async()=>{await store.close();await fs.rm(stateDir,{recursive:true,force:true});});return store;}
test('source and target definitions have SSH defaults, preserve edits and redact secrets',()=>{
 const source=parseSource(definition()),target=parseTarget(definition());
 assert.equal(source.ext.connection.port,22);assert.equal(source.ext.connection.username,'root');assert.match(source.name,/OpenWrt DHCP/);
 assert.doesNotMatch(JSON.stringify([publicSource(source),publicTarget(target)]),/SSH_SECRET_VALUE|knownHosts/);
 const body={...definition(),ext:{schemaVersion:1,connection:{host:connection.host,auth:'password'}}};
 assert.equal(parseSource(body,source).ext.connection.password,'SSH_SECRET_VALUE');
});
test('historical public generations never expose SSH source secrets while private export remains portable',async t=>{
 const store=await fixture(t),source=await store.createSource(definition()),processor=await store.createProcessor(duplicity()),target=await store.createTarget(local());
 const task=await store.createTask(taskBody(source.id,processor.id,target.id));
 const publicData=[await store.listSources(),await store.generations(task.id)];
 assert.doesNotMatch(JSON.stringify(publicData),/SSH_SECRET_VALUE|knownHosts/);
 const snapshot=await store.exportPrivate();assert.match(JSON.stringify(snapshot),/SSH_SECRET_VALUE/);validatePrivateSnapshot(snapshot);
 const changed=await store.updateSource(source.id,{...definition(),expectedRevision:source.revision,ext:{schemaVersion:1,connection:{...connection,password:'ROTATED_SECRET'}}});
 assert.equal(changed.ext.connection.credentialConfigured,true);
 const next=(await store.listTasks())[0];assert.equal(next.generationId,task.generationId);
 assert.equal((await store.resolveGeneration(task.id,task.generationId)).sourcesSnapshot[0].source.ext.connection.password,'ROTATED_SECRET');
});
test('SSH category sources cannot be mixed or mounted and restores cannot run scheduled or replace',async t=>{
 const store=await fixture(t),source=await store.createSource(definition()),processor=await store.createProcessor(duplicity()),target=await store.createTarget(local());
 await assert.rejects(store.createTask({...taskBody(source.id,processor.id,target.id),ext:{schemaVersion:1,sources:[{sourceId:source.id,mountPath:'mounted'}]}}));
 const backup=await store.createTask(taskBody(source.id,processor.id,target.id));
 const point=await store.createSource(entity('duplicity-point',{sourceTaskId:backup.id,generationId:backup.generationId,point:'20270102T010000Z'}));
 const nop=await store.createProcessor(entity('nop')),out=await store.createTarget(definition());
 const body=taskBody(point.id,nop.id,out.id,{type:'restore'});
 assert.equal((await store.createTask(body)).type,'restore');
 await assert.rejects(store.createTask({...body,execution:{timeoutSeconds:100,overlapPolicy:'replace'}}));
 const restore=(await store.listTasks()).find(t=>t.type==='restore');
 await assert.rejects(store.saveSchedule(restore.id,{enabled:true,mode:'daily',timezone:'UTC',hour:1,minute:0},restore.revision,1000));
});
test('source adapter emits category file trees and target requires prepared confirmation',async t=>{
 const root=await fs.mkdtemp(join(tmpdir(),'openwrt-stage-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const def={id:'src',revision:1,...parseSource(definition())};
 const ctx={workspace:root,signal:new AbortController().signal,deadlineAt:Date.now()+10000,defer:()=>{},report:()=>{}};
 const openwrt={capture:async()=>{await fs.writeFile(join(root,'openwrt-dhcp-static.json'),'{}');return root;},apply:async()=>({applied:true,running:false})};
 const data=await createSources({shares:{},openwrt}).read([{sourceId:def.id,mountPath:'',source:def}],ctx);
 assert.equal(data.kind,'files');assert.equal(data.handle.root,root);
 const target={id:'target',revision:1,...parseTarget(definition())};
 const targets=createTargets({openwrt});
 await assert.rejects(targets.write(target,privateData('files',{root}),ctx),{code:'openwrt_confirmation_required'});
 await targets.close();
});
