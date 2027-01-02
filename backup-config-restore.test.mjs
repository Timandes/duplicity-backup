import {syntheticDirectSource} from './test-fixtures/direct-execution.mjs';
import {createHash} from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {join} from 'node:path';
import os from 'node:os';
import {spawnSync} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import {createStore} from './backup-store.mjs';
import {createWorkflow} from './backup-workflow.mjs';
import {encodeConfigPackage,decodeConfigPackage} from './backup-config-package.mjs';
import {entity,chain,taskBody,duplicity} from './test-fixtures/entities.mjs';

const password='synthetic-package-secret',schedule={mode:'cron',timeZone:'UTC',enabled:true,expression:'0 0 * * *'};
const empty={schemaVersion:3,sources:[],processors:[],targets:[],tasks:[],generations:[],remoteConfigs:[],rcloneDefinitions:[],settings:{scheduledConcurrency:5}};
const engine=()=>({status:async()=>({duplicity:{state:'missing'},rclone:{state:'missing'}}),stop:async()=>{}});
async function fixture(t,options={}){
 const root=await fs.mkdtemp(join(os.tmpdir(),'db-restore-')),stateDir=join(root,'state'),tempDir=join(root,'tmp');
 const store=createStore({stateDir});
 const flow=createWorkflow({store,engine:engine(),shares:{},tempDir,...options});
 t.after(async()=>{await flow.close();await fs.rm(root,{recursive:true,force:true});});
 return {root,flow,store,stateDir,tempDir};
}
async function configure(flow,withSchedule=false){
 const source=await flow.createSource(1000,entity('self-config',{scope:'complete-takeover'}));
 const archive=await flow.createProcessor(1000,entity('archive',{direction:'pack',format:'json'}));
 const gzip=await flow.createProcessor(1000,entity('compression',{direction:'compress',algorithm:'gzip'}));
 const seal=await flow.createProcessor(1000,entity('encryption',{direction:'encrypt',format:'aes-256-gcm',credential:password}));
 const processor=await flow.createProcessor(1000,chain(archive.id,gzip.id,seal.id));
 const target=await flow.createTarget(1000,entity('download',{fileName:'配置.bin'}));
 const task=await flow.createTask(1000,taskBody(source.id,processor.id,target.id,{name:'export',type:'export-config'}));
 if(!withSchedule)return task;
 const file=await flow.createTarget(1000,entity('file',{location:{kind:'native',url:'s3://bucket/settings'}}));
 const durable=await flow.createTask(1000,taskBody(source.id,processor.id,file.id,{name:'scheduled',type:'export-config'}));
 await flow.saveSchedule(1000,durable.id,{schedule,expectedRevision:durable.revision});
 return task;
}
async function exported(flow,task){
 const request=await flow.submit(1000,task.id,{expectedRevision:task.revision});
 let run;
 for(let i=0;i<300;i++){
  [run]=await flow.runs(task.id);
  if(run.id===request.id&&!['queued','running'].includes(run.state))break;
  await delay(10);
 }
 assert.equal(run.state,'succeeded',JSON.stringify(run));
 assert.equal(run.result.kind,'download');
 assert.doesNotMatch(JSON.stringify(run),/synthetic-package-secret|PRIVATE/);
 await assert.rejects(flow.readDownload(1001,run.result.downloadToken),{code:'download_not_found'});
 const {file}=await flow.readDownload(1000,run.result.downloadToken);
 try{return await file.readFile();}finally{await file.close();}
}
async function preview(flow,bytes){
 const {uploadId}=await flow.uploadConfig(1000,bytes);
 return flow.previewConfig(1000,{uploadId,password});
}
async function finished(flow){
 for(let i=0;i<500;i++){
  const {operation}=await flow.configImportStatus(1000);
  if(operation&&operation.state!=='running')return operation;
  await delay(10);
 }
 assert.fail('maintenance never completed');
}
test('configuration takeover preserves composite live drafts and historical crypt closures independently',async t=>{
 const seen=[];
 const platform=()=>({status:async()=>({duplicity:{state:'ready'},rclone:{state:'ready'}}),stop:async()=>{},
  run:async args=>{seen.push(await fs.readFile(args.rcloneConfigPath,'utf8'));return [{id:'20261212T010000Z',time:'2026-12-12T01:00:00.000Z',type:'full'}];}});
 const shares={resolve:async()=>({path:'/synthetic',label:'synthetic',readable:true,writable:true}),authorize:async()=>true};
 const original=await fixture(t,{engine:platform(),shares}),fresh=await fixture(t,{engine:platform(),shares});
 const {flow,store}=original,exportTask=await configure(flow);
 await flow.importRclone(1000,{config:'[leaf]\ntype=sftp\nhost=nas\nknown_hosts=PRIVATE-HOST\npass=PRIVATE-LOGIN\n[vault]\ntype=crypt\nremote=leaf:data\npassword=PRIVATE-CRYPT-OLD\n[root]\ntype=alias\nremote=vault:\n',names:['leaf','vault','root'],expectedRevision:(await flow.rcloneRemotes()).revision});
 const source=await flow.createSource(1000,entity('directory',{shareId:'data',path:'photos'}));
 const processor=await flow.createProcessor(1000,duplicity());
 const target=await flow.createTarget(1000,entity('duplicity',{location:{kind:'rclone',remote:'root',path:'archive'}}));
 const backup=await flow.createTask(1000,taskBody(source.id,processor.id,target.id));
 await flow.importRclone(1000,{config:'[vault]\ntype=crypt\nremote=leaf:data\npassword=PRIVATE-CRYPT-NEW\n',names:['vault'],replace:true,expectedRevision:(await flow.rcloneRemotes()).revision});
 await flow.importRclone(1000,{config:'[leaf]\ntype=sftp\nhost=nas\n',names:['leaf'],replace:true,expectedRevision:(await flow.rcloneRemotes()).revision});
 const bytes=await exported(flow,exportTask),snapshot=await decodeConfigPackage(bytes,password);
 assert.equal(snapshot.rcloneDefinitions.length,3);
 assert.doesNotMatch(snapshot.rcloneDefinitions.find(r=>r.id==='leaf').config,/PRIVATE-HOST|PRIVATE-LOGIN/);
 assert.match(snapshot.generations.find(g=>g.id===backup.generationId).remoteConfig,/PRIVATE-CRYPT-OLD/);
 assert.equal((await store.generations(backup.id)).length,2);
 const info=await preview(fresh.flow,bytes);await fresh.flow.applyConfig(1000,{token:info.token});
 assert.equal((await finished(fresh.flow)).state,'succeeded');
 const catalog=await fresh.flow.rcloneRemotes();
 assert.deepEqual(catalog.remotes.map(r=>r.ready),[false,false,false]);
 assert.doesNotMatch(JSON.stringify(catalog),/PRIVATE-/);
 const current=(await fresh.flow.tasks()).find(t=>t.id===backup.id);
 await assert.rejects(fresh.flow.submit(1000,current.id,{expectedRevision:current.revision}),{code:'rclone_not_ready'});
 await fresh.flow.points(1000,current.id,{expectedRevision:current.revision,generationId:backup.generationId});
 assert.match(seen.at(-1),/PRIVATE-CRYPT-OLD/);assert.match(seen.at(-1),/PRIVATE-LOGIN/);assert.match(seen.at(-1),/known_hosts_file/);
 const restored=(await fresh.flow.tasks()).find(t=>t.id===exportTask.id);
 const roundTrip=await decodeConfigPackage(await exported(fresh.flow,restored),password);
 assert.deepEqual(roundTrip.rcloneDefinitions,snapshot.rcloneDefinitions);
 assert.deepEqual(roundTrip.remoteConfigs,snapshot.remoteConfigs);
 assert.deepEqual(roundTrip.generations,snapshot.generations);
});
test('fresh installations can export and import complete encrypted configuration without Duplicity or a prior backup',async t=>{
 const original=await fixture(t),fresh=await fixture(t);
 const {flow}=original,task=await configure(flow,true);
 const revision=(await flow.rcloneRemotes()).revision;
 await flow.importRclone(1000,{config:'[ssh]\ntype=sftp\nhost=nas.test\nknown_hosts=nas.test ssh-ed25519 PRIVATE\npass=OBSCURED\n[incomplete]\ntype=sftp\nhost=incomplete.test\n',names:['ssh','incomplete'],expectedRevision:revision});
 await flow.saveSettings(1000,{scheduledConcurrency:3});
 const bytes=await exported(flow,task);
 assert.deepEqual(await fs.readdir(join(original.tempDir,'operations')),[]);
 assert.equal(bytes.includes(password),false);
 const data=await decodeConfigPackage(bytes,password);
 assert.equal(data.tasks.length,2);assert.equal(data.generations.length,2);assert.equal(data.remoteConfigs.length,1);assert.equal(data.rcloneDefinitions.length,2);
 assert.equal(data.processors.find(p=>p.type==='encryption').ext.credential,password);
 assert.match(data.remoteConfigs[0].config,/PRIVATE/);assert.equal(data.runs,undefined);
 const info=await preview(fresh.flow,bytes);
 assert.equal(info.counts.tasks,2);assert.equal(info.counts.generations,2);assert.deepEqual(info.names.tasks,['export','scheduled']);assert.equal(info.pausedSchedules,1);
 assert.doesNotMatch(JSON.stringify(info),/PRIVATE|OBSCURED|synthetic-package-secret/);
 assert.deepEqual(await fresh.flow.tasks(),[]);
 const body={token:info.token};
 await assert.rejects(fresh.flow.applyConfig(1001,body),{code:'import_expired'});
 const started=await fresh.flow.applyConfig(1000,body);
 assert.equal(started.state,'running');
 assert.equal((await fresh.flow.applyConfig(1000,body)).operationId,started.operationId);
 assert.deepEqual(await fresh.flow.configImportStatus(1001),{operation:null});
 const complete=await finished(fresh.flow);assert.equal(complete.state,'succeeded',JSON.stringify(complete));
 assert.equal((await fresh.flow.applyConfig(1000,body)).operationId,started.operationId);
 const [restored,scheduled]=await fresh.flow.tasks();
 assert.equal(restored.id,task.id);assert.equal(scheduled.schedule.enabled,false);assert.equal(scheduled.executionUid,undefined);assert.equal(scheduled.nextRunAt,null);
 assert.deepEqual(await fresh.flow.runs(task.id),[]);assert.deepEqual(await fresh.flow.settings(),{scheduledConcurrency:3});
 assert.deepEqual((await fresh.flow.rcloneRemotes()).remotes.map(r=>[r.name,r.ready]),[['incomplete',false],['ssh',true]]);
 const physical=await fs.readFile(join(fresh.stateDir,'rclone.conf'),'utf8');
 const hostFile=/known_hosts_file = (.+)/.exec(physical)[1];assert.ok(hostFile.startsWith(join(fresh.stateDir,'rclone-hosts')+'/'));
 assert.match(await fs.readFile(hostFile,'utf8'),/PRIVATE/);
 const roundTrip=await decodeConfigPackage(await exported(fresh.flow,restored),password);
 assert.deepEqual(roundTrip.remoteConfigs,data.remoteConfigs);
 assert.deepEqual(roundTrip.generations,data.generations);
 assert.deepEqual((await fs.readdir(fresh.root)).sort(),['state','tmp']);
});
test('tampered, truncated, wrong-password, stale and cross-UID imports leave current state intact',async t=>{
 const {flow}=await fixture(t),bytes=await encodeConfigPackage(empty,password);
 const tampered=Buffer.from(bytes);tampered[tampered.length-1]^=1;
 for(const invalid of [tampered,bytes.subarray(0,-1),Buffer.from('old format')])await assert.rejects(preview(flow,invalid),{code:'invalid_package'});
 const {uploadId}=await flow.uploadConfig(1000,bytes);
 await assert.rejects(flow.previewConfig(1001,{uploadId,password}),{code:'import_expired'});
 await assert.rejects(flow.previewConfig(1000,{uploadId,password:'wrong'}),{code:'invalid_package'});
 const reading=flow.previewConfig(1000,{uploadId,password});
 await assert.rejects(flow.previewConfig(1000,{uploadId,password}),{code:'operation_busy'});
 const {token}=await reading;
 await flow.saveSettings(1000,{scheduledConcurrency:4});
 await assert.rejects(flow.applyConfig(1000,{token}),{code:'configuration_changed'});
 assert.deepEqual(await flow.settings(),{scheduledConcurrency:4});
 assert.deepEqual(await flow.configImportStatus(1000),{operation:null});
});
test('activation failure rolls back database, Remotes and enabled schedules behind the same workflow',async t=>{
 let attempts=0;
 const {flow,root}=await fixture(t,{storeFactory:options=>{
  const store=createStore(options);
  if(++attempts===1)store.init=async()=>{throw Error('PRIVATE activation error');};
  return store;
 }});
 await configure(flow,true);const [,task]=await flow.tasks();
 const prior=flow.forInstance((await flow.status()).configurationInstance);
 await flow.importRclone(1000,{config:'[old]\ntype=s3\nsecret_access_key=PRIVATE',names:['old'],expectedRevision:(await flow.rcloneRemotes()).revision});
 const {token}=await preview(flow,await encodeConfigPackage(empty,password));
 await flow.applyConfig(1000,{token});const result=await finished(flow);
 assert.equal(result.state,'failed');assert.doesNotMatch(JSON.stringify(result),/PRIVATE/);
 assert.equal((await flow.rcloneRemotes()).remotes[0].name,'old');
 const [,restored]=await flow.tasks();assert.equal(restored.id,task.id);assert.equal(restored.schedule.enabled,true);assert.equal(restored.executionUid,1000);
 assert.equal((await flow.scheduling()).available,true);assert.equal(attempts,2);
 await assert.rejects(prior.tasks(),{code:'configuration_instance_changed'});
 assert.deepEqual((await fs.readdir(root)).sort(),['state','tmp']);
});
test('maintenance cancels active and queued runs and a direct probe, then waits for cleanup before closing the database',async t=>{
 const started=Promise.withResolvers(),cleaning=Promise.withResolvers(),release=Promise.withResolvers(),probe=Promise.withResolvers(),probeStopped=Promise.withResolvers();
 const synthetic={...engine(),status:async()=>({duplicity:{state:'ready'}}),
  testRclone:async({signal})=>{probe.resolve();await new Promise(r=>signal.addEventListener('abort',r,{once:true}));probeStopped.resolve();},
  run:async({signal})=>{started.resolve();await new Promise(r=>signal.addEventListener('abort',r,{once:true}));cleaning.resolve();await release.promise;signal.throwIfAborted();}
 };
 const {flow,stateDir}=await fixture(t,{engine:synthetic,shares:{resolve:async()=>({path:'/synthetic'}),authorize:async()=>true},fileOps:{openDirectSource:syntheticDirectSource}});
 const original=await flow.createSource(1000,entity('directory',{shareId:'share',path:'source'}));
 const processor=await flow.createProcessor(1000,duplicity()),target=await flow.createTarget(1000,entity('duplicity',{location:{kind:'native',url:'s3://synthetic/archive'}}));
 const task=await flow.createTask(1000,taskBody(original.id,processor.id,target.id));
 const point=await flow.createSource(1000,entity('duplicity-point',{sourceTaskId:task.id,generationId:task.generationId,point:'20261212T010000Z'}));
 const nop=await flow.createProcessor(1000,entity('nop')),dir=await flow.createTarget(1000,entity('directory',{shareId:'share',path:'restore',mode:'create-new'}));
 const restore=await flow.createTask(1000,taskBody(point.id,nop.id,dir.id,{type:'restore'}));
 const {revision}=await flow.importRclone(1000,{config:'[cloud]\ntype=s3',names:['cloud'],expectedRevision:(await flow.rcloneRemotes()).revision});
 const {token}=await preview(flow,await encodeConfigPackage(empty,password));
 const inode=(await fs.stat(stateDir)).ino;
 await flow.submit(1000,task.id,{expectedRevision:1});await started.promise;
 await flow.submit(1000,restore.id,{expectedRevision:1});
 const probing=assert.rejects(flow.testRclone(1000,'cloud',{expectedRevision:revision}),{code:'operation_interrupted'});await probe.promise;
 try{
  await flow.applyConfig(1000,{token});await cleaning.promise;await probeStopped.promise;await probing;
  assert.equal((await flow.status()).maintenance,true);
  await assert.rejects(flow.submit(1000,task.id,{expectedRevision:1}),{code:'maintenance_active'});
  await assert.rejects(flow.saveSettings(1000,{scheduledConcurrency:7}),{code:'maintenance_active'});
  assert.equal((await fs.stat(stateDir)).ino,inode);
 }finally{release.resolve();}
 assert.equal((await finished(flow)).state,'succeeded');assert.notEqual((await fs.stat(stateDir)).ino,inode);
 assert.deepEqual(await flow.tasks(),[]);
});
test('startup never follows a restore journal symlink or removes the referenced file',async t=>{
 const {flow,root}=await fixture(t),other=join(root,'unrelated');
 await fs.writeFile(other,'unrelated',{mode:0o600});
 await fs.symlink(other,join(root,'.state.restore.json'));
 await assert.rejects(flow.init(),{code:'storage_unavailable'});
 assert.equal(await fs.readFile(other,'utf8'),'unrelated');
});
test('startup reclaims private operation and download remnants without touching unrelated files',async t=>{
 const {flow,tempDir}=await fixture(t);
 await fs.mkdir(join(tempDir,'operations','operation-aaaaaa'),{recursive:true,mode:0o700});
 await fs.writeFile(join(tempDir,'operations','operation-aaaaaa','configuration.json'),'PRIVATE');
 await fs.writeFile(join(tempDir,'operations','other'),'kept');
 await fs.mkdir(join(tempDir,'downloads'),{mode:0o700});
 await fs.writeFile(join(tempDir,'downloads','12345678-1234-1234-1234-123456789012'),'PRIVATE',{mode:0o600});
 await flow.init();
 assert.deepEqual(await fs.readdir(join(tempDir,'operations')),['other']);assert.deepEqual(await fs.readdir(join(tempDir,'downloads')),[]);
});
for(const phase of ['moved-original','activated','committed'])test('startup reconciles import interrupted at '+phase,async t=>{
 const {flow,root,stateDir,tempDir}=await fixture(t);
 const child=spawnSync(process.execPath,['--input-type=module','-e',`
  import fs from 'node:fs/promises';
  import {basename} from 'node:path';
  import {createWorkflow} from './backup-workflow.mjs';
  import {createStore} from './backup-store.mjs';
  import {encodeConfigPackage} from './backup-config-package.mjs';
  const stateDir=${JSON.stringify(stateDir)},tempDir=${JSON.stringify(tempDir)},phase=${JSON.stringify(phase)};
  const engine={stop:async()=>{}};
  const flow=createWorkflow({store:createStore({stateDir}),shares:{},engine,tempDir});
  await flow.saveSettings(1000,{scheduledConcurrency:3});
  const {uploadId}=await flow.uploadConfig(1000,await encodeConfigPackage(${JSON.stringify(empty)},'synthetic'));
  const {token}=await flow.previewConfig(1000,{uploadId,password:'synthetic'});
  const rename=fs.rename,remove=fs.rm;
  fs.rename=async(from,to)=>{
   await rename(from,to);
   if(phase==='moved-original'&&basename(to).endsWith('.previous')||phase==='activated'&&basename(to)==='state')process.exit(41);
  };
  fs.rm=async(path,options)=>{
   if(phase==='committed'&&basename(path).endsWith('.previous'))process.exit(41);
   return remove(path,options);
  };
  await flow.applyConfig(1000,{token});
  await new Promise(resolve=>setTimeout(resolve,2000));
  process.exit(42);
 `],{timeout:6000,encoding:'utf8'});
 assert.equal(child.status,41,child.stderr);
 await flow.init();
 assert.equal((await flow.settings()).scheduledConcurrency,phase==='committed'?5:3);
 assert.deepEqual((await fs.readdir(root)).sort(),['state','tmp']);
});
for(const draft of [true,false])test('portable snapshot keeps frozen access when a referenced Remote '+(draft?'becomes incomplete':'disappears'),async t=>{
 const {flow,stateDir}=await fixture(t,{shares:{resolve:async()=>({path:'/synthetic'})}});
 const config=await configure(flow),before=(await flow.rcloneRemotes()).revision;
 const {revision}=await flow.importRclone(1000,{config:'[cloud]\ntype=s3\nsecret_access_key=FROZEN',names:['cloud'],expectedRevision:before});
 const target=await flow.createTarget(1000,entity('duplicity',{location:{kind:'rclone',remote:'cloud',path:'archive'}}));
 const tree=await flow.createSource(1000,entity('directory',{shareId:'share',path:'photos'})),p=await flow.createProcessor(1000,duplicity());
 const task=await flow.createTask(1000,taskBody(tree.id,p.id,target.id));
 if(draft)await flow.importRclone(1000,{config:'[cloud]\ntype=sftp\nhost=draft.example\npass=UNFINISHED',names:['cloud'],replace:true,expectedRevision:revision});
 else await fs.writeFile(join(stateDir,'rclone.conf'),'');
 const bytes=await exported(flow,config),snapshot=await decodeConfigPackage(bytes,password);
 assert.match(snapshot.remoteConfigs[0].config,/FROZEN/);
 assert.equal(snapshot.rcloneDefinitions.length,draft?1:0);
 const fresh=await fixture(t),{token}=await preview(fresh.flow,bytes);
 await fresh.flow.applyConfig(1000,{token});
 assert.equal((await finished(fresh.flow)).state,'succeeded');
 const remotes=(await fresh.flow.rcloneRemotes()).remotes;
 assert.deepEqual(remotes.map(r=>r.ready),draft?[false]:[]);
 assert.equal((await fresh.flow.generations(task.id))[0].id,task.generationId);
 await assert.rejects(fresh.flow.submit(1000,task.id,{expectedRevision:task.revision}),{code:'rclone_not_ready'});
 const next=await decodeConfigPackage(await exported(fresh.flow,(await fresh.flow.tasks()).find(t=>t.id===config.id)),password);
 assert.deepEqual(next.rcloneDefinitions,snapshot.rcloneDefinitions);
 assert.deepEqual(next.remoteConfigs,snapshot.remoteConfigs);
 assert.deepEqual(next.generations,snapshot.generations);
});
test('expired uploads and previews never authorize maintenance',async t=>{
 let time=1000;
 const {flow}=await fixture(t,{clock:()=>time});
 const bytes=await encodeConfigPackage(empty,password);
 const {uploadId}=await flow.uploadConfig(1000,bytes);
 time+=300001;
 await assert.rejects(flow.previewConfig(1000,{uploadId,password}),{code:'import_expired'});
 const {token}=await preview(flow,bytes);time+=300001;
 await assert.rejects(flow.applyConfig(1000,{token}),{code:'import_expired'});
 assert.deepEqual(await flow.settings(),{scheduledConcurrency:2});
});
test('replacing the closed original directory with a different owned inode never erases the substitution',async t=>{
 const {flow,stateDir,root}=await fixture(t);
 const {token}=await preview(flow,await encodeConfigPackage(empty,password));
 const mkdir=fs.mkdir.bind(fs);
 let swapped=false;
 t.mock.method(fs,'mkdir',async(path,opts)=>{
  if(!swapped&&path===root){
   swapped=true;
   await fs.rename(stateDir,join(root,'original'));
   await mkdir(stateDir,{mode:0o700});
   await fs.writeFile(join(stateDir,'unrelated'),'unrelated');
  }
  return mkdir(path,opts);
 });
 await flow.applyConfig(1000,{token});
 assert.equal((await finished(flow)).state,'failed');
 assert.equal(swapped,true);
 assert.equal(await fs.readFile(join(stateDir,'unrelated'),'utf8'),'unrelated');
 await assert.rejects(fs.stat(join(stateDir,'backup.sqlite')),{code:'ENOENT'});
});

