import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {entity,directory} from './test-fixtures/entities.mjs';

import {createSources} from './backup-sources.mjs';
const bind=(id,source,mountPath='')=>({sourceId:id,mountPath,source:{id,revision:1,...source}});
const file=entity('file',{input:{kind:'shared-file',path:'selected',shareId:'share-a'}});
async function fixture(t){
  const workspace=await fs.mkdtemp(join(tmpdir(),'source-'));
  t.after(()=>fs.rm(workspace,{recursive:true,force:true}));
  const events=[],cleanups=[],share=join(workspace,'share');
  await fs.mkdir(join(share,'photos'),{recursive:true});
  await fs.writeFile(join(share,'photos','image'),'photo');
  await fs.writeFile(join(share,'selected'),'user file');
  const ctx={workspace,uid:44,signal:new AbortController().signal,deadlineAt:Date.now()+10000,
    defer:fn=>cleanups.push(fn),report:event=>events.push(event)};
  const shares={
    async resolve(uid,id,access){
      if(uid!==44||id!=='share-a'||access!=='read')throw Error('no grant');
      return {path:share};
    },
    async authorize(uid,path,access){
      if(uid!==44||!path.startsWith(share+'/')||access!=='read')throw Error('denied');
      return true;
    }
  };
  // Only the Linux descriptor layer is replaced on other platforms.
  async function stage(root,relative,dir,authorize){
    await authorize(join(root,relative),'read');
    const sourcePath=join(dir,'data');
    await fs.cp(join(root,relative),sourcePath,{recursive:true});
    return {sourcePath};
  }
  const fileOps={stageSource:stage,stageFile:stage};
  const sources=createSources({shares,fileOps});
  return {ctx,events,cleanups,share,shares,sources,fileOps};
}

test('a frozen directory mounts its contents at root and registers cleanup',async t=>{
  const {ctx,sources,cleanups}=await fixture(t);
  const data=await sources.read([bind('album',directory())],ctx);
  assert.equal(data.kind,'files');
  assert.equal(await fs.readFile(join(data.handle.root,'image'),'utf8'),'photo');
  assert.deepEqual(JSON.parse(JSON.stringify(data)),{kind:'files'});
  for(const cleanup of cleanups.reverse())await cleanup();
  await assert.rejects(fs.stat(data.handle.root),{code:'ENOENT'});
});

test('shared files and directories mount in order, including repeated source IDs and sibling paths',async t=>{
  const {ctx,sources,events}=await fixture(t);
  const {handle}=await sources.read([bind('z',file,'docs/first'),bind('a',directory(),'album'),bind('z',file,'docs/last')],ctx);
  assert.deepEqual(events.map(event=>event.sourceId),['z','a','z']);
  assert.deepEqual((await fs.readdir(join(handle.root,'docs'))).sort(),['first','last']);
  assert.equal(await fs.readFile(join(handle.root,'album','image'),'utf8'),'photo');
  assert.equal(await fs.readFile(join(handle.root,'docs','last'),'utf8'),'user file');
});

test('unsafe source paths, duplicate and overlapping mounts cannot overwrite the staged tree',async t=>{
  const {ctx,sources}=await fixture(t);
  for(const path of ['','../escape','/absolute','bad//path']){
    await assert.rejects(sources.read([bind('a',file,path)],ctx),{code:'invalid_path'});
  }
  for(const mount of ['album','album/image']){
    await assert.rejects(sources.read([bind('a',directory(),'album'),bind('b',file,mount)],ctx),{code:'path_conflict'});
  }
  await assert.rejects(sources.read([bind('a',directory('../escape'))],ctx),{code:'invalid_path'});
  await assert.rejects(sources.read([{...bind('a',directory()),sourceId:'b'}],ctx),{code:'invalid_source'});
});

