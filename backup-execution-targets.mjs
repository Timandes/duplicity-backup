import fs from 'node:fs/promises';
import {constants as C} from 'node:fs';
import {createHash,randomUUID,randomBytes} from 'node:crypto';
import {join} from 'node:path';
import {checkContext} from './backup-sources.mjs';
import {fail} from './backup-model.mjs';
import {assertRelative,createDirectOutput} from './backup-files.mjs';
import {createFileTransport} from './backup-file-transport.mjs';
import {ensureSpace} from './backup-space.mjs';
const receipt=kind=>({kind,completed:true,artifactId:randomUUID(),completedAt:new Date().toISOString()});

async function parentAt(root,relative,{create=false}={}){
 assertRelative(relative,{allowEmpty:true});let h=await fs.open('/proc/self/fd/'+root,C.O_RDONLY|C.O_DIRECTORY);
 try{for(const part of relative.split('/').filter(Boolean)){
   const name='/proc/self/fd/'+h.fd+'/'+part;
   let made=false;if(create)try{await fs.mkdir(name,{mode:0o700});made=true;}catch(e){if(e.code!=='EEXIST')throw e;}
   const next=await fs.open(name,C.O_RDONLY|C.O_DIRECTORY|C.O_NOFOLLOW);if(made)await next.chmod(0o700);await h.close();h=next;
  }return h;
 }catch(e){await h.close();throw e;}
}
export async function writeEntries(entries,fd,ctx,verify=async()=>{}){
 for await(const entry of entries){
  checkContext(ctx);await verify();assertRelative(entry.path);
  const parts=entry.path.split('/'),name=parts.pop(),parent=await parentAt(fd,parts.join('/'),{create:true});let file;
  try{const target='/proc/self/fd/'+parent.fd+'/'+name;
   if(entry.type==='directory'){
    try{await fs.mkdir(target,{mode:0o700});const h=await fs.open(target,C.O_RDONLY|C.O_DIRECTORY|C.O_NOFOLLOW);try{await h.chmod(0o700);}finally{await h.close();}}catch(e){if(!entry.synthetic||e.code!=='EEXIST')throw e;const st=await fs.lstat(target);if(!st.isDirectory())fail('unsafe_path');}
   }else if(entry.type==='file'){
    file=await fs.open(target,C.O_WRONLY|C.O_CREAT|C.O_EXCL|C.O_NOFOLLOW,0o600);
    for await(const chunk of entry.open()){checkContext(ctx);await verify();await ensureSpace('/proc/self/fd/'+parent.fd,chunk.length);await file.writeFile(chunk);}
    await file.sync();
   }else fail('unsafe_path');
  }finally{await file?.close();await parent.close();}
 }
}
export async function validateOutputTree(fd,ctx){
 async function walk(parent,depth){
  if(depth>128)fail('size_limit',413);const dir=await fs.opendir('/proc/self/fd/'+parent);
  for await(const entry of dir){checkContext(ctx);const full='/proc/self/fd/'+parent+'/'+entry.name,stat=await fs.lstat(full);
   if(stat.isDirectory()){const h=await fs.open(full,C.O_RDONLY|C.O_DIRECTORY|C.O_NOFOLLOW);try{await walk(h.fd,depth+1);}finally{await h.close();}}
   else if(!stat.isFile()||stat.nlink!==1)fail('unsafe_path');
  }
 }
 await walk(fd,0);
}
export function createExecutionTargets({engine,shares,fileOps={},downloadDir,clock=Date.now}={}){
 const files=createFileTransport({engine,shares,fileOps,clock}),downloads=new Map();
 async function remove(token){const row=downloads.get(token);if(!row)return;downloads.delete(token);clearTimeout(row.timer);await fs.unlink(row.path).catch(()=>{});}
 async function directory(definition,ctx,write){
  const loc=definition.ext,grant=await shares.resolve(ctx.uid,loc.shareId,'write');
  const authorize=async(actual,permission)=>{
   checkContext(ctx);if((await shares.resolve(ctx.uid,loc.shareId,'write')).path!==grant.path)fail('authorization_required',403);
   if(actual!==grant.path&&!actual.startsWith(grant.path+'/'))fail('authorization_required',403);
   if(await shares.authorize(ctx.uid,actual,permission)===false)fail('authorization_required',403);
  };
  const output=await (fileOps.createDirectOutput??createDirectOutput)(grant.path,loc.path,authorize,ctx);
  try{await write(output);await output.verify();await output.publish();return receipt('directory');}
  finally{await output.close();}
 }
 return {
  files,
  writeFile:(location,bytes,ctx)=>files.writeStream(location,bytes,ctx),
  writeTree:(target,entries,ctx)=>directory(target,ctx,out=>writeEntries(entries,out.fd,ctx,out.verify)),
  restoreInto:(target,ctx,restore)=>directory(target,ctx,async out=>{await ensureSpace(out.path);await restore(out.path);await ensureSpace(out.path);await out.verify();await (fileOps.validateOutputTree??validateOutputTree)(out.fd,ctx);}),
  async download(fileName,bytes,ctx){
   checkContext(ctx);if(!Number.isSafeInteger(ctx.uid)||ctx.uid<0)fail('authorization_required',403);
   await fs.mkdir(downloadDir,{recursive:true,mode:0o700});const dir=await fs.lstat(downloadDir);
   if(!dir.isDirectory()||dir.uid!==process.getuid()||(dir.mode&0o777)!==0o700)fail('storage_unavailable',503);
   const artifactId=randomUUID(),path=join(downloadDir,artifactId),token=randomBytes(32).toString('base64url');let output;
   try{output=await fs.open(path,C.O_WRONLY|C.O_CREAT|C.O_EXCL|C.O_NOFOLLOW,0o600);let size=0;const hash=createHash('sha256');
    for await(const chunk of bytes){checkContext(ctx);await ensureSpace(downloadDir,chunk.length);hash.update(chunk);size+=chunk.length;await output.writeFile(chunk);}
    await output.sync();const st=await output.stat();await output.close();output=null;checkContext(ctx);
    const now=clock(),expires=now+900000,timer=setTimeout(()=>remove(token),900000);timer.unref();
    downloads.set(token,{uid:ctx.uid,fileName,path,size,digest:hash.digest('hex'),expires,timer,ino:st.ino,dev:st.dev,ctime:st.ctimeMs});
    return {kind:'download',completed:true,artifactId,fileName,size,downloadToken:token,completedAt:new Date(now).toISOString(),expiresAt:new Date(expires).toISOString()};
   }catch(e){await output?.close();await fs.unlink(path).catch(()=>{});throw e;}
  },
  async readDownload(uid,token){
   const row=downloads.get(token),missing=()=>fail('download_not_found',404);
   if(!row||row.uid!==uid||row.expires<=clock())missing();let file;
   try{file=await fs.open(row.path,C.O_RDONLY|C.O_NOFOLLOW);const st=await file.stat();
    if(!st.isFile()||st.nlink!==1||st.uid!==process.getuid()||(st.mode&0o777)!==0o600||st.ino!==row.ino||st.dev!==row.dev||st.size!==row.size||st.ctimeMs!==row.ctime)missing();
    const hash=createHash('sha256');let size=0;while(true){const b=Buffer.allocUnsafe(65536),r=await file.read(b,0,b.length,size);if(!r.bytesRead)break;size+=r.bytesRead;hash.update(b.subarray(0,r.bytesRead));}
    if(size!==row.size||hash.digest('hex')!==row.digest||(await file.stat()).ctimeMs!==row.ctime||row.expires<=clock()||!downloads.has(token))missing();
    return {fileName:row.fileName,size:row.size,file};
   }catch{await file?.close();missing();}
  },
  close:()=>Promise.all([...downloads.keys()].map(remove)),
 };
}
