import fs from 'node:fs/promises';
import {constants} from 'node:fs';
import {join,basename,isAbsolute,normalize} from 'node:path';
import {randomUUID,randomBytes,createHash,createHmac} from 'node:crypto';
import {fail,keys,text,parseRclone} from './backup-model.mjs';
import {rcloneFields,validRemoteName,rcloneSftpFixed,inspectRcloneSection} from './backup-rclone-schema.mjs';

import {analyzeRcloneDependencies,selectRcloneClosure} from './backup-rclone-dependencies.mjs';
const digest=value=>createHash('sha256').update(value).digest('hex');
function normalizeFields(original,force=false){const fields={...original};if(fields.type==='sftp')for(const [k,v] of Object.entries(rcloneSftpFixed))if(force||fields[k]===undefined)fields[k]=v;return fields;}
import {parseRcloneFile,serializeRclone} from './backup-rclone-format.mjs';
export {parseRcloneFile,serializeRclone} from './backup-rclone-format.mjs';
const inspect=inspectRcloneSection;

export function createRcloneConfig({directory,referenceDirectory=directory,obscure,beforeWrite}={}){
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
   await checkRoot();return {sections,revision:createHmac('sha256',key).update(raw).update('\0').update(serializeRclone(sections)).digest('hex'),configPath:file,remotes:publicRemotes(sections)};
  }catch(e){if(['invalid_rclone_config','storage_unavailable','rclone_encrypted_config'].includes(e.code))throw e;storage();}
 }
 async function write(sections){try{await checkRoot();const graph=analyzeRcloneDependencies(sections);for(const name of sections.keys())selectRcloneClosure(sections,name,{requireReady:false,graph});await beforeWrite?.(sections);const content=await materialize(sections);if(Buffer.byteLength(content)>65536)fail('invalid_rclone_config');await atomic(join(root(),'rclone.conf'),content);await checkRoot();}catch(e){if(['invalid_rclone_config','storage_unavailable','rclone_snapshot_too_large','invalid_rclone_reference','rclone_dependency_missing','rclone_dependency_cycle'].includes(e.code))throw e;storage();}}
 function publicRemote(name,fields,metadata=inspect(name,fields)){const schema=rcloneFields[fields.type]??{};
  return {name,type:fields.type??'',...metadata,fields:Object.fromEntries(Object.entries(fields).filter(([k])=>schema[k]&&!schema[k].secret)),secretFields:Object.keys(fields).filter(k=>schema[k]?.secret&&!!fields[k])};
 }
 const publicRemotes=sections=>{const graph=analyzeRcloneDependencies(sections);return [...sections].map(([name,fields])=>{let metadata=graph.get(name);if(metadata.ready)try{selectRcloneClosure(sections,name,{graph});}catch(error){metadata={...metadata,ready:false,reason:error.code};}return publicRemote(name,fields,metadata);});};
 const validate=(sections,names)=>{for(const name of names)selectRcloneClosure(sections,name,{requireReady:false});};
 const publicList=current=>({revision:current.revision,configPath:file,remotes:publicRemotes(current.sections)});
 function importedSections(config){const sections=parseRcloneFile(config);if(!sections.size)fail('invalid_rclone_config');for(const [name,fields] of sections){if(fields.type==='sftp')delete fields.known_hosts_file;sections.set(name,normalizeFields(fields,true));}return sections;}
 const revision=(current,expected)=>{if(typeof expected!=='string'||current.revision!==expected)fail('rclone_changed',409);};
 let queue=Promise.resolve();const browses=new Set();const exclusive=fn=>{const result=queue.then(fn);queue=result.catch(()=>{});return result;};
 const api={
  path:file,read,
  async list(){return publicList(await read());},
  async selected(name){const current=await read();if(!current.sections.has(name))fail('rclone_remote_missing',409);const sections=selectRcloneClosure(current.sections,name);return {name,config:serializeRclone(sections),remotes:[...sections.keys()]};},
  withBrowseSnapshot(name,expectedRevision,operation){
   const pending=(async()=>{
    const snapshot=await exclusive(async()=>{
     const current=await read();revision(current,expectedRevision);const fields=current.sections.get(name);
     if(!fields)fail('rclone_remote_missing',409);const sections=selectRcloneClosure(current.sections,name),browsePolicy={requireNonemptyEvidence:!['s3','sftp','smb','webdav'].includes(fields.type)&&[...sections.values()].some(f=>f.type==='s3')};
     const path=await fs.mkdtemp(join(root(),'rclone-browse-'));
     try{await fs.chmod(path,0o700);await atomic(join(path,'rclone.conf'),await materialize(sections));return {name:basename(path),type:fields.type,browsePolicy,configPath:join(directory,basename(path),'rclone.conf'),revision:current.revision};}
     catch(error){await fs.rm(path,{recursive:true,force:true});throw error;}
    });
    try{const result=await operation({configPath:snapshot.configPath,revision:snapshot.revision,type:snapshot.type,browsePolicy:snapshot.browsePolicy});revision(await read(),snapshot.revision);return result;}
    finally{await fs.rm(join(root(),snapshot.name),{recursive:true,force:true});}
   })();
   browses.add(pending);pending.finally(()=>browses.delete(pending)).catch(()=>{});return pending;
  },
  async preview(config){const current=await read(),sections=importedSections(config),merged=new Map([...current.sections,...sections]),graph=analyzeRcloneDependencies(merged);return {revision:current.revision,existingRemotes:publicRemotes(current.sections).map(({name,type,dependencies,ready})=>({name,type,dependencies,ready})),remotes:[...sections].map(([name,fields])=>({name,type:fields.type??'',...graph.get(name),exists:current.sections.has(name)}))};},
  importConfig:body=>exclusive(async()=>{
   keys(body,['config','names','replace','expectedRevision'],'invalid_rclone_config');const current=await read();revision(current,body.expectedRevision);const incoming=importedSections(body.config);
   if(!Array.isArray(body.names)||!body.names.length||new Set(body.names).size!==body.names.length||body.replace!==undefined&&typeof body.replace!=='boolean')fail('invalid_rclone_config');
   for(const name of body.names){const fields=incoming.get(name);if(!fields||!inspect(name,fields).importable)fail('invalid_rclone_config');if(current.sections.has(name)&&serializeRclone(new Map([[name,current.sections.get(name)]]))!==serializeRclone(new Map([[name,fields]]))&&!body.replace)fail('rclone_conflict',409);current.sections.set(name,fields);}
   validate(current.sections,body.names);await write(current.sections);return publicList(await read());
  }),
  saveRemote:(name,body)=>exclusive(async()=>{
   if(!validRemoteName(name))fail('invalid_rclone_config');keys(body,['fields','clearFields','expectedRevision','create'],'invalid_rclone_config');
   const current=await read();revision(current,body.expectedRevision);const old=current.sections.get(name);if(body.create&&old)fail('rclone_conflict',409);if(!body.create&&!old)fail('rclone_remote_missing',404);
   const type=body.fields?.type??old?.type,schema=Object.hasOwn(rcloneFields,type)?rcloneFields[type]:null;if(!schema)fail('invalid_rclone_config');keys(body.fields,['type',...Object.keys(schema)],'invalid_rclone_config');
   const fields=old?.type===type?{...old}:{type};
   if(body.clearFields!==undefined&&(!Array.isArray(body.clearFields)||body.clearFields.some(k=>!schema[k]?.secret)))fail('invalid_rclone_config');
   for(const k of body.clearFields??[])delete fields[k];
   for(const [k,v] of Object.entries(body.fields)){text(v,{empty:true,max:schema[k]?.max??4096,code:'invalid_rclone_config'});if(!v){if(schema[k]?.secret&&old?.[k]&&!(body.clearFields??[]).includes(k))continue;delete fields[k];continue;}fields[k]=schema[k]?.obscure?await obscure?.(v)??fail('rclone_unavailable',503):v;}
   if(!inspect(name,fields).ready)fail('rclone_not_ready');current.sections.set(name,fields);validate(current.sections,[name]);await write(current.sections);return publicList(await read());
  }),
  deleteRemote:(name,expected)=>exclusive(async()=>{const current=await read();revision(current,expected);if(analyzeRcloneDependencies(current.sections).get(name)?.dependents.length)fail('rclone_in_use',409);if(!current.sections.delete(name))fail('rclone_remote_missing',404);await write(current.sections);return publicList(await read());}),
  // Used only to build a fresh state tree. Physical reads stay pinned to
  // staging even though the generated references already name the final tree.
  restorePrivate:records=>exclusive(async()=>{
   const current=await read();
   if(current.sections.size)fail('rclone_conflict',409);
   const sections=new Map();
   for(const {id,config} of records){
    const parsed=parseRcloneFile(config);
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
   if(sections.size!==selectRcloneClosure(sections,remote).size)fail('invalid_rclone_config');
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
