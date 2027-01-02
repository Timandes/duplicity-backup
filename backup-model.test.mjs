import test from 'node:test';
import assert from 'node:assert/strict';
import * as model from './backup-model.mjs';
import {entity,local,duplicity} from './test-fixtures/entities.mjs';
const location=location=>entity('duplicity',{location});
const native=(url,credentials={})=>location({kind:'native',url,credentials});
const remote=path=>location({kind:'rclone',remote:'cloud',path});
const {parseTarget,publicTarget,parseRclone}=model;
test('local targets reject traversal, commands and unexpected keys',()=>{
 assert.equal(parseTarget(local()).ext.location.path,'archive');
 for(const patch of [{path:'../secret'},{path:'/etc'},{command:'id'},{kind:'bad'}])assert.throws(()=>parseTarget(location({...local().ext.location,...patch})));
});
test('native targets exclude passwords from URL and require supported verified protocols',()=>{
 const target=parseTarget(native('s3://bucket/path',{accessKey:'key',secretKey:'SECRET'}));
 assert.equal(target.ext.location.url,'s3://bucket/path');
 assert.doesNotMatch(JSON.stringify(publicTarget(target)),/SECRET/);
 for(const url of ['file:///etc','sftp://u:secret@host/data','http://host/a','s3://bucket/../bad','sftp://host/data'])assert.throws(()=>parseTarget(native(url)));
});
test('rclone config is private, restricted to explicit network backends and forbidden on target input',()=>{
 const config='[cloud]\ntype = s3\nprovider = Minio\naccess_key_id = key\nsecret_access_key = SECRET\nendpoint = https://s3.example.com\n';
 assert.deepEqual(parseRclone(config,'cloud').remotes,['cloud']);
 assert.throws(()=>parseTarget(location({...remote('backup').ext.location,config})));
 for(const invalid of ['[cloud]\ntype=local','[cloud]\ntype=s3\ncredential_process=id','[cloud]\ntype=sftp\nkey_file=/etc/key','[cloud]\ntype=s3\nendpoint=http://insecure','[cloud]\ntype=sftp\nhost=x\npass=x'])assert.throws(()=>parseRclone(invalid,'cloud'),{code:'invalid_rclone_config'});
});
test('duplicity processors validate encryption, volume, mode and full backup interval',()=>{
 const {parseProcessor,publicProcessor}=model;
 assert.equal(parseProcessor(duplicity()).ext.fullIfOlderThan,'1W');
 assert.throws(()=>parseProcessor(duplicity({encryption:{enabled:true}})),{code:'credential_missing'});
 const p=parseProcessor(duplicity({encryption:{enabled:true,credential:'SECRET'}}));
 assert.equal(p.ext.encryption.credential,'SECRET');
 assert.deepEqual(publicProcessor(p).ext.encryption,{enabled:true,credentialConfigured:true});
 for(const patch of [{volumeSizeMiB:0},{mode:'auto'},{fullIfOlderThan:'--force'},{compression:'false'},{extra:'--force'}])assert.throws(()=>parseProcessor(duplicity(patch)));
});
test('only registered algorithms, valid parameters and safe names are accepted',()=>{
 assert.equal(model.parseSource(entity('file',{input:{kind:'shared-file',shareId:'in',path:'a'}})).ext.input.path,'a');
 assert.throws(()=>model.parseSource(entity('file',{input:{kind:'shared-file',shareId:'in',path:''}})));
 for(const bad of [entity('compression',{algorithm:'shell',direction:'compress'}),entity('compression',{algorithm:'gzip',direction:'compress',level:10}),entity('archive',{format:'exec',direction:'pack'}),entity('encryption',{format:'unknown',direction:'encrypt',credential:'secret'})])assert.throws(()=>model.parseProcessor(bad));
 for(const name of ['../unsafe','dir/file','-option'])assert.throws(()=>parseTarget(entity('download',{fileName:name})));
});
test('rclone paths cannot inject flags into upstream rclone shlex invocations',()=>{
 assert.throws(()=>parseTarget(remote("backup' --config /etc/file '")),{code:'invalid_path'});
});
test('remote URL syntax cannot absorb the per-task repository suffix',()=>{
 for(const path of ['backups?query','backups#fragment','backups%27','backups%2fother'])assert.throws(()=>parseTarget(remote(path)),{code:'invalid_path'});
 for(const url of ['s3://bucket/backups?','s3://bucket/backups#'])assert.throws(()=>parseTarget(native(url)),{code:'invalid_target'});
});
test('target names are optional, default to the location, and trim explicit names',()=>{
 assert.equal(parseTarget({...local(),name:''}).name,'share-a/archive');
 assert.equal(parseTarget({...local(),name:'  '}).name,'share-a/archive');
 assert.equal(parseTarget({...native('s3://bucket/path'),name:undefined}).name,'s3://bucket/path');
 assert.equal(parseTarget({...remote('backup'),name:undefined}).name,'cloud:/backup');
 assert.equal(parseTarget({...local(),name:'  archive  '}).name,'archive');
 for(const name of [null,42,'a'.repeat(261),'\n'])assert.throws(()=>parseTarget({...local(),name}),{code:'invalid_target'});
});
test('unnamed sources derive readable names from their location or content',()=>{
 const cases=[
  [entity('directory',{shareId:'data',path:'photos'}),'data/photos'],
  [entity('directory',{shareId:'data',path:''}),'data'],
  [entity('file',{input:{kind:'shared-file',shareId:'data',path:'list.txt'}}),'data/list.txt'],
  [entity('file',{input:{kind:'upload',uploadId:'upload-1'}}),'上传文件'],
  [entity('self-config',{scope:'complete-takeover'}),'应用配置'],
  [entity('duplicity-point',{sourceTaskId:'task',generationId:'generation',point:'20270102T010000Z'}),'Duplicity · 20270102T010000Z']
 ];
 for(const [body,want] of cases)for(const name of [undefined,'','  '])assert.equal(model.parseSource({...body,name}).name,want);
});
test('unnamed processors describe their operation without exposing credentials',()=>{
 const cases=[
  [entity('nop'),'NOP · 直接传递'],
  [entity('archive',{format:'json',direction:'pack'}),'JSON 打包'],
  [entity('archive',{format:'json',direction:'unpack'}),'JSON 解包'],
  [entity('compression',{algorithm:'gzip',direction:'compress'}),'gzip 压缩'],
  [entity('compression',{algorithm:'gzip',direction:'decompress'}),'gzip 解压'],
  [entity('encryption',{format:'aes-256-gcm',direction:'encrypt',credential:'SECRET'}),'AES-256-GCM 加密'],
  [entity('encryption',{format:'aes-256-gcm',direction:'decrypt',credential:'SECRET'}),'AES-256-GCM 解密'],
  [duplicity(),'Duplicity · 全量与增量'],
  [duplicity({mode:'full-only'}),'Duplicity · 仅全量'],
  [entity('chain',{nodes:[{nodeId:'first',processorId:'nop'}]}),'处理链'],
  [entity('configuration-validation',{purpose:'import'}),'配置校验']
 ];
 for(const [body,want] of cases)for(const name of [undefined,'','  '])assert.equal(model.parseProcessor({...body,name}).name,want);
});
test('source and processor names preserve custom values and reject invalid input',()=>{
 for(const [parse,body,code] of [[model.parseSource,entity('self-config',{scope:'complete-takeover'}),'invalid_source'],[model.parseProcessor,entity('nop'),'invalid_processor']]){
  assert.equal(parse({...body,name:'  自定义 📷  '}).name,'自定义 📷');
  for(const name of [null,42,'x'.repeat(261),'\n','bad\ud800'])assert.throws(()=>parse({...body,name}),{code});
 }
});
test('generated source names remain canonical at the Unicode length boundary',()=>{
 for(const path of ['a'.repeat(254)+'📷','folder ']){
  const body=entity('directory',{shareId:'data',path},'');
  const source=model.parseSource(body);
  assert.ok(source.name.length<=260&&source.name.isWellFormed());
  assert.equal(model.parseSource(source).name,source.name);
 }
});
test('target defaults normalize trailing space and native slash suffixes in one pass',()=>{
 const target=parseTarget({...native('s3://bucket/path///'),name:''});
 assert.equal(target.ext.location.url,'s3://bucket/path');
 assert.equal(target.name,'s3://bucket/path');
 assert.equal(parseTarget({...local('folder '),name:''}).name,'share-a/folder');
 assert.equal(parseTarget({...entity('download',{fileName:'report.bin '}),name:''}).name,'report.bin');
 assert.equal(parseTarget({...entity('directory',{mode:'create-new',shareId:'out',path:' folder '}),name:''}).name,'folder');
});

