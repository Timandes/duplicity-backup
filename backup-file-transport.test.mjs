import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {join} from 'node:path';
import os from 'node:os';
import {createRcloneProbe} from './backup-rclone-probe.mjs';
import * as subject from './backup-file-transport.mjs';

async function fixture(t){
  const root=await fs.realpath(await fs.mkdtemp(join(os.tmpdir(),'db-direct-')));
  const cli=join(root,'rclone'),caFile=join(root,'ca.pem'),trace=join(root,'trace'),cloud=join(root,'cloud');
  await fs.writeFile(caFile,'synthetic CA');
  await fs.writeFile(cli,'#!'+process.execPath+'\n'+`
    import fs from 'node:fs';
    import path from 'node:path';
    const argv=process.argv.slice(2),[command]=argv;
    const config=argv[argv.indexOf('--config')+1],body=fs.readFileSync(config,'utf8');
    const hosts=/known_hosts_file = (.+)/.exec(body)?.[1];
    fs.appendFileSync(${JSON.stringify(trace)},JSON.stringify({argv,env:process.env,body,mode:fs.statSync(config).mode&511,hosts:hosts&&fs.readFileSync(hosts,'utf8')})+'\\n');
    const root=${JSON.stringify(cloud)};
    const [from,to]=argv.slice(argv.indexOf('--')+1).map(value=>value.replace(/^[^/:]+:/,root+'/'));
    if(command==='rcat'&&fs.existsSync(root+'.stream-hang')){fs.mkdirSync(path.dirname(from),{recursive:true});fs.writeFileSync(from,'partial');setInterval(()=>{},1000);}
    else if(fs.existsSync(root+'.hang'))setInterval(()=>{},1000);
    else if(command==='backend')console.log(JSON.stringify({Features:{PutStream:true}}));
    else if(command==='rcat'){fs.mkdirSync(path.dirname(from),{recursive:true});const chunks=[];for await(const b of process.stdin)chunks.push(b);fs.writeFileSync(from,Buffer.concat(chunks),{flag:'wx'});}
    else if(command==='copyto'){fs.mkdirSync(path.dirname(to),{recursive:true});fs.copyFileSync(from,to,fs.constants.COPYFILE_EXCL);}
    else if(command==='moveto'){fs.renameSync(from,to);if(fs.existsSync(root+'.corrupt'))fs.writeFileSync(to,'WRONG');}
    else if(command==='lsjson'){
      if(!fs.existsSync(from)){console.error('directory not found');process.exit(3);}
      console.log(JSON.stringify(fs.readdirSync(from).map(Name=>({Name,Path:Name,Size:fs.statSync(path.join(from,Name)).size,IsDir:false}))));
    }else if(command==='cat')process.stdout.write(fs.readFileSync(from));
    else if(command==='deletefile'){if(fs.existsSync(root+'.cleanup-fail')){console.error('permission denied');process.exit(1);}fs.unlinkSync(from);}
    else process.exit(1);
  `,{mode:0o700});
  const workDir=join(root,'work');
  const probe=createRcloneProbe({workDir,findRclone:async()=>cli,caFile,timeoutMs:1});
  const engine={runFile:args=>probe.runFile(args),obscure:async value=>Buffer.from(value).toString('base64')};
  const source=join(root,'data');
  await fs.writeFile(source,'HELLO',{mode:0o600});
  const ctx={uid:5,workspace:root,runId:'r1',generation:{taskId:'task',id:'gen'},deadlineAt:Date.now()+30000,defer:fn=>t.after(fn)};
  t.after(async()=>{await probe.stop();await fs.rm(root,{force:true,recursive:true});});
  return {ctx,source,root,cloud,workDir,engine,probe,caFile,log:async()=> (await fs.readFile(trace,'utf8')).trim().split('\n').map(line=>JSON.parse(line))};
}
const sftp={kind:'native',url:'sftp://nas.example:2022/base',credentials:{username:'ssh-user',password:'PRIVATE',knownHosts:'nas.example ssh-ed25519 PIN'}};
test('native publication stages in an independent namespace and keeps credentials out of argv and ambient environment',async t=>{
  const f=await fixture(t),transport=subject.createFileTransport(f);
  const receipt=await transport.write(sftp,f.source,f.ctx);
  assert.equal(receipt.kind,'file');
  assert.equal(receipt.size,5);
  assert.doesNotMatch(JSON.stringify(receipt),/ssh-user|PRIVATE|nas.example|\/base/);
  const trace=await f.log(),upload=trace.find(e=>e.argv[0]==='copyto');
  assert.match(upload.argv.at(-1),/:base\/artifacts\/task\/gen\/.+\.partial$/);
  assert.equal(upload.hosts,'nas.example ssh-ed25519 PIN\n');
  assert.match(upload.body,/pass = UFJJVkFURQ==/);
  assert.match(upload.body,/port = 2022/);
  assert.match(upload.body,/shell_type = none/);
  for(const {argv,mode,env} of trace){
    assert.equal(mode,0o600);
    assert.doesNotMatch(JSON.stringify(argv),/ssh-user|PRIVATE|UFJJVkFURQ|PIN|nas.example|--no-check-certificate|--max-duration/);
    assert.equal(argv[argv.indexOf('--ca-cert')+1],f.caFile);
    assert.equal(env.RCLONE_CONFIG,undefined);
    assert.equal(env.HTTP_PROXY,undefined);
  }
  assert.deepEqual(await fs.readdir(f.workDir),[]);
  assert.deepEqual(await fs.readdir(join(f.cloud,'base/artifacts/task/gen')),[receipt.fileName]);
  const data=await transport.read(sftp,receipt.artifactId,f.ctx);
  assert.equal(await fs.readFile(data.handle.path,'utf8'),'HELLO');
  assert.deepEqual(JSON.parse(JSON.stringify(data)),{kind:'blob'});
});

