import fs from 'node:fs/promises';
import {constants} from 'node:fs';
import {createHash,randomUUID} from 'node:crypto';
import {isAbsolute,join} from 'node:path';
import {fail,parseId,parseTarget,relativePath} from './backup-model.mjs';
import {openArtifactDirectory} from './backup-files.mjs';
import {serializeRclone} from './backup-rclone.mjs';
import {rcloneSftpFixed} from './backup-rclone-schema.mjs';
import {checkContext,privateData,privateDirectory,rethrowStagingError} from './backup-sources.mjs';
import {ensureSpace} from './backup-space.mjs';

// A complete name encodes the expected byte count and digest. An upload or
// arbitrary file in the same directory cannot become a version by suffix.
const pattern=/^db1-(\d{13})-([a-f0-9]{48})-(0|[1-9]\d{0,15})-([a-f0-9]{64})\.bin$/;
function scope(task,generation){
  return createHash('sha256').update(task+'/'+generation).digest('hex').slice(0,16);
}
function artifact(name,task,generation){
  const match=typeof name==='string'&&pattern.exec(name);
  if(!match||!match[2].startsWith(scope(task,generation))||!Number.isSafeInteger(Number(match[3])+1))return null;
  return {kind:'file',artifactId:match[2],fileName:name,size:Number(match[3]),
    completedAt:new Date(Number(match[1])).toISOString(),completed:true};
}

async function consume(stream,ctx,limit,output){
  const hash=createHash('sha256');
  let size=0;
  for await(const bytes of stream){
    checkContext(ctx);
    size+=bytes.length;
    if(size>limit)fail('size_limit',413);
    hash.update(bytes);
    if(output)await output.writeFile(bytes);
  }
  return {size,digest:hash.digest('hex')};
}

export async function copyPrivateBlob(path,ctx,output){
  if(typeof path!=='string'||!isAbsolute(path))fail('unsafe_path');
  const file=await fs.open(path,constants.O_RDONLY|constants.O_NONBLOCK|constants.O_NOFOLLOW);
  try{
    const stat=await file.stat();
    if(!stat.isFile()||stat.uid!==process.geteuid()||(stat.mode&0o7777)!==0o600||stat.nlink!==1)fail('unsafe_path');
    const info=await consume(file.createReadStream({autoClose:false}),ctx,stat.size,output);
    if(info.size!==stat.size||(await file.stat()).ctimeMs!==stat.ctimeMs)fail('unsafe_path');
    return info;
  }finally{await file.close();}
}