test('paths and credentials reject isolated surrogates before any UTF-8 conversion',()=>{
 for(const invalid of ['bad\ud800','bad\udfff']){
  assert.throws(()=>model.relativePath('photos/'+invalid),{code:'invalid_path'});
  assert.throws(()=>model.parseBindings([{sourceId:'photos',mountPath:invalid}]),{code:'invalid_path'});
  assert.throws(()=>model.parseProcessor(entity('encryption',{format:'aes-256-gcm',direction:'encrypt',credential:invalid})),{code:'credential_missing'});
  assert.throws(()=>parseTarget(native('webdavs://host/path',{username:'user',password:invalid})),{code:'invalid_target'});
 }
 assert.equal(model.relativePath('photos/📷'),'photos/📷');
});

test('rclone credentials cannot silently change when serialized to UTF-8',()=>{
 assert.throws(()=>parseRclone('[cloud]\ntype=s3\nsecret_access_key=bad\ud800','cloud'),{code:'invalid_rclone_config'});
});

test('generated target names never split a valid Unicode pair at the length limit',()=>{
 const target=parseTarget({...local('a'.repeat(251)+'📷'),name:''});
 assert.ok(target.name.isWellFormed());
 assert.equal(parseTarget(target).name,target.name);
});

test('composite identity tracks transitive locations mappings and crypt keys but not login credentials',async()=>{
 const {rcloneDataIdentity}=await import('./backup-rclone-identity.mjs');const targetIdentity=t=>JSON.stringify(['rclone',t.remote,t.path,rcloneDataIdentity(t.config,t.remote)]);
 const config='[leaf]\ntype=smb\nhost=nas\nuser=backup\npass=LOGIN\n[second]\ntype=s3\nendpoint=https://s3.test\nsecret_access_key=TOKEN\n[pool]\ntype=union\nupstreams=leaf:archive second:bucket\n[vault]\ntype=crypt\nremote=pool:data\npassword=CRYPT\npassword2=SALT\n[root]\ntype=combine\nupstreams=secure=vault: direct=leaf:\n';
 const a={kind:'rclone',remote:'root',path:'secure/backups',config},identity=targetIdentity(a);
 for(const [old,value] of [['host=nas','host=other'],['user=backup','user=other'],['https://s3.test','https://other.test'],['leaf:archive second:bucket','second:bucket leaf:archive'],['leaf:archive','leaf:archive:ro'],['secure=vault:','other=vault:'],['remote=pool:data','remote=pool:changed'],['password=CRYPT','password=NEW'],['password2=SALT','password2=NEW']])assert.notEqual(targetIdentity({...a,config:config.replace(old,value)}),identity,old);
 assert.equal(targetIdentity({...a,config:config.replace('LOGIN','NEW').replace('TOKEN','NEW')}),identity);
 assert.equal(identity.includes('CRYPT'),false);assert.equal(identity.includes('SALT'),false);
});
test('primitive identities exclude credentials and runtime options',async()=>{
 const {rcloneDataIdentity}=await import('./backup-rclone-identity.mjs');const targetIdentity=t=>JSON.stringify(['rclone',t.remote,t.path,rcloneDataIdentity(t.config,t.remote)]);
 const cases=[['s3','endpoint=https://s3.test\nsecret_access_key=secret','["rclone","r","p",{"endpoint":"https://s3.test","type":"s3"}]'],['smb','host=nas\nuser=u\npass=secret','["rclone","r","p",{"host":"nas","type":"smb","user":"u"}]'],['webdav','url=https://dav.test\npass=secret','["rclone","r","p",{"type":"webdav","url":"https://dav.test"}]'],['sftp','host=nas\nknown_hosts=KEY\npass=secret\nshell_type=none','["rclone","r","p",{"host":"nas","type":"sftp"}]']];
 for(const [type,fields,want] of cases)assert.equal(targetIdentity({kind:'rclone',remote:'r',path:'p',config:'[r]\ntype='+type+'\n'+fields}),want);
});
test('refreshes historical leaves from the full registry without replacing crypt keys or topology',async()=>{
 const {refreshRcloneCredentials}=await import('./backup-rclone-identity.mjs');const rotateRcloneSecrets=(h,_c,{sections})=>({...h,config:serializeRclone(refreshRcloneCredentials(parseRcloneFile(h.config),sections))});const {serializeRclone}=await import('./backup-rclone-format.mjs');const {parseRcloneFile}=await import('./backup-rclone-format.mjs');
 const historical={kind:'rclone',remote:'root',path:'data',config:'[root]\ntype=alias\nremote=vault:old\n[vault]\ntype=crypt\nremote=leaf:archive\npassword=OLD-CRYPT\npassword2=OLD-SALT\n[leaf]\ntype=smb\nhost=nas\npass=OLD-LOGIN\n'};
 const current={...historical,config:'[root]\ntype=alias\nremote=second:\n[second]\ntype=s3'};
 const sections=parseRcloneFile(current.config+'\n[leaf]\ntype=smb\nhost=nas\npass=NEW-LOGIN');
 let updated=rotateRcloneSecrets(historical,current,{sections});assert.match(updated.config,/pass = NEW-LOGIN/);assert.match(updated.config,/password = OLD-CRYPT/);assert.match(updated.config,/password2 = OLD-SALT/);assert.match(updated.config,/remote = vault:old/);assert.equal(parseRcloneFile(updated.config).size,3);
 sections.get('leaf').host='changed';updated=rotateRcloneSecrets(historical,current,{sections});assert.match(updated.config,/OLD-LOGIN/);
 sections.delete('leaf');assert.match(rotateRcloneSecrets(historical,undefined,{sections}).config,/OLD-LOGIN/);
});
test('incomplete current SFTP configuration cannot erase historical host verification',async()=>{
 const {refreshRcloneCredentials}=await import('./backup-rclone-identity.mjs');const rotateRcloneSecrets=(h,_c,{sections})=>({...h,config:serializeRclone(refreshRcloneCredentials(parseRcloneFile(h.config),sections))});const {serializeRclone}=await import('./backup-rclone-format.mjs');const {parseRcloneFile}=await import('./backup-rclone-format.mjs');
 const historical={kind:'rclone',remote:'s',config:'[s]\ntype=sftp\nhost=nas\nknown_hosts=TRUSTED\npass=SAVED'};
 const updated=rotateRcloneSecrets(historical,undefined,{sections:parseRcloneFile('[s]\ntype=sftp\nhost=nas')});
 assert.match(updated.config,/TRUSTED/);assert.match(updated.config,/SAVED/);
});
test('primitive configuration preserves empty env_auth and long credentials within config limit',async()=>{
 const {parseRclone}=await import('./backup-model.mjs');
 for(const fields of ['env_auth=','session_token='+ 'x'.repeat(4097)]){
  const config='[a]\ntype=s3\n'+fields,target={kind:'rclone',remote:'a',config};
  assert.equal(parseRclone(config,'a').sections.get('a').type,'s3');
 }
});
test('union cache timing and equivalent reference quoting do not change data identity',async()=>{
 const {rcloneDataIdentity}=await import('./backup-rclone-identity.mjs');const targetIdentity=t=>JSON.stringify(['rclone',t.remote,t.path,rcloneDataIdentity(t.config,t.remote)]);
 const config='[a]\ntype=s3\n[b]\ntype=s3\n[root]\ntype=union\nupstreams=a:foo b:\ncache_time=60',target={kind:'rclone',remote:'root',path:'data',config};
 assert.equal(targetIdentity({...target,config:config.replace('cache_time=60','cache_time=120')}),targetIdentity(target));
 assert.equal(targetIdentity({...target,config:config.replace('a:foo b:','"a:foo"   "b:"')}),targetIdentity(target));
 assert.notEqual(targetIdentity({...target,config:config.replace('a:foo b:','b: a:foo')}),targetIdentity(target));
});

test('composite references reject local paths with a dedicated error',()=>{assert.throws(()=>parseRclone('[cloud]\ntype=alias\nremote=/etc','cloud'),{code:'invalid_rclone_reference'});});
