/** Runs only in an isolated Linux test environment; all data is synthetic. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {pathToFileURL,fileURLToPath} from 'node:url';
const moduleRoot=process.env.DB_MODULE_ROOT??fileURLToPath(new URL('../',import.meta.url));
const {createEngine}=await import(pathToFileURL(join(moduleRoot,'backup-engine.mjs')));
const {createStore}=await import(pathToFileURL(join(moduleRoot,'backup-store.mjs')));
const {createWorkflow}=await import(pathToFileURL(join(moduleRoot,'backup-workflow.mjs')));
assert.equal(process.platform,'linux');assert.notEqual(process.getuid(),0);
const root=await fs.mkdtemp(join(os.tmpdir(),'duplicity-backup-real-')),shared=join(root,'shared');await fs.mkdir(shared);await fs.mkdir(join(shared,'source'));await fs.writeFile(join(shared,'source','中文 photo.txt'),'first version');await fs.writeFile(join(shared,'source','deleted.txt'),'old');
const grant={id:'share-test',path:shared,label:'测试',readable:true,writable:true};
const shares={list:async()=>[grant],resolve:async(_uid,id)=>{assert.equal(id,grant.id);return grant;},authorize:async(_uid,path)=>{assert.ok(path===shared||path.startsWith(shared+'/'));return true;}};
const engine=createEngine({cliPath:process.env.DB_CLI,workDir:join(root,'engine'),rclonePaths:[]});
const store=createStore({stateDir:join(root,'state')}),flow=createWorkflow({store,engine,shares,tempDir:join(root,'tmp')});
const uid=process.getuid();process.umask(0o177);
try{
 assert.equal((await engine.status()).duplicity.state,'ready');
 const target=await flow.createTarget(uid,{name:'本地测试',kind:'local',shareId:grant.id,path:'archive'});
 let task=await flow.createTask(uid,{name:'真实备份',shareId:grant.id,source:'source',targetId:target.id,options:{volumeSize:1}});
 await flow.backup(uid,task.id,{expectedRevision:task.revision});console.log('PASS full backup');
 await new Promise(r=>setTimeout(r,1100));await fs.writeFile(join(shared,'source','中文 photo.txt'),'second version');await fs.unlink(join(shared,'source','deleted.txt'));await fs.writeFile(join(shared,'source','new.txt'),'new');
 await flow.backup(uid,task.id,{expectedRevision:task.revision});console.log('PASS incremental backup');
 const {points}=await flow.points(uid,task.id,{expectedRevision:task.revision});assert.equal(points.length,2);assert.equal(points[0].type,'full');assert.equal(points[1].type,'incremental');
 await flow.restore(uid,task.id,{expectedRevision:task.revision,point:points[0].id,generationId:task.generationId,shareId:grant.id,destination:'old-restore'});
 assert.equal(await fs.readFile(join(shared,'old-restore','中文 photo.txt'),'utf8'),'first version');assert.equal(await fs.readFile(join(shared,'old-restore','deleted.txt'),'utf8'),'old');console.log('PASS selected earlier recovery point');
 await flow.restore(uid,task.id,{expectedRevision:task.revision,point:points[1].id,generationId:task.generationId,shareId:grant.id,destination:'latest-restore'});
 for(const file of ['中文 photo.txt','new.txt']){const hash=async p=>createHash('sha256').update(await fs.readFile(p)).digest('hex');assert.equal(await hash(join(shared,'source',file)),await hash(join(shared,'latest-restore',file)));}
 await assert.rejects(fs.access(join(shared,'latest-restore','deleted.txt')));console.log('PASS latest restoration SHA-256 and deletion');
 await assert.rejects(flow.restore(uid,task.id,{expectedRevision:task.revision,point:points[1].id,generationId:task.generationId,shareId:grant.id,destination:'latest-restore'}),{code:'target_exists'});
 const oldGeneration=task.generationId;task=await flow.updateTask(uid,task.id,{name:task.name,shareId:grant.id,source:'source',targetId:target.id,expectedRevision:task.revision,options:{volumeSize:1,encryption:true,passphrase:'synthetic-secret'}});
 await flow.backup(uid,task.id,{expectedRevision:task.revision});const encrypted=await flow.points(uid,task.id,{expectedRevision:task.revision});assert.equal(encrypted.points.length,1);
 await flow.restore(uid,task.id,{expectedRevision:task.revision,point:encrypted.points[0].id,generationId:task.generationId,shareId:grant.id,destination:'encrypted-restore'});assert.equal(await fs.readFile(join(shared,'encrypted-restore','中文 photo.txt'),'utf8'),'second version');
 const old=await flow.points(uid,task.id,{expectedRevision:task.revision,generationId:oldGeneration});assert.equal(old.points.length,2);console.log('PASS encrypted generation and retained old chain');
 const repository=join(shared,'archive','tasks',task.id,'generations',oldGeneration),names=await fs.readdir(repository);
 const run=engine.run.bind(engine),moved=[];
 engine.run=async args=>{
  if(args.operation==='restore')for(const name of names.filter(n=>(n.startsWith('duplicity-inc.')||n.startsWith('duplicity-new-signatures.'))&&n.includes(points[1].id))){await fs.rename(join(repository,name),join(root,'moved-'+name));moved.push(name);}
  return run(args);
 };
 await assert.rejects(flow.restore(uid,task.id,{expectedRevision:task.revision,point:points[1].id,generationId:oldGeneration,shareId:grant.id,destination:'disappeared-point'}),{code:'snapshot_not_allowed'});await assert.rejects(fs.access(join(shared,'disappeared-point')));
 engine.run=run;for(const name of moved)await fs.rename(join(root,'moved-'+name),join(repository,name));console.log('PASS point disappearing between list and restore cannot fall back');

 const manifest=names.find(n=>n.startsWith('duplicity-inc.')&&n.endsWith('.manifest'));assert.ok(manifest);await fs.rename(join(repository,manifest),join(repository,'missing-manifest'));
 await assert.rejects(flow.points(uid,task.id,{expectedRevision:task.revision,generationId:oldGeneration}),{code:'invalid_collections'});await fs.rename(join(repository,'missing-manifest'),join(repository,manifest));
 const volume=names.find(n=>n.startsWith('duplicity-full.')&&n.includes('.difftar.'));assert.ok(volume);await fs.rename(join(repository,volume),join(repository,'missing-volume'));
 await assert.rejects(flow.points(uid,task.id,{expectedRevision:task.revision,generationId:oldGeneration}),{code:'invalid_collections'});console.log('PASS missing manifest and missing volume rejected');
 for(const name of await fs.readdir('/proc')){if(!/^\d+$/.test(name))continue;const args=await fs.readFile('/proc/'+name+'/cmdline','utf8').catch(()=>null);assert.ok(!args||!args.includes('gpg-agent')||!args.includes(root+'/engine/'),'no GPG agent remains after encrypted operations');}
 console.log('PASS real packaged duplicity: full, incremental, selected recovery, SHA-256, no overwrite, encryption, old generation, rclone absent.');
}finally{await flow.close();await fs.rm(root,{recursive:true,force:true});}
