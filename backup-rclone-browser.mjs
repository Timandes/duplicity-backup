import {fail,remoteDirectoryPath} from './backup-model.mjs';
import fs from 'node:fs/promises';
import {constants} from 'node:fs';
import {join,isAbsolute} from 'node:path';
import {spawn} from 'node:child_process';
import {validRemoteName} from './backup-rclone-schema.mjs';
import {classifyCliError} from './backup-errors.mjs';
export {remoteDirectoryPath};

export function parseRemoteDirectories(output,parentPath){
 remoteDirectoryPath(parentPath);
 if(Buffer.byteLength(output)>2097152)fail('directory_listing_limit',502);
 let items;try{items=JSON.parse(output);}catch{fail('invalid_directory_listing',502);}
 if(!Array.isArray(items))fail('invalid_directory_listing',502);
 const result=[],seen=new Set();
 for(const item of items){
  if(!item||typeof item!=='object'||typeof item.IsDir!=='boolean')fail('invalid_directory_listing',502);
  const name=item.Path;
  if(typeof name!=='string'||!name||item.Name!==name||name.includes('/')||name==='.'||name==='..')fail('invalid_directory_listing',502);
  if(!item.IsDir)continue;if(seen.has(name))fail('invalid_directory_listing',502);
  seen.add(name);const path=[parentPath,name].filter(Boolean).join('/');let selectable=true;
  try{remoteDirectoryPath(path);}catch{selectable=false;}
  result.push({name,path,selectable,...(!selectable?{reason:'invalid_path'}:{})});
  if(result.length>2000)fail('directory_listing_limit',502);
 }
 return result.sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0);
}

