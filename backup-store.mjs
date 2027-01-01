import fs from 'node:fs/promises';
import {constants} from 'node:fs';
import {join,isAbsolute,normalize} from 'node:path';
import {randomUUID} from 'node:crypto';
import {parseSchedule} from './backup-schedule.mjs';
import {DatabaseSync} from 'node:sqlite';
import {fail,parseTarget,parseTask,publicTarget,publicOptions,targetIdentity,renameRcloneRemote,rotateRcloneSecrets,parseRetention,parseExecution} from './backup-model.mjs';

import {parseRcloneFile} from './backup-rclone-format.mjs';

export function createStore({stateDir,clock=Date.now}){
 let db,opening,handle,identity,fileIdentity,closed=false;
 const privateStat=(s,dir)=>s.uid===process.getuid()&&(s.mode&0o7777)===(dir?0o700:0o600)&&(dir?s.isDirectory():s.isFile()&&s.nlink===1);
 const diskFile=join(stateDir,'backup.sqlite');let file=diskFile;
 async function check(){
  const st=await fs.lstat(stateDir);if(!privateStat(st,true)||identity&&(st.ino!==identity.ino||st.dev!==identity.dev))fail('storage_unavailable',503);
  for(const suffix of ['','-journal','-wal','-shm']){
   const s=await fs.lstat(file+suffix).catch(e=>{if(e.code!=='ENOENT')throw e;});
   if(!suffix&&(!s||fileIdentity&&(s.ino!==fileIdentity.ino||s.dev!==fileIdentity.dev))||s&&(!privateStat(s,false)||['-wal','-shm'].includes(suffix)))fail('storage_unavailable',503);
  }
 }
 async function init(){
  if(closed)fail('storage_unavailable',503);if(opening)return opening;
  opening=(async()=>{
   if(!isAbsolute(stateDir)||normalize(stateDir)!==stateDir||stateDir==='/')fail('storage_unavailable',503);
   const made=await fs.mkdir(stateDir,{recursive:true,mode:0o700});if(made)await fs.chmod(stateDir,0o700);identity=await fs.lstat(stateDir);if(!privateStat(identity,true))fail('storage_unavailable',503);
   handle=await fs.open(stateDir,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);const pinned=await handle.stat();if(pinned.ino!==identity.ino||pinned.dev!==identity.dev)fail('storage_unavailable',503);
   if(process.platform==='linux')file=join('/proc/self/fd/'+handle.fd,'backup.sqlite');
   const existing=await fs.lstat(file).catch(e=>{if(e.code!=='ENOENT')throw e;});
   if(!existing){const h=await fs.open(file,constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY|constants.O_NOFOLLOW,0o600);await h.chmod(0o600);await h.close();}
   fileIdentity=await fs.lstat(file);await check();db=new DatabaseSync(file);
   db.exec('PRAGMA foreign_keys=ON; PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; PRAGMA secure_delete=ON; PRAGMA busy_timeout=2500;');
   if(!existing)db.exec(`BEGIN IMMEDIATE;
    CREATE TABLE targets(id TEXT PRIMARY KEY,body TEXT NOT NULL);
    CREATE TABLE tasks(id TEXT PRIMARY KEY,body TEXT NOT NULL);
    CREATE TABLE generations(id TEXT PRIMARY KEY,task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,target_id TEXT NOT NULL REFERENCES targets(id) ON DELETE RESTRICT,body TEXT NOT NULL);
    CREATE TABLE runs(id TEXT PRIMARY KEY,task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,body TEXT NOT NULL);
    CREATE TABLE settings(id TEXT PRIMARY KEY,body TEXT NOT NULL);
    PRAGMA user_version=2; COMMIT;`);
   if(db.prepare('PRAGMA user_version').get().user_version===1){
    const backup=join(stateDir,'backup.sqlite.v1.bak');
    try{await fs.copyFile(diskFile,backup,constants.COPYFILE_EXCL);await fs.chmod(backup,0o600);}catch(e){if(e.code!=='EEXIST')throw e;if(!privateStat(await fs.lstat(backup),false))throw e;}
    db.exec('BEGIN IMMEDIATE; CREATE TABLE IF NOT EXISTS settings(id TEXT PRIMARY KEY,body TEXT NOT NULL);');
    try{for(const t of rows('tasks'))put('tasks',{...t,type:'backup',schedule:null,execution:{timeoutSeconds:21600,overlapPolicy:'skip'},retention:{mode:'all'},executionRevision:1,scheduleRevision:1});db.exec('PRAGMA user_version=2; COMMIT;');}catch(e){db.exec('ROLLBACK;');throw e;}
   }
   if(db.prepare('PRAGMA user_version').get().user_version!==2||db.prepare('PRAGMA integrity_check').get().integrity_check!=='ok'||db.prepare('PRAGMA foreign_key_check').all().length)fail('storage_unavailable',503);
   for(const r of rows('runs'))if(['running','queued','stopping'].includes(r.state))put('runs',r.kind==='backup'&&typeof r.backupSucceededAt==='string'&&Number.isFinite(Date.parse(r.backupSucceededAt))?{...r,state:'succeeded',detail:undefined,retention:{state:'warning',detail:'retention_uncertain'},finishedAt:new Date(clock()).toISOString()}:{...r,state:r.state==='queued'?'canceled':'interrupted',detail:'operation_interrupted',finishedAt:new Date(clock()).toISOString()});
  })().catch(async()=>{db?.close();db=undefined;await handle?.close();handle=undefined;fail('storage_unavailable',503);});return opening;
 }
 const rows=table=>db.prepare('SELECT body FROM '+table+' ORDER BY rowid').all().map(r=>JSON.parse(r.body));
 const get=(table,id)=>{const r=db.prepare('SELECT body FROM '+table+' WHERE id=?').get(id);if(!r)fail(table==='tasks'?'task_not_found':table==='targets'?'target_not_found':'generation_not_found',404);return JSON.parse(r.body);};
 function put(table,value){if(table==='runs')db.prepare('INSERT INTO runs(id,task_id,body) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body').run(value.id,value.taskId,JSON.stringify(value));else db.prepare('INSERT INTO '+table+'(id,body) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body').run(value.id,JSON.stringify(value));return value;}
 function tx(fn){db.exec('BEGIN IMMEDIATE');try{const r=fn();db.exec('COMMIT');return r;}catch(e){db.exec('ROLLBACK');throw e;}}
 async function access(fn){await init();try{await check();const r=fn();await check();return r;}catch(e){if(e.code)throw e;fail('storage_unavailable',503);}}
 const version=(value,expected,code)=>{if(value.revision!==expected)fail(code,409);};
 function generation(task,target){
  const g={id:randomUUID(),taskId:task.id,targetId:target.id,shareId:task.shareId,source:task.source,options:task.options,target,createdAt:new Date(clock()).toISOString()};
  db.prepare('INSERT INTO generations VALUES(?,?,?,?)').run(g.id,g.taskId,g.targetId,JSON.stringify(g));return g;
 }
 function saveGeneration(g){db.prepare('UPDATE generations SET body=? WHERE id=?').run(JSON.stringify(g),g.id);}
 function taskPublic(t){const g=get('generations',t.generationId??t.config?.generationId),last=rows('runs').filter(r=>r.taskId===t.id&&r.generationId===g.id&&r.kind===(t.type??'backup')).at(-1);return {...t,...(t.type==='restore'?{}:{options:publicOptions(t.options)}),state:last?.state??'idle',lastRun:last,activeRuns:rows('runs').filter(r=>r.taskId===t.id&&['queued','running','stopping'].includes(r.state))};}
 const targetPublic=t=>({...publicTarget(t),taskCount:rows('tasks').filter(a=>a.targetId===t.id).length});
 function refreshHistorical(target,current,sections){
  try{return rotateRcloneSecrets(target,current,sections?{sections}:undefined);}
  catch(error){if(error.code==='rclone_snapshot_too_large')return target;throw error;}
 }
 function updateTargetData(old,next){
  put('targets',next);
  if(targetIdentity(old)!==targetIdentity(next)){
   for(const t of rows('tasks').filter(t=>t.targetId===old.id&&t.type!=='restore')){const g=generation(t,next);put('tasks',{...t,generationId:g.id,revision:t.revision+1,executionRevision:(t.executionRevision??1)+1});}
  }else for(const g of rows('generations').filter(g=>g.targetId===old.id&&targetIdentity(g.target)===targetIdentity(old)))saveGeneration({...g,target:next});
  if(next.kind==='rclone')for(const g of rows('generations').filter(g=>g.targetId===old.id&&g.target.kind==='rclone'))saveGeneration({...g,target:refreshHistorical(g.target,next)});
  return targetPublic(next);
 }
 return {
  stateDir,
  init,async close(){if(closed)return;closed=true;try{await opening;}catch{}db?.close();db=undefined;await handle?.close();handle=undefined;},
  listTargets:()=>access(()=>rows('targets').map(targetPublic)),
  createTarget:(body,{rcloneManaged=false}={})=>access(()=>tx(()=>targetPublic(put('targets',{id:randomUUID(),...parseTarget(body),...(body.kind==='rclone'?{rcloneManaged}:{}),revision:1})))),
  updateTarget:(id,body,{rcloneManaged=false}={})=>access(()=>tx(()=>{
   const old=get('targets',id);version(old,body.expectedRevision,'target_changed');return updateTargetData(old,{id,...parseTarget(body,old),...(body.kind==='rclone'?{rcloneManaged:rcloneManaged||old.rcloneManaged===true}:{}),revision:old.revision+1});
  })),
  legacyRcloneTargets:()=>access(()=>rows('targets').filter(t=>t.kind==='rclone'&&!t.rcloneManaged)),
  migrateRcloneTargets:bindings=>access(()=>tx(()=>{
   for(const binding of bindings){const old=get('targets',binding.targetId);if(old.rcloneManaged)continue;
    const next={...old,...parseTarget({name:old.name,kind:'rclone',remote:binding.remote,path:old.path,config:binding.config}),rcloneManaged:true,revision:old.revision+1};put('targets',next);
    for(const g of rows('generations').filter(g=>g.targetId===old.id&&g.target.kind==='rclone'&&g.target.remote===old.remote))saveGeneration({...g,target:targetIdentity(g.target)===targetIdentity(old)?next:renameRcloneRemote(g.target,binding.remote)});
    for(const t of rows('tasks').filter(t=>t.targetId===old.id&&t.type!=='restore'))put('tasks',{...t,revision:t.revision+1});
   }
  })),
  validateRcloneSnapshots:sections=>access(()=>{for(const g of rows('generations').filter(g=>g.target.kind==='rclone'&&g.target.rcloneManaged))rotateRcloneSecrets(g.target,undefined,{sections});}),
  syncRcloneTargets:(configs,{sections}={})=>access(()=>tx(()=>{
   const registry=sections??new Map([...configs.values()].flatMap(config=>[...parseRcloneFile(config)]));
   for(const old of rows('targets').filter(t=>t.kind==='rclone'&&t.rcloneManaged)){
    const config=configs.get(old.remote);if(!config||old.config===config)continue;
    const parsed=parseTarget({name:old.name,kind:'rclone',remote:old.remote,path:old.path,config});updateTargetData(old,{...old,...parsed,revision:old.revision+1});
   }
   for(const g of rows('generations').filter(g=>g.target.kind==='rclone'&&g.target.rcloneManaged)){
    const updated=refreshHistorical(g.target,undefined,registry);if(updated.config!==g.target.config)saveGeneration({...g,target:updated});
   }
  })),
  deleteTarget:(id,expected)=>access(()=>tx(()=>{version(get('targets',id),expected,'target_changed');if(rows('generations').some(g=>g.targetId===id)||rows('tasks').some(t=>t.targetId===id))fail('target_in_use',409);db.prepare('DELETE FROM targets WHERE id=?').run(id);return {deleted:true};})),
  resolveTarget:id=>access(()=>get('targets',id)),
  listTasks:()=>access(()=>rows('tasks').map(taskPublic)),
  resolveTask:id=>access(()=>get('tasks',id)),
  settings:()=>access(()=>rows('settings').find(s=>s.id==='global')??{scheduledConcurrency:2}),
  saveSettings:body=>access(()=>{if(!body||Object.keys(body).some(k=>k!=='scheduledConcurrency')||!Number.isInteger(body.scheduledConcurrency)||body.scheduledConcurrency<1||body.scheduledConcurrency>8)fail('invalid_settings');return put('settings',{id:'global',scheduledConcurrency:body.scheduledConcurrency});}),
  saveTaskSettings:(id,body)=>access(()=>tx(()=>{const old=get('tasks',id);version(old,body.expectedRevision,'task_changed');if(Object.keys(body).some(k=>!['execution','retention','expectedRevision'].includes(k)))fail('invalid_task');const patch={};if(body.execution!==undefined)patch.execution=parseExecution(body.execution);if(body.retention!==undefined){if(old.type!=='backup')fail('invalid_retention');patch.retention=parseRetention(body.retention);}return taskPublic(put('tasks',{...old,...patch,revision:old.revision+1,executionRevision:old.executionRevision+(patch.execution&&JSON.stringify(old.execution)!==JSON.stringify(patch.execution)?1:0)}));})),
  saveSchedule:(id,schedule,expected,executionUid)=>access(()=>tx(()=>{const old=get('tasks',id);version(old,expected,'task_changed');return taskPublic(put('tasks',{...old,schedule:parseSchedule(schedule),...(executionUid===undefined?{}:{executionUid}),revision:old.revision+1,scheduleRevision:(old.scheduleRevision??1)+1}));})),
  createTask:body=>access(()=>tx(()=>{const parsed=parseTask(body),target=get('targets',parsed.targetId),task={id:randomUUID(),...parsed,revision:1,executionRevision:1,scheduleRevision:1,schedule:null};
   if(task.type==='restore'){const source=get('tasks',task.config.sourceTaskId),g=get('generations',task.config.generationId);if(source.type!=='backup'||g.taskId!==source.id||g.targetId!==task.targetId)fail('generation_not_found',404);}
   put('tasks',task);if(task.type==='backup')task.generationId=generation(task,target).id;return taskPublic(put('tasks',task));})),
  updateTask:(id,body)=>access(()=>tx(()=>{const old=get('tasks',id);version(old,body.expectedRevision,'task_changed');const parsed=parseTask(body,old),target=get('targets',parsed.targetId),next={...old,...parsed,revision:old.revision+1};
   const identity=t=>JSON.stringify([t.shareId,t.source,t.targetId,t.options,t.config]);
   if(identity(old)!==identity(next)){
    if(next.type==='backup')next.generationId=generation(next,target).id;
    else{const source=get('tasks',next.config.sourceTaskId),g=get('generations',next.config.generationId);if(source.type!=='backup'||g.taskId!==source.id||g.targetId!==next.targetId)fail('generation_not_found',404);}
   }
   if(identity(old)!==identity(next)||JSON.stringify(old.execution)!==JSON.stringify(next.execution))next.executionRevision=(old.executionRevision??1)+1;
   return taskPublic(put('tasks',next));
  })),
  deleteTask:(id,expected)=>access(()=>tx(()=>{version(get('tasks',id),expected,'task_changed');if(rows('tasks').some(t=>t.type==='restore'&&t.config.sourceTaskId===id))fail('task_in_use',409);if(rows('runs').some(r=>r.taskId===id&&['queued','running','stopping'].includes(r.state)))fail('operation_busy',409);db.prepare('DELETE FROM tasks WHERE id=?').run(id);return {deleted:true};})),
  generations:taskId=>access(()=>{const task=get('tasks',taskId);return rows('generations').filter(g=>g.taskId===(task.type==='restore'?task.config.sourceTaskId:taskId)).map(g=>({...g,options:publicOptions(g.options),target:publicTarget(g.target)}));}),
  resolveGeneration:(taskId,id)=>access(()=>{const t=get('tasks',taskId),g=get('generations',id??t.generationId??t.config?.generationId);if(g.taskId!==(t.type==='restore'?t.config.sourceTaskId:taskId))fail('generation_not_found',404);return g;}),
  listRuns:taskId=>access(()=>{get('tasks',taskId);return rows('runs').filter(r=>r.taskId===taskId).reverse();}),
  saveRun:run=>access(()=>tx(()=>{get('tasks',run.taskId);if(!['queued','running','stopping','succeeded','failed','interrupted','canceled','skipped'].includes(run.state)||!['backup','points','restore','test','clean'].includes(run.kind))fail('invalid_run');return put('runs',run);})),
  deleteRun:(taskId,id,expected)=>access(()=>tx(()=>{version(get('tasks',taskId),expected,'task_changed');const r=get('runs',id);if(r.taskId!==taskId)fail('run_not_found',404);if(['queued','running','stopping'].includes(r.state))fail('operation_busy',409);db.prepare('DELETE FROM runs WHERE id=?').run(id);return {deleted:true};})),
 };
}
