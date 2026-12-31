import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import {join} from 'node:path';
import {createRcloneProbe,RCLONE_TEST_TIMEOUT} from './backup-rclone-probe.mjs';
async function fixture(t,body,options={}){
 const root=await fs.mkdtemp(join(os.tmpdir(),'db-probe-')),cli=join(root,'rclone'),config=join(root,'rclone.conf');
 await fs.writeFile(cli,'#!'+process.execPath+'\n'+body,{mode:0o700});await fs.writeFile(config,'[cloud]\ntype=s3\nsecret_access_key=PRIVATE',{mode:0o600});
 const probe=createRcloneProbe({workDir:join(root,'work'),findRclone:async()=>cli,...options});
 t.after(async()=>{await probe.stop();await fs.rm(root,{recursive:true,force:true});});
 return {root,probe,config,args:{remote:'cloud',path:'',rcloneConfigPath:config}};
}
test('root and nested paths use bounded read-only argv and isolated env',async t=>{
 const f=await fixture(t,`import fs from 'node:fs';fs.writeFileSync(process.env.HOME+'/../capture',JSON.stringify({args:process.argv.slice(2),env:process.env}));`);
 assert.equal(RCLONE_TEST_TIMEOUT,30000);
 let observed;
 // Read capture before the private run directory is removed.
 const read=fs.rm.bind(fs);t.mock.method(fs,'rm',async(path,opts)=>{if(String(path).includes('/work/probe-'))observed=JSON.parse(await fs.readFile(join(path,'capture'),'utf8'));return read(path,opts);});
 for(const path of ['', '/', 'bucket/照片 folder']){
  await f.probe.test({...f.args,path});assert.equal(observed.args[0],'lsf');assert.equal(observed.args.at(-1),'cloud:'+(path==='/'?'':path));
  assert.equal(observed.args[observed.args.indexOf('--max-depth')+1],'1');assert.match(observed.args[observed.args.indexOf('--config')+1],/\/work\/probe-[^/]+\/rclone.conf$/);
  for(const key of ['AWS_ACCESS_KEY_ID','HTTP_PROXY','RCLONE_CONFIG','LD_LIBRARY_PATH'])assert.equal(observed.env[key],undefined);
  assert.equal(JSON.stringify(observed.args).includes('PRIVATE'),false);
 }
 assert.match(await fs.readFile(f.config,'utf8'),/PRIVATE/);assert.deepEqual(await fs.readdir(join(f.root,'work')),[]);
});
test('large output and failed exit never become success',async t=>{
 const f=await fixture(t,`process.stdout.write('file\\n'.repeat(300000));process.stderr.write('AccessDenied PRIVATE');process.exitCode=1;`);
 await assert.rejects(f.probe.test(f.args),{code:'cli_permission_denied',message:'cli_permission_denied'});
});
test('probe errors are classified without exposing raw diagnostics',async t=>{
 for(const [diagnostic,code] of [['directory not found PRIVATE','rclone_path_missing'],['x509: certificate signed by unknown authority PRIVATE','cli_tls_failed'],['SSH knownhosts: key mismatch PRIVATE','cli_tls_failed'],['authentication failed PRIVATE','cli_auth_failed'],['i/o timeout PRIVATE','cli_timeout'],['unknown PRIVATE','cli_failed']]){
  const f=await fixture(t,`console.error(${JSON.stringify(diagnostic)});process.exitCode=1;`);await assert.rejects(f.probe.test(f.args),{code,message:code});
 }
});
test('timeout cancellation and stop reap children and clean private directories',async t=>{
 for(const kind of ['timeout','cancel','stop']){
  const f=await fixture(t,"process.on('SIGTERM',()=>{});setInterval(()=>{},1000);",{timeoutMs:kind==='timeout'?100:30000});const controller=new AbortController();
  const running=f.probe.test({...f.args,signal:controller.signal});const assertion=assert.rejects(running,{code:kind==='timeout'?'cli_timeout':'operation_interrupted'});
  if(kind!=='timeout'){await new Promise(r=>setTimeout(r,100));if(kind==='cancel')controller.abort();else await f.probe.stop();}
  await assertion;assert.deepEqual(await fs.readdir(join(f.root,'work')),[]);
 }
});
test('missing rclone and unsafe config fail before spawn',async t=>{
 const f=await fixture(t,"throw Error('must not run')");
 for(const path of ['../escape','other:bucket','https://host','/absolute','-flag','a//b'])await assert.rejects(f.probe.test({...f.args,path}),{code:'invalid_path'});
 await assert.rejects(f.probe.test({...f.args,remote:'-flag'}),{code:'invalid_rclone_config'});
 await fs.chmod(f.config,0o644);await assert.rejects(f.probe.test(f.args),{code:'storage_unavailable'});
 await fs.chmod(f.config,0o600);const link=join(f.root,'link.conf');await fs.symlink(f.config,link);await assert.rejects(f.probe.test({...f.args,rcloneConfigPath:link}),{code:'storage_unavailable'});
 const missing=createRcloneProbe({workDir:join(f.root,'other'),findRclone:async()=>null});t.after(()=>missing.stop());await assert.rejects(missing.test(f.args),{code:'rclone_unavailable'});
});
test('HTTP unauthorized and SMB logon errors are reported as authentication failures',async t=>{
 for(const diagnostic of ['401 Unauthorized','STATUS_LOGON_FAILURE','ssh: unable to authenticate, attempted methods [none password], no supported methods remain']){const f=await fixture(t,`console.error(${JSON.stringify(diagnostic)});process.exitCode=1;`);await assert.rejects(f.probe.test(f.args),{code:'cli_auth_failed'});}
});
test('configuration bytes are pinned before asynchronous process setup',async t=>{
 const f=await fixture(t,''),capture=join(f.root,'captured-config');
 await fs.writeFile(join(f.root,'rclone'),'#!'+process.execPath+`\nimport fs from 'node:fs';const args=process.argv.slice(2);fs.writeFileSync(${JSON.stringify(capture)},fs.readFileSync(args[args.indexOf('--config')+1]));`,{mode:0o700});
 const mkdtemp=fs.mkdtemp.bind(fs);t.mock.method(fs,'mkdtemp',async prefix=>{const dir=await mkdtemp(prefix);await fs.writeFile(f.config,'[cloud]\ntype=s3\nsecret_access_key=CHANGED\n');return dir;});
 await f.probe.test(f.args);assert.match(await fs.readFile(capture,'utf8'),/PRIVATE/);assert.doesNotMatch(await fs.readFile(capture,'utf8'),/CHANGED/);
});
test('private probe directories remain usable under the application restrictive umask',async t=>{
 const f=await fixture(t,"process.exit(0);"),{createEngine}=await import('./backup-engine.mjs');
 const engine=createEngine({cliPath:join(f.root,'missing'),workDir:join(f.root,'engine'),rclonePaths:['/usr/bin/true']});t.after(()=>engine.stop());
 const previous=process.umask(0o177);try{await f.probe.test(f.args);await engine.testRclone(f.args);}finally{process.umask(previous);}
});
