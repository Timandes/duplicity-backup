import {duplicityOptions} from './backup-execution-commands.mjs';
import fs from 'node:fs/promises';
import {constants} from 'node:fs';
import {dirname,isAbsolute,join} from 'node:path';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {isDeepStrictEqual as equal} from 'node:util';
import {fail,parseId,parseProcessor,parseRetention,parseTarget} from './backup-model.mjs';
import {validatePrivateSnapshot,validateProcessorSnapshot} from './backup-store.mjs';
import {checkContext,privateData,privateDirectory,rethrowStagingError} from './backup-sources.mjs';
import {openLocalRepository,publishRestore} from './backup-files.mjs';
import {copyPrivateBlob,createFileTransport} from './backup-file-transport.mjs';
import {collectionDigest} from './backup-retention.mjs';
import {ensureSpace} from './backup-space.mjs';
import {isOpenWrt,categoryFor} from './backup-openwrt-model.mjs';

const within=(root,path)=>path===root||path.startsWith(root+'/');
const accepts={file:'blob',download:'blob',directory:'files',duplicity:'repository-plan','application-config':'validated-config'};
const incompatible=()=>fail('incompatible_processor');
const changed=()=>fail('retention_changed',409);
const missing=()=>fail('download_not_found',404);

function definition(target,ctx){
  checkContext(ctx);
  const {id,revision,...body}=target;
  const parsed=parseTarget(body);
  if(ctx.generation?.targetSnapshot&&!equal(ctx.generation.targetSnapshot,target))fail('invalid_target');
  return parsed;
}

function checkData(type,data){
  if(data?.kind!==(isOpenWrt(type)?'files':accepts[type])||!data.handle||data.handle.configuration||data.handle.content==='configuration')incompatible();
  if(data.kind==='files'&&(typeof data.handle.root!=='string'||!isAbsolute(data.handle.root)))incompatible();
  if(data.kind==='blob'&&(typeof data.handle.path!=='string'||!isAbsolute(data.handle.path)))incompatible();
  if(type==='duplicity')checkData('directory',data.handle.input);
}

function downloads(directory,clock){
  const records=new Map(),ttl=15*60*1000;
  async function remove(token){
    const entry=records.get(token);
    if(!entry)return;
    records.delete(token);
    clearTimeout(entry.timer);
    await fs.rm(entry.path,{force:true});
  }
  return {
    async publish(fileName,path,ctx){
      if(!Number.isSafeInteger(ctx.uid)||ctx.uid<0)fail('authorization_required',403);
      if(!directory||!isAbsolute(directory))fail('storage_unavailable',503);
      const made=await fs.mkdir(directory,{recursive:true,mode:0o700});
      if(made)await fs.chmod(directory,0o700);
      const dir=await fs.lstat(directory);
      if(!dir.isDirectory()||dir.uid!==process.geteuid()||(dir.mode&0o7777)!==0o700)fail('storage_unavailable',503);
      const token=randomBytes(32).toString('base64url'),artifactId=randomUUID(),dest=join(directory,artifactId);
      await ensureSpace(directory,(await fs.lstat(path)).size);
      const output=await fs.open(dest,'wx',0o600);
      try{
        const {size,digest}=await copyPrivateBlob(path,ctx,output);
        const stat=await output.stat();
        if(stat.size!==size)fail('filesystem_denied',403);
        await output.close();
        checkContext(ctx);
        const now=clock(),expires=now+ttl;
        const timer=setTimeout(()=>remove(token).catch(()=>{}),ttl);
        timer.unref();
        records.set(token,{path:dest,uid:ctx.uid,expires,timer,fileName,size,digest,ino:stat.ino,dev:stat.dev,ctimeMs:stat.ctimeMs});
        return {kind:'download',completed:true,artifactId,fileName,size,downloadToken:token,
          completedAt:new Date(now).toISOString(),expiresAt:new Date(expires).toISOString()};
      }catch(error){
        await output.close();
        await fs.rm(dest,{force:true});
        throw error;
      }
    },
    async readDownload(uid,token){
      const record=records.get(token);
      if(!record||record.uid!==uid)missing();
      if(clock()>=record.expires){await remove(token);missing();}
      const file=await fs.open(record.path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK).catch(missing);
      try{
        const s=await file.stat();
        if(!s.isFile()||s.uid!==process.geteuid()||s.nlink!==1||(s.mode&0o7777)!==0o600||
           s.ino!==record.ino||s.dev!==record.dev||s.size!==record.size||s.ctimeMs!==record.ctimeMs||clock()>=record.expires||!records.has(token))missing();
        // Consecutive writes can share a ctime tick. Validate the pinned bytes
        // against publication, without advancing the returned handle's cursor.
        const hash=createHash('sha256');let size=0;
        for await(const bytes of file.createReadStream({start:0,autoClose:false})){
          size+=bytes.length;if(size>record.size)missing();hash.update(bytes);
        }
        if(size!==record.size||hash.digest('hex')!==record.digest||(await file.stat()).ctimeMs!==s.ctimeMs||clock()>=record.expires||!records.has(token))missing();
        return {fileName:record.fileName,size:record.size,file};
      }catch{await file.close();missing();}
    },
    close:()=>Promise.all([...records.keys()].map(remove)),
  };
}

