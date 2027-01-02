import fs from 'node:fs/promises';
import {join,relative,isAbsolute,normalize} from 'node:path';
import {randomUUID} from 'node:crypto';
import {isDeepStrictEqual as equal} from 'node:util';
import {createStore} from './backup-store.mjs';
import {createConfigRestore,recoverConfiguration} from './backup-config-restore.mjs';
import {createAutomation} from './backup-automation.mjs';
import {nextOccurrence} from './backup-schedule.mjs';
import {fail,keys,parseTask,parseTarget,parseSource,optionalName,defaultSourceName,defaultTargetName,remoteDirectoryPath} from './backup-model.mjs';
import {checkContext,createSources} from './backup-sources.mjs';
import {compileExecutionPlan} from './backup-execution-plan.mjs';
import {executePlan} from './backup-executor.mjs';
import {createExecutionTargets} from './backup-execution-targets.mjs';
import {fileConnection} from './backup-file-transport.mjs';
import {createTargets} from './backup-targets.mjs';
import {openLocalRepository,openLocalTarget,preflightRestore} from './backup-files.mjs';
import {ensureSpace} from './backup-space.mjs';
import {createRcloneConfig,serializeRclone} from './backup-rclone.mjs';
import {createRcloneSources} from './backup-rclone-sources.mjs';
import {validRemoteName} from './backup-rclone-schema.mjs';
import {createLanDiscovery} from './backup-lan-discovery.mjs';
import {rcloneTestPath} from './backup-rclone-probe.mjs';
import {selectRcloneClosure} from './backup-rclone-dependencies.mjs';
import {isOpenWrt} from './backup-openwrt-model.mjs';
import {createOpenWrt,openWrtErrors} from './backup-openwrt.mjs';

const within=(root,p)=>{const r=relative(root,p);return r===''||r!=='..'&&!r.startsWith('../')&&!isAbsolute(r);};
const interrupted=()=>fail('operation_interrupted',409);
const checkSignal=signal=>{if(signal.aborted)interrupted();};
const sourceLocation=source=>source.type==='directory'?source.ext:source.ext.input;
const targetLocation=target=>target.type==='directory'?target.ext:target.ext.location;
const remoteOf=target=>target.ext.location?.remote;
const section=(current,name)=>serializeRclone(new Map([[name,current.sections.get(name)]]));
const safeDetails=new Set(['execution_capability_unavailable','rclone_not_ready','rclone_remote_missing','invalid_rclone_config','storage_unavailable','cli_failed','cli_unavailable','cli_auth_failed','cli_tls_failed','cli_permission_denied','rclone_unavailable','invalid_collections','snapshot_not_allowed','authorization_required','authorization_unavailable','unsafe_path','target_exists','insufficient_space','operation_interrupted','platform_unsupported','filesystem_denied','publication_uncertain','nested_repository','cli_timeout','size_limit','retention_changed','invalid_retention','invalid_target','operation_busy']);
openWrtErrors.forEach(code=>safeDetails.add(code));

async function privateRoot(path){
 if(!isAbsolute(path)||normalize(path)!==path||path==='/')fail('storage_unavailable',503);
 const made=await fs.mkdir(path,{recursive:true,mode:0o700});
 if(made)await fs.chmod(path,0o700);
 const st=await fs.lstat(path);
 if(!st.isDirectory()||st.uid!==process.getuid()||(st.mode&0o7777)!==0o700)fail('storage_unavailable',503);
}

// Gateway service / container ownership is acquired before initialization.
// Reclaim only our private operations and opaque download files.
async function prepareTemp(tempDir){
 await privateRoot(tempDir);
 for(const [name,pattern,directory] of [['operations',/^operation-[A-Za-z0-9]{6}$/,true],['downloads',/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/,false]]){
  const root=join(tempDir,name);await privateRoot(root);
  for(const item of await fs.readdir(root)){
   if(!pattern.test(item))continue;
   const path=join(root,item),s=await fs.lstat(path);
   if(s.uid!==process.getuid()||(s.mode&0o7777)!==(directory?0o700:0o600)||!(directory?s.isDirectory():s.isFile()&&s.nlink===1))fail('storage_unavailable',503);
   await fs.rm(path,{recursive:directory});
  }
 }
}