test('a failed commit durability check rolls back without publishing an undurable state',async t=>{
 const {flow,root}=await fixture(t);
 await flow.saveSettings(1000,{scheduledConcurrency:7});
 const {token}=await preview(flow,await encodeConfigPackage(empty,password));
 const open=fs.open.bind(fs);let failed=false;
 t.mock.method(fs,'open',async(path,...args)=>{
  const file=await open(path,...args);
  if(path===root){
   const sync=file.sync.bind(file);
   file.sync=async()=>{
    const marker=await fs.readFile(join(root,'.state.restore.json'),'utf8').catch(()=>null);
    if(!failed&&marker&&JSON.parse(marker).committed){failed=true;throw Error('synthetic sync failure');}
    return sync();
   };
  }
  return file;
 });
 await flow.applyConfig(1000,{token});
 assert.equal((await finished(flow)).state,'failed');assert.equal(failed,true);
 assert.deepEqual(await flow.settings(),{scheduledConcurrency:7});
 assert.deepEqual((await fs.readdir(root)).sort(),['state','tmp']);
});

test('local file exports publish complete encrypted versions and retain only the approved files',async t=>{
 const files=new Map();
 const {flow}=await fixture(t,{shares:{resolve:async()=>({path:'/synthetic'}),authorize:async()=>true},fileOps:{
  openArtifactDirectory:async()=>({
   close:async()=>{},list:async()=>[...files].map(([name,bytes])=>({name,size:bytes.length})),
   read:async(info,consume)=>consume([files.get(info.name)]),
   publishStream:async(makeName,input)=>{const chunks=[];for await(const b of input)chunks.push(b);const bytes=Buffer.concat(chunks),name=makeName({size:bytes.length,digest:createHash('sha256').update(bytes).digest('hex')});files.set(name,bytes);return name;},
   remove:async info=>files.delete(info.name)
  })
 }});
 const template=await configure(flow);
 const target=await flow.createTarget(1000,entity('file',{location:{kind:'local',shareId:'archive',path:'settings'}}));
 const task=await flow.createTask(1000,taskBody(template.ext.sources[0].sourceId,template.processorId,target.id,{type:'export-config',retention:{mode:'files',count:2}}));
 let result;
 for(let n=1;n<=3;n++){
  const request=await flow.submit(1000,task.id,{expectedRevision:task.revision});
  for(let i=0;i<300;i++){
   [result]=await flow.runs(task.id);
   if(result.id===request.id&&!['running','queued'].includes(result.state))break;
   await delay(10);
  }
  assert.equal(result.state,'succeeded',JSON.stringify(result));
  assert.equal(result.result.kind,'file');assert.equal(files.size,Math.min(n,2));
 }
 assert.equal(result.retention.deleted,1);
 const {points}=await flow.points(1000,task.id,{expectedRevision:task.revision});assert.equal(points.length,2);
 const approved=await flow.previewRetention(1000,task.id,{expectedRevision:task.revision,retention:{mode:'files',count:1}});
 assert.equal(approved.files.length,1);assert.equal(approved.frame,undefined);
 const expected=approved.files[0].fileName;
 approved.files.length=0;
 const cleaned=await flow.cleanRetention(1000,task.id,{expectedRevision:task.revision,token:approved.token});
 assert.equal(cleaned.deleted,1);assert.equal(files.size,1);assert.equal(files.has(expected),false);
 assert.equal((await decodeConfigPackage([...files.values()][0],password)).tasks.length,2);
});

