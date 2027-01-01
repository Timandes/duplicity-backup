import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {entity,duplicity} from './test-fixtures/entities.mjs';
import {createSources,privateData} from './backup-sources.mjs';
import {decodeConfigPackage} from './backup-config-package.mjs';

import {createProcessors} from './backup-processors.mjs';
const step=(id,body)=>({id,revision:1,...body});
const chain=(id,...children)=>step(id,entity('chain',{nodes:children.map((processor,i)=>({
  processorId:processor.id,nodeId:id+'-'+i,processor
}))}));
const nop=step('nop',entity('nop'));
const archive=direction=>step(direction,entity('archive',{format:'json',direction}));
const gzip=direction=>step(direction,entity('compression',{algorithm:'gzip',direction}));
const aes=direction=>step(direction,entity('encryption',{format:'aes-256-gcm',direction,credential:'PRIVATE'}));
const validate=step('validate',entity('configuration-validation',{purpose:'import'}));
const pack=archive('pack'),unpack=archive('unpack'),compress=gzip('compress'),decompress=gzip('decompress');
const encrypt=aes('encrypt'),decrypt=aes('decrypt');
const snapshot={schemaVersion:3,settings:{scheduledConcurrency:2},sources:[],processors:[encrypt],targets:[],tasks:[],generations:[],remoteConfigs:[],rcloneDefinitions:[]};

async function fixture(t){
  const workspace=await fs.mkdtemp(join(tmpdir(),'process-'));
  t.after(()=>fs.rm(workspace,{recursive:true,force:true}));
  const cleanups=[],events=[],root=join(workspace,'files');
  await fs.mkdir(root);
  const ctx={workspace,uid:42,deadlineAt:Date.now()+15000,signal:new AbortController().signal,
    report:e=>events.push(e),defer:fn=>cleanups.push(fn),readConfigSnapshot:async()=>snapshot};
  const processors=createProcessors({});
  const input=privateData('files',{root});
  return {ctx,events,root,input,cleanups,process:(def,data=input)=>processors.process(def,data,ctx)};
}

test('expanded nodes run serially, preserving file bytes, empty directories, cleanup and private paths',async t=>{
  const {process,root,input,events,cleanups}=await fixture(t);
  await fs.mkdir(join(root,'empty'));
  await fs.mkdir(join(root,'nested'));
  await fs.writeFile(join(root,'nested','二.bin'),Buffer.from([0,255,35,0]));
  assert.equal(await process(nop),input);
  const blob=await process(chain('outer',nop,chain('inner',pack,compress),encrypt,nop));
  assert.deepEqual(events.map(e=>e.nodeId),['outer-0','outer-1','inner-0','inner-1','outer-2','outer-3']);
  assert.equal(blob.kind,'blob');
  assert.equal((await fs.stat(blob.handle.path)).mode&0o777,0o600);
  await assert.rejects(decodeConfigPackage(await fs.readFile(blob.handle.path),'PRIVATE'),{code:'invalid_package'});
  const restored=await process(chain('reverse',decrypt,decompress,unpack),blob);
  assert.equal(restored.kind,'files');
  assert.deepEqual(await fs.readdir(join(restored.handle.root,'empty')),[]);
  assert.deepEqual(await fs.readFile(join(restored.handle.root,'nested','二.bin')),Buffer.from([0,255,35,0]));
  assert.doesNotMatch(JSON.stringify([events,blob,restored]),/PRIVATE|credential|\.bin|process-/);
  for(const cleanup of cleanups.reverse())await cleanup();
  await assert.rejects(fs.stat(blob.handle.path),{code:'ENOENT'});
  await assert.rejects(fs.stat(restored.handle.root),{code:'ENOENT'});
});

test('self-config exports only an encrypted registered archive and validates a decrypted snapshot without importing it',async t=>{
  const {process,ctx,events}=await fixture(t);
  const source=step('config',entity('self-config',{scope:'complete-takeover'}));
  const input=await createSources({}).read([{sourceId:source.id,source,mountPath:''}],ctx);
  assert.equal(input.kind,'files');
  for(const bad of [nop,pack,chain('twice',pack,encrypt,encrypt),chain('outOfOrder',pack,encrypt,compress)]){
    await assert.rejects(process(bad,input),{code:'incompatible_processor'});
  }
  for(const compression of [[],[compress]]){
    const data=await process(chain('export',chain('nested',nop,pack),...compression,encrypt),input);
    const encoded=await fs.readFile(data.handle.path);
    assert.deepEqual(await decodeConfigPackage(encoded,'PRIVATE'),snapshot);
    const config=await process(chain('import',decrypt,...(compression.length?[decompress]:[]),validate),data);
    assert.equal(config.kind,'validated-config');
    assert.deepEqual(config.handle.snapshot,snapshot);
    assert.doesNotMatch(JSON.stringify([events,config,data,input]),/PRIVATE|credential|complete-takeover|\.json/);
  }
  const raw=join(ctx.workspace,'untrusted');
  await fs.writeFile(raw,JSON.stringify({version:1,configuration:snapshot}));
  await assert.rejects(process(validate,privateData('blob',{path:raw})),{code:'invalid_package'});
});

