import {syntheticDirectSource,syntheticOutputOps} from './test-fixtures/direct-execution.mjs';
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

test('acceptance scenario continues an imported chain and restores both encrypted generations',async t=>{
 const root=await fs.mkdtemp(join(os.tmpdir(),'db-config-scenario-')),shared=join(root,'shared');
 await fs.mkdir(shared);
 t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const grant={id:'shared',path:shared,readable:true,writable:true,label:'shared'};
 const shares={resolve:async()=>grant,authorize:async()=>true};
 // Exercise the same scenario on non-Linux hosts. Only the CLI and
 // descriptor-based file operations are replaced at their service boundary.
 const files=new Map(),points=new Map(),passphrases=new Map();
 const fileOps={
  openDirectSource:syntheticDirectSource,...syntheticOutputOps,
  preflightRestore:async()=>{},
  publishRestore:async(root,path,source)=>fs.cp(source,join(root,path),{recursive:true,errorOnExist:true,force:false})
 };
 function install(name){
  const engine={status:async()=>({duplicity:{state:'ready'}}),stop:async()=>{},run:async({operation,generation,source,destination,time})=>{
   if(operation==='backup'&&!passphrases.has(generation.id)){
    assert.equal(generation.options.passphrase,points.size?'synthetic-gpg-next':'synthetic-gpg');
    passphrases.set(generation.id,generation.options.passphrase);
   }
   assert.equal(generation.options.passphrase,passphrases.get(generation.id));
   const history=points.get(generation.id)??[];
   if(operation==='points')return structuredClone(history);
   if(operation==='backup'){
    const id='20261212T01000'+files.size+'Z';
    files.set(id,{generationId:generation.id,bytes:await fs.readFile(join(source,'fixture.txt'))});
    history.push({id,type:history.length?'incremental':'full',chain:history[0]?.id??id});
    points.set(generation.id,history);
   }else{
    assert.equal(operation,'restore');assert.equal(files.get(time).generationId,generation.id);await fs.mkdir(destination,{recursive:true});await fs.writeFile(join(destination,'fixture.txt'),files.get(time).bytes);
   }
   return {completed:true};
  }};
  return createWorkflow({store:createStore({stateDir:join(root,name)}),tempDir:join(root,name+'-temp'),engine,shares,fileOps});
 }
 const evidence=await verifyTakeover({install,decodeConfigPackage,uid:1000,grant,target:entity('duplicity',{location:{kind:'native',url:'s3://fixture/test'}})});
 assert.equal(files.size,5);assert.equal(points.size,2);assert.equal(evidence.restored.length,5);
 assert.deepEqual(evidence.generations.map(g=>g.points.map(p=>p.type)),[['full','incremental'],['full','incremental','incremental']]);
});
