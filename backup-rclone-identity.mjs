import {createHash} from 'node:crypto';
import {parseRcloneFile} from './backup-rclone-format.mjs';
import {selectRcloneClosure,parseRemoteReferences} from './backup-rclone-dependencies.mjs';
import {manualRemoteTypes,rcloneSftpFixed,rcloneCryptFixed,inspectRcloneSection} from './backup-rclone-schema.mjs';
const credentials=['access_key_id','secret_access_key','session_token','pass','bearer_token','known_hosts'];
const runtime=['env_auth',...Object.keys(rcloneSftpFixed)];
const ordered=fields=>Object.fromEntries(Object.entries(fields).sort(([a],[b])=>a.localeCompare(b)));
function location(fields){return ordered(Object.fromEntries(Object.entries(fields).filter(([key])=>!credentials.includes(key)&&!runtime.includes(key))));}
export function rcloneDataIdentity(config,remote){
 const sections=selectRcloneClosure(parseRcloneFile(config,{maxBytes:Infinity}),remote,{maxBytes:Infinity}),root=sections.get(remote);
 if(manualRemoteTypes.includes(root.type))return location(root);
 return [...sections].map(([name,fields])=>{
  const data=location(fields);
  if(!manualRemoteTypes.includes(fields.type)){delete data.remote;delete data.upstreams;data.references=parseRemoteReferences(fields.type,fields);}
  if(fields.type==='union')delete data.cache_time;
  if(fields.type==='crypt'){
   for(const key of Object.keys(rcloneCryptFixed))delete data[key];
   for(const key of ['password','password2'])if(Object.hasOwn(data,key))data[key]=createHash('sha256').update(data[key]).digest('hex');
  }
  return [name,ordered(data)];
 });
}
export function refreshRcloneCredentials(historicalSections,currentSections){
 const result=new Map();
 for(const [name,original] of historicalSections){
  const fields={...original},fresh=currentSections.get(name);
  if(manualRemoteTypes.includes(fields.type)&&fresh?.type===fields.type&&inspectRcloneSection(name,fresh).ready&&JSON.stringify(location(fields))===JSON.stringify(location(fresh))){
   for(const key of credentials){if(Object.hasOwn(fresh,key))fields[key]=fresh[key];else delete fields[key];}
  }
  result.set(name,fields);
 }
 return result;
}
