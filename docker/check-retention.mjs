import {local,duplicity} from '../test-fixtures/entities.mjs';
import {backupTask,execute,restorePoint} from '../test-fixtures/acceptance.mjs';
/** Real engine acceptance. Creates and deletes only this process's synthetic temporary repositories. */
import assert from 'node:assert/strict';import fs from 'node:fs/promises';import os from 'node:os';import {join} from 'node:path';import {createHash} from 'node:crypto';
import {createEngine} from '../backup-engine.mjs';import {createStore} from '../backup-store.mjs';import {createWorkflow} from '../backup-workflow.mjs';
const pause=ms=>new Promise(r=>setTimeout(r,ms));
const root=await fs.mkdtemp(join(os.tmpdir(),'db-native-chains-')),shared=join(root,'shared');await fs.mkdir(shared);await fs.mkdir(join(shared,'source'));const content=join(shared,'source','中文.txt');await fs.writeFile(content,'version0');
const grant={id:'synthetic',label:'合成数据',path:shared,readable:true,writable:true};const shares={list:async()=>[grant],resolve:async()=>grant,authorize:async()=>true};
const cliPath=process.env.DB_CLI??'/opt/duplicity/app/bin/duplicity-backup-worker';let store,flow;const uid=process.getuid();
function start(){store=createStore({stateDir:join(root,'state')});flow=createWorkflow({store,engine:createEngine({cliPath,workDir:join(root,'engine')}),shares,tempDir:join(root,'temp')});}
try{
 start();await flow.init();const target=await flow.createTarget(uid,local('archive',grant.id));
 let task=await backupTask(flow,uid,grant.id,target.id,{processor:duplicity({volumeSizeMiB:1,encryption:{enabled:true,credential:'fixture-only-phrase'}})});
 for(let i=0;i<5;i++){if(i)await pause(1100);await fs.writeFile(content,'version'+i);await execute(flow,uid,task,{forceFull:i===2||i===4});console.log('PASS native chain backup '+(i+1));}
 const initial=(await flow.points(uid,task.id,{expectedRevision:task.revision})).points;assert.equal(initial.filter(p=>p.type==='full').length,3);assert.equal(initial.length,5);
 const directory=join(shared,'archive/tasks',task.id,'generations',task.generationId),before=(await fs.readdir(directory)).sort();
 const age=await flow.previewRetention(uid,task.id,{expectedRevision:task.revision,retention:{mode:'age',age:'1D'}});assert.equal(age.deleteCount,0);
 const preview=await flow.previewRetention(uid,task.id,{expectedRevision:task.revision,retention:{mode:'chains',count:2}});assert.equal(preview.chains.length,1);assert.equal(preview.deleteCount,2);console.log('PASS native chain/age selection and no-delete preview');assert.deepEqual((await fs.readdir(directory)).sort(),before);
 await restorePoint(flow,uid,task,initial[0].id,grant.id,'old');assert.equal(await fs.readFile(join(shared,'old','中文.txt'),'utf8'),'version0');
 const result=await flow.cleanRetention(uid,task.id,{expectedRevision:task.revision,token:preview.token});assert.equal(result.deleted,2);console.log('PASS native whole-chain deletion');const remaining=(await flow.points(uid,task.id,{expectedRevision:task.revision})).points;assert.equal(remaining.length,3);assert.equal(remaining.at(-1).id,initial.at(-1).id);
 await assert.rejects(async()=>flow.cleanRetention(uid,task.id,{expectedRevision:task.revision,token:preview.token}),{code:'retention_changed'});
 const stale=await flow.previewRetention(uid,task.id,{expectedRevision:task.revision,retention:{mode:'chains',count:1}});await pause(1100);await fs.writeFile(content,'new-chain');await execute(flow,uid,task,{forceFull:true});await assert.rejects(async()=>flow.cleanRetention(uid,task.id,{expectedRevision:task.revision,token:stale.token}),{code:'retention_changed'});
 task=await flow.saveTaskSettings(uid,task.id,{expectedRevision:task.revision,retention:{mode:'chains',count:2}});await pause(1100);const finished=await execute(flow,uid,task,{forceFull:true});assert.equal(finished.retention.state,'succeeded',JSON.stringify(finished));assert.ok(finished.backupSucceededAt);console.log('PASS automatic cleanup after durable backup checkpoint');
 const final=(await flow.points(uid,task.id,{expectedRevision:task.revision})).points;assert.equal(final.filter(p=>p.type==='full').length,2);await restorePoint(flow,uid,task,final.at(-1).id,grant.id,'after-clean');const hash=p=>fs.readFile(p).then(b=>createHash('sha256').update(b).digest('hex'));assert.equal(await hash(content),await hash(join(shared,'after-clean','中文.txt')));
 await flow.close();start();await flow.init();assert.deepEqual((await flow.tasks()).find(t=>t.id===task.id).retention,{mode:'chains',count:2});const persistent=await flow.points(uid,task.id,{expectedRevision:task.revision});assert.equal(persistent.points.length,final.length);console.log('PASS native GPG full/incremental/three chains; no-write previews; age/count retention; old-point restore; stale token; automatic prune/checkpoint; recovery SHA256 and restart');
}finally{await flow?.close();await fs.rm(root,{recursive:true,force:true});}
