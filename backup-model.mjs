import {rcloneSftpFixed} from './backup-rclone-schema.mjs';
export function fail(code,status=400){throw Object.assign(new Error(code),{code,status});}
export function keys(value,allowed,code='invalid_target'){
 if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>!allowed.includes(k)))fail(code);
}
export function text(value,{empty=false,max=1024,code='invalid_target'}={}){
 if(typeof value!=='string'||value.length>max||(!empty&&!value.trim())||/[\x00-\x1f\x7f]/.test(value))fail(code);return value;
}
export function relativePath(value,{empty=true}={}){
 text(value,{empty,code:'invalid_path'});if(value&&value.split('/').some(p=>!p||p==='.'||p==='..'||p.startsWith('-'))||/[\\:]/.test(value))fail('invalid_path');return value;
}
export function optionalName(value,{code='invalid_target'}={}){return text(value===undefined?'':value,{empty:true,max:260,code}).trim();}
export function defaultTargetName(target,shareLabel=target.shareId){
 const location=target.kind==='local'?[shareLabel,target.path].filter(Boolean).join('/'):target.kind==='rclone'?target.remote+':/'+(target.path??''):target.url;
 return (location||'备份目标').slice(0,260);
}
const remoteFields={
 s3:['provider','env_auth','access_key_id','secret_access_key','session_token','region','endpoint','location_constraint','acl','storage_class','force_path_style','no_check_bucket','server_side_encryption'],
 webdav:['url','vendor','user','pass','bearer_token'],
 smb:['host','user','pass','domain','port'],
 sftp:['host','user','pass','port','known_hosts',...Object.keys(rcloneSftpFixed)],
};
export function parseRclone(config,remote,{allowIncomplete=false}={}){
 if(typeof config!=='string'||Buffer.byteLength(config)>65536||/[\x00\r]/.test(config))fail('invalid_rclone_config');
 const sections=new Map();let fields;
 for(const raw of config.split('\n')){
  const line=raw.trim();if(!line||line.startsWith('#')||line.startsWith(';'))continue;
  const section=/^\[([A-Za-z][A-Za-z0-9_-]{0,63})\]$/.exec(line);
  if(section){if(sections.has(section[1]))fail('invalid_rclone_config');fields={};sections.set(section[1],fields);continue;}
  const field=/^([a-z][a-z0-9_]*)\s*=\s*(.*)$/.exec(line);if(!fields||!field||Object.hasOwn(fields,field[1])||/[\x00-\x1f\x7f]/.test(field[2]))fail('invalid_rclone_config');fields[field[1]]=field[2];
 }
 if(!sections.size||!sections.has(remote))fail('invalid_rclone_config');
 for(const fields of sections.values()){
  const allowed=remoteFields[fields.type];if(!allowed||Object.keys(fields).some(k=>k!=='type'&&!allowed.includes(k)))fail('invalid_rclone_config');
  if(fields.env_auth&&fields.env_auth!=='false')fail('invalid_rclone_config');
  for(const key of ['url','endpoint'])if(fields[key]){let u;try{u=new URL(fields[key]);}catch{fail('invalid_rclone_config');}if(u.protocol!=='https:'||u.username||u.password)fail('invalid_rclone_config');}
  if(fields.type==='sftp'&&(!allowIncomplete&&!fields.known_hosts||fields.known_hosts?.includes('\n')))fail('invalid_rclone_config');
  if(fields.type==='sftp'&&Object.entries(rcloneSftpFixed).some(([k,v])=>fields[k]!==undefined&&fields[k]!==v))fail('invalid_rclone_config');
  if(['sftp','smb'].includes(fields.type)&&(!fields.host||!/^[A-Za-z0-9.:[\]-]+$/.test(fields.host)))fail('invalid_rclone_config');
 }
 return {config,remotes:[...sections.keys()],sections};
}
export function parseTarget(body,old){
 keys(body,['name','kind','shareId','path','url','credentials','remote','config','expectedRevision']);
 const suppliedName=optionalName(body.name),kind=body.kind;
 const named=target=>({...target,name:suppliedName||defaultTargetName(target)});
 if(kind==='local')return named({kind,shareId:text(body.shareId,{max:100}),path:relativePath(body.path??'')});
 if(kind==='rclone'){
  if(typeof body.remote!=='string'||!/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(body.remote))fail('invalid_target');
  const {config,remotes}=parseRclone(body.config||old?.config,body.remote);if(/['%?#]/.test(body.path??''))fail('invalid_path');
  return named({kind,remote:body.remote,path:relativePath(body.path??''),config,remotes});
 }
 if(kind!=='native')fail('invalid_target');
 const raw=text(body.url);if(/[?#]/.test(raw)||raw.includes('..')||raw.includes('\\')||/%(?:2e|2f|5c)/i.test(raw))fail('invalid_target');
 let url;try{url=new URL(raw);}catch{fail('invalid_target');}
 if(!['s3:','sftp:','webdavs:'].includes(url.protocol)||!url.hostname||url.username||url.password||url.hash||url.search)fail('invalid_target');
 const supplied=body.credentials??{};
 const allowed=url.protocol==='s3:'?['accessKey','secretKey','sessionToken']:url.protocol==='sftp:'?['username','password','knownHosts']:['username','password'];
 keys(supplied,allowed);const credentials={};
 for(const key of allowed){const value=supplied[key]??(old?.url===raw?old?.credentials?.[key]:undefined);if(value!==undefined)credentials[key]=text(value,{max:key==='knownHosts'?16384:4096});}
 if(url.protocol==='sftp:'&&(!credentials.knownHosts||!credentials.username))fail('invalid_target');
 return named({kind,url:raw.replace(/\/$/,''),credentials});
}
export function publicTarget(target){const {credentials,config,rcloneManaged,...safe}=target;return {...safe,credentialConfigured:target.kind==='local'||target.kind==='rclone'&&!!config||target.kind==='native'&&!!credentials,remotes:target.remotes};}
const rcloneSecrets=['access_key_id','secret_access_key','session_token','pass','bearer_token','known_hosts'];
const rcloneRuntimeOptions=['env_auth',...Object.keys(rcloneSftpFixed)];
function rcloneConnection(target){const fields=parseRclone(target.config,target.remote).sections.get(target.remote);return JSON.stringify(Object.fromEntries(Object.entries(fields).filter(([key])=>!rcloneSecrets.includes(key)&&!rcloneRuntimeOptions.includes(key)).sort(([a],[b])=>a.localeCompare(b))));}
export function sameRcloneConnection(a,b){return a.kind==='rclone'&&b.kind==='rclone'&&a.remote===b.remote&&rcloneConnection(a)===rcloneConnection(b);}
export function renameRcloneRemote(target,remote){const fields=parseRclone(target.config,target.remote).sections.get(target.remote);return {...target,remote,config:'['+remote+']\n'+Object.entries(fields).map(([k,v])=>k+' = '+v+'\n').join(''),remotes:[remote],rcloneManaged:true};}
export function rotateRcloneSecrets(historical,current){const fields={...parseRclone(historical.config,historical.remote).sections.get(historical.remote)},fresh=parseRclone(current.config,current.remote).sections.get(current.remote);for(const key of rcloneSecrets){if(Object.hasOwn(fresh,key))fields[key]=fresh[key];else delete fields[key];}return {...historical,config:'['+historical.remote+']\n'+Object.entries(fields).map(([k,v])=>k+' = '+v+'\n').join('')};}
export function targetIdentity(target){
 if(target.kind==='local')return JSON.stringify([target.kind,target.shareId,target.path]);
 if(target.kind==='rclone'){
  const selected=parseRclone(target.config,target.remote).sections.get(target.remote),secrets=rcloneSecrets;
  const location=Object.fromEntries(Object.entries(selected).filter(([key])=>!secrets.includes(key)&&!rcloneRuntimeOptions.includes(key)).sort(([a],[b])=>a.localeCompare(b)));
  return JSON.stringify([target.kind,target.remote,target.path,location]);
 }
 return JSON.stringify([target.kind,target.url,target.credentials?.username]);
}
export function parseOptions(body={},old={}){
 keys(body,['encryption','compression','volumeSize','fullIfOlderThan','passphrase'],'invalid_options');
 const result={encryption:body.encryption??false,compression:body.compression??true,volumeSize:body.volumeSize??200,fullIfOlderThan:body.fullIfOlderThan??'1W'};
 if(typeof result.encryption!=='boolean'||typeof result.compression!=='boolean'||!Number.isInteger(result.volumeSize)||result.volumeSize<1||result.volumeSize>1024||!/^([1-9]\d{0,2})[DWMY]$/.test(result.fullIfOlderThan))fail('invalid_options');
 result.passphrase=result.encryption?text(body.passphrase||old.passphrase,{max:4096,code:'credential_missing'}):'';return result;
}
export function parseTask(body,old){
 keys(body,['name','shareId','source','targetId','options','expectedRevision'],'invalid_task');
 const name=optionalName(body.name,{code:'invalid_task'});if(!name)fail('invalid_task');
 return {name,shareId:text(body.shareId,{max:100,code:'invalid_task'}),source:relativePath(body.source??''),targetId:text(body.targetId,{max:100,code:'invalid_task'}),options:parseOptions(body.options,old?.options)};
}
export function publicOptions(options){const {passphrase,...rest}=options;return {...rest,passphraseConfigured:!!passphrase};}
