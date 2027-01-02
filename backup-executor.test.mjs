import test from 'node:test';import assert from 'node:assert/strict';
import {entity,duplicity} from './test-fixtures/entities.mjs';import {compileExecutionPlan} from './backup-execution-plan.mjs';import * as runtime from './backup-executor.mjs';
const g={id:'gen',taskId:'task',sourcesSnapshot:[{sourceId:'source',mountPath:'',source:{id:'source',revision:1,...entity('directory',{shareId:'share',path:'original'})}}],processorSnapshot:{id:'processor',revision:1,...duplicity()},targetSnapshot:{id:'target',revision:1,...entity('duplicity',{location:{kind:'native',url:'s3://bucket/archive',credentials:{}}})}};
test('native execution passes the original source and guard handle, never stages it',async()=>{
 const calls=[],plan=compileExecutionPlan(g),ctx={uid:5,deadlineAt:Date.now()+30000,signal:new AbortController().signal};let closed=false;
 const source={path:'/original',fd:17,verify:async()=>{},close:async()=>{closed=true;}};
 const services={shares:{resolve:async()=>({path:'/share'}),authorize:async()=>true},openSource:async()=>source,targets:{write:async(target,data)=>{calls.push(data);return {completed:true};}}};
 const result=await runtime.executePlan(plan,ctx,services);assert.equal(result.completed,true);assert.equal(closed,true);assert.equal(calls[0].handle.input.handle.root,'/original');assert.equal(calls[0].handle.input.handle.sourceFd,17);
});
test('restore plans write directly to the target allocation and preserve the historical generation',async()=>{
 const restore={...g,sourcesSnapshot:[{sourceId:'point',mountPath:'',source:{id:'point',revision:1,...entity('duplicity-point',{sourceTaskId:'task',generationId:'gen',point:'20260101T000000Z'})}}],processorSnapshot:{id:'nop',revision:1,...entity('nop')},targetSnapshot:{id:'output',revision:1,...entity('directory',{shareId:'share',path:'new',mode:'create-new'})}};
 const plan=compileExecutionPlan(restore,{sourceGeneration:g}),calls=[];
 const result=await runtime.executePlan(plan,{deadlineAt:Date.now()+30000},{sinks:{restoreInto:async(target,ctx,fn)=>{await fn('/target/final');return {completed:true};}},targets:{restoreInto:async(...args)=>{calls.push(args);return {completed:true};}}});
 assert.equal(result.completed,true);assert.equal(calls[0][2],'/target/final');assert.equal(calls[0][3].generation.id,'gen');
});

test('a remapped source grant cannot keep reading through a separately authorized old path',async()=>{
 const plan=compileExecutionPlan(g),ctx={uid:5,deadlineAt:Date.now()+30000,signal:new AbortController().signal};let changed=false;
 const shares={resolve:async()=>({path:changed?'/replacement':'/share'}),authorize:async()=>true};
 const openSource=async(root,path,authorize)=>({path:'/share/original',verify:async(actual='/share/original')=>authorize(actual,'read'),close:async()=>{}});
 await assert.rejects(runtime.executePlan(plan,ctx,{shares,openSource,targets:{write:async(_t,data)=>{changed=true;await data.handle.input.handle.sourceCheck('/share/original');return {completed:true};}}}),{code:'authorization_required'});
});

function streamingGeneration(target,steps){return {...g,processorSnapshot:{id:'chain',revision:1,...entity('chain',{nodes:steps.map((processor,i)=>({nodeId:'n'+i,processorId:'p'+i,processor:{id:'p'+i,revision:1,...processor}}))})},targetSnapshot:{id:'output',revision:1,...target}};}
const composite=()=>[entity('archive',{format:'json',direction:'pack'}),entity('encryption',{format:'aes-256-gcm',direction:'encrypt',credential:'synthetic'}),entity('compression',{algorithm:'gzip',direction:'compress',level:1}),entity('compression',{algorithm:'gzip',direction:'decompress'}),entity('encryption',{format:'aes-256-gcm',direction:'decrypt',credential:'synthetic'})];

