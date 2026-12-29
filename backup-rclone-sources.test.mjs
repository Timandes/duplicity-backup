import test from 'node:test';
import assert from 'node:assert/strict';
import {createRcloneSources} from './backup-rclone-sources.mjs';
const text='[personal]\ntype=s3\nsecret_access_key=PERSONAL-SECRET\n';
test('personal discovery is metadata only; source tokens are user-bound and files are checked again',async()=>{
 let reads=0,content=text,clock=1000;const uids=[];
 const personal={discover:async uid=>({sources:[{id:'standard',path:'/home/alice/.config/rclone/rclone.conf',state:'ready'}]}),read:async(uid,id)=>{uids.push(uid);assert.equal(id,'standard');reads++;return content;}};
 const sources=createRcloneSources({personal,shares:{},now:()=>clock});assert.equal((await sources.discover(1001)).sources.length,1);assert.equal(reads,0);
 const prepared=await sources.prepare(1001,{kind:'personal',id:'standard'});assert.equal(prepared.config,text);
 await assert.rejects(sources.resolve(1002,prepared.token),{code:'rclone_source_expired'});assert.equal(reads,1);
 assert.equal(await sources.resolve(1001,prepared.token),text);assert.deepEqual(uids,[1001,1001]);
 content=text+'region=test\n';await assert.rejects(sources.resolve(1001,prepared.token),{code:'rclone_source_changed'});
 clock+=300001;await assert.rejects(sources.resolve(1001,prepared.token),{code:'rclone_source_expired'});
 await assert.rejects(sources.prepare(1001,{kind:'personal',id:'standard',uid:1002}),{code:'invalid_rclone_source'});
});
test('NAS imports resolve only current-user authorized shares and pinned relative files',async()=>{
 const calls=[];const shares={resolve:async(uid,id,access)=>{calls.push([uid,id,access]);return {path:'/vol1/alice'};},authorize:async(uid,path,access)=>{calls.push([uid,path,access]);}};
 const sources=createRcloneSources({shares,personal:{},readNas:async(root,path,authorize)=>{assert.equal(root,'/vol1/alice');assert.equal(path,'rclone.conf');await authorize(root+'/'+path,'read');return text;}});
 const result=await sources.prepare(1001,{kind:'nas',shareId:'mine',path:'rclone.conf'});assert.equal(result.config,text);assert.deepEqual(calls,[[1001,'mine','read'],[1001,'/vol1/alice/rclone.conf','read']]);
 await assert.rejects(sources.prepare(1001,{kind:'nas',shareId:'mine',path:'../bob/rclone.conf'}),{code:'invalid_path'});
});
