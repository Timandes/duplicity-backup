import {collectionDigest} from './backup-retention.mjs';
import {parseRetention} from './backup-model.mjs';
import {nextOccurrence} from './backup-schedule.mjs';
import {createAutomation} from './backup-automation.mjs';
import fs from 'node:fs/promises';
import {join,relative,isAbsolute} from 'node:path';
import {randomUUID} from 'node:crypto';
import {fail,keys,relativePath,remoteDirectoryPath,parseTarget,optionalName,defaultTargetName} from './backup-model.mjs';
import {validRemoteName} from './backup-rclone-schema.mjs';
import {stageSource,publishRestore,openLocalRepository,openLocalTarget,preflightRestore} from './backup-files.mjs';
import {ensureSpace} from './backup-space.mjs';
import {createRcloneConfig,serializeRclone} from './backup-rclone.mjs';
import {createRcloneSources} from './backup-rclone-sources.mjs';
import {createLanDiscovery} from './backup-lan-discovery.mjs';
import {rcloneTestPath} from './backup-rclone-probe.mjs';
const within=(root,p)=>{const r=relative(root,p);return r===''||r!=='..'&&!r.startsWith('../')&&!isAbsolute(r);};
const safeDetails=new Set(['rclone_not_ready','rclone_remote_missing','invalid_rclone_config','storage_unavailable','cli_failed','cli_unavailable','cli_auth_failed','cli_tls_failed','cli_permission_denied','rclone_unavailable','invalid_collections','snapshot_not_allowed','authorization_required','authorization_unavailable','unsafe_path','target_exists','insufficient_space','operation_interrupted','platform_unsupported','filesystem_denied','publication_uncertain','nested_repository','cli_timeout','size_limit','retention_changed','invalid_retention']);
import {selectRcloneClosure} from './backup-rclone-dependencies.mjs';