test('executor admits remote capability before consuming composite decryption and awaits failure cleanup',async()=>{
 const {createExecutionTargets}=await import('./backup-execution-targets.mjs');
 for(const phase of ['before','during','cancel']){
  const controller=new AbortController();let pulls=0,opened=false,closed=false;const operations=[];
  const generation=streamingGeneration(entity('file',{location:{kind:'rclone',remote:'cloud',path:'bucket'}}),composite()),plan=compileExecutionPlan(generation);
  const ctx={uid:5,runId:'run',generation,deadlineAt:Date.now()+30000,signal:controller.signal};
  const engine={runFile:async({operation})=>{operations.push(operation);return {Features:{PutStream:false}};}};
  const actual=createExecutionTargets({engine});
  const sinks=phase==='before'?actual:{writeFile:async(_location,bytes)=>{await bytes.next();if(phase==='cancel')controller.abort();throw Object.assign(Error(),{code:phase==='cancel'?'operation_interrupted':'filesystem_denied'});}};
  const readEntries=async function*(){yield {type:'file',path:'large',open:async function*(){opened=true;try{for(let n=0;n<10000;n++){pulls++;yield Buffer.alloc(65536,n%251);}}finally{closed=true;}}};};
  await assert.rejects(runtime.executePlan(plan,ctx,{readEntries,sinks}),{code:phase==='before'?'execution_capability_unavailable':phase==='cancel'?'operation_interrupted':'filesystem_denied'});
  assert.equal(opened,phase!=='before');assert.equal(closed,phase!=='before');if(phase==='before'){assert.equal(pulls,0);assert.deepEqual(operations,['stream-capabilities']);}
  const stopped=pulls;await new Promise(r=>setTimeout(r,30));assert.equal(pulls,stopped);await actual.close();
 }
});

test('files-to-files processor chains deliver transformed entries directly to the directory sink',async()=>{
 const plan=compileExecutionPlan(streamingGeneration(entity('directory',{shareId:'share',path:'new',mode:'create-new'}),[...composite(),entity('archive',{format:'json',direction:'unpack'})])),files=[];
 const readEntries=async function*(){yield {type:'directory',path:'nested'};yield {type:'file',path:'nested/file',open:async function*(){yield Buffer.from('hello');}};};
 const result=await runtime.executePlan(plan,{deadlineAt:Date.now()+30000},{readEntries,sinks:{writeTree:async(_target,entries)=>{for await(const entry of entries){const chunks=[];if(entry.open)for await(const b of entry.open())chunks.push(b);files.push([entry.path,Buffer.concat(chunks).toString()]);}return {completed:true};}}});
 assert.equal(result.completed,true);assert.deepEqual(files,[['nested',''],['nested/file','hello']]);
});

test('SSH category backups guard their bounded capture and declare transient source identity',async()=>{
 const connection={host:'router.test',auth:'password',password:'secret',knownHosts:'router.test ssh-ed25519 AAAA'},source={id:'ssh',revision:1,...entity('openwrt-dns-static',{connection})},generation={...g,sourcesSnapshot:[{sourceId:'ssh',source,mountPath:''}]};
 const plan=compileExecutionPlan(generation);let closed=false,seen;
 const ctx={signal:new AbortController().signal,deadlineAt:Date.now()+30000};
 const result=await runtime.executePlan(plan,ctx,{openwrt:{capture:async()=>'/control'},openSource:async(root,relative,authorize)=>{assert.equal(root,'/control');assert.equal(relative,'');await authorize('/control/category.json');return {path:root,fd:17,verify:async()=>{},close:async()=>{closed=true;}};},targets:{write:async(_target,data)=>{seen=data.handle.input.handle;return {completed:true};}}});
 assert.equal(result.completed,true);assert.equal(seen.sourceFd,17);assert.equal(seen.controlSnapshot,true);assert.equal(closed,true);
});

test('remote capability rejection precedes even the bounded SSH snapshot',async()=>{
 const {createExecutionTargets}=await import('./backup-execution-targets.mjs'),{createOpenWrt}=await import('./backup-openwrt.mjs');let calls=0;
 const connection={host:'router.test',auth:'password',password:'secret',knownHosts:'router.test ssh-ed25519 AAAA'},source={id:'ssh',revision:1,...entity('openwrt-dns-static',{connection})};
 const generation={...streamingGeneration(entity('file',{location:{kind:'rclone',remote:'cloud',path:'bucket'}}),[entity('archive',{format:'json',direction:'pack'})]),sourcesSnapshot:[{sourceId:'ssh',mountPath:'',source}]},ctx={uid:5,runId:'run',generation,signal:new AbortController().signal,deadlineAt:Date.now()+30000};
 const openwrt=createOpenWrt({execute:async()=>{calls++;throw Error('snapshot must not start');}}),sinks=createExecutionTargets({engine:{runFile:async()=>({Features:{PutStream:false}})}});
 try{await assert.rejects(runtime.executePlan(compileExecutionPlan(generation),ctx,{openwrt,sinks}),{code:'execution_capability_unavailable'});assert.equal(calls,0);}finally{await openwrt.close();await sinks.close();}
});
