import fs from 'node:fs/promises';
import {constants} from 'node:fs';
import {join,basename,isAbsolute,normalize} from 'node:path';
import {randomUUID,randomBytes,createHash,createHmac} from 'node:crypto';
import {fail,keys,text,parseRclone} from './backup-model.mjs';
import {rcloneFields,validRemoteName,rcloneSftpFixed} from './backup-rclone-schema.mjs';

const digest=value=>createHash('sha256').update(value).digest('hex');
function normalizeFields(original,force=false){const fields={...original};if(fields.type==='sftp')for(const [k,v] of Object.entries(rcloneSftpFixed))if(force||fields[k]===undefined)fields[k]=v;return fields;}
export const serializeRclone=sections=>[...sections].map(([name,fields])=>'['+name+']\n'+Object.entries(fields).sort(([a],[b])=>a==='type'?-1:b==='type'?1:a<b?-1:a>b?1:0).map(([key,value])=>key+' = '+value+'\n').join('')).join('\n');
export function parseRcloneFile(input){
 if(typeof input==='string'&&input.replace(/^\ufeff/,'').startsWith('RCLONE_ENCRYPT_V'))fail('rclone_encrypted_config');
 if(typeof input!=='string'||Buffer.byteLength(input)>65536||/[\x00]/.test(input))fail('invalid_rclone_config');
 const sections=new Map();let fields;
 for(const raw of input.replace(/^\ufeff/,'').replace(/\r\n/g,'\n').split('\n')){
  const line=raw.trim();if(!line||line.startsWith('#')||line.startsWith(';'))continue;
  const section=/^\[([^\]\x00-\x1f\x7f]+)\]$/.exec(line);
  if(section){if(sections.has(section[1]))fail('invalid_rclone_config');fields=Object.create(null);sections.set(section[1],fields);continue;}
  const field=/^([a-z][a-z0-9_]*)\s*=\s*(.*)$/.exec(line);
  if(!fields||!field||Object.hasOwn(fields,field[1])||/[\x00-\x1f\x7f]/.test(field[2]))fail('invalid_rclone_config');fields[field[1]]=field[2];
 }
 return sections;
}
function inspect(name,fields){
 try{
  if(!validRemoteName(name)||!rcloneFields[fields.type])fail('invalid_rclone_config');
  parseRclone(serializeRclone(new Map([[name,fields]])),name,{allowIncomplete:true});
  const ready=Object.entries(rcloneFields[fields.type]).every(([key,spec])=>!spec.required||!!fields[key]);
  return {importable:true,ready,reason:ready?'':'rclone_not_ready'};
 }catch{return {importable:false,ready:false,reason:'invalid_rclone_config'};}
}