test('Duplicity produces only a private repository plan and disallows later nodes',async t=>{
  const {process,input}=await fixture(t);
  const def=step('engine',duplicity({encryption:{enabled:true,credential:'PASSPHRASE'}}));
  const result=await process(def);
  assert.equal(result.kind,'repository-plan');
  assert.equal(result.handle.input,input);
  assert.deepEqual(result.handle.settings,def.ext);
  assert.doesNotMatch(JSON.stringify(result),/PASSPHRASE/);
  await assert.rejects(process(chain('bad',def,nop)),{code:'incompatible_processor'});
  await assert.rejects(process(nop,result),{code:'incompatible_processor'});
});

test('cycles, unexpanded nodes, unregistered algorithms and type mismatches fail before node events',async t=>{
  const {process,events}=await fixture(t);
  const loop=chain('loop',nop);
  loop.ext.nodes[0]={nodeId:'cycle',processorId:'loop',processor:loop};
  await assert.rejects(process(loop),{code:'processor_cycle'});
  const missing=chain('broken',nop);
  delete missing.ext.nodes[0].processor;
  await assert.rejects(process(missing),{code:'invalid_snapshot'});
  await assert.rejects(process(chain('bad',pack,pack)),{code:'incompatible_processor'});
  await assert.rejects(process(compress),{code:'incompatible_processor'});
  await assert.rejects(process(chain('bad',pack,step('exec',entity('compression',{direction:'compress',algorithm:'exec'})))),{code:'invalid_processor'});
  assert.deepEqual(events,[]);
});

test('a failing node or cancellation prevents later events and outputs',async t=>{
  const {process,ctx,events}=await fixture(t);
  const path=join(ctx.workspace,'corrupt');
  await fs.writeFile(path,'bad');
  await assert.rejects(process(chain('stop',decrypt,unpack),privateData('blob',{path})),{code:'invalid_package'});
  assert.deepEqual(events.map(e=>e.nodeId),['stop-0']);
  ctx.signal=AbortSignal.abort();
  await assert.rejects(process(pack),{code:'operation_interrupted'});
});

test('packing rejects symlinks, hard links, special files and sparse files over the archive limit',async t=>{
  const {root,process,ctx}=await fixture(t);
  const file=join(root,'bad'),outside=join(ctx.workspace,'outside');
  await fs.writeFile(outside,'private');
  for(const make of [()=>fs.symlink(outside,file),()=>fs.link(outside,file),()=>execFileSync('mkfifo',[file])]){
    await make();
    await assert.rejects(process(pack),{code:'unsafe_path'});
    await fs.unlink(file);
  }
  await fs.writeFile(file,'');await fs.truncate(file,64*1024*1024);
  await assert.rejects(process(pack),{code:'size_limit'});
});

test('archive extraction rejects traversal, duplicate paths, conflicts, noncanonical base64 and links',async t=>{
  const {ctx,process}=await fixture(t),path=join(ctx.workspace,'archive');
  const item={type:'file',path:'a',data:'YQ=='};
  for(const [entries,code] of [
    [[{...item,path:'../escape'}],'invalid_path'],[[item,item],'path_conflict'],
    [[item,{...item,path:'a/b'}],'path_conflict'],[[{type:'directory',path:'a'},item],'path_conflict'],
    [[{...item,data:'YQ==!'}],'invalid_package'],[[{...item,type:'symlink'}],'invalid_package']
  ]){
    await fs.writeFile(path,JSON.stringify({version:1,entries}));
    await assert.rejects(process(unpack,privateData('blob',{path})),{code});
  }
  await assert.rejects(fs.stat(join(ctx.workspace,'escape')),{code:'ENOENT'});
});

test('extraction requires declared directories and never leaks private paths in filesystem failures',async t=>{
  const {ctx,process}=await fixture(t),path=join(ctx.workspace,'archive');
  const input=privateData('blob',{path});
  for(const name of ['missing/file','sensitive-name'.repeat(40)]){
    await fs.writeFile(path,JSON.stringify({version:1,entries:[{type:'file',path:name,data:''}]}));
    await assert.rejects(process(unpack,input),error=>error.code==='invalid_path'&&!error.message.includes('sensitive-name'));
  }
  await fs.unlink(path);
  await assert.rejects(process(decrypt,input),error=>error.code==='filesystem_denied'&&!error.message.includes(ctx.workspace));
});
