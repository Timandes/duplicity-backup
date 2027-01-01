import test from 'node:test';
import assert from 'node:assert/strict';
import {parseTarget,parseOptions,publicTarget} from './backup-model.mjs';
const local={name:'本地',kind:'local',shareId:'share-a',path:'backup'};
test('local targets reject traversal, commands and unexpected keys',()=>{
 assert.equal(parseTarget(local).path,'backup');
 for(const patch of [{path:'../secret'},{path:'/etc'},{command:'id'},{kind:'bad'}])assert.throws(()=>parseTarget({...local,...patch}));
});
test('native targets exclude passwords from URL and require supported verified protocols',()=>{
 assert.equal(parseTarget({name:'S3',kind:'native',url:'s3://bucket/path',credentials:{accessKey:'key',secretKey:'secret'}}).url,'s3://bucket/path');
 for(const url of ['file:///etc','sftp://u:secret@host/data','http://host/a','s3://bucket/../bad'])assert.throws(()=>parseTarget({kind:'native',name:'a',url,credentials:{}}));
});
test('rclone configuration uses an explicit network backend and field allowlist',()=>{
 const target=parseTarget({name:'云端',kind:'rclone',remote:'cloud',path:'backup',config:'[cloud]\ntype = s3\nprovider = Minio\naccess_key_id = key\nsecret_access_key = SECRET\nendpoint = https://s3.example.com\n'});
 assert.equal(publicTarget(target).config,undefined);
 assert.equal(JSON.stringify(publicTarget(target)).includes('SECRET'),false);
 for(const config of ['[cloud]\ntype=local','[cloud]\ntype=s3\ncredential_process=id','[cloud]\ntype=sftp\nkey_file=/etc/key','[cloud]\ntype=s3\nendpoint=http://insecure','[cloud]\ntype=sftp\nhost=x\npass=x'])assert.throws(()=>parseTarget({name:target.name,kind:target.kind,remote:target.remote,path:target.path,config}),{code:'invalid_rclone_config'});
});
test('composite references reject local paths with a dedicated error',()=>{
 assert.throws(()=>parseTarget({kind:'rclone',remote:'cloud',config:'[cloud]\ntype=alias\nremote=/etc'}),{code:'invalid_rclone_reference'});
});
test('options validate encryption and volume and full backup interval',()=>{
 assert.equal(parseOptions({}).fullIfOlderThan,'1W');
 assert.throws(()=>parseOptions({encryption:true}));
 assert.equal(parseOptions({encryption:true,passphrase:'SECRET'}).passphrase,'SECRET');
 for(const opts of [{volumeSize:0},{fullIfOlderThan:'--force'},{compression:'false'},{extra:'--force'}])assert.throws(()=>parseOptions(opts));
});
test('rclone paths cannot inject flags into upstream rclone shlex invocations',()=>{
 assert.throws(()=>parseTarget({name:'remote',kind:'rclone',remote:'cloud',config:'[cloud]\ntype=s3',path:"backup' --config /etc/file '"}),{code:'invalid_path'});
});
test('remote URL syntax cannot absorb the per-task repository suffix',()=>{
 for(const path of ['backups?query','backups#fragment','backups%27','backups%2fother'])assert.throws(()=>parseTarget({name:'r',kind:'rclone',remote:'cloud',config:'[cloud]\ntype=s3',path}),{code:'invalid_path'});
 for(const url of ['s3://bucket/backups?','s3://bucket/backups#'])assert.throws(()=>parseTarget({name:'r',kind:'native',url,credentials:{}}),{code:'invalid_target'});
});
test('target names are optional, default to the location, and trim explicit names',()=>{
 assert.equal(parseTarget({...local,name:''}).name,'share-a/backup');
 assert.equal(parseTarget({...local,name:'  '}).name,'share-a/backup');
 assert.equal(parseTarget({kind:'native',url:'s3://bucket/path'}).name,'s3://bucket/path');
 assert.equal(parseTarget({kind:'rclone',remote:'cloud',path:'backup',config:'[cloud]\ntype=s3'}).name,'cloud:/backup');
 assert.equal(parseTarget({...local,name:'  archive  '}).name,'archive');
 for(const name of [null,42,'a'.repeat(261),'\n'])assert.throws(()=>parseTarget({...local,name}),{code:'invalid_target'});
});

