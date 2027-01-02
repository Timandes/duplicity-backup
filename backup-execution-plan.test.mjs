import test from 'node:test';
import assert from 'node:assert/strict';
import {entity,duplicity} from './test-fixtures/entities.mjs';
import * as module from './backup-execution-plan.mjs';
const source={id:'source',revision:1,...entity('directory',{shareId:'share',path:'original'})};
const processor={id:'engine',revision:1,...duplicity({encryption:{enabled:true,credential:'SECRET'}})};
const target={id:'target',revision:1,...entity('duplicity',{location:{kind:'native',url:'s3://bucket/base',credentials:{secretKey:'PRIVATE'}}})};
const generation={id:'gen',taskId:'task',sourcesSnapshot:[{sourceId:'source',source,mountPath:''}],processorSnapshot:processor,targetSnapshot:target};
test('compiles native backup contributions without serializing credentials or mutable definitions',()=>{
 const plan=module.compileExecutionPlan(generation,{forceFull:true});
 assert.equal(plan.mode,'native-backup');assert.equal(plan.version,1);assert.equal(plan.steps.at(-1).program,'duplicity');
 assert.equal(plan.resources[0].access,'original-path');assert.equal(plan.definition.forceFull,true);
 assert.doesNotMatch(JSON.stringify(plan),/SECRET|PRIVATE|secretKey|credential/);
 generation.processorSnapshot.ext.volumeSizeMiB=77;assert.equal(plan.definition.generation.processorSnapshot.ext.volumeSizeMiB,200);
});
test('refuses unsupported native source views and restored transformations before execution',()=>{
 for(const sources of [[{...generation.sourcesSnapshot[0],mountPath:'mapped'}],[{...generation.sourcesSnapshot[0],mountPath:'first'},{...generation.sourcesSnapshot[0],mountPath:'other'}]]){
  assert.throws(()=>module.compileExecutionPlan({...generation,sourcesSnapshot:sources}),{code:'execution_capability_unavailable'});
 }
 const g={...generation,sourcesSnapshot:[{sourceId:'point',mountPath:'',source:{id:'point',revision:1,...entity('duplicity-point',{sourceTaskId:'task',generationId:'gen',point:'20260101T000000Z'})}}]};
 assert.throws(()=>module.compileExecutionPlan(g),{code:'execution_capability_unavailable'});
});
test('compiles ordered stream operations and a target sink',()=>{
 const nodes=[entity('archive',{format:'json',direction:'pack'}),entity('compression',{algorithm:'gzip',direction:'compress',level:6}),entity('encryption',{format:'aes-256-gcm',direction:'encrypt',credential:'HIDDEN'})].map((p,i)=>({nodeId:'n'+i,processorId:'p'+i,processor:{id:'p'+i,revision:1,...p}}));
 const plan=module.compileExecutionPlan({...generation,processorSnapshot:{id:'chain',revision:1,...entity('chain',{nodes})},targetSnapshot:{id:'download',revision:1,...entity('download',{fileName:'backup.bin'})}});
 assert.equal(plan.mode,'stream');assert.deepEqual(plan.steps.map(s=>s.type),['archive','compression','encryption','download']);assert.doesNotMatch(JSON.stringify(plan),/HIDDEN/);
});

test('legacy staged generations rotate once while their original repository identity is retained',async t=>{
 const fs=await import('node:fs/promises'),{tmpdir}=await import('node:os'),{join}=await import('node:path'),{createStore}=await import('./backup-store.mjs');
 const root=await fs.mkdtemp(join(tmpdir(),'db-execution-migration-')),store=createStore({stateDir:join(root,'state')});t.after(async()=>{await store.close();await fs.rm(root,{recursive:true,force:true});});
 const a=await store.createSource(entity('directory',{shareId:'share',path:'original'})),p=await store.createProcessor(duplicity()),d=await store.createTarget(entity('duplicity',{location:{kind:'native',url:'s3://bucket/archive',credentials:{}}}));
 const task=await store.createTask({name:'legacy',type:'backup',processorId:p.id,targetId:d.id,ext:{schemaVersion:1,sources:[{sourceId:a.id,mountPath:''}]}});
 const snapshot=await store.exportPrivate();for(const g of snapshot.generations)delete g.executionVersion;await store.importPrivate(snapshot);
 await store.setRemoteConfigs(new Map(),{sections:new Map()});
 const current=(await store.listTasks())[0];assert.notEqual(current.generationId,task.generationId);assert.equal(current.revision,task.revision+1);
 assert.equal((await store.resolveGeneration(task.id,current.generationId)).executionVersion,2);
 assert.equal((await store.resolveGeneration(task.id,task.generationId)).executionVersion,undefined);
 await store.setRemoteConfigs(new Map(),{sections:new Map()});assert.equal((await store.listTasks())[0].generationId,current.generationId);
});

