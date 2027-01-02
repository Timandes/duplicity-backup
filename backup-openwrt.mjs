import fs from 'node:fs/promises';
import {constants} from 'node:fs';
import {spawn} from 'node:child_process';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash,randomBytes} from 'node:crypto';
import {fail} from './backup-entity-validation.mjs';
import {parseConnection,categoryFor,fileFor,OPENWRT_LIMIT} from './backup-openwrt-model.mjs';
import {captureConfiguration,parseOpenWrtPackage,replaceConfiguration} from './backup-openwrt-uci.mjs';
import {recordProcess,stopOwnedProcesses} from './backup-processes.mjs';
const defaultCli=fileURLToPath(new URL('../bin/duplicity-backup-worker',import.meta.url));
const defaultLauncher=fileURLToPath(new URL('./bin/db-cli',import.meta.url));
export const openWrtErrors=['invalid_openwrt_connection','invalid_openwrt_configuration','openwrt_unsupported','openwrt_host_key_mismatch','openwrt_auth_failed','openwrt_connection_failed','openwrt_uncommitted_changes','openwrt_dependency_mismatch','openwrt_target_changed','openwrt_recovery_required','openwrt_restore_uncertain','openwrt_rollback_failed','openwrt_restore_rolled_back','openwrt_confirmation_required','openwrt_confirmation_expired'];
const errors=new Set([...openWrtErrors,'size_limit','unsafe_path','operation_interrupted','cli_timeout']);
export const openWrtDigest=value=>createHash('sha256').update(value).digest('hex');
function check(ctx){if(ctx.signal?.aborted||Date.now()>=ctx.deadlineAt)fail('operation_interrupted',409);}
export function createOpenWrt({cliPath=defaultCli,launcherPath=defaultLauncher,workDir,execute}={}){
 const active=new Set();let stopped=false,initializing;
 async function call(request,ctx){
  check(ctx);if(stopped)fail('operation_interrupted',409);
  request={...request,connection:parseConnection(request.connection),timeoutSeconds:Math.max(1,Math.min(300,(ctx.deadlineAt-Date.now())/1000))};
  if(execute)return execute(request,ctx);
  if(!workDir)fail('storage_unavailable',503);
  initializing??=(async()=>{
   await fs.mkdir(workDir,{recursive:true,mode:0o700});const stat=await fs.lstat(workDir);
   if(!stat.isDirectory()||stat.uid!==process.getuid()||(stat.mode&0o777)!==0o700)fail('storage_unavailable',503);
   await stopOwnedProcesses(workDir,launcherPath,cliPath);
  })();await initializing;check(ctx);
  const directory=await fs.mkdtemp(join(workDir,'run-'));await fs.chmod(directory,0o700);
  try{return await new Promise((resolve,reject)=>{
   let bytes=0,out='',failure,starting=Promise.resolve();
   const child=spawn(launcherPath,[cliPath,'--openwrt'],{cwd:directory,env:{PATH:'/usr/bin:/bin',LC_ALL:'C'},detached:true,stdio:['pipe','pipe','pipe','ignore','ignore','pipe']});
   const done=new Promise(r=>child.once('close',r));active.add({child,done});
   const stop=code=>{failure??=code;try{child.kill('SIGTERM');}catch{}};
   const abort=()=>stop(request.operation==='apply'?'openwrt_restore_uncertain':'operation_interrupted');
   ctx.signal?.addEventListener('abort',abort,{once:true});if(ctx.signal?.aborted)abort();
   const timer=setTimeout(()=>stop(request.operation==='apply'?'openwrt_restore_uncertain':'cli_timeout'),Math.max(1,ctx.deadlineAt-Date.now()));
   child.on('error',()=>{failure??='openwrt_unsupported';});child.stdin.on('error',()=>{});child.stdio[5].on('error',()=>{});
   child.stdio[5].once('data',data=>{starting=(async()=>{
    if(data.toString()!=='ready\n')fail('openwrt_unsupported');
    await recordProcess(child.pid,directory,launcherPath,cliPath);check(ctx);
    child.stdio[5].end('G');child.stdin.end(JSON.stringify(request));
   })().catch(error=>stop(error.code??'openwrt_unsupported'));});
   child.stdout.on('data',data=>{bytes+=data.length;if(bytes>12*1024*1024)stop('size_limit');else out+=data.toString();});
   child.stderr.on('data',data=>{bytes+=data.length;if(bytes>12*1024*1024)stop('size_limit');});
   child.once('close',async code=>{
    clearTimeout(timer);ctx.signal?.removeEventListener('abort',abort);await starting;
    for(const item of active)if(item.child===child)active.delete(item);
    let data;try{data=JSON.parse(out);}catch{}
    const detail=failure??data?.error;
    if(detail||code!==0||!data?.result)return reject(Object.assign(Error(errors.has(detail)?detail:request.operation==='apply'?'openwrt_restore_uncertain':'openwrt_connection_failed'),{code:errors.has(detail)?detail:request.operation==='apply'?'openwrt_restore_uncertain':'openwrt_connection_failed',status:502}));
    resolve(data.result);
   });
  });}finally{await fs.rm(directory,{recursive:true,force:true});}
 }
 async function snapshot(connection,ctx){
  const result=await call({operation:'snapshot',connection},ctx);
  if(typeof result.text!=='string'||Buffer.byteLength(result.text)>OPENWRT_LIMIT||result.digest!==openWrtDigest(result.text)||typeof result.running!=='boolean'||typeof result.enabled!=='boolean'||typeof result.fingerprint!=='string')fail('invalid_openwrt_configuration');
  return result;
 }
 async function read(root,type,ctx){
  check(ctx);const entries=await fs.readdir(root);
  if(entries.length!==1||entries[0]!==fileFor(type))fail('invalid_openwrt_configuration');
  const handle=await fs.open(join(root,entries[0]),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
   const before=await handle.stat();if(!before.isFile()||before.nlink!==1||before.size>OPENWRT_LIMIT)fail('invalid_openwrt_configuration');
   const bytes=await handle.readFile(),after=await handle.stat();
   if(after.size!==before.size||after.ctimeMs!==before.ctimeMs||bytes.length>OPENWRT_LIMIT)fail('invalid_openwrt_configuration');
   return {data:parseOpenWrtPackage(bytes,type),digest:openWrtDigest(bytes)};
  }finally{await handle.close();}
 }
 async function captureValue(definition,ctx){
  const current=await snapshot(definition.ext.connection,ctx),data=captureConfiguration(current.text,definition.type,{capturedAt:new Date().toISOString(),origin:current.origin??{}});
  const bytes=Buffer.from(JSON.stringify(data));if(bytes.length>OPENWRT_LIMIT)fail('size_limit',413);
  return {path:fileFor(definition.type),bytes};
 }
 return {
  snapshot,
  async *entries(definition,ctx){const value=await captureValue(definition,ctx);yield {type:'file',path:value.path,open:async function*(){check(ctx);yield value.bytes;}};},
  async test(definition,ctx){const current=await snapshot(definition.ext.connection,ctx);const data=captureConfiguration(current.text,definition.type);return {state:'ready',count:data.records.length,category:data.category};},
  async capture(definition,ctx){
   const value=await captureValue(definition,ctx);
   const root=await fs.mkdtemp(join(ctx.workspace,'openwrt-'));await fs.chmod(root,0o700);ctx.defer(()=>fs.rm(root,{recursive:true,force:true}));
   await fs.writeFile(join(root,value.path),value.bytes,{mode:0o600,flag:'wx'});return root;
  },
  async prepare(definition,root,ctx){
   const {data,digest}=await read(root,definition.type,ctx),current=await snapshot(definition.ext.connection,ctx);
   const candidate=replaceConfiguration(current.text,data);
   return {category:categoryFor(definition.type),packageDigest:digest,targetDigest:current.digest,candidate:candidate.text,sourceCount:data.records.length,targetCount:candidate.previousCount,fingerprint:current.fingerprint};
  },
  async apply(definition,prepared,ctx){
   check(ctx);if(prepared.category!==categoryFor(definition.type))fail('invalid_openwrt_configuration');
   return call({operation:'apply',connection:definition.ext.connection,expected:prepared.targetDigest,expectedFingerprint:prepared.fingerprint,candidate:prepared.candidate,operationId:randomBytes(16).toString('hex')},ctx);
  },
  async close(){stopped=true;for(const {child} of active)child.kill('SIGTERM');await Promise.all([...active].map(item=>item.done));},
 };
}
