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
