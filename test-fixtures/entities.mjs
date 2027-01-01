export const entity=(type,fields={},name=type)=>({name,type,ext:{schemaVersion:1,...fields}});
export const directory=(path='photos',shareId='share-a')=>entity('directory',{shareId,path});
export const local=(path='archive',shareId='share-a')=>entity('duplicity',{location:{kind:'local',shareId,path}});
export const duplicity=(overrides={})=>entity('duplicity',{
 mode:'full-and-incremental',compression:true,volumeSizeMiB:200,fullIfOlderThan:'1W',encryption:{enabled:false},...overrides
});
export const chain=(...ids)=>entity('chain',{nodes:ids.map((processorId,i)=>({nodeId:'node-'+i,processorId}))});
export const taskBody=(sourceId,processorId,targetId,patch={})=>({
 ...entity('backup',{sources:[{sourceId,mountPath:''}]},'照片'),processorId,targetId,...patch
});
export async function backupEntities(store,{source=directory(),processor=duplicity(),target=local(),patch}={}){
 const a=await store.createSource(source),b=await store.createProcessor(processor),c=await store.createTarget(target);
 const body=taskBody(a.id,b.id,c.id,patch);
 return {source:a,processor:b,target:c,body,task:await store.createTask(body)};
}
