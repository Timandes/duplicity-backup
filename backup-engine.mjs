import {createRcloneProbe} from './backup-rclone-probe.mjs';
import {parseRetentionFrame} from './backup-retention.mjs';
import fs from 'node:fs/promises';
import {constants} from 'node:fs';
import {spawn,execFile} from 'node:child_process';
import {join,dirname,isAbsolute} from 'node:path';
import {fileURLToPath} from 'node:url';
import {ensureSpace} from './backup-space.mjs';
import {recordProcess} from './backup-processes.mjs';
import {parseCollections} from './backup-collections.mjs';
import {classifyCliError as safeError} from './backup-errors.mjs';
import {fail} from './backup-model.mjs';
import {createRcloneBrowser} from './backup-rclone-browser.mjs';
const defaultCli=fileURLToPath(new URL('../bin/duplicity-backup-worker',import.meta.url));
const defaultLauncher=fileURLToPath(new URL('./bin/db-cli',import.meta.url));
export const SYSTEM_RCLONE_PATHS=['/usr/bin/rclone','/usr/sbin/rclone'];
export async function findSystemRclone(paths=SYSTEM_RCLONE_PATHS){for(const path of paths){try{const real=await fs.realpath(path);if(!['/usr/bin/','/usr/sbin/','/usr/lib/','/usr/libexec/'].some(root=>real.startsWith(root)))continue;const st=await fs.stat(real);if(!st.isFile()||st.uid!==0||st.mode&0o022)continue;await fs.access(real,constants.X_OK);return real;}catch{}}return null;}
export async function obscurePassword(value,paths=SYSTEM_RCLONE_PATHS,execute=execFile){
 const path=await findSystemRclone(paths);if(!path)fail('rclone_unavailable',503);
 return new Promise((resolve,reject)=>{const child=execute(path,['obscure','-'],{env:{LC_ALL:'C',PATH:'/usr/bin:/bin',RCLONE_CONFIG:'/dev/null'},timeout:2500,maxBuffer:16384,killSignal:'SIGKILL'},(error,stdout)=>error?reject(Object.assign(new Error('cli_failed'),{code:'cli_failed',status:502})):resolve(stdout.trim()));child.stdin.on('error',()=>{});child.stdin.end(value);});
}
const version=(path,args)=>new Promise(resolve=>execFile(path,args,{env:{LC_ALL:'C',PATH:'/usr/bin:/bin'},timeout:30000,maxBuffer:16384,killSignal:'SIGKILL'},(error,stdout)=>resolve(error?{state:error.code==='ENOENT'?'missing':'failed'}:{state:'ready',version:stdout.trim().split('\n')[0]})));

