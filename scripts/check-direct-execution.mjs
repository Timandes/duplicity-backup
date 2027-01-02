/** Isolated Linux acceptance. Only synthetic data and explicitly chosen scratch roots. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {join} from 'node:path';
import os from 'node:os';
import {createHash,randomBytes} from 'node:crypto';



import {backupTask,execute,restorePoint} from '../test-fixtures/acceptance.mjs';
import {local,duplicity} from '../test-fixtures/entities.mjs';
import {fileURLToPath,pathToFileURL} from 'node:url';
const moduleRoot=process.env.DB_MODULE_ROOT??fileURLToPath(new URL('../',import.meta.url));
const load=name=>import(pathToFileURL(join(moduleRoot,'backup-'+name+'.mjs')));
const {createStore}=await load('store'),{createWorkflow}=await load('workflow'),{createEngine,findSystemRclone}=await load('engine'),{encodeConfigPackage}=await load('config-package');
assert.equal(process.platform,'linux');assert.notEqual(process.getuid(),0);
const sourceRoot=await fs.mkdtemp(join(os.tmpdir(),'db-direct-resource-'));
const stateRoot=await fs.mkdtemp(join(process.env.DB_DIRECT_WORK_ROOT??os.tmpdir(),'db-direct-control-'));
const source=join(sourceRoot,'source'),uid=process.getuid();await fs.mkdir(source);
const filename=join(source,'large.bin'),block=randomBytes(65536),file=await fs.open(filename,'wx');
for(let n=0;n<512;n++)await file.writeFile(block);await file.close();
await fs.chmod(source,0o555);await fs.chmod(filename,0o444);
const grant={id:'share',path:sourceRoot,label:'synthetic',readable:true,writable:true};
const shares={resolve:async()=>grant,list:async()=>[grant],authorize:async(_uid,path)=>path===sourceRoot||path.startsWith(sourceRoot+'/')};
const engine=createEngine({cliPath:process.env.DB_CLI,workDir:join(stateRoot,'engine'),rclonePaths:[]});
const flow=createWorkflow({store:createStore({stateDir:join(stateRoot,'state')}),engine,shares,tempDir:join(stateRoot,'temporary')});
const hash=async path=>{const h=createHash('sha256');for await(const chunk of (await fs.open(path)).createReadStream())h.update(chunk);return h.digest('hex');};
try{
 const sourceSize=(await fs.stat(filename)).size,workSpace=await fs.statfs(stateRoot);
 if(process.env.DB_DIRECT_WORK_ROOT)assert.ok(sourceSize>workSpace.bavail*workSpace.bsize,'source must exceed the available application working disk');
 const target=await flow.createTarget(uid,local('repository',grant.id));
 const task=await backupTask(flow,uid,grant.id,target.id,{processor:duplicity({compression:false,volumeSizeMiB:1,fullIfOlderThan:'1Y'})});
 const plan=await flow.previewExecution(uid,task.id,{expectedRevision:task.revision});assert.equal(plan.mode,'native-backup');assert.equal(plan.resources[0].access,'original-path');
 const observed=[],run=engine.run.bind(engine);
 engine.run=async args=>{if(args.operation==='backup'){assert.equal(args.source,source);assert.ok(Number.isInteger(args.sourceFd));assert.equal(typeof args.sourceCheck,'function');observed.push(args.source);}return run(args);};
 await execute(flow,uid,task);await new Promise(resolve=>setTimeout(resolve,1100));await execute(flow,uid,task);
 const {points}=await flow.points(uid,task.id,{expectedRevision:task.revision});assert.deepEqual(points.map(p=>p.type),['full','incremental']);
 await restorePoint(flow,uid,task,points[1].id,grant.id,'restored');assert.equal(await hash(filename),await hash(join(sourceRoot,'restored','large.bin')));
 assert.deepEqual(await fs.readdir(join(stateRoot,'temporary','operations')),[]);
 const repository=join(sourceRoot,'repository/tasks',task.id,'generations',task.generationId),names=await fs.readdir(repository),manifest=names.find(n=>n.endsWith('.manifest'));
 const manifestBody=await fs.readFile(join(repository,manifest),'utf8');assert.ok(manifestBody.includes(source),'manifest must retain the original canonical source');
 await fs.chmod(source,0o755);await fs.writeFile(join(sourceRoot,'outside'),'PRIVATE OUTSIDE');await fs.symlink(join(sourceRoot,'outside'),join(source,'escape'));
 await assert.rejects(execute(flow,uid,task,{forceFull:true}),{code:'unsafe_path'});
 for(const name of names)await fs.stat(join(repository,name));
 console.log(JSON.stringify({sourceBytes:sourceSize,workingDiskAvailableBefore:workSpace.bavail*workSpace.bsize,sourceLargerThanWorkingDisk:sourceSize>workSpace.bavail*workSpace.bsize,nativeBackups:observed.length,restoreSha256:await hash(filename),applicationIntermediateFiles:0,symlinkRejected:true}));
 console.log('PASS original read-only source, small working disk, stable full/incremental identity, direct restoration and failed-source preservation');
}finally{await flow.close();await fs.chmod(source,0o755);await fs.rm(sourceRoot,{recursive:true,force:true});await fs.rm(stateRoot,{recursive:true,force:true});}
