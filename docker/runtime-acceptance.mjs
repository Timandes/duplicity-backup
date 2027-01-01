import assert from 'node:assert/strict';import fs from 'node:fs/promises';
const base='http://127.0.0.1:4173/app/duplicity-backup/api/';let csrf='',instance;const pause=ms=>new Promise(r=>setTimeout(r,ms));
async function request(path,method='GET',body){const r=await fetch(base+path,{method,headers:method==='GET'?(instance?{'X-DB-Instance':instance}:{}):{Origin:'http://127.0.0.1:4173','Content-Type':'application/json','X-DB-CSRF':csrf,'X-DB-Instance':instance},body:method==='GET'?undefined:JSON.stringify(body)});const result=await r.json();assert.equal(r.ok,true,JSON.stringify({path,status:r.status,result}));if(path==='status'){csrf=r.headers.get('X-DB-CSRF');instance=result.configurationInstance;assert.ok(instance);}return result;}
async function wait(taskId,runId,expected='succeeded'){for(let i=0;i<600;i++){const r=(await request(`tasks/${taskId}/runs`)).find(r=>r.id===runId);if(r&&!['running','queued','stopping'].includes(r.state)){assert.equal(r.state,expected,JSON.stringify(r));return r;}await pause(500);}throw Error('Run did not finish');}
for(let i=0;i<120;i++){try{if((await fetch('http://127.0.0.1:4173/healthz')).ok)break;}catch{}await pause(500);}
const status=await request('status');assert.equal(status.duplicity.state,'ready');assert.equal(status.rclone.state,'ready');assert.equal(status.capabilities.personalImport,false);assert.equal(status.scheduling.state,'running');
const shares=await request('shares'),source=shares.find(s=>s.label==='source'),repository=shares.find(s=>s.label==='repository'),restore=shares.find(s=>s.label==='restore');assert.ok(source&&repository&&restore);assert.equal(source.writable,false);assert.equal(restore.writable,true);
// This file runs via stdin in the production image. No test modules are shipped.
const create=(collection,type,ext,name=type)=>request(collection,'POST',{name,type,ext:{schemaVersion:1,...ext}});
async function bind(type,name,input,processor,target){
 return request('tasks','POST',{type,name,targetId:target.id,processorId:processor.id,
  ext:{schemaVersion:1,sources:[{sourceId:input.id,mountPath:''}]}});
}
async function run(task,expected){
 const accepted=await request(`tasks/${task.id}/execute`,'POST',{expectedRevision:task.revision});
 return wait(task.id,accepted.id,expected);
}
async function recoverPoint(task,point,path){
 const input=await create('sources','duplicity-point',{sourceTaskId:task.id,generationId:task.generationId,point});
 const nop=await create('processors','nop',{});
 const target=await create('targets','directory',{shareId:restore.id,path,mode:'create-new'},path);
 const recovery=await bind('restore',path,input,nop,target);
 await run(recovery);
 assert.equal(await fs.readFile('/shares/restore/'+path+'/fixture.txt','utf8'),'container persistence fixture');
 return recovery;
}
if(process.argv.includes('--recreated')){
 const tasks=await request('tasks');
 assert.equal(tasks.filter(t=>t.type==='backup').length,1);
 assert.equal(tasks.filter(t=>t.type==='restore').length,1);
 assert.equal((await request('settings')).scheduledConcurrency,3);
 for(const collection of ['sources','processors','targets'])assert.equal((await request(collection)).length,2);
 assert.equal(await fs.readFile('/shares/restore/recovered/fixture.txt','utf8'),'container persistence fixture');
 const task=tasks.find(t=>t.type==='backup');
 assert.ok((await request(`tasks/${task.id}/runs`)).some(r=>r.state==='succeeded'));
 const {points}=await request(`tasks/${task.id}/points`,'POST',{expectedRevision:task.revision});
 await recoverPoint(task,points.at(-1).id,'recovered-after-recreation');
 console.log('PASS production recreation: identities, targets, tasks, runs, settings, source mounts and a fresh old-point restore after recreation');
}else{
 const input=await create('sources','directory',{shareId:source.id,path:''});
 const processor=await create('processors','duplicity',{mode:'full-and-incremental',volumeSizeMiB:1,compression:true,fullIfOlderThan:'1W',encryption:{enabled:false}});
 const target=await create('targets','duplicity',{location:{kind:'local',shareId:repository.id,path:''}});
 const task=await bind('backup','container backup',input,processor,target);
 await run(task);
 const {points}=await request(`tasks/${task.id}/points`,'POST',{expectedRevision:task.revision});
 assert.equal(points.length,1);
 const recover=await recoverPoint(task,points[0].id,'recovered');
 assert.equal((await run(recover,'failed')).detail,'target_exists');
 await request('settings','PUT',{scheduledConcurrency:3});
 const scheduled=await request(`tasks/${task.id}/schedule`,'PUT',{expectedRevision:task.revision,schedule:{enabled:true,mode:'cron',timeZone:'UTC',expression:'*/5 * * * * *'}});let automatic;for(let i=0;i<180;i++){automatic=(await request(`tasks/${task.id}/runs`)).find(r=>r.trigger==='schedule'&&r.state==='succeeded');if(automatic)break;await pause(500);}assert.ok(automatic,'real scheduled backup');await request(`tasks/${task.id}/schedule`,'PUT',{expectedRevision:scheduled.revision,schedule:null});for(let i=0;i<240;i++){if(!(await request('tasks')).some(t=>t.activeRuns?.length))break;await pause(500);}assert.equal((await request('tasks')).some(t=>t.activeRuns?.length),false);console.log('PASS production API: non-root mount auth, real full backup, persistent restore task, no-overwrite, real cron and settings');
}
