import {serializeRclone} from './backup-rclone-format.mjs';
import {inspectRcloneSection,validRemoteName} from './backup-rclone-schema.mjs';
const reject=(code='invalid_rclone_reference')=>{throw Object.assign(new Error(code),{code,status:code==='rclone_dependency_missing'||code==='rclone_not_ready'?409:400});};
// SpaceSepList uses CSV quoting (doubled double quotes), with a space delimiter.
function splitUpstreams(value){
 const items=[];let i=0;
 while(i<value.length){
  while(value[i]===' ')i++;if(i===value.length)break;
  let token='';
  if(value[i]==='"'){
   i++;let closed=false;
   while(i<value.length){const c=value[i++];if(c==='"'){if(value[i]==='"'){token+='"';i++;}else{closed=true;break;}}else token+=c;}
   if(!closed||i<value.length&&value[i]!==' ')reject();
  }else{while(i<value.length&&value[i]!==' '){if(value[i]==='"')reject();token+=value[i++];}}
  if(!token)reject();items.push(token);
 }
 return items;
}
export function parseRemoteReferences(type,fields){
 if(!['alias','crypt','union','combine'].includes(type))return [];
 const field=['alias','crypt'].includes(type)?'remote':'upstreams',value=fields[field]??'';
 if(typeof value!=='string'||/[\x00-\x1f\x7f]/.test(value))reject();
 if(!value.trim())reject();
 const items=field==='remote'?[value]:splitUpstreams(value),mounts=new Set();
 const refs=items.map(item=>{
  let mount;
  if(type==='combine'){
   const equals=item.indexOf('=');if(equals<=0)reject();mount=item.slice(0,equals);item=item.slice(equals+1);
   if(!mount.trim()||/[\/\\]/.test(mount)||['.','..'].includes(mount)||mounts.has(mount))reject();mounts.add(mount);
  }
  const colon=item.indexOf(':'),name=item.slice(0,colon);if(colon<1||!validRemoteName(name))reject();
  let path=item.slice(colon+1),flags=[];
  if(type==='union'){const flag=/:(ro|nc|writeback)$/.exec(path);if(flag){flags=[flag[1]];path=path.slice(0,-flag[0].length);}}
  return {name,path,field,flags,...(mount===undefined?{}:{mount})};
 });
 if(type==='union'&&(refs.length<2||refs.filter(ref=>ref.flags.includes('writeback')).length>1))reject();
 return refs;
}
export function analyzeRcloneDependencies(sections){
 const graph=new Map();
 for(const [name,fields] of sections){
  let dependencies=[],local=inspectRcloneSection(name,fields);
  try{dependencies=parseRemoteReferences(fields.type,fields);}catch{local={importable:false,ready:false,reason:'invalid_rclone_reference'};}
  graph.set(name,{...local,dependencies,dependents:[],missing:[],cycle:[]});
 }
 for(const [name,node] of graph)for(const ref of node.dependencies){const target=graph.get(ref.name);if(target&&!target.dependents.includes(name))target.dependents.push(name);}
 const done=new Set(),active=new Map();
 for(const root of graph.keys()){
  if(done.has(root))continue;
  const stack=[{name:root,index:0}];active.set(root,0);
  while(stack.length){
   const frame=stack.at(-1),node=graph.get(frame.name);
   if(frame.index<node.dependencies.length){
    const child=node.dependencies[frame.index++].name;
    if(!graph.has(child)){node.missing.push(child);continue;}
    if(active.has(child)){
     const cycle=stack.slice(active.get(child)).map(f=>f.name).concat(child);
     for(const name of cycle){const n=graph.get(name);n.cycle=cycle;n.ready=false;n.reason='rclone_dependency_cycle';}
    }else if(!done.has(child)){active.set(child,stack.length);stack.push({name:child,index:0});}
   }else{
    const missing=new Set(node.missing);
    for(const name of new Set(node.dependencies.map(ref=>ref.name))){const child=graph.get(name);if(!child||!done.has(name))continue;
     for(const absent of child.missing)missing.add(absent);if(child.cycle.length&&!node.cycle.length)node.cycle=child.cycle;
     if(!child.ready){node.ready=false;if(!node.reason)node.reason=child.reason;}
    }
    node.missing=[...missing].sort();node.dependents.sort();
    if(node.cycle.length){node.ready=false;node.reason='rclone_dependency_cycle';}
    else if(node.missing.length){node.ready=false;node.reason='rclone_dependency_missing';}
    active.delete(frame.name);done.add(frame.name);stack.pop();
   }
  }
 }
 return graph;
}
export function selectRcloneClosure(sections,root,{requireReady=true,maxBytes=65536,graph}={}){
 if(!sections.has(root))reject('rclone_remote_missing');
 const analysis=graph??analyzeRcloneDependencies(sections),selected=new Set(),todo=[root];
 while(todo.length){const name=todo.pop();if(selected.has(name))continue;selected.add(name);const node=analysis.get(name);
  if(node.cycle.length)reject('rclone_dependency_cycle');if(node.missing.length)reject('rclone_dependency_missing');
  if(!node.importable)reject(node.reason);if(requireReady&&!node.ready)reject(node.reason||'rclone_not_ready');
  for(const ref of node.dependencies)todo.push(ref.name);
 }
 const closure=new Map([...selected].sort().map(name=>[name,sections.get(name)]));
 if(new TextEncoder().encode(serializeRclone(closure)).length>maxBytes)reject('rclone_snapshot_too_large');
 return closure;
}
