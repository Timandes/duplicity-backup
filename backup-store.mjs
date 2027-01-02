import {expand,pipeline,capabilities} from './backup-entity-validation.mjs';
export {validateConfigRecipe} from './backup-entity-validation.mjs';
import fs from 'node:fs/promises';
import {constants} from 'node:fs';
import {join,isAbsolute,normalize} from 'node:path';
import {randomUUID} from 'node:crypto';
import {isDeepStrictEqual as equal} from 'node:util';
import {DatabaseSync} from 'node:sqlite';
import {inspectRcloneSection} from './backup-rclone-schema.mjs';
import {parseRcloneFile,serializeRclone} from './backup-rclone-format.mjs';
import {rcloneDataIdentity,refreshRcloneCredentials} from './backup-rclone-identity.mjs';
import {selectRcloneClosure,analyzeRcloneDependencies} from './backup-rclone-dependencies.mjs';
import {isOpenWrt,connectionIdentity} from './backup-openwrt-model.mjs';
import {
 fail,keys,parseId,parseSource,parseProcessor,parseTarget,parseTask,parseBindings,parseRclone,
 publicSource,publicProcessor,publicTarget
} from './backup-model.mjs';

const live=run=>['queued','running','stopping'].includes(run.state);
const parse={sources:parseSource,processors:parseProcessor,targets:parseTarget};
const tables=['sources','processors','targets','tasks','generations','remoteConfigs'];
const portableTables=[...tables,'rcloneDefinitions'];
const schemaVersion=3;
const invalid=()=>fail('invalid_snapshot');
function revision(n){if(!Number.isSafeInteger(n)||n<1)invalid();}
function settings(value){
 keys(value,['scheduledConcurrency'],'invalid_settings');
 const {scheduledConcurrency}=value;
 if(!Number.isInteger(scheduledConcurrency)||scheduledConcurrency<1||scheduledConcurrency>8)fail('invalid_settings');
 return {scheduledConcurrency};
}
function remoteFields(name,config){
 const {sections}=parseRclone(config,name);
 if(sections.size!==selectRcloneClosure(sections,name).size)fail('invalid_rclone_config');
 return sections;
}
function remoteConnection(name,config){
 remoteFields(name,config);
 return rcloneDataIdentity(config,name);
}
function refreshedRemote(name,config,sections){
 const saved=remoteFields(name,config),updated=refreshRcloneCredentials(saved,sections);
 selectRcloneClosure(updated,name);
 return serializeRclone(updated);
}
function content(snapshot){
 const {sourcesSnapshot,processorSnapshot,targetSnapshot,remoteConfig}=snapshot;
 const recipe=({id,type,ext})=>({id,type,ext:type==='chain'?{nodes:ext.nodes.map(n=>recipe(n.processor))}:ext});
 const target=structuredClone(targetSnapshot),loc=target.ext.location;
 if(isOpenWrt(target.type))target.ext.connection=connectionIdentity(target.ext.connection);
 if(loc?.kind==='native')loc.credentials={username:loc.credentials.username};
 if(loc?.kind==='rclone')loc.connection=remoteConnection(loc.remote,remoteConfig);
 return {
  executionVersion:snapshot.executionVersion??1,
  sources:sourcesSnapshot.map(({sourceId,mountPath,source})=>({sourceId,mountPath,type:source.type,ext:isOpenWrt(source.type)?{...source.ext,connection:connectionIdentity(source.ext.connection)}:source.ext})),
  processor:recipe(processorSnapshot),target:{id:target.id,type:target.type,ext:target.ext}
 };
}

// Admission and historical reads of the current generation must agree even
// on credentials, which are deliberately excluded from repository identity.
function checkCurrentAccess(g,current){
 for(let i=0;i<current.sourcesSnapshot.length;i++)if(isOpenWrt(current.sourcesSnapshot[i].source.type)&&!equal(g.sourcesSnapshot[i].source.ext.connection,current.sourcesSnapshot[i].source.ext.connection))invalid();
 if(isOpenWrt(current.targetSnapshot.type)&&!equal(g.targetSnapshot.ext.connection,current.targetSnapshot.ext.connection))invalid();
 const loc=current.targetSnapshot.ext.location;
 if(loc?.kind==='native'&&!equal(g.targetSnapshot.ext.location.credentials,loc.credentials))invalid();
 if(loc?.kind==='rclone'&&!equal(remoteFields(loc.remote,g.remoteConfig),remoteFields(loc.remote,current.remoteConfig)))invalid();
}

