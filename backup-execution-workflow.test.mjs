import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs/promises';import os from 'node:os';import {join} from 'node:path';
import {createStore} from './backup-store.mjs';import {createWorkflow} from './backup-workflow.mjs';import {entity,duplicity,taskBody} from './test-fixtures/entities.mjs';
test('workflow compiles and executes original-path backup with no application content workspace',async t=>{
 const root=await fs.realpath(await fs.mkdtemp(join(os.tmpdir(),'db-plan-flow-')));let flow;t.after(async()=>{await flow?.close();await fs.rm(root,{recursive:true,force:true});});
 const original=join(root,'share'),temp=join(root,'temp');await fs.mkdir(original);await fs.writeFile(join(original,'file'),'original');
 const store=createStore({stateDir:join(root,'state')}),calls=[];
 const engine={status:async()=>({duplicity:{state:'ready'},rclone:{state:'ready'}}),stop:async()=>{},run:async args=>{calls.push(args);assert.equal(args.source,original);assert.equal(typeof args.sourceCheck,'function');assert.deepEqual(await fs.readdir(temp+'/operations/'+(await fs.readdir(temp+'/operations'))[0]),[]);return {completed:true};}};
 const shares={resolve:async()=>({path:original,label:'share'}),list:async()=>[],authorize:async()=>true};
 flow=createWorkflow({store,engine,shares,tempDir:temp,fileOps:{openDirectSource:async(root,path,authorize)=>({path:root,fd:17,verify:async actual=>authorize(actual??root,'read'),close:async()=>{}})}});
 const source=await flow.createSource(5,entity('directory',{shareId:'share',path:''})),processor=await flow.createProcessor(5,duplicity()),target=await flow.createTarget(5,entity('duplicity',{location:{kind:'native',url:'s3://bucket/archive',credentials:{}}}));
 const task=await flow.createTask(5,taskBody(source.id,processor.id,target.id));
 const preview=await flow.previewExecution(5,task.id,{expectedRevision:task.revision});assert.equal(preview.mode,'native-backup');assert.equal(calls.length,0);
 const run=await flow.submit(5,task.id,{expectedRevision:task.revision});let result;
 for(let i=0;i<100;i++){result=(await flow.runs(task.id)).find(r=>r.id===run.id);if(!['queued','running'].includes(result.state))break;await new Promise(r=>setTimeout(r,10));}
 assert.equal(result.state,'succeeded',JSON.stringify(result));assert.equal(calls.length,1);assert.deepEqual(await fs.readdir(temp+'/operations'),[]);
});

test('real files round-trip through stream directory chains without intermediate data and bad authentication never publishes',{skip:process.platform!=='linux'},async t=>{
 const root=await fs.realpath(await fs.mkdtemp(join(os.tmpdir(),'db-stream-tree-'))),shared=join(root,'share'),temp=join(root,'temporary');let flow;
 t.after(async()=>{await flow?.close();await fs.rm(root,{recursive:true,force:true});});
 await fs.mkdir(join(shared,'source/nested'),{recursive:true});await fs.writeFile(join(shared,'source/nested/file'),'hello');
 const shares={resolve:async()=>({path:shared,label:'share'}),list:async()=>[],authorize:async()=>true},store=createStore({stateDir:join(root,'state')});
 const engine={status:async()=>({}),stop:async()=>{},run:async()=>assert.fail('a files-to-files chain must not invoke Duplicity')};
 flow=createWorkflow({engine,store,shares,tempDir:temp});
 const source=await flow.createSource(5,entity('directory',{shareId:'share',path:'source'}));
 async function run(name,processors){
  const rows=[];for(const processor of processors)rows.push(await flow.createProcessor(5,processor));
  const chain=await flow.createProcessor(5,entity('chain',{nodes:rows.map((p,i)=>({nodeId:'n'+i,processorId:p.id}))}));
  const target=await flow.createTarget(5,entity('directory',{shareId:'share',path:name,mode:'create-new'})),task=await flow.createTask(5,taskBody(source.id,chain.id,target.id));
  const admitted=await flow.submit(5,task.id,{expectedRevision:task.revision});
  for(let n=0;n<500;n++){const row=(await flow.runs(task.id)).find(r=>r.id===admitted.id);if(!['queued','running','stopping'].includes(row.state))return row;await new Promise(r=>setTimeout(r,10));}
  assert.fail('stream directory task did not finish');
 }
 const pack=entity('archive',{format:'json',direction:'pack'}),unpack=entity('archive',{format:'json',direction:'unpack'}),seal=entity('encryption',{format:'aes-256-gcm',direction:'encrypt',credential:'correct'}),open=credential=>entity('encryption',{format:'aes-256-gcm',direction:'decrypt',credential});
 const simple=await run('simple',[pack,unpack]);assert.equal(simple.state,'succeeded',JSON.stringify(simple));assert.equal(await fs.readFile(join(shared,'simple/nested/file'),'utf8'),'hello');
 const secure=await run('secure',[pack,seal,open('correct'),unpack]);assert.equal(secure.state,'succeeded',JSON.stringify(secure));assert.equal(await fs.readFile(join(shared,'secure/nested/file'),'utf8'),'hello');
 const bad=await run('bad',[pack,seal,open('wrong'),unpack]);assert.equal(bad.state,'failed');assert.equal(bad.detail,'invalid_package');await assert.rejects(fs.stat(join(shared,'bad')),{code:'ENOENT'});
 assert.deepEqual(await fs.readdir(join(temp,'operations')),[]);assert.deepEqual((await fs.readdir(shared)).sort(),['.backup-restore','secure','simple','source']);assert.deepEqual(await fs.readdir(join(shared,'.backup-restore')),[]);
});
