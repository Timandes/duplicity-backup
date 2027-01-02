import {duplicityArguments,duplicityOptions,streamFileCommand,rcloneFileArguments,gzipOptions} from './backup-execution-commands.mjs';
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
  if(input!=='files'||output!=='files')unsupported();
  mode=effective.length?'stream':'tree-copy';
 }else if(!['file','download'].includes(target.type)||output!=='blob'||input!=='files')unsupported();
 if(bindings.some(b=>b.source.type==='self-config')){
  if(!single||single.mountPath)unsupported();validateConfigRecipe(steps);
 }
 const resources=bindings.map(b=>({sourceId:b.sourceId,type:b.source.type,mountPath:b.mountPath,
  access:b.source.type==='directory'||b.source.type==='file'?'original-path':b.source.type==='self-config'?'bounded-control':'repository'}));
 const publicLocation=loc=>loc&&Object.fromEntries(Object.entries(loc).filter(([key])=>key!=='credentials'));
 resources.forEach((resource,i)=>{const source=bindings[i].source;resource.location=source.type==='directory'?{shareId:source.ext.shareId,path:source.ext.path}:source.type==='file'?source.ext.input:undefined;});
 resources.push({role:'target',type:target.type,location:publicLocation(target.ext.location??(target.type==='directory'?{shareId:target.ext.shareId,path:target.ext.path}:undefined))});
 if(mode==='native-restore')resources.push({role:'source-repository',type:'duplicity',location:publicLocation(sourceGeneration.targetSnapshot.ext.location)});
 const operations=effective.map(s=>({type:s.type,program:s.type==='duplicity'?'duplicity':'internal-stream',direction:s.ext.direction,
  ...(s.type==='duplicity'?{full:forceFull||s.ext.mode==='full-only',compression:s.ext.compression,volumeSizeMiB:s.ext.volumeSizeMiB,fullIfOlderThan:s.ext.fullIfOlderThan}:{} )}));
 if(mode==='native-restore')operations.push({type:'restore',program:'duplicity',point:single.source.ext.point});
 if(!mode.startsWith('native'))operations.push({type:target.type,program:target.type==='file'&&target.ext.location.kind!=='local'?'rclone':'target-writer'});
 for(const [index,operation] of operations.entries()){
  if(operation.type==='compression')operation.options=gzipOptions(effective[index].ext.level);
  if(['duplicity','restore'].includes(operation.type)){
   const original=operation.type==='restore'?sourceGeneration:g;
   const settings=validateProcessorSnapshot(original.processorSnapshot).steps.find(p=>p.type==='duplicity').ext;
   operation.arguments=duplicityArguments({operation:operation.type==='restore'?'restore':'backup',generation:{id:original.id,target:original.targetSnapshot.ext.location,options:duplicityOptions(settings)},cache:'$ENGINE_CACHE',tmp:'$ENGINE_TMP',source:'$SOURCE_ORIGINAL',repository:operation.type==='restore'?'$SOURCE_REPOSITORY':'$TARGET_REPOSITORY',destination:'$TARGET_NEW_DIRECTORY',time:single.source.ext.point,forceFull:forceFull||settings.mode==='full-only',directSource:true});
  }
  if(operation.program==='rclone'){
   operation.commands=['stream-capabilities','stream-upload','read','stream-publish','list','read'].map(op=>({operation:op,arguments:rcloneFileArguments(streamFileCommand(op,{root:'$TARGET_ARTIFACT_NAMESPACE',stage:'$OWNED_DATA_OBJECT',name:op==='stream-publish'?'$OWNED_COMPLETION_MARKER':'$OWNED_DATA_OBJECT',size:'$BYTE_COUNT'}),'$REMOTE_CONFIG')}));
   operation.requires={PutStream:true};
  }
 }
 const plan={version:1,generationId:g.id,mode,resources,steps:operations,
  connections:operations.slice(1).map((_,i)=>({from:i,to:i+1,transport:'bounded-stream'})),
  locks:[{taskId:sourceGeneration?.taskId??g.taskId,generationId:sourceGeneration?.id??g.id}],
  confirmation:{target:target.type,allStepsRequired:true},cleanup:[{type:'close-resources'},...(operations.some(o=>o.program==='rclone')?[{type:'remote-owned-objects',on:'failure',timeoutSeconds:10,arguments:rcloneFileArguments(streamFileCommand('stream-delete',{root:'$TARGET_ARTIFACT_NAMESPACE',stage:'$OWNED_DATA_OR_MARKER'}),'$REMOTE_CONFIG')}]:[])],
  engineWorkFiles:mode.startsWith('native')?['temporary-volumes','signature-cache']:[]};
 Object.defineProperty(plan,'definition',{value:{generation:g,steps,forceFull,sourceGeneration:sourceGeneration&&structuredClone(sourceGeneration)}});
 return plan;
}
