import {existsSync} from 'node:fs';import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs/promises';import os from 'node:os';import {join,resolve} from 'node:path';import * as processes from './backup-processes.mjs';
async function fixture(t){const root=await fs.realpath(await fs.mkdtemp(join(os.tmpdir(),'db-probe-recovery-'))),engine=join(root,'engine');await fs.mkdir(engine,{mode:0o700});const dir=join(engine,'probe-abandoned');await fs.mkdir(dir,{mode:0o700});await fs.writeFile(join(dir,'rclone.conf'),'PRIVATE',{mode:0o600});t.after(()=>fs.rm(root,{recursive:true,force:true}));return {root,engine,dir};}
test('restart recovery removes private incomplete probe snapshots and preserves unrelated data',async t=>{
 const f=await fixture(t);await fs.mkdir(join(f.engine,'cache-preserve'));await fs.writeFile(join(f.engine,'cache-preserve','sentinel'),'preserve');
 await processes.recoverRcloneProbes(f.engine,resolve('bin/db-cli'));await assert.rejects(fs.stat(f.dir),{code:'ENOENT'});assert.equal(await fs.readFile(join(f.engine,'cache-preserve','sentinel'),'utf8'),'preserve');
});
test('recovery ignores an unrelated non-dumpable process owned by the same user',{skip:process.platform!=='linux'||process.getuid()===0},async t=>{
 const f=await fixture(t),{spawn}=await import('node:child_process');
 const child=spawn('/usr/bin/python3',['-c','import ctypes,time; assert ctypes.CDLL(None).prctl(4,0)==0; print("ready",flush=True); time.sleep(300)'],{stdio:['ignore','pipe','ignore']});
 const closed=new Promise(r=>child.once('close',r));
 t.after(async()=>{child.kill('SIGTERM');await closed;});
 assert.match(await new Promise((resolve,reject)=>{child.once('error',reject);child.stdout.once('data',data=>resolve(data.toString()));child.once('exit',()=>reject(Error('fixture exited before ready')));}),/ready/);
 await assert.rejects(fs.realpath('/proc/'+child.pid+'/exe'),{code:'EACCES'});
 await processes.recoverRcloneProbes(f.engine,resolve('bin/db-cli'));
 assert.doesNotThrow(()=>process.kill(child.pid,0));
 await assert.rejects(fs.stat(f.dir),{code:'ENOENT'});
});
test('restart recovery refuses unsafe probe directories without following a link',async t=>{
 const f=await fixture(t);await fs.rm(f.dir,{recursive:true});await fs.symlink(join(f.engine,'outside'),f.dir);await fs.mkdir(join(f.engine,'outside'));await fs.writeFile(join(f.engine,'outside','sentinel'),'preserve');
 await assert.rejects(processes.recoverRcloneProbes(f.engine,resolve('bin/db-cli')));assert.equal(await fs.readFile(join(f.engine,'outside','sentinel'),'utf8'),'preserve');
});
test('fnOS stop recovers an abandoned probe before completing', {skip:process.platform!=='linux'},async t=>{
 const f=await fixture(t),data=join(f.root,'data'),target=join(f.root,'target');await fs.mkdir(join(data,'workflow'),{recursive:true});await fs.rename(f.engine,join(data,'workflow','engine'));await fs.mkdir(join(target,'server'),{recursive:true});
 const {serviceCommand}=await import('./backup-service.mjs');assert.equal(await serviceCommand({action:'stop',env:{TRIM_APPNAME:'duplicity-backup',TRIM_APPDEST:target,TRIM_PKGVAR:data}}),0);await assert.rejects(fs.stat(join(data,'workflow','engine','probe-abandoned')),{code:'ENOENT'});
});
test('Docker exclusive initialization recovers abandoned snapshots before creating a gateway',{skip:process.platform!=='linux'||process.getuid()===0},async t=>{
 const f=await fixture(t),data=join(f.root,'data'),share=join(f.root,'shares');await fs.mkdir(join(data,'workflow'),{recursive:true});await fs.chmod(data,0o700);await fs.rename(f.engine,join(data,'workflow','engine'));await fs.mkdir(share);const {startRuntime}=await import('./docker/runtime.mjs');let cleaned=false;
 await assert.rejects(startRuntime({dataDir:data,shareRoot:share,cliPath:'/usr/bin/true',host:'127.0.0.1',port:0},{gatewayFactory:()=>{cleaned=!existsSync(join(data,'workflow','engine','probe-abandoned'));throw new Error('fixture gateway reached');}}),/fixture gateway reached/);
 await assert.rejects(fs.stat(join(data,'workflow','engine','probe-abandoned')),{code:'ENOENT'});assert.equal(cleaned,true);
});
test('SIGKILL leaves a private snapshot that the next exclusive startup removes',{skip:process.platform!=='linux'},async t=>{
 const f=await fixture(t);await fs.rm(f.dir,{recursive:true});const {spawn}=await import('node:child_process'),{pathToFileURL}=await import('node:url');const marker=join(f.root,'started'),entry=join(f.root,'parent.mjs');
 await fs.writeFile(entry,`import fs from 'node:fs/promises';import {createRcloneProbe} from ${JSON.stringify(pathToFileURL(resolve('backup-rclone-probe.mjs')).href)};const write=fs.writeFile.bind(fs);fs.writeFile=async(path,...args)=>{const value=await write(path,...args);if(path.endsWith('/rclone.conf')){await write(${JSON.stringify(marker)},'ready');await new Promise(()=>{});}return value;};setInterval(()=>{},1000);await createRcloneProbe({workDir:${JSON.stringify(f.engine)},findRclone:async()=>'/usr/bin/true'}).test({remote:'cloud',path:'',config:'[cloud]\\ntype=s3\\nsecret_access_key=PRIVATE\\n'});`);
 const child=spawn(process.execPath,[entry],{stdio:'ignore'});t.after(()=>child.kill('SIGKILL'));const closed=new Promise(r=>child.once('close',r));
 const end=Date.now()+15000;while(!existsSync(marker)){if(Date.now()>end)assert.fail('probe snapshot was not created');await new Promise(r=>setTimeout(r,20));}
 child.kill('SIGKILL');await closed;const name=(await fs.readdir(f.engine)).find(n=>n.startsWith('probe-'));assert.ok(name);assert.match(await fs.readFile(join(f.engine,name,'rclone.conf'),'utf8'),/PRIVATE/);
 await processes.recoverRcloneProbes(f.engine,resolve('bin/db-cli'));assert.deepEqual(await fs.readdir(f.engine),[]);
});
test('recovery terminates only a supervisor with a matching recorded identity',{skip:process.platform!=='linux'},async t=>{
 const f=await fixture(t),{spawn}=await import('node:child_process'),helper=resolve('bin/db-cli');const child=spawn(helper,['/usr/bin/sleep','300'],{cwd:f.dir,detached:true,stdio:'ignore'});t.after(()=>child.kill('SIGKILL'));const closed=new Promise(r=>child.once('close',r));await new Promise(r=>child.once('spawn',r));
 await processes.recordProcess(child.pid,f.dir,helper,'/usr/bin/sleep');await processes.recoverRcloneProbes(f.engine,helper);await closed;assert.throws(()=>process.kill(child.pid,0),{code:'ESRCH'});await assert.rejects(fs.stat(f.dir),{code:'ENOENT'});
});
test('a stale receipt cannot terminate a different process with a reused PID',{skip:process.platform!=='linux'},async t=>{
 const f=await fixture(t),{spawn}=await import('node:child_process'),helper=resolve('bin/db-cli'),child=spawn('/usr/bin/sleep',['300'],{stdio:'ignore'});t.after(()=>child.kill('SIGKILL'));await new Promise(r=>child.once('spawn',r));
 await fs.writeFile(join(f.dir,'process.json'),JSON.stringify({pid:child.pid,start:'0',exe:helper,helper,cli:'/usr/bin/sleep',cwd:f.dir,uid:process.getuid()}),{mode:0o600});
 await processes.recoverRcloneProbes(f.engine,helper);assert.doesNotThrow(()=>process.kill(child.pid,0));await assert.rejects(fs.stat(f.dir),{code:'ENOENT'});
});
