import fs from 'node:fs/promises';
import {constants} from 'node:fs';
import {dirname,join} from 'node:path';
import {assertRelative} from './backup-files.mjs';
import {fail,keys} from './backup-model.mjs';
import {validateConfigRecipe,validateProcessorSnapshot} from './backup-store.mjs';
import {checkContext,mountDestination,privateData,privateDirectory,writePrivate} from './backup-sources.mjs';
import {
  archiveLimit,packageLimit,checkSize,configArchive,unpackConfigArchive,parseArchiveJson,
  compressBlob,decompressBlob,sealEnvelope,openEnvelope
} from './backup-config-package.mjs';

// Only private staged data is read here. Even for a sparse or growing file,
// bound allocations using the budget left in the enclosing archive.
async function readPrivate(path,ctx,limit=archiveLimit){
  checkContext(ctx);
  const file=await fs.open(path,constants.O_RDONLY|constants.O_NONBLOCK|constants.O_NOFOLLOW);
  try{
    const stat=await file.stat();
    if(!stat.isFile()||stat.nlink!==1)fail('unsafe_path');
    checkSize(stat.size,limit);
    const bytes=Buffer.allocUnsafe(stat.size);
    for(let offset=0;offset<bytes.length;){
      checkContext(ctx);
      const {bytesRead}=await file.read(bytes,offset,Math.min(bytes.length-offset,256*1024),null);
      if(!bytesRead)fail('unsafe_path');
      offset+=bytesRead;
    }
    const after=await file.stat();
    if(after.size!==stat.size||after.nlink!==1||after.ctimeMs!==stat.ctimeMs)fail('unsafe_path');
    checkContext(ctx);
    return bytes;
  }finally{await file.close();}
}

function archivePath(value){
  assertRelative(value);
  const parts=value.split('/');
  if(!value.isWellFormed()||parts.some(name=>Buffer.byteLength(name)>255))fail('invalid_path');
  checkSize(parts.length,128);
  return value;
}

async function packFiles(root,ctx){
  const entries=[];
  let remaining=archiveLimit-Buffer.byteLength('{"version":1,"entries":[]}');
  async function walk(relative){
    const dir=await fs.opendir(join(root,relative));
    for await(const item of dir){
      checkContext(ctx);
      checkSize(entries.length+1,65536);
      const path=archivePath(relative?relative+'/'+item.name:item.name);
      const full=join(root,path),stat=await fs.lstat(full);
      if(!stat.isDirectory()&&(!stat.isFile()||stat.nlink!==1))fail('unsafe_path');
      const entry=stat.isDirectory()?{type:'directory',path}:{type:'file',path,data:''};
      remaining-=Buffer.byteLength(JSON.stringify(entry))+(entries.length?1:0);
      if(remaining<0)fail('size_limit',413);
      entries.push(entry);
      if(stat.isDirectory())await walk(path);
      else{
        const bytes=await readPrivate(full,ctx,Math.floor(remaining/4)*3);
        entry.data=bytes.toString('base64');
        remaining-=entry.data.length;
      }
    }
  }
  if(!(await fs.lstat(root)).isDirectory())fail('unsafe_path');
  await walk('');
  return Buffer.from(JSON.stringify({version:1,entries}));
}

async function unpackFiles(bytes,ctx){
  const archive=parseArchiveJson(bytes);
  keys(archive,['version','entries'],'invalid_package');
  if(archive.version!==1||!Array.isArray(archive.entries))fail('invalid_package');
  checkSize(archive.entries.length,65536);
  const root=await privateDirectory(ctx);
  const declared=new Map([['.',true]]);
  for(const item of archive.entries){
    checkContext(ctx);
    const directory=item?.type==='directory';
    keys(item,directory?['type','path']:['type','path','data'],'invalid_package');
    const relative=archivePath(item.path),parent=dirname(relative);
    if(!declared.has(parent))fail('invalid_path');
    if(!declared.get(parent)||declared.has(relative))fail('path_conflict',409);
    declared.set(relative,directory);
    const path=await mountDestination(root,relative);
    if(directory){
      await fs.mkdir(path,{mode:0o700});
      await fs.chmod(path,0o700);
    }else{
      if(item.type!=='file'||typeof item.data!=='string')fail('invalid_package');
      const bytes=Buffer.from(item.data,'base64');
      if(bytes.toString('base64')!==item.data)fail('invalid_package');
      await writePrivate(path,bytes,ctx);
    }
  }
  return privateData('files',{root});
}

async function blob(ctx,bytes,codec){
  const path=join(await privateDirectory(ctx),'artifact');
  await writePrivate(path,bytes,ctx);
  return privateData('blob',{path,...codec});
}

async function run({type,ext},input,ctx){
  checkContext(ctx);
  const {handle}=input;
  if(type==='chain'){
    for(const node of ext.nodes){
      checkContext(ctx);
      ctx.report({type:'processor',nodeId:node.nodeId});
      input=await run(node.processor,input,ctx);
    }
    return input;
  }
  if(type==='nop')return input;
  if(type==='duplicity')return privateData('repository-plan',{input,settings:ext});
  if(type==='archive'&&ext.direction==='pack'){
    const bytes=handle.configuration
      ?configArchive(parseArchiveJson(await readPrivate(join(handle.root,'configuration.json'),ctx)))
      :await packFiles(handle.root,ctx);
    return blob(ctx,bytes,{content:handle.configuration?'configuration':'files',compression:'none'});
  }
  const bytes=await readPrivate(handle.path,ctx,packageLimit);
  const {content='files',compression='none',authenticated=false}=handle;
  switch(type){
    case 'archive':return unpackFiles(bytes,ctx);
    case 'compression':
      if(ext.direction==='compress')return blob(ctx,await compressBlob(bytes,ext.level),{content,compression:'gzip'});
      return blob(ctx,await decompressBlob(bytes),{content,compression:'none',authenticated});
    case 'encryption':{
      if(ext.direction==='encrypt')return blob(ctx,await sealEnvelope(bytes,ext.credential,{content,compression}),{encrypted:true});
      const opened=await openEnvelope(bytes,ext.credential);
      return blob(ctx,opened.bytes,{content:opened.content,compression:opened.compression,authenticated:true});
    }
    case 'configuration-validation':
      if(!authenticated||content!=='configuration'||compression!=='none')fail('invalid_package');
      return privateData('validated-config',{snapshot:unpackConfigArchive(bytes)});
    default:fail('invalid_processor');
  }
}

export function createProcessors(){
  async function process(definition,input,ctx){
    checkContext(ctx);
    const recipe=validateProcessorSnapshot(definition);
    if(!['files','blob','validated-config'].includes(input.kind)||recipe.input&&recipe.input!==input.kind)fail('incompatible_processor');
    if(input.handle.configuration)validateConfigRecipe(recipe.steps);
    const result=await run(definition,input,ctx).catch(error=>{
      if(error.code==='ELOOP'||error.code==='ENOTDIR')fail('unsafe_path');
      if(error.code==='ENAMETOOLONG')fail('invalid_path');
      if(error.code==='EDQUOT'||error.code==='ENOSPC')fail('insufficient_space',507);
      if(error.syscall)fail('filesystem_denied',403);
      throw error;
    });
    checkContext(ctx);
    return result;
  }
  return {process};
}