test('remote success exit with corrupted final bytes is uncertain and never eligible for retention',async t=>{
  const f=await fixture(t),transport=subject.createFileTransport(f);
  await fs.writeFile(f.cloud+'.corrupt','');
  await assert.rejects(transport.write(sftp,f.source,f.ctx),{code:'publication_uncertain'});
  assert.deepEqual(await transport.list(sftp,f.ctx),[]);
});

test('native S3 and WebDAV credentials stay in private, verified snapshots',async t=>{
  const f=await fixture(t),transport=subject.createFileTransport(f);
  await transport.list({kind:'native',url:'s3://bucket/sub',credentials:{accessKey:'ACCESS',secretKey:'PRIVATE',sessionToken:'TOKEN'}},f.ctx);
  await transport.list({kind:'native',url:'webdavs://nas.example:1888/sub',credentials:{username:'DAWN',password:'PRIVATE'}},f.ctx);
  const [s3,dav]=await f.log();
  assert.match(s3.body,/session_token = TOKEN/);
  assert.match(s3.argv.at(-1),/:bucket\/sub\/artifacts\//);
  assert.match(dav.body,/url = https:\/\/nas.example:1888\/sub/);
  assert.match(dav.body,/user = DAWN/);
  assert.doesNotMatch(JSON.stringify([s3.argv,dav.argv]),/DAWN|PRIVATE|ACCESS|TOKEN|nas.example/);
});

test('selected rclone snapshots survive mutation, abort, deadline and engine shutdown without leaking credentials',async t=>{
  for(const cause of ['cancel','timeout','stop']){
    const f=await fixture(t),transport=subject.createFileTransport(f),controller=new AbortController();
    await fs.writeFile(f.cloud+'.hang','');
    f.ctx.generation.remoteConfig='[cloud]\ntype=s3\nsecret_access_key=LOCKED';
    f.ctx.signal=controller.signal;
    // Allow the managed launcher and Node fixture to start even when the
    // full suite and Chromium contend for CPU; still exercise a live deadline.
    if(cause==='timeout')f.ctx.deadlineAt=Date.now()+5000;
    const op=transport.list({kind:'rclone',remote:'cloud',path:'bucket'},f.ctx);
    f.ctx.generation.remoteConfig='[cloud]\ntype=s3\nsecret_access_key=NEW';
    const assertion=assert.rejects(op,{code:cause==='timeout'?'cli_timeout':'operation_interrupted'});
    let started=false;
    for(let i=0;i<500;i++){if(await f.log().catch(()=>null)){started=true;break;}await new Promise(r=>setTimeout(r,10));}
    assert.equal(started,true,'fixture CLI must start before cancellation/deadline assertions');
    if(cause==='cancel')controller.abort();
    if(cause==='stop')await f.probe.stop();
    await assertion;
    const [entry]=await f.log();
    assert.match(entry.body,/secret_access_key = LOCKED/);
    assert.doesNotMatch(JSON.stringify(entry.argv),/LOCKED/);
    assert.deepEqual(await fs.readdir(f.workDir),[]);
  }
});

test('file retention counts only intact owned artifacts, revalidates the set, and protects other generations',async t=>{
  const f=await fixture(t),{createTargets}=await import('./backup-targets.mjs');
  let now=Date.now();
  const targets=createTargets({...f,clock:()=>now}),target={name:'file',type:'file',ext:{schemaVersion:1,location:sftp}};
  const data=(await import('./backup-sources.mjs')).privateData('blob',{path:f.source});
  const old=await targets.write(target,data,f.ctx);
  now+=2*86400000;
  const latest=await targets.write(target,data,f.ctx);
  const root=join(f.cloud,'base/artifacts/task/gen');
  for(const name of ['random.bin',old.fileName+'.partial'])await fs.writeFile(join(root,name),'other');
  const plan=await targets.preview(target,{mode:'files',count:1},f.ctx);
  assert.equal(plan.deleteCount,1);
  assert.equal((await targets.preview(target,{mode:'age',age:'1D'},f.ctx)).deleteCount,1);
  assert.deepEqual(await targets.list(target,{...f.ctx,generation:{taskId:'task',id:'other'}}),[]);
  await fs.writeFile(join(root,old.fileName),'WRONG');
  await assert.rejects(targets.clean(target,plan,f.ctx),{code:'retention_changed'});
  await fs.writeFile(join(root,old.fileName),'HELLO');
  assert.deepEqual(await targets.clean(target,plan,f.ctx),{state:'succeeded',deleted:1});
  assert.deepEqual((await fs.readdir(root)).sort(),['random.bin',old.fileName+'.partial',latest.fileName].sort());
});

test('valid files copied from another generation and malformed names never become owned versions',async t=>{
  const f=await fixture(t),transport=subject.createFileTransport(f);
  const point=await transport.write(sftp,f.source,f.ctx);
  const other=join(f.cloud,'base/artifacts/task/other');
  await fs.mkdir(other);
  await fs.copyFile(join(f.cloud,'base/artifacts/task/gen',point.fileName),join(other,point.fileName));
  await fs.writeFile(join(other,'backup.bin'),'HELLO');
  assert.deepEqual(await transport.list(sftp,{...f.ctx,generation:{taskId:'task',id:'other'}}),[]);
});

test('direct SFTP always disables remote shell discovery and preserves absolute native paths',async t=>{
  const f=await fixture(t),transport=subject.createFileTransport(f);
  f.ctx.generation.remoteConfig='[pinned]\ntype = sftp\nhost = ssh.example\nknown_hosts = ssh.example ssh-ed25519 SYNTHETIC\n';
  await transport.list({kind:'rclone',remote:'pinned',path:'home'},f.ctx);
  const [entry]=await f.log();
  assert.match(entry.body,/shell_type = none/);
  assert.match(entry.body,/disable_hashcheck = true/);
  await transport.list({...sftp,url:'sftp://nas.example//absolute'},f.ctx);
  const [,absolute]=await f.log();
  assert.match(absolute.argv.at(-1),/:\/absolute\/artifacts\//);
});

test('streaming file recovery validates all chunks, including zero bytes and early timestamps',async t=>{
  const f=await fixture(t),transport=subject.createFileTransport({...f,clock:()=>1});
  for(const contents of [Buffer.alloc(0),Buffer.alloc(300000,65)]){
    await fs.writeFile(f.source,contents);
    const point=await transport.write(sftp,f.source,f.ctx);
    const blob=await transport.read(sftp,point.artifactId,f.ctx);
    assert.deepEqual(await fs.readFile(blob.handle.path),contents);
  }
});

test('remote configuration acceptance exercises production commands against an isolated CLI fixture',async t=>{
 const f=await fixture(t);
 const {createStore}=await import('./backup-store.mjs');
 const {createWorkflow}=await import('./backup-workflow.mjs');
 const {checkRemotePackages}=await import('./test-fixtures/remote-config-acceptance.mjs');
 const store=createStore({stateDir:join(f.root,'state')});
 const engine={...f.engine,stop:async()=>{},status:async()=>({rclone:{state:'ready'}})};
 const flow=createWorkflow({engine,store,shares:{},tempDir:join(f.root,'temp')});
 try{
  const config='[s3fixture]\ntype=s3\nsecret_access_key=mock\n';
  await flow.importRclone(5,{config,names:['s3fixture'],expectedRevision:(await flow.rcloneRemotes()).revision});
  await checkRemotePackages({flow,store,engine,uid:5,workspace:f.root,remote:'s3fixture',backend:f.cloud});
  assert.ok((await fs.readdir(f.root)).includes('cloud'),'remote package was never published');
  const commands=(await f.log()).map(row=>row.argv[0]);
  assert.equal(commands.filter(c=>c==='rcat').length,4);
  assert.equal(commands.filter(c=>c==='moveto').length,0);
  assert.equal(commands.filter(c=>c==='deletefile').length,2);
  assert.ok(commands.includes('lsjson')&&commands.includes('cat'));
 }finally{await flow.close();}
});

test('stream-only publication rejects a backend without PutStream before consuming its input',async t=>{
 const f=await fixture(t);let consumed=false;
 const cli=join(f.root,'rclone'),code=await fs.readFile(cli,'utf8');await fs.writeFile(cli,code.replace('PutStream:true','PutStream:false'),{mode:0o700});
 const input=(async function*(){consumed=true;yield Buffer.from('private');})();
 await assert.rejects(subject.createFileTransport(f).writeStream(sftp,input,f.ctx),{code:'execution_capability_unavailable'});
 assert.equal(consumed,false);assert.deepEqual((await f.log()).map(row=>row.argv[0]),['backend']);
});


test('remote streaming publication writes one data object and commits only a small marker',async t=>{
 const f=await fixture(t),transport=subject.createFileTransport(f);
 const bytes=Buffer.alloc(200000,65),receipt=await transport.writeStream(sftp,[bytes],f.ctx);
 const trace=await f.log(),root=join(f.cloud,'base/artifacts/task/gen'),names=await fs.readdir(root);
 assert.equal(trace.filter(row=>row.argv[0]==='moveto'||row.argv[0]==='copyto').length,0);
 assert.equal(trace.filter(row=>row.argv[0]==='rcat').length,2);
 assert.equal(names.length,2);assert.match(receipt.fileName,/^db2-.+\.bin$/);
 assert.deepEqual(await fs.readFile(join(root,receipt.fileName)),bytes);
 const {compileExecutionPlan}=await import('./backup-execution-plan.mjs'),{entity}=await import('./test-fixtures/entities.mjs');
 const plan=compileExecutionPlan({id:'gen',taskId:'task',sourcesSnapshot:[{sourceId:'source',mountPath:'',source:{id:'source',revision:1,...entity('directory',{shareId:'share',path:''})}}],processorSnapshot:{id:'archive',revision:1,...entity('archive',{format:'json',direction:'pack'})},targetSnapshot:{id:'target',revision:1,...entity('file',{location:sftp})}});
 const observed=trace.map(({argv})=>{const args=[...argv],ca=args.indexOf('--ca-cert');if(ca>=0)args.splice(ca,2);args[args.indexOf('--config')+1]='$REMOTE_CONFIG';const count=args.indexOf('--count');if(count>=0)args[count+1]='$BYTE_COUNT_PLUS_ONE';args[args.length-1]='$TARGET_ARTIFACT_NAMESPACE'+(args.at(-1).endsWith('.bin')?'/$OWNED_DATA_OBJECT':args.at(-1).endsWith('.complete')?'/$OWNED_COMPLETION_MARKER':'');return args;});
 assert.deepEqual(plan.steps.at(-1).commands.map(c=>c.arguments),observed);
 const marker=names.find(n=>n.endsWith('.complete'));assert.ok(marker);assert.equal((await fs.stat(join(root,marker))).size,0);
 assert.equal((await transport.list(sftp,f.ctx)).length,1);
 await fs.unlink(join(root,marker));assert.deepEqual(await transport.list(sftp,f.ctx),[]);
});

test('interrupted stream uses an independent bounded cleanup and records uncertainty',async t=>{
 for(const cleanupFails of [false,true]){
  const f=await fixture(t),events=[],controller=new AbortController(),transport=subject.createFileTransport(f);
  f.ctx.signal=controller.signal;f.ctx.report=e=>events.push(e);
  await fs.writeFile(f.cloud+'.stream-hang','');if(cleanupFails)await fs.writeFile(f.cloud+'.cleanup-fail','');
  const pending=transport.writeStream(sftp,[Buffer.alloc(100000)],f.ctx),assertion=assert.rejects(pending,{code:'operation_interrupted'});
  let started=false;for(let n=0;n<500;n++){if((await f.log().catch(()=>[])).some(r=>r.argv[0]==='rcat')){started=true;break;}await new Promise(r=>setTimeout(r,10));}
  assert.equal(started,true);controller.abort();await assertion;
  const trace=await f.log();assert.ok(trace.some(r=>r.argv[0]==='deletefile'));
  const remaining=await fs.readdir(join(f.cloud,'base/artifacts/task/gen'));assert.equal(remaining.length,cleanupFails?1:0);
  assert.equal(events.some(e=>e.detail==='cleanup_uncertain'),cleanupFails);
 }
});

test('legacy and marker versions share chronological retention ordering and independent deletion',async t=>{
 const f=await fixture(t);let now=2000;const transport=subject.createFileTransport({...f,clock:()=>now});
 const legacy=await transport.write(sftp,f.source,f.ctx);now=1000;
 const streamed=await transport.writeStream(sftp,[],f.ctx);
 assert.deepEqual((await transport.list(sftp,f.ctx)).map(row=>row.artifactId),[legacy.artifactId,streamed.artifactId]);
 await transport.remove(sftp,streamed,f.ctx);assert.deepEqual(await fs.readdir(join(f.cloud,'base/artifacts/task/gen')),[legacy.fileName]);
 await transport.remove(sftp,legacy,f.ctx);assert.deepEqual(await transport.list(sftp,f.ctx),[]);
});

test('a lost marker commit response is uncertain and cleans only its owned objects',async t=>{
 const f=await fixture(t),run=f.engine.runFile;
 f.engine.runFile=async args=>{const result=await run(args);if(args.operation==='stream-publish')throw Object.assign(Error(),{code:'cli_timeout'});return result;};
 const transport=subject.createFileTransport(f);
 await assert.rejects(transport.writeStream(sftp,[Buffer.from('content')],f.ctx),{code:'publication_uncertain'});
 assert.deepEqual(await transport.list(sftp,f.ctx),[]);assert.deepEqual(await fs.readdir(join(f.cloud,'base/artifacts/task/gen')),[]);
});
