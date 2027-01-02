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
