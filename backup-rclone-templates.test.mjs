import test from 'node:test';
import assert from 'node:assert/strict';
import {appendRcloneTemplate,rcloneTemplates} from './src/backup-rclone-templates.mjs';
import {parseRcloneFile,createRcloneConfig} from './backup-rclone.mjs';
import {rcloneFields,validRemoteName} from './backup-rclone-schema.mjs';
import fs from 'node:fs/promises';
import os from 'node:os';
import {join} from 'node:path';

test('starter templates use supported fields, valid names and no example passwords',async()=>{
 const directory=await fs.mkdtemp(join(os.tmpdir(),'rclone-templates-')),manager=createRcloneConfig({directory});
 try{
  assert.deepEqual(Object.keys(rcloneTemplates),['smb','s3','sftp','webdav','crypt','alias','union','combine']);
  for(const type of Object.keys(rcloneTemplates)){
   const result=appendRcloneTemplate('',type),sections=parseRcloneFile(result.config),fields=sections.get(result.name);
   assert.ok(validRemoteName(result.name));assert.equal(sections.size,1);assert.equal(fields.type,type);
   assert.equal(result.config.slice(result.selectionStart,result.selectionEnd),result.name);
   for(const key of Object.keys(fields))assert.ok(key==='type'||Object.hasOwn(rcloneFields[type],key));
   for(const [key,spec] of Object.entries(rcloneFields[type]))if(spec.secret)assert.ok(!fields[key]);
   const preview=await manager.preview(result.config);assert.equal(preview.remotes[0].importable,true,type);
   if(type==='sftp')assert.equal(preview.remotes[0].ready,false);
  }
 }finally{await manager.close();await fs.rm(directory,{recursive:true,force:true});}
});

test('append preserves existing input and separates complete sections',()=>{
 for(const end of ['','\n','\n\n']){
  const original='[existing]\ntype = s3'+end,result=appendRcloneTemplate(original,'smb');
  assert.ok(result.config.startsWith(original));assert.match(result.config,/type = s3\n\n\[smb_remote\]/);
  assert.deepEqual([...parseRcloneFile(result.config).keys()],['existing','smb_remote']);
 }
});

test('repeated templates avoid names already present, including whitespace and comments',()=>{
 let config='[smb_remote]\ntype = smb\n[ smb_remote_2 ] # existing section\n';
 const result=appendRcloneTemplate(config,'smb');assert.equal(result.name,'smb_remote_3');
 config=appendRcloneTemplate('','s3').config;assert.equal(appendRcloneTemplate(config,'s3').name,'s3_remote_2');
});

test('template insertion enforces the UTF-8 byte limit without truncating input',()=>{
 const block=appendRcloneTemplate('','smb').config;
 const original='#'+'x'.repeat(65536-Buffer.byteLength(block)-3);
 assert.equal(Buffer.byteLength(appendRcloneTemplate(original,'smb').config),65536);
 assert.throws(()=>appendRcloneTemplate(original+'x','smb'),{code:'size_limit'});
 assert.throws(()=>appendRcloneTemplate('#'+'中'.repeat(22000),'smb'),{code:'size_limit'});
 assert.equal(original.length,65536-Buffer.byteLength(block)-2);
});

test('unknown template kinds are rejected',()=>{
 for(const type of ['local','__proto__','constructor',''])assert.throws(()=>appendRcloneTemplate('',type),{code:'invalid_rclone_config'});
});

test('valid Unicode whitespace and separate comments never hide an existing Remote name',()=>{
 for(const whitespace of ['\u00a0','\u3000','\r']){
  const config='# existing Remote\n\n[smb_remote]'+whitespace+'\ntype=smb\nhost=server\n';
  assert.equal(parseRcloneFile(config).size,1);
  const result=appendRcloneTemplate(config,'smb');assert.equal(result.name,'smb_remote_2');
  assert.equal(parseRcloneFile(result.config).size,2);
 }
});

test('large blank input remains valid when a template is appended',()=>{
 const config='\n'.repeat(64000),result=appendRcloneTemplate(config,'smb');
 assert.ok(result.config.startsWith(config));assert.equal(parseRcloneFile(result.config).size,1);
});
test('composite templates append unique names and explicit managed-reference placeholders',()=>{
 for(const type of ['crypt','alias','union','combine']){
  const first=appendRcloneTemplate('',type),second=appendRcloneTemplate(first.config,type);
  assert.equal(first.name,type+'_remote');assert.equal(second.name,type+'_remote_2');assert.match(second.config,/base_remote:/);
  if(type==='crypt')assert.match(first.config,/password =\s*\n/);
 }
});
