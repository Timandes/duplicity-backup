import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {join} from 'node:path';
import os from 'node:os';
import {entity,duplicity} from './test-fixtures/entities.mjs';
import {privateData} from './backup-sources.mjs';
import {createEngine} from './backup-engine.mjs';
import * as subject from './backup-targets.mjs';
const download=entity('download',{fileName:'settings.dbak'});
const directory=entity('directory',{shareId:'share',path:'new',mode:'create-new'});
const config=entity('application-config',{mode:'replace',scheduling:'paused'});
const repository=entity('duplicity',{location:{kind:'native',url:'s3://bucket/base',credentials:{accessKey:'SECRET'}}});
const file=entity('file',{location:{kind:'local',shareId:'share',path:'base'}});

async function setup(t){
  const root=await fs.realpath(await fs.mkdtemp(join(os.tmpdir(),'db-targets-')));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const workspace=join(root,'private'),path=join(workspace,'data');
  await fs.mkdir(workspace,{mode:0o700});
  await fs.writeFile(path,'BYTES',{mode:0o600});
  const ctx={uid:5,workspace,runId:'r1',generation:{taskId:'task',id:'gen'},deadlineAt:Date.now()+30000,defer:fn=>t.after(fn)};
  return {ctx,downloadDir:join(root,'downloads'),root,blob:privateData('blob',{path,encrypted:true}),files:privateData('files',{root:workspace})};
}
test('mismatched data, missing private handles and plaintext configuration fail before side effects',async t=>{
  const f=await setup(t),targets=subject.createTargets(f);
  for(const [target,data] of [[file,f.files],[repository,f.files],[directory,f.blob],[download,{...f.blob}],
    [file,privateData('repository-plan',{})],[config,f.blob],[download,privateData('blob',{path:f.blob.handle.path,content:'configuration'})],
    [directory,privateData('files',{root:f.ctx.workspace,configuration:true})]]){
    await assert.rejects(targets.write(target,data,f.ctx),{code:'incompatible_processor'});
  }
  await assert.rejects(targets.preview(file,{mode:'chains',count:1},f.ctx),{code:'invalid_retention'});
  await assert.rejects(targets.preview(repository,{mode:'files',count:1},f.ctx),{code:'invalid_retention'});
  await assert.rejects(targets.preview(download,{mode:'age',age:'2D'},f.ctx),{code:'invalid_retention'});
  await assert.rejects(targets.write(download,f.blob,{...f.ctx,deadlineAt:0}),{code:'operation_interrupted'});
  await assert.rejects(targets.write(download,f.blob,{...f.ctx,signal:AbortSignal.abort()}),{code:'operation_interrupted'});
});

test('download token outlives the operation workspace, expires and never crosses UIDs',async t=>{
  const f=await setup(t);
  let now=Date.now();
  const targets=subject.createTargets({...f,clock:()=>now});
  t.after(()=>targets.close());
  const receipt=await targets.write(download,f.blob,f.ctx);
  assert.equal(receipt.kind,'download');
  assert.equal(receipt.size,5);
  assert.match(receipt.downloadToken,/^[a-zA-Z0-9_-]{32,}$/);
  assert.doesNotMatch(JSON.stringify(receipt),/private|BYTES|\/|handle/);
  await fs.rm(f.ctx.workspace,{recursive:true});
  await assert.rejects(targets.readDownload(7,receipt.downloadToken),{code:'download_not_found'});
  const opened=await targets.readDownload(5,receipt.downloadToken);
  try{
    assert.equal(opened.fileName,'settings.dbak');
    assert.equal((await opened.file.stat()).mode&0o777,0o600);
    assert.equal(await opened.file.readFile('utf8'),'BYTES');
  }finally{await opened.file.close();}
  now=Date.parse(receipt.expiresAt);
  await assert.rejects(targets.readDownload(5,receipt.downloadToken),{code:'download_not_found'});
  assert.deepEqual(await fs.readdir(f.downloadDir),[]);
});

