import {parseSchedule} from './backup-schedule.mjs';
import {rcloneSftpFixed} from './backup-rclone-schema.mjs';
export function fail(code,status=400){throw Object.assign(new Error(code),{code,status});}
export function keys(value,allowed,code='invalid_target'){
 if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>!allowed.includes(k)))fail(code);
}
export function text(value,{empty=false,max=1024,code='invalid_target'}={}){
 if(typeof value!=='string'||value.length>max||!value.isWellFormed()||(!empty&&!value.trim())||/[\x00-\x1f\x7f]/.test(value))fail(code);return value;
}
export function relativePath(value,{empty=true}={}){
 text(value,{empty,code:'invalid_path'});if(value&&value.split('/').some(p=>!p||p==='.'||p==='..'||p.startsWith('-'))||/[\\:]/.test(value))fail('invalid_path');return value;
}
export function remoteDirectoryPath(value){relativePath(value);if(/['%?#]/.test(value))fail('invalid_path');return value;}
export function optionalName(value,{code='invalid_target'}={}){return text(value===undefined?'':value,{empty:true,max:260,code}).trim();}
const remoteFields={
 s3:['provider','env_auth','access_key_id','secret_access_key','session_token','region','endpoint','location_constraint','acl','storage_class','force_path_style','no_check_bucket','server_side_encryption'],
 webdav:['url','vendor','user','pass','bearer_token'],
 smb:['host','user','pass','domain','port'],
 sftp:['host','user','pass','port','known_hosts',...Object.keys(rcloneSftpFixed)],
};
export function parseRclone(config,remote,{allowIncomplete=false}={}){
 if(typeof config!=='string'||Buffer.byteLength(config)>65536||!config.isWellFormed()||/[\x00\r]/.test(config))fail('invalid_rclone_config');
 const sections=new Map();let fields;
 for(const raw of config.split('\n')){
  const line=raw.trim();if(!line||line.startsWith('#')||line.startsWith(';'))continue;
  const section=/^\[([A-Za-z][A-Za-z0-9_-]{0,63})\]$/.exec(line);
  if(section){if(sections.has(section[1]))fail('invalid_rclone_config');fields={};sections.set(section[1],fields);continue;}
  const field=/^([a-z][a-z0-9_]*)\s*=\s*(.*)$/.exec(line);if(!fields||!field||Object.hasOwn(fields,field[1])||/[\x00-\x1f\x7f]/.test(field[2]))fail('invalid_rclone_config');fields[field[1]]=field[2];
 }
 if(!sections.size||!sections.has(remote))fail('invalid_rclone_config');
 for(const fields of sections.values()){
  const allowed=remoteFields[fields.type];if(!Array.isArray(allowed)||Object.keys(fields).some(k=>k!=='type'&&!allowed.includes(k)))fail('invalid_rclone_config');
  if(fields.env_auth&&fields.env_auth!=='false')fail('invalid_rclone_config');
  for(const key of ['url','endpoint'])if(fields[key]){let u;try{u=new URL(fields[key]);}catch{fail('invalid_rclone_config');}if(u.protocol!=='https:'||u.username||u.password)fail('invalid_rclone_config');}
  if(fields.type==='sftp'&&(!allowIncomplete&&!fields.known_hosts||fields.known_hosts?.includes('\n')))fail('invalid_rclone_config');
  if(fields.type==='sftp'&&Object.entries(rcloneSftpFixed).some(([k,v])=>fields[k]!==undefined&&fields[k]!==v))fail('invalid_rclone_config');
  if(['sftp','smb'].includes(fields.type)&&(!fields.host||!/^[A-Za-z0-9.:[\]-]+$/.test(fields.host)))fail('invalid_rclone_config');
 }
 return {config,remotes:[...sections.keys()],sections};
}
export function parseRetention(value={mode:'all'}){
 keys(value,['mode','count','age'],'invalid_retention');
 if(value.mode==='all'&&Object.keys(value).length===1)return {mode:'all'};
 if(['chains','files'].includes(value.mode)&&Object.keys(value).length===2&&Number.isSafeInteger(value.count)&&value.count>=1&&value.count<=2147483647)return {mode:value.mode,count:value.count};
 if(value.mode==='age'&&Object.keys(value).length===2&&typeof value.age==='string'&&/^[1-9]\d{0,2}[DWMY]$/.test(value.age))return {mode:'age',age:value.age};
 fail('invalid_retention');
}
export function parseExecution(value={timeoutSeconds:21600,overlapPolicy:'skip'}){
 keys(value,['timeoutSeconds','overlapPolicy'],'invalid_execution');
 if(!Number.isSafeInteger(value.timeoutSeconds)||value.timeoutSeconds<1||value.timeoutSeconds>604800||!['skip','replace'].includes(value.overlapPolicy))fail('invalid_execution');
 return {...value};
}

export function parseId(value,code='invalid_id'){
 if(typeof value!=='string'||!/^[A-Za-z0-9_][A-Za-z0-9_-]{0,99}$/.test(value))fail(code);
 return value;
}
function definition(body,code,extra=[]){
 keys(body,['name','type','ext','expectedRevision',...extra],code);
 const name=optionalName(body.name,{code});
 if(!name&&code!=='invalid_target')fail(code);
 if(body.ext?.schemaVersion!==1)fail(code);
 return {name,type:body.type,ext:body.ext};
}
function fields(ext,allowed,code){
 keys(ext,['schemaVersion',...allowed],code);
}
const share=id=>text(id,{max:100,code:'invalid_share'});
export function parseSource(body){
 const code='invalid_source',source=definition(body,code),{type,ext}=source;
 switch(type){
  case 'directory':
   fields(ext,['shareId','path'],code);share(ext.shareId);relativePath(ext.path);break;
  case 'file':{
   fields(ext,['input'],code);
   const input=ext.input;
   if(input?.kind==='shared-file'){
    keys(input,['kind','shareId','path'],code);share(input.shareId);relativePath(input.path,{empty:false});
   }else if(input?.kind==='upload'){
    keys(input,['kind','uploadId'],code);parseId(input.uploadId,code);
   }else fail(code);
   break;
  }
  case 'self-config':
   fields(ext,['scope'],code);if(ext.scope!=='complete-takeover')fail(code);break;
  case 'duplicity-point':
   fields(ext,['sourceTaskId','generationId','point'],code);
   parseId(ext.sourceTaskId,code);parseId(ext.generationId,code);
   if(typeof ext.point!=='string'||!/^\d{8}T\d{6}Z$/.test(ext.point))fail('snapshot_not_allowed');
   break;
  default:fail(code);
 }
 return structuredClone(source);
}
export function publicSource(source){return structuredClone(source);}

function credential(value){
 text(value,{max:4096,code:'credential_missing'});
 if(Buffer.byteLength(value)>4096)fail('credential_missing');
 return value;
}
export function parseProcessor(body,old){
 const code='invalid_processor',processor=structuredClone(definition(body,code)),{type,ext}=processor;
 const previous=old?.type===type?old.ext:undefined;
 switch(type){
  case 'nop':fields(ext,[],code);break;
  case 'archive':
   fields(ext,['format','direction'],code);
   if(ext.format!=='json'||!['pack','unpack'].includes(ext.direction))fail(code);break;
  case 'compression':
   fields(ext,['algorithm','direction','level'],code);
   if(ext.algorithm!=='gzip'||!['compress','decompress'].includes(ext.direction))fail(code);
   if(ext.level!==undefined&&(ext.direction!=='compress'||!Number.isInteger(ext.level)||ext.level<0||ext.level>9))fail(code);
   break;
  case 'encryption':
   fields(ext,['format','direction','credential'],code);
   if(ext.format!=='aes-256-gcm'||!['encrypt','decrypt'].includes(ext.direction))fail(code);
   ext.credential=credential(ext.credential??previous?.credential);break;
  case 'chain':{
   fields(ext,['nodes'],code);
   if(!Array.isArray(ext.nodes)||!ext.nodes.length)fail(code);
   if(ext.nodes.length>64)fail('processor_limit');
   const seen=new Set();
   for(const node of ext.nodes){
    keys(node,['nodeId','processorId'],code);parseId(node.processorId,code);parseId(node.nodeId,code);
    if(seen.has(node.nodeId))fail(code);seen.add(node.nodeId);
   }
   break;
  }
  case 'duplicity':{
   fields(ext,['mode','compression','volumeSizeMiB','fullIfOlderThan','encryption'],code);
   if(!['full-only','full-and-incremental'].includes(ext.mode)||typeof ext.compression!=='boolean'
     ||!Number.isInteger(ext.volumeSizeMiB)||ext.volumeSizeMiB<1||ext.volumeSizeMiB>1024
     ||typeof ext.fullIfOlderThan!=='string'||!/^([1-9]\d{0,2})[DWMY]$/.test(ext.fullIfOlderThan))fail(code);
   const encryption=ext.encryption;
   keys(encryption,encryption?.enabled?['enabled','credential']:['enabled'],code);
   if(typeof encryption.enabled!=='boolean')fail(code);
   if(encryption.enabled)encryption.credential=credential(encryption.credential??previous?.encryption?.credential);
   break;
  }
  case 'configuration-validation':
   fields(ext,['purpose'],code);if(ext.purpose!=='import')fail(code);break;
  default:fail(code);
 }
 return processor;
}
export function publicProcessor(value){
 const {type,ext}=value;
 if(type==='chain')return {...value,ext:{...ext,nodes:ext.nodes.map(n=>n.processor?{...n,processor:publicProcessor(n.processor)}:{...n})}};
 if(type==='encryption'){
  const {credential,...rest}=ext;
  return {...value,ext:{...rest,credentialConfigured:!!credential}};
 }
 if(type==='duplicity'&&ext.encryption.enabled)return {...value,ext:{...ext,encryption:{enabled:true,credentialConfigured:!!ext.encryption.credential}}};
 return structuredClone(value);
}

function location(input,previous){
 const {kind}=input??{};
 if(kind==='local'){
  keys(input,['kind','shareId','path']);return {kind,shareId:share(input.shareId),path:relativePath(input.path)};
 }
 if(kind==='rclone'){
  keys(input,['kind','remote','path']);
  if(typeof input.remote!=='string'||!/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(input.remote))fail('invalid_target');
  return {kind,remote:input.remote,path:remoteDirectoryPath(input.path)};
 }
 if(kind!=='native')fail('invalid_target');
 keys(input,['kind','url','credentials']);
 const raw=text(input.url).replace(/\/+$/,'');
 if(/[?#]/.test(raw)||raw.includes('..')||raw.includes('\\')||/%(?:2e|2f|5c)/i.test(raw))fail('invalid_target');
 let url;try{url=new URL(raw);}catch{fail('invalid_target');}
 if(!['s3:','sftp:','webdavs:'].includes(url.protocol)||!url.hostname||url.username||url.password||url.hash||url.search)fail('invalid_target');
 const supplied=input.credentials??{},allowed=url.protocol==='s3:'?['accessKey','secretKey','sessionToken']:url.protocol==='sftp:'?['username','password','knownHosts']:['username','password'];
 keys(supplied,allowed);
 const reuse=previous?.url===raw&&(!supplied.username||supplied.username===previous.credentials.username);
 const credentials={};
 for(const key of allowed){
  const value=supplied[key]??(reuse?previous.credentials[key]:undefined);
  if(value!==undefined)credentials[key]=text(value,{max:key==='knownHosts'?16384:4096});
 }
 if(url.protocol==='sftp:'&&(!credentials.knownHosts||!credentials.username))fail('invalid_target');
 return {kind,url:raw,credentials};
}
function shortenName(name){
 const prefix=name.trim().slice(0,260);
 return (prefix.isWellFormed()?prefix:prefix.slice(0,-1)).trimEnd();
}
export function defaultTargetName(target,shareLabel){
 const {ext}=target,loc=ext.location;
 if(!loc)return shortenName(ext.fileName??ext.path??'应用配置');
 const name=loc.kind==='local'?[shareLabel??loc.shareId,loc.path].filter(Boolean).join('/'):loc.kind==='rclone'?loc.remote+':/'+loc.path:loc.url;
 return shortenName(name);
}
export function parseTarget(body,old){
 const code='invalid_target',target=structuredClone(definition(body,code)),{ext,type}=target;
 switch(type){
  case 'file':case 'duplicity':
   fields(ext,['location'],code);ext.location=location(ext.location,old?.ext.location);break;
  case 'directory':
   fields(ext,['shareId','path','mode'],code);share(ext.shareId);relativePath(ext.path,{empty:false});
   if(ext.mode!=='create-new')fail(code);break;
  case 'download':
   fields(ext,['fileName'],code);if(relativePath(ext.fileName,{empty:false}).includes('/'))fail(code);break;
  case 'application-config':
   fields(ext,['mode','scheduling'],code);if(ext.mode!=='replace'||ext.scheduling!=='paused')fail(code);break;
  default:fail(code);
 }
 target.name ||= defaultTargetName(target);
 return target;
}
export function publicTarget(target){
 const safe=structuredClone(target),loc=safe.ext.location;
 if(loc?.kind==='native'){
  loc.credentialConfigured=!!Object.keys(loc.credentials).length;
  delete loc.credentials;
 }
 return safe;
}
export function parseBindings(sources){
 if(!Array.isArray(sources)||!sources.length||sources.length>256)fail('invalid_task');
 const paths=[];
 return sources.map(binding=>{
  keys(binding,['sourceId','mountPath'],'invalid_task');
  const sourceId=parseId(binding.sourceId,'invalid_task'),mountPath=relativePath(binding.mountPath,{empty:sources.length===1});
  if(paths.some(path=>path===mountPath||path.startsWith(mountPath+'/')||mountPath.startsWith(path+'/')))fail('path_conflict',409);
  paths.push(mountPath);return {sourceId,mountPath};
 });
}
export function parseTask(body,old){
 const code='invalid_task',task=definition(body,code,['processorId','targetId','execution','retention','schedule']);
 if(!['backup','restore','export-config','import-config'].includes(task.type)||old&&old.type!==task.type)fail(code);
 fields(task.ext,['sources'],code);
 task.ext={schemaVersion:1,sources:parseBindings(task.ext.sources)};
 const schedule=body.schedule===undefined?old?.schedule??null:body.schedule;
 if(schedule!==null&&!schedule?.mode)fail('invalid_schedule');
 return {...task,processorId:parseId(body.processorId,code),targetId:parseId(body.targetId,code),schedule:parseSchedule(schedule),
  execution:parseExecution(body.execution===undefined?old?.execution:body.execution),retention:parseRetention(body.retention===undefined?old?.retention:body.retention)};
}
