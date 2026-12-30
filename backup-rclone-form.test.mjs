import test from 'node:test';
import assert from 'node:assert/strict';
import {rcloneFields,validRemoteName} from './backup-rclone-schema.mjs';
import {groupRcloneFields,generateRemoteName,changeRemoteName,updateRemoteName} from './src/backup-rclone-form.mjs';

const keys=fields=>fields.map(([key])=>key);

test('groups real required fields before common optional and collapsed advanced fields',()=>{
 assert.deepEqual(Object.fromEntries(Object.entries(groupRcloneFields('smb')).map(([group,fields])=>[group,keys(fields)])),{required:['host'],optional:['user','pass'],advanced:['domain','port']});
 assert.deepEqual(keys(groupRcloneFields('webdav').required),['url']);
 assert.deepEqual(keys(groupRcloneFields('webdav').optional),['user','pass']);
 assert.deepEqual(keys(groupRcloneFields('webdav').advanced),['vendor','bearer_token']);
 assert.deepEqual(keys(groupRcloneFields('sftp').required),['host','known_hosts']);
 assert.deepEqual(keys(groupRcloneFields('sftp').advanced),['port']);
 assert.deepEqual(keys(groupRcloneFields('s3').optional),['provider','endpoint','region','access_key_id','secret_access_key']);
 for(const type of Object.keys(rcloneFields)){
  const groups=groupRcloneFields(type),visible=Object.values(groups).flat();
  assert.equal(visible.length,Object.values(rcloneFields[type]).filter(spec=>!spec.fixed).length);
  assert.ok(groups.required.every(([,spec])=>spec.required));
  assert.ok(groups.advanced.every(([,spec])=>!spec.required&&!spec.fixed));
 }
});

test('generates readable names from hosts, URLs and providers',()=>{
 for(const [draft,name] of [
  [{type:'smb',host:'nas-4'},'smb-nas-4'],
  [{type:'sftp',host:'Backup.Example.com:2222'},'sftp-backup-example-com'],
  [{type:'webdav',url:'https://nas.example.com/dav'},'webdav-nas-example-com'],
  [{type:'s3',endpoint:'https://s3.example.com:9000/bucket',provider:'Other'},'s3-s3-example-com'],
  [{type:'s3',provider:'Amazon S3'},'s3-amazon-s3'],
  [{type:'smb',host:'[2001:db8::1]'},'smb-2001-db8-1'],
  [{type:'smb'},'smb-remote'],
 ])assert.equal(generateRemoteName(draft),name);
});

test('URL credentials, paths, queries and secret fields never enter automatic names',()=>{
 const draft={type:'webdav',url:'https://PRIVATE-USER:PRIVATE-PASS@nas.example.test/PRIVATE-PATH?token=PRIVATE-TOKEN',pass:'PRIVATE-PASSWORD',bearer_token:'PRIVATE-BEARER',access_key_id:'PRIVATE-ACCESS',secret_access_key:'PRIVATE-KEY',session_token:'PRIVATE-SESSION'};
 assert.equal(generateRemoteName(draft),'webdav-nas-example-test');
 assert.equal(generateRemoteName({...draft,url:'not a valid URL?PRIVATE-TOKEN'}),'webdav-remote');
 assert.equal(generateRemoteName({type:'smb',host:'user:PRIVATE-PASS@nas-4:445/private'}),'smb-nas-4');
 assert.equal(generateRemoteName({type:'s3',pass:'PRIVATE-PASSWORD'}),'s3-remote');
});

test('normalizes empty, Unicode and punctuation inputs into valid names',()=>{
 for(const source of ['', '  ', '中文服务器', '💾', '---', 'host_with_underscores', 'host.']){
  for(const type of ['smb','sftp','webdav','s3']){
   const name=generateRemoteName({type,host:source,url:source,endpoint:source,provider:source});
   assert.ok(validRemoteName(name),name);
   assert.equal(name,name.toLowerCase());
  }
 }
});

test('URL fields without an explicit authority never turn paths into names',()=>{
 for(const address of ['/PRIVATE-PATH?token=secret','//PRIVATE-PATH','\\PRIVATE-PATH','https:///PRIVATE-PATH?token=secret','https:\\\\PRIVATE-PATH','https://?token=secret']){
  assert.equal(generateRemoteName({type:'webdav',url:address}),'webdav-remote',address);
  assert.equal(generateRemoteName({type:'s3',endpoint:address,provider:'Other'}),'s3-other',address);
 }
});

test('disambiguates names against existing remotes without changing manual names',()=>{
 assert.equal(generateRemoteName({type:'smb',host:'nas-4'},['smb-nas-4','smb-nas-4-2']),'smb-nas-4-3');
 assert.equal(generateRemoteName({type:'smb'},['smb-remote']),'smb-remote-2');
 const manual=changeRemoteName('smb-nas-4');
 assert.deepEqual(updateRemoteName(manual,{type:'smb',host:'nas-6'},['smb-nas-4']),manual);
});

test('reserves suffix space when long hosts collide repeatedly',()=>{
 const draft={type:'s3',endpoint:'https://'+'a'.repeat(60)+'.example.test'};
 const existing=[];
 for(let i=0;i<15;i++){
  const name=generateRemoteName(draft,existing);
  assert.ok(validRemoteName(name),name);assert.ok(name.length<=64);assert.ok(!existing.includes(name));
  if(i)assert.ok(name.endsWith('-'+(i+1)));
  existing.push(name);
 }
});

test('automatic mode follows any configuration change including type changes',()=>{
 const automatic={name:'',manual:false};
 const first=updateRemoteName(automatic,{type:'smb',host:'nas-4'});
 assert.deepEqual(first,{name:'smb-nas-4',manual:false});
 assert.deepEqual(updateRemoteName(first,{type:'sftp',host:'nas-6'}),{name:'sftp-nas-6',manual:false});
 assert.deepEqual(updateRemoteName(first,{type:'smb',host:'nas-4',pass:'changed'},['smb-nas-4']),{name:'smb-nas-4-2',manual:false});
});

test('manual editing locks a name until clearing it and changing another field',()=>{
 const manual=changeRemoteName('my-backup');assert.deepEqual(manual,{name:'my-backup',manual:true});
 assert.deepEqual(updateRemoteName(manual,{type:'smb',host:'nas-6'}),manual);
 for(const blank of ['', '  ']){
  const cleared=changeRemoteName(blank);assert.deepEqual(cleared,{name:'',manual:false});
  assert.deepEqual(updateRemoteName(cleared,{type:'smb',host:'nas-4'}),{name:'smb-nas-4',manual:false});
 }
});
