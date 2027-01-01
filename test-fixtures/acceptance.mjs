import {setTimeout as delay} from 'node:timers/promises';
import {directory,duplicity,entity,taskBody} from './entities.mjs';

export async function backupTask(flow,uid,shareId,targetId,{name,path='source',processor=duplicity({volumeSizeMiB:1})}={}){
 const source=await flow.createSource(uid,directory(path,shareId));
 const recipe=await flow.createProcessor(uid,processor);
 return flow.createTask(uid,taskBody(source.id,recipe.id,targetId,{name:name??path}));
}

export async function execute(flow,uid,task,options={}){
 const request=await flow.submit(uid,task.id,{expectedRevision:task.revision,...options});
 for(let i=0;i<6000;i++){
  const run=(await flow.runs(task.id)).find(r=>r.id===request.id);
  if(run&&!['queued','running','stopping'].includes(run.state)){
   if(run.state!=='succeeded')throw Object.assign(Error(JSON.stringify(run)),{code:run.detail});
   return run;
  }
  await delay(50);
 }
 throw Error('Timed out waiting for '+request.id);
}

export async function restorePoint(flow,uid,task,point,shareId,path,generationId=task.generationId){
 const source=await flow.createSource(uid,entity('duplicity-point',{sourceTaskId:task.id,generationId,point}));
 const nop=await flow.createProcessor(uid,entity('nop'));
 const target=await flow.createTarget(uid,entity('directory',{shareId,path,mode:'create-new'}));
 const restore=await flow.createTask(uid,taskBody(source.id,nop.id,target.id,{name:path,type:'restore'}));
 return execute(flow,uid,restore);
}
