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
 for(const invalid of ['[cloud]\ntype=local','[cloud]\ntype=alias\nremote=/etc','[cloud]\ntype=s3\ncredential_process=id','[cloud]\ntype=sftp\nkey_file=/etc/key','[cloud]\ntype=s3\nendpoint=http://insecure','[cloud]\ntype=sftp\nhost=x\npass=x'])assert.throws(()=>parseRclone(invalid,'cloud'),{code:'invalid_rclone_config'});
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