test('composite identity tracks transitive locations mappings and crypt keys but not login credentials',async()=>{
 const {targetIdentity}=await import('./backup-model.mjs');
 const config='[leaf]\ntype=smb\nhost=nas\nuser=backup\npass=LOGIN\n[second]\ntype=s3\nendpoint=https://s3.test\nsecret_access_key=TOKEN\n[pool]\ntype=union\nupstreams=leaf:archive second:bucket\n[vault]\ntype=crypt\nremote=pool:data\npassword=CRYPT\npassword2=SALT\n[root]\ntype=combine\nupstreams=secure=vault: direct=leaf:\n';
 const a={kind:'rclone',remote:'root',path:'secure/backups',config},identity=targetIdentity(a);
 for(const [old,value] of [['host=nas','host=other'],['user=backup','user=other'],['https://s3.test','https://other.test'],['leaf:archive second:bucket','second:bucket leaf:archive'],['leaf:archive','leaf:archive:ro'],['secure=vault:','other=vault:'],['remote=pool:data','remote=pool:changed'],['password=CRYPT','password=NEW'],['password2=SALT','password2=NEW']])assert.notEqual(targetIdentity({...a,config:config.replace(old,value)}),identity,old);
 assert.equal(targetIdentity({...a,config:config.replace('LOGIN','NEW').replace('TOKEN','NEW')}),identity);
 assert.equal(identity.includes('CRYPT'),false);assert.equal(identity.includes('SALT'),false);
});
test('primitive identities remain byte compatible with existing generation keys',async()=>{
 const {targetIdentity}=await import('./backup-model.mjs');
 const cases=[['s3','endpoint=https://s3.test\nsecret_access_key=secret','["rclone","r","p",{"endpoint":"https://s3.test","type":"s3"}]'],['smb','host=nas\nuser=u\npass=secret','["rclone","r","p",{"host":"nas","type":"smb","user":"u"}]'],['webdav','url=https://dav.test\npass=secret','["rclone","r","p",{"type":"webdav","url":"https://dav.test"}]'],['sftp','host=nas\nknown_hosts=KEY\npass=secret\nshell_type=none','["rclone","r","p",{"host":"nas","type":"sftp"}]']];
 for(const [type,fields,want] of cases)assert.equal(targetIdentity({kind:'rclone',remote:'r',path:'p',config:'[r]\ntype='+type+'\n'+fields}),want);
});
test('refreshes historical leaves from the full registry without replacing crypt keys or topology',async()=>{
 const {rotateRcloneSecrets,renameRcloneRemote}=await import('./backup-model.mjs');const {parseRcloneFile}=await import('./backup-rclone-format.mjs');
 const historical={kind:'rclone',remote:'root',path:'data',config:'[root]\ntype=alias\nremote=vault:old\n[vault]\ntype=crypt\nremote=leaf:archive\npassword=OLD-CRYPT\npassword2=OLD-SALT\n[leaf]\ntype=smb\nhost=nas\npass=OLD-LOGIN\n'};
 const current={...historical,config:'[root]\ntype=alias\nremote=second:\n[second]\ntype=s3'};
 const sections=parseRcloneFile(current.config+'\n[leaf]\ntype=smb\nhost=nas\npass=NEW-LOGIN');
 let updated=rotateRcloneSecrets(historical,current,{sections});assert.match(updated.config,/pass = NEW-LOGIN/);assert.match(updated.config,/password = OLD-CRYPT/);assert.match(updated.config,/password2 = OLD-SALT/);assert.match(updated.config,/remote = vault:old/);assert.equal(parseRcloneFile(updated.config).size,3);
 sections.get('leaf').host='changed';updated=rotateRcloneSecrets(historical,current,{sections});assert.match(updated.config,/OLD-LOGIN/);
 sections.delete('leaf');assert.match(rotateRcloneSecrets(historical,undefined,{sections}).config,/OLD-LOGIN/);
 const renamed=renameRcloneRemote(historical,'renamed');assert.equal(renamed.remote,'renamed');assert.equal(parseRcloneFile(renamed.config).size,3);assert.match(renamed.config,/\[renamed\]/);assert.match(renamed.config,/OLD-CRYPT/);
});
test('incomplete current SFTP configuration cannot erase historical host verification',async()=>{
 const {rotateRcloneSecrets}=await import('./backup-model.mjs');const {parseRcloneFile}=await import('./backup-rclone-format.mjs');
 const historical={kind:'rclone',remote:'s',config:'[s]\ntype=sftp\nhost=nas\nknown_hosts=TRUSTED\npass=SAVED'};
 const updated=rotateRcloneSecrets(historical,undefined,{sections:parseRcloneFile('[s]\ntype=sftp\nhost=nas')});
 assert.match(updated.config,/TRUSTED/);assert.match(updated.config,/SAVED/);
});
test('legacy primitive reads preserve empty env_auth and long credentials within config limit',async()=>{
 const {parseRclone,rotateRcloneSecrets}=await import('./backup-model.mjs');
 for(const fields of ['env_auth=','session_token='+ 'x'.repeat(4097)]){
  const config='[a]\ntype=s3\n'+fields,target={kind:'rclone',remote:'a',config};
  assert.equal(parseRclone(config,'a').sections.get('a').type,'s3');assert.match(rotateRcloneSecrets(target,target).config,/\[a\]/);
 }
});
test('union cache timing and equivalent reference quoting do not change data identity',async()=>{
 const {targetIdentity}=await import('./backup-model.mjs');
 const config='[a]\ntype=s3\n[b]\ntype=s3\n[root]\ntype=union\nupstreams=a:foo b:\ncache_time=60',target={kind:'rclone',remote:'root',path:'data',config};
 assert.equal(targetIdentity({...target,config:config.replace('cache_time=60','cache_time=120')}),targetIdentity(target));
 assert.equal(targetIdentity({...target,config:config.replace('a:foo b:','"a:foo"   "b:"')}),targetIdentity(target));
 assert.notEqual(targetIdentity({...target,config:config.replace('a:foo b:','b: a:foo')}),targetIdentity(target));
});
