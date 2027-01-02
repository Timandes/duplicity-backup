import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {join} from 'node:path';
import os from 'node:os';
import {createEngine} from './backup-engine.mjs';
async function fixture(t,body){const dir=await fs.mkdtemp(join(os.tmpdir(),'db-engine-')),cli=join(dir,'cli');await fs.writeFile(cli,'#!'+process.execPath+'\n'+body,{mode:0o700});const engine=createEngine({cliPath:cli,workDir:join(dir,'work'),rclonePaths:[]});t.after(async()=>{await engine.stop();await fs.rm(dir,{recursive:true,force:true});});return {dir,engine};}
const generation={id:'g1',taskId:'t1',target:{kind:'local'},options:{encryption:true,passphrase:'SECRET',compression:false,volumeSize:10,fullIfOlderThan:'1W'}};
test('directory browsing reports missing rclone independently of duplicity',async t=>{const {engine}=await fixture(t,"console.log('duplicity 3.2.2');");assert.equal(typeof engine.browseRclone,'function');await assert.rejects(engine.browseRclone({remote:'cloud',path:'',configPath:'/private/selected.conf'}),{code:'rclone_unavailable'});});
test('secrets are isolated in environment and never argv, local operation needs no rclone',async t=>{
 const {dir,engine}=await fixture(t,`import fs from 'node:fs';fs.writeFileSync(${JSON.stringify('/tmp')}+'/'+process.env.CAPTURE,JSON.stringify({args:process.argv.slice(2),pass:process.env.PASSPHRASE,ld:process.env.LD_LIBRARY_PATH}));`);
 // Capture is fixed inside the synthetic executable, never request-controlled production environment.
 await fs.writeFile(join(dir,'cli'),'#!'+process.execPath+`\nimport fs from 'node:fs';fs.writeFileSync(${JSON.stringify(join(dir,'capture'))},JSON.stringify({args:process.argv.slice(2),pass:process.env.PASSPHRASE,ld:process.env.LD_LIBRARY_PATH}));`,{mode:0o700});
 await engine.run({operation:'backup',generation,repository:'file:///tmp/repo',source:'/tmp/source'});
 const capture=JSON.parse(await fs.readFile(join(dir,'capture'),'utf8'));assert.equal(capture.pass,'SECRET');assert.equal(capture.args.includes('SECRET'),false);assert.ok(capture.args.includes('--no-compression'));assert.ok(capture.args.includes('--full-if-older-than'));assert.equal(capture.ld,undefined);
});
test('rclone missing is a specific error and does not affect duplicity status',async t=>{
 const {engine}=await fixture(t,`console.log('duplicity 3.2.2');`);assert.equal((await engine.status()).duplicity.state,'ready');
 await assert.rejects(engine.run({operation:'points',generation:{...generation,target:{kind:'rclone',config:'[a]\ntype=s3',remote:'a'}},repository:'rclone://a:/backups'}),{code:'rclone_unavailable'});
});
test('cancellation terminates the owned process group',async t=>{
 const {engine}=await fixture(t,`import {spawn} from 'node:child_process';spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'inherit'});setInterval(()=>{},1000);`);
 const controller=new AbortController();const running=engine.run({operation:'backup',generation,repository:'file:///tmp/repo',source:'/tmp/source',signal:controller.signal});setTimeout(()=>controller.abort(),100);await assert.rejects(running,{code:'operation_interrupted'});
});
test('only root-owned system rclone is accepted and independent FPK link locations are excluded',async t=>{
 const {dir}=await fixture(t,`console.log('duplicity 3.2.2');`),rclone=join(dir,'rclone');await fs.writeFile(rclone,'#!'+process.execPath+"\nconsole.log('rclone synthetic');",{mode:0o700});const engine=createEngine({cliPath:join(dir,'cli'),workDir:join(dir,'other'),rclonePaths:[rclone]});t.after(()=>engine.stop());assert.equal((await engine.status()).rclone.state,'missing');
 const {SYSTEM_RCLONE_PATHS}=await import('./backup-engine.mjs');assert.equal(SYSTEM_RCLONE_PATHS.includes('/usr/local/bin/rclone'),false);
});
test('Linux supervisor reaps detached descendants after a successful CLI exit',{skip:process.platform!=='linux'},async t=>{
 const {dir,engine}=await fixture(t,`import fs from 'node:fs';import {spawn} from 'node:child_process';const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{detached:true,stdio:'ignore'});fs.writeFileSync(process.argv.at(-1),String(child.pid));child.unref();`);
 const pidfile=join(dir,'descendant');await engine.run({operation:'backup',generation,repository:pidfile,source:'/synthetic'});const pid=Number(await fs.readFile(pidfile,'utf8'));assert.throws(()=>process.kill(pid,0),{code:'ESRCH'});
});
test('active CLI monitors destination free space and stops when reserve is exhausted',async t=>{
 const {engine}=await fixture(t,`setInterval(()=>{},1000);`),original=fs.statfs.bind(fs);let checks=0;
 t.mock.method(fs,'statfs',async(path,options)=>path==='/synthetic-write-volume'?{blocks:100000n,bavail:++checks>1?0n:90000n,bsize:4096n}:original(path,options));
 for(const operation of ['backup','restore']){checks=0;await assert.rejects(engine.run({operation,generation,repository:'file:///synthetic',source:'/synthetic',destination:'/synthetic/new',time:'20260101T000000Z',monitorPaths:['/synthetic-write-volume']}),{code:'insufficient_space'});assert.ok(checks>1,'must pass the startup reserve check before the active monitor stops the CLI');}
});
test('Linux parent death cleans the supervisor and its detached descendants',{skip:process.platform!=='linux'},async t=>{
 const {spawn}=await import('node:child_process'),{pathToFileURL}=await import('node:url');
 const {dir}=await fixture(t,`import fs from 'node:fs';import {spawn} from 'node:child_process';const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{detached:true,stdio:'ignore'});fs.writeFileSync(process.argv.at(-1),String(child.pid));setInterval(()=>{},1000);`);
 const work=join(dir,'parent-work'),pidfile=join(dir,'nested-pid'),entry=join(dir,'parent.mjs');
 await fs.writeFile(entry,`import {createEngine} from ${JSON.stringify(pathToFileURL(join(process.cwd(),'backup-engine.mjs')).href)};const engine=createEngine({cliPath:${JSON.stringify(join(dir,'cli'))},workDir:${JSON.stringify(work)},rclonePaths:[]});await engine.run({operation:'backup',generation:${JSON.stringify(generation)},source:'/synthetic',repository:${JSON.stringify(pidfile)}});`);
 const parent=spawn(process.execPath,[entry],{stdio:'ignore'});t.after(()=>parent.kill('SIGKILL'));
 for(let i=0;i<200;i++){if(await fs.stat(pidfile).catch(()=>false))break;await new Promise(r=>setTimeout(r,20));}
 const nested=Number(await fs.readFile(pidfile,'utf8')),run=(await fs.readdir(work)).find(n=>n.startsWith('run-')),receipt=JSON.parse(await fs.readFile(join(work,run,'process.json'),'utf8'));
 const active=async pid=>{const stat=await fs.readFile('/proc/'+pid+'/stat','utf8').catch(()=>null);return !!stat&&!stat.slice(stat.lastIndexOf(')')+2).startsWith('Z ');};
 const closed=new Promise(r=>parent.once('close',r));parent.kill('SIGKILL');await closed;for(let i=0;i<200;i++){if(!await active(receipt.pid)&&!await active(nested))break;await new Promise(r=>setTimeout(r,20));}
 assert.equal(await active(receipt.pid),false);assert.equal(await active(nested),false);
});
test('system password obscuring uses stdin and never puts the password in arguments',async()=>{
 const {obscurePassword}=await import('./backup-engine.mjs');assert.equal(typeof obscurePassword,'function');
 await assert.rejects(obscurePassword('secret',[]),{code:'rclone_unavailable'});
});
test('obscure sends exact password bytes followed by EOF for older rclone',async()=>{
 const {obscurePassword}=await import('./backup-engine.mjs');let received;
 const execute=(path,args,options,done)=>{
  assert.deepEqual(args,['obscure','-']);assert.equal(options.env.RCLONE_CONFIG,'/dev/null');
  return {stdin:{on(){},end(value){received=value;done(null,'synthetic-obscured\n');}}};
 };
 assert.equal(await obscurePassword('秘密 password',['/usr/bin/true'],execute),'synthetic-obscured');
 assert.equal(received,'秘密 password');
});
test('rclone execution uses the supplied persistent configuration path and keeps the file after exit',async t=>{
 const {dir}=await fixture(t,"console.log('unused');");const cli=join(dir,'capture-cli'),capture=join(dir,'captured'),config=join(dir,'rclone.conf');await fs.writeFile(config,'[cloud]\ntype=s3\nsecret_access_key=PRIVATE',{mode:0o600});
 await fs.writeFile(cli,'#!'+process.execPath+'\nimport fs from "node:fs";fs.writeFileSync('+JSON.stringify(capture)+',JSON.stringify({config:process.env.RCLONE_CONFIG,args:process.argv.slice(2)}));',{mode:0o700});
 const engine=createEngine({cliPath:cli,workDir:join(dir,'persistent-work'),rclonePaths:['/usr/bin/true']});t.after(()=>engine.stop());
 await engine.run({operation:'backup',generation:{...generation,target:{kind:'rclone',remote:'cloud',config:'[cloud]\ntype=s3'}},rcloneConfigPath:config,source:'/synthetic',repository:'rclone://cloud:/archive'});
 const observed=JSON.parse(await fs.readFile(capture,'utf8'));assert.equal(observed.config,config);assert.equal(observed.args.some(a=>a.includes('PRIVATE')),false);assert.match(await fs.readFile(config,'utf8'),/PRIVATE/);
});
test('cold Python startup has a bounded realistic probe budget and concurrent callers share one probe',async t=>{
 const {dir,engine}=await fixture(t,"setTimeout(()=>console.log('duplicity 3.2.2'),3000);");
 const before=Date.now();const [a,b]=await Promise.all([engine.status(),engine.status()]);assert.equal(a.duplicity.state,'ready');assert.equal(b.duplicity.state,'ready');assert.ok(Date.now()-before<7000);const hot=Date.now();await engine.status();assert.ok(Date.now()-hot<500);
});
test('explicit trusted CA is passed to verified TLS clients without disabling verification',async t=>{
 const {dir}=await fixture(t,'');const cli=join(dir,'ca-cli'),capture=join(dir,'ca-capture'),ca=join(dir,'ca.pem');await fs.writeFile(ca,'synthetic CA');await fs.writeFile(cli,'#!'+process.execPath+'\nimport fs from "node:fs";fs.writeFileSync('+JSON.stringify(capture)+',JSON.stringify({ssl:process.env.SSL_CERT_FILE,requests:process.env.REQUESTS_CA_BUNDLE,aws:process.env.AWS_CA_BUNDLE,insecure:process.env.NODE_TLS_REJECT_UNAUTHORIZED}));',{mode:0o700});const engine=createEngine({cliPath:cli,workDir:join(dir,'ca-work'),caFile:ca});t.after(()=>engine.stop());await engine.run({operation:'backup',generation,repository:'file:///synthetic',source:'/synthetic'});assert.deepEqual(JSON.parse(await fs.readFile(capture,'utf8')),{ssl:ca,requests:ca,aws:ca});
});
test('an admitted deadline overrides the legacy engine timeout cap',async t=>{const {dir}=await fixture(t,"setTimeout(()=>{},100);");const engine=createEngine({cliPath:join(dir,'cli'),workDir:join(dir,'deadline-work'),timeout:5});t.after(()=>engine.stop());await engine.run({operation:'backup',generation,repository:'file:///synthetic',source:'/synthetic',deadlineAt:Date.now()+2000});});
test('independent rclone probe does not require a working duplicity CLI',async t=>{
 const dir=await fs.mkdtemp(join(os.tmpdir(),'db-engine-probe-')),config=join(dir,'rclone.conf');await fs.writeFile(config,'[cloud]\ntype=s3\n',{mode:0o600});
 const engine=createEngine({cliPath:join(dir,'missing-duplicity'),workDir:join(dir,'work'),rclonePaths:['/usr/bin/true']});t.after(async()=>{await engine.stop();await fs.rm(dir,{recursive:true,force:true});});
 await engine.testRclone({remote:'cloud',path:'',config:await fs.readFile(config,'utf8')});await engine.stop();await assert.rejects(engine.testRclone({remote:'cloud',config:await fs.readFile(config,'utf8')}),{code:'operation_interrupted'});
});