function runtime({store,engine,shares,tempDir,rcloneConfig,rcloneSources,fileOps={},operationTimeout=6*60*60*1000,personalImport=true,lanDiscovery,lanNetwork,openwrt=createOpenWrt({cliPath:engine.workerPath,workDir:join(tempDir,'ssh')})}){
 const configurationInstance=randomUUID();
 const lifetime=new AbortController(),leases=new Map(),browses=new Set(),previews=new Map();
 const targets=createTargets({store,engine,shares,rcloneConfig,fileOps,openwrt,downloadDir:join(tempDir,'downloads')});
 const openWrtPreviews=new Map();
 const executionTargets=createExecutionTargets({engine,shares,fileOps,downloadDir:join(tempDir,'downloads')});
 let discovery=lanDiscovery,probing=false,serial=Promise.resolve();
 const discoveryService=()=>{checkSignal(lifetime.signal);return discovery??=createLanDiscovery(lanNetwork);};
 const operationSignal=request=>AbortSignal.any([lifetime.signal,...(request?[request]:[]),AbortSignal.timeout(operationTimeout)]);
 const authorize=(uid,signal)=>async(path,access)=>{
  checkSignal(signal);if(await shares.authorize(uid,path,access)===false)fail('authorization_required',403);checkSignal(signal);
 };
 // Serialize mutations, Remote cache refresh, snapshot reads and admissions.
 // Long-running CLI and staging operations never retain this gate.
 function configuration(fn){
  const pending=serial.then(()=>{checkSignal(lifetime.signal);return fn();});
  serial=pending.catch(()=>{});return pending;
 }
 async function probe(fn){
  if(probing)fail('operation_busy',409);
  probing=true;try{await serial;checkSignal(lifetime.signal);return await fn();}finally{probing=false;}
 }
 function editRemote(fn){if(probing)fail('operation_busy',409);return configuration(fn);}
 async function syncRclone(){
  const current=await rcloneConfig.read(),configs=new Map();
  for(const {name,ready} of current.remotes)if(ready)configs.set(name,serializeRclone(selectRcloneClosure(current.sections,name)));
  await store.setRemoteConfigs(configs,{sections:current.sections});
  return current;
 }
 async function snapshot(){
  const current=await syncRclone(),data=await store.exportPrivate();
  data.rcloneDefinitions=current.remotes.map(({name:id})=>({id,config:section(current,id)}));
  return data;
 }
 async function remoteList(){
  const {revision,configPath,remotes}=await syncRclone(),targets=await store.listTargets();
  const nodes=new Map(remotes.map(r=>[r.name,r])),reachable=new Map();
  for(const target of targets.filter(remoteOf)){
   const visited=new Set(),todo=[remoteOf(target)];
   while(todo.length){const name=todo.pop();if(visited.has(name))continue;visited.add(name);for(const ref of nodes.get(name)?.dependencies??[])todo.push(ref.name);}
   reachable.set(target.id,visited);
  }
  return {revision,configPath,remotes:remotes.map(r=>({...r,targets:targets.filter(t=>reachable.get(t.id)?.has(r.name)).map(t=>({id:t.id,name:t.name,taskCount:t.taskCount,via:remoteOf(t),direct:remoteOf(t)===r.name}))}))};
 }
 async function grant(uid,location,permission){
  if(location?.shareId)return shares.resolve(uid,location.shareId,permission);
 }
 async function saveSource(uid,body,id){
  const source=parseSource(body,id===undefined?undefined:await store.resolveSource(id)),access=await grant(uid,sourceLocation(source),'read');
  const input={...body,name:optionalName(body.name,{code:'invalid_source'})||defaultSourceName(source,access?.label)};
  return id===undefined?store.createSource(input):store.updateSource(id,input);
 }
 async function saveTarget(uid,body,id){
  const target=parseTarget(body,id===undefined?undefined:await store.resolveTarget(id));
  const access=await grant(uid,targetLocation(target),'write');
  const current=await syncRclone();
  if(remoteOf(target)&&!current.remotes.some(r=>r.name===remoteOf(target)&&r.ready))fail('rclone_not_ready',409);
  const input={...body,name:optionalName(body.name)||defaultTargetName(target,access?.label)};
  return id===undefined?store.createTarget(input):store.updateTarget(id,input);
 }
 async function saveTask(uid,body,id){
  const old=id===undefined?undefined:await store.resolveTask(id);
  const name=optionalName(body?.name,{code:'invalid_task'});
  const task=parseTask({...body,name:name||'任务'},old);
  if(old?!equal(old.schedule,task.schedule):task.schedule?.enabled)fail('invalid_schedule');
  let first;
  for(const {sourceId} of task.ext.sources){
   const source=await store.resolveSource(sourceId);
   const access=await grant(uid,sourceLocation(source),'read');
   first??=access?.label??source.name;
  }
  const target=await store.resolveTarget(task.targetId);
  await grant(uid,targetLocation(target),'write');
  await syncRclone();
  const fallback=task.type==='restore'?'恢复到'+(target.ext.connection?.host??target.ext.path):task.type==='export-config'?'导出配置':'备份'+first;
  const input={...body,name:name||fallback.slice(0,260).toWellFormed()};
  return old?store.updateTask(id,input):store.createTask(input);
 }

 // Reads and admitted jobs share the same repository identity. A submitted
 // run waits for a direct operation without losing its original deadline.
 async function lease(g,signal,wait,fn){
  const key=g.taskId+':'+g.id;
  while(leases.has(key)){
   if(!wait)fail('operation_busy',409);
   checkSignal(signal);
   const aborted=Promise.withResolvers(),cancel=()=>aborted.resolve();
   signal.addEventListener('abort',cancel,{once:true});
   try{await Promise.race([leases.get(key),aborted.promise]);}finally{signal.removeEventListener('abort',cancel);}
   checkSignal(signal);
  }
  const release=Promise.withResolvers();leases.set(key,release.promise);
  try{return await fn();}finally{leases.delete(key);release.resolve();}
 }
 async function workspace(ctx,fn){
  checkContext(ctx);
  const path=await fs.mkdtemp(join(tempDir,'operations','operation-')),cleanup=[];
  try{
   await fs.chmod(path,0o700);await ensureSpace(path);
   return await fn({...ctx,workspace:path,defer:fn=>cleanup.push(fn),report:ctx.report??(()=>{})});
  }finally{
   for(const release of cleanup.reverse())await release().catch(()=>{});
   await fs.rm(path,{recursive:true,force:true});
  }
 }
 async function readiness(target){
  const loc=target.ext.location;
  if(target.type!=='duplicity'&&!(target.type==='file'&&loc.kind!=='local'))return;
  const status=await engine.status();
  if(target.type==='duplicity'&&status.duplicity?.state!=='ready')fail('cli_unavailable',503);
  if((target.type==='file'||loc.kind==='rclone')&&status.rclone?.state!=='ready')fail('rclone_unavailable',503);
 }
 // Only the credentials attached to this same persisted generation may
 // rotate. Never take a new recipe or endpoint from the current catalog.
 async function refreshAccess(g){
  const loc=g.targetSnapshot.ext.location;
  if(!['native','rclone'].includes(loc?.kind))return;
  const saved=await store.resolveGeneration(g.taskId,g.id);
  if(loc.kind==='native')loc.credentials=saved.targetSnapshot.ext.location.credentials;
  else g.remoteConfig=saved.remoteConfig;
 }
 function guardedInputs(ctx,sourceGeneration){
  const {uid,signal,generation:g}=ctx,roots=new Map(),target=g.targetSnapshot;
  const auth=authorize(uid,signal);
  async function resolve(user,id,permission){
   const result=await shares.resolve(user,id,permission);
   if(roots.has(id)&&roots.get(id)!==result.path)fail('authorization_required',403);
   roots.set(id,result.path);return result;
  }
  async function validate(){
   checkContext(ctx);
   const out=targetLocation(target),inputs=[];
   if(sourceGeneration){
    const loc=sourceGeneration.targetSnapshot.ext.location;
    if(loc.kind==='local')inputs.push(join((await resolve(uid,loc.shareId,'read')).path,loc.path));
   }
   for(const {source} of g.sourcesSnapshot){
    const input=sourceLocation(source);if(!input?.shareId)continue;
    const path=join((await resolve(uid,input.shareId,'read')).path,input.path);
    await auth(path,'read');inputs.push(path);
   }
   if(out?.shareId){
    const {path}=await resolve(uid,out.shareId,'write'),destination=join(path,out.path);
    if(inputs.some(p=>within(p,destination)||within(destination,p)))fail('nested_repository',409);
    if(target.type==='directory')await (fileOps.preflightRestore??preflightRestore)(path,out.path,auth);
   }
   checkContext(ctx);
  }
  const scoped={resolve,authorize:(_user,path,permission)=>auth(path,permission)};
  const sources=createSources({shares:scoped,fileOps,openwrt});
  const sinks=targetLocation(target)?.shareId?createExecutionTargets({engine,shares:scoped,fileOps}):executionTargets;
  if(sinks!==executionTargets)ctx.defer(()=>sinks.close());
  // Keep grant identity checks in force inside the last publication/read,
  // including the target's own re-resolution after preflight.
  const destinations=targetLocation(target)?.shareId
   ?createTargets({store,engine,shares:scoped,rcloneConfig,fileOps,openwrt}):targets;
  if(destinations!==targets)ctx.defer(()=>destinations.close());
  return {validate,scoped,sources,sinks,destinations,resolve};
 }
 async function execute(uid,task,g,run,requestSignal,sourceGeneration,authorization){
  const signal=AbortSignal.any([lifetime.signal,requestSignal]),repository=sourceGeneration??g;
  const context={report:event=>{if(event.type==='cleanup')run.cleanup={state:'warning',detail:'cleanup_uncertain'};},uid,runId:run.id,generation:g,forceFull:run.forceFull,trigger:run.trigger,signal,deadlineAt:Date.parse(run.deadlineAt),openWrtPrepared:authorization};
  return lease(repository,signal,true,()=>workspace(context,async ctx=>{
   const target=g.targetSnapshot,{validate,scoped,sinks,destinations,resolve}=guardedInputs(ctx,sourceGeneration);
   await validate();await readiness(repository.targetSnapshot);
   ctx.readConfigSnapshot=()=>configuration(snapshot);
   await configuration(async()=>{await refreshAccess(g);if(sourceGeneration)await refreshAccess(sourceGeneration);});
   const executionPlan=compileExecutionPlan(g,{forceFull:run.forceFull===true,sourceGeneration});
   const retain=task.retention.mode!=='all';
   let previousPointIds,confirmedPointIds;
   if(retain&&target.type==='duplicity'){
    const loc=target.ext.location;
    if(loc.kind==='local'){
     // The first local collection-status requires an existing pinned namespace.
     await validate();
     const root=await resolve(uid,loc.shareId,'write');
     const repo=await (fileOps.openLocalRepository??openLocalRepository)(root.path,loc.path,g.taskId,g.id,authorize(uid,signal),{create:true});
     await repo.close();
    }
    previousPointIds=new Set((await destinations.list(target,ctx)).map(p=>p.id));
   }
   await validate();
   const receipt=await executePlan(executionPlan,ctx,{shares:scoped,targets:destinations,sinks,openSource:fileOps.openDirectSource,openwrt});
   if(previousPointIds){
    // CLI completion alone does not prove that a new restore point exists.
    // Confirm publication before checkpointing or entering warning-only cleanup.
    const points=await destinations.list(target,ctx);
    confirmedPointIds=new Set(points.map(p=>p.id).filter(id=>!previousPointIds.has(id)));
    if(!confirmedPointIds.size)fail('invalid_collections',502);
   }
   run.result=receipt;run.backupSucceededAt=receipt.completedAt;
   if(!retain)return {receipt};
   await store.saveRun(run);
   try{
    const budget={...ctx,deadlineAt:Math.min(ctx.deadlineAt,Date.now()+300000),signal:AbortSignal.any([signal,AbortSignal.timeout(300000)])};
    const plan=await destinations.preview(target,task.retention,budget);
    // A stale repository view must never authorize removing older chains.
    if(confirmedPointIds&&!plan.points.some(p=>confirmedPointIds.has(p.id)))fail('retention_changed',409);
    // Wall clocks can move backwards or tie across writers. Never expire
    // the package this run just verified, even if it sorts as an old file.
    if(target.type==='file'){
     const published=p=>p.artifactId===receipt.artifactId;
     if(!plan.points.some(published)||plan.files.some(published))fail('retention_changed',409);
    }
    return {receipt,retention:await destinations.clean(target,plan,budget)};
   }catch{return {receipt,retention:{state:'warning',detail:'retention_uncertain'}};}
  }));
 }
 const automation=createAutomation({store,execute,authorizeRun:async({uid,task,generation,sourceGeneration,body,trigger})=>{
  if(!isOpenWrt(generation.targetSnapshot.type)){if(body.confirmationToken!==undefined)fail('invalid_task');return;}
  if(trigger!=='manual'||!body.confirmationToken)fail('openwrt_confirmation_required',409);
  const preview=openWrtPreviews.get(body.confirmationToken);
  if(!preview||preview.uid!==uid||preview.taskId!==task.id||preview.revision!==task.revision||preview.generationId!==generation.id||preview.sourceGenerationId!==sourceGeneration?.id||preview.expires<=Date.now())fail('openwrt_confirmation_expired',409);
  openWrtPreviews.delete(body.confirmationToken);return preview.prepared;
 },admission:fn=>configuration(async()=>{
  let current;
  try{current=await syncRclone();}
  catch(error){return fn(()=>{throw error;});}
  return fn(generation=>{
   const {remotes}=current,name=remoteOf(generation.targetSnapshot);
   if(name&&!remotes.some(r=>r.name===name&&r.ready))fail('rclone_not_ready',409);
  });
 })});

 async function direct(uid,id,body,kind,request,operation){
  const signal=operationSignal(request),deadlineAt=Date.now()+operationTimeout;
  const {task,g}=await configuration(async()=>{
   await syncRclone();
   const task=await store.resolveTask(id);
   if(task.revision!==body.expectedRevision)fail('task_changed',409);
   return {task,g:await store.resolveGeneration(id,body.generationId??task.generationId)};
  });
  return lease(g,signal,false,async()=>{
   const run={id:randomUUID(),taskId:id,generationId:g.id,kind,state:'running',startedAt:new Date().toISOString(),executionUid:uid};
   await store.saveRun(run);
   try{
    await readiness(g.targetSnapshot);
    const result=await workspace({uid,runId:run.id,signal,deadlineAt,generation:g},ctx=>operation(task,g.targetSnapshot,ctx));
    await store.saveRun({...run,state:'succeeded',finishedAt:new Date().toISOString()});
    return result;
   }catch(error){
    const detail=safeDetails.has(error.code)?error.code:'cli_failed';
    await store.saveRun({...run,state:detail==='operation_interrupted'?'interrupted':'failed',detail,finishedAt:new Date().toISOString()});
    fail(detail,error.status??502);
   }
  });
 }
 async function testTarget(uid,id,body,requestSignal){
  keys(body,['expectedRevision'],'invalid_target');const signal=operationSignal(requestSignal);checkSignal(signal);
  const target=await store.resolveTarget(id);if(target.revision!==body.expectedRevision)fail('target_changed',409);
  if(isOpenWrt(target.type))return testOpenWrt(target,uid,signal,async()=>{if((await store.resolveTarget(id)).revision!==body.expectedRevision)fail('target_changed',409);});
  const loc=target.ext.location;if(!loc)fail('invalid_target');
  const current=loc.kind==='rclone'?await rcloneConfig.read():null;
  if(current&&!current.remotes.some(r=>r.ready&&r.name===loc.remote))fail('rclone_not_ready',409);
  const config=current&&serializeRclone(selectRcloneClosure(current.sections,loc.remote));
  let local,failure;
  try{
   let repository;
   if(loc.kind==='local'){
    const grant=await shares.resolve(uid,loc.shareId,'read');
    local=await (fileOps.openLocalTarget??openLocalTarget)(grant.path,loc.path,authorize(uid,signal));
    repository='file:///proc/self/fd/4';
   }
   if(target.type==='file'){
    if(!local){
     const connection=await fileConnection(loc,engine,{generation:{remoteConfig:config}});
     const {remote,config:ini,base:path}=connection;
     const nativeAbsolute=loc.kind==='native'&&new URL(loc.url).protocol==='sftp:'&&path.startsWith('/');
     await engine.testRclone({remote,path,config:ini,signal,nativeAbsolute});
    }
   }else{
    if(current)repository='rclone://'+loc.remote+':/'+loc.path;
    else if(!local){const url=new URL(loc.url);if(loc.credentials.username)url.username=loc.credentials.username;repository=url.toString();}
    await readiness(target);
    const rcloneConfigPath=current?await rcloneConfig.runtimePath({remote:loc.remote,config}):undefined;
    await engine.run({operation:'points',repository,repositoryFd:local?.fd,signal,rcloneConfigPath,
     generation:{id:'connection-'+target.id,target:loc,options:{encryption:false}}});
   }
  }catch(error){failure=error;}finally{await local?.close();}
  checkSignal(signal);
  if((await store.resolveTarget(id)).revision!==body.expectedRevision)fail('target_changed',409);
  if(current&&(await rcloneConfig.read()).revision!==current.revision)fail('rclone_changed',409);
  if(failure)fail(safeDetails.has(failure.code)||failure.code==='rclone_path_missing'?failure.code:'cli_failed',failure.status??502);
  return {state:'readable'};
 }
 async function testOpenWrt(definition,uid,signal,validate){
  const result=await workspace({uid,signal,deadlineAt:Date.now()+30000},ctx=>openwrt.test(definition,ctx));
  checkSignal(signal);await validate();return result;
 }
 async function previewOpenWrtRestore(uid,id,body,requestSignal){
  keys(body,['expectedRevision'],'invalid_task');
  const signal=operationSignal(requestSignal),deadlineAt=Date.now()+operationTimeout;
  const {task,generation:g,sourceGeneration}=await configuration(async()=>{await syncRclone();return store.resolveExecution(id,body.expectedRevision);});
  if(task.type!=='restore'||!isOpenWrt(g.targetSnapshot.type)||!sourceGeneration)fail('invalid_task');
  return lease(sourceGeneration,signal,false,()=>workspace({uid,signal,deadlineAt,generation:g},async ctx=>{
   const {validate,sources,destinations}=guardedInputs(ctx,sourceGeneration);
   compileExecutionPlan(g,{sourceGeneration});
   await validate();await readiness(sourceGeneration.targetSnapshot);
   ctx.restorePoint=async({point})=>{
    await configuration(()=>refreshAccess(sourceGeneration));
    const data=await destinations.read(sourceGeneration.targetSnapshot,point,{...ctx,generation:sourceGeneration});return data.handle.root;
   };
   const input=await sources.read(g.sourcesSnapshot,ctx),prepared=await openwrt.prepare(g.targetSnapshot,input.handle.root,ctx);
   checkSignal(signal);
   if((await store.resolveTask(id)).revision!==task.revision)fail('task_changed',409);
   for(const [key,value]of openWrtPreviews)if(value.expires<=Date.now())openWrtPreviews.delete(key);
   if(openWrtPreviews.size>=32)fail('operation_busy',409);
   const token=randomUUID(),expires=Date.now()+300000;
   openWrtPreviews.set(token,{uid,taskId:id,revision:task.revision,generationId:g.id,sourceGenerationId:sourceGeneration.id,prepared,expires});
   return {token,category:prepared.category,point:g.sourcesSnapshot[0].source.ext.point,sourceCount:prepared.sourceCount,targetCount:prepared.targetCount,host:g.targetSnapshot.ext.connection.host,expiresAt:new Date(expires).toISOString()};
  }));
 }
 const api={
  scheduling:()=>automation.status(),
  submit:(uid,id,body)=>automation.submit(uid,id,body),
  stopRun:(_uid,id,runId)=>automation.stop(id,runId),
  saveSchedule:(uid,id,body)=>configuration(()=>automation.saveSchedule(uid,id,body)),
  previewSchedule:(_uid,body)=>automation.previewSchedule(body.schedule),
  saveTaskSettings:(_uid,id,body)=>configuration(()=>store.saveTaskSettings(id,body)),
  settings:()=>store.settings(),saveSettings:(_uid,body)=>configuration(()=>store.saveSettings(body)),
  status:async()=>{await configuration(syncRclone);return {...await engine.status(),configurationInstance,busy:false,scheduling:automation.status(),capabilities:{personalImport}};},
  sources:()=>store.listSources(),processors:()=>store.listProcessors(),
  targets:()=>configuration(async()=>{
   const {remotes}=await syncRclone();
   return (await store.listTargets()).map(t=>remoteOf(t)?{...t,credentialConfigured:remotes.some(r=>r.name===remoteOf(t)&&r.ready)}:t);
  }),
  tasks:()=>configuration(async()=>{await syncRclone();return (await store.listTasks()).map(t=>({...t,nextRunAt:t.schedule?.enabled?nextOccurrence(t.schedule,Date.now()):null}));}),
  generations:id=>store.generations(id),runs:id=>store.listRuns(id),listShares:uid=>shares.list(uid),
  testRclone:(_uid,name,body,requestSignal)=>probe(async()=>{
   keys(body,['expectedRevision','path'],'invalid_rclone_config');if(!validRemoteName(name))fail('invalid_rclone_config');const path=rcloneTestPath(body.path);
   const signal=AbortSignal.any([lifetime.signal,...(requestSignal?[requestSignal]:[])]);checkSignal(signal);
   const current=await rcloneConfig.read();if(current.revision!==body.expectedRevision)fail('rclone_changed',409);
   const remote=current.remotes.find(r=>r.name===name);if(!remote)fail('rclone_remote_missing',409);if(!remote.ready)fail('rclone_not_ready',409);
   let failure;try{await engine.testRclone({remote:name,path,config:serializeRclone(selectRcloneClosure(current.sections,name)),signal});}catch(e){failure=e;}
   checkSignal(signal);if((await rcloneConfig.read()).revision!==body.expectedRevision)fail('rclone_changed',409);
   if(failure){const allowed=new Set(['cli_failed','cli_auth_failed','cli_permission_denied','cli_tls_failed','cli_timeout','rclone_path_missing','rclone_unavailable','storage_unavailable','operation_interrupted']);const code=allowed.has(failure.code)?failure.code:'cli_failed';fail(code,code==='operation_interrupted'?409:502);}
   return {state:'readable',remote:name,path,testedAt:new Date().toISOString()};
  }),
  rcloneRemotes:()=>configuration(remoteList),
  discoveryDefaults:()=>discoveryService().defaults(),discoveryCurrent:()=>discoveryService().current(),
  startDiscovery:(_uid,body)=>discoveryService().start(body),stopDiscovery:(_uid,body)=>discoveryService().stop(body),
  browseRclone:async(_uid,remote,body,requestSignal)=>{
   if(lifetime.signal.aborted)fail('operation_interrupted',409);if(browses.size>=2)fail('directory_browse_busy',429);
   const signal=AbortSignal.any([lifetime.signal,AbortSignal.timeout(30000),...(requestSignal?[requestSignal]:[])]);
   const check=()=>{if(signal.aborted)fail(signal.reason?.name==='TimeoutError'?'cli_timeout':'operation_interrupted',409);};
   const operation=Promise.resolve().then(async()=>{
    check();keys(body,['path','expectedRevision']);if(!validRemoteName(remote))fail('invalid_target');const path=remoteDirectoryPath(body.path);
    return rcloneConfig.withBrowseSnapshot(remote,body.expectedRevision,async({revision,configPath,type,browsePolicy})=>{
     check();const directories=await engine.browseRclone({remote,path,type,configPath,signal,browsePolicy});check();return {remote,path,revision,directories};
    });
   });
   browses.add(operation);try{return await operation;}finally{browses.delete(operation);}
  },
  personalRclone:uid=>personalImport?rcloneSources.discover(uid):Promise.resolve({sources:[],available:false}),
  previewRclone:(uid,body)=>configuration(async()=>{keys(body,['config','source'],'invalid_rclone_config');await syncRclone();if(body.source!==undefined){if(body.config!==undefined)fail('invalid_rclone_source');const source=await rcloneSources.prepare(uid,body.source);try{return {...await rcloneConfig.preview(source.config),sourceToken:source.token,sourceLabel:source.label};}catch(e){rcloneSources.forget(source.token);throw e;}}return rcloneConfig.preview(body.config);}),
  importRclone:(uid,body)=>editRemote(async()=>{await syncRclone();if(body.sourceToken!==undefined){keys(body,['sourceToken','names','replace','expectedRevision'],'invalid_rclone_config');const {sourceToken,...rest}=body;await rcloneConfig.importConfig({...rest,config:await rcloneSources.resolve(uid,sourceToken)});rcloneSources.forget(sourceToken);}else await rcloneConfig.importConfig(body);return remoteList();}),
  saveRclone:(_uid,name,body)=>editRemote(async()=>{await syncRclone();await rcloneConfig.saveRemote(name,body);return remoteList();}),
  deleteRclone:(_uid,name,body)=>editRemote(async()=>{keys(body,['expectedRevision'],'invalid_rclone_config');await syncRclone();if((await store.listTargets()).some(t=>t.ext.location?.remote===name))fail('rclone_in_use',409);await rcloneConfig.deleteRemote(name,body.expectedRevision);return remoteList();}),
  createSource:(uid,body)=>configuration(()=>saveSource(uid,body)),
  testSource:(uid,id,body,requestSignal)=>probe(async()=>{
   keys(body,['expectedRevision'],'invalid_source');const source=await store.resolveSource(id);
   if(source.revision!==body.expectedRevision)fail('source_changed',409);if(!isOpenWrt(source.type))fail('invalid_source');
   return testOpenWrt(source,uid,operationSignal(requestSignal),async()=>{if((await store.resolveSource(id)).revision!==body.expectedRevision)fail('source_changed',409);});
  }),
  updateSource:(uid,id,body)=>configuration(()=>saveSource(uid,body,id)),
  deleteSource:(_uid,id,body)=>configuration(()=>store.deleteSource(id,body.expectedRevision)),
  createProcessor:(_uid,body)=>configuration(()=>store.createProcessor(body)),
  updateProcessor:(_uid,id,body)=>configuration(()=>store.updateProcessor(id,body)),
  deleteProcessor:(_uid,id,body)=>configuration(()=>store.deleteProcessor(id,body.expectedRevision)),
  createTarget:(uid,body)=>configuration(()=>saveTarget(uid,body)),
  updateTarget:(uid,id,body)=>configuration(()=>saveTarget(uid,body,id)),
  testTarget:(...args)=>probe(()=>testTarget(...args)),
  previewOpenWrtRestore,
  deleteTarget:(_uid,id,body)=>configuration(()=>store.deleteTarget(id,body.expectedRevision)),
  createTask:(uid,body)=>configuration(()=>saveTask(uid,body)),
  updateTask:(uid,id,body)=>configuration(()=>saveTask(uid,body,id)),
  deleteTask:(_uid,id,body)=>configuration(async()=>{const result=await store.deleteTask(id,body.expectedRevision);await automation.refresh();return result;}),
  deleteRun:(_uid,id,runId,body)=>configuration(()=>store.deleteRun(id,runId,body.expectedRevision)),
  readDownload:executionTargets.readDownload,
  previewExecution:(uid,id,body)=>configuration(async()=>{
   keys(body,['expectedRevision','generationId','forceFull'],'invalid_task');if(body.forceFull!==undefined&&typeof body.forceFull!=='boolean')fail('invalid_task');await syncRclone();const task=await store.resolveTask(id);
   if(task.revision!==body.expectedRevision)fail('task_changed',409);
   const g=await store.resolveGeneration(id,body.generationId??task.generationId);
   let sourceGeneration;const point=g.sourcesSnapshot[0]?.source;
   if(point?.type==='duplicity-point')sourceGeneration=await store.resolveGeneration(point.ext.sourceTaskId,point.ext.generationId);
   for(const {source} of g.sourcesSnapshot)await grant(uid,sourceLocation(source),'read');await grant(uid,targetLocation(g.targetSnapshot),'write');
   return compileExecutionPlan(g,{forceFull:body.forceFull===true,sourceGeneration});
  }),
  points(uid,id,body,signal){
   keys(body,['expectedRevision','generationId'],'invalid_task');
   return direct(uid,id,body,'points',signal,async(_task,target,ctx)=>({generationId:ctx.generation.id,points:await targets.list(target,ctx)}));
  },
  previewRetention(uid,id,body,signal){
   keys(body,['expectedRevision','generationId','retention'],'invalid_retention');
   return direct(uid,id,body,'points',signal,async(task,target,ctx)=>{
    const plan=await targets.preview(target,body.retention,ctx);
    for(const [key,p]of previews)if(p.expires<=Date.now())previews.delete(key);
    if(previews.size>=32)previews.delete(previews.keys().next().value);
    const token=randomUUID(),generationId=ctx.generation.id;
    previews.set(token,{uid,taskId:id,revision:task.revision,generationId,plan,expires:Date.now()+300000});
    const {frame,...view}=plan;
    return {token,generationId,...structuredClone(view)};
   });
  },
  cleanRetention(uid,id,body,signal){
   keys(body,['expectedRevision','token'],'invalid_retention');
   const preview=previews.get(body.token);
   if(!preview||preview.uid!==uid||preview.taskId!==id||preview.expires<=Date.now()||preview.revision!==body.expectedRevision)fail('retention_changed',409);
   previews.delete(body.token);
   return direct(uid,id,{...body,generationId:preview.generationId},'clean',signal,(_task,target,ctx)=>targets.clean(target,preview.plan,ctx));
  }
 };
 return {
  api,configurationInstance,configuration,snapshot,targets,
  async init(){await store.init();await syncRclone();await automation.init();},
  async stop(){lifetime.abort();openWrtPreviews.clear();await Promise.all([automation.close(),discovery?.close(),openwrt.close()]);await serial;},
  async dispose(){
   rcloneSources.close();
   try{await executionTargets.close();await targets.close();}finally{try{await rcloneConfig.close();}finally{await store.close();}}
  }
 };
}