export function createEngine({cliPath=defaultCli,rclonePaths=SYSTEM_RCLONE_PATHS,workDir,timeout=6*60*60*1000,launcherPath=defaultLauncher,caFile}={}){
 const active=new Set();let stopped=false,statusPending,statusCache,statusUntil=0;
 const rclone=()=>findSystemRclone(rclonePaths);
 const browser=createRcloneBrowser({resolveBinary:rclone,launcherPath,workDir:workDir&&join(workDir,'browse'),caFile});
 const probe=createRcloneProbe({workDir,findRclone:rclone,launcherPath,caFile});
 async function privateDir(path){const made=await fs.mkdir(path,{recursive:true,mode:0o700});if(made)await fs.chmod(path,0o700);const st=await fs.lstat(path);if(!st.isDirectory()||st.uid!==process.getuid()||(st.mode&0o777)!==0o700)fail('storage_unavailable',503);return path;}
 function kill(child){try{child.kill('SIGTERM');}catch(e){if(e.code!=='ESRCH')throw e;}}
 return {
  async status(){if(statusCache&&Date.now()<statusUntil)return structuredClone(statusCache);return statusPending??=(async()=>{try{const path=await rclone(),cli=await version(cliPath,['--version']);if(cli.state==='ready'&&!/^duplicity 3\.2\.2(?:\s|$)/.test(cli.version))cli.state='unsupported';statusCache={duplicity:cli,rclone:path?{...await version(path,['version']),path}:{state:'missing'}};statusUntil=Date.now()+(cli.state==='ready'?60000:2000);return structuredClone(statusCache);}finally{statusPending=null;}})();},
  obscure:value=>obscurePassword(value,rclonePaths),
  browseRclone:args=>browser.list(args),
  testRclone:args=>probe.test(args),
  runFile:args=>probe.runFile(args),
  async run({operation,generation,repository,repositoryFd,rcloneConfigPath,source,sourceFd,sourceCheck,destination,time,forceFull=false,retention,expectedRetention,deadlineAt,signal,monitorPaths=[]}){
   if(deadlineAt!==undefined&&(!Number.isFinite(deadlineAt)||deadlineAt<=Date.now()))fail('cli_timeout',502);
   if(stopped||signal?.aborted)fail('operation_interrupted',409);
   if(!['backup','points','restore','retention-preview','retention-clean'].includes(operation)||!isAbsolute(cliPath))fail('invalid_operation');
   await privateDir(workDir);const runDir=await fs.realpath(await fs.mkdtemp(join(workDir,'run-')));await fs.chmod(runDir,0o700);
   try{
    const home=await privateDir(join(runDir,'home')),tmp=await privateDir(join(runDir,'tmp')),cache=await privateDir(join(workDir,'cache-'+generation.id));
    const env={LC_ALL:'C',LANG:'C',PATH:'/usr/bin:/bin',HOME:home,GNUPGHOME:await privateDir(join(runDir,'gpg')),TMPDIR:tmp,XDG_CONFIG_HOME:home,XDG_CACHE_HOME:cache};
    if(sourceFd!==undefined){if(operation!=='backup'||!Number.isInteger(sourceFd)||typeof sourceCheck!=='function')fail('invalid_operation');await sourceCheck(source);env.DB_DIRECT_SOURCE=source;}
    const opts=generation.options,target=generation.target,creds=target.credentials??{};
    if(expectedRetention!==undefined){if(!/^[a-f0-9]{64}$/.test(expectedRetention))fail('invalid_retention');env.DB_RETENTION_EXPECTED=expectedRetention;}
    if(caFile!==undefined){if(!isAbsolute(caFile)||(await fs.lstat(caFile)).isSymbolicLink())fail('unsafe_path');env.SSL_CERT_FILE=caFile;env.REQUESTS_CA_BUNDLE=caFile;env.AWS_CA_BUNDLE=caFile;}
    if(opts.encryption)env.PASSPHRASE=opts.passphrase;
    if(creds.password)env.BACKEND_PASSWORD=creds.password;
    if(creds.accessKey)env.AWS_ACCESS_KEY_ID=creds.accessKey;if(creds.secretKey)env.AWS_SECRET_ACCESS_KEY=creds.secretKey;if(creds.sessionToken)env.AWS_SESSION_TOKEN=creds.sessionToken;
    if(creds.knownHosts){await privateDir(join(home,'.ssh'));await fs.writeFile(join(home,'.ssh','known_hosts'),creds.knownHosts+'\n',{mode:0o600});}
    if(target.kind==='rclone'){
     const path=await rclone();if(!path)fail('rclone_unavailable',503);
     const commands=await privateDir(join(runDir,'bin'));await fs.symlink(path,join(commands,'rclone'));env.PATH=commands+':/usr/bin:/bin';
     if(typeof rcloneConfigPath!=='string'||!isAbsolute(rcloneConfigPath))fail('invalid_rclone_config');
     const h=await fs.open(rcloneConfigPath,constants.O_RDONLY|constants.O_NOFOLLOW);try{const s=await h.stat();if(!s.isFile()||s.uid!==process.getuid()||(s.mode&0o7777)!==0o600||s.nlink!==1)fail('storage_unavailable',503);}finally{await h.close();}
     env.RCLONE_CONFIG=rcloneConfigPath;
    }
    const args=['--name','duplicity-backup-'+generation.id,'--archive-dir',cache,'--tempdir',tmp,'--log-fd','3','--verbosity','notice','--num-retries','1',...(!opts.encryption?['--no-encryption']:[])];
    if(operation==='backup'){args.push(...(sourceFd===undefined?['--allow-source-mismatch']:[]),...(!opts.compression?['--no-compression']:[]),'--volsize',String(opts.volumeSize),'--full-if-older-than',opts.fullIfOlderThan,...(forceFull?['full']:[]),source,repository);}
    else if(operation==='points')args.push('collection-status',repository);
    else if(operation.startsWith('retention-')){if(!retention||!['chains','age'].includes(retention.mode))fail('invalid_retention');if(operation==='retention-clean')args.push('--force');args.push(retention.mode==='chains'?'remove-all-but-n-full':'remove-older-than',String(retention.count??retention.age),repository);}
    else {if(!/^\d{8}T\d{6}Z$/.test(time??''))fail('invalid_restore_point');args.push('restore',...(opts.volumeSize?['--volsize',String(opts.volumeSize)]:[]),'--time',time,repository,destination);}
    if(target.kind==='native'&&new URL(target.url).protocol==='sftp:')args.unshift('--ssh-options=-oStrictHostKeyChecking=yes');
    return await new Promise((resolve,reject)=>{
     let failure,diagnostic='',machine='',bytes=0,child,starting=Promise.resolve(),checking=Promise.resolve(),guardReady=false,requests='',authorizing=Promise.resolve();
     const stop=code=>{failure??=code;if(child?.pid)kill(child);};
     const abort=()=>stop('operation_interrupted');
     try{child=spawn(launcherPath,[cliPath,...args],{env,cwd:runDir,detached:true,shell:false,stdio:['ignore','pipe','pipe','pipe',repositoryFd??'ignore','pipe',sourceFd??'ignore',sourceFd!==undefined?'pipe':'ignore']});}catch{fail('cli_failed',502);}
     const done=new Promise(r=>child.once('close',r));const item={child,done};active.add(item);
     signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();const deadline=setTimeout(()=>stop('cli_timeout'),deadlineAt===undefined?timeout:Math.max(1,deadlineAt-Date.now()));
     if(sourceFd!==undefined){child.stdio[7].on('error',()=>{});child.stdio[7].on('data',data=>{
      requests+=data.toString();if(requests.length>65536){stop('unsafe_path');return;}
      let end;while((end=requests.indexOf('\n'))>=0){const row=requests.slice(0,end);requests=requests.slice(end+1);
       authorizing=authorizing.then(async()=>{const item=JSON.parse(row);if(item.ready==='source-guard'){guardReady=true;return;}
        if(typeof item.path!=='string'||failure)throw Error();await sourceCheck(item.path);child.stdio[7].write('1');
       }).catch(()=>{child.stdio[7].write('0');stop('authorization_required');});
      }
     });}
     const monitor=setInterval(()=>{checking=checking.then(async()=>{for(const path of [runDir,cache,...monitorPaths])await ensureSpace(path);}).catch(()=>stop('insufficient_space'));},100);
     child.once('error',()=>{failure??='cli_unavailable';});
     child.stdio[5].on('error',()=>{});
     child.stdio[5].once('data',data=>{starting=(async()=>{
      if(data.toString()!=='ready\n')fail('cli_failed',502);
      await recordProcess(child.pid,runDir,launcherPath,cliPath);
      if(signal?.aborted||failure){stop('operation_interrupted');return;}
      child.stdio[5].end('G');
     })().catch(()=>stop('cli_failed'));});
     for(const stream of [child.stdout,child.stderr])stream.on('data',data=>{bytes+=data.length;if(diagnostic.length<16384)diagnostic+=data.toString().slice(0,16384-diagnostic.length);if(bytes>8*1024*1024)stop('size_limit');});
     child.stdio[3].on('data',data=>{if(machine.length+data.length>4*1024*1024)stop('size_limit');else machine+=data.toString();});
     child.once('close',async code=>{
      clearTimeout(deadline);clearInterval(monitor);signal?.removeEventListener('abort',abort);await starting;await checking;await authorizing;active.delete(item);
      if(sourceFd!==undefined&&!guardReady)failure??='execution_capability_unavailable';
      if(failure||code!==0)return reject(Object.assign(new Error(failure??safeError(diagnostic)),{code:failure??safeError(diagnostic),status:502}));
      try{if(operation==='restore'&&!parseCollections(machine).some(p=>p.id===time))fail('snapshot_not_allowed',409);resolve(operation==='points'?parseCollections(machine):operation.startsWith('retention-')?parseRetentionFrame(machine):{completed:true});}catch(e){reject(e);}
     });
    });
   }finally{await fs.rm(runDir,{recursive:true,force:true});}
  },
  async stop(){stopped=true;const probes=probe.stop();for(const {child} of active)kill(child);await Promise.all([...active].map(x=>x.done).concat(browser.close(),probes));},
 };
}