test('revoked authorization and interruption stop assembly before the next source',async t=>{
  const {ctx,shares,sources,events}=await fixture(t);
  let allowed=true;
  shares.authorize=async()=>{if(!allowed)throw Error('sensitive path');allowed=false;};
  await assert.rejects(sources.read([bind('a',directory(),'a'),bind('z',file,'b')],ctx),{code:'authorization_required'});
  assert.ok(!events.some(e=>e.sourceId==='z'));
  for(const overrides of [{deadlineAt:0},{signal:AbortSignal.abort()}]){
    await assert.rejects(sources.read([bind('a',directory())],{...ctx,...overrides}),{code:'operation_interrupted'});
  }
});

test('restore points and temporary uploads use only the supplied private workspace callbacks',async t=>{
  const {ctx,sources,events}=await fixture(t);
  const ext={sourceTaskId:'archive',generationId:'gen',point:'20270101T000000Z'};
  const restored=join(ctx.workspace,'restored'),upload=join(ctx.workspace,'upload');
  await fs.mkdir(restored);await fs.writeFile(upload,'private');
  ctx.restorePoint=async definition=>definition.generationId==='gen'?restored:null;
  ctx.readUpload=async id=>id==='opaque'?upload:null;
  const restore=await sources.read([bind('p',entity('duplicity-point',ext))],ctx);
  assert.equal(restore.kind,'files');assert.equal(restore.handle.root,restored);
  const data=await sources.read([bind('u',entity('file',{input:{kind:'upload',uploadId:'opaque'}}))],ctx);
  assert.equal(data.kind,'blob');assert.equal(data.handle.path,upload);
  assert.doesNotMatch(JSON.stringify(events),/opaque|private|20270101|restored/);
});

test('self-config uses the coherent private snapshot and excludes other filesystem state',async t=>{
  const {ctx,sources,events}=await fixture(t);
  const snapshot={schemaVersion:3,settings:{scheduledConcurrency:3},sources:[],processors:[],targets:[],tasks:[],generations:[],
    remoteConfigs:[],rcloneDefinitions:[{id:'draft',config:'[draft]\ntype = sftp\nhost = nas\npass = PRIVATE\n'}]};
  const source=bind('snapshot',entity('self-config',{scope:'complete-takeover'}));
  ctx.readConfigSnapshot=async()=>snapshot;
  const data=await sources.read([source],ctx);
  assert.deepEqual(await fs.readdir(data.handle.root),['configuration.json']);
  assert.deepEqual(JSON.parse(await fs.readFile(join(data.handle.root,'configuration.json'),'utf8')),snapshot);
  assert.doesNotMatch(JSON.stringify([events,data]),/PRIVATE|configuration\.json|draft/);
  ctx.readConfigSnapshot=async()=>({...snapshot,runs:[]});
  await assert.rejects(sources.read([source],ctx),{code:'invalid_snapshot'});
});

test('workspace creation and mounting errors do not expose private paths',async t=>{
  const {ctx,sources,fileOps}=await fixture(t);
  const safe=error=>error.code==='filesystem_denied'&&error.message===error.code&&!error.cause&&!error.path&&!error.dest;
  const bindings=[bind('a',file,'dir/picture')];
  await assert.rejects(sources.read(bindings,{...ctx,workspace:join(ctx.workspace,'private-missing')}),safe);
  fileOps.stageFile=async()=>({sourcePath:join(ctx.workspace,'missing-stage')});
  await assert.rejects(sources.read(bindings,ctx),safe);
  await assert.rejects(sources.read([bind('a',file,'x'.repeat(512)+'/file')],ctx),{code:'invalid_path',message:'invalid_path'});
});

test('special sources reject ignored mounts before reading private data',async t=>{
 const {ctx,sources}=await fixture(t);
 ctx.readConfigSnapshot=ctx.restorePoint=()=>assert.fail('must reject before reading');
 for(const source of [entity('self-config',{scope:'complete-takeover'}),entity('duplicity-point',{sourceTaskId:'archive',generationId:'gen',point:'20270101T000000Z'})]){
  await assert.rejects(sources.read([bind('single',source,'ignored')],ctx),{code:'invalid_source'});
 }
});
