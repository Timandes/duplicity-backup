import {isOpenWrt} from './backup-openwrt-model.mjs';
import {fail} from './backup-model.mjs';
import {checkContext,privateData} from './backup-sources.mjs';
import {openDirectSource,sourceEntries} from './backup-direct-source.mjs';
import {transformStream} from './backup-stream-codecs.mjs';

export async function executePlan(plan,ctx,{shares,targets,sinks,openSource=openDirectSource,readEntries=sourceEntries,openwrt}={}){
 if(plan?.version!==1||!plan.definition)fail('invalid_operation');
 checkContext(ctx);
 const {generation:g,steps,sourceGeneration}=plan.definition,target=g.targetSnapshot;
 if(plan.mode==='native-backup'){
  const {source}=g.sourcesSnapshot[0];
  if(isOpenWrt(source.type)){
   if(!openwrt)fail('openwrt_unsupported',503);
   const root=await openwrt.capture(source,ctx),guard=await openSource(root,'',async actual=>{checkContext(ctx);if(actual!==root&&!actual.startsWith(root+'/'))fail('unsafe_path');},ctx);
   try{await guard.verify();const input=privateData('files',{root:guard.path,sourceFd:guard.fd,sourceCheck:guard.verify,controlSnapshot:true}),settings=steps.find(p=>p.type==='duplicity').ext;
    return await targets.write(target,privateData('repository-plan',{input,settings}),{...ctx,forceFull:plan.definition.forceFull});
   }finally{await guard.close();}
  }
  const loc=source.ext,grant=await shares.resolve(ctx.uid,loc.shareId,'read');
  const authorize=async(actual,permission)=>{
   checkContext(ctx);if((await shares.resolve(ctx.uid,loc.shareId,'read')).path!==grant.path)fail('authorization_required',403);
   if(actual!==grant.path&&!actual.startsWith(grant.path+'/'))fail('authorization_required',403);
   if(await shares.authorize(ctx.uid,actual,permission)===false)fail('authorization_required',403);
  };
  const input=await openSource(grant.path,loc.path,authorize,ctx);
  try{
   await input.verify();const data=privateData('files',{root:input.path,sourceFd:input.fd,sourceCheck:input.verify});
   const settings=steps.find(p=>p.type==='duplicity').ext;
   return await targets.write(target,privateData('repository-plan',{input:data,settings}),{...ctx,forceFull:plan.definition.forceFull});
  }finally{await input.close();}
 }
 if(plan.mode==='native-control-restore'){
  const ext=g.sourcesSnapshot[0].source.ext;
  const data=await targets.read(sourceGeneration.targetSnapshot,ext.point,{...ctx,generation:sourceGeneration});
  return targets.write(target,data,ctx);
 }
 if(plan.mode==='native-restore'){
  const ext=g.sourcesSnapshot[0].source.ext;
  return sinks.restoreInto(target,ctx,async destination=>{
   const result=await targets.restoreInto(sourceGeneration.targetSnapshot,ext.point,destination,{...ctx,generation:sourceGeneration});
   if(result?.completed!==true)fail('publication_uncertain',409);
  });
 }
 const configuration=g.sourcesSnapshot[0]?.source.type==='self-config'?await ctx.readConfigSnapshot():null;
 const input=configuration?{kind:'files',configuration}:{kind:'files',entries:isOpenWrt(g.sourcesSnapshot[0]?.source.type)?openwrt.entries(g.sourcesSnapshot[0].source,ctx):readEntries(g.sourcesSnapshot,shares,ctx)};
 if(plan.mode==='tree-copy')return sinks.writeTree(target,input.entries,ctx);
 const result=await transformStream(input,steps,ctx);
 try{
  checkContext(ctx);
  if(target.type==='directory'&&result.kind==='files'&&!configuration)return await sinks.writeTree(target,result.entries,ctx);
  if(result.kind!=='blob'||configuration&&!result.encrypted)fail('incompatible_processor');
  if(target.type==='file')return await sinks.writeFile(target.ext.location,result.bytes,ctx);
  if(target.type==='download')return await sinks.download(target.ext.fileName,result.bytes,ctx);
  fail('execution_capability_unavailable',409);
 }finally{await result.close();}
}
