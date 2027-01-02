import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs/promises';import os from 'node:os';import {createHash} from 'node:crypto';import {join} from 'node:path';
import {fileCommand} from './backup-file-transport.mjs';import * as target from './backup-execution-targets.mjs';
test('stream upload is stdin based and only publishes to a validated artifact namespace',()=>{
 const stage='db2-1234567890123-'+createHash('sha256').update('task/gen').digest('hex').slice(0,16)+'a'.repeat(32)+'.bin';
 const command=fileCommand({operation:'stream-upload',remote:'cloud',path:'bucket/artifacts/task/gen',stage,input:[Buffer.from('bytes')]});
 assert.deepEqual(command.args,['rcat']);assert.deepEqual(command.operands,['cloud:bucket/artifacts/task/gen/'+stage]);assert.ok(command.input);
 assert.throws(()=>fileCommand({operation:'stream-upload',remote:'cloud',path:'bucket/artifacts/task/gen',stage:'../outside',input:[]}),{code:'invalid_path'});
});
test('download target writes only its final artifact and removes failed output',async t=>{
 const root=await fs.realpath(await fs.mkdtemp(join(os.tmpdir(),'db-stream-sink-')));t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const ctx={uid:5,runId:'run',generation:{id:'gen',taskId:'task'},deadlineAt:Date.now()+30000};
 const sink=target.createExecutionTargets({downloadDir:root});t.after(()=>sink.close());
 const bytes=async function*(){yield Buffer.from('one');yield Buffer.from('two');};
 const result=await sink.download('file.bin',bytes(),ctx);assert.equal(result.size,6);assert.equal((await fs.readdir(root)).length,1);
 const opened=await sink.readDownload(5,result.downloadToken);assert.equal(await opened.file.readFile('utf8'),'onetwo');await opened.file.close();
 const failed=async function*(){yield Buffer.from('part');throw Error('upstream');};await assert.rejects(sink.download('bad',failed(),ctx));assert.equal((await fs.readdir(root)).length,1);
});

test('direct directory output stays writable under a restrictive umask',{skip:process.platform!=='linux'},async t=>{
 const root=await fs.realpath(await fs.mkdtemp(join(os.tmpdir(),'db-direct-umask-')));t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const handle=await fs.open(root),prior=process.umask(0o177),ctx={deadlineAt:Date.now()+30000};
 try{await target.writeEntries([{type:'directory',path:'explicit'},{type:'file',path:'explicit/file',open:async function*(){yield Buffer.from('one');}},{type:'file',path:'implicit/file',open:async function*(){yield Buffer.from('two');}}],handle.fd,ctx);
  assert.equal(await fs.readFile(join(root,'explicit/file'),'utf8'),'one');assert.equal(await fs.readFile(join(root,'implicit/file'),'utf8'),'two');
 }finally{process.umask(prior);await handle.close();}
});

test('direct restore rejects target reserve exhaustion before and after the engine without publication',async t=>{
 for(const phase of ['before','after']){
  let restored=0,published=0;const statfs=fs.statfs.bind(fs);
  t.mock.method(fs,'statfs',async(path,opts)=>path==='/synthetic-target'?{blocks:100000n,bsize:4096n,bavail:phase==='before'||restored?0n:90000n}:statfs(path,opts));
  const shares={resolve:async()=>({path:'/target-root'}),authorize:async()=>true};
  const sink=target.createExecutionTargets({shares,fileOps:{createDirectOutput:async()=>({path:'/synthetic-target',fd:17,verify:async()=>{},publish:async()=>{published++;},close:async()=>{}}),validateOutputTree:async()=>{}}});
  await assert.rejects(sink.restoreInto({ext:{shareId:'share',path:'new'}},{uid:5,deadlineAt:Date.now()+30000},async()=>{restored++;}),{code:'insufficient_space'});
  assert.equal(published,0);assert.equal(restored,phase==='before'?0:1);t.mock.restoreAll();
 }
});
