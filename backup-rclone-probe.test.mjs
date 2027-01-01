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
 return {root,probe,config,args:{remote:'cloud',path:'',config:await fs.readFile(config,'utf8')}};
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
 for(const config of ['[cloud]\ntype=local\n','[cloud]\ntype=s3\n[other]\ntype=s3\n','[cloud]\ntype=sftp\nhost=nas.example\n'])await assert.rejects(f.probe.test({...f.args,config}),{code:'invalid_rclone_config'});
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

test('SSH host keys are materialized privately from the supplied logical snapshot',async t=>{
 const f=await fixture(t,''),capture=join(f.root,'host-capture');
 await fs.writeFile(join(f.root,'rclone'),'#!'+process.execPath+`\nimport fs from 'node:fs';const a=process.argv.slice(2),p=a[a.indexOf('--config')+1],c=fs.readFileSync(p,'utf8'),h=/known_hosts_file = (.+)/.exec(c)[1];fs.writeFileSync(${JSON.stringify(capture)},JSON.stringify({config:c,hosts:fs.readFileSync(h,'utf8'),mode:fs.statSync(h).mode&511}));`,{mode:0o700});
 await f.probe.test({...f.args,config:'[cloud]\ntype=sftp\nhost=nas.example\nknown_hosts=nas.example ssh-ed25519 PINNED\n'});const observed=JSON.parse(await fs.readFile(capture,'utf8'));assert.equal(observed.hosts,'nas.example ssh-ed25519 PINNED\n');assert.equal(observed.mode,0o600);assert.doesNotMatch(observed.config,/known_hosts =/);assert.match(observed.config,/known_hosts_file = .*probe-/);
});
test('composite probe materializes every selected SFTP host key in an isolated closure',async t=>{
 const f=await fixture(t,''),capture=join(f.root,'composite-capture');
 await fs.writeFile(join(f.root,'rclone'),'#!'+process.execPath+`\nimport fs from 'node:fs';const a=process.argv.slice(2),c=fs.readFileSync(a[a.indexOf('--config')+1],'utf8'),hosts=[...c.matchAll(/known_hosts_file = (.+)/g)].map(m=>({value:fs.readFileSync(m[1],'utf8'),mode:fs.statSync(m[1]).mode&511}));fs.writeFileSync(${JSON.stringify(capture)},JSON.stringify({config:c,hosts,args:a}));`,{mode:0o700});
 await f.probe.test({remote:'root',path:'mount/backups',config:'[root]\ntype=combine\nupstreams=mount=pool:\n[pool]\ntype=union\nupstreams=left: right:\n[left]\ntype=sftp\nhost=left.example\nknown_hosts=left.example ssh-ed25519 LEFT\n[right]\ntype=sftp\nhost=right.example\nknown_hosts=right.example ssh-ed25519 RIGHT\n'});
 const result=JSON.parse(await fs.readFile(capture,'utf8'));assert.equal(result.hosts.length,2);assert.deepEqual(new Set(result.hosts.map(h=>h.value)),new Set(['left.example ssh-ed25519 LEFT\n','right.example ssh-ed25519 RIGHT\n']));assert.ok(result.hosts.every(h=>h.mode===0o600));assert.doesNotMatch(result.config,/known_hosts =/);assert.match(result.config,/\[pool\]/);assert.equal(result.args.at(-1),'root:mount/backups');assert.deepEqual(await fs.readdir(join(f.root,'work')),[]);
});
test('a linked ancestor of the private engine directory uses canonical supervisor cwd',{skip:process.platform!=='linux'},async t=>{
 const f=await fixture(t,"process.exit(0);"),physical=join(f.root,'physical'),alias=join(f.root,'alias');await fs.mkdir(physical,{mode:0o700});await fs.symlink(physical,alias);
 const probe=createRcloneProbe({workDir:join(alias,'engine'),findRclone:async()=>join(f.root,'rclone')});t.after(()=>probe.stop());await probe.test(f.args);assert.deepEqual(await fs.readdir(join(physical,'engine')),[]);
});
test('only internal SFTP file probes may address a validated absolute path',async t=>{
 const f=await fixture(t,"if(process.argv.at(-1)!=='cloud:/absolute/path')process.exit(1);");
 const config='[cloud]\ntype=sftp\nhost=nas.example\nknown_hosts=nas.example ssh-ed25519 PIN\n';
 const args={...f.args,path:'/absolute/path',config};
 await assert.rejects(f.probe.test(args),{code:'invalid_path'});
 await assert.rejects(f.probe.test({...args,config:f.args.config,nativeAbsolute:true}),{code:'invalid_path'});
 await assert.rejects(f.probe.test({...args,path:'/../other',nativeAbsolute:true}),{code:'invalid_path'});
 await f.probe.test({...args,nativeAbsolute:true});
});
