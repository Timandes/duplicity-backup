/** Isolated Linux integration: only synthetic loopback SFTP repositories and credentials. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import {join} from 'node:path';
import {spawn,spawnSync} from 'node:child_process';
import {generateKeyPairSync,createHash} from 'node:crypto';
import {pathToFileURL,fileURLToPath} from 'node:url';
const moduleRoot=process.env.DB_MODULE_ROOT??fileURLToPath(new URL('../',import.meta.url));
const {createEngine,findSystemRclone}=await import(pathToFileURL(join(moduleRoot,'backup-engine.mjs')));
const {createStore}=await import(pathToFileURL(join(moduleRoot,'backup-store.mjs')));
const {createWorkflow}=await import(pathToFileURL(join(moduleRoot,'backup-workflow.mjs')));
assert.equal(process.platform,'linux');assert.notEqual(process.getuid(),0);
const binary=await findSystemRclone();assert.ok(binary,'test infrastructure must provide system rclone');
const root=await fs.mkdtemp(join(os.tmpdir(),'db-real-rclone-')),shared=join(root,'shared');await fs.mkdir(shared);await fs.mkdir(join(shared,'source'));await fs.writeFile(join(shared,'source','中文.txt'),'persistent config first');
const grant={id:'synthetic',label:'测试',path:shared,readable:true,writable:true},shares={list:async()=>[grant],resolve:async(_uid,id)=>{assert.equal(id,grant.id);return grant;},authorize:async(_uid,path)=>{assert.ok(path===shared||path.startsWith(shared+'/'));return true;}};
const processes=[],captures=[];let flow;
async function server(name){
 const directory=join(root,name);await fs.mkdir(directory);const key=join(directory,'host-key'),pair=generateKeyPairSync('ed25519');await fs.writeFile(key,pair.privateKey.export({type:'pkcs8',format:'pem'}),{mode:0o600});
 const reserve=net.createServer();await new Promise(r=>reserve.listen(0,'127.0.0.1',r));const port=reserve.address().port;await new Promise(r=>reserve.close(r));
 const child=spawn(binary,['serve','sftp',directory,'--addr','127.0.0.1:'+port,'--user','synthetic','--pass','test-password','--key',key,'--config','/dev/null','--cache-dir',join(directory,'cache')],{env:{PATH:'/usr/bin:/bin',HOME:directory},stdio:'ignore'});processes.push({child,done:new Promise(r=>child.once('close',r))});
 let ready=false;for(let i=0;i<200;i++){if(child.exitCode!==null)break;ready=await new Promise(r=>{const socket=net.connect(port,'127.0.0.1');socket.once('connect',()=>{socket.destroy();r(true);});socket.once('error',()=>r(false));});if(ready)break;await new Promise(r=>setTimeout(r,20));}assert.ok(ready,'synthetic SFTP listener did not start');
 const wire=b=>{const length=Buffer.alloc(4);length.writeUInt32BE(b.length);return Buffer.concat([length,b]);};const pub='ssh-ed25519 '+Buffer.concat([wire(Buffer.from('ssh-ed25519')),wire(pair.publicKey.export({type:'spki',format:'der'}).subarray(-32))]).toString('base64');return {port,knownHosts:'[127.0.0.1]:'+port+' '+pub};
}
function connect(){
 const engine=createEngine({cliPath:process.env.DB_CLI,workDir:join(root,'engine')});const execute=engine.run.bind(engine);engine.run=args=>{if(args.generation.target.kind==='rclone')captures.push(args.rcloneConfigPath);return execute(args);};
 return {engine,workflow:createWorkflow({store:createStore({stateDir:join(root,'state')}),engine,shares,tempDir:join(root,'temp')})};
}
try{
 const first=await server('server-one'),second=await server('server-two');let connected=connect();flow=connected.workflow;const uid=process.getuid();process.umask(0o177);
 const obscured=await connected.engine.obscure('test-password');const input='[archive]\ntype=sftp\nhost=127.0.0.1\nuser=synthetic\nport='+first.port+'\npass='+obscured+'\nknown_hosts_file=/not/imported/user/known_hosts\n';const userFile=join(root,'user.conf');await fs.writeFile(userFile,input);
 let list=await flow.rcloneRemotes();await flow.importRclone(uid,{config:input,names:['archive'],expectedRevision:list.revision});list=await flow.rcloneRemotes();assert.equal(list.remotes[0].ready,false);
 await flow.saveRclone(uid,'archive',{fields:{known_hosts:first.knownHosts},expectedRevision:list.revision});const persistent=join(root,'state','rclone.conf');assert.equal((await fs.stat(persistent)).mode&0o777,0o600);assert.equal(await fs.readFile(userFile,'utf8'),input);
 const testRemote=async(path='')=>flow.testRclone(uid,'archive',{path,expectedRevision:(await flow.rcloneRemotes()).revision});
 await fs.mkdir(join(root,'server-one','empty'));await fs.chmod(join(root,'server-one','empty'),0o700);await fs.writeFile(join(root,'server-one','ordinary-file.txt'),'synthetic file');await testRemote();await testRemote('/');await testRemote('empty');
 await assert.rejects(testRemote('does-not-exist'),{code:'rclone_path_missing'});
 await assert.rejects(testRemote('ordinary-file.txt'),{code:'rclone_path_missing'});
 await flow.saveRclone(uid,'archive',{fields:{pass:'wrong-password'},expectedRevision:(await flow.rcloneRemotes()).revision});
 await assert.rejects(testRemote(),{code:'cli_auth_failed'});
 await flow.saveRclone(uid,'archive',{fields:{pass:'test-password',known_hosts:first.knownHosts.split(' ')[0]+' '+second.knownHosts.split(' ').slice(1).join(' ')},expectedRevision:(await flow.rcloneRemotes()).revision});
 await assert.rejects(testRemote(),{code:'cli_tls_failed'});
 await flow.saveRclone(uid,'archive',{fields:{known_hosts:first.knownHosts},expectedRevision:(await flow.rcloneRemotes()).revision});
 assert.equal((await flow.tasks()).length,0);assert.equal((await flow.targets()).length,0);
 console.log('PASS standalone SFTP before targets, root and empty path, bad password and host key pinning');
 if(!process.argv.includes('--connection-only')){
 const target=await flow.createTarget(uid,{kind:'rclone',remote:'archive',path:'backup'});let task=await flow.createTask(uid,{shareId:grant.id,source:'source',targetId:target.id,options:{volumeSize:1,encryption:true,passphrase:'synthetic-gpg'}});
 try{await flow.backup(uid,task.id,{expectedRevision:task.revision});}catch(error){
  // Synthetic-only diagnostic; never enabled by the application or used with user credentials.
  const probe=spawnSync(binary,['lsd','archive:','--config',persistent],{encoding:'utf8',timeout:15000});console.error('Synthetic SFTP probe:',probe.status,probe.stdout,probe.stderr);
  await fs.mkdir(join(root,'diagnostic-home'));await fs.chmod(join(root,'diagnostic-home'),0o700);const diagnostic=spawnSync(process.env.DB_CLI,['full','--no-encryption','--archive-dir',join(root,'diagnostic-cache'),'--tempdir',join(root,'diagnostic-home'),join(shared,'source'),'rclone://archive:/diagnostic'],{env:{PATH:'/usr/bin:/bin',HOME:join(root,'diagnostic-home'),RCLONE_CONFIG:persistent},encoding:'utf8',timeout:20000,maxBuffer:1024*1024});console.error('Synthetic CLI diagnostic:',diagnostic.status,diagnostic.stdout,diagnostic.stderr);throw error;
 }console.log('Persisted configuration keys after full backup:',(await fs.readFile(persistent,'utf8')).split('\n').filter(line=>line.includes('=')).map(line=>line.split('=')[0].trim()));assert.ok(captures.at(-1).startsWith(join(root,'state','rclone-history')+'/'));assert.equal((await fs.stat(captures.at(-1))).mode&0o777,0o600);await new Promise(r=>setTimeout(r,1100));await fs.writeFile(join(shared,'source','中文.txt'),'persistent config second');await flow.backup(uid,task.id,{expectedRevision:task.revision});
 const old=await flow.points(uid,task.id,{expectedRevision:task.revision});assert.equal(old.points.length,2);const oldGeneration=task.generationId;
 list=await flow.rcloneRemotes();await flow.saveRclone(uid,'archive',{fields:{pass:'test-password'},expectedRevision:list.revision});assert.equal((await flow.tasks())[0].generationId,oldGeneration);
 list=await flow.rcloneRemotes();await flow.saveRclone(uid,'archive',{fields:{port:String(second.port),known_hosts:second.knownHosts},expectedRevision:list.revision});task=(await flow.tasks())[0];assert.notEqual(task.generationId,oldGeneration);await flow.backup(uid,task.id,{expectedRevision:task.revision});assert.ok(captures.at(-1).startsWith(join(root,'state','rclone-history')+'/'));assert.equal((await fs.stat(captures.at(-1))).mode&0o777,0o600);
 await flow.restore(uid,task.id,{generationId:oldGeneration,expectedRevision:task.revision,point:old.points[0].id,shareId:grant.id,destination:'old-restored'});assert.equal(await fs.readFile(join(shared,'old-restored','中文.txt'),'utf8'),'persistent config first');assert.ok(captures.at(-1).startsWith(join(root,'state','rclone-history')+'/'));
 await flow.close();connected=connect();flow=connected.workflow;assert.equal((await flow.rcloneRemotes()).remotes.length,1);assert.equal((await flow.tasks())[0].generationId,task.generationId);
 const points=await flow.points(uid,task.id,{expectedRevision:task.revision});assert.equal(points.points.length,1);await flow.restore(uid,task.id,{expectedRevision:task.revision,point:points.points[0].id,shareId:grant.id,destination:'after-restart'});assert.equal(await fs.readFile(join(shared,'after-restart','中文.txt'),'utf8'),'persistent config second');
 assert.equal((await fs.stat(persistent)).mode&0o777,0o600);assert.equal(await fs.readFile(userFile,'utf8'),input);
 const native=await flow.createTarget(uid,{kind:'native',url:'sftp://127.0.0.1:'+first.port+'/native',credentials:{username:'synthetic',password:'test-password',knownHosts:first.knownHosts}});
 const nativeTask=await flow.createTask(uid,{shareId:grant.id,source:'source',targetId:native.id,options:{volumeSize:1}});await flow.backup(uid,nativeTask.id,{expectedRevision:nativeTask.revision});const nativePoints=await flow.points(uid,nativeTask.id,{expectedRevision:nativeTask.revision});assert.equal(nativePoints.points.length,1);await flow.restore(uid,nativeTask.id,{expectedRevision:nativeTask.revision,point:nativePoints.points[0].id,shareId:grant.id,destination:'native-sftp-restored'});assert.equal(await fs.readFile(join(shared,'native-sftp-restored','中文.txt'),'utf8'),'persistent config second');console.log('PASS native SFTP with pinned host key and exact restored contents');
 // Four real composite backends, including a shared multi-level closure.
 await fs.mkdir(join(shared,'composition-source'));await fs.chmod(join(shared,'composition-source'),0o700);const payload=Buffer.from('组合 Remote real restore\n\0binary fixture');await fs.writeFile(join(shared,'composition-source','组合.bin'),payload);const expectedHash=createHash('sha256').update(payload).digest('hex');
 const extra='[second_leaf]\ntype=sftp\nhost=127.0.0.1\nuser=synthetic\nport='+first.port+'\npass='+obscured+'\nknown_hosts='+first.knownHosts+'\n[alias_case]\ntype=alias\nremote=archive:alias-storage\n[union_case]\ntype=union\nupstreams="archive:union 空间" "second_leaf:secondary:ro"\ncreate_policy=ff\naction_policy=all\n[crypt_case]\ntype=crypt\nremote=union_case:encrypted\npassword='+await connected.engine.obscure('crypt-first')+'\npassword2='+await connected.engine.obscure('salt-first')+'\n[deep_case]\ntype=alias\nremote=crypt_case:deep\n[combine_case]\ntype=combine\nupstreams=secure=deep_case: plain=alias_case:\n';
 await flow.importRclone(uid,{config:extra,names:['second_leaf','alias_case','union_case','crypt_case','deep_case','combine_case'],expectedRevision:(await flow.rcloneRemotes()).revision});
 const compositeTasks=new Map();
 for(const [remote,path] of [['alias_case','backups'],['union_case','backups'],['crypt_case','backups'],['combine_case','secure/backups']]){
  const selected=await flow.createTarget(uid,{kind:'rclone',remote,path});const item=await flow.createTask(uid,{shareId:grant.id,source:'composition-source',targetId:selected.id,options:{volumeSize:1}});compositeTasks.set(remote,item);
  await flow.backup(uid,item.id,{expectedRevision:item.revision,forceFull:true});const savedConfig=await fs.readFile(captures.at(-1),'utf8');assert.match(savedConfig,new RegExp('\\['+remote+'\\]'));if(remote==='combine_case'){assert.equal((savedConfig.match(/known_hosts_file = /g)||[]).length,2);assert.match(savedConfig,/\[crypt_case\]/);}
  await flow.testRclone(uid,remote,{path,expectedRevision:(await flow.rcloneRemotes()).revision});console.log('PASS real '+remote+' standalone read-only connection test with complete closure');
  const result=await flow.points(uid,item.id,{expectedRevision:item.revision});assert.equal(result.points.length,1);await flow.restore(uid,item.id,{expectedRevision:item.revision,point:result.points[0].id,shareId:grant.id,destination:remote+'-restored'});
  assert.equal(createHash('sha256').update(await fs.readFile(join(shared,remote+'-restored','组合.bin'))).digest('hex'),expectedHash);console.log('PASS real '+remote+' full/points/restore SHA-256 '+expectedHash);
 }
 const original=compositeTasks.get('crypt_case'),historicalPoint=(await flow.points(uid,original.id,{expectedRevision:original.revision})).points[0].id;
 await flow.saveRclone(uid,'archive',{fields:{port:String(first.port),known_hosts:first.knownHosts},expectedRevision:(await flow.rcloneRemotes()).revision});let latest=(await flow.tasks()).find(t=>t.id===original.id);assert.notEqual(latest.generationId,original.generationId);
 await flow.backup(uid,latest.id,{expectedRevision:latest.revision,forceFull:true});const locationGeneration=latest.generationId;
 await flow.saveRclone(uid,'crypt_case',{fields:{password:'crypt-second',password2:'salt-second'},expectedRevision:(await flow.rcloneRemotes()).revision});latest=(await flow.tasks()).find(t=>t.id===original.id);assert.notEqual(latest.generationId,locationGeneration);await flow.backup(uid,latest.id,{expectedRevision:latest.revision,forceFull:true});
 await flow.saveRclone(uid,'second_leaf',{fields:{pass:'test-password'},expectedRevision:(await flow.rcloneRemotes()).revision});assert.equal((await flow.tasks()).find(t=>t.id===original.id).generationId,latest.generationId);
 await flow.close();connected=connect();flow=connected.workflow;latest=(await flow.tasks()).find(t=>t.id===original.id);
 const oldPoints=await flow.points(uid,original.id,{expectedRevision:latest.revision,generationId:original.generationId});assert.equal(oldPoints.points[0].id,historicalPoint);
 await flow.restore(uid,original.id,{expectedRevision:latest.revision,generationId:original.generationId,point:historicalPoint,shareId:grant.id,destination:'crypt-old-after-restart'});assert.equal(createHash('sha256').update(await fs.readFile(join(shared,'crypt-old-after-restart','组合.bin'))).digest('hex'),expectedHash);
 const locationPoints=await flow.points(uid,original.id,{expectedRevision:latest.revision,generationId:locationGeneration});await flow.restore(uid,original.id,{expectedRevision:latest.revision,generationId:locationGeneration,point:locationPoints.points[0].id,shareId:grant.id,destination:'crypt-location-after-restart'});assert.equal(createHash('sha256').update(await fs.readFile(join(shared,'crypt-location-after-restart','组合.bin'))).digest('hex'),expectedHash);
 console.log('PASS real composite old endpoint and old crypt password/salt restore after restart');
 console.log('PASS: real system rclone + persistent config, import, SSH pinning, full/incremental, GPG, password rotation, endpoint history restoration and restart');
 }
}finally{await flow?.close();for(const item of processes){item.child.kill('SIGTERM');await item.done;}await fs.rm(root,{recursive:true,force:true});}
