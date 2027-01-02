import fs from 'node:fs/promises';
import {constants as C} from 'node:fs';
import {join} from 'node:path';
import {assertRelative} from './backup-files.mjs';
import {fail} from './backup-model.mjs';
import {checkContext,rethrowStagingError} from './backup-sources.mjs';
const flags=C.O_RDONLY|C.O_NONBLOCK|C.O_NOFOLLOW;
const anchored=(h,name='')=>'/proc/self/fd/'+h.fd+(name?'/'+name:'');
const directoryFlags=0x200000|C.O_DIRECTORY|C.O_NOFOLLOW;
async function openPath(path){
 if(!path.startsWith('/'))fail('invalid_path');assertRelative(path.slice(1),{allowEmpty:true});
 let h=await fs.open('/',directoryFlags);
 try{for(const part of path.slice(1).split('/').filter(Boolean)){const next=await fs.open(anchored(h,part),directoryFlags);await h.close();h=next;}return h;}catch(e){await h.close();throw e;}
}
export async function openDirectSource(root,relative,authorize,ctx){
 if(process.platform!=='linux')fail('platform_unsupported',503);
 assertRelative(relative,{allowEmpty:true});let anchor;
 const path=join(root,relative);
 try{
  anchor=await openPath(path);
  const readable=await fs.open(anchored(anchor),C.O_RDONLY|C.O_DIRECTORY);await anchor.close();anchor=readable;
  async function verify(actual=path){
   checkContext(ctx);
   if(await fs.readlink(anchored(anchor))!==path||actual!==path&&!actual.startsWith(path+'/'))fail('unsafe_path');
   if(await authorize(actual,'read')===false)fail('authorization_required',403);
   checkContext(ctx);
  }
  async function open(relative,dir=false){
   assertRelative(relative,{allowEmpty:true});await verify();let parent=await fs.open(anchored(anchor),directoryFlags&~C.O_NOFOLLOW);
   try{
    const parts=relative.split('/').filter(Boolean);
    for(const [i,part] of parts.entries()){
     const last=i===parts.length-1,next=await fs.open(anchored(parent,part),last&&!dir?flags:directoryFlags);
     await parent.close();parent=next;
    }
    const actual=await fs.readlink(anchored(parent));
    if(actual!==join(path,relative))fail('unsafe_path');await verify(actual);
    const stat=await parent.stat();if(!stat.isDirectory()&&(!stat.isFile()||stat.nlink!==1))fail('unsafe_path');
    const h=parent;parent=null;return {file:h,stat,actual};
   }finally{await parent?.close();}
  }
  async function* content(relative){
   let item;
   try{item=await open(relative);if(!item.stat.isFile())fail('unsafe_path');
    const verifyFile=async()=>{const actual=await fs.readlink(anchored(item.file));if(actual!==item.actual)fail('unsafe_path');await verify(actual);};
    while(true){await verifyFile();if((await item.file.stat()).nlink!==1)fail('unsafe_path');
     const buffer=Buffer.allocUnsafe(64*1024),{bytesRead}=await item.file.read(buffer,0,buffer.length,null);if(!bytesRead)break;yield buffer.subarray(0,bytesRead);}
    const after=await item.file.stat();if(after.size!==item.stat.size||after.ctimeMs!==item.stat.ctimeMs)fail('unsafe_path');await verifyFile();
   }catch(e){rethrowStagingError(e);}finally{await item?.file.close();}
  }
  async function* walk(relative,mount,depth){
   if(depth>128)fail('size_limit',413);let item,dir;
   try{
    item=await open(relative,true);dir=await fs.opendir(anchored(item.file));
    for await(const entry of dir){
     assertRelative(entry.name);const sub=relative?relative+'/'+entry.name:entry.name,logical=mount?mount+'/'+entry.name:entry.name;
     const child=await open(sub);const {stat}=child;await child.file.close();
     if(stat.isDirectory()){yield {type:'directory',path:logical};yield* walk(sub,logical,depth+1);}
     else yield {type:'file',path:logical,size:stat.size,open:()=>content(sub)};
    }
   }catch(e){rethrowStagingError(e);}finally{await item?.file.close();}
  }
  await verify();
  return {path,fd:anchor.fd,verify,entries:mount=>walk('',mount,0),openFile:content,close:()=>anchor.close()};
 }catch(e){await anchor?.close();rethrowStagingError(e);}
}

export async function* sourceEntries(bindings,shares,ctx){
 const ancestors=new Set();
 for(const {source,mountPath} of bindings){
  const parts=mountPath.split('/').filter(Boolean),count=source.type==='directory'?parts.length:parts.length-1;
  for(let n=1;n<=count;n++){const path=parts.slice(0,n).join('/');if(!ancestors.has(path)){ancestors.add(path);yield {type:'directory',path,synthetic:true};}}
  const loc=source.type==='directory'?source.ext:source.ext.input,grant=await shares.resolve(ctx.uid,loc.shareId,'read');
  const authorize=async(actual,mode)=>{
   checkContext(ctx);if((await shares.resolve(ctx.uid,loc.shareId,'read')).path!==grant.path)fail('authorization_required',403);
   if(actual!==grant.path&&!actual.startsWith(grant.path+'/'))fail('authorization_required',403);
   if(await shares.authorize(ctx.uid,actual,mode)===false)fail('authorization_required',403);
  };
  if(source.type==='directory'){
   const h=await openDirectSource(grant.path,loc.path,authorize,ctx);
   try{yield* h.entries(mountPath);}finally{await h.close();}
  }else{
   const parts=loc.path.split('/'),name=parts.pop(),h=await openDirectSource(grant.path,parts.join('/'),authorize,ctx);
   try{yield {type:'file',path:mountPath,open:()=>h.openFile(name)};}finally{await h.close();}
  }
 }
}
