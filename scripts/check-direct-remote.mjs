/** Real loopback SFTP file targets; all keys, credentials and content synthetic. */
import assert from 'node:assert/strict';import fs from 'node:fs/promises';import os from 'node:os';import net from 'node:net';import {join} from 'node:path';import {spawn} from 'node:child_process';import {generateKeyPairSync} from 'node:crypto';
import {checkRemotePackages} from '../test-fixtures/remote-config-acceptance.mjs';
import {fileURLToPath,pathToFileURL} from 'node:url';
const moduleRoot=process.env.DB_MODULE_ROOT??fileURLToPath(new URL('../',import.meta.url));
const load=name=>import(pathToFileURL(join(moduleRoot,'backup-'+name+'.mjs')));
const {createStore}=await load('store'),{createWorkflow}=await load('workflow'),{createEngine,findSystemRclone}=await load('engine'),{encodeConfigPackage}=await load('config-package');
const root=await fs.mkdtemp(join(os.tmpdir(),'db-direct-remote-')),backend=join(root,'backend');await fs.mkdir(backend);
const binary=await findSystemRclone();assert.ok(binary);const pair=generateKeyPairSync('ed25519'),key=join(root,'key');await fs.writeFile(key,pair.privateKey.export({type:'pkcs8',format:'pem'}),{mode:0o600});
const reserve=net.createServer();await new Promise(r=>reserve.listen(0,'127.0.0.1',r));const port=reserve.address().port;await new Promise(r=>reserve.close(r));
const server=spawn(binary,['serve','sftp',backend,'--addr','127.0.0.1:'+port,'--user','synthetic','--pass','synthetic-only','--key',key,'--config','/dev/null','--cache-dir',join(root,'cache')],{stdio:'ignore'}),done=new Promise(r=>server.once('close',r));
const wire=b=>{const length=Buffer.alloc(4);length.writeUInt32BE(b.length);return Buffer.concat([length,b]);};
const publicKey=Buffer.concat([wire(Buffer.from('ssh-ed25519')),wire(pair.publicKey.export({type:'spki',format:'der'}).subarray(-32))]).toString('base64');
const engine=createEngine({cliPath:process.env.DB_CLI,workDir:join(root,'engine')}),store=createStore({stateDir:join(root,'state')}),flow=createWorkflow({engine,store,shares:{},tempDir:join(root,'temporary')});
try{
 let ready=false;for(let i=0;i<200;i++){ready=await new Promise(r=>{const socket=net.connect(port,'127.0.0.1');socket.once('connect',()=>{socket.destroy();r(true);});socket.once('error',()=>r(false));});if(ready)break;await new Promise(r=>setTimeout(r,20));}assert.ok(ready);
 const config='[archive]\ntype=sftp\nhost=127.0.0.1\nport='+port+'\nuser=synthetic\npass='+await engine.obscure('synthetic-only')+'\nknown_hosts=[127.0.0.1]:'+port+' ssh-ed25519 '+publicKey+'\n';
 await flow.importRclone(process.getuid(),{config,names:['archive'],expectedRevision:(await flow.rcloneRemotes()).revision});
 const operations=[],run=engine.runFile.bind(engine);engine.runFile=args=>{operations.push(args.operation);return run(args);};
 await checkRemotePackages({flow,store,engine,uid:process.getuid(),workspace:root,remote:'archive',backend});
 assert.ok(operations.includes('stream-capabilities'));assert.equal(operations.filter(op=>op==='stream-upload').length,2);assert.equal(operations.filter(op=>op==='stream-publish').length,2);assert.equal(operations.includes('upload'),false);
 assert.deepEqual(await fs.readdir(join(root,'temporary/operations')),[]);
 console.log('PASS real unknown-length stdin uploads, PutStream checks, verified remote packages, old package decode and retention without application intermediate files');
}finally{await flow.close();server.kill('SIGTERM');await done;await fs.rm(root,{recursive:true,force:true});}
