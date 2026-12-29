import fs from 'node:fs/promises';
import {join,relative,isAbsolute} from 'node:path';
import {randomUUID} from 'node:crypto';
import {fail,keys,relativePath,parseTarget,optionalName,defaultTargetName} from './backup-model.mjs';
import {stageSource,publishRestore,openLocalRepository,openLocalTarget,preflightRestore} from './backup-files.mjs';
import {ensureSpace} from './backup-space.mjs';
import {createRcloneConfig,serializeRclone} from './backup-rclone.mjs';
import {createRcloneSources} from './backup-rclone-sources.mjs';
const within=(root,p)=>{const r=relative(root,p);return r===''||r!=='..'&&!r.startsWith('../')&&!isAbsolute(r);};
const safeDetails=new Set(['rclone_not_ready','rclone_remote_missing','invalid_rclone_config','storage_unavailable','cli_failed','cli_unavailable','cli_auth_failed','cli_tls_failed','cli_permission_denied','rclone_unavailable','invalid_collections','snapshot_not_allowed','authorization_required','authorization_unavailable','unsafe_path','target_exists','insufficient_space','operation_interrupted','platform_unsupported','filesystem_denied','publication_uncertain','nested_repository','cli_timeout','size_limit']);
export function createWorkflow({store,engine,shares,tempDir,rcloneConfig=createRcloneConfig({directory:store.stateDir,obscure:value=>engine.obscure(value)}),rcloneSources=createRcloneSources({shares}),fileOps={stageSource,publishRestore,openLocalRepository,openLocalTarget,preflightRestore},operationTimeout=6*60*60*1000}){
 let busy=false,closed=false;const lifetime=new AbortController();let active;
 async function exclusive(fn){if(closed)fail('operation_interrupted',409);if(busy)fail('operation_busy',409);busy=true;try{active=Promise.resolve().then(fn);return await active;}finally{active=null;busy=false;}}
 const operationSignal=request=>AbortSignal.any([lifetime.signal,...(request?[request]:[]),AbortSignal.timeout(operationTimeout)]);
 const checkSignal=signal=>{if(signal.aborted)fail('operation_interrupted',409);};
 const task=async(id,expected)=>{const t=(await store.listTasks()).find(t=>t.id===id);if(!t)fail('task_not_found',404);if(t.revision!==expected)fail('task_changed',409);return t;};
 const authorize=(uid,signal)=>(path,access)=>{if(signal?.aborted)fail('operation_interrupted',409);return shares.authorize(uid,path,access);};
 async function checkTarget(uid,target,access='write'){if(target.kind==='local')return shares.resolve(uid,target.shareId,access);}
 let syncing;
 function syncRclone(){if(syncing)return syncing;syncing=(async()=>{
  const legacy=await store.legacyRcloneTargets();if(legacy.length)await store.migrateRcloneTargets(await rcloneConfig.migrate(legacy));
  const current=await rcloneConfig.read(),configs=new Map();
  const ready={revision:current.revision,configPath:current.configPath,remotes:current.remotes};for(const remote of ready.remotes.filter(r=>r.ready))configs.set(remote.name,serializeRclone(new Map([[remote.name,current.sections.get(remote.name)]])));
  await store.syncRcloneTargets(configs);return ready;
 })().finally(()=>{syncing=null;});return syncing;}
 async function namedTarget(uid,body,old){
  if(body.kind==='rclone'){if(body.config!==undefined)fail('invalid_target');body={...body,config:(await rcloneConfig.selected(body.remote)).config};}
  const parsed=parseTarget(body,old),grant=await checkTarget(uid,parsed);return {...body,name:optionalName(body.name)||defaultTargetName(parsed,grant?.label)};
 }
 async function namedTask(uid,body){const grant=await shares.resolve(uid,body.shareId,'read');return {...body,name:optionalName(body.name,{code:'invalid_task'})||('备份'+grant.label).slice(0,260)};}
 async function remoteList(){const current=await syncRclone(),targets=await store.listTargets();return {...current,remotes:current.remotes.map(r=>({...r,targets:targets.filter(t=>t.kind==='rclone'&&t.remote===r.name).map(t=>({id:t.id,name:t.name,taskCount:t.taskCount}))}))};}
 async function run(g,args){return engine.run({...args,generation:g,...(g.target.kind==='rclone'?{rcloneConfigPath:await rcloneConfig.runtimePath(g.target)}:{})});}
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
  if(write){const source=await shares.resolve(uid,g.shareId,'read'),sourcePath=join(source.path,g.source);if(within(sourcePath,actual)||within(actual,sourcePath))fail('nested_repository',409);}
 }
 async function perform(uid,id,body,kind,operation,requestSignal){
  return exclusive(async()=>{
   await syncRclone();
   const t=await task(id,body.expectedRevision),g=await store.resolveGeneration(id,body.generationId??t.generationId);
   const signal=operationSignal(requestSignal),run={id:randomUUID(),taskId:id,generationId:g.id,kind,state:'running',startedAt:new Date().toISOString()};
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
    const result=await operation({t,g,signal,stage,repo});run.state='succeeded';run.finishedAt=new Date().toISOString();await store.saveRun(run);return result;
   }catch(e){run.state=e.code==='operation_interrupted'?'interrupted':'failed';run.detail=safeDetails.has(e.code)?e.code:'cli_failed';run.finishedAt=new Date().toISOString();await store.saveRun(run);throw Object.assign(new Error(run.detail),{code:run.detail,status:e.status??502});}
   finally{await repo?.close();if(stage)await fs.rm(stage,{recursive:true,force:true});}
  });
 }
 const api={
  status:async()=>{await syncRclone();return {...await engine.status(),busy,scheduling:{available:false}};},
  targets:async()=>{const remotes=await syncRclone();return (await store.listTargets()).map(t=>t.kind==='rclone'?{...t,credentialConfigured:remotes.remotes.some(r=>r.name===t.remote&&r.ready)}:t);},
  tasks:async()=>{await syncRclone();return store.listTasks();},generations:id=>store.generations(id),runs:id=>store.listRuns(id),listShares:uid=>shares.list(uid),
  rcloneRemotes:remoteList,
  personalRclone:uid=>rcloneSources.discover(uid),
  previewRclone:(uid,body)=>exclusive(async()=>{keys(body,['config','source'],'invalid_rclone_config');await syncRclone();if(body.source!==undefined){if(body.config!==undefined)fail('invalid_rclone_source');const source=await rcloneSources.prepare(uid,body.source);try{return {...await rcloneConfig.preview(source.config),sourceToken:source.token,sourceLabel:source.label};}catch(e){rcloneSources.forget(source.token);throw e;}}return rcloneConfig.preview(body.config);}),
  importRclone:(uid,body)=>exclusive(async()=>{await syncRclone();if(body.sourceToken!==undefined){keys(body,['sourceToken','names','replace','expectedRevision'],'invalid_rclone_config');const {sourceToken,...rest}=body;await rcloneConfig.importConfig({...rest,config:await rcloneSources.resolve(uid,sourceToken)});rcloneSources.forget(sourceToken);}else await rcloneConfig.importConfig(body);return remoteList();}),
  saveRclone:(_uid,name,body)=>exclusive(async()=>{await syncRclone();await rcloneConfig.saveRemote(name,body);return remoteList();}),
  deleteRclone:(_uid,name,body)=>exclusive(async()=>{keys(body,['expectedRevision'],'invalid_rclone_config');await syncRclone();if((await store.listTargets()).some(t=>t.kind==='rclone'&&t.remote===name))fail('rclone_in_use',409);await rcloneConfig.deleteRemote(name,body.expectedRevision);return remoteList();}),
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
  backup(uid,id,body,requestSignal){keys(body,['expectedRevision','forceFull'],'invalid_task');return perform(uid,id,body,'backup',async({g,signal,stage,repo})=>{
   const grant=await shares.resolve(uid,g.shareId,'read'),source=await fileOps.stageSource(grant.path,g.source,stage,authorize(uid,signal),{signal});
   await authorize(uid,signal)(join(grant.path,g.source),'read');await validateRepository(uid,g,repo,signal,true);
   await run(g,{operation:'backup',repository:repo.url,repositoryFd:repo.fd,source:source.sourcePath,forceFull:body.forceFull===true,signal,monitorPaths:repo.fd!==undefined?['/proc/self/fd/'+repo.fd]:[]});return {completed:true};
  },requestSignal);},
  points(uid,id,body,requestSignal){keys(body,['expectedRevision','generationId'],'invalid_task');return perform(uid,id,body,'points',async({g,signal,repo})=>{await validateRepository(uid,g,repo,signal);return {generationId:g.id,points:await run(g,{operation:'points',repository:repo.url,repositoryFd:repo.fd,signal})};},requestSignal);},
  restore(uid,id,body,requestSignal){keys(body,['expectedRevision','generationId','point','shareId','destination'],'invalid_task');relativePath(body.destination,{empty:false});return perform(uid,id,body,'restore',async({g,signal,stage,repo})=>{
   const grant=await shares.resolve(uid,body.shareId,'write');await fileOps.preflightRestore(grant.path,body.destination,authorize(uid,signal));await validateRepository(uid,g,repo,signal);
   const points=await run(g,{operation:'points',repository:repo.url,repositoryFd:repo.fd,signal});if(!points.some(p=>p.id===body.point))fail('snapshot_not_allowed',409);
   await validateRepository(uid,g,repo,signal);checkSignal(signal);const destination=join(stage,'restored');await run(g,{operation:'restore',repository:repo.url,repositoryFd:repo.fd,destination,time:body.point,signal});
   const auth=(path,access)=>within(stage,path)&&access==='read'?Promise.resolve(true):authorize(uid,signal)(path,access);
   checkSignal(signal);return fileOps.publishRestore(grant.path,body.destination,destination,auth,{signal});
  },requestSignal);},
  async close(){if(closed)return;closed=true;lifetime.abort();await engine.stop();await active?.catch(()=>{});await syncing?.catch(()=>{});rcloneSources.close();await rcloneConfig.close();await store.close();},
 };
 return api;
}