export function createWorkflow({store,engine,shares,tempDir,rcloneConfig=createRcloneConfig({directory:store.stateDir,obscure:value=>engine.obscure(value),beforeWrite:sections=>store.validateRcloneSnapshots(sections)}),rcloneSources=createRcloneSources({shares}),fileOps={stageSource,publishRestore,openLocalRepository,openLocalTarget,preflightRestore},operationTimeout=6*60*60*1000,personalImport=true,lanDiscovery,lanNetwork}){
 let discovery=lanDiscovery;const discoveryService=()=>{if(closed)fail('operation_interrupted',409);return discovery??=createLanDiscovery(lanNetwork);};
 const deadlines=new WeakMap(),previews=new Map();const leases=new Set(),operations=new Set(),browses=new Set();let busy=false,closed=false;const lifetime=new AbortController();let active;
 async function exclusive(fn){if(closed)fail('operation_interrupted',409);if(busy)fail('operation_busy',409);busy=true;try{active=Promise.resolve().then(fn);return await active;}finally{active=null;busy=false;}}
 function tracked(fn){if(closed)fail('operation_interrupted',409);const p=Promise.resolve().then(fn);operations.add(p);p.finally(()=>operations.delete(p)).catch(()=>{});return p;}
 const operationSignal=request=>AbortSignal.any([lifetime.signal,...(request?[request]:[]),AbortSignal.timeout(operationTimeout)]);
 const checkSignal=signal=>{if(signal.aborted)fail('operation_interrupted',409);};
 const task=async(id,expected)=>{const t=(await store.listTasks()).find(t=>t.id===id);if(!t)fail('task_not_found',404);if(t.revision!==expected)fail('task_changed',409);return t;};
 const authorize=(uid,signal)=>(path,access)=>{if(signal?.aborted)fail('operation_interrupted',409);return shares.authorize(uid,path,access);};
 async function checkTarget(uid,target,access='write'){if(target.kind==='local')return shares.resolve(uid,target.shareId,access);}
 let syncing;
 function syncRclone(){if(syncing)return syncing;syncing=(async()=>{
  const legacy=await store.legacyRcloneTargets();if(legacy.length)await store.migrateRcloneTargets(await rcloneConfig.migrate(legacy));
  const current=await rcloneConfig.read(),configs=new Map();
  const ready={revision:current.revision,configPath:current.configPath,remotes:current.remotes};for(const remote of ready.remotes.filter(r=>r.ready))configs.set(remote.name,serializeRclone(selectRcloneClosure(current.sections,remote.name)));
  await store.syncRcloneTargets(configs,{sections:current.sections});return ready;
 })().finally(()=>{syncing=null;});return syncing;}
 async function namedTarget(uid,body,old){
  if(body.kind==='rclone'){if(body.config!==undefined)fail('invalid_target');body={...body,config:(await rcloneConfig.selected(body.remote)).config};}
  const parsed=parseTarget(body,old),grant=await checkTarget(uid,parsed);return {...body,name:optionalName(body.name)||defaultTargetName(parsed,grant?.label)};
 }
 async function namedTask(uid,body){if(body.type==='restore'){await shares.resolve(uid,body.config?.shareId,'write');return {...body,name:optionalName(body.name)||'恢复到'+body.config.destination};}const grant=await shares.resolve(uid,body.shareId,'read');return {...body,name:optionalName(body.name,{code:'invalid_task'})||('备份'+grant.label).slice(0,260)};}
 async function remoteList(){
  const current=await syncRclone(),targets=await store.listTargets(),nodes=new Map(current.remotes.map(remote=>[remote.name,remote])),reachable=new Map();
  for(const t of targets.filter(t=>t.kind==='rclone')){
   const visited=new Set(),todo=[t.remote];while(todo.length){const name=todo.pop();if(visited.has(name))continue;visited.add(name);for(const ref of nodes.get(name)?.dependencies??[])todo.push(ref.name);}
   reachable.set(t.id,visited);
  }
  return {...current,remotes:current.remotes.map(r=>({...r,targets:targets.filter(t=>reachable.get(t.id)?.has(r.name)).map(t=>({id:t.id,name:t.name,taskCount:t.taskCount,via:t.remote,direct:t.remote===r.name}))}))};
 }

 async function run(g,args){return engine.run({...args,deadlineAt:deadlines.get(args.signal),generation:g,...(g.target.kind==='rclone'?{rcloneConfigPath:await rcloneConfig.runtimePath(g.target)}:{})});}
 async function privateTemp(){const made=await fs.mkdir(tempDir,{recursive:true,mode:0o700});if(made)await fs.chmod(tempDir,0o700);const st=await fs.lstat(tempDir);if(!st.isDirectory()||st.uid!==process.getuid()||(st.mode&0o777)!==0o700)fail('storage_unavailable',503);const p=await fs.mkdtemp(join(tempDir,'operation-'));await fs.chmod(p,0o700);return p;}
 function remoteRepository(g){
  const suffix='tasks/'+g.taskId+'/generations/'+g.id,target=g.target;
  if(target.kind==='rclone')return 'rclone://'+target.remote+':/'+[target.path,suffix].filter(Boolean).join('/');
  let url=target.url;if(target.credentials?.username){const u=new URL(url);u.username=target.credentials.username;url=u.toString().replace(/\/$/,'');}return url.replace(/\/$/,'')+'/'+suffix;
 }
 async function repository(uid,g,signal,create){
  if(g.target.kind!=='local')return {url:remoteRepository(g),close:async()=>{}};
  const grant=await shares.resolve(uid,g.target.shareId,create?'write':'read');
  const pinned=await fileOps.openLocalRepository(grant.path,g.target.path,g.taskId,g.id,authorize(uid,signal),{create});
  return {url:'file:///proc/self/fd/4',fd:pinned.fd,path:pinned.path,close:pinned.close};
 }
 async function validateRepository(uid,g,repo,signal,write=false){
  checkSignal(signal);if(g.target.kind!=='local')return;
  const access=write?'write':'read',grant=await shares.resolve(uid,g.target.shareId,access);
  const actual=await fs.readlink('/proc/self/fd/'+repo.fd),expected=join(grant.path,g.target.path,'tasks',g.taskId,'generations',g.id);
  if(actual!==expected)fail('unsafe_path');await authorize(uid,signal)(actual,access);
  if(write===true){const source=await shares.resolve(uid,g.shareId,'read'),sourcePath=join(source.path,g.source);if(within(sourcePath,actual)||within(actual,sourcePath))fail('nested_repository',409);}
 }
 async function perform(uid,id,body,kind,operation,requestSignal,context){
  return tracked(async()=>{
   await syncRclone();
   const t=context?.task??await task(id,body.expectedRevision),g=context?.generation??await store.resolveGeneration(id,body.generationId??t.generationId);
   if(kind==='backup'&&g.target.kind==='rclone')await rcloneConfig.selected(g.target.remote);
   const lease=g.taskId+':'+g.id;if(leases.has(lease))fail('operation_busy',409);leases.add(lease);
   const signal=context?AbortSignal.any([lifetime.signal,...(requestSignal?[requestSignal]:[])]):operationSignal(requestSignal);if(context)deadlines.set(signal,Date.parse(context.run.deadlineAt));const run=context?.run??{id:randomUUID(),taskId:id,generationId:g.id,kind,state:'running',startedAt:new Date().toISOString()};
   await store.saveRun(run);let stage,repo;
   try{
    checkSignal(signal);const status=await engine.status();if(status.duplicity.state!=='ready')fail('cli_unavailable',503);if(g.target.kind==='rclone'&&status.rclone.state!=='ready')fail('rclone_unavailable',503);
    if(kind==='backup'&&g.target.kind==='rclone')await rcloneConfig.selected(g.target.remote);
    if(kind==='backup'){
     const sourceGrant=await shares.resolve(uid,g.shareId,'read');await checkTarget(uid,g.target);
     if(g.target.kind==='local'){
      const targetGrant=await shares.resolve(uid,g.target.shareId,'write'),sourcePath=join(sourceGrant.path,g.source),targetPath=join(targetGrant.path,g.target.path);
      if(within(sourcePath,targetPath)||within(targetPath,sourcePath))fail('nested_repository',409);
     }
    }
    stage=await privateTemp();repo=await repository(uid,g,signal,kind==='backup');await ensureSpace(stage);
    const result=await operation({t,g,signal,stage,repo});if(!context){run.state='succeeded';run.finishedAt=new Date().toISOString();await store.saveRun(run);}return result;
   }catch(e){const detail=safeDetails.has(e.code)?e.code:'cli_failed';if(!context){run.state=e.code==='operation_interrupted'?'interrupted':'failed';run.detail=detail;run.finishedAt=new Date().toISOString();await store.saveRun(run);}throw Object.assign(new Error(detail),{code:detail,status:e.status??502});}
   finally{try{await repo?.close();if(stage)await fs.rm(stage,{recursive:true,force:true});}finally{leases.delete(lease);}}
  });
 }
 const automation=createAutomation({store,execute:async(uid,t,g,run,signal)=>{
  const context={task:t,generation:g,run},body={expectedRevision:t.revision};
  if(t.type==='backup')return api.backup(uid,t.id,{...body,forceFull:run.forceFull},signal,context);
  return api.restore(uid,t.id,{...body,...t.config},signal,context);
 }});
 const api={
  init:async()=>{await store.init();await syncRclone();await automation.init();},
  scheduling:async()=>{await automation.init();return automation.status();},
  submit:async(uid,id,body)=>{await syncRclone();return automation.submit(uid,id,body);},
  stopRun:(_uid,id,runId)=>automation.stop(id,runId),
  saveSchedule:async(uid,id,body)=>automation.saveSchedule(uid,id,body),
  previewSchedule:(_uid,body)=>automation.previewSchedule(body.schedule),
  saveTaskSettings:(_uid,id,body)=>store.saveTaskSettings(id,body),
  settings:()=>store.settings(),saveSettings:(_uid,body)=>store.saveSettings(body),
  status:async()=>{await automation.init();await syncRclone();return {...await engine.status(),busy:false,scheduling:automation.status(),capabilities:{personalImport}};},
  targets:async()=>{const remotes=await syncRclone();return (await store.listTargets()).map(t=>t.kind==='rclone'?{...t,credentialConfigured:remotes.remotes.some(r=>r.name===t.remote&&r.ready)}:t);},
  tasks:async()=>{await syncRclone();return (await store.listTasks()).map(t=>({...t,nextRunAt:t.schedule?.enabled?nextOccurrence(t.schedule,Date.now()):null}));},generations:id=>store.generations(id),runs:id=>store.listRuns(id),listShares:uid=>shares.list(uid),
  testRclone:(_uid,name,body,requestSignal)=>exclusive(async()=>{
   keys(body,['expectedRevision','path'],'invalid_rclone_config');if(!validRemoteName(name))fail('invalid_rclone_config');const path=rcloneTestPath(body.path);
   const signal=AbortSignal.any([lifetime.signal,...(requestSignal?[requestSignal]:[])]);checkSignal(signal);
   const current=await rcloneConfig.read();if(current.revision!==body.expectedRevision)fail('rclone_changed',409);
   const remote=current.remotes.find(r=>r.name===name);if(!remote)fail('rclone_remote_missing',409);if(!remote.ready)fail('rclone_not_ready',409);
   let failure;try{await engine.testRclone({remote:name,path,config:serializeRclone(selectRcloneClosure(current.sections,name)),signal});}catch(e){failure=e;}
   checkSignal(signal);if((await rcloneConfig.read()).revision!==body.expectedRevision)fail('rclone_changed',409);
   if(failure){const allowed=new Set(['cli_failed','cli_auth_failed','cli_permission_denied','cli_tls_failed','cli_timeout','rclone_path_missing','rclone_unavailable','storage_unavailable','operation_interrupted']);const code=allowed.has(failure.code)?failure.code:'cli_failed';fail(code,code==='operation_interrupted'?409:502);}
   return {state:'readable',remote:name,path,testedAt:new Date().toISOString()};
  }),
  rcloneRemotes:remoteList,
  discoveryDefaults:()=>discoveryService().defaults(),discoveryCurrent:()=>discoveryService().current(),
  startDiscovery:(_uid,body)=>discoveryService().start(body),stopDiscovery:(_uid,body)=>discoveryService().stop(body),
  browseRclone:async(_uid,remote,body,requestSignal)=>{
   if(closed)fail('operation_interrupted',409);if(browses.size>=2)fail('directory_browse_busy',429);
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
  previewRclone:(uid,body)=>exclusive(async()=>{keys(body,['config','source'],'invalid_rclone_config');await syncRclone();if(body.source!==undefined){if(body.config!==undefined)fail('invalid_rclone_source');const source=await rcloneSources.prepare(uid,body.source);try{return {...await rcloneConfig.preview(source.config),sourceToken:source.token,sourceLabel:source.label};}catch(e){rcloneSources.forget(source.token);throw e;}}return rcloneConfig.preview(body.config);}),
  importRclone:(uid,body)=>exclusive(async()=>{if(operations.size)fail('operation_busy',409);await syncRclone();if(body.sourceToken!==undefined){keys(body,['sourceToken','names','replace','expectedRevision'],'invalid_rclone_config');const {sourceToken,...rest}=body;await rcloneConfig.importConfig({...rest,config:await rcloneSources.resolve(uid,sourceToken)});rcloneSources.forget(sourceToken);}else await rcloneConfig.importConfig(body);return remoteList();}),
  saveRclone:(_uid,name,body)=>exclusive(async()=>{if(operations.size)fail('operation_busy',409);await syncRclone();await rcloneConfig.saveRemote(name,body);return remoteList();}),
  deleteRclone:(_uid,name,body)=>exclusive(async()=>{if(operations.size)fail('operation_busy',409);keys(body,['expectedRevision'],'invalid_rclone_config');await syncRclone();if((await store.listTargets()).some(t=>t.kind==='rclone'&&t.remote===name))fail('rclone_in_use',409);await rcloneConfig.deleteRemote(name,body.expectedRevision);return remoteList();}),
  createTarget:(uid,body)=>exclusive(async()=>{await syncRclone();return store.createTarget(await namedTarget(uid,body),{rcloneManaged:body.kind==='rclone'});}),
  updateTarget:(uid,id,body)=>exclusive(async()=>{await syncRclone();return store.updateTarget(id,await namedTarget(uid,body,await store.resolveTarget(id)),{rcloneManaged:body.kind==='rclone'});}),
  testTarget:(uid,id,body,requestSignal)=>exclusive(async()=>{
   const signal=operationSignal(requestSignal);checkSignal(signal);
   await syncRclone();keys(body,['expectedRevision'],'invalid_target');const target=await store.resolveTarget(id);if(target.revision!==body.expectedRevision)fail('target_changed',409);
   if(target.kind==='rclone')await rcloneConfig.selected(target.remote);
   const status=await engine.status();if(status.duplicity.state!=='ready')fail('cli_unavailable',503);if(target.kind==='rclone'&&status.rclone.state!=='ready')fail('rclone_unavailable',503);
   let local;try{
    let repository;
    if(target.kind==='local'){const grant=await shares.resolve(uid,target.shareId,'read');local=await openLocalTarget(grant.path,target.path,authorize(uid,signal));repository='file:///proc/self/fd/4';}
    else repository=target.kind==='rclone'?'rclone://'+target.remote+':/'+target.path:target.url;
    if(target.credentials?.username){const url=new URL(repository);url.username=target.credentials.username;repository=url.toString();}
    await run({id:'connection-'+target.id,target,options:{encryption:false}},{operation:'points',repository,repositoryFd:local?.fd,signal});return {state:'readable'};
   }finally{await local?.close();}
  }),
  deleteTarget:(uid,id,body)=>exclusive(()=>store.deleteTarget(id,body.expectedRevision)),
  createTask:(uid,body)=>exclusive(async()=>{await syncRclone();return store.createTask(await namedTask(uid,body));}),
  updateTask:(uid,id,body)=>exclusive(async()=>{await syncRclone();return store.updateTask(id,await namedTask(uid,body));}),
  deleteTask:(uid,id,body)=>exclusive(()=>store.deleteTask(id,body.expectedRevision)),
  deleteRun:(uid,id,runId,body)=>exclusive(()=>store.deleteRun(id,runId,body.expectedRevision)),
  backup(uid,id,body,requestSignal,context){keys(body,['expectedRevision','forceFull'],'invalid_task');return perform(uid,id,body,'backup',async({t,g,signal,stage,repo})=>{
   const grant=await shares.resolve(uid,g.shareId,'read'),source=await fileOps.stageSource(grant.path,g.source,stage,authorize(uid,signal),{signal});
   await authorize(uid,signal)(join(grant.path,g.source),'read');await validateRepository(uid,g,repo,signal,true);
   const before=t.retention?.mode!=='all'&&context?await run(g,{operation:'points',repository:repo.url,repositoryFd:repo.fd,signal}):[];
   await run(g,{operation:'backup',repository:repo.url,repositoryFd:repo.fd,source:source.sourcePath,forceFull:body.forceFull===true,signal,monitorPaths:repo.fd!==undefined?['/proc/self/fd/'+repo.fd]:[]});
   if(!context||!t.retention||t.retention.mode==='all')return {completed:true};
   const points=await run(g,{operation:'points',repository:repo.url,repositoryFd:repo.fd,signal});if(!points.some(p=>!before.some(old=>old.id===p.id)))fail('invalid_collections',502);
   context.run.backupSucceededAt=new Date().toISOString();await store.saveRun(context.run);
   try{const budget=AbortSignal.any([signal,AbortSignal.timeout(300000)]);deadlines.set(budget,Math.min(deadlines.get(signal)??Infinity,Date.now()+300000));const plan=await run(g,{operation:'retention-preview',retention:t.retention,repository:repo.url,repositoryFd:repo.fd,signal:budget});
    if(plan.chains.length)await run(g,{operation:'retention-clean',retention:t.retention,expectedRetention:collectionDigest(plan),repository:repo.url,repositoryFd:repo.fd,signal:budget});
    const after=await run(g,{operation:'points',repository:repo.url,repositoryFd:repo.fd,signal:budget}),deleted=new Set(plan.chains.flatMap(c=>c.points));
    if(collectionDigest(after.map(p=>p.id).sort())!==collectionDigest(plan.points.filter(p=>!deleted.has(p)).sort()))fail('publication_uncertain');
    return {completed:true,retention:{state:'succeeded',deleted:deleted.size}};
   }catch{return {completed:true,retention:{state:'warning',detail:'retention_uncertain'}};}
  },requestSignal,context);},
  points(uid,id,body,requestSignal,context){keys(body,['expectedRevision','generationId'],'invalid_task');return perform(uid,id,body,'points',async({g,signal,repo})=>{await validateRepository(uid,g,repo,signal);return {generationId:g.id,points:await run(g,{operation:'points',repository:repo.url,repositoryFd:repo.fd,signal})};},requestSignal,context);},
  restore(uid,id,body,requestSignal,context){keys(body,['expectedRevision','generationId','point','shareId','destination','sourceTaskId'],'invalid_task');relativePath(body.destination,{empty:false});return perform(uid,id,body,'restore',async({g,signal,stage,repo})=>{
   const grant=await shares.resolve(uid,body.shareId,'write');await fileOps.preflightRestore(grant.path,body.destination,authorize(uid,signal));await validateRepository(uid,g,repo,signal);
   const points=await run(g,{operation:'points',repository:repo.url,repositoryFd:repo.fd,signal});if(!points.some(p=>p.id===body.point))fail('snapshot_not_allowed',409);
   await validateRepository(uid,g,repo,signal);checkSignal(signal);const destination=join(stage,'restored');await run(g,{operation:'restore',repository:repo.url,repositoryFd:repo.fd,destination,time:body.point,signal});
   const auth=(path,access)=>within(stage,path)&&access==='read'?Promise.resolve(true):authorize(uid,signal)(path,access);
   checkSignal(signal);return fileOps.publishRestore(grant.path,body.destination,destination,auth,{signal});
  },requestSignal,context);},
  previewRetention(uid,id,body,requestSignal){keys(body,['expectedRevision','generationId','retention'],'invalid_retention');const policy=parseRetention(body.retention);return perform(uid,id,body,'points',async({t,g,signal,repo})=>{
   await validateRepository(uid,g,repo,signal);const points=await run(g,{operation:'points',repository:repo.url,repositoryFd:repo.fd,signal});
   const plan=policy.mode==='all'?{version:1,chains:[],points:points.map(p=>p.id).sort()}:await run(g,{operation:'retention-preview',retention:policy,repository:repo.url,repositoryFd:repo.fd,signal});
   if(collectionDigest([...plan.points].sort())!==collectionDigest(points.map(p=>p.id).sort()))fail('retention_changed',409);
   for(const [k,v]of previews)if(v.expires<Date.now())previews.delete(k);if(previews.size>=32)previews.delete(previews.keys().next().value);
   const token=randomUUID();previews.set(token,{uid,taskId:id,revision:t.revision,generationId:g.id,target:collectionDigest(g.target),policy,plan,expires:Date.now()+300000});
   return {token,generationId:g.id,retention:policy,chains:plan.chains,points,deleteCount:plan.chains.reduce((n,c)=>n+c.points.length,0)};
  },requestSignal);},
  cleanRetention(uid,id,body,requestSignal){keys(body,['expectedRevision','token'],'invalid_retention');const preview=previews.get(body.token);if(!preview||preview.uid!==uid||preview.taskId!==id||preview.expires<Date.now()||preview.revision!==body.expectedRevision)fail('retention_changed',409);
   return perform(uid,id,{...body,generationId:preview.generationId},'clean',async({g,signal,repo})=>{
    if(collectionDigest(g.target)!==preview.target)fail('retention_changed',409);await validateRepository(uid,g,repo,signal,'repository');
    const plan=preview.policy.mode==='all'?preview.plan:await run(g,{operation:'retention-preview',retention:preview.policy,repository:repo.url,repositoryFd:repo.fd,signal});
    if(collectionDigest(plan)!==collectionDigest(preview.plan))fail('retention_changed',409);previews.delete(body.token);
    if(!plan.chains.length)return {deleted:0};
    await run(g,{operation:'retention-clean',retention:preview.policy,expectedRetention:collectionDigest(plan),repository:repo.url,repositoryFd:repo.fd,signal});
    const after=await run(g,{operation:'points',repository:repo.url,repositoryFd:repo.fd,signal}),deleted=new Set(plan.chains.flatMap(c=>c.points)),expected=plan.points.filter(p=>!deleted.has(p)).sort();
    if(collectionDigest(after.map(p=>p.id).sort())!==collectionDigest(expected))fail('publication_uncertain',409);return {deleted:deleted.size};
   },requestSignal);
  },
  async close(){if(closed)return;closed=true;lifetime.abort();await discovery?.close();await automation.close();await engine.stop();await Promise.allSettled([...operations,...browses]);await active?.catch(()=>{});await syncing?.catch(()=>{});rcloneSources.close();await rcloneConfig.close();await store.close();},
 };
 return api;
}
