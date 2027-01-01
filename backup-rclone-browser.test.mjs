import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import * as browserModule from './backup-rclone-browser.mjs';
const {remoteDirectoryPath,parseRemoteDirectories}=browserModule;
const directory=name=>({Path:name,Name:name,IsDir:true});
test('remote directory paths match target path restrictions and preserve root and Unicode',()=>{
 for(const path of ['','bucket/中文目录','.photos/a b'])assert.equal(remoteDirectoryPath(path),path);
 for(const path of ['../x','a:b','/absolute','a//b','a/./b','a/../b','a\\b','-option','a#b','a?b',"a'b",'a%b','a\n','x'.repeat(1025),null])assert.throws(()=>remoteDirectoryPath(path),{code:'invalid_path'});
});
test('directory parser returns only direct folders and marks unsupported names without losing them',()=>{
 assert.deepEqual(parseRemoteDirectories(JSON.stringify([directory('z'),{Path:'file',Name:'file',IsDir:false},directory('中文'),directory('a:b')]),'bucket'),[
  {name:'a:b',path:'bucket/a:b',selectable:false,reason:'invalid_path'},
  {name:'z',path:'bucket/z',selectable:true},{name:'中文',path:'bucket/中文',selectable:true}
 ]);
 assert.deepEqual(parseRemoteDirectories('[]',''),[]);
});
test('directory parser rejects untrustworthy, nested and duplicate directory output',()=>{
 for(const value of ['no JSON','{}','null','[null]',JSON.stringify([directory('../x')]),JSON.stringify([directory('a/b')]),JSON.stringify([directory('/root')]),JSON.stringify([{...directory('a'),Name:'different'}]),JSON.stringify([directory('a'),directory('a')])])assert.throws(()=>parseRemoteDirectories(value,''),{code:'invalid_directory_listing'});
});
test('directory parser rejects oversized listings rather than silently truncating',()=>{
 assert.equal(parseRemoteDirectories(JSON.stringify(Array.from({length:2000},(_,i)=>directory('dir'+i))), '').length,2000);
 assert.throws(()=>parseRemoteDirectories(JSON.stringify(Array.from({length:2001},(_,i)=>directory('dir'+i))), ''),{code:'directory_listing_limit'});
});
async function executable(t,body,options={}){
 const root=await fs.mkdtemp(join(os.tmpdir(),'db-browse-')),binary=join(root,'rclone.mjs'),configPath=join(root,'selected.conf');
 await fs.writeFile(binary,'#!'+process.execPath+'\n'+body,{mode:0o700});await fs.writeFile(configPath,'[cloud]\ntype=s3\nsecret_access_key=PRIVATE',{mode:0o600});
 assert.equal(typeof browserModule.createRcloneBrowser,'function','bounded browser executor must be available');
 const browser=browserModule.createRcloneBrowser({resolveBinary:async()=>binary,launcherPath:fileURLToPath(new URL('./bin/db-cli',import.meta.url)),workDir:join(root,'work'),...options});
 t.after(async()=>{await browser.close();await fs.rm(root,{recursive:true,force:true});});return {root,browser,configPath};
}
test('browser lists one known subpath using isolated config and bounded nonrecursive arguments',async t=>{
 const {root,browser,configPath}=await executable(t,`import fs from 'node:fs';fs.writeFileSync(process.argv[process.argv.indexOf('--config')+1]+'.capture',JSON.stringify({args:process.argv.slice(2),env:process.env}));console.log('[{"Path":"photos","Name":"photos","IsDir":true}]');`);
 const result=await browser.list({remote:'cloud',path:'bucket/backups',configPath});assert.deepEqual(result,[{name:'photos',path:'bucket/backups/photos',selectable:true}]);
 const captured=JSON.parse(await fs.readFile(configPath+'.capture','utf8'));assert.equal(captured.args[0],'lsjson');assert.ok(captured.args.includes('cloud:/bucket/backups'));assert.ok(captured.args.includes('--dirs-only'));assert.equal(captured.args.includes('--recursive'),false);assert.equal(captured.args[captured.args.indexOf('--max-depth')+1],'1');assert.equal(captured.args.includes('PRIVATE'),false);assert.equal(captured.env.RCLONE_CONFIG,configPath);assert.equal(captured.env.LD_LIBRARY_PATH,undefined);assert.deepEqual(await fs.readdir(join(root,'work')),[]);
});
test('browser fails on timeout and output limits without exposing diagnostics',async t=>{
 const slow=await executable(t,'setInterval(()=>{},1000);',{timeoutMs:40});await assert.rejects(slow.browser.list({remote:'cloud',path:'',configPath:slow.configPath}),{code:'cli_timeout'});
 const large=await executable(t,'process.stdout.write("x".repeat(8192));setInterval(()=>{},1000);',{maxBytes:1024});await assert.rejects(large.browser.list({remote:'cloud',path:'',configPath:large.configPath}),{code:'directory_listing_limit'});
 const denied=await executable(t,'console.error("PRIVATE permission denied");process.exit(1);');await assert.rejects(denied.browser.list({remote:'cloud',path:'',configPath:denied.configPath}),e=>e.code==='cli_permission_denied'&&!e.message.includes('PRIVATE'));
 const missing=await executable(t,'console.error("directory not found");process.exit(3);');await assert.rejects(missing.browser.list({remote:'cloud',path:'missing',configPath:missing.configPath}),{code:'remote_directory_missing'});
});
test('cancellation and close wait for a running browser and prevent new invocations',async t=>{
 const {browser,configPath,root}=await executable(t,'setInterval(()=>{},1000);');const controller=new AbortController();
 const reading=browser.list({remote:'cloud',path:'',configPath,signal:controller.signal});setTimeout(()=>controller.abort(),40);await assert.rejects(reading,{code:'operation_interrupted'});assert.deepEqual(await fs.readdir(join(root,'work')),[]);
 const next=browser.list({remote:'cloud',path:'',configPath});const rejected=assert.rejects(next,{code:'operation_interrupted'});await browser.close();await rejected;await assert.rejects(browser.list({remote:'cloud',path:'',configPath}),{code:'operation_interrupted'});
});
test('browser refuses configuration links and unsafe permissions before invoking rclone',async t=>{
 const {browser,configPath,root}=await executable(t,'console.log("[]");');await fs.chmod(configPath,0o644);await assert.rejects(browser.list({remote:'cloud',path:'',configPath}),{code:'storage_unavailable'});await fs.chmod(configPath,0o600);const link=join(root,'link');await fs.symlink(configPath,link);await assert.rejects(browser.list({remote:'cloud',path:'',configPath:link}),{code:'storage_unavailable'});
});
for(const [diagnostic,code] of [['403 Forbidden','cli_permission_denied'],['401 Unauthorized','cli_auth_failed'],['knownhosts: key mismatch','cli_tls_failed']])test('directory errors classify '+diagnostic,async t=>{
 const f=await executable(t,'console.error('+JSON.stringify(diagnostic)+');process.exit(1);');await assert.rejects(f.browser.list({remote:'cloud',path:'',configPath:f.configPath}),{code});
});
test('S3 missing prefixes cannot masquerade as existing empty folders',async t=>{
 const f=await executable(t,'console.log(process.argv.includes("--stat")?JSON.stringify({Path:"missing",Name:"missing",IsDir:true}):"[]");');await assert.rejects(f.browser.list({remote:'cloud',type:'s3',path:'bucket/missing',configPath:f.configPath}),{code:'remote_directory_missing'});
});
test('S3 file-only leaves remain selectable and empty buckets do not require root enumeration',async t=>{
 const f=await executable(t,'console.log(process.argv.includes("--stat")?JSON.stringify({Path:"photos",Name:"photos",IsDir:true}):process.argv.includes("--dirs-only")?"[]":JSON.stringify([{Path:"file.txt",Name:"file.txt",IsDir:false}]));');assert.deepEqual(await f.browser.list({remote:'cloud',type:'s3',path:'bucket/photos',configPath:f.configPath}),[]);assert.deepEqual(await f.browser.list({remote:'cloud',type:'s3',path:'bucket',configPath:f.configPath}),[]);
});
for(const type of ['sftp','s3','webdav'])test(type+' file paths must not be selectable empty directories',async t=>{
 const f=await executable(t,'const file={Path:"file.txt",Name:"file.txt",IsDir:false};console.log(process.argv.includes("--stat")?JSON.stringify(file):process.argv.includes("--dirs-only")?"[]":JSON.stringify([file]));');await assert.rejects(f.browser.list({remote:'cloud',type,path:'bucket/file.txt',configPath:f.configPath}),{code:'remote_directory_missing'});
});
for(const type of ['alias','crypt','union','combine'])test(type+' logical paths preserve wrapper names and require S3 empty-prefix evidence',async t=>{
 const f=await executable(t,'import fs from "node:fs";const config=process.argv[process.argv.indexOf("--config")+1];fs.appendFileSync(config+".calls",JSON.stringify(process.argv.slice(2))+"\\n");console.log(process.argv.includes("--stat")?JSON.stringify({Path:"empty",Name:"empty",IsDir:true}):"[]");');
 await assert.rejects(f.browser.list({remote:'wrapper',type,path:'logical/path',configPath:f.configPath,browsePolicy:{requireNonemptyEvidence:true}}),{code:'remote_directory_unverifiable'});
 const calls=(await fs.readFile(f.configPath+'.calls','utf8')).trim().split('\n').map(JSON.parse);assert.ok(calls.length>=2);assert.ok(calls.every(args=>args[1]==='wrapper:logical/path'&&!args.includes('--recursive')));
});
test('wrapped S3 file-only directories remain usable while non-S3 empty directories use stat',async t=>{
 const f=await executable(t,'console.log(process.argv.includes("--stat")?JSON.stringify({Path:"data",Name:"data",IsDir:true}):process.argv.includes("--dirs-only")?"[]":JSON.stringify([{Path:"file.txt",Name:"file.txt",IsDir:false}]));');
 assert.deepEqual(await f.browser.list({remote:'wrapper',type:'crypt',path:'data',configPath:f.configPath,browsePolicy:{requireNonemptyEvidence:true}}),[]);
 assert.deepEqual(await f.browser.list({remote:'wrapper',type:'alias',path:'data',configPath:f.configPath,browsePolicy:{requireNonemptyEvidence:false}}),[]);
});
test('combine logical subpaths do not acquire a leading slash',async t=>{
 const f=await executable(t,'if(process.argv[3]!=="wrapper:docs")process.exit(3);console.log(JSON.stringify([{Path:"nested",Name:"nested",IsDir:true}]));');
 assert.deepEqual(await f.browser.list({remote:'wrapper',type:'combine',path:'docs',configPath:f.configPath}),[{name:'nested',path:'docs/nested',selectable:true}]);
});
