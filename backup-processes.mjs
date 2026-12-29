import fs from 'node:fs/promises';
import {constants} from 'node:fs';
import {join,relative,isAbsolute} from 'node:path';
import {fail} from './backup-model.mjs';
const privateStat=(s,dir)=>s.uid===process.getuid()&&(s.mode&0o7777)===(dir?0o700:0o600)&&(dir?s.isDirectory():s.isFile()&&s.nlink===1);
async function identity(pid){
 const base='/proc/'+pid,stat=await fs.readFile(base+'/stat','utf8'),fields=stat.slice(stat.lastIndexOf(')')+2).split(' ');
 return {start:fields[19],exe:await fs.realpath(base+'/exe'),cwd:await fs.readlink(base+'/cwd'),uid:(await fs.stat(base)).uid,args:(await fs.readFile(base+'/cmdline','utf8')).split('\0').filter(Boolean)};
}
export async function recordProcess(pid,runDir,helper,cli){
 if(process.platform!=='linux')return;
 const info=await identity(pid);if(info.uid!==process.getuid()||info.cwd!==runDir||info.args[0]!==helper||info.args[1]!==cli)fail('cli_failed',502);
 await fs.writeFile(join(runDir,'process.json'),JSON.stringify({pid,...info,helper,cli}),{mode:0o600,flag:'wx'});
}
async function readReceipt(root,name){
 const directory=join(root,name),stat=await fs.lstat(directory).catch(e=>{if(e.code!=='ENOENT')throw e;});if(!stat)return null;if(!privateStat(stat,true))fail('service_unavailable',503);
 const file=await fs.open(join(directory,'process.json'),constants.O_RDONLY|constants.O_NOFOLLOW).catch(e=>{if(e.code!=='ENOENT')throw e;});if(!file)return null;
 try{if(!privateStat(await file.stat(),false)||(await file.stat()).size>8192)fail('service_unavailable',503);return {directory,record:JSON.parse(await file.readFile('utf8'))};}finally{await file.close();}
}
export async function stopOwnedProcesses(root,helper,cli){
 if(process.platform!=='linux')return;
 const rootStat=await fs.lstat(root).catch(e=>{if(e.code!=='ENOENT')throw e;});if(!rootStat)return;if(!privateStat(rootStat,true))fail('service_unavailable',503);
 for(const name of await fs.readdir(root)){
  if(!/^run-[A-Za-z0-9_-]+$/.test(name))continue;const receipt=await readReceipt(root,name);if(!receipt)continue;
  const {record:r,directory}=receipt;
  if(!Number.isInteger(r.pid)||r.pid<2||typeof r.start!=='string'||!/^\d+$/.test(r.start)||r.helper!==helper||r.cli!==cli||r.cwd!==directory||r.uid!==process.getuid()||!isAbsolute(r.exe))fail('service_unavailable',503);
  async function matches(){
   const current=await identity(r.pid).catch(e=>{if(!['ENOENT','ESRCH'].includes(e.code))throw e;});
   return !!current&&current.start===r.start&&current.exe===r.exe&&current.cwd===directory&&current.uid===r.uid&&current.args[0]===helper&&current.args[1]===cli;
  }
  if(await matches()){
   try{process.kill(r.pid,'SIGTERM');}catch(e){if(e.code!=='ESRCH')throw e;}const end=Date.now()+6000;
   while(await matches()){if(Date.now()>end)fail('service_unavailable',503);await new Promise(r=>setTimeout(r,20));}
  }
  // Scope cleanup to a verified private run directory, never cache or share data.
  const rel=relative(root,directory);if(rel!==name)fail('service_unavailable',503);await fs.rm(directory,{recursive:true,force:true});
 }
}
