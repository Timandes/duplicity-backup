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

export function parseId(value,code='invalid_id'){
 if(typeof value!=='string'||!/^[A-Za-z0-9_][A-Za-z0-9_-]{0,99}$/.test(value))fail(code);
 return value;
}

function shortenName(name){
 const prefix=name.trim().slice(0,260);
 return (prefix.isWellFormed()?prefix:prefix.slice(0,-1)).trimEnd();
}
export function defaultSourceName(source,shareLabel){
 const {type,ext}=source;
 if(isOpenWrt(type))return shortenName(openWrtNames[type]+' · '+ext.connection.host);
 if(type==='self-config')return '应用配置';
 if(type==='duplicity-point')return 'Duplicity · '+ext.point;
 if(ext.input?.kind==='upload')return '上传文件';
 const loc=ext.input??ext;
 return shortenName([shareLabel??loc.shareId,loc.path].filter(Boolean).join('/'));
}
export function defaultProcessorName({type,ext}){
 switch(type){
  case 'nop':return 'NOP · 直接传递';
  case 'archive':return ext.direction==='pack'?'JSON 打包':'JSON 解包';
  case 'compression':return ext.direction==='compress'?'gzip 压缩':'gzip 解压';
  case 'encryption':return ext.direction==='encrypt'?'AES-256-GCM 加密':'AES-256-GCM 解密';
  case 'duplicity':return ext.mode==='full-only'?'Duplicity · 仅全量':'Duplicity · 全量与增量';
  case 'chain':return '处理链';
  case 'configuration-validation':return '配置校验';
 }
}
export function defaultTargetName(target,shareLabel){
 const {ext}=target,loc=ext.location;
 if(isOpenWrt(target.type))return shortenName(openWrtNames[target.type]+' · '+ext.connection.host);
 if(!loc)return shortenName(ext.fileName??ext.path??'应用配置');
 const name=loc.kind==='local'?[shareLabel??loc.shareId,loc.path].filter(Boolean).join('/'):loc.kind==='rclone'?loc.remote+':/'+loc.path:loc.url;
 return shortenName(name);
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

export function expand(processor,child){
 const stack=new Set();let count=0;
 function visit(p){
  if(stack.has(p.id))fail('processor_cycle',409);
  if(stack.size>=12||++count>64)fail('processor_limit');
  if(p.type!=='chain')return p;
  stack.add(p.id);
  const nodes=p.ext.nodes.map(n=>({...n,processor:visit(child(n))}));
  stack.delete(p.id);
  return {...p,ext:{...p.ext,nodes}};
 }
 const resolved=visit(processor);
 pipeline(resolved);
 return resolved;
}
export function pipeline(processor){
 const flatten=p=>p.type==='chain'?p.ext.nodes.flatMap(n=>flatten(n.processor)):[p];
 const steps=flatten(processor);
 let input,output;
 for(const {type,ext} of steps){
  if(type==='nop'){
   if(output==='repository-plan')fail('incompatible_processor');
   continue;
  }
  const from=type==='duplicity'||type==='archive'&&ext.direction==='pack'?'files':'blob';
  if(output&&output!==from)fail('incompatible_processor');
  input??=from;
  output=type==='duplicity'?'repository-plan':type==='archive'&&ext.direction==='unpack'?'files':type==='configuration-validation'?'validated-config':'blob';
 }
 return {input,output,steps};
}
export function validateConfigRecipe(steps){
  const format=steps.filter(p=>p.type!=='nop').map(p=>p.type+'-'+p.ext.direction).join('/');
  if(!['archive-pack/encryption-encrypt','archive-pack/compression-compress/encryption-encrypt'].includes(format))fail('incompatible_processor');
}
export function capabilities(task,{sourcesSnapshot,processorSnapshot,targetSnapshot}){
 const target=targetSnapshot.type,{input,output,steps}=pipeline(processorSnapshot);
 const single=sourcesSnapshot.length===1?sourcesSnapshot[0].source.type:null;
 if(sourcesSnapshot.some(({source})=>isOpenWrt(source.type))&&(!isOpenWrt(single)||sourcesSnapshot[0].mountPath))fail('invalid_task');
 if(isOpenWrt(target)&&(task.type!=='restore'||task.schedule?.enabled||task.execution?.overlapPolicy==='replace'))fail('invalid_task');
 if(target==='download'&&task.schedule?.enabled)fail('invalid_schedule');
 if(['self-config','duplicity-point'].includes(single)&&sourcesSnapshot[0].mountPath)fail('invalid_task');
 const {mode}=task.retention;
 if(mode!=='all'&&!(target==='duplicity'&&['chains','age'].includes(mode)||target==='file'&&['files','age'].includes(mode)))fail('invalid_retention');
 if(task.type==='export-config'){
  if(single!=='self-config'||!['file','download'].includes(target))fail('invalid_task');
  validateConfigRecipe(steps);
 }else if(task.type==='restore'){
  if(single!=='duplicity-point'||!(target==='directory'||isOpenWrt(target))||processorSnapshot.type!=='nop')fail('invalid_task');
 }else if(task.type==='backup'){
  for(const {source,mountPath} of sourcesSnapshot){
   if(!isOpenWrt(source.type)&&source.type!=='directory'&&(source.type!=='file'||source.ext.input.kind!=='shared-file'||!mountPath))fail('invalid_task');
  }
  const kind=output??'files';
  if(input&&input!=='files'||!(target==='duplicity'&&kind==='repository-plan'||['file','download'].includes(target)&&kind==='blob'||target==='directory'&&kind==='files'))fail('incompatible_processor');
 }else fail('invalid_task'); // Import is a one-off maintenance operation, never an ordinary task.
}
import {isOpenWrt,openWrtNames} from './backup-openwrt-model.mjs';