// Run history is public. Accept only known, flat receipt and retention fields.
const unsigned=value=>Number.isSafeInteger(value)&&value>=0;
const timestamp=value=>typeof value==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value)&&Number.isFinite(Date.parse(value));
const plain=value=>typeof value==='string'&&value.length<=1024&&!/[\x00-\x1f\x7f]/.test(value);
const identifier=value=>typeof value==='string'&&/^[A-Za-z0-9_-]{1,256}$/.test(value);
const boolean=value=>typeof value==='boolean';
const oneOf=(...values)=>value=>values.includes(value);
const receiptFields={
 kind:oneOf('file','directory','download','restore-point','configuration','openwrt-configuration'),
 category:oneOf('dhcp-host','dns-domain'),recordCount:unsigned,running:boolean,
 artifactId:identifier,completedAt:timestamp,expiresAt:timestamp,downloadToken:identifier,
 fileName:value=>plain(value)&&!!value.trim()&&!/[\\/:]/.test(value)&&value!=='.'&&value!=='..',
 size:unsigned,completed:boolean
};
const retentionFields={state:oneOf('succeeded','warning','failed','skipped'),deleted:unsigned,detail:identifier};
function checkFields(value,fields){
 keys(value,Object.keys(fields),'invalid_run');
 for(const [key,item] of Object.entries(value))if(item!==undefined&&!fields[key](item))fail('invalid_run');
 return true;
}
const runFields={
 id:identifier,taskId:identifier,generationId:identifier,
 state:oneOf('queued','running','stopping','succeeded','failed','interrupted','canceled','skipped'),
 kind:oneOf('backup','points','restore','test','clean','export-config','import-config'),
 trigger:oneOf('manual','schedule'),executionUid:unsigned,executionRevision:unsigned,scheduleRevision:unsigned,
 requestedAt:timestamp,startedAt:timestamp,finishedAt:timestamp,backupSucceededAt:timestamp,deadlineAt:timestamp,
 scheduledAt:timestamp,triggeredAt:timestamp,nextScheduledAt:timestamp,
 localKey:value=>typeof value==='string'&&timestamp(value+'Z'),triggerKey:plain,
 targetName:plain,detail:identifier,forceFull:boolean,
 cleanup:value=>checkFields(value,retentionFields),result:value=>checkFields(value,receiptFields),retention:value=>checkFields(value,retentionFields)
};

