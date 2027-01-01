import {checkRemotePackages} from '../test-fixtures/remote-config-acceptance.mjs';
import {backupTask,execute,restorePoint} from '../test-fixtures/acceptance.mjs';
import {entity,duplicity,taskBody} from '../test-fixtures/entities.mjs';
/** Independent loopback service compatibility. Credentials and certificates are synthetic. */
import assert from 'node:assert/strict';import fs from 'node:fs/promises';import os from 'node:os';import {join} from 'node:path';import net from 'node:net';import {spawn,execFileSync} from 'node:child_process';
import {parseRcloneFile,serializeRclone} from '../backup-rclone.mjs';
import {createStore} from '../backup-store.mjs';import {createEngine} from '../backup-engine.mjs';import {createWorkflow} from '../backup-workflow.mjs';
const root=await fs.mkdtemp(join(os.tmpdir(),'db-protocol-')),children=[];let flow;
const pause=ms=>new Promise(r=>setTimeout(r,ms));const cliPath='/opt/duplicity/app/bin/duplicity-backup-worker';
async function service(kind,args){const dir=join(root,kind);await fs.mkdir(dir);const port=await new Promise(resolve=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>resolve(p));});});const child=spawn('/usr/bin/rclone',['serve',kind,dir,'--addr','127.0.0.1:'+port,'--cert',join(root,'cert.pem'),'--key',join(root,'key.pem'),'--config','/dev/null',...args],{stdio:'ignore'});const done=new Promise(r=>child.once('close',r));children.push({child,done});for(let i=0;i<300;i++){const ready=await new Promise(r=>{const s=net.connect(port,'127.0.0.1');s.once('connect',()=>{s.destroy();r(true);});s.once('error',()=>r(false));});if(ready)return port;if(child.exitCode!==null)throw Error(kind+' listener exited');await pause(20);}throw Error(kind+' listener timeout');}
try{
 execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=127.0.0.1','-addext','subjectAltName=IP:127.0.0.1','-addext','basicConstraints=critical,CA:TRUE','-keyout',join(root,'key.pem'),'-out',join(root,'cert.pem')],{stdio:'ignore'});
 const s3=await service('s3',['--auth-key','fixture-key,fixture-secret']),webdav=await service('webdav',['--user','fixture','--pass','fixture-pass']);
 const shared=join(root,'shared');await fs.mkdir(shared);await fs.mkdir(join(shared,'source'));await fs.writeFile(join(shared,'source','fixture.txt'),'verified protocol fixture');const grant={id:'shared',path:shared,label:'合成共享',readable:true,writable:true};const shares={list:async()=>[grant],resolve:async()=>grant,authorize:async()=>true};const engine=createEngine({cliPath,workDir:join(root,'engine'),caFile:join(root,'cert.pem')});const store=createStore({stateDir:join(root,'state')});flow=createWorkflow({store,engine,shares,tempDir:join(root,'temp')});
 const obscured=await engine.obscure('fixture-pass');let config=`[s3fixture]\ntype=s3\nprovider=Other\naccess_key_id=fixture-key\nsecret_access_key=fixture-secret\nendpoint=https://127.0.0.1:${s3}\nregion=us-east-1\nforce_path_style=true\n[webdavfixture]\ntype=webdav\nurl=https://127.0.0.1:${webdav}\nvendor=other\nuser=fixture\npass=${obscured}\n`;
 const remotes=['s3fixture','webdavfixture'];if(process.env.DB_SMB_HOST){const pass=await engine.obscure('fixture-pass');config+=`[smbfixture]\ntype=smb\nhost=${process.env.DB_SMB_HOST}\nport=${process.env.DB_SMB_PORT??445}\nuser=fixture\npass=${pass}\n`;remotes.push('smbfixture');}
 config+='[s3alias]\ntype=alias\nremote=s3fixture:bucket\n[davcrypt]\ntype=crypt\nremote=webdavfixture:encrypted\npassword='+await engine.obscure('protocol-crypt')+'\n[combined]\ntype=combine\nupstreams=s3=s3alias: dav=davcrypt:\n';remotes.push('s3alias','davcrypt','combined');
 await flow.importRclone(process.getuid(),{config,names:remotes,expectedRevision:(await flow.rcloneRemotes()).revision});
 const uid=process.getuid(),testRemote=async(name,path='')=>flow.testRclone(uid,name,{path,expectedRevision:(await flow.rcloneRemotes()).revision});
 await fs.mkdir(join(root,'webdav','encrypted'));await fs.mkdir(join(root,'s3','bucket'));await fs.mkdir(join(root,'webdav','empty'));
 await fs.writeFile(join(root,'s3','bucket','ordinary-file.txt'),'fixture');await fs.writeFile(join(root,'webdav','ordinary-file.txt'),'fixture');
 if(remotes.includes('smbfixture'))execFileSync('/usr/bin/rclone',['copyto',join(shared,'source','fixture.txt'),'smbfixture:data/ordinary-file.txt','--config',join(root,'state','rclone.conf')],{timeout:30000,stdio:'ignore'});
 for(const name of remotes)await testRemote(name,name==='smbfixture'?'data':'');
 await testRemote('s3fixture','bucket/empty-prefix');await testRemote('webdavfixture','empty');
 await assert.rejects(testRemote('s3fixture','bucket/ordinary-file.txt'),{code:'rclone_path_missing'});await assert.rejects(testRemote('webdavfixture','ordinary-file.txt'),{code:'rclone_path_missing'});if(remotes.includes('smbfixture'))await assert.rejects(testRemote('smbfixture','data/ordinary-file.txt'),{code:'rclone_path_missing'});
 await assert.rejects(testRemote('webdavfixture','does-not-exist'),{code:'rclone_path_missing'});
 assert.equal((await flow.tasks()).length,0);assert.equal((await flow.targets()).length,0);
 await flow.saveRclone(uid,'webdavfixture',{fields:{pass:'wrong-password'},expectedRevision:(await flow.rcloneRemotes()).revision});
 await assert.rejects(testRemote('webdavfixture'),{code:'cli_auth_failed'});
 await flow.saveRclone(uid,'webdavfixture',{fields:{pass:'fixture-pass'},expectedRevision:(await flow.rcloneRemotes()).revision});
 const untrustedProbe=createEngine({cliPath,workDir:join(root,'untrusted-probe')});
 try{await assert.rejects(untrustedProbe.testRclone({remote:'webdavfixture',path:'',config:serializeRclone(new Map([['webdavfixture',parseRcloneFile(config).get('webdavfixture')]]))}),{code:'cli_tls_failed'});}finally{await untrustedProbe.stop();}
 console.log('PASS standalone '+remotes.join('/')+' read-only tests before targets, empty prefix, missing directory, bad password and untrusted TLS');
 if(!process.argv.includes('--connection-only')){
 const pathFor=name=>name==='s3fixture'?'bucket/backups':name==='smbfixture'?'data/backups':name==='combined'?'dav/backups':'backups';
 for(const name of remotes){
  const target=await flow.createTarget(uid,entity('duplicity',{location:{kind:'rclone',remote:name,path:pathFor(name)}},name));
  const task=await backupTask(flow,uid,grant.id,target.id);
  await execute(flow,uid,task);
  const {points}=await flow.points(uid,task.id,{expectedRevision:task.revision});
  assert.deepEqual(points.map(p=>p.type),['full']);
  await restorePoint(flow,uid,task,points[0].id,grant.id,name);
  assert.equal(await fs.readFile(join(shared,name,'fixture.txt'),'utf8'),'verified protocol fixture');
  console.log('PASS actual directory '+name+' full/points/restore with verified transport');
  if(name==='s3fixture'){
   const inputs=[['one.txt','docs/first.txt','first file'],['two.txt','images/第二份.txt','second file']];
   const sources=[];
   for(const [path,mountPath,content] of inputs){
    await fs.writeFile(join(shared,path),content);
    const source=await flow.createSource(uid,entity('file',{input:{kind:'shared-file',shareId:grant.id,path}},path));
    sources.push({sourceId:source.id,mountPath});
   }
   const recipe=await flow.createProcessor(uid,duplicity({mode:'full-only',volumeSizeMiB:1}));
   const multi=await flow.createTask(uid,taskBody(sources[0].sourceId,recipe.id,target.id,{name:'S3 files',ext:{schemaVersion:1,sources}}));
   await execute(flow,uid,multi);await pause(1100);await execute(flow,uid,multi);
   const full=(await flow.points(uid,multi.id,{expectedRevision:multi.revision})).points;
   assert.deepEqual(full.map(p=>p.type),['full','full']);
   await restorePoint(flow,uid,multi,full[1].id,grant.id,'s3-multi');
   for(const [,path,content] of inputs)assert.equal(await fs.readFile(join(shared,'s3-multi',path),'utf8'),content);
   console.log('PASS actual multi-file S3 full-only backups and exact mounted paths');
   await checkRemotePackages({flow,store,engine,uid,workspace:root,remote:name,backend:join(root,'s3')});
   console.log('PASS real S3 independent encrypted packages, readback and selective retention');
  }
 }
 const location={kind:'native',url:`webdavs://127.0.0.1:${webdav}/native`,credentials:{username:'fixture',password:'fixture-pass'}};
 const native=await flow.createTarget(uid,entity('duplicity',{location}));
 const t=await backupTask(flow,uid,grant.id,native.id);
 await execute(flow,uid,t);
 const p=(await flow.points(uid,t.id,{expectedRevision:t.revision})).points;
 await restorePoint(flow,uid,t,p[0].id,grant.id,'native-webdav');
 assert.equal(await fs.readFile(join(shared,'native-webdav','fixture.txt'),'utf8'),'verified protocol fixture');
 console.log('PASS native HTTPS WebDAV full/points/restore');
 for(const name of remotes){const expectedRevision=(await flow.rcloneRemotes()).revision;const top=await flow.browseRclone(process.getuid(),name,{path:'',expectedRevision});if(name==='s3fixture')assert.ok(top.directories.some(d=>d.name==='bucket'));if(name==='smbfixture')assert.ok(top.directories.some(d=>d.name==='data'));const path=pathFor(name);const listing=await flow.browseRclone(process.getuid(),name,{path,expectedRevision});assert.ok(listing.directories.some(d=>d.name==='tasks'));console.log('PASS actual '+name+' root and backup directory browsing');}
 const untrusted=createEngine({cliPath,workDir:join(root,'untrusted')});try{const generation=await flow.tasks();const task=generation.find(t=>t.targetId===native.id);await assert.rejects(untrusted.run({operation:'points',generation:{id:'untrusted',target:location,options:{encryption:false}},repository:`webdavs://fixture@127.0.0.1:${webdav}/native/tasks/${task.id}/generations/${task.generationId}`}),{code:'cli_tls_failed'});console.log('PASS untrusted TLS certificate rejected');}finally{await untrusted.stop();}
 }
}finally{await flow?.close();for(const {child}of children)child.kill('SIGTERM');await Promise.all(children.map(c=>c.done));await fs.rm(root,{recursive:true,force:true});}