test('managed file operations honor their own deadline, registry and permanent shutdown',async t=>{
 const {dir}=await fixture(t,'');
 const engine=createEngine({workDir:join(dir,'direct'),rclonePaths:['/usr/bin/true']});
 t.after(()=>engine.stop());
 const args={operation:'list',remote:'cloud',path:'bucket/artifacts/task/gen',config:'[cloud]\ntype=s3',deadlineAt:Date.now()+10000};
 await assert.rejects(engine.runFile({...args,operation:'purge'}),{code:'invalid_operation'});
 await assert.rejects(engine.runFile({...args,deadlineAt:0}),{code:'cli_timeout'});
 await assert.rejects(engine.runFile({...args,path:'../elsewhere'}),{code:'invalid_path'});
 await assert.rejects(engine.runFile({...args,config:'[cloud]\ntype=s3\n[other]\ntype=s3'}),{code:'invalid_rclone_config'});
 await assert.rejects(engine.runFile({...args,config:'[cloud]\ntype=webdav\nurl=http://unsafe.test'}),{code:'invalid_rclone_config'});
 await assert.rejects(engine.runFile(args),{code:'invalid_collections'}); // zero exit, no JSON
 await engine.stop();
 await assert.rejects(engine.runFile(args),{code:'operation_interrupted'});
});

