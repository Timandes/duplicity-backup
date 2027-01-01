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
test('old location keeps a persistent history config and old same-name targets migrate idempotently',async t=>{
 const {directory,manager}=await fixture(t);const legacy=[{id:'a-111',kind:'rclone',remote:'cloud',config},{id:'b-222',kind:'rclone',remote:'cloud',config:config.replace('old.example','other.example')}];
 const bindings=await manager.migrate(legacy);assert.equal(bindings.length,2);assert.notEqual(bindings[0].remote,bindings[1].remote);assert.deepEqual(await manager.migrate(legacy),bindings);
 const old={kind:'rclone',remote:bindings[0].remote,path:'archive',config:bindings[0].config};const list=await manager.list();await manager.saveRemote(old.remote,{fields:{endpoint:'https://new.example.test'},expectedRevision:list.revision});
 const historical=await manager.runtimePath(old);assert.ok(historical.startsWith(join(directory,'rclone-history')+'/'));assert.match(await fs.readFile(historical,'utf8'),/old.example.test/);assert.equal((await fs.stat(historical)).mode&0o777,0o600);
});
test('encrypted, duplicate, injected and selected unsupported configurations fail without modifying file',async t=>{
 const {manager}=await fixture(t);const initial=await manager.list();
 await assert.rejects(manager.preview('RCLONE_ENCRYPT_V0:\nsecret'),{code:'rclone_encrypted_config'});
 for(const input of ['[a]\ntype=s3\n[a]\ntype=smb','[a]\ntype=s3\nsecret_access_key=one\nsecret_access_key=two'])await assert.rejects(manager.preview(input),{code:'invalid_rclone_config'});
 const input='[bad]\ntype=s3\ncredential_process=id';const p=await manager.preview(input);assert.equal(p.remotes[0].importable,false);await assert.rejects(manager.importConfig({config:input,names:['bad'],expectedRevision:p.revision}),{code:'invalid_rclone_config'});assert.equal((await manager.list()).revision,initial.revision);
});
test('SFTP migration can resume after file creation even when known_hosts preceded other fields',async t=>{
 const {manager}=await fixture(t);const legacy=[{id:'ssh-restart',remote:'ssh',config:'[ssh]\ntype=sftp\nknown_hosts=backup.example ssh-ed25519 KEY\nhost=backup.example\nuser=backup'}];const first=await manager.migrate(legacy);assert.deepEqual(await manager.migrate(legacy),first);
});
test('managed SFTP disables shell/hash probes and safely replaces imported cached commands',async t=>{
 const {directory,manager}=await fixture(t);const config='[ssh]\ntype=sftp\nhost=backup.example\nknown_hosts=backup.example ssh-ed25519 KEY\nshell_type=unix\nmd5sum_command=untrusted-command\nsha1sum_command=sha1sum';const preview=await manager.preview(config);assert.equal(preview.remotes[0].importable,true);await manager.importConfig({config,names:['ssh'],expectedRevision:preview.revision});const saved=await fs.readFile(join(directory,'rclone.conf'),'utf8');assert.match(saved,/shell_type = none/);assert.match(saved,/disable_hashcheck = true/);assert.match(saved,/md5sum_command = none/);assert.equal(saved.includes('untrusted-command'),false);
});
