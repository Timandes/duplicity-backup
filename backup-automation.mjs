import {randomUUID} from 'node:crypto';
import {fail,keys} from './backup-model.mjs';
import {validateProcessorSnapshot} from './backup-store.mjs';
import {createCronAdapter} from './backup-cron-adapter.mjs';
import {nextOccurrence,parseSchedule} from './backup-schedule.mjs';
import {openWrtErrors} from './backup-openwrt.mjs';
const live=r=>['queued','running','stopping'].includes(r.state);
const iso=()=>new Date().toISOString();
const details=new Set(['execution_capability_unavailable','operation_interrupted','cli_timeout','cli_auth_failed','cli_permission_denied','cli_tls_failed','authorization_required','authorization_unavailable','unsafe_path','target_exists','nested_repository','insufficient_space','invalid_collections','snapshot_not_allowed','publication_uncertain','storage_unavailable','cli_unavailable','rclone_unavailable','rclone_not_ready','filesystem_denied','size_limit','rclone_remote_missing','invalid_path','invalid_snapshot','path_conflict','invalid_package','invalid_target','invalid_source','incompatible_processor','platform_unsupported','credential_missing']);
openWrtErrors.forEach(code=>details.add(code));
/** Durable admission; only this process owns in-memory promises and repository leases. */
export function createAutomation({store,execute,authorizeRun=async()=>undefined,admission=fn=>fn(),cron=createCronAdapter(),uid=process.getuid?.()??1000}){
 let closed=false,initializing,serial=Promise.resolve(),pumping=false;
 const queue=[],active=new Map(),registrations=new Map();
 const locked=fn=>{const p=serial.then(fn);serial=p.catch(()=>{});return p;};
 async function refresh(){
  const tasks=await store.listTasks(),ids=new Set(tasks.map(t=>t.id));
  for(const [id,r]of registrations)if(!ids.has(id)){r.handle.destroy();registrations.delete(id);}
  for(const t of tasks){const signature=JSON.stringify([t.schedule,t.scheduleRevision]);if(registrations.get(t.id)?.signature===signature)continue;
   registrations.get(t.id)?.handle.destroy();registrations.delete(t.id);
   if(t.schedule?.enabled){const handle=cron.register(t.schedule,occurrence=>{void api.submit(t.executionUid??uid,t.id,{expectedRevision:t.revision},{trigger:'schedule',occurrence,scheduleRevision:t.scheduleRevision}).catch(()=>{});});registrations.set(t.id,{signature,handle});}
  }
 }
 const init=()=>initializing??=(async()=>{await store.init();await refresh();})();
 async function persist(job,patch){Object.assign(job.run,patch);await store.saveRun(job.run);return {...job.run};}
 function abort(job,reason){job.reason=reason;job.controller.abort();}
 async function pump(){
  if(pumping||closed)return;pumping=true;
  try{
   const settings=await store.settings();
   for(let i=0;i<queue.length&&!closed;){
    const job=queue[i];
    if([...active.values()].some(j=>j.key===job.key||j.task.id===job.task.id)||job.run.trigger==='schedule'&&[...active.values()].filter(j=>j.run.trigger==='schedule').length>=settings.scheduledConcurrency){i++;continue;}
    const current=await store.resolveTask(job.task.id).catch(()=>null);
    if(!current||current.executionRevision!==job.task.executionRevision||job.run.trigger==='schedule'&&(!current.schedule?.enabled||current.scheduleRevision!==job.task.scheduleRevision)){queue.splice(i,1);await persist(job,{state:'canceled',detail:'task_changed',finishedAt:iso()});continue;}
    queue.splice(i,1);if(Date.parse(job.run.deadlineAt)<=Date.now()){await persist(job,{state:'failed',detail:'cli_timeout',finishedAt:iso()});continue;}active.set(job.run.id,job);
    await persist(job,{state:'running',startedAt:iso()});
    job.timer=setTimeout(()=>abort(job,'cli_timeout'),Math.max(1,Date.parse(job.run.deadlineAt)-Date.now()));
    job.done=(async()=>{
     try{const result=await execute(job.uid,job.task,job.generation,job.run,job.controller.signal,job.sourceGeneration,job.authorization);if(job.reason&&!job.run.backupSucceededAt)throw Error(job.reason);await persist(job,{state:'succeeded',finishedAt:iso(),...(result?.receipt?{result:result.receipt}:{}),...(result?.retention?{retention:result.retention}:{})});}
     catch(e){const reason=['openwrt_restore_uncertain','openwrt_rollback_failed'].includes(e.code)?e.code:job.reason??(details.has(e.code)?e.code:'cli_failed');await persist(job,job.run.backupSucceededAt?{state:'succeeded',retention:{state:'warning',detail:'retention_uncertain'},finishedAt:iso()}:{state:reason==='operation_interrupted'?'interrupted':'failed',detail:reason,finishedAt:iso()});}
     finally{clearTimeout(job.timer);active.delete(job.run.id);void locked(pump);}
    })();
   }
  }finally{pumping=false;}
 }
 const api={
  init,refresh:async()=>{await init();await refresh();},
  get activeCount(){return active.size;},get pendingCount(){return queue.length;},
  status:()=>({available:!closed,state:closed?'stopped':'running',active:active.size,queued:queue.length}),
  async submit(user,id,body,{trigger='manual',occurrence,scheduleRevision}={}){
   await init();return admission(validate=>locked(async()=>{
    if(closed)fail('operation_interrupted',409);keys(body,['expectedRevision','forceFull','confirmationToken'],'invalid_task');
    const {task,generation,sourceGeneration}=await store.resolveExecution(id,trigger==='manual'?body.expectedRevision:undefined);
    if(Object.hasOwn(body,'forceFull')&&(trigger!=='manual'||typeof body.forceFull!=='boolean'||task.type!=='backup'||generation.targetSnapshot.type!=='duplicity'||validateProcessorSnapshot(generation.processorSnapshot).steps.at(-1)?.type!=='duplicity'))fail('invalid_task');
    if(trigger==='schedule'){
     if(!task.schedule?.enabled)fail('task_changed',409);
     if(scheduleRevision!==undefined&&task.scheduleRevision!==scheduleRevision)fail('task_changed',409);
     if(occurrence&&(await store.listRuns(id)).some(r=>r.triggerKey===occurrence.triggerKey&&r.scheduleRevision===task.scheduleRevision))fail('operation_busy',409);
    }else if(task.revision!==body.expectedRevision)fail('task_changed',409);
    const repository=sourceGeneration??generation,same=[...active.values(),...queue].filter(j=>j.task.id===id),run={id:randomUUID(),taskId:id,generationId:generation.id,kind:task.type,trigger,state:'queued',requestedAt:iso(),deadlineAt:new Date(Date.now()+task.execution.timeoutSeconds*1000).toISOString(),executionUid:user,executionRevision:task.executionRevision,scheduleRevision:task.scheduleRevision,targetName:generation.targetSnapshot.name,...occurrence};
    if(trigger==='manual')validate?.(generation);
    const authorization=await authorizeRun({uid:user,task,generation,sourceGeneration,body,trigger});
    if(same.length&&task.execution.overlapPolicy==='skip'){await store.saveRun({...run,state:'skipped',detail:'operation_busy',finishedAt:iso()});return {...run,state:'skipped'};}
    // A scheduled occurrence that cannot use the current connection is
    // terminal. Record it under the same lock as duplicate detection,
    // without admitting a job or canceling a running replacement.
    if(trigger==='schedule')try{validate?.(generation);}
    catch(error){
     const failure={...run,state:'failed',detail:details.has(error.code)?error.code:'cli_failed',finishedAt:iso()};
     await store.saveRun(failure);
     return failure;
    }
    for(const old of same){if(active.has(old.run.id)){abort(old,'operation_interrupted');await persist(old,{state:'stopping'});}else{queue.splice(queue.indexOf(old),1);await persist(old,{state:'canceled',detail:'operation_interrupted',finishedAt:iso()});}}
    const job={uid:user,task,generation,sourceGeneration,authorization,run,key:repository.taskId+':'+repository.id,controller:new AbortController()};
    run.forceFull=body.forceFull===true;
    await store.saveRun(run);queue.push(job);queueMicrotask(()=>void locked(pump));return {...run};
   }));
  },
  async stop(taskId,runId){await init();return locked(async()=>{const job=active.get(runId)??queue.find(j=>j.run.id===runId);if(!job||job.task.id!==taskId)fail('run_not_found',404);if(active.has(runId)){abort(job,'operation_interrupted');return persist(job,{state:'stopping'});}queue.splice(queue.indexOf(job),1);return persist(job,{state:'canceled',detail:'operation_interrupted',finishedAt:iso()});});},
  async saveSchedule(user,id,body){await init();keys(body,['schedule','expectedRevision'],'invalid_schedule');parseSchedule(body.schedule);return locked(async()=>{const t=await store.saveSchedule(id,body.schedule,body.expectedRevision,user);for(let i=queue.length-1;i>=0;i--){const job=queue[i];if(job.task.id===id&&job.run.trigger==='schedule'){queue.splice(i,1);await persist(job,{state:'canceled',detail:'schedule_changed',finishedAt:iso()});}}await refresh();return t;});},
  previewSchedule:schedule=>{const value=parseSchedule(schedule);let after=Date.now();const occurrences=[];for(let i=0;i<5&&value?.enabled;i++){const next=nextOccurrence(value,after);occurrences.push(next);after=Date.parse(next);}return {occurrences};},
  async close(){if(closed)return;closed=true;cron.close();await initializing?.catch(()=>{});await serial;for(const job of queue.splice(0))await persist(job,{state:'canceled',detail:'operation_interrupted',finishedAt:iso()});for(const job of active.values())abort(job,'operation_interrupted');await Promise.all([...active.values()].map(j=>j.done));},
 };
 return api;
}