async function listing(stream){
  const chunks=[];
  let total=0;
  for await(const chunk of stream){
    total+=chunk.length;
    if(total>8*1024*1024)fail('size_limit',413);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
function parseListing(bytes){
  let rows;
  try{rows=JSON.parse(bytes.toString('utf8'));}catch{fail('invalid_collections',502);}
  if(!Array.isArray(rows))fail('invalid_collections',502);
  return rows.map(row=>{
    if(!row||row.IsDir!==false||typeof row.Name!=='string'||row.Path!==row.Name||!Number.isSafeInteger(row.Size))fail('invalid_collections',502);
    return {name:row.Name,size:row.Size};
  });
}

// Only these verbs and operands may pass through the managed launcher. No
// glob, recursive deletion, external config path or caller-provided flags.
export function fileCommand(request){
  const {operation,remote,path,name,source,output}=request;
  if(typeof path!=='string')fail('invalid_path');
  const parts=path.replace(/^\//,'').split('/');
  const [namespace,task,generation]=parts.splice(-3);
  relativePath(parts.join('/'));
  if(namespace!=='artifacts')fail('invalid_path');
  parseId(task);parseId(generation);
  const root=remote+':'+path;
  if(operation==='stream-capabilities')return {args:['backend','features'],operands:[root],consume:listing,decode:bytes=>{try{return JSON.parse(bytes.toString('utf8'));}catch{fail('execution_capability_unavailable',409);}}};
  if(operation==='list')return {args:['lsjson','--files-only','--max-depth','1'],operands:[root],consume:listing,decode:parseListing};
  if(['stream-upload','stream-publish','stream-delete'].includes(operation)){
    if(typeof request.stage!=='string'||!/^db-stream-[a-f0-9]{32}[.]partial$/.test(request.stage))fail('invalid_path');
    if(operation==='stream-upload'){
      if(!request.input)fail('invalid_operation');return {args:['rcat'],operands:[root+'/'+request.stage],input:request.input};
    }
    if(operation==='stream-delete')return {args:['deletefile'],operands:[root+'/'+request.stage]};
    if(!artifact(name,task,generation))fail('invalid_path');
    return {args:['moveto','--ignore-existing'],operands:[root+'/'+request.stage,root+'/'+name]};
  }
  if(!['upload','publish','read','delete'].includes(operation))fail('invalid_operation');
  const item=artifact(name,task,generation);
  if(!item)fail('invalid_path');
  const final=root+'/'+name,stage=final+'.partial';
  switch(operation){
    case 'upload':
      if(typeof source!=='string'||!isAbsolute(source))fail('invalid_path');
      return {args:['copyto','--immutable'],operands:[source,stage]};
    case 'publish':return {args:['moveto','--ignore-existing'],operands:[stage,final]};
    case 'read':return {args:['cat','--count',String(item.size+1)],operands:[final],
      consume:stream=>consume(stream,request,item.size+1,output)};
    case 'delete':return {args:['deletefile'],operands:[final]};
  }
}

export async function fileConnection(location,engine,ctx){
  if(location.kind==='rclone')return {remote:location.remote,base:location.path,config:ctx.generation.remoteConfig};
  const url=new URL(location.url),credentials=location.credentials;
  const remote='artifact',fields={};
  let base;
  try{base=decodeURIComponent(url.pathname.replace(/^\//,''));}catch{fail('invalid_path');}
  if(url.protocol==='s3:'){
    if(url.port)fail('invalid_target');
    base=[url.hostname,base].filter(Boolean).join('/');
    Object.assign(fields,{type:'s3',provider:'AWS',env_auth:'false'});
    if(credentials.accessKey)fields.access_key_id=credentials.accessKey;
    if(credentials.secretKey)fields.secret_access_key=credentials.secretKey;
    if(credentials.sessionToken)fields.session_token=credentials.sessionToken;
  }else{
    if(url.protocol==='sftp:'){
      Object.assign(fields,{type:'sftp',host:url.hostname,port:url.port||'22',known_hosts:credentials.knownHosts,...rcloneSftpFixed});
    }else{
      Object.assign(fields,{type:'webdav',url:'https://'+url.host+url.pathname});
      base='';
    }
    if(credentials.username)fields.user=credentials.username;
    if(credentials.password)fields.pass=await engine.obscure(credentials.password);
  }
  return {remote,base,config:serializeRclone(new Map([[remote,fields]]))};
}

export function createFileTransport({engine,shares,fileOps={},clock=Date.now}){
  async function open(location,ctx,mode){
    checkContext(ctx);
    const task=parseId(ctx.generation.taskId),generation=parseId(ctx.generation.id);
    const loc=parseTarget({type:'file',ext:{schemaVersion:1,location}}).ext.location;
    if(loc.kind==='local'){
      const access=mode==='read'?'read':'write';
      const {path:root}=await shares.resolve(ctx.uid,loc.shareId,access);
      const authorize=async(actual,permission)=>{
        checkContext(ctx);if((await shares.resolve(ctx.uid,loc.shareId,access)).path!==root)fail('authorization_required',403);
        if(actual!==root&&!actual.startsWith(root+'/')||await shares.authorize(ctx.uid,actual,permission)===false)fail('authorization_required',403);
      };
      const dir=await (fileOps.openArtifactDirectory??openArtifactDirectory)(root,loc.path,task,generation,authorize,{write:access==='write',create:mode==='create',signal:ctx.signal});
      if(!dir)return {list:async()=>[],close:async()=>{}};
      return {...dir,read:(info,output)=>dir.read(info,stream=>consume(stream,ctx,info.size,output))};
    }
    const {remote,config,base}=await fileConnection(loc,engine,ctx);
    const path=[base,'artifacts',task,generation].filter(Boolean).join('/');
    const run=(operation,args={})=>{
      checkContext(ctx);
      return engine.runFile({operation,remote,config,path,deadlineAt:ctx.deadlineAt,signal:ctx.signal,...args});
    };
    return {
      close:async()=>{},
      async list(){
        try{return await run('list');}
        catch(error){if(error.code==='rclone_path_missing')return [];throw error;}
      },
      async publish(name,source){
        await run('upload',{name,source});
        checkContext(ctx);
        try{await run('publish',{name});}catch{fail('publication_uncertain',409);}
      },
      async publishStream(makeName,input){
        const features=await run('stream-capabilities');if(features?.Features?.PutStream!==true)fail('execution_capability_unavailable',409);
        const stage='db-stream-'+randomUUID().replaceAll('-','')+'.partial',hash=createHash('sha256');let size=0;
        async function* counted(){for await(const chunk of input){checkContext(ctx);hash.update(chunk);size+=chunk.length;yield chunk;}}
        let published=false;
        try{await run('stream-upload',{stage,input:counted()});checkContext(ctx);const name=makeName({size,digest:hash.digest('hex')});
          await run('stream-publish',{stage,name});published=true;return name;
        }finally{if(!published)await run('stream-delete',{stage}).catch(()=>{});}
      },
      read:({name},output)=>run('read',{name,output}),
      remove:({name})=>run('delete',{name}),
    };
  }
  async function operate(location,ctx,mode,fn){
    let dir;
    try{
      dir=await open(location,ctx,mode);
      checkContext(ctx);
      return await fn(dir);
    }catch(error){rethrowStagingError(error);}
    finally{await dir?.close();}
  }
  async function verified(dir,info,output){
    const result=await dir.read(info,output);
    return result?.size===info.size&&result.digest===pattern.exec(info.name)[4];
  }
  async function candidates(dir,ctx){
    const rows=await dir.list(),items=new Map();
    for(const row of rows){
      const value=artifact(row.name,ctx.generation.taskId,ctx.generation.id);
      if(!value||row.size!==value.size)continue;
      if(items.has(value.artifactId))fail('invalid_collections',502);
      items.set(value.artifactId,{row,value});
    }
    return items;
  }
  return {
    writeStream:(location,input,ctx)=>operate(location,ctx,'create',async dir=>{
      const id=scope(ctx.generation.taskId,ctx.generation.id)+createHash('sha256').update(ctx.runId).update(randomUUID()).digest('hex').slice(0,32);
      const name=await dir.publishStream(({size,digest})=>'db1-'+String(clock()).padStart(13,'0')+'-'+id+'-'+size+'-'+digest+'.bin',input);
      try{const current=(await candidates(dir,ctx)).get(id);if(current?.row.name!==name||!await verified(dir,current.row))fail('publication_uncertain',409);checkContext(ctx);return current.value;}
      catch{fail('publication_uncertain',409);}
    }),
    write:(location,source,ctx)=>operate(location,ctx,'create',async dir=>{
      const {size,digest}=await copyPrivateBlob(source,ctx);
      const id=scope(ctx.generation.taskId,ctx.generation.id)+createHash('sha256').update(ctx.runId).update(randomUUID()).digest('hex').slice(0,32);
      const name='db1-'+String(clock()).padStart(13,'0')+'-'+id+'-'+size+'-'+digest+'.bin';
      checkContext(ctx);
      await dir.publish(name,source);
      try{
        const current=(await candidates(dir,ctx)).get(id);
        if(current?.row.name!==name||!await verified(dir,current.row))fail('publication_uncertain',409);
        checkContext(ctx);
        return current.value;
      }catch{fail('publication_uncertain',409);}
    }),
    list:(location,ctx)=>operate(location,ctx,'read',async dir=>{
      const versions=[];
      for(const {row,value} of (await candidates(dir,ctx)).values()){
        if(await verified(dir,row))versions.push(value);
      }
      checkContext(ctx);
      return versions.sort((a,b)=>b.fileName.localeCompare(a.fileName));
    }),
    read:(location,id,ctx)=>operate(location,ctx,'read',async dir=>{
      const item=(await candidates(dir,ctx)).get(id);
      if(!item)fail('snapshot_not_allowed',409);
      const path=join(await privateDirectory(ctx),'artifact');
      await ensureSpace(ctx.workspace,item.value.size);
      const output=await fs.open(path,'wx',0o600);
      try{
        if(!await verified(dir,item.row,output))fail('invalid_collections',502);
        checkContext(ctx);
        return privateData('blob',{path});
      }finally{await output.close();}
    }),
    remove:(location,value,ctx)=>operate(location,ctx,'delete',async dir=>{
      const item=(await candidates(dir,ctx)).get(value.artifactId);
      if(!item||item.row.name!==value.fileName||!await verified(dir,item.row))fail('retention_changed',409);
      checkContext(ctx);
      await dir.remove(item.row);
    }),
  };
}