// A separate root keeps short-lived browse processes out of backup run receipts.
export function createRcloneBrowser({resolveBinary,launcherPath,workDir,caFile,timeoutMs=30000,maxBytes=2097152}){
 const lifetime=new AbortController(),pending=new Set();
 async function privateDirectory(path){
  const made=await fs.mkdir(path,{recursive:true,mode:0o700});if(made)await fs.chmod(path,0o700);
  const stat=await fs.lstat(path);if(!stat.isDirectory()||stat.uid!==process.getuid()||(stat.mode&0o7777)!==0o700)fail('storage_unavailable',503);
  return path;
 }
 function interrupted(signal){if(signal.aborted)fail(signal.reason?.name==='TimeoutError'?'cli_timeout':'operation_interrupted',409);}
 async function list({remote,path,type,configPath,signal:requestSignal,browsePolicy}){
  const signal=AbortSignal.any([lifetime.signal,AbortSignal.timeout(timeoutMs),...(requestSignal?[requestSignal]:[])]);
  interrupted(signal);if(!validRemoteName(remote))fail('invalid_target');remoteDirectoryPath(path);
  const binary=await resolveBinary();if(!binary)fail('rclone_unavailable',503);interrupted(signal);
  if(!isAbsolute(binary)||!isAbsolute(launcherPath)||typeof workDir!=='string'||!isAbsolute(workDir))fail('storage_unavailable',503);
  if(typeof configPath!=='string'||!isAbsolute(configPath))fail('invalid_rclone_config');
  let config;
  try{config=await fs.open(configPath,constants.O_RDONLY|constants.O_NOFOLLOW);const stat=await config.stat();if(!stat.isFile()||stat.uid!==process.getuid()||(stat.mode&0o7777)!==0o600||stat.nlink!==1)fail('storage_unavailable',503);}
  catch{fail('storage_unavailable',503);}finally{await config?.close();}
  await privateDirectory(workDir);const directory=await fs.mkdtemp(join(workDir,'browse-'));await fs.chmod(directory,0o700);
  try{
   const home=await privateDirectory(join(directory,'home')),tmp=await privateDirectory(join(directory,'tmp'));
   const env={LC_ALL:'C',LANG:'C',PATH:'/usr/bin:/bin',HOME:home,TMPDIR:tmp,XDG_CONFIG_HOME:home,XDG_CACHE_HOME:home,RCLONE_CONFIG:configPath};
   const args=['lsjson',remote+':'+(['alias','crypt','union','combine'].includes(type)?'':'/')+path,'--config',configPath,'--dirs-only','--max-depth','1','--no-modtime','--no-mimetype','--retries','1','--low-level-retries','1'];
   if(caFile!==undefined){if(!isAbsolute(caFile)||(await fs.lstat(caFile)).isSymbolicLink())fail('unsafe_path');args.push('--ca-cert',caFile);}
   interrupted(signal);
   let bytes=0;
   const execute=parameters=>new Promise((resolve,reject)=>{
    let failure,diagnostic='';const chunks=[];
    interrupted(signal);const child=spawn(launcherPath,[binary,...parameters],{cwd:directory,env,shell:false,detached:true,stdio:['ignore','pipe','pipe']});
    const stop=code=>{failure??=code;try{child.kill('SIGTERM');}catch(error){if(error.code!=='ESRCH')throw error;}};
    const abort=()=>stop(signal.reason?.name==='TimeoutError'?'cli_timeout':'operation_interrupted');
    signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();
    child.once('error',()=>{failure??='cli_unavailable';});
    child.stdout.on('data',data=>{bytes+=data.length;if(bytes>maxBytes)stop('directory_listing_limit');else chunks.push(data);});
    child.stderr.on('data',data=>{bytes+=data.length;if(bytes>maxBytes)stop('directory_listing_limit');if(diagnostic.length<16384)diagnostic+=data.toString().slice(0,16384-diagnostic.length);});
    child.once('close',code=>{
     signal.removeEventListener('abort',abort);
     if(!failure&&code!==0){
      if(/knownhosts:|key mismatch|x509:|host key|certificate|ssl/i.test(diagnostic))failure='cli_tls_failed';
      else if(/401 Unauthorized|unable to authenticate|InvalidAccessKeyId|SignatureDoesNotMatch/i.test(diagnostic))failure='cli_auth_failed';
      else if(/403 Forbidden|AccessDenied/i.test(diagnostic))failure='cli_permission_denied';
      else failure=classifyCliError(diagnostic);
      if(failure==='cli_failed'&&/directory not found|directory does not exist|NoSuchBucket/i.test(diagnostic))failure='remote_directory_missing';
     }
     if(failure)return reject(Object.assign(new Error(failure),{code:failure,status:502}));
     resolve(Buffer.concat(chunks).toString('utf8'));
    });
   });
   const output=await execute(args),directories=parseRemoteDirectories(output,path);
   if(path&&!directories.length){
    const output=await execute(args.filter(arg=>arg!=='--dirs-only').concat('--stat'));let stat;
    try{stat=JSON.parse(output);}catch{fail('invalid_directory_listing',502);}
    if(!stat||Array.isArray(stat)||typeof stat.IsDir!=='boolean')fail('invalid_directory_listing',502);
    if(!stat.IsDir)fail('remote_directory_missing',404);
   }
   // S3 invents an empty directory for nonexistent prefixes. A file-only leaf
   // is real, but a prefix with no files or subdirectories is not selectable.
   if((type==='s3'&&path.includes('/')||browsePolicy?.requireNonemptyEvidence)&&!directories.length){
    const entries=await execute(args.filter(arg=>arg!=='--dirs-only'));const current=parseRemoteDirectories(entries,path);
    if(!JSON.parse(entries).length)fail(browsePolicy?.requireNonemptyEvidence?'remote_directory_unverifiable':'remote_directory_missing',404);return current;
   }
   return directories;
  }finally{await fs.rm(directory,{recursive:true,force:true});}
 }
 return {
  list(args){const operation=list(args);pending.add(operation);operation.finally(()=>pending.delete(operation)).catch(()=>{});return operation;},
  async close(){lifetime.abort();await Promise.allSettled([...pending]);},
 };
}