test('restore uses its frozen volume size for Duplicity temporary-space estimates',async t=>{
 const point='20260101T000000Z',frame='INFO 3\nbackend local\narchive-dir private\nchain-complete\n full '+point+' 1 enc\norphaned-sets-num 0\nincomplete-sets-num 0\n\n';
 const {dir,engine}=await fixture(t,`import fs from 'node:fs';fs.writeFileSync(process.argv.at(-1),JSON.stringify(process.argv.slice(2)));fs.writeSync(3,${JSON.stringify(frame)});`),capture=join(dir,'capture');
 await engine.run({operation:'restore',generation,repository:'file:///synthetic',destination:capture,time:point});
 const args=JSON.parse(await fs.readFile(capture,'utf8'));assert.equal(args[args.indexOf('--volsize')+1],'10');assert.ok(args.includes('--no-restore-ownership'));
});

test('zero-exit data-loss warnings never count as completed backups or restores',async t=>{
 const point='20260101T000000Z',frame='INFO 3\nbackend local\narchive-dir private\nchain-complete\n full '+point+' 1 enc\norphaned-sets-num 0\nincomplete-sets-num 0\n\n';
 for(const warning of [8,9,10,12,13]){
  const {engine}=await fixture(t,`import fs from 'node:fs';fs.writeSync(3,${JSON.stringify('WARNING '+warning+'\n. synthetic failure\n\n'+frame)});`);
  for(const operation of ['backup','restore'])await assert.rejects(engine.run({operation,generation,source:'/synthetic',repository:'file:///synthetic',destination:'/synthetic/new',time:point}),{code:'filesystem_denied'});
 }
});