test('previews include frozen restore operands, streaming commit commands and gzip options',()=>{
 const sourceGeneration=structuredClone(generation),point='20260101T000000Z';
 const restore={...generation,id:'restore-gen',sourcesSnapshot:[{sourceId:'point',mountPath:'',source:{id:'point',revision:1,...entity('duplicity-point',{sourceTaskId:'task',generationId:'gen',point})}}],processorSnapshot:{id:'copy',revision:1,...entity('nop',{})},targetSnapshot:{id:'out',revision:1,...entity('directory',{shareId:'share',path:'new',mode:'create-new'})}};
 const plan=module.compileExecutionPlan(restore,{sourceGeneration}),command=plan.steps.at(-1).arguments;
 assert.ok(command.includes('--no-restore-ownership'));assert.equal(command[command.indexOf('--volsize')+1],'77');assert.deepEqual(command.slice(-2),['$SOURCE_REPOSITORY','$TARGET_NEW_DIRECTORY']);
 const nodes=[entity('archive',{format:'json',direction:'pack'}),entity('compression',{algorithm:'gzip',direction:'compress',level:6})].map((p,i)=>({nodeId:'n'+i,processorId:'p'+i,processor:{id:'p'+i,revision:1,...p}}));
 const stream=module.compileExecutionPlan({...generation,processorSnapshot:{id:'chain',revision:1,...entity('chain',{nodes})},targetSnapshot:{...target,type:'file'}});
 assert.deepEqual(stream.steps.find(s=>s.type==='compression').options,{level:6});
 assert.deepEqual(stream.steps.at(-1).commands.map(c=>c.operation),['stream-capabilities','stream-upload','read','stream-publish','list','read']);
 assert.deepEqual(stream.steps.at(-1).commands.filter(c=>c.operation==='stream-upload'||c.operation==='stream-publish').map(c=>c.arguments[0]),['rcat','rcat']);
 assert.ok(stream.cleanup.some(c=>c.type==='remote-owned-objects'));
});

test('a legal files-to-files stream chain retains its directory target capability',()=>{
 const nodes=[entity('archive',{format:'json',direction:'pack'}),entity('archive',{format:'json',direction:'unpack'})].map((p,i)=>({nodeId:'n'+i,processorId:'p'+i,processor:{id:'p'+i,revision:1,...p}}));
 const plan=module.compileExecutionPlan({...generation,processorSnapshot:{id:'roundtrip',revision:1,...entity('chain',{nodes})},targetSnapshot:{id:'directory',revision:1,...entity('directory',{shareId:'share',path:'restored',mode:'create-new'})}});
 assert.equal(plan.mode,'stream');assert.deepEqual(plan.steps.map(s=>s.type),['archive','archive','directory']);assert.deepEqual(plan.engineWorkFiles,[]);
});

test('merged SSH category sources and confirmed restores compile as bounded control operations',()=>{
 const connection={host:'router.test',auth:'password',password:'SSH-PRIVATE',knownHosts:'router.test ssh-ed25519 AAAA'},source={id:'ssh',revision:1,...entity('openwrt-dns-static',{connection})};
 const backup={...generation,sourcesSnapshot:[{sourceId:'ssh',mountPath:'',source}]},plan=module.compileExecutionPlan(backup);
 assert.equal(plan.mode,'native-backup');assert.equal(plan.resources[0].access,'bounded-control');assert.equal(plan.steps[0].type,'capture');assert.ok(plan.steps.at(-1).arguments.includes('--allow-source-mismatch'));assert.doesNotMatch(JSON.stringify(plan),/SSH-PRIVATE|knownHosts/);
 const restore={...generation,sourcesSnapshot:[{sourceId:'point',mountPath:'',source:{id:'point',revision:1,...entity('duplicity-point',{sourceTaskId:'task',generationId:'gen',point:'20260101T000000Z'})}}],processorSnapshot:{id:'copy',revision:1,...entity('nop')},targetSnapshot:{id:'ssh-out',revision:1,...entity('openwrt-dns-static',{connection})}};
 assert.equal(module.compileExecutionPlan(restore,{sourceGeneration:backup}).mode,'native-control-restore');
 assert.throws(()=>module.compileExecutionPlan(restore,{sourceGeneration:generation}),{code:'execution_capability_unavailable'});
});
