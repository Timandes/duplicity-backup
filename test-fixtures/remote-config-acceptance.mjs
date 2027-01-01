import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {join} from 'node:path';
import {createTargets} from '../backup-targets.mjs';
import {decodeConfigPackage} from '../backup-config-package.mjs';
import {execute} from './acceptance.mjs';
import {chain,entity,taskBody} from './entities.mjs';

// The loopback S3 service owns backend. Only the unrelated sentinel is
// written directly. Publish, verify, read and clean all use runFile.
export async function checkRemotePackages({flow,store,engine,uid,workspace,remote,backend}){
 const password='synthetic-config-passphrase';
 const source=await flow.createSource(uid,entity('self-config',{scope:'complete-takeover'}));
 const archive=await flow.createProcessor(uid,entity('archive',{direction:'pack',format:'json'}));
 const seal=await flow.createProcessor(uid,entity('encryption',{direction:'encrypt',format:'aes-256-gcm',credential:password}));
 const recipe=await flow.createProcessor(uid,chain(archive.id,seal.id));
 const path='bucket/independent';
 const target=await flow.createTarget(uid,entity('file',{location:{kind:'rclone',remote,path}}));
 const task=await flow.createTask(uid,taskBody(source.id,recipe.id,target.id,{name:'Remote takeover',type:'export-config'}));
 const {id,generationId,revision:expectedRevision}=task;
 const generation=await store.resolveGeneration(id,generationId);
 const directory=join(backend,path,'artifacts',id,generationId);
 const sentinel=join(directory,'unrelated.bin');
 const targets=createTargets({engine});
 async function read(receipt,concurrency){
  const cleanups=[];
  try{
   const data=await targets.read(generation.targetSnapshot,receipt.artifactId,{
    uid,generation,workspace,deadlineAt:Date.now()+60000,defer:fn=>cleanups.push(fn)
   });
   const bytes=await fs.readFile(data.handle.path);
   assert.equal(bytes.length,receipt.size);
   assert.equal(bytes.includes(password),false);
   const snapshot=await decodeConfigPackage(bytes,password);
   assert.equal(snapshot.tasks.find(row=>row.id===id).generationId,generationId);
   assert.equal(snapshot.settings.scheduledConcurrency,concurrency);
  }finally{for(const cleanup of cleanups.reverse())await cleanup();}
 }
 try{
  const before=(await flow.settings()).scheduledConcurrency,after=before===3?4:3;
  const first=(await execute(flow,uid,task)).result;
  assert.equal(first.kind,'file');
  await fs.writeFile(sentinel,'unrelated data',{flag:'wx'});
  await flow.saveSettings(uid,{scheduledConcurrency:after});
  const second=(await execute(flow,uid,task)).result;
  assert.equal(second.kind,'file');
  assert.notEqual(first.artifactId,second.artifactId);
  const list=async()=>(await flow.points(uid,id,{expectedRevision})).points.map(p=>p.artifactId);
  assert.deepEqual(await list(),[second.artifactId,first.artifactId]);
  await read(first,before);
  await read(second,after);
  const plan=await flow.previewRetention(uid,id,{expectedRevision,retention:{mode:'files',count:1}});
  assert.deepEqual(plan.files.map(p=>p.artifactId),[first.artifactId]);
  assert.deepEqual(await flow.cleanRetention(uid,id,{expectedRevision,token:plan.token}),{state:'succeeded',deleted:1});
  assert.deepEqual(await list(),[second.artifactId]);
  await read(second,after);
  await assert.rejects(fs.stat(join(directory,first.fileName)),{code:'ENOENT'});
  assert.equal(await fs.readFile(sentinel,'utf8'),'unrelated data');
 }finally{await targets.close();}
}