test('configuration replacement requires the dedicated maintenance context and validated snapshot',async t=>{
  const f=await setup(t),targets=subject.createTargets(f);
  const snapshot={schemaVersion:3,settings:{scheduledConcurrency:2},sources:[],processors:[],targets:[],tasks:[],generations:[],remoteConfigs:[],rcloneDefinitions:[]};
  const data=privateData('validated-config',{snapshot});
  let applied;
  const ctx={...f.ctx,applyConfiguration:async value=>{applied=value;}};
  await assert.rejects(targets.write(config,data,ctx),{code:'maintenance_required'});
  assert.equal(applied,undefined);
  ctx.maintenance=true;
  await assert.rejects(targets.write(config,privateData('validated-config',{snapshot:{}}),ctx),{code:'invalid_snapshot'});
  const receipt=await targets.write(config,data,ctx);
  assert.deepEqual(applied,snapshot);
  assert.equal(receipt.kind,'configuration');
  assert.doesNotMatch(JSON.stringify(receipt),/settings|snapshot/);
});

test('directory publication delegates to authorized no-overwrite restore and rejects changed grants',async t=>{
  const f=await setup(t),share=join(f.root,'share');
  await fs.mkdir(share);
  let allowed=true;
  const shares={resolve:async()=>({path:share}),authorize:async(uid,actual,mode)=>allowed&&uid===5&&actual===share&&mode==='write'};
  const fileOps={async publishRestore(root,relative,source,authorize){
    await authorize(source,'read');
    await authorize(root,'write');
    try{await fs.mkdir(join(root,relative));}catch{throw Object.assign(Error('target_exists'),{code:'target_exists'});}
    await fs.copyFile(join(source,'data'),join(root,relative,'data'));
  }};
  const targets=subject.createTargets({shares,fileOps});
  assert.equal((await targets.write(directory,f.files,f.ctx)).kind,'directory');
  await assert.rejects(targets.write(directory,f.files,f.ctx),{code:'target_exists'});
  allowed=false;
  await assert.rejects(targets.write(directory,f.files,f.ctx),{code:'authorization_required'});
  assert.equal(await fs.readFile(join(share,'new/data'),'utf8'),'BYTES');
});

test('a frozen repository plan produces one managed CLI backup with its private settings and independent repository namespace',async t=>{
  const f=await setup(t),cli=join(f.root,'cli'),trace=join(f.root,'trace');
  await fs.writeFile(cli,'#!'+process.execPath+'\n'+`
    import fs from 'node:fs';
    fs.appendFileSync(${JSON.stringify(trace)},JSON.stringify({argv:process.argv.slice(2),pass:process.env.PASSPHRASE,key:process.env.AWS_ACCESS_KEY_ID})+'\\n');
  `,{mode:0o700});
  const engine=createEngine({cliPath:cli,workDir:join(f.root,'engine')});
  t.after(()=>engine.stop());
  const targets=subject.createTargets({engine});
  const settings=duplicity({mode:'full-only',encryption:{enabled:true,credential:'PHRASE'},compression:false,volumeSizeMiB:17}).ext;
  const plan=privateData('repository-plan',{input:f.files,settings});
  const result=await targets.write(repository,plan,f.ctx);
  assert.equal(result.kind,'restore-point');
  assert.equal(result.completed,true);
  assert.doesNotMatch(JSON.stringify(result),/PHRASE|SECRET|settings|bucket/);
  const observed=JSON.parse(await fs.readFile(trace,'utf8'));
  assert.equal(observed.pass,'PHRASE');
  assert.equal(observed.key,'SECRET');
  assert.doesNotMatch(JSON.stringify(observed.argv),/SECRET|PHRASE/);
  assert.deepEqual(observed.argv.slice(-3),['full',f.ctx.workspace,'s3://bucket/base/tasks/task/generations/gen']);
  assert.ok(observed.argv.includes('--no-compression'));
  assert.equal(observed.argv[observed.argv.indexOf('--volsize')+1],'17');
  await assert.rejects(subject.createTargets({engine:{run:async()=>({})}}).write(repository,plan,f.ctx),{code:'publication_uncertain'});
});

test('repository retention is bound to real point sets and passes a digest to the registered engine operation',async t=>{
  const f=await setup(t),first='20260301T000000Z',last='20260302T000000Z';
  let points=[first,last];
  const engine={async run({operation,expectedRetention}){
    if(operation==='points')return points.map(id=>({id}));
    if(operation==='retention-preview')return {version:1,points:[...points],chains:[{id:first,points:[first]}]};
    if(operation==='retention-clean'&&/^[a-f0-9]{64}$/.test(expectedRetention)){points=[last];return {};}
    throw Error(operation);
  }};
  f.ctx.generation.processorSnapshot={id:'processor',revision:1,...duplicity()};
  const targets=subject.createTargets({engine});
  const preview=await targets.preview(repository,{mode:'chains',count:1},f.ctx);
  assert.equal(preview.deleteCount,1);
  points.push('20260303T000000Z');
  await assert.rejects(targets.clean(repository,preview,f.ctx),{code:'retention_changed'});
  points.pop();
  assert.deepEqual(await targets.clean(repository,preview,f.ctx),{state:'succeeded',deleted:1});
  assert.deepEqual(await targets.list(repository,f.ctx),[{id:last}]);
  await assert.rejects(targets.read(repository,first,f.ctx),{code:'snapshot_not_allowed'});
});

