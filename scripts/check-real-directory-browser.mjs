/** Loopback-only real rclone directory tests; no duplicity runtime required. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import net from 'node:net';
import https from 'node:https';
import {join} from 'node:path';
import {spawn,execFileSync} from 'node:child_process';
import {generateKeyPairSync} from 'node:crypto';
import {checkRemotePackages} from '../test-fixtures/remote-config-acceptance.mjs';
import {pathToFileURL,fileURLToPath} from 'node:url';
const moduleRoot=process.env.DB_MODULE_ROOT??fileURLToPath(new URL('../',import.meta.url));
const {createEngine,findSystemRclone}=await import(pathToFileURL(join(moduleRoot,'backup-engine.mjs')));
const {createWorkflow}=await import(pathToFileURL(join(moduleRoot,'backup-workflow.mjs')));
const {createStore}=await import(pathToFileURL(join(moduleRoot,'backup-store.mjs')));
assert.equal(process.platform,'linux');assert.notEqual(process.getuid(),0);
const binary=await findSystemRclone();assert.ok(binary,'system rclone required');
const root=await fs.mkdtemp(join(os.tmpdir(),'db-real-directory-')),processes=[];let flow,deniedServer;
const sshKey=generateKeyPairSync('ed25519');const wire=b=>{const size=Buffer.alloc(4);size.writeUInt32BE(b.length);return Buffer.concat([size,b]);};
const sshPublic='ssh-ed25519 '+Buffer.concat([wire(Buffer.from('ssh-ed25519')),wire(sshKey.publicKey.export({type:'spki',format:'der'}).subarray(-32))]).toString('base64');
async function service(kind,directory,flags){
 const listener=net.createServer();await new Promise(r=>listener.listen(0,'127.0.0.1',r));const port=listener.address().port;await new Promise(r=>listener.close(r));
 const child=spawn(binary,['serve',kind,directory,'--addr','127.0.0.1:'+port,'--config','/dev/null',...flags],{env:{PATH:'/usr/bin:/bin',HOME:root},stdio:'ignore'}),done=new Promise(r=>child.once('close',r));processes.push({child,done});
 for(let i=0;i<300;i++){if(child.exitCode!==null)throw Error(kind+' exited');const up=await new Promise(r=>{const socket=net.connect(port,'127.0.0.1');socket.once('connect',()=>{socket.destroy();r(true);});socket.once('error',()=>r(false));});if(up)return port;await new Promise(r=>setTimeout(r,20));}throw Error(kind+' timeout');
}
try{
 const cert=join(root,'cert.pem'),key=join(root,'key.pem');
 if(process.env.DB_TEST_TLS_DIR){await fs.copyFile(join(process.env.DB_TEST_TLS_DIR,'cert.pem'),cert);await fs.copyFile(join(process.env.DB_TEST_TLS_DIR,'key.pem'),key);}
 else execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=127.0.0.1','-addext','subjectAltName=IP:127.0.0.1','-addext','basicConstraints=critical,CA:TRUE','-keyout',key,'-out',cert],{stdio:'ignore'});
 const sftpRoot=join(root,'sftp'),s3Root=join(root,'s3'),webdavRoot=join(root,'webdav');
 for(const dir of [join(sftpRoot,'absolute-root'),join(sftpRoot,'home/user/docs'),join(sftpRoot,'empty'),join(s3Root,'bucket/backups/photos'),join(webdavRoot,'backups/photos')])await fs.mkdir(dir,{recursive:true});
 await fs.writeFile(join(s3Root,'bucket/backups/photos/file.txt'),'fixture');await fs.writeFile(join(webdavRoot,'backups/photos/file.txt'),'fixture');await fs.writeFile(join(sftpRoot,'home/user/docs/file.txt'),'fixture');
 await fs.writeFile(join(root,'host-key'),sshKey.privateKey.export({type:'pkcs8',format:'pem'}),{mode:0o600});
 const ssh=await service('sftp',sftpRoot,['--user','fixture','--pass','fixture-pass','--key',join(root,'host-key')]);
 const s3=await service('s3',s3Root,['--auth-key','fixture-key,fixture-secret','--cert',cert,'--key',key]);
 const dav=await service('webdav',webdavRoot,['--user','fixture','--pass','fixture-pass','--cert',cert,'--key',key]);
 deniedServer=https.createServer({key:await fs.readFile(key),cert:await fs.readFile(cert)},(_req,res)=>{res.writeHead(403);res.end('Forbidden');});await new Promise(r=>deniedServer.listen(0,'127.0.0.1',r));
 const engine=createEngine({workDir:join(root,'engine'),caFile:cert}),password=await engine.obscure('fixture-pass');
 const store=createStore({stateDir:join(root,'state')});
 flow=createWorkflow({engine,store,shares:{list:async()=>[]},tempDir:join(root,'tmp')});
 let config=`[ssh]\ntype=sftp\nhost=127.0.0.1\nport=${ssh}\nuser=fixture\npass=${password}\nknown_hosts=[127.0.0.1]:${ssh} ${sshPublic}\n[s3]\ntype=s3\nprovider=Other\nendpoint=https://127.0.0.1:${s3}\naccess_key_id=fixture-key\nsecret_access_key=fixture-secret\nregion=us-east-1\nforce_path_style=true\n[dav]\ntype=webdav\nurl=https://127.0.0.1:${dav}\nuser=fixture\npass=${password}\n`;
 config+=`[forbidden]\ntype=webdav\nurl=https://127.0.0.1:${deniedServer.address().port}\n`;const names=['ssh','s3','dav','forbidden'];if(process.env.DB_SMB_HOST){config+=`[smb]\ntype=smb\nhost=${process.env.DB_SMB_HOST}\nport=${process.env.DB_SMB_PORT??445}\nuser=fixture\npass=${password}\n`;names.push('smb');}
 config+='[alias]\ntype=alias\nremote=ssh:home/user\n[pool]\ntype=union\nupstreams=ssh:home/user ssh:absolute-root:ro\ncreate_policy=ff\n[crypt]\ntype=crypt\nremote=ssh:encrypted\npassword='+await engine.obscure('directory-key')+'\n[combine]\ntype=combine\nupstreams=docs=alias: empty=ssh:empty encrypted=crypt:\n[s3alias]\ntype=alias\nremote=s3:bucket\n';names.push('alias','pool','crypt','combine','s3alias');
 await flow.importRclone(process.getuid(),{config,names,expectedRevision:(await flow.rcloneRemotes()).revision});const revision=(await flow.rcloneRemotes()).revision;
 const browse=async(remote,path)=>{try{return await flow.browseRclone(process.getuid(),remote,{path,expectedRevision:revision});}catch(error){if(error.code==='cli_failed'){console.error('Synthetic browse failed:',remote,path);try{execFileSync(binary,['lsjson',remote+':/'+path,'--config',join(root,'state','rclone.conf'),'--dirs-only','--max-depth','1','--ca-cert',cert],{stdio:'inherit',timeout:30000});}catch{}}throw error;}};
 assert.ok((await browse('ssh','')).directories.some(d=>d.name==='absolute-root'));assert.deepEqual((await browse('ssh','home/user')).directories.map(d=>d.name),['docs']);assert.deepEqual((await browse('ssh','empty')).directories,[]);
 await assert.rejects(browse('ssh','missing'),{code:'remote_directory_missing'});console.log('PASS real SFTP root/known subpath/empty/missing checks');
 assert.deepEqual((await browse('s3','')).directories.map(d=>d.name),['bucket']);assert.deepEqual((await browse('s3','bucket/backups')).directories.map(d=>d.name),['photos']);assert.deepEqual((await browse('s3','bucket/backups/photos')).directories,[]);
 await assert.rejects(browse('s3','bucket/not-created'),{code:'remote_directory_missing'});console.log('PASS real S3 bucket/prefix/file-only leaf/missing prefix with verified TLS');
 assert.deepEqual((await browse('dav','backups')).directories.map(d=>d.name),['photos']);await assert.rejects(browse('dav','not-created'),{code:'remote_directory_missing'});console.log('PASS real HTTPS WebDAV directories and missing path');
 await assert.rejects(browse('forbidden',''),{code:'cli_permission_denied'});console.log('PASS real HTTPS permission denial');
 if(names.includes('smb')){assert.ok((await browse('smb','')).directories.some(d=>d.name==='data'));await browse('smb','data');console.log('PASS real SMB share root and directory browsing');}else console.log('SKIP real SMB: DB_SMB_HOST is not set');
 // Use real rclone to create a crypt-visible directory and verify logical browsing.
 const {execFileSync:cli}=await import('node:child_process');cli(binary,['mkdir','crypt:visible','--config',join(root,'state','rclone.conf')],{env:{PATH:'/usr/bin:/bin',HOME:root},timeout:30000});
 assert.deepEqual((await browse('alias','')).directories.map(d=>d.name),['docs']);assert.ok((await browse('pool','')).directories.some(d=>d.name==='docs'));assert.deepEqual((await browse('crypt','')).directories.map(d=>d.name),['visible']);assert.deepEqual((await browse('combine','')).directories.map(d=>d.name),['docs','empty','encrypted']);assert.deepEqual((await browse('combine','docs')).directories.map(d=>d.name),['docs']);
 assert.deepEqual((await browse('s3alias','backups')).directories.map(d=>d.name),['photos']);await assert.rejects(browse('s3alias','not-created'),{code:'remote_directory_unverifiable'});console.log('PASS real four composite directory paths and wrapped S3 missing-prefix protection');
 assert.deepEqual(await flow.targets(),[]);assert.deepEqual(await flow.tasks(),[]);assert.equal((await fs.readdir(join(root,'state'))).some(n=>n.startsWith('rclone-browse-')),false);
 for(const [remote,path] of [['ssh','home/user/docs/file.txt'],['s3','bucket/backups/photos/file.txt'],['dav','backups/photos/file.txt']])await assert.rejects(browse(remote,path),{code:'remote_directory_missing'});console.log('PASS real SFTP/S3/WebDAV existing files cannot be selected as directories');
 console.log('PASS real remote browsing creates no targets/tasks and removes snapshots');
 await checkRemotePackages({flow,store,engine,uid:process.getuid(),workspace:root,remote:'s3',backend:s3Root});
 console.log('PASS real S3 independent encrypted packages, readback and selective retention');
}finally{await flow?.close();if(deniedServer)await new Promise(r=>deniedServer.close(r));for(const {child} of processes)child.kill('SIGTERM');await Promise.all(processes.map(p=>p.done));await fs.rm(root,{recursive:true,force:true});}
