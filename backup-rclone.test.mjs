import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import {join} from 'node:path';
import {createRcloneConfig} from './backup-rclone.mjs';
const config='[cloud]\ntype = s3\nprovider = Minio\nendpoint = https://old.example.test\nsecret_access_key = PRIVATE\n';
async function fixture(t){const directory=await fs.mkdtemp(join(os.tmpdir(),'db-rclone-'));await fs.chmod(directory,0o700);const manager=createRcloneConfig({directory,obscure:async value=>'OBSCURED-'+value});t.after(async()=>{await manager.close();await fs.rm(directory,{recursive:true,force:true});});return {directory,manager};}
async function imported(manager,input=config){const before=await manager.list();return manager.importConfig({config:input,names:['cloud'],expectedRevision:before.revision});}
test('browse uses a private selected config snapshot and cleans up after success and failure',async t=>{
 const {directory,manager}=await fixture(t);await imported(manager);let list=await manager.list();await manager.importConfig({config:'[other]\ntype=s3\nsecret_access_key=OTHER',names:['other'],expectedRevision:list.revision});list=await manager.list();let snapshot;
 const result=await manager.withBrowseSnapshot('cloud',list.revision,async({configPath,revision})=>{
  snapshot=configPath;assert.equal(revision,list.revision);const saved=await fs.readFile(configPath,'utf8');assert.match(saved,/PRIVATE/);assert.doesNotMatch(saved,/OTHER|\[other\]/);assert.equal((await fs.stat(configPath)).mode&0o777,0o600);return ['directory'];
 });assert.deepEqual(result,['directory']);await assert.rejects(fs.stat(snapshot),{code:'ENOENT'});
 await assert.rejects(manager.withBrowseSnapshot('cloud',list.revision,async({configPath})=>{snapshot=configPath;throw Object.assign(Error(),{code:'cli_permission_denied'});}),{code:'cli_permission_denied'});await assert.rejects(fs.stat(snapshot),{code:'ENOENT'});
 assert.equal((await fs.readdir(directory)).some(n=>n.startsWith('rclone-browse-')),false);
});
test('browse snapshots reject stale configuration and discard results when Remote changes during listing',async t=>{
 const {manager}=await fixture(t);await imported(manager);const before=await manager.list();let path;
 await assert.rejects(manager.withBrowseSnapshot('cloud','stale',async()=>assert.fail('must not run')),{code:'rclone_changed'});
 await assert.rejects(manager.withBrowseSnapshot('missing',before.revision,async()=>assert.fail('must not run')),{code:'rclone_remote_missing'});
 await assert.rejects(manager.withBrowseSnapshot('cloud',before.revision,async({configPath})=>{
  path=configPath;const original=await fs.readFile(path,'utf8');await manager.saveRemote('cloud',{fields:{region:'changed'},expectedRevision:before.revision});assert.equal(await fs.readFile(path,'utf8'),original);return [];
 }),{code:'rclone_changed'});await assert.rejects(fs.stat(path),{code:'ENOENT'});
});
test('imports standard config into one persistent private file and never returns secrets',async t=>{
 const {directory,manager}=await fixture(t);const preview=await manager.preview('\ufeff'+config.replaceAll('\n','\r\n'));assert.equal(preview.remotes[0].importable,true);assert.equal(JSON.stringify(preview).includes('PRIVATE'),false);
 const result=await imported(manager);assert.equal(result.remotes[0].name,'cloud');assert.equal(result.remotes[0].fields.endpoint,'https://old.example.test');assert.equal(JSON.stringify(result).includes('PRIVATE'),false);
 assert.match(await fs.readFile(join(directory,'rclone.conf'),'utf8'),/secret_access_key = PRIVATE/);assert.equal((await fs.stat(join(directory,'rclone.conf'))).mode&0o777,0o600);
 const again=createRcloneConfig({directory});t.after(()=>again.close());assert.equal((await again.list()).remotes[0].name,'cloud');
 const target={remote:'cloud',config:(await manager.selected('cloud')).config};
 await manager.importConfig({config:'[other]\ntype=s3\nsecret_access_key=OTHER',names:['other'],expectedRevision:result.revision});
 const frozen=await manager.runtimePath(target);
 assert.notEqual(frozen,join(directory,'rclone.conf'));
 assert.equal(await fs.readFile(frozen,'utf8'),target.config);
 assert.equal((await fs.stat(frozen)).mode&0o777,0o600);
});
test('merge retains other remotes, rejects stale revisions and requires explicit conflict replacement',async t=>{
 const {manager}=await fixture(t);await imported(manager);const before=await manager.list();
 await assert.rejects(manager.importConfig({config:config.replace('old.example','new.example'),names:['cloud'],expectedRevision:before.revision}),{code:'rclone_conflict'});
 assert.equal((await manager.list()).revision,before.revision);
 await manager.importConfig({config:config.replace('old.example','new.example'),names:['cloud'],replace:true,expectedRevision:before.revision});
 await assert.rejects(manager.deleteRemote('cloud',before.revision),{code:'rclone_changed'});
 const current=await manager.list();await manager.importConfig({config:'[second]\ntype=smb\nhost=backup.example\npass=EXISTING',names:['second'],expectedRevision:current.revision});assert.equal((await manager.list()).remotes.length,2);
});
test('UI saves preserve hidden secrets, replace passwords through stdin adapter and can clear secrets',async t=>{
 const {manager}=await fixture(t);let list=await manager.list();await manager.saveRemote('smb',{create:true,fields:{type:'smb',host:'backup.example',pass:'plain password'},expectedRevision:list.revision});
 assert.match((await manager.selected('smb')).config,/pass = OBSCURED-plain password/);list=await manager.list();assert.equal(list.remotes[0].fields.pass,undefined);assert.deepEqual(list.remotes[0].secretFields,['pass']);
 await manager.saveRemote('smb',{fields:{host:'changed.example'},expectedRevision:list.revision});assert.match((await manager.selected('smb')).config,/OBSCURED-plain password/);
 list=await manager.list();await manager.saveRemote('smb',{fields:{},clearFields:['pass'],expectedRevision:list.revision});assert.doesNotMatch((await manager.selected('smb')).config,/pass =/);
});
test('import previews unsupported backends and never reads user SSH paths',async t=>{
 const {directory,manager}=await fixture(t);const userFile=join(directory,'user-known-hosts');await fs.writeFile(userFile,'DO-NOT-READ');
 const input='[local]\ntype=local\n[ssh]\ntype=sftp\nhost=backup.example\nuser=backup\nknown_hosts_file='+userFile+'\n';const preview=await manager.preview(input);
 assert.equal(preview.remotes[0].importable,false);assert.equal(preview.remotes[1].importable,true);assert.equal(preview.remotes[1].ready,false);assert.equal(JSON.stringify(preview).includes('DO-NOT-READ'),false);
 await manager.importConfig({config:input,names:['ssh'],expectedRevision:preview.revision});await assert.rejects(manager.selected('ssh'),{code:'rclone_not_ready'});
 const list=await manager.list();await manager.saveRemote('ssh',{fields:{known_hosts:'backup.example ssh-ed25519 SYNTHETIC-KEY'},expectedRevision:list.revision});assert.equal((await manager.list()).remotes[0].ready,true);
 const saved=await fs.readFile(join(directory,'rclone.conf'),'utf8');assert.match(saved,/known_hosts_file = /);assert.equal(saved.includes(userFile),false);
});
test('failed atomic replacement leaves original bytes and rejects unsafe file permissions or links',async t=>{
 const {directory,manager}=await fixture(t);await imported(manager);const before=await fs.readFile(join(directory,'rclone.conf'),'utf8'),list=await manager.list();
 const rename=fs.rename.bind(fs);t.mock.method(fs,'rename',async(from,to)=>{if(to.endsWith('/rclone.conf'))throw Object.assign(Error(),{code:'ENOSPC'});return rename(from,to);});
 await assert.rejects(manager.saveRemote('cloud',{fields:{region:'new'},expectedRevision:list.revision}),{code:'storage_unavailable'});assert.equal(await fs.readFile(join(directory,'rclone.conf'),'utf8'),before);t.mock.restoreAll();
 await fs.chmod(join(directory,'rclone.conf'),0o644);await assert.rejects(manager.list(),{code:'storage_unavailable'});await fs.chmod(join(directory,'rclone.conf'),0o600);await fs.rename(join(directory,'rclone.conf'),join(directory,'original'));await fs.symlink(join(directory,'original'),join(directory,'rclone.conf'));await assert.rejects(manager.list(),{code:'storage_unavailable'});
});
test('historical runtime stays on the old endpoint when the managed Remote changes',async t=>{
 const {directory,manager}=await fixture(t);const list=await imported(manager);
 const old={remote:'cloud',config:(await manager.selected('cloud')).config};
 await manager.saveRemote(old.remote,{fields:{endpoint:'https://new.example.test'},expectedRevision:list.revision});
 const historical=await manager.runtimePath(old);assert.ok(historical.startsWith(join(directory,'rclone-history')+'/'));assert.match(await fs.readFile(historical,'utf8'),/old.example.test/);assert.equal((await fs.stat(historical)).mode&0o777,0o600);
});
test('encrypted, duplicate, injected and selected unsupported configurations fail without modifying file',async t=>{
 const {manager}=await fixture(t);const initial=await manager.list();
 await assert.rejects(manager.preview('RCLONE_ENCRYPT_V0:\nsecret'),{code:'rclone_encrypted_config'});
 for(const input of ['[a]\ntype=s3\n[a]\ntype=smb','[a]\ntype=s3\nsecret_access_key=one\nsecret_access_key=two'])await assert.rejects(manager.preview(input),{code:'invalid_rclone_config'});
 const input='[bad]\ntype=s3\ncredential_process=id';const p=await manager.preview(input);assert.equal(p.remotes[0].importable,false);await assert.rejects(manager.importConfig({config:input,names:['bad'],expectedRevision:p.revision}),{code:'invalid_rclone_config'});assert.equal((await manager.list()).revision,initial.revision);
});
test('managed SFTP disables shell/hash probes and safely replaces imported cached commands',async t=>{
 const {directory,manager}=await fixture(t);const config='[ssh]\ntype=sftp\nhost=backup.example\nknown_hosts=backup.example ssh-ed25519 KEY\nshell_type=unix\nmd5sum_command=untrusted-command\nsha1sum_command=sha1sum';const preview=await manager.preview(config);assert.equal(preview.remotes[0].importable,true);await manager.importConfig({config,names:['ssh'],expectedRevision:preview.revision});const saved=await fs.readFile(join(directory,'rclone.conf'),'utf8');assert.match(saved,/shell_type = none/);assert.match(saved,/disable_hashcheck = true/);assert.match(saved,/md5sum_command = none/);assert.equal(saved.includes('untrusted-command'),false);
});
test('registry import rejects malformed Unicode before replacing live secrets',async t=>{
 const {manager,directory}=await fixture(t);await imported(manager);
 const before=await fs.readFile(join(directory,'rclone.conf'),'utf8'),revision=(await manager.list()).revision;
 await assert.rejects(manager.importConfig({config:'[cloud]\ntype=s3\nsecret_access_key=bad\ud800',names:['cloud'],replace:true,expectedRevision:revision}),{code:'invalid_rclone_config'});
 assert.equal(await fs.readFile(join(directory,'rclone.conf'),'utf8'),before);
 assert.equal((await manager.list()).revision,revision);
});
test('private snapshot restoration keeps incomplete Remotes and references only the final host-key directory',async t=>{
 const {directory}=await fixture(t),stage=join(directory,'stage'),final=join(directory,'final');
 const staged=createRcloneConfig({directory:stage,referenceDirectory:final});
 try{
  await staged.restorePrivate([{id:'ssh',config:'[ssh]\ntype=sftp\nhost=backup.example\nknown_hosts=backup.example ssh-ed25519 SYNTHETIC\n'},
    {id:'incomplete',config:'[incomplete]\ntype=sftp\nhost=incomplete.example\n'}]);
  const before=await staged.list();
  assert.deepEqual(before.remotes.map(r=>[r.name,r.ready]),[['incomplete',false],['ssh',true]]);
  const physical=await fs.readFile(join(stage,'rclone.conf'),'utf8');
  assert.ok(physical.includes('known_hosts_file = '+join(final,'rclone-hosts')+'/'));
  await assert.rejects(staged.restorePrivate([]),{code:'rclone_conflict'});
 }finally{await staged.close();}
 await fs.rename(stage,final);
 const active=createRcloneConfig({directory:final});t.after(()=>active.close());
 assert.match((await active.selected('ssh')).config,/SYNTHETIC/);
});