test('file target defaults to the anchored Linux boundary and fails closed on other hosts',async t=>{
  const f=await setup(t),share=join(f.root,'share');
  await fs.mkdir(share,{mode:0o700});
  const shares={resolve:async()=>({path:share}),authorize:async()=>true};
  const targets=subject.createTargets({shares});
  if(process.platform!=='linux'){
    await assert.rejects(targets.write(file,f.blob,f.ctx),{code:'platform_unsupported'});
    return;
  }
  const point=await targets.write(file,f.blob,f.ctx);
  assert.deepEqual(await targets.list(file,f.ctx),[point]);
  const data=await targets.read(file,point.artifactId,f.ctx);
  assert.equal(await fs.readFile(data.handle.path,'utf8'),'BYTES');
  shares.authorize=async()=>false;
  await assert.rejects(targets.write(file,f.blob,f.ctx),{code:'authorization_required'});
});

test('download rejects post-publication same-size mutation and revokes all tokens on close',async t=>{
  const f=await setup(t),targets=subject.createTargets(f);
  t.after(()=>targets.close());
  // Model a filesystem whose consecutive writes share the same ctime tick.
  // All file contents, ownership, inode and streaming operations remain real.
  const open=fs.open.bind(fs);
  t.mock.method(fs,'open',async(path,...args)=>{
    const handle=await open(path,...args);
    if(String(path).startsWith(f.downloadDir+'/')){
      const stat=handle.stat.bind(handle);
      t.mock.method(handle,'stat',async(...options)=>{const value=await stat(...options);value.ctimeMs=123;return value;});
    }
    return handle;
  });
  const a=await targets.write(download,f.blob,f.ctx);
  const [name]=await fs.readdir(f.downloadDir);
  await fs.writeFile(join(f.downloadDir,name),'WRONG');
  await assert.rejects(targets.readDownload(5,a.downloadToken).then(async opened=>{await opened.file.close();return opened;}),{code:'download_not_found'});
  const b=await targets.write(download,f.blob,f.ctx);
  await targets.close();
  await assert.rejects(targets.readDownload(5,b.downloadToken),{code:'download_not_found'});
  assert.deepEqual(await fs.readdir(f.downloadDir),[]);
});

test('historical Duplicity reads restore only the selected point using frozen rclone config',async t=>{
  const f=await setup(t),cli=join(f.root,'cli');
  const point='20260501T000000Z';
  const target=entity('duplicity',{location:{kind:'rclone',remote:'cloud',path:'bucket/prefix'}});
  f.ctx.generation.processorSnapshot={id:'d',revision:1,...duplicity()};
  f.ctx.generation.remoteConfig='[cloud]\ntype=s3\nsecret_access_key=FROZEN\n';
  const {createRcloneConfig}=await import('./backup-rclone.mjs');
  const rcloneConfig=createRcloneConfig({directory:join(f.root,'state')});
  t.after(()=>rcloneConfig.close());
  const trace=join(f.root,'history');
  const status='INFO 3\nbackend rclone\narchive-dir private\nchain-complete\n full '+point+' 1 noenc\norphaned-sets-num 0\nincomplete-sets-num 0\n\n';
  await fs.writeFile(cli,'#!'+process.execPath+'\n'+`
    import fs from 'node:fs';
    const args=process.argv.slice(2);
    fs.appendFileSync(${JSON.stringify(trace)},JSON.stringify({argv:args,config:fs.readFileSync(process.env.RCLONE_CONFIG,'utf8')})+'\\n');
    if(args.includes('restore'))fs.mkdirSync(args.at(-1));
    fs.writeSync(3,${JSON.stringify(status)});
  `,{mode:0o700});
  const engine=createEngine({cliPath:cli,workDir:join(f.root,'engine'),rclonePaths:['/usr/bin/true']});
  t.after(()=>engine.stop());
  const targets=subject.createTargets({engine,rcloneConfig});
  const data=await targets.read(target,point,f.ctx);
  assert.equal((await fs.stat(data.handle.root)).isDirectory(),true);
  assert.equal(data.kind,'files');
  const [listing,restore]= (await fs.readFile(trace,'utf8')).trim().split('\n').map(line=>JSON.parse(line));
  assert.equal(listing.argv.at(-1),'rclone://cloud:/bucket/prefix/tasks/task/generations/gen');
  assert.match(restore.config,/secret_access_key = FROZEN/);
  assert.equal(restore.argv[restore.argv.indexOf('--time')+1],point);
});

