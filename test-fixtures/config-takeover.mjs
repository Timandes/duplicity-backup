import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {entity,duplicity,chain,taskBody} from './entities.mjs';
import {backupTask,execute,restorePoint} from './acceptance.mjs';

const password='synthetic-config-password';
async function exportConfig(flow,uid){
 const source=await flow.createSource(uid,entity('self-config',{scope:'complete-takeover'}));
 const pack=await flow.createProcessor(uid,entity('archive',{direction:'pack',format:'json'}));
 const gzip=await flow.createProcessor(uid,entity('compression',{direction:'compress',algorithm:'gzip'}));
 const encrypt=await flow.createProcessor(uid,entity('encryption',{direction:'encrypt',format:'aes-256-gcm',credential:password}));
 const recipe=await flow.createProcessor(uid,chain(pack.id,gzip.id,encrypt.id));
 const target=await flow.createTarget(uid,entity('download',{fileName:'configuration.bin'}));
 const task=await flow.createTask(uid,taskBody(source.id,recipe.id,target.id,{type:'export-config',name:'export'}));
 const {result}=await execute(flow,uid,task);
 assert.equal(result.kind,'download');
 await assert.rejects(flow.readDownload(uid+1,result.downloadToken),{code:'download_not_found'});
 const {file}=await flow.readDownload(uid,result.downloadToken);
 try{return await file.readFile();}finally{await file.close();}
}

async function importConfig(flow,uid,bytes){
 assert.deepEqual(await flow.tasks(),[]);
 const preview=async (data,password)=>{
  const {uploadId}=await flow.uploadConfig(uid,data);
  return flow.previewConfig(uid,{uploadId,password});
 };
 const tampered=Buffer.from(bytes);tampered[tampered.length-1]^=1;
 await assert.rejects(preview(tampered,password),{code:'invalid_package'});
 await assert.rejects(preview(bytes,'incorrect'),{code:'invalid_package'});
 assert.deepEqual(await flow.tasks(),[]);
 const {token,counts,pausedSchedules}=await preview(bytes,password);
 assert.equal(pausedSchedules,1);assert.equal(counts.tasks,2);assert.equal(counts.rcloneDefinitions,2);
 const {operationId}=await flow.applyConfig(uid,{token});
 for(let i=0;i<600;i++){
  const {operation}=await flow.configImportStatus(uid);
  assert.equal(operation.operationId,operationId);
  if(operation.state!=='running'){assert.equal(operation.state,'succeeded',JSON.stringify(operation));return;}
  await delay(50);
 }
 assert.fail('configuration import timed out');
}

export async function verifyTakeover({install,decodeConfigPackage,uid,grant,target}){
 const contents=['first protected fixture','before export','after import, new content'];
 const source=join(grant.path,'source');
 await fs.mkdir(source);
 const write=async i=>{
  if(i)await delay(1100); // Duplicity points have one-second resolution.
  await fs.writeFile(join(source,'fixture.txt'),contents[i]);
 };
 const list=async (flow,task)=>(await flow.points(uid,task.id,{expectedRevision:task.revision})).points;
 const original=install('original');
 let task,old,bytes;
 try{
  await original.init();
  const repository=await original.createTarget(uid,target);
  const processor=duplicity({volumeSizeMiB:1,encryption:{enabled:true,credential:'synthetic-gpg'}});
  task=await backupTask(original,uid,grant.id,repository.id,{processor});
  await write(0);await execute(original,uid,task);
  await write(1);await execute(original,uid,task);
  old=await list(original,task);
  assert.deepEqual(old.map(p=>p.type),['full','incremental']);
  await original.importRclone(uid,{config:'[cloud]\ntype=s3\nsecret_access_key=PRIVATE-REMOTE\n[draft]\ntype=sftp\nhost=fixture.invalid\n',
   names:['cloud','draft'],expectedRevision:(await original.rcloneRemotes()).revision});
  await original.saveSettings(uid,{scheduledConcurrency:3});
  const time=new Date(Date.now()+6*3600000).toISOString().slice(11,16);
  task=await original.saveSchedule(uid,task.id,{expectedRevision:task.revision,schedule:{mode:'simple',timeZone:'UTC',enabled:true,simple:{frequency:'daily',time}}});
  bytes=await exportConfig(original,uid);
  for(const secret of [password,'PRIVATE-REMOTE','synthetic-gpg'])assert.equal(bytes.includes(secret),false);
  const snapshot=await decodeConfigPackage(bytes,password);
  assert.equal(snapshot.schemaVersion,3);
  assert.equal(snapshot.generations.length,2);
  assert.equal(snapshot.processors.find(p=>p.id===task.processorId).ext.encryption.credential,'synthetic-gpg');
  assert.match(snapshot.rcloneDefinitions.find(r=>r.id==='cloud').config,/PRIVATE-REMOTE/);
  assert.equal(snapshot.runs,undefined);
  for(const text of contents)assert.equal(JSON.stringify(snapshot).includes(text),false);
 }finally{await original.close();}
 // Newly allocated state, temp and engine/cache. Only the authorized share
 // and the opaque downloaded bytes are carried over to the new installation.
 const fresh=install('fresh');
 try{
  await fresh.init();await importConfig(fresh,uid,bytes);
  const imported=(await fresh.tasks()).find(t=>t.id===task.id);
  assert.equal(imported.generationId,task.generationId);
  assert.equal(imported.schedule.enabled,false);assert.equal(imported.executionUid,undefined);
  assert.deepEqual(await fresh.runs(task.id),[]);
  assert.equal((await fresh.settings()).scheduledConcurrency,3);
  const {remotes}=await fresh.rcloneRemotes();
  assert.equal(remotes.find(r=>r.name==='cloud').ready,true);
  assert.equal(remotes.find(r=>r.name==='draft').ready,false);
  await write(2);await execute(fresh,uid,imported);
  const points=await list(fresh,imported);
  assert.deepEqual(points.map(p=>p.type),['full','incremental','incremental']);
  assert.deepEqual(points.slice(0,2).map(p=>p.id),old.map(p=>p.id));
  for(const [i,point] of points.entries()){
   const path='recovered-'+i;
   await restorePoint(fresh,uid,imported,point.id,grant.id,path);
   assert.equal(await fs.readFile(join(grant.path,path,'fixture.txt'),'utf8'),contents[i]);
  }
 }finally{await fresh.close();}
}
