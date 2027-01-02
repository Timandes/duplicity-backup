/** Real Duplicity with a synthetic SSH transport: no router or external host is contacted. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import {join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {entity,duplicity,taskBody} from '../test-fixtures/entities.mjs';
import {execute} from '../test-fixtures/acceptance.mjs';
const moduleRoot=process.env.DB_MODULE_ROOT??fileURLToPath(new URL('../',import.meta.url)),load=name=>import(pathToFileURL(join(moduleRoot,'backup-'+name+'.mjs')));
const {createEngine}=await load('engine'),{createStore}=await load('store'),{createWorkflow}=await load('workflow'),{createOpenWrt,openWrtDigest}=await load('openwrt'),{captureConfiguration}=await load('openwrt-uci');
assert.equal(process.platform,'linux');assert.notEqual(process.getuid(),0);
const root=await fs.mkdtemp(join(os.tmpdir(),'db-direct-openwrt-')),shared=join(root,'shared'),uid=process.getuid();await fs.mkdir(shared);
const type='openwrt-dns-static',base="config dhcp 'lan'\n option ignore '1'\n",domain=ip=>"config domain\n option name 'nas.fixture.invalid'\n option ip '"+ip+"'\n";
let text=base+domain('192.0.2.1'),applied=0,backups=0;
const connection={host:'synthetic.invalid',auth:'password',password:'synthetic-only',knownHosts:'synthetic.invalid ssh-ed25519 AAAA'};
const openwrt=createOpenWrt({execute:async request=>{
 if(request.operation==='snapshot')return {text,digest:openWrtDigest(text),running:false,enabled:false,fingerprint:'SHA256:synthetic'};
 assert.equal(request.operation,'apply');assert.equal(request.expected,openWrtDigest(text));assert.equal(request.expectedFingerprint,'SHA256:synthetic');text=request.candidate;applied++;return {applied:true,running:false};
}});
const engine=createEngine({cliPath:process.env.DB_CLI,workDir:join(root,'engine'),rclonePaths:[]}),run=engine.run.bind(engine);
engine.run=async args=>{if(args.operation==='backup'){assert.ok(Number.isInteger(args.sourceFd));assert.equal(args.allowSourceMismatch,true);await args.sourceCheck(args.source+'/'+type+'.json');backups++;}return run(args);};
const shares={list:async()=>[{id:'share',path:shared,label:'synthetic',readable:true,writable:true}],resolve:async()=>({path:shared,label:'synthetic'}),authorize:async()=>true};
const flow=createWorkflow({engine,store:createStore({stateDir:join(root,'state')}),shares,openwrt,tempDir:join(root,'temporary')});
try{
 const expected=captureConfiguration(text,type).records;
 const source=await flow.createSource(uid,entity(type,{connection})),processor=await flow.createProcessor(uid,duplicity({volumeSizeMiB:1,fullIfOlderThan:'1Y'})),target=await flow.createTarget(uid,entity('duplicity',{location:{kind:'local',shareId:'share',path:'archive'}}));
 const backup=await flow.createTask(uid,taskBody(source.id,processor.id,target.id));await execute(flow,uid,backup);await new Promise(r=>setTimeout(r,1100));text=base+domain('192.0.2.2');await execute(flow,uid,backup);
 const {points}=await flow.points(uid,backup.id,{expectedRevision:backup.revision});assert.deepEqual(points.map(p=>p.type),['full','incremental']);
 const point=await flow.createSource(uid,entity('duplicity-point',{sourceTaskId:backup.id,generationId:backup.generationId,point:points[0].id})),copy=await flow.createProcessor(uid,entity('nop')),out=await flow.createTarget(uid,entity(type,{connection}));
 const restore=await flow.createTask(uid,taskBody(point.id,copy.id,out.id,{type:'restore'}));
 await assert.rejects(flow.submit(uid,restore.id,{expectedRevision:restore.revision}),{code:'openwrt_confirmation_required'});
 const preview=await flow.previewOpenWrtRestore(uid,restore.id,{expectedRevision:restore.revision});assert.equal(applied,0);
 const result=await execute(flow,uid,restore,{confirmationToken:preview.token});assert.equal(result.result.kind,'openwrt-configuration');assert.equal(applied,1);assert.equal(backups,2);
 assert.deepEqual(captureConfiguration(text,type).records,expected);assert.ok(text.startsWith(base));assert.deepEqual(await fs.readdir(join(root,'temporary/operations')),[]);
 console.log('PASS actual Duplicity guarded bounded SSH-category capture, full/incremental, exact historical restore and bound confirmation; synthetic SSH transport only');
}finally{await flow.close();await fs.rm(root,{recursive:true,force:true});}
