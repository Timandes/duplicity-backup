import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import fs from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {join,isAbsolute} from 'node:path';
import {fileURLToPath} from 'node:url';
import {fail,relativePath,parseRclone} from './backup-model.mjs';
import {serializeRclone} from './backup-rclone.mjs';
import {fileCommand} from './backup-file-transport.mjs';
import {validRemoteName,rcloneSftpFixed} from './backup-rclone-schema.mjs';
import {selectRcloneClosure} from './backup-rclone-dependencies.mjs';
import {recordProcess} from './backup-processes.mjs';

export const RCLONE_TEST_TIMEOUT=30000;
export function rcloneTestPath(path=''){return relativePath(path==='/'?'':path);}
function diagnosticCode(message){
 if(/certificate|x509|host.?key|knownhosts|known_hosts|ssl/i.test(message))return 'cli_tls_failed';
 if(/authentication|unable to authenticate|invalid.*password|login failed|logon.?failure|401.?Unauthorized|InvalidAccessKeyId|SignatureDoesNotMatch/i.test(message))return 'cli_auth_failed';
 if(/permission denied|access.?denied|forbidden|status(?: code)?[: ]+403/i.test(message))return 'cli_permission_denied';
 if(/directory not found|object not found|no such file|path not found|not a directory|can't limit to single files|status(?: code)?[: ]+404/i.test(message))return 'rclone_path_missing';
 if(/timed? out|timeout|deadline exceeded|max duration/i.test(message))return 'cli_timeout';
 return 'cli_failed';
}
export function createRcloneProbe({workDir,findRclone,launcherPath=fileURLToPath(new URL('./bin/db-cli',import.meta.url)),caFile,timeoutMs=RCLONE_TEST_TIMEOUT}){
 const active=new Set(),pending=new Set();let stopped=false;
 async function privateDir(path){const made=await fs.mkdir(path,{recursive:true,mode:0o700});if(made)await fs.chmod(path,0o700);const s=await fs.lstat(path);if(!s.isDirectory()||s.uid!==process.getuid()||(s.mode&0o7777)!==0o700)fail('storage_unavailable',503);return path;}
 async function perform(request,file=false){
  let {remote,path='',config,signal}=request;
  const deadline=file?request.deadlineAt:Date.now()+timeoutMs;
  if(!Number.isFinite(deadline))fail('cli_timeout',502);
  const check=()=>{if(stopped||signal?.aborted)fail('operation_interrupted',409);if(Date.now()>=deadline)fail('cli_timeout',502);};
  check();if(!validRemoteName(remote))fail('invalid_rclone_config');const command=file?fileCommand(request):null;

  const parsed=parseRclone(config,remote),sections=selectRcloneClosure(parsed.sections,remote);if(parsed.sections.size!==sections.size)fail('invalid_rclone_config');const fields=sections.get(remote);
  if(!file&&request.nativeAbsolute===true){
   if(fields.type!=='sftp'||typeof path!=='string'||!path.startsWith('/'))fail('invalid_path');
   relativePath(path.slice(1),{empty:false});
  }else if(!file)path=rcloneTestPath(path);
  if((file||request.nativeAbsolute===true)&&fields.type==='sftp')Object.assign(fields,rcloneSftpFixed);
  const cli=await findRclone();if(!cli)fail('rclone_unavailable',503);check();
  await privateDir(workDir);const dir=await fs.realpath(await fs.mkdtemp(join(workDir,'probe-')));await fs.chmod(dir,0o700);
  try{
   const home=await privateDir(join(dir,'home')),tmp=await privateDir(join(dir,'tmp'));
   const env={LC_ALL:'C',LANG:'C',PATH:'/usr/bin:/bin',HOME:home,TMPDIR:tmp,XDG_CONFIG_HOME:home,XDG_CACHE_HOME:home};
   for(const [name,original] of sections){const fields={...original};if((file||request.nativeAbsolute===true)&&fields.type==='sftp')Object.assign(fields,rcloneSftpFixed);if(fields.known_hosts){const hosts=join(dir,'known_hosts-'+name);await fs.writeFile(hosts,fields.known_hosts+'\n',{mode:0o600,flag:'wx'});fields.known_hosts_file=hosts;delete fields.known_hosts;}sections.set(name,fields);}
   const snapshot=join(dir,'rclone.conf');await fs.writeFile(snapshot,serializeRclone(sections),{mode:0o600,flag:'wx'});
   const args=command?[...command.args,'--config',snapshot,'--retries','1','--low-level-retries','1','--stats','0','--log-level','ERROR']:['lsf','--config',snapshot,'--max-depth','1','--include','**','--retries','1','--low-level-retries','1','--contimeout','10s','--timeout','20s','--max-duration','30s','--cutoff-mode','HARD','--stats','0','--log-level','ERROR'];
   if(caFile!==undefined){if(!isAbsolute(caFile)||(await fs.lstat(caFile)).isSymbolicLink())fail('unsafe_path');args.push('--ca-cert',caFile);}
   args.push('--',...(command?.operands??[remote+':'+path]));check();
   return await new Promise((resolve,reject)=>{
    let failure,diagnostic='',starting=Promise.resolve(),upload=Promise.resolve();
    const child=spawn(launcherPath,[cli,...args],{cwd:dir,env,detached:true,shell:false,stdio:[command?.input?'pipe':'ignore',command?.consume?'pipe':'ignore','pipe','ignore','ignore','pipe']});
    const done=new Promise(r=>child.once('close',r));
    const stop=code=>{failure??=code;try{child.kill('SIGTERM');}catch(e){if(e.code!=='ESRCH')throw e;}};
    const output=command?.consume?.(child.stdout).catch(error=>stop(['size_limit','insufficient_space','invalid_collections'].includes(error.code)?error.code:'cli_failed'));
    const item={done,stop:()=>stop('operation_interrupted')};active.add(item);
    const abort=()=>stop('operation_interrupted');signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted||stopped)abort();
    const timer=setTimeout(()=>stop('cli_timeout'),Math.max(1,deadline-Date.now()));
    child.once('error',()=>{failure??='cli_failed';});
    child.stderr.on('data',data=>{diagnostic=(diagnostic+data.toString()).slice(-16384);});
    child.stdio[5].on('error',()=>{});
    child.stdio[5].once('data',data=>{starting=(async()=>{
     if(data.toString()!=='ready\n')fail('cli_failed',502);
     await recordProcess(child.pid,dir,launcherPath,cli);
     if(failure||stopped||signal?.aborted){stop(failure??'operation_interrupted');return;}
     child.stdio[5].end('G');
     if(command?.input){upload=pipeline(Readable.from(command.input,{objectMode:false,highWaterMark:65536}),child.stdin,{signal});upload.catch(error=>stop(['unsafe_path','authorization_required','operation_interrupted','insufficient_space'].includes(error.code)?error.code:'cli_failed'));}
    })().catch(()=>stop('cli_failed'));});
    child.once('close',async code=>{
     clearTimeout(timer);signal?.removeEventListener('abort',abort);await starting;await upload.catch(()=>{});const result=await output;active.delete(item);
     if(failure||code!==0){const error=failure??diagnosticCode(diagnostic);reject(Object.assign(new Error(error),{code:error,status:error==='operation_interrupted'?409:502}));}else {try{resolve(command?.decode?command.decode(result):result);}catch(error){reject(error);}}
    });
   });
  }finally{await fs.rm(dir,{recursive:true,force:true});}
 }
 function track(args,file){
  if(stopped)return Promise.reject(Object.assign(new Error('operation_interrupted'),{code:'operation_interrupted',status:409}));
  const p=perform(args,file);pending.add(p);p.finally(()=>pending.delete(p)).catch(()=>{});return p;
 }
 return {
  test:args=>track(args,false),
  runFile:args=>track(args,true),
  async stop(){stopped=true;for(const item of active)item.stop();await Promise.allSettled([...pending]);},
 };
}
