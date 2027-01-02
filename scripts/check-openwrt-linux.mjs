/** Destructive only within the explicitly marked disposable fixture VM. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {join,dirname,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {entity,duplicity,taskBody} from '../test-fixtures/entities.mjs';
import {execute as executeTask} from '../test-fixtures/acceptance.mjs';
if(process.platform!=='linux'||process.env.DB_OPENWRT_ACCEPTANCE!=='isolated-fixture'||!process.env.DB_OPENWRT_FIXTURE||!process.env.DB_CLI)throw Error('Requires Linux, DB_CLI and an explicitly selected isolated fixture');
const moduleRoot=resolve(process.env.DB_MODULE_ROOT??'.'),load=name=>import(pathToFileURL(join(moduleRoot,'backup-'+name+'.mjs')));
const [{createOpenWrt},{captureConfiguration},{createStore},{createEngine},{createWorkflow}]=await Promise.all(['openwrt','openwrt-uci','store','engine','workflow'].map(load));
const fixture=JSON.parse(await fs.readFile(process.env.DB_OPENWRT_FIXTURE,'utf8')),connection=fixture.connection;
const root=await fs.mkdtemp(join(tmpdir(),'openwrt-real-')),uid=process.getuid(),cliPath=process.env.DB_CLI;
const cleanups=[],ctx={workspace:root,defer:fn=>cleanups.push(fn),signal:new AbortController().signal,deadlineAt:Date.now()+1800000};
const adapter=createOpenWrt({cliPath,launcherPath:join(moduleRoot,'bin/db-cli'),workDir:join(root,'ssh')});
let flow;
const receipt=[];
async function admin(operation){
 const app=dirname(dirname(cliPath)),runtime=join(app,'runtime');
 const args=['--library-path',join(runtime,'lib/x86_64-linux-gnu')+':'+join(runtime,'usr/lib/x86_64-linux-gnu'),join(runtime,'usr/bin/python3.11'),'-P','-s',resolve('scripts/openwrt-fixture-admin.py')];
 await new Promise((yes,no)=>{
  const child=spawn(join(runtime,'lib/x86_64-linux-gnu/ld-linux-x86-64.so.2'),args,{env:{PATH:'/usr/bin:/bin',LC_ALL:'C',PYTHONHOME:join(runtime,'usr'),PYTHONPATH:join(runtime,'usr/lib/python3/dist-packages')},stdio:['pipe','pipe','pipe']});
  let out='';child.stdout.on('data',d=>out+=d);child.stderr.on('data',()=>{});child.on('error',no);child.once('close',code=>code===0&&out.includes('"ok": true')?yes():no(Error('fixture admin failed: '+operation)));child.stdin.end(JSON.stringify({operation,connection}));
 });
}
const snapshot=()=>adapter.snapshot(connection,ctx);
async function mutate(type,transform){
 const data=captureConfiguration((await snapshot()).text,type);transform(data);
 const directory=await fs.mkdtemp(join(root,'mutate-'));await fs.writeFile(join(directory,type+'.json'),JSON.stringify(data),{mode:0o600});
 const definition=entity(type,{connection});await adapter.apply(definition,await adapter.prepare(definition,directory,ctx),ctx);
}
async function restoreTask(backup,type,point){
 const source=await flow.createSource(uid,entity('duplicity-point',{sourceTaskId:backup.id,generationId:backup.generationId,point}));
 const processor=await flow.createProcessor(uid,entity('nop')),target=await flow.createTarget(uid,entity(type,{connection}));
 return flow.createTask(uid,taskBody(source.id,processor.id,target.id,{type:'restore',name:'fixture restore '+type}));
}
try{
 const initial=await snapshot();assert.ok(initial.text.includes('# duplicity-backup-isolated-fixture'));
 // A previous successful run deliberately clears DNS. Seed only that disposable fixture.
 if(captureConfiguration(initial.text,'openwrt-dns-static').records.length===0)await mutate('openwrt-dns-static',data=>{
  data.records=[{sectionName:null,fields:[{kind:'option',name:'name',value:'nas.fixture.invalid'},{kind:'option',name:'ip',value:'10.0.2.103'}]}];
 });
 const wrong={...connection,knownHosts:'['+connection.host+']:'+connection.port+' '+fixture.wrongHostKey};
 await assert.rejects(adapter.snapshot(wrong,ctx),{code:'openwrt_host_key_mismatch'});
 const {privateKey,passphrase,...passwordBase}=connection;
 await adapter.snapshot({...passwordBase,auth:'password',password:fixture.password},ctx);
 await assert.rejects(adapter.snapshot({...passwordBase,auth:'password',password:'incorrect-fixture-password'},ctx),{code:'openwrt_auth_failed'});
 if(fixture.encryptedKey)await adapter.snapshot({...connection,privateKey:fixture.encryptedKey,passphrase:'fixture-key-passphrase'},ctx);
 console.log('PASS real packaged SSH worker: key verification, password, private key and authentication rejection');
 const share=join(root,'shares');await fs.mkdir(share);
 const shares={list:async()=>[{id:'data',label:'fixture',path:share,readable:true,writable:true}],resolve:async(_uid,id)=>{assert.equal(id,'data');return {id,path:share};},authorize:async()=>true};
 const store=createStore({stateDir:join(root,'state')}),engine=createEngine({cliPath,launcherPath:join(moduleRoot,'bin/db-cli'),workDir:join(root,'engine')});
 assert.equal((await engine.status()).duplicity.state,'ready');
 flow=createWorkflow({store,engine,shares,openwrt:adapter,tempDir:join(root,'operations')});
 for(const type of ['openwrt-dhcp-static','openwrt-dns-static']){
  const before=await snapshot(),expected=captureConfiguration(before.text,type),otherType=type==='openwrt-dhcp-static'?'openwrt-dns-static':'openwrt-dhcp-static',other=captureConfiguration(before.text,otherType).records;
  const source=await flow.createSource(uid,entity(type,{connection})),processor=await flow.createProcessor(uid,duplicity({volumeSizeMiB:1})),target=await flow.createTarget(uid,entity('duplicity',{location:{kind:'local',shareId:'data',path:type}}));
  const backup=await flow.createTask(uid,taskBody(source.id,processor.id,target.id,{name:type}));await executeTask(flow,uid,backup);
  const points=await flow.points(uid,backup.id,{expectedRevision:backup.revision});assert.equal(points.points.length,1);
  await mutate(type,data=>{data.records[0].fields.find(f=>f.name==='ip').value='10.0.2.150';});
  const recovery=await restoreTask(backup,type,points.points[0].id),preDigest=(await snapshot()).digest;
  const preview=await flow.previewOpenWrtRestore(uid,recovery.id,{expectedRevision:recovery.revision});assert.equal((await snapshot()).digest,preDigest);
  assert.equal(preview.sourceCount,expected.records.length);
  const run=await executeTask(flow,uid,recovery,{confirmationToken:preview.token});const after=await snapshot();
  assert.deepEqual(captureConfiguration(after.text,type).records,expected.records);assert.deepEqual(captureConfiguration(after.text,otherType).records,other);
  assert.equal(after.enabled,before.enabled);assert.equal(after.running,before.running);
  receipt.push({category:type,point:points.points[0].id,recordCount:run.result.recordCount,serviceRunning:after.running});
  console.log('PASS real Duplicity backup/recovery point/confirmed category restore:',type);
 }
 const definition=entity('openwrt-dns-static',{connection}),staged=await adapter.capture(definition,ctx),prepared=await adapter.prepare(definition,staged,ctx);
 await assert.rejects(adapter.apply(definition,{...prepared,fingerprint:'SHA256:different-preview-device'},ctx),{code:'openwrt_host_key_mismatch'});
 assert.equal((await snapshot()).digest,prepared.targetDigest);
 console.log('PASS final SSH connection must match the exact preflight device fingerprint');
 await admin('external-change');await assert.rejects(adapter.apply(definition,prepared,ctx),{code:'openwrt_target_changed'});
 await admin('lock');try{await assert.rejects(snapshot(),{code:'openwrt_recovery_required'});}finally{await admin('unlock');}
 await admin('stop');assert.equal((await snapshot()).running,false);
 await mutate('openwrt-dns-static',data=>{data.records=[];data.dependencies=[];});assert.equal((await snapshot()).running,false);
 assert.equal(captureConfiguration((await snapshot()).text,'openwrt-dns-static').records.length,0);
 await admin('start');
 console.log('PASS stale-target rejection, remote lock and zero-record replacement with stopped service preserved');
 const beforeRollback=await snapshot();await admin('fail-reload');
 try{
  await assert.rejects(mutate('openwrt-dns-static',data=>{data.records=[{sectionName:null,fields:[{kind:'option',name:'name',value:'rollback.fixture.invalid'},{kind:'option',name:'ip',value:'10.0.2.160'}]}];}),{code:'openwrt_restore_rolled_back'});
  assert.equal((await snapshot()).digest,beforeRollback.digest);
 }finally{await admin('restore-reload');}
 console.log('PASS real service reload failure rolls the file back');
 await fs.writeFile(join(root,'evidence.json'),JSON.stringify(receipt,null,2));
 console.log(JSON.stringify({passed:true,platform:process.arch,receipts:receipt}));
}finally{
 if(flow)await flow.close();else await adapter.close();
 for(const cleanup of cleanups.reverse())await cleanup();await fs.rm(root,{recursive:true,force:true});
}