function settingsFor(generation){
  const {steps}=validateProcessorSnapshot(generation.processorSnapshot);
  if(steps.at(-1)?.type!=='duplicity')incompatible();
  return steps.at(-1).ext;
}

function expired(versions,policy,now){
  if(policy.mode==='all')return [];
  if(policy.mode==='files')return versions.slice(policy.count);
  const days=Number(policy.age.slice(0,-1))*({D:1,W:7,M:30,Y:365})[policy.age.at(-1)];
  return versions.slice(1).filter(v=>Date.parse(v.completedAt)<now-days*86400000);
}

export function createTargets({store,engine,shares,rcloneConfig,fileOps={},clock=Date.now,openwrt,
  downloadDir=store?.stateDir&&join(store.stateDir,'downloads')}={}){
  const files=createFileTransport({engine,shares,fileOps,clock});
  const download=downloads(downloadDir,clock);
  const previews=new WeakMap();
  const receipt=kind=>({kind,completed:true,artifactId:randomUUID(),completedAt:new Date(clock()).toISOString()});

  function authorization(ctx,root){
    return async(actual,access)=>{
      checkContext(ctx);
      if(!within(root,actual)||await shares.authorize(ctx.uid,actual,access)===false)fail('authorization_required',403);
      checkContext(ctx);
    };
  }

  // Engine DTOs exist only at this boundary. Both writes and historical reads
  // use a single admitted generation, including its logical rclone snapshot.
  async function repository(location,ctx,operation,args={},settings=settingsFor(ctx.generation)){
    checkContext(ctx);
    const {taskId,id,remoteConfig}=ctx.generation;
    parseId(taskId);parseId(id);
    const options=duplicityOptions(settings);
    const suffix='tasks/'+taskId+'/generations/'+id;
    let pinned,url,rcloneConfigPath;
    try{
      if(location.kind==='local'){
        const create=operation==='backup',access=create||operation==='retention-clean'?'write':'read';
        const grant=await shares.resolve(ctx.uid,location.shareId,access);
        const authorize=authorization(ctx,grant.path);
        pinned=await (fileOps.openLocalRepository??openLocalRepository)(grant.path,location.path,taskId,id,authorize,{create});
        const actual=await fs.readlink('/proc/self/fd/'+pinned.fd);
        const current=await shares.resolve(ctx.uid,location.shareId,access);
        if(actual!==join(current.path,location.path,suffix))fail('unsafe_path');
        await authorize(actual,access);
        url='file:///proc/self/fd/4';
      }else if(location.kind==='rclone'){
        rcloneConfigPath=await rcloneConfig.runtimePath({remote:location.remote,config:remoteConfig});
        url='rclone://'+location.remote+':/'+[location.path,suffix].filter(Boolean).join('/');
      }else{
        const endpoint=new URL(location.url);
        if(location.credentials.username)endpoint.username=location.credentials.username;
        url=endpoint.toString().replace(/\/$/,'')+'/'+suffix;
      }
      checkContext(ctx);
      return await engine.run({operation,generation:{id,taskId,target:location,options},repository:url,
        repositoryFd:pinned?.fd,monitorPaths:operation==='restore'?[dirname(args.destination)]:pinned&&operation==='backup'?['/proc/self/fd/'+pinned.fd]:[],
        rcloneConfigPath,deadlineAt:ctx.deadlineAt,signal:ctx.signal,...args});
    }finally{await pinned?.close();}
  }

  async function write(target,data,ctx){
    const {type,ext}=definition(target,ctx);
    checkData(type,data);
    const {handle}=data;
    if(ctx.generation?.sourcesSnapshot?.some(({source})=>source.type==='self-config')&&
       (data.kind!=='blob'||handle.encrypted!==true))incompatible();
    if(isOpenWrt(type)){
      if(!ctx.openWrtPrepared||ctx.trigger==='schedule')fail('openwrt_confirmation_required',409);
      const current=await openwrt.prepare(target,handle.root,ctx),expected=ctx.openWrtPrepared;
      if(['packageDigest','targetDigest','fingerprint','category'].some(key=>current[key]!==expected[key]))fail('openwrt_target_changed',409);
      const result=await openwrt.apply(target,current,ctx);
      if(result?.applied!==true)fail('openwrt_restore_uncertain',502);
      return {...receipt('openwrt-configuration'),category:categoryFor(type),recordCount:current.sourceCount,running:result.running};
    }
    switch(type){
      case 'file':return files.write(ext.location,handle.path,ctx);
      case 'download':return download.publish(ext.fileName,handle.path,ctx);
      case 'directory':{
        const grant=await shares.resolve(ctx.uid,ext.shareId,'write'),authorize=authorization(ctx,grant.path);
        const destinationParent=dirname(join(grant.path,ext.path));
        const restore=fileOps.publishRestore??publishRestore;
        await restore(grant.path,ext.path,handle.root,async(actual,access)=>{
          checkContext(ctx);
          if(access==='read'&&within(handle.root,actual))return;
          if(access!=='write'||actual!==destinationParent)fail('authorization_required',403);
          await authorize(actual,access);
        },{signal:ctx.signal});
        return receipt('directory');
      }
      case 'duplicity':{
        const {ext:settings}=parseProcessor({name:'duplicity',type:'duplicity',ext:handle.settings});
        if(ctx.generation.processorSnapshot&&!equal(settings,settingsFor(ctx.generation)))incompatible();
        const result=await repository(ext.location,ctx,'backup',{source:handle.input.handle.root,sourceFd:handle.input.handle.sourceFd,sourceCheck:handle.input.handle.sourceCheck,allowSourceMismatch:handle.input.handle.controlSnapshot===true?true:undefined,
          forceFull:settings.mode==='full-only'||ctx.forceFull===true},settings);
        if(result?.completed!==true)fail('publication_uncertain',409);
        return receipt('restore-point');
      }
      case 'application-config':
        if(ctx.maintenance!==true||ctx.trigger==='schedule'||typeof ctx.applyConfiguration!=='function')fail('maintenance_required',409);
        await ctx.applyConfiguration(validatePrivateSnapshot(handle.snapshot));
        return receipt('configuration');
    }
  }

  async function list(target,ctx){
    const {type,ext}=definition(target,ctx);
    if(type==='file')return files.list(ext.location,ctx);
    if(type==='duplicity')return repository(ext.location,ctx,'points');
    fail('invalid_target');
  }

  async function read(target,id,ctx){
    const {type,ext}=definition(target,ctx);
    if(type==='file')return files.read(ext.location,id,ctx);
    if(type!=='duplicity')fail('invalid_target');
    const points=await list(target,ctx);
    if(!points.some(p=>p.id===id))fail('snapshot_not_allowed',409);
    const root=join(await privateDirectory(ctx),'restored');
    const result=await repository(ext.location,ctx,'restore',{destination:root,time:id});
    if(result?.completed!==true)fail('invalid_collections',502);
    checkContext(ctx);
    return privateData('files',{root});
  }

  async function plan(target,policy,ctx){
    const {type,ext}=definition(target,ctx),retention=parseRetention(policy);
    if(!['file','duplicity'].includes(type)||retention.mode===(type==='file'?'chains':'files'))fail('invalid_retention');
    const points=await list(target,ctx);
    if(type==='file'){
      const files=expired(points,retention,clock());
      return {retention,points,files,deleteCount:files.length};
    }
    const ids=points.map(p=>p.id).sort();
    const frame=retention.mode==='all'?{version:1,points:ids,chains:[]}:await repository(ext.location,ctx,'retention-preview',{retention});
    if(!equal(ids,[...frame.points].sort()))changed();
    return {retention,points,chains:frame.chains,deleteCount:frame.chains.reduce((n,c)=>n+c.points.length,0),frame};
  }

  function scope(target,ctx){
    return collectionDigest([ctx.uid,ctx.generation.taskId,ctx.generation.id,target,ctx.generation.remoteConfig]);
  }

  async function preview(target,policy,ctx){
    const result=await plan(target,policy,ctx);
    previews.set(result,{scope:scope(target,ctx),digest:collectionDigest(result)});
    return result;
  }

  async function clean(target,preview,ctx){
    const expected=previews.get(preview);
    if(!expected||scope(target,ctx)!==expected.scope||collectionDigest(preview)!==expected.digest)changed();
    const current=await plan(target,preview.retention,ctx);
    if(collectionDigest(current)!==expected.digest)changed();
    previews.delete(preview);
    const {points,files:deletions,retention,frame,deleteCount}=current;
    if(deleteCount){
      const location=target.ext.location;
      let remaining;
      if(target.type==='file'){
        for(const item of deletions)await files.remove(location,item,ctx);
        remaining=points.filter(p=>!deletions.includes(p));
      }else{
        const deleted=new Set(frame.chains.flatMap(c=>c.points));
        await repository(location,ctx,'retention-clean',{retention,expectedRetention:collectionDigest(frame)});
        remaining=points.filter(p=>!deleted.has(p.id));
      }
      if(!equal(remaining,await list(target,ctx)))changed();
    }
    return {state:'succeeded',deleted:deleteCount};
  }
  return {restoreInto:async(target,id,destination,ctx)=>{const {ext}=definition(target,ctx);const points=await list(target,ctx);if(!points.some(p=>p.id===id))fail('snapshot_not_allowed',409);return repository(ext.location,ctx,'restore',{destination,time:id});},write:(...args)=>write(...args).catch(rethrowStagingError),list,read,preview,clean,
    readDownload:download.readDownload,close:download.close};
}
