import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import {join} from 'node:path';
import {createStore} from './backup-store.mjs';
import {createWorkflow} from './backup-workflow.mjs';
import {decodeConfigPackage} from './backup-config-package.mjs';
import {entity} from './test-fixtures/entities.mjs';
import {verifyTakeover} from './test-fixtures/config-takeover.mjs';

test('acceptance scenario continues a chain from only the encrypted package and repository',async t=>{
 const root=await fs.mkdtemp(join(os.tmpdir(),'db-config-scenario-')),shared=join(root,'shared');
 await fs.mkdir(shared);
 t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const grant={id:'shared',path:shared,readable:true,writable:true,label:'shared'};
 const shares={resolve:async()=>grant,authorize:async()=>true};
 // Exercise the same scenario on non-Linux hosts. Only the CLI and
 // descriptor-based file operations are replaced at their service boundary.
 const files=new Map(),points=[];
 const fileOps={
  stageSource:async(root,path,stage)=>{await fs.cp(join(root,path),join(stage,'tree'),{recursive:true});return {sourcePath:join(stage,'tree')};},
  preflightRestore:async()=>{},
  publishRestore:async(root,path,source)=>fs.cp(source,join(root,path),{recursive:true,errorOnExist:true,force:false})
 };
 function install(name){
  const engine={status:async()=>({duplicity:{state:'ready'}}),stop:async()=>{},run:async({operation,generation,source,destination,time})=>{
   assert.equal(generation.options.passphrase,'synthetic-gpg');
   if(operation==='points')return structuredClone(points);
   if(operation==='backup'){
    const id='20261212T01000'+points.length+'Z';
    files.set(id,await fs.readFile(join(source,'fixture.txt')));
    points.push({id,type:points.length?'incremental':'full',chain:points[0]?.id??id});
   }else{
    assert.equal(operation,'restore');await fs.mkdir(destination);await fs.writeFile(join(destination,'fixture.txt'),files.get(time));
   }
   return {completed:true};
  }};
  return createWorkflow({store:createStore({stateDir:join(root,name)}),tempDir:join(root,name+'-temp'),engine,shares,fileOps});
 }
 await verifyTakeover({install,decodeConfigPackage,uid:1000,grant,target:entity('duplicity',{location:{kind:'native',url:'s3://fixture/test'}})});
 assert.equal(points.length,3);
});
