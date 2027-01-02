// Portable test adapters for synthetic engines; production uses Linux anchors.
import fs from 'node:fs/promises';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
export async function syntheticDirectSource(root,path,authorize){
 const source=join(root,path);return {path:source,verify:async(actual=source)=>authorize(actual,'read'),close:async()=>{}};
}
export async function syntheticDirectOutput(root,relative,authorize){
 const final=join(root,relative),path=join(root,'.test-output-'+randomUUID());await fs.mkdir(path,{mode:0o700});let committed=false;
 return {path,verify:()=>authorize(root,'write'),async publish(){await authorize(root,'write');if(await fs.stat(final).catch(()=>null))throw Object.assign(Error(),{code:'target_exists'});await fs.rename(path,final);committed=true;},async close(){if(!committed)await fs.rm(path,{recursive:true,force:true});}};
}
export const syntheticOutputOps={createDirectOutput:syntheticDirectOutput,validateOutputTree:async()=>{}};
