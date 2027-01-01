import fs from 'node:fs/promises';
import {constants} from 'node:fs';
import {basename,dirname,isAbsolute,join,normalize} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {checkSize,decodeConfigPackage,packageLimit} from './backup-config-package.mjs';
import {createStore} from './backup-store.mjs';
import {createRcloneConfig} from './backup-rclone.mjs';
import {fail,keys} from './backup-model.mjs';
import {privateData} from './backup-sources.mjs';
import {createTargets} from './backup-targets.mjs';

const storage=()=>fail('storage_unavailable',503);
const expired=()=>fail('import_expired',409);
const identity=s=>s.dev+':'+s.ino;
const owned=(s,mode)=>s.uid===BigInt(process.getuid())&&(s.mode&0o7777n)===mode;
const stat=path=>fs.lstat(path,{bigint:true}).catch(e=>{if(e.code!=='ENOENT')throw e;});
const directoryFlags=constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW;
const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const now=()=>new Date().toISOString();

// Journal names and paths are derived solely from the configured state root.
// The package has no say in either directory name or filesystem operation.
async function withParent(stateDir,operation){
 const parent=dirname(stateDir),base=basename(stateDir);
 if(!isAbsolute(stateDir)||normalize(stateDir)!==stateDir||stateDir.endsWith('/')||parent==='/')storage();
 await fs.mkdir(parent,{recursive:true,mode:0o700});
 const handle=await fs.open(parent,directoryFlags);
 try{
  const pinned=await handle.stat({bigint:true});
  if(pinned.uid!==BigInt(process.getuid())||(pinned.mode&0o022n)!==0n)storage();
  const root=process.platform==='linux'?'/proc/self/fd/'+handle.fd:parent;
  const final=join(root,base),journal=join(root,'.'+base+'.restore.json');
  async function check(){
   const current=await stat(parent);
   if(!current?.isDirectory()||identity(current)!==identity(pinned)||current.mode!==pinned.mode||current.uid!==pinned.uid)storage();
  }
  function paths(id){
   if(typeof id!=='string'||!uuid.test(id))storage();
   const prefix=join(root,'.'+base+'.restore-'+id);
   return {stage:prefix+'.stage',previous:prefix+'.previous'};
  }
  async function directory(path){
   await check();const s=await stat(path);
   if(!s)return null;
   if(!s.isDirectory()||!owned(s,0o700n)||s.dev!==pinned.dev)storage();
   return identity(s);
  }
  async function move(from,to,expected){
   if(await directory(from)!==expected||await directory(to)!==null)storage();
   await fs.rename(from,to);await handle.sync();
   if(await directory(to)!==expected)storage();
  }
  async function discard(path,expected){
   if(await directory(path)!==expected)storage();
   await fs.rm(path,{recursive:true});await handle.sync();
  }
  async function read(){
   await check();const s=await stat(journal);if(!s)return null;
   if(!s.isFile()||!owned(s,0o600n)||s.nlink!==1n||s.size>4096n)storage();
   const file=await fs.open(journal,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
   try{
    if(identity(await file.stat({bigint:true}))!==identity(s))storage();
    const text=await file.readFile('utf8');
    const {id,old,next,committed}=JSON.parse(text);
    paths(id);
    if(typeof committed!=='boolean'||old===next||![old,next].every(v=>typeof v==='string'&&/^\d+:\d+$/.test(v)))storage();
    const record={id,old,next,committed};
    if(JSON.stringify(record)!==text)storage();
    return {record,inode:identity(s)};
   }finally{await file.close();}
  }
  async function persist(record,prior){
   const temp=journal+'.'+randomUUID()+'.tmp';
   const file=await fs.open(temp,constants.O_CREAT|constants.O_WRONLY|constants.O_EXCL|constants.O_NOFOLLOW,0o600);
   try{
    await file.chmod(0o600);await file.writeFile(JSON.stringify(record));await file.sync();
    if((await read())?.inode!==prior)storage();
    await fs.rename(temp,journal);await handle.sync();
   }finally{await file.close();await fs.rm(temp,{force:true});}
  }
  // Before the commit marker any crash rolls back, including one between
  // the two renames, or between activation and durable commit.
  async function recover(){
   const entry=await read();if(!entry)return;
   const {id,old,next,committed}=entry.record,{previous,stage}=paths(id);
   const [live,prior,pending]=await Promise.all([directory(final),directory(previous),directory(stage)]);
   if(prior&&prior!==old||pending&&pending!==next)storage();
   if(committed){
    if(live!==next||pending)storage();
    if(prior)await discard(previous,old);
   }else{
    if(prior){
     if(live)await move(final,stage,next);
     await move(previous,final,old);
    }else if(live!==old)storage();
    if(await directory(stage))await discard(stage,next);
   }
   if((await read())?.inode!==entry.inode)storage();
   await fs.unlink(journal);await handle.sync();
  }
  async function replace(snapshot,expectedDirectory,activate,deactivate){
   await recover();
   const old=await directory(final);if(!old||old!==expectedDirectory)storage();
   const id=randomUUID(),{stage,previous}=paths(id);
   if(await directory(previous))storage();
   await fs.mkdir(stage,{mode:0o700});await fs.chmod(stage,0o700);
   const next=await directory(stage),record={id,old,next,committed:false};
   let activated=false;
   try{
    // Record the staging inode before it holds any private data.
    await persist(record);
    const prepared=await read();
    await stageConfiguration(stage,stateDir,snapshot);
    await move(final,previous,old);await move(stage,final,next);
    await activate();activated=true;
    if(await directory(final)!==next||await directory(previous)!==old)storage();
    await persist({...record,committed:true},prepared.inode);
   }catch(error){
    if(activated){
     await deactivate();
     // A successful rename followed by a failed parent fsync can leave
     // a visible marker whose commit was never confirmed. Restore the
     // durable rollback instruction before moving either directory.
     const visible=await read();
     if(visible?.record.id===id&&visible.record.committed)await persist(record,visible.inode);
    }
    await recover();
    if(await directory(stage))await discard(stage,next);
    throw error;
   }
   // A cleanup failure after durable commit is retried on startup. It
   // cannot justify rolling back an already published configuration.
   await recover().catch(()=>{});
  }
  await check();return await operation({recover,replace});
 }finally{await handle.close();}
}
async function stageConfiguration(stage,stateDir,snapshot){
 const store=createStore({stateDir:stage}),manager=createRcloneConfig({directory:stage,referenceDirectory:stateDir});
 try{
  await store.init();await store.importPrivate(snapshot);
  await manager.restorePrivate(snapshot.rcloneDefinitions);
 }finally{try{await manager.close();}finally{await store.close();}}
 const dir=await fs.open(stage,directoryFlags);
 try{await dir.sync();}finally{await dir.close();}
}

export async function recoverConfiguration(stateDir){
 try{await withParent(stateDir,({recover})=>recover());}catch{storage();}
}

function summary(snapshot){
 const tables=['sources','processors','targets','tasks','rcloneDefinitions'];
 const names=Object.fromEntries(tables.map(key=>[key,snapshot[key].map(row=>key==='rcloneDefinitions'?row.id:row.name)]));
 const counts=Object.fromEntries([...tables,'generations'].map(key=>[key,snapshot[key].length]));
 return {counts,names,pausedSchedules:snapshot.tasks.filter(task=>task.schedule?.enabled).length};
}

const application={type:'application-config',ext:{schemaVersion:1,mode:'replace',scheduling:'paused'}};
const revision=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');

// At most one bounded upload or authenticated private preview exists. Tokens
// never name a filesystem path. Maintenance results outlive the replaced DB.
export function createConfigRestore({stateDir,current,shutdown,activate,clock=Date.now}){
 let pending,timer,decoding=false,accepted,inProgress,last,closed=false,unavailable=false;
 function clear(){
  clearTimeout(timer);pending=undefined;
 }
 function cache(record){
  clear();pending={...record,expires:clock()+300000};
  timer=setTimeout(clear,300000);timer.unref();
  return new Date(pending.expires).toISOString();
 }
 function check(){
  if(closed||unavailable)storage();
  if(inProgress)fail('maintenance_active',409);
  if(decoding)fail('operation_busy',409);
 }
 function validate(uid,field,value){
  if(!pending||pending.uid!==uid||typeof value!=='string'||value!==pending[field]||pending.expires<=clock())expired();
 }
 async function uploadConfig(uid,bytes){
  check();if(!Buffer.isBuffer(bytes)||!bytes.length)fail('invalid_package');checkSize(bytes.length,packageLimit);
  const uploadId=randomUUID(),expiresAt=cache({uid,uploadId,bytes:Buffer.from(bytes)});
  return {uploadId,expiresAt};
 }
 async function previewConfig(uid,body){
  check();keys(body,['uploadId','password'],'invalid_package');validate(uid,'uploadId',body.uploadId);
  decoding=true;
  try{
   const snapshot=await decodeConfigPackage(pending.bytes,body.password);
   const live=current(),expected=await live.configuration(async()=>revision(await live.snapshot()));
   validate(uid,'uploadId',body.uploadId);if(closed)storage();
   const token=randomUUID(),expiresAt=cache({uid,token,snapshot,expected});
   return {token,expiresAt,...summary(snapshot)};
  }finally{decoding=false;}
 }
 async function perform(snapshot,expectedDirectory){
  const targets=createTargets({});
  try{
   await targets.write(application,privateData('validated-config',{snapshot}),{
    maintenance:true,trigger:'manual',applyConfiguration:async data=>{
     await shutdown();
     try{await withParent(stateDir,({replace})=>replace(data,expectedDirectory,activate,shutdown));}
     catch(error){
      // Do not open a possibly half-switched state after failed recovery.
      await recoverConfiguration(stateDir);
      if(identity(await stat(stateDir))!==expectedDirectory)storage();
      await activate();
      throw error;
     }
    }
   });
   last.result={...last.result,state:'succeeded',finishedAt:now()};
  }catch{
   unavailable=!current();
   last.result={...last.result,state:'failed',detail:'configuration_restore_failed',finishedAt:now()};
  }finally{await targets.close();inProgress=undefined;}
 }
 function applyConfig(uid,body,instance){
  keys(body,['token'],'invalid_package');
  const token=body.token;
  const matches=record=>record?.uid===uid&&record.token===token;
  // A lost response may be retried after activation, but only the original
  // UID, token and instance identify that accepted operation.
  const prior=matches(last)?last:matches(accepted)?accepted:null;
  if(instance!==undefined&&instance!==(prior?prior.instance:current()?.configurationInstance))fail('configuration_instance_changed',409);
  if(prior)return prior.promise??{...prior.result};
  check();validate(uid,'token',token);
  if(accepted)fail('operation_busy',409);
  const live=current();
  const promise=live.configuration(async()=>{
   const expectedDirectory=identity(await stat(stateDir));
   const expected=revision(await live.snapshot());
   check();validate(uid,'token',token);
   if(pending.expected!==expected)fail('configuration_changed',409);
   const {snapshot}=pending;clear();
   last={uid,token,instance:live.configurationInstance,result:{operationId:randomUUID(),state:'running',startedAt:now()}};
   // Signal admission closure synchronously inside the mutation gate.
   // The switch itself is owned by the service, never an HTTP AbortSignal.
   inProgress=perform(snapshot,expectedDirectory);
   return {...last.result};
  }).finally(()=>{accepted=undefined;});
  accepted={uid,token,instance:live.configurationInstance,promise};return promise;
 }
 return {
  uploadConfig,previewConfig,applyConfig,
  configImportStatus:uid=>({operation:last?.uid===uid?{...last.result}:null}),
  get busy(){return !!inProgress;},
  get unavailable(){return unavailable;},
  async close(){closed=true;clear();await accepted?.promise.catch(()=>{});await inProgress;}
 };
}