export function createRcloneConfig({directory,referenceDirectory=directory,obscure}={}){
 const file=join(directory,'rclone.conf'),key=randomBytes(32);let opening,handle,pinned,closed=false;
 const good=(s,dir)=>s.uid===process.getuid()&&(s.mode&0o7777)===(dir?0o700:0o600)&&(dir?s.isDirectory():s.isFile()&&s.nlink===1);
 const root=()=>process.platform==='linux'?'/proc/self/fd/'+handle.fd:directory;
 const storage=()=>fail('storage_unavailable',503);
 async function privateDirectory(path){const made=await fs.mkdir(path,{recursive:true,mode:0o700});if(made)await fs.chmod(path,0o700);const s=await fs.lstat(path);if(!good(s,true))storage();}
 async function checkRoot(){const s=await fs.lstat(directory);if(!good(s,true)||s.ino!==pinned.ino||s.dev!==pinned.dev)storage();}
 async function readPrivate(path){
  let h;try{h=await fs.open(path,constants.O_RDONLY|constants.O_NOFOLLOW);const s=await h.stat();if(!good(s,false)||s.size>65536)storage();return await h.readFile('utf8');}finally{await h?.close();}
 }
 async function atomic(path,content){
  const temporary=path+'.'+randomUUID()+'.tmp';let h;
  try{h=await fs.open(temporary,constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY|constants.O_NOFOLLOW,0o600);await h.chmod(0o600);await h.writeFile(content);await h.sync();await h.close();h=null;await fs.rename(temporary,path);await handle.sync();}
  finally{await h?.close();await fs.rm(temporary,{force:true}).catch(()=>{});}
 }
 async function initialize(){
  if(closed)storage();if(opening)return opening;
  opening=(async()=>{
   if([directory,referenceDirectory].some(p=>!isAbsolute(p)||normalize(p)!==p||p==='/'))storage();
   await privateDirectory(directory);pinned=await fs.lstat(directory);handle=await fs.open(directory,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);const s=await handle.stat();if(s.ino!==pinned.ino||s.dev!==pinned.dev)storage();
   try{await fs.lstat(join(root(),'rclone.conf'));}catch(e){if(e.code!=='ENOENT')throw e;await atomic(join(root(),'rclone.conf'),'');}
  })().catch(async()=>{await handle?.close();handle=null;storage();});return opening;
 }
 async function materialize(sections){
  const physical=new Map();
  for(const [name,original] of sections){const fields=normalizeFields(original);if(fields.known_hosts){
   await privateDirectory(join(root(),'rclone-hosts'));const basename=digest(fields.known_hosts)+'.known_hosts',path=join(root(),'rclone-hosts',basename);
   try{if(await readPrivate(path)!==fields.known_hosts+'\n')storage();}catch(e){if(e.code!=='ENOENT')throw e;await atomic(path,fields.known_hosts+'\n');
    const hosts=await fs.open(join(root(),'rclone-hosts'),constants.O_DIRECTORY|constants.O_NOFOLLOW);
    try{await hosts.sync();}finally{await hosts.close();}}
   fields.known_hosts_file=join(referenceDirectory,'rclone-hosts',basename);delete fields.known_hosts;
  }physical.set(name,fields);}
  return serializeRclone(physical);
 }
 async function read(){
  try{await initialize();await checkRoot();const raw=await readPrivate(join(root(),'rclone.conf')),sections=parseRcloneFile(raw);
   for(const fields of sections.values())if(fields.known_hosts_file){
    const prefix=join(referenceDirectory,'rclone-hosts')+'/',path=fields.known_hosts_file;
    if(!path.startsWith(prefix)||!/^[a-f0-9]{64}\.known_hosts$/.test(path.slice(prefix.length)))storage();
    await privateDirectory(join(root(),'rclone-hosts'));
    const content=await readPrivate(join(root(),'rclone-hosts',path.slice(prefix.length)));fields.known_hosts=content.replace(/\n$/,'');delete fields.known_hosts_file;
   }
   for(const [name,fields] of sections)sections.set(name,normalizeFields(fields));
   await checkRoot();return {sections,revision:createHmac('sha256',key).update(raw).update('\0').update(serializeRclone(sections)).digest('hex'),configPath:file,remotes:[...sections].map(([name,fields])=>publicRemote(name,fields))};
  }catch(e){if(['invalid_rclone_config','storage_unavailable','rclone_encrypted_config'].includes(e.code))throw e;storage();}
 }
 async function write(sections){try{await checkRoot();const content=await materialize(sections);if(Buffer.byteLength(content)>65536)fail('invalid_rclone_config');await atomic(join(root(),'rclone.conf'),content);await checkRoot();}catch(e){if(e.code==='invalid_rclone_config'||e.code==='storage_unavailable')throw e;storage();}}
 function publicRemote(name,fields){const metadata=inspect(name,fields),schema=rcloneFields[fields.type]??{};
  return {name,type:fields.type??'',...metadata,fields:Object.fromEntries(Object.entries(fields).filter(([k])=>schema[k]&&!schema[k].secret)),secretFields:Object.keys(fields).filter(k=>schema[k]?.secret&&!!fields[k])};
 }
 const publicList=current=>({revision:current.revision,configPath:file,remotes:[...current.sections].map(([name,fields])=>publicRemote(name,fields))});
 function importedSections(config){const sections=parseRcloneFile(config);if(!sections.size)fail('invalid_rclone_config');for(const [name,fields] of sections){if(fields.type==='sftp')delete fields.known_hosts_file;sections.set(name,normalizeFields(fields,true));}return sections;}
 const revision=(current,expected)=>{if(typeof expected!=='string'||current.revision!==expected)fail('rclone_changed',409);};
 let queue=Promise.resolve();const browses=new Set();const exclusive=fn=>{const result=queue.then(fn);queue=result.catch(()=>{});return result;};
 const api={
  path:file,read,
  async list(){return publicList(await read());},
  async selected(name){const current=await read(),fields=current.sections.get(name);if(!fields)fail('rclone_remote_missing',409);if(!inspect(name,fields).ready)fail('rclone_not_ready',409);return {name,config:serializeRclone(new Map([[name,fields]]))};},
  withBrowseSnapshot(name,expectedRevision,operation){
   const pending=(async()=>{
    const snapshot=await exclusive(async()=>{
     const current=await read();revision(current,expectedRevision);const fields=current.sections.get(name);
     if(!fields)fail('rclone_remote_missing',409);if(!inspect(name,fields).ready)fail('rclone_not_ready',409);
     const path=await fs.mkdtemp(join(root(),'rclone-browse-'));
     try{await fs.chmod(path,0o700);await atomic(join(path,'rclone.conf'),await materialize(new Map([[name,fields]])));return {name:basename(path),type:fields.type,configPath:join(directory,basename(path),'rclone.conf'),revision:current.revision};}
     catch(error){await fs.rm(path,{recursive:true,force:true});throw error;}
    });
    try{const result=await operation({configPath:snapshot.configPath,revision:snapshot.revision,type:snapshot.type});revision(await read(),snapshot.revision);return result;}
    finally{await fs.rm(join(root(),snapshot.name),{recursive:true,force:true});}
   })();
   browses.add(pending);pending.finally(()=>browses.delete(pending)).catch(()=>{});return pending;
  },
  async preview(config){const current=await read(),sections=importedSections(config);return {revision:current.revision,remotes:[...sections].map(([name,fields])=>({name,type:fields.type??'',...inspect(name,fields),exists:current.sections.has(name)}))};},
  importConfig:body=>exclusive(async()=>{
   keys(body,['config','names','replace','expectedRevision'],'invalid_rclone_config');const current=await read();revision(current,body.expectedRevision);const incoming=importedSections(body.config);
   if(!Array.isArray(body.names)||!body.names.length||new Set(body.names).size!==body.names.length||body.replace!==undefined&&typeof body.replace!=='boolean')fail('invalid_rclone_config');
   for(const name of body.names){const fields=incoming.get(name);if(!fields||!inspect(name,fields).importable)fail('invalid_rclone_config');if(current.sections.has(name)&&serializeRclone(new Map([[name,current.sections.get(name)]]))!==serializeRclone(new Map([[name,fields]]))&&!body.replace)fail('rclone_conflict',409);current.sections.set(name,fields);}
   await write(current.sections);return publicList(await read());
  }),
  saveRemote:(name,body)=>exclusive(async()=>{
   if(!validRemoteName(name))fail('invalid_rclone_config');keys(body,['fields','clearFields','expectedRevision','create'],'invalid_rclone_config');
   const current=await read();revision(current,body.expectedRevision);const old=current.sections.get(name);if(body.create&&old)fail('rclone_conflict',409);if(!body.create&&!old)fail('rclone_remote_missing',404);
   const type=body.fields?.type??old?.type,schema=rcloneFields[type];if(!schema)fail('invalid_rclone_config');keys(body.fields,['type',...Object.keys(schema)],'invalid_rclone_config');
   const fields=old?.type===type?{...old}:{type};
   if(body.clearFields!==undefined&&(!Array.isArray(body.clearFields)||body.clearFields.some(k=>!schema[k]?.secret)))fail('invalid_rclone_config');
   for(const k of body.clearFields??[])delete fields[k];
   for(const [k,v] of Object.entries(body.fields)){text(v,{empty:true,max:schema[k]?.max??4096,code:'invalid_rclone_config'});if(!v){delete fields[k];continue;}fields[k]=schema[k]?.obscure?await obscure?.(v)??fail('rclone_unavailable',503):v;}
   if(!inspect(name,fields).ready)fail('rclone_not_ready');current.sections.set(name,fields);await write(current.sections);return publicList(await read());
  }),
  deleteRemote:(name,expected)=>exclusive(async()=>{const current=await read();revision(current,expected);if(!current.sections.delete(name))fail('rclone_remote_missing',404);await write(current.sections);return publicList(await read());}),
  // Used only to build a fresh state tree. Physical reads stay pinned to
  // staging even though the generated references already name the final tree.
  restorePrivate:records=>exclusive(async()=>{
   const current=await read();
   if(current.sections.size)fail('rclone_conflict',409);
   const sections=new Map();
   for(const {id,config} of records){
    const parsed=parseRclone(config,id,{allowIncomplete:true}).sections;
    if(parsed.size!==1||sections.has(id)||!inspect(id,parsed.get(id)).importable)fail('invalid_rclone_config');
    sections.set(id,normalizeFields(parsed.get(id)));
   }
   await write(sections);
   if(serializeRclone((await read()).sections)!==serializeRclone(sections))storage();
  }),
  async runtimePath({remote,config}){
   // The CLI opens this path after admission. Even a currently identical
   // live section may be replaced before that open, so never pass the main file.
   const {sections}=parseRclone(config,remote);
   if(sections.size!==1)fail('invalid_rclone_config');
   try{
    await initialize();await checkRoot();
    await privateDirectory(join(root(),'rclone-history'));
    const content=await materialize(sections),basename=digest(content)+'.conf',path=join(root(),'rclone-history',basename);
    try{if(await readPrivate(path)!==content)storage();}catch(e){if(e.code!=='ENOENT')throw e;await atomic(path,content);}
    await checkRoot();
    return join(directory,'rclone-history',basename);
   }catch(e){if(e.code==='storage_unavailable')throw e;storage();}
  },
  async close(){if(closed)return;await Promise.allSettled([...browses]);closed=true;await queue;try{await opening;}catch{}await handle?.close();handle=null;},
 };
 return api;
}