for(const scenario of ['clock rollback','same millisecond','missing from preview'])test('file retention protects the exact confirmed receipt on '+scenario,async t=>{
 const files=new Map(),removed=[];
 let lists=0;
 const {flow}=await fixture(t,{shares:{resolve:async()=>({path:'/synthetic'}),authorize:async()=>true},fileOps:{
  openArtifactDirectory:async()=>({
   close:async()=>{},
   async list(){
    ++lists;
    const rows=[...files].map(([name,bytes])=>({name,size:bytes.length}));
    return scenario==='missing from preview'&&lists>1?rows.slice(1):rows;
   },
   read:async(info,consume)=>consume([files.get(info.name)]),
   async publishStream(makeName,input){
    const chunks=[];for await(const b of input)chunks.push(b);const bytes=Buffer.concat(chunks),name=makeName({size:bytes.length,digest:createHash('sha256').update(bytes).digest('hex')});
    files.set(name,bytes);
    // Another machine's verified package sorts ahead of the new one.
    const parts=name.split('-');
    if(scenario==='clock rollback')parts[1]=String(Number(parts[1])+86400000);
    parts[2]=parts[2].slice(0,16)+'f'.repeat(32);
    files.set(parts.join('-'),bytes);return name;
   },
   remove:async({name})=>{removed.push(name);files.delete(name);}
  })
 }});
 const template=await configure(flow);
 const target=await flow.createTarget(1000,entity('file',{location:{kind:'local',shareId:'archive',path:'settings'}}));
 const task=await flow.createTask(1000,taskBody(template.ext.sources[0].sourceId,template.processorId,target.id,{type:'export-config',retention:{mode:'files',count:1}}));
 await flow.submit(1000,task.id,{expectedRevision:task.revision});
 let run;
 for(let i=0;i<300;i++){
  [run]=await flow.runs(task.id);
  if(run&&!['running','queued'].includes(run.state))break;
  await delay(10);
 }
 assert.equal(run.state,'succeeded');assert.ok(run.backupSucceededAt);
 assert.deepEqual(removed,[]);assert.equal(files.has(run.result.fileName),true);
 assert.deepEqual(run.retention,{state:'warning',detail:'retention_uncertain'});
});