export function createWorkflow(options){
 const {store,engine,shares,tempDir,storeFactory=createStore,rcloneFactory=createRcloneConfig,
  rcloneSources=createRcloneSources({shares}),clock}=options;
 const {stateDir}=store,pending=new Set();
 const manager=activeStore=>rcloneFactory({directory:stateDir,obscure:value=>engine.obscure(value),beforeWrite:sections=>activeStore.validateRcloneSnapshots(sections)});
 let live=runtime({...options,rcloneSources,rcloneConfig:options.rcloneConfig??manager(store)}),initializing,closing;
 async function shutdown(){
  const old=live;if(!old)return;
  live=undefined;
  try{await old.stop();}finally{await Promise.allSettled([...pending]);await old.dispose();}
 }
 async function activate(){
  const replacementStore=storeFactory({stateDir});
  const replacement=runtime({...options,lanDiscovery:undefined,rcloneSources,store:replacementStore,rcloneConfig:manager(replacementStore)});
  try{await replacement.init();live=replacement;}
  catch(error){await replacement.stop();await replacement.dispose();throw error;}
 }
 const restore=createConfigRestore({stateDir,current:()=>live,shutdown,activate,clock});
 const init=()=>initializing??=(async()=>{
  if(within(stateDir,tempDir)||within(tempDir,stateDir))fail('storage_unavailable',503);
  await recoverConfiguration(stateDir);
  await prepareTemp(tempDir);
  await live.init();
 })();
 async function call(name,args,instance){
  if(closing)interrupted();await init();if(closing)interrupted();
  if(name==='configImportStatus')return restore.configImportStatus(...args);
  if(name==='applyConfig')return restore.applyConfig(...args,instance);
  if(restore.busy){
   if(name==='status')return {busy:true,maintenance:true,scheduling:{available:false,state:'paused'}};
   fail('maintenance_active',409);
  }
  if(restore.unavailable||!live)fail('storage_unavailable',503);
  // Pin the runtime after initialization and body parsing. Its admission
  // and mutation gate checks its lifetime again after waiting. Shutdown
  // drains this runtime's pending operations before a replacement can open.
  if(instance!==undefined&&instance!==live.configurationInstance)fail('configuration_instance_changed',409);
  const api=name==='uploadConfig'||name==='previewConfig'?restore:live.api;
  const promise=Promise.resolve().then(()=>api[name](...args));
  pending.add(promise);
  try{return await promise;}finally{pending.delete(promise);}
 }
 function close(){
  return closing??=(async()=>{
   await initializing?.catch(()=>{});
   try{await restore.close();await shutdown();}finally{await engine.stop();}
  })();
 }
 const methods=[...Object.keys(live.api),'uploadConfig','previewConfig','applyConfig','configImportStatus'];
 const bind=instance=>Object.fromEntries(methods.map(name=>[name,(...args)=>call(name,args,instance)]));
 // Direct calls are trusted service operations. HTTP requests use only a
 // bound facade, except for the bootstrap and maintenance status endpoints.
 function forInstance(instance){
  if(typeof instance!=='string'||!instance)fail('configuration_instance_changed',409);
  return bind(instance);
 }
 return {init,close,forInstance,...bind()};
}
