import fs from 'node:fs/promises';
import {join} from 'node:path';
import {assertRelative,stageSource,stageFile} from './backup-files.mjs';
import {serializeConfig} from './backup-config-package.mjs';
import {ensureSpace} from './backup-space.mjs';
import {fail,parseBindings,parseSource} from './backup-model.mjs';
import {isOpenWrt} from './backup-openwrt-model.mjs';

// Runtime handles can contain credentials, paths and private definitions.
export function privateData(kind,handle){
  return Object.defineProperty({kind},'handle',{value:handle});
}

export function checkContext(ctx){
  if(ctx.signal?.aborted||Date.now()>=ctx.deadlineAt)fail('operation_interrupted',409);
}

export function rethrowStagingError(error){
  if(error.code==='ELOOP'||error.code==='ENOTDIR')fail('unsafe_path');
  if(error.code==='ENAMETOOLONG')fail('invalid_path');
  if(error.code==='EDQUOT'||error.code==='ENOSPC')fail('insufficient_space',507);
  if(error.syscall)fail('filesystem_denied',403);
  throw error;
}

export async function privateDirectory(ctx){
  checkContext(ctx);
  const root=await fs.mkdtemp(join(ctx.workspace,'stage-'));
  ctx.defer(()=>fs.rm(root,{recursive:true,force:true}));
  await fs.chmod(root,0o700);
  return root;
}

export async function writePrivate(path,bytes,ctx){
  checkContext(ctx);
  await ensureSpace(ctx.workspace,bytes.length);
  await fs.writeFile(path,bytes,{mode:0o600,flag:'wx',signal:ctx.signal}).catch(error=>{
    checkContext(ctx);
    if(error.code==='ENOSPC'||error.code==='EDQUOT')fail('insufficient_space',507);
    fail('filesystem_denied',403);
  });
  checkContext(ctx);
}

// Parent directories are created only within a fresh, operation-private tree.
export async function mountDestination(root,mountPath){
  const parts=assertRelative(mountPath).split('/'),name=parts.pop();
  for(const part of parts){
    root=join(root,part);
    try{
      await fs.mkdir(root,{mode:0o700});
      await fs.chmod(root,0o700);
    }catch(error){
      if(error.code!=='EEXIST')throw error;
      if(!(await fs.lstat(root)).isDirectory())fail('path_conflict',409);
    }
  }
  const dest=join(root,name);
  try{await fs.lstat(dest);fail('path_conflict',409);}
  catch(error){if(error.code!=='ENOENT')throw error;}
  return dest;
}

async function sharedSource(source,ctx,shares,fileOps){
  const directory=source.type==='directory';
  const {shareId,path}=directory?source.ext:source.ext.input;
  const grant=await shares.resolve(ctx.uid,shareId,'read');
  const expected=join(grant.path,path);
  async function authorize(actual,access){
    checkContext(ctx);
    if(access!=='read'||(actual!==grant.path&&!actual.startsWith(grant.path+'/')))fail('authorization_required',403);
    try{
      if(await shares.authorize(ctx.uid,actual,'read')===false)fail('authorization_required',403);
    }catch{fail('authorization_required',403);}
  }
  const stage=await privateDirectory(ctx);
  const copy=directory?fileOps.stageSource:fileOps.stageFile;
  const {sourcePath}=await copy(grant.path,path,stage,authorize,{signal:ctx.signal});
  await authorize(expected,'read');
  return sourcePath;
}

export function createSources({shares,fileOps={stageSource,stageFile},openwrt}){
  async function read(bindings,ctx){
    checkContext(ctx);
    if(!Array.isArray(bindings))fail('invalid_source');
    parseBindings(bindings.map(({source,...binding})=>{
      if(!source||source.id!==binding.sourceId)fail('invalid_source');
      const {id,revision,...body}=source;
      parseSource(body);
      if(['self-config','duplicity-point'].includes(source.type)&&binding.mountPath)fail('invalid_source');
      return binding;
    }));
    let root;
    for(const {sourceId,source,mountPath} of bindings){
      checkContext(ctx);
      const {type,ext}=source;
      ctx.report({type:'source',sourceId});
      if(isOpenWrt(type)){
        if(bindings.length!==1||mountPath)fail('invalid_source');
        if(!openwrt)fail('openwrt_unsupported',503);
        return privateData('files',{root:await openwrt.capture(source,ctx)});
      }
      if(type==='self-config'){
        if(bindings.length!==1)fail('invalid_source');
        root=await privateDirectory(ctx);
        const bytes=serializeConfig(await ctx.readConfigSnapshot());
        await writePrivate(join(root,'configuration.json'),bytes,ctx);
        return privateData('files',{root,configuration:true});
      }
      if(type==='duplicity-point'||ext.input?.kind==='upload'){
        if(bindings.length!==1)fail('invalid_source');
        const data=type==='duplicity-point'
          ?privateData('files',{root:await ctx.restorePoint(ext)})
          :privateData('blob',{path:await ctx.readUpload(ext.input.uploadId)});
        checkContext(ctx);
        return data;
      }
      if(type!=='directory'&&type!=='file')fail('invalid_source');
      assertRelative(mountPath,{allowEmpty:type==='directory'});
      const staged=await sharedSource(source,ctx,shares,fileOps);
      if(!mountPath)root=staged;
      else{
        root??=await privateDirectory(ctx);
        await fs.rename(staged,await mountDestination(root,mountPath));
      }
    }
    checkContext(ctx);
    return privateData('files',{root});
  }
  return {read:(bindings,ctx)=>read(bindings,ctx).catch(rethrowStagingError)};
}