test('a self-config generation cannot publish a blob missing authenticated encryption metadata',async t=>{
  const f=await setup(t),targets=subject.createTargets(f);
  t.after(()=>targets.close());
  f.ctx.generation.sourcesSnapshot=[{source:{type:'self-config'}}];
  const raw=privateData('blob',{path:f.blob.handle.path});
  await assert.rejects(targets.write(download,raw,f.ctx),{code:'incompatible_processor'});
  assert.equal((await targets.write(download,f.blob,f.ctx)).kind,'download');
});

test('Duplicity uses the frozen Remote even when the matching live endpoint changes before CLI startup',async t=>{
  const f=await setup(t),cli=join(f.root,'cli'),trace=join(f.root,'trace');
  const target=entity('duplicity',{location:{kind:'rclone',remote:'cloud',path:'bucket/prefix'}});
  const {createRcloneConfig}=await import('./backup-rclone.mjs');
  const rcloneConfig=createRcloneConfig({directory:join(f.root,'state')});
  t.after(()=>rcloneConfig.close());
  const initial=await rcloneConfig.list();
  const saved=await rcloneConfig.saveRemote('cloud',{create:true,expectedRevision:initial.revision,
    fields:{type:'s3',endpoint:'https://old.example.test',secret_access_key:'FROZEN'}});
  f.ctx.generation.remoteConfig=(await rcloneConfig.selected('cloud')).config;
  await fs.writeFile(cli,'#!'+process.execPath+'\n'+`
    import fs from 'node:fs';
    fs.copyFileSync(process.env.RCLONE_CONFIG,${JSON.stringify(trace)});
  `,{mode:0o700});
  const engine=createEngine({cliPath:cli,workDir:join(f.root,'engine'),rclonePaths:['/usr/bin/true']});
  t.after(()=>engine.stop());
  const run=engine.run;
  engine.run=async args=>{
    await rcloneConfig.saveRemote('cloud',{expectedRevision:saved.revision,
      fields:{endpoint:'https://new.example.test',secret_access_key:'CHANGED'}});
    return run(args);
  };
  const targets=subject.createTargets({engine,rcloneConfig});
  await targets.write(target,privateData('repository-plan',{input:f.files,settings:duplicity().ext}),f.ctx);
  assert.match((await rcloneConfig.selected('cloud')).config,/new\.example\.test/);
  assert.equal(await fs.readFile(trace,'utf8'),f.ctx.generation.remoteConfig);
});

test('native SFTP enforces strict host checks for every accepted spelling of the protocol',async t=>{
  const f=await setup(t),cli=join(f.root,'cli'),trace=join(f.root,'trace');
  await fs.writeFile(cli,'#!'+process.execPath+'\n'+`
    import fs from 'node:fs';
    fs.appendFileSync(${JSON.stringify(trace)},JSON.stringify({args:process.argv.slice(2),pin:fs.readFileSync(process.env.HOME+'/.ssh/known_hosts','utf8')})+'\\n');
  `,{mode:0o700});
  const engine=createEngine({cliPath:cli,workDir:join(f.root,'engine')});
  t.after(()=>engine.stop());
  const targets=subject.createTargets({engine});
  for(const url of ['SFTP://nas.example/data','  sftp://nas.example/data','sFtP://nas.example/data']){
    const location={kind:'native',url,credentials:{username:'backup',knownHosts:'nas.example ssh-ed25519 PIN',password:'PRIVATE'}};
    await targets.write(entity('duplicity',{location}),privateData('repository-plan',{input:f.files,settings:duplicity().ext}),f.ctx);
  }
  const records=(await fs.readFile(trace,'utf8')).trim().split('\n').map(line=>JSON.parse(line));
  assert.equal(records.length,3);
  for(const {args,pin} of records){
    assert.ok(args.includes('--ssh-options=-oStrictHostKeyChecking=yes'));
    assert.equal(pin,'nas.example ssh-ed25519 PIN\n');
    assert.doesNotMatch(JSON.stringify(args),/PRIVATE|PIN/);
  }
});
