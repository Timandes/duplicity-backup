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