test('operations waiting behind apply cannot mutate or admit against the replacement runtime',async t=>{
 const {flow,store}=await fixture(t);
 await configure(flow,true);
 const [,task]=await flow.tasks(),expectedRevision=task.revision;
 const scope=flow.forInstance((await flow.status()).configurationInstance);
 const {token}=await preview(flow,await encodeConfigPackage(await store.exportPrivate(),password));
 const gate=Promise.withResolvers(),release=Promise.withResolvers(),read=store.exportPrivate;
 t.mock.method(store,'exportPrivate',async()=>{gate.resolve();await release.promise;return read();});
 const replacing=scope.applyConfig(1000,{token});
 await gate.promise;
 const result=Promise.allSettled([
  scope.submit(1000,task.id,{expectedRevision}),
  scope.saveSchedule(1000,task.id,{expectedRevision,schedule}),
  scope.saveSettings(1000,{scheduledConcurrency:6})
 ]);
 await delay(10);release.resolve();
 await replacing;
 for(const row of await result){
  assert.equal(row.status,'rejected');
  assert.equal(row.reason.code,'operation_interrupted');
 }
 assert.equal((await finished(flow)).state,'succeeded');
 await assert.rejects(scope.tasks(),{code:'configuration_instance_changed'});
 const [,replacement]=await flow.tasks();
 assert.equal(replacement.revision,expectedRevision);
 assert.equal(replacement.schedule.enabled,false);
 assert.deepEqual(await flow.runs(task.id),[]);
 assert.deepEqual(await flow.settings(),{scheduledConcurrency:2});
});
