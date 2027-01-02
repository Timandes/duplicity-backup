import {fail,parseBindings,parseSource,parseTarget} from './backup-model.mjs';
import {validateProcessorSnapshot,validateConfigRecipe} from './backup-store.mjs';

// Public plans contain capabilities and redacted command descriptions only.
// The immutable admitted definition is private, never an executable shell string.
export function compileExecutionPlan(generation,{forceFull=false,sourceGeneration}={}){
 const g=structuredClone(generation),bindings=g.sourcesSnapshot;
 parseBindings(bindings.map(({source,...binding})=>{
  if(!source||source.id!==binding.sourceId)fail('invalid_source');
  const {id,revision,...body}=source;parseSource(body);return binding;
 }));
 const {steps,input,output}=validateProcessorSnapshot(g.processorSnapshot);
 const {id,revision,...body}=g.targetSnapshot,target=parseTarget(body);
 const effective=steps.filter(s=>s.type!=='nop'),single=bindings.length===1?bindings[0]:null;
 const unsupported=()=>fail('execution_capability_unavailable',409);
 let mode='stream';
 if(single?.source.type==='duplicity-point'){
  if(target.type!=='directory'||effective.length||!sourceGeneration)unsupported();
  mode='native-restore';
 }else if(target.type==='duplicity'){
  if(!single||single.source.type!=='directory'||single.mountPath||effective.length!==1||effective[0].type!=='duplicity')unsupported();
  mode='native-backup';
 }else if(target.type==='directory'){
  if(effective.length)unsupported();
  mode='tree-copy';
 }else if(!['file','download'].includes(target.type)||output!=='blob'||input!=='files')unsupported();
 if(bindings.some(b=>b.source.type==='self-config')){
  if(!single||single.mountPath)unsupported();validateConfigRecipe(steps);
 }
 const resources=bindings.map(b=>({sourceId:b.sourceId,type:b.source.type,mountPath:b.mountPath,
  access:b.source.type==='directory'||b.source.type==='file'?'original-path':b.source.type==='self-config'?'bounded-control':'repository'}));
 const publicLocation=loc=>loc&&Object.fromEntries(Object.entries(loc).filter(([key])=>key!=='credentials'));
 resources.forEach((resource,i)=>{const source=bindings[i].source;resource.location=source.type==='directory'?{shareId:source.ext.shareId,path:source.ext.path}:source.type==='file'?source.ext.input:undefined;});
 resources.push({role:'target',type:target.type,location:publicLocation(target.ext.location??(target.type==='directory'?{shareId:target.ext.shareId,path:target.ext.path}:undefined))});
 const operations=effective.map(s=>({type:s.type,program:s.type==='duplicity'?'duplicity':'internal-stream',direction:s.ext.direction,
  ...(s.type==='duplicity'?{full:forceFull||s.ext.mode==='full-only',compression:s.ext.compression,volumeSizeMiB:s.ext.volumeSizeMiB,fullIfOlderThan:s.ext.fullIfOlderThan}:{} )}));
 if(mode==='native-restore')operations.push({type:'restore',program:'duplicity',point:single.source.ext.point});
 if(!mode.startsWith('native'))operations.push({type:target.type,program:target.type==='file'&&target.ext.location.kind!=='local'?'rclone':'target-writer'});
 for(const operation of operations){
  if(operation.type==='duplicity'){
   const settings=effective.find(p=>p.type==='duplicity').ext;
   operation.arguments=[operation.full?'full':'backup','--full-if-older-than',settings.fullIfOlderThan,'--volsize',String(settings.volumeSizeMiB),
    ...(!settings.compression?['--no-compression']:[]),...(!settings.encryption.enabled?['--no-encryption']:[]),
    '--archive-dir','$ENGINE_CACHE','--tempdir','$ENGINE_TMP','$SOURCE_ORIGINAL','$TARGET_REPOSITORY'];
  }
 }
 const plan={version:1,generationId:g.id,mode,resources,steps:operations,
  connections:operations.slice(1).map((_,i)=>({from:i,to:i+1,transport:'bounded-stream'})),
  locks:[{taskId:sourceGeneration?.taskId??g.taskId,generationId:sourceGeneration?.id??g.id}],
  confirmation:{target:target.type,allStepsRequired:true},cleanup:[{type:'close-resources'}],
  engineWorkFiles:mode.startsWith('native')?['temporary-volumes','signature-cache']:[]};
 Object.defineProperty(plan,'definition',{value:{generation:g,steps,forceFull,sourceGeneration:sourceGeneration&&structuredClone(sourceGeneration)}});
 return plan;
}