function validateEntity(table,value){
 const {id,revision:rev,...body}=value;
 parseId(id);revision(rev);
 if(Object.hasOwn(body,'expectedRevision')||!equal(parse[table](body),body))invalid();
 if(table==='sources'&&value.ext.input?.kind==='upload')fail('invalid_source');
 return value;
}
export function validateProcessorSnapshot(root){
 function node(value){
  if(value.type!=='chain')return validateEntity('processors',value);
  const nodes=value.ext.nodes.map(({processor,...n})=>n);
  validateEntity('processors',{...value,ext:{...value.ext,nodes}});
  return value;
 }
 try{
  const tree=expand(node(root),n=>{
   if(n.processor.id!==n.processorId)invalid();
   return node(n.processor);
  });
  return pipeline(tree);
 }catch(error){
  if(['processor_cycle','processor_limit','invalid_processor','incompatible_processor','credential_missing'].includes(error.code))fail(error.code,error.status);
  invalid();
 }
}
function validateGeneration(g,task){
 keys(g,['id','taskId','createdAt','sourcesSnapshot','processorSnapshot','targetSnapshot','remoteConfig','executionVersion'],'invalid_snapshot');
 parseId(g.id);parseId(g.taskId);if(g.executionVersion!==undefined&&(g.executionVersion!==2||task.type!=='backup'||g.targetSnapshot?.type!=='duplicity'))invalid();
 if(typeof g.createdAt!=='string'||!Number.isFinite(Date.parse(g.createdAt)))invalid();
 parseBindings(g.sourcesSnapshot.map(({source,...binding})=>{
  if(validateEntity('sources',source).id!==binding.sourceId)invalid();
  return binding;
 }));
 validateProcessorSnapshot(g.processorSnapshot);
 const loc=validateEntity('targets',g.targetSnapshot).ext.location;
 if(loc?.kind==='rclone')remoteFields(loc.remote,g.remoteConfig);
 else if(g.remoteConfig!==undefined)invalid();
 capabilities({...task,schedule:null,retention:{mode:'all'}},g);
}
function publicGeneration({remoteConfig,processorSnapshot,targetSnapshot,...g}){
 return {...g,sourcesSnapshot:g.sourcesSnapshot.map(binding=>({...binding,source:publicSource(binding.source)})),processorSnapshot:publicProcessor(processorSnapshot),targetSnapshot:publicTarget(targetSnapshot)};
}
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

   if(existing&&db.prepare('PRAGMA user_version').get().user_version!==schemaVersion)fail('storage_unavailable',503);
   db.exec('PRAGMA foreign_keys=ON; PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; PRAGMA secure_delete=ON; PRAGMA busy_timeout=2500;');
   if(!existing)db.exec(`BEGIN IMMEDIATE;
    CREATE TABLE sources(id TEXT PRIMARY KEY,body TEXT NOT NULL);
    CREATE TABLE processors(id TEXT PRIMARY KEY,body TEXT NOT NULL);
    CREATE TABLE targets(id TEXT PRIMARY KEY,body TEXT NOT NULL);
    CREATE TABLE tasks(id TEXT PRIMARY KEY,body TEXT NOT NULL);
    CREATE TABLE generations(id TEXT PRIMARY KEY,task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,body TEXT NOT NULL);
    CREATE TABLE runs(id TEXT PRIMARY KEY,task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,body TEXT NOT NULL);
    CREATE TABLE settings(id TEXT PRIMARY KEY,body TEXT NOT NULL);
    CREATE TABLE remoteConfigs(id TEXT PRIMARY KEY,body TEXT NOT NULL);
    PRAGMA user_version=3; COMMIT;`);
   if(db.prepare('PRAGMA integrity_check').get().integrity_check!=='ok'||db.prepare('PRAGMA foreign_key_check').all().length)fail('storage_unavailable',503);
   validateStored();
   for(const r of rows('runs'))if(['running','queued','stopping'].includes(r.state))put('runs',['backup','export-config'].includes(r.kind)&&typeof r.backupSucceededAt==='string'&&Number.isFinite(Date.parse(r.backupSucceededAt))?{...r,state:'succeeded',detail:undefined,retention:{state:'warning',detail:'retention_uncertain'},finishedAt:new Date(clock()).toISOString()}:{...r,state:r.state==='queued'?'canceled':'interrupted',detail:r.state!=='queued'&&isOpenWrt(get('generations',r.generationId).targetSnapshot.type)?'openwrt_restore_uncertain':'operation_interrupted',finishedAt:new Date(clock()).toISOString()});
  })().catch(async()=>{db?.close();db=undefined;await handle?.close();handle=undefined;fail('storage_unavailable',503);});return opening;
 }
 function rows(table){
  return db.prepare('SELECT * FROM '+table+' ORDER BY rowid').all().map(record=>{
   const value=JSON.parse(record.body);
   if(value.id!==record.id||record.task_id!==undefined&&value.taskId!==record.task_id)invalid();
   return value;
  });
 }
 function find(table,id){
  const record=db.prepare('SELECT body FROM '+table+' WHERE id=?').get(id);
  return record&&JSON.parse(record.body);
 }
 function get(table,id){
  const value=find(table,id);
  if(!value)fail(table.slice(0,-1)+'_not_found',404);
  return value;
 }
 function put(table,value){
  const owned=table==='runs'||table==='generations';
  const columns=owned?'id,task_id,body':'id,body';
  const args=owned?[value.id,value.taskId,JSON.stringify(value)]:[value.id,JSON.stringify(value)];
  db.prepare('INSERT INTO '+table+'('+columns+') VALUES('+args.map(()=>'?')+') ON CONFLICT(id) DO UPDATE SET body=excluded.body').run(...args);
  return value;
 }
 function remove(table,id){db.prepare('DELETE FROM '+table+' WHERE id=?').run(id);return {deleted:true};}
 function tx(fn){
  db.exec('BEGIN IMMEDIATE');
  try{const r=fn();db.exec('COMMIT');return r;}catch(e){db.exec('ROLLBACK');throw e;}
 }
 async function access(fn){
  await init();
  try{await check();const result=fn();await check();return result;}
  catch(e){if(e.status)throw e;fail('storage_unavailable',503);}
 }
 const write=fn=>access(()=>tx(fn));
 function version(value,expected,code){if(value.revision!==expected)fail(code,409);}
 const now=()=>new Date(clock()).toISOString();
 function generation(task,id=task.generationId){
  const g=get('generations',id);
  if(g.taskId!==task.id)fail('generation_not_found',404);
  return g;
 }
 function sourceGeneration(source){
  if(source.type!=='duplicity-point')return;
  const {sourceTaskId,generationId}=source.ext;
  const task=get('tasks',sourceTaskId),g=generation(task,generationId);
  if(task.type!=='backup'||g.targetSnapshot.type!=='duplicity')fail('generation_not_found',404);
  return g;
 }
 const resolveTree=p=>expand(p,n=>get('processors',n.processorId));
 function snapshot(task){
  const sourcesSnapshot=task.ext.sources.map(b=>({...b,source:get('sources',b.sourceId)}));
  const processorSnapshot=resolveTree(get('processors',task.processorId)),targetSnapshot=get('targets',task.targetId);
  const result={sourcesSnapshot,processorSnapshot,targetSnapshot,...(task.type==='backup'&&targetSnapshot.type==='duplicity'?{executionVersion:2}:{})},loc=targetSnapshot.ext.location;
  if(loc?.kind==='rclone'){
   const remote=find('remoteConfigs',loc.remote);
   if(!remote)fail('rclone_not_ready',409);
   result.remoteConfig=remote.config;
  }
  capabilities(task,result);
  return result;
 }
 // Metadata edits leave historical definitions alone. Admission resolves a fresh
 // copy of current metadata alongside the immutable content generation ID.
 function saveTask(task,dependency=false){
  const next=snapshot(task);
  if(!task.generationId||!equal(content(next),content(generation(task)))){
   if(dependency)task.revision++;
   task.generationId=randomUUID();
   put('tasks',task);
   put('generations',{id:task.generationId,taskId:task.id,createdAt:now(),...next});
  }else if(!dependency)put('tasks',task);
  return task;
 }
 function validateReferences(){
  for(const source of rows('sources'))sourceGeneration(source);
  for(const p of rows('processors'))if(p.type==='chain')resolveTree(p);
 }
 function refresh(){
  validateReferences();
  for(const task of rows('tasks'))saveTask(task,true);
 }
 function rotateNative(target){
  const loc=target.ext.location;
  if(loc?.kind!=='native')return;
  for(const g of rows('generations')){
   const old=g.targetSnapshot.ext.location;
   if(g.targetSnapshot.id!==target.id||old?.kind!=='native'||old.url!==loc.url||old.credentials.username!==loc.credentials.username)continue;
   old.credentials=loc.credentials;put('generations',g);
  }
 }
 function rotateOpenWrt(table,value){
  if(!isOpenWrt(value.type))return;
  for(const g of rows('generations')){
   const definitions=table==='sources'?g.sourcesSnapshot.map(b=>b.source):[g.targetSnapshot];let changed=false;
   for(const old of definitions)if(old.id===value.id&&old.type===value.type&&equal(connectionIdentity(old.ext.connection),connectionIdentity(value.ext.connection))){old.ext.connection=structuredClone(value.ext.connection);changed=true;}
   if(changed)put('generations',g);
  }
 }
 function setRemoteConfigs(configs,{sections}={}){
  const registry=sections??new Map([...configs.values()].flatMap(config=>[...parseRcloneFile(config)]));
  for(const [id,config] of configs){
   remoteFields(id,config);
   if(find('remoteConfigs',id)?.config===config)continue;
   put('remoteConfigs',{id,config});
  }
  const referenced=new Set(rows('targets').map(t=>t.ext.location?.remote));
  for(const {id,config} of rows('remoteConfigs'))if(!configs.has(id)){
   if(!referenced.has(id))remove('remoteConfigs',id);
   else put('remoteConfigs',{id,config:refreshedRemote(id,config,registry)});
  }
  for(const g of rows('generations')){
   const loc=g.targetSnapshot.ext.location;
   if(loc?.kind!=='rclone')continue;
   const config=refreshedRemote(loc.remote,g.remoteConfig,registry);
   if(config!==g.remoteConfig)put('generations',{...g,remoteConfig:config});
  }
  refresh();
 }
 function taskPublic(task){
  const runs=rows('runs').filter(r=>r.taskId===task.id);
  const lastRun=runs.findLast(r=>r.generationId===task.generationId&&r.kind===task.type);
  return {...task,state:lastRun?.state??'idle',lastRun,activeRuns:runs.filter(live)};
 }
 function targetPublic(target){
  return {...publicTarget(target),taskCount:rows('tasks').filter(t=>t.targetId===target.id).length};
 }
 function saveEntity(table,body,old){
  const value={id:old?.id??randomUUID(),revision:(old?.revision??0)+1,...parse[table](body,old)};
  if(table==='sources'){
   if(value.ext.input?.kind==='upload')fail('invalid_source');
   sourceGeneration(value);
  }
  if(table==='targets'&&value.ext.location?.kind==='rclone'){
   const {remote}=value.ext.location;
   try{remoteFields(remote,find('remoteConfigs',remote)?.config);}catch{fail('rclone_not_ready',409);}
  }
  put(table,value);
  if(old){
   rotateOpenWrt(table,value);
   if(table==='targets')rotateNative(value);
   refresh();
  }else if(table==='processors')resolveTree(value);
  return value;
 }
 function referenced(table,id){
  if(table==='sources')return rows('tasks').some(t=>t.ext.sources.some(b=>b.sourceId===id));
  if(table==='processors')return rows('tasks').some(t=>t.processorId===id)||rows('processors').some(p=>p.ext.nodes?.some(n=>n.processorId===id));
  return rows('tasks').some(t=>t.targetId===id);
 }
 function catalog(table,project){
  const key=table.slice(0,-1);
  function current(id,expected){
   const old=get(table,id);version(old,expected,key+'_changed');return old;
  }
  return {
   list:()=>access(()=>rows(table).map(project)),
   resolve:id=>access(()=>get(table,id)),
   create:body=>write(()=>project(saveEntity(table,body))),
   update:(id,body)=>write(()=>project(saveEntity(table,body,current(id,body?.expectedRevision)))),
   delete:(id,expected)=>write(()=>{
    current(id,expected);if(referenced(table,id))fail(key+'_in_use',409);
    return remove(table,id);
   })
  };
 }
 function getSettings(){
  const record=find('settings','global');
  return {scheduledConcurrency:record?record.scheduledConcurrency:2};
 }
 function setSettings(body){
  const value=settings(body);put('settings',{id:'global',...value});return value;
 }
 function exportPrivate(){
  const data={schemaVersion,settings:getSettings(),...Object.fromEntries(tables.map(table=>[table,rows(table)]))};
  // The store owns ready/historical closures, not the live registry. Those
  // closures may disagree on retired leaf locations. Only workflow can add
  // authoritative live definitions (including drafts) to a portable snapshot.
  return {...data,rcloneDefinitions:[]};
 }
 function validateStored(){validatePrivateSnapshot(exportPrivate());}
 function importPrivate(data){
  if(rows('runs').some(live))fail('operation_busy',409);
  validatePrivateSnapshot(data);
  for(const table of ['runs',...tables,'settings'])db.exec('DELETE FROM '+table);
  for(const table of tables)for(const value of data[table]){
   if(table==='tasks'){
    const {executionUid,...task}=value;
    if(task.schedule)task.schedule={...task.schedule,enabled:false};
    put(table,task);
   }else put(table,value);
  }
  setSettings(data.settings);
  return {imported:true};
 }
 function updateTask(id,body,executionUid){
  const old=get('tasks',id);version(old,body?.expectedRevision,'task_changed');
  const next={...old,...parseTask(body,old),revision:old.revision+1};
  if(!equal(next.execution,old.execution))next.executionRevision++;
  if(!equal(next.schedule,old.schedule)||executionUid!==undefined)next.scheduleRevision++;
  if(executionUid!==undefined){
   if(!Number.isSafeInteger(executionUid)||executionUid<0)fail('invalid_schedule');
   next.executionUid=executionUid;
  }
  return taskPublic(saveTask(next));
 }
 function patchTask(id,body,allowed,uid){
  keys(body,[...allowed,'expectedRevision'],'invalid_task');
  const {name,type,processorId,targetId,ext}=get('tasks',id);
  return updateTask(id,{name,type,processorId,targetId,ext,...body},uid);
 }
 function resolveExecution(id,expected){
  const task=get('tasks',id);
  if(expected!==undefined)version(task,expected,'task_changed');
  const frozen={...generation(task),...snapshot(task)};
  const backup=sourceGeneration(frozen.sourcesSnapshot[0].source);
  return {task,generation:frozen,...(backup?{sourceGeneration:backup}:{})};
 }
 function saveRun(run){
  const {executionSnapshot:supplied,...fields}=run;
  checkFields(fields,runFields);
  for(const key of ['id','taskId','generationId','kind','state'])if(run[key]===undefined)fail('invalid_run');
  const task=get('tasks',run.taskId),g=generation(task,run.generationId);
  const old=find('runs',run.id);
  if(supplied!==undefined&&!equal(supplied,old?.executionSnapshot))fail('invalid_run');
  if(old&&(old.taskId!==run.taskId||old.generationId!==g.id||old.kind!==run.kind))fail('invalid_run');
  const executionSnapshot=old?.executionSnapshot??{
   generationId:g.id,revision:task.revision,scheduleRevision:task.scheduleRevision,executionRevision:task.executionRevision,
   execution:task.execution,schedule:task.schedule,retention:task.retention,forceFull:run.forceFull===true,
   ...(run.executionUid===undefined?{}:{executionUid:run.executionUid})
  };
  return put('runs',{...run,trigger:run.trigger??'manual',executionSnapshot});
 }
 const source=catalog('sources',publicSource),processor=catalog('processors',publicProcessor),target=catalog('targets',targetPublic);
 return {
  stateDir,init,
  async close(){if(closed)return;closed=true;try{await opening;}catch{}db?.close();db=undefined;await handle?.close();handle=undefined;},
  listSources:source.list,resolveSource:source.resolve,createSource:source.create,updateSource:source.update,deleteSource:source.delete,
  listProcessors:processor.list,resolveProcessor:processor.resolve,createProcessor:processor.create,updateProcessor:processor.update,deleteProcessor:processor.delete,
  listTargets:target.list,resolveTarget:target.resolve,createTarget:target.create,updateTarget:target.update,deleteTarget:target.delete,
  validateRcloneSnapshots:sections=>access(()=>{
   for(const g of rows('generations'))if(g.targetSnapshot.ext.location?.kind==='rclone')refreshedRemote(g.targetSnapshot.ext.location.remote,g.remoteConfig,sections);
   for(const {id,config} of rows('remoteConfigs'))refreshedRemote(id,config,sections);
  }),
  setRemoteConfigs:(configs,options)=>write(()=>setRemoteConfigs(configs,options)),
  settings:()=>access(getSettings),saveSettings:body=>write(()=>setSettings(body)),
  listTasks:()=>access(()=>rows('tasks').map(taskPublic)),
  resolveTask:id=>access(()=>get('tasks',id)),
  resolveExecution:(id,expected)=>write(()=>resolveExecution(id,expected)),
  saveTaskSettings:(id,body)=>write(()=>patchTask(id,body,['execution','retention'])),
  saveSchedule:(id,schedule,expectedRevision,uid)=>write(()=>patchTask(id,{schedule,expectedRevision},['schedule'],uid)),
  createTask:body=>write(()=>taskPublic(saveTask({id:randomUUID(),...parseTask(body),revision:1,executionRevision:1,scheduleRevision:1}))),
  updateTask:(id,body)=>write(()=>updateTask(id,body)),
  deleteTask:(id,expected)=>write(()=>{
   version(get('tasks',id),expected,'task_changed');
   if(rows('sources').some(s=>s.ext.sourceTaskId===id)||rows('generations').some(g=>g.sourcesSnapshot.some(b=>b.source.ext.sourceTaskId===id)))fail('task_in_use',409);
   if(rows('runs').some(r=>r.taskId===id&&live(r)))fail('operation_busy',409);
   return remove('tasks',id);
  }),
  generations:taskId=>access(()=>{get('tasks',taskId);return rows('generations').filter(g=>g.taskId===taskId).map(publicGeneration);}),
  resolveGeneration:(taskId,id)=>access(()=>generation(get('tasks',taskId),id)),
  listRuns:taskId=>access(()=>{get('tasks',taskId);return rows('runs').filter(r=>r.taskId===taskId).reverse();}),
  saveRun:run=>write(()=>saveRun(run)),
  deleteRun:(taskId,id,expected)=>write(()=>{
   version(get('tasks',taskId),expected,'task_changed');
   const r=get('runs',id);if(r.taskId!==taskId)fail('run_not_found',404);
   if(live(r))fail('operation_busy',409);
   return remove('runs',id);
  }),
  exportPrivate:()=>write(exportPrivate),
  importPrivate:data=>write(()=>importPrivate(data))
 };
}

