/** Simulates an old staged repository; all paths/data are synthetic. */
import assert from 'node:assert/strict';import fs from 'node:fs/promises';import os from 'node:os';import {join} from 'node:path';

import {backupTask,execute,restorePoint} from '../test-fixtures/acceptance.mjs';import {local} from '../test-fixtures/entities.mjs';
import {fileURLToPath,pathToFileURL} from 'node:url';
const moduleRoot=process.env.DB_MODULE_ROOT??fileURLToPath(new URL('../',import.meta.url));
const load=name=>import(pathToFileURL(join(moduleRoot,'backup-'+name+'.mjs')));
const {createStore}=await load('store'),{createWorkflow}=await load('workflow'),{createEngine,findSystemRclone}=await load('engine'),{encodeConfigPackage}=await load('config-package');
const root=await fs.mkdtemp(join(os.tmpdir(),'db-direct-legacy-')),shared=join(root,'shared'),stage=join(root,'legacy-stage');
await fs.mkdir(shared);await fs.mkdir(join(shared,'source'));await fs.mkdir(stage);await fs.writeFile(join(shared,'source','file'),'legacy original');await fs.writeFile(join(stage,'file'),'legacy original');
const uid=process.getuid(),grant={id:'share',path:shared,label:'synthetic',readable:true,writable:true};
const shares={resolve:async()=>grant,list:async()=>[grant],authorize:async(_uid,path)=>path===shared||path.startsWith(shared+'/')};
const engine=createEngine({cliPath:process.env.DB_CLI,workDir:join(root,'engine'),rclonePaths:[]}),store=createStore({stateDir:join(root,'state')});
const flow=createWorkflow({engine,store,shares,tempDir:join(root,'temporary')});
try{
 const target=await flow.createTarget(uid,local('archive',grant.id)),task=await backupTask(flow,uid,grant.id,target.id);
 const repo=join(shared,'archive/tasks',task.id,'generations',task.generationId);await fs.mkdir(repo,{recursive:true,mode:0o700});
 await engine.run({operation:'backup',generation:{id:task.generationId,taskId:task.id,target:{kind:'local'},options:{encryption:false,compression:false,volumeSize:1,fullIfOlderThan:'1Y'}},source:stage,repository:'file://'+repo,forceFull:true});
 const oldFiles=(await fs.readdir(repo)).sort(),snapshot=await store.exportPrivate();for(const g of snapshot.generations)delete g.executionVersion;
 const bytes=await encodeConfigPackage(snapshot,'synthetic-legacy-key'),upload=await flow.uploadConfig(uid,bytes),preview=await flow.previewConfig(uid,{uploadId:upload.uploadId,password:'synthetic-legacy-key'});
 await flow.applyConfig(uid,{token:preview.token});for(let i=0;i<500;i++){const r=await flow.configImportStatus(uid);if(r.operation?.state!=='running'){assert.equal(r.operation?.state,'succeeded');break;}await new Promise(r=>setTimeout(r,10));}
 const current=(await flow.tasks()).find(t=>t.id===task.id);assert.notEqual(current.generationId,task.generationId);
 const old=(await flow.points(uid,current.id,{expectedRevision:current.revision,generationId:task.generationId})).points;assert.equal(old.length,1);
 await restorePoint(flow,uid,current,old[0].id,grant.id,'old-restored',task.generationId);assert.equal(await fs.readFile(join(shared,'old-restored/file'),'utf8'),'legacy original');
 await execute(flow,uid,current);const points=(await flow.points(uid,current.id,{expectedRevision:current.revision})).points;assert.equal(points.length,1);assert.equal(points[0].type,'full');
 assert.deepEqual((await fs.readdir(repo)).sort(),oldFiles);assert.equal((await flow.tasks()).find(t=>t.id===task.id).generationId,current.generationId);
 console.log('PASS staged-generation import rotates once, restores old manifest source and preserves every old repository file while creating a new direct full');
}finally{await flow.close();await fs.rm(root,{recursive:true,force:true});}
