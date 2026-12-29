import fs from 'node:fs/promises';
import {dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFile} from 'node:child_process';
import {randomBytes,createHash} from 'node:crypto';
import {fail,keys,relativePath} from './backup-model.mjs';
import {readImportFile} from './backup-files.mjs';
const helper=fileURLToPath(new URL('./bin/db-personal-rclone',import.meta.url));
const states=new Map([[0,'ready'],[2,'missing'],[13,'denied'],[20,'unsafe'],[27,'too_large']]);
function uidValue(uid){if(!Number.isSafeInteger(uid)||uid<1000||uid>=65534)fail('invalid_rclone_source',400);return String(uid);}
function text(data){if(Buffer.byteLength(data)>65536)fail('size_limit',413);try{return new TextDecoder('utf-8',{fatal:true}).decode(Buffer.from(data));}catch{fail('invalid_rclone_config',400);}}
export function createPersonalRcloneReader({helperPath=helper}={}){
 async function call(uid,operation,id){
  const value=uidValue(uid);if(process.platform!=='linux')fail('personal_rclone_unavailable',503);
  try{const st=await fs.lstat(helperPath),parent=await fs.stat(dirname(helperPath));if(!st.isFile()||st.uid!==0||st.nlink!==1||(st.mode&0o7777)!==0o4750||parent.uid!==0||(parent.mode&0o022))throw Error();}catch{fail('personal_rclone_unavailable',503);}
  return new Promise((resolve,reject)=>execFile(helperPath,[operation,value,...(id?[id]:[])],{env:{LC_ALL:'C'},encoding:'buffer',timeout:5000,maxBuffer:70000,killSignal:'SIGKILL'},(error,stdout)=>{
   if(!error)return resolve(stdout);
   const code=error.code===2?'personal_rclone_missing':error.code===13?'filesystem_denied':error.code===20?'unsafe_path':error.code===27?'size_limit':'personal_rclone_unavailable';reject(Object.assign(Error(code),{code,status:code==='personal_rclone_missing'?404:code==='size_limit'?413:code==='personal_rclone_unavailable'?503:403}));
  }));
 }
 return {
  async discover(uid){try{const data=JSON.parse((await call(uid,'inspect')).toString());if(!Array.isArray(data.sources)||data.sources.length!==2)throw Error();return {sources:data.sources.map((r,i)=>{if(r.id!==['standard','legacy'][i]||typeof r.path!=='string'||!r.path.startsWith('/')||!states.has(r.state))throw Error();return {...r,state:states.get(r.state)};})};}catch(e){if(e.code)throw e;fail('personal_rclone_unavailable',503);}},
  async read(uid,id){if(!['standard','legacy'].includes(id))fail('invalid_rclone_source',400);return text(await call(uid,'read',id));},
 };
}
/** Tokens retain only a digest and source locator; no source secrets are cached. */
export function createRcloneSources({personal=createPersonalRcloneReader(),shares,readNas=readImportFile,now=Date.now,minimumUid=1000,maximumUid=65533}={}){
 const checkUid=uid=>{if(!Number.isSafeInteger(uid)||uid<minimumUid||uid>maximumUid)fail('invalid_rclone_source',400);};
 const tokens=new Map(),digest=config=>createHash('sha256').update(config).digest('hex');
 function prune(){for(const [key,value] of tokens)if(value.expires<=now())tokens.delete(key);}
 async function read(uid,source){
  checkUid(uid);if(!source||typeof source!=='object')fail('invalid_rclone_source',400);
  if(source.kind==='personal'){keys(source,['kind','id'],'invalid_rclone_source');if(!['standard','legacy'].includes(source.id))fail('invalid_rclone_source',400);return {config:text(await personal.read(uid,source.id)),label:'当前用户个人配置'};}
  if(source.kind==='nas'){keys(source,['kind','shareId','path'],'invalid_rclone_source');relativePath(source.path,{empty:false});const grant=await shares.resolve(uid,source.shareId,'read');return {config:text(await readNas(grant.path,source.path,(path,access)=>shares.authorize(uid,path,access))),label:'NAS 文件：'+source.path};}
  fail('invalid_rclone_source',400);
 }
 return {
  discover:uid=>{checkUid(uid);return personal.discover(uid);},
  async prepare(uid,source){prune();const result=await read(uid,source);if(tokens.size>=32)fail('operation_busy',409);const token=randomBytes(32).toString('hex');tokens.set(token,{uid,source:structuredClone(source),hash:digest(result.config),expires:now()+300000});return {...result,token};},
  async resolve(uid,token){prune();const entry=tokens.get(token);if(!entry||entry.uid!==uid)fail('rclone_source_expired',409);const result=await read(uid,entry.source);if(digest(result.config)!==entry.hash)fail('rclone_source_changed',409);return result.config;},
  forget:token=>tokens.delete(token),close:()=>tokens.clear(),
 };
}