// Pure validation is shared by offline package inspection, opening and replacement.
// Historical objects stand alone and may intentionally refer to catalog IDs since removed.
export function validatePrivateSnapshot(data){
 try{
  keys(data,['schemaVersion','settings',...portableTables],'invalid_snapshot');
  if(data.schemaVersion!==schemaVersion)invalid();
  settings(data.settings);
  const index={};
  for(const table of portableTables){
   const values=data[table];if(!Array.isArray(values))invalid();
   index[table]=new Map();
   for(const value of values){
    parseId(value.id);
    if(index[table].has(value.id))invalid();
    index[table].set(value.id,value);
   }
  }
  function get(table,id){
   const value=index[table].get(id);if(!value)invalid();
   return value;
  }
  function point(source){
   if(source.type!=='duplicity-point')return;
   const g=get('generations',source.ext.generationId);
   if(g.taskId!==source.ext.sourceTaskId||get('tasks',g.taskId).type!=='backup'||g.targetSnapshot.type!=='duplicity')invalid();
  }
  for(const remote of data.remoteConfigs){
   keys(remote,['id','config'],'invalid_snapshot');
   remoteFields(remote.id,remote.config);
  }
  const definitions=new Map();
  for(const remote of data.rcloneDefinitions){
   keys(remote,['id','config'],'invalid_snapshot');
   if(typeof remote.config!=='string'||!remote.config.isWellFormed())invalid();
   const sections=parseRcloneFile(remote.config);
   if(sections.size!==1||!sections.has(remote.id))invalid();
   const fields=sections.get(remote.id);
   if(!inspectRcloneSection(remote.id,fields).importable)invalid();
   definitions.set(remote.id,fields);
  }
  const graph=analyzeRcloneDependencies(definitions);
  for(const [name,node] of graph){
   const closure=selectRcloneClosure(definitions,name,{requireReady:false,graph});
   if(node.ready&&!equal(closure,remoteFields(name,get('remoteConfigs',name).config)))invalid();
  }
  for(const table of Object.keys(parse))for(const value of data[table])validateEntity(table,value);
  for(const source of data.sources)point(source);
  const resolve=p=>expand(p,n=>get('processors',n.processorId));
  for(const p of data.processors)resolve(p);
  for(const target of data.targets)if(target.ext.location?.kind==='rclone')get('remoteConfigs',target.ext.location.remote);
  for(const g of data.generations){
   validateGeneration(g,get('tasks',g.taskId));
   for(const binding of g.sourcesSnapshot)point(binding.source);
  }
  for(const task of data.tasks){
   const {id,revision:rev,executionRevision,scheduleRevision,executionUid,generationId,...body}=task;
   revision(rev);revision(executionRevision);revision(scheduleRevision);
   if(executionUid!==undefined&&(!Number.isSafeInteger(executionUid)||executionUid<0))invalid();
   if(!equal(parseTask(body),body))invalid();
   const g=get('generations',generationId);
   if(g.taskId!==id)invalid();
   const current={
    ...(g.executionVersion===undefined?{}:{executionVersion:g.executionVersion}),
    sourcesSnapshot:task.ext.sources.map(b=>({...b,source:get('sources',b.sourceId)})),
    processorSnapshot:resolve(get('processors',task.processorId)),targetSnapshot:get('targets',task.targetId)
   };
   const loc=current.targetSnapshot.ext.location;
   if(loc?.kind==='rclone')current.remoteConfig=get('remoteConfigs',loc.remote).config;
   capabilities(task,current);
   if(!equal(content(g),content(current)))invalid();
   checkCurrentAccess(g,current);
  }
  return data;
 }catch{invalid();}
}