test('imports only explicitly selected dependencies against the current registry atomically',async t=>{
 const {manager,directory}=await fixture(t);await imported(manager);let list=await manager.list();
 const source='[entry]\ntype=alias\nremote=cloud:bucket\n[cloud]\ntype=s3\nendpoint=https://source.test\n';
 const preview=await manager.preview(source);assert.ok(preview.existingRemotes.some(r=>r.name==='cloud'));
 await manager.importConfig({config:source,names:['entry'],expectedRevision:list.revision});
 assert.match((await manager.selected('entry')).config,/old.example.test/);assert.doesNotMatch((await manager.selected('entry')).config,/source.test/);
 list=await manager.list();const bytes=await fs.readFile(join(directory,'rclone.conf'),'utf8');
 for(const input of ['[missing]\ntype=alias\nremote=not_selected:\n[not_selected]\ntype=s3','[cloud]\ntype=alias\nremote=entry:']){
  await assert.rejects(manager.importConfig({config:input,names:[input.includes('[missing]')?'missing':'cloud'],replace:true,expectedRevision:list.revision}));
  assert.equal(await fs.readFile(join(directory,'rclone.conf'),'utf8'),bytes);
 }
 await assert.rejects(manager.deleteRemote('cloud',list.revision),{code:'rclone_in_use'});
 assert.deepEqual((await manager.list()).remotes.find(r=>r.name==='cloud').dependents,['entry']);
});
test('freezes complete shared closures and all SFTP host keys without unrelated secrets',async t=>{
 const {manager}=await fixture(t);const config='[a]\ntype=sftp\nhost=a.test\nknown_hosts=a.test ssh-ed25519 KEYA\n[b]\ntype=sftp\nhost=b.test\nknown_hosts=b.test ssh-ed25519 KEYB\n[pool]\ntype=union\nupstreams=a: b:\n[vault]\ntype=crypt\nremote=pool:archive\npassword=CRYPT-SECRET\n[entry]\ntype=alias\nremote=vault:\n[other]\ntype=s3\nsecret_access_key=UNRELATED-SECRET\n';
 let list=await manager.list();await manager.importConfig({config,names:['a','b','pool','vault','entry','other'],expectedRevision:list.revision});list=await manager.list();
 const target={kind:'rclone',remote:'entry',config:(await manager.selected('entry')).config};
 assert.equal((target.config.match(/^\[/gm)||[]).length,5);assert.doesNotMatch(target.config,/UNRELATED/);
 const runtime=await manager.runtimePath(target),original=await fs.readFile(runtime,'utf8');
 assert.equal((original.match(/known_hosts_file = /g)||[]).length,2);assert.match(original,/CRYPT-SECRET/);
 assert.equal(await manager.runtimePath(target),runtime);
 await manager.withBrowseSnapshot('entry',list.revision,async({configPath,browsePolicy})=>{assert.equal(browsePolicy.requireNonemptyEvidence,false);assert.equal(await fs.readFile(configPath,'utf8'),original);});
 await manager.saveRemote('a',{fields:{host:'changed.test'},expectedRevision:list.revision});assert.equal(await fs.readFile(runtime,'utf8'),original);
 assert.equal((await fs.stat(runtime)).mode&0o777,0o600);
});
test('preserves crypt secrets on blank edits and never obscures imported values twice',async t=>{
 const {manager}=await fixture(t);let list=await manager.list();
 await manager.importConfig({config:'[base]\ntype=s3\n[vault]\ntype=crypt\nremote=base:bucket\npassword=IMPORTED-ENCODED\npassword2=IMPORTED-SALT',names:['base','vault'],expectedRevision:list.revision});
 list=await manager.list();assert.equal(JSON.stringify(list).includes('IMPORTED'),false);
 await manager.saveRemote('vault',{fields:{password:'',strict_names:'true'},expectedRevision:list.revision});
 assert.match((await manager.selected('vault')).config,/password = IMPORTED-ENCODED/);
 list=await manager.list();await assert.rejects(manager.saveRemote('vault',{fields:{},clearFields:['password'],expectedRevision:list.revision}),{code:'rclone_not_ready'});
 await manager.saveRemote('vault',{fields:{password:'fresh'},expectedRevision:list.revision});assert.match((await manager.selected('vault')).config,/password = OBSCURED-fresh/);
 const preview=await manager.preview('[incomplete]\ntype=crypt\nremote=base:bucket');assert.equal(preview.remotes[0].importable,true);assert.equal(preview.remotes[0].ready,false);
 await manager.importConfig({config:'[incomplete]\ntype=crypt\nremote=base:bucket',names:['incomplete'],expectedRevision:(await manager.list()).revision});
 await assert.rejects(manager.selected('incomplete'),{code:'rclone_not_ready'});
});
test('flags wrapped S3 browse snapshots for nonempty existence evidence',async t=>{
 const {manager}=await fixture(t);await imported(manager);let list=await manager.list();
 await manager.importConfig({config:'[entry]\ntype=alias\nremote=cloud:bucket',names:['entry'],expectedRevision:list.revision});list=await manager.list();
 await manager.withBrowseSnapshot('entry',list.revision,async({browsePolicy})=>assert.equal(browsePolicy.requireNonemptyEvidence,true));
});
test('missing composite reference is unsupported and cannot be atomically imported',async t=>{
 const {manager,directory}=await fixture(t);await imported(manager);const list=await manager.list(),before=await fs.readFile(join(directory,'rclone.conf'),'utf8');
 for(const type of ['alias','crypt','union','combine']){
  const input='[empty]\ntype='+type;const preview=await manager.preview(input);assert.equal(preview.remotes[0].importable,false);
  await assert.rejects(manager.importConfig({config:input,names:['empty'],expectedRevision:list.revision}),{code:'invalid_rclone_reference'});
  assert.equal(await fs.readFile(join(directory,'rclone.conf'),'utf8'),before);
 }
 await assert.rejects(manager.saveRemote('blank',{create:true,fields:{type:'combine',upstreams:' '},expectedRevision:list.revision}),{code:'invalid_rclone_reference'});
});
test('logical closure size is checked before compact host-key files are committed',async t=>{
 const {manager,directory}=await fixture(t);const names=['s0','s1','s2','s3','root'];const input=names.slice(0,4).map(name=>'['+name+']\ntype=sftp\nhost='+name+'\nknown_hosts=TRUSTED\n').join('')+'[root]\ntype=union\nupstreams=s0: s1: s2: s3:\n';
 await manager.importConfig({config:input,names,expectedRevision:(await manager.list()).revision});
 for(let i=0;i<3;i++)await manager.saveRemote('s'+i,{fields:{known_hosts:'K'.repeat(16384)},expectedRevision:(await manager.list()).revision});
 const before=await fs.readFile(join(directory,'rclone.conf'),'utf8'),revision=(await manager.list()).revision;
 await assert.rejects(manager.saveRemote('s3',{fields:{known_hosts:'K'.repeat(16384)},expectedRevision:revision}),{code:'rclone_snapshot_too_large'});
 assert.equal(await fs.readFile(join(directory,'rclone.conf'),'utf8'),before);assert.equal((await manager.list()).revision,revision);assert.ok(Buffer.byteLength((await manager.selected('root')).config)<=65536);
});