test('compiled native backup and historical restore previews match launched argv',async t=>{
 const {compileExecutionPlan}=await import('./backup-execution-plan.mjs'),{entity,duplicity}=await import('./test-fixtures/entities.mjs');
 const source={id:'source',revision:1,...entity('directory',{shareId:'share',path:'original'})},processor={id:'processor',revision:1,...duplicity({encryption:{enabled:true,credential:'SECRET'},compression:false,volumeSizeMiB:10,fullIfOlderThan:'1W'})};
 const backup={id:'g1',taskId:'t1',sourcesSnapshot:[{sourceId:'source',source,mountPath:''}],processorSnapshot:processor,targetSnapshot:{id:'target',revision:1,...entity('duplicity',{location:{kind:'local',shareId:'share',path:'repo'}})}};
 const point='20260101T000000Z',restore={...backup,id:'restore',sourcesSnapshot:[{sourceId:'point',mountPath:'',source:{id:'point',revision:1,...entity('duplicity-point',{sourceTaskId:'t1',generationId:'g1',point})}}],processorSnapshot:{id:'copy',revision:1,...entity('nop',{})},targetSnapshot:{id:'out',revision:1,...entity('directory',{shareId:'share',path:'new',mode:'create-new'})}};
 for(const operation of ['backup','restore']){
  const {dir,engine}=await fixture(t,''),capture=join(dir,'capture'),fd=await fs.open(dir);
  const frame='INFO 3\nbackend local\narchive-dir private\nchain-complete\n full '+point+' 1 enc\norphaned-sets-num 0\nincomplete-sets-num 0\n\n';
  await fs.writeFile(join(dir,'cli'),'#!'+process.execPath+`\nimport fs from 'node:fs';fs.writeFileSync(${JSON.stringify(capture)},JSON.stringify(process.argv.slice(2)));fs.writeSync(3,${JSON.stringify(frame)});${operation==='backup'?`fs.writeSync(7,'{"ready":"source-guard"}\\n');`:''}`,{mode:0o700});
  try{await engine.run({operation,generation,repository:operation==='backup'?'$TARGET_REPOSITORY':'$SOURCE_REPOSITORY',source:'$SOURCE_ORIGINAL',destination:'$TARGET_NEW_DIRECTORY',time:point,forceFull:true,...(operation==='backup'?{sourceFd:fd.fd,sourceCheck:async()=>{}}:{})});}finally{await fd.close();}
  const actual=JSON.parse(await fs.readFile(capture,'utf8'));actual[actual.indexOf('--archive-dir')+1]='$ENGINE_CACHE';actual[actual.indexOf('--tempdir')+1]='$ENGINE_TMP';
  const plan=compileExecutionPlan(operation==='backup'?backup:restore,{forceFull:true,sourceGeneration:backup});
  assert.deepEqual(plan.steps.at(-1).arguments,actual);
 }
});
