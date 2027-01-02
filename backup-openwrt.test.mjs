import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
const api=await import('./backup-openwrt.mjs').catch(()=>({}));
const connection={host:'router.test',auth:'password',password:'secret',knownHosts:'router.test ssh-ed25519 AAAA'};
const type='openwrt-dns-static',text="config dhcp 'lan'\n option ignore '1'\nconfig domain\n option name 'nas.home'\n option ip '192.168.1.4'\n";
const digest=value=>createHash('sha256').update(value).digest('hex');
test('capture and prepare validate real configuration while preparing never writes',async()=>{
 assert.equal(typeof api.createOpenWrt,'function');
 const root=await fs.mkdtemp(join(os.tmpdir(),'openwrt-adapter-'));const cleanup=[];
 const ctx={workspace:root,defer:fn=>cleanup.push(fn),signal:new AbortController().signal,deadlineAt:Date.now()+30000};
 let published=false;
 const adapter=api.createOpenWrt({execute:async request=>{if(request.operation==='apply'){assert.equal(request.expectedFingerprint,'SHA256:fixture');published=true;return {applied:true,running:false};}return {text,digest:digest(text),running:false,enabled:false,fingerprint:'SHA256:fixture'};}});
 try{
  const captured=await adapter.capture({type,ext:{connection}},ctx);
  const packageData=JSON.parse(await fs.readFile(join(captured,type+'.json'),'utf8'));
  assert.ok(Number.isFinite(Date.parse(packageData.capturedAt)));
  const prepared=await adapter.prepare({type,ext:{connection}},captured,ctx);
  assert.equal(prepared.sourceCount,1);assert.equal(prepared.targetCount,1);assert.equal(published,false);
  const result=await adapter.apply({type,ext:{connection}},prepared,ctx);assert.equal(result.applied,true);assert.equal(published,true);
 }finally{await adapter.close();for(const fn of cleanup.reverse())await fn();await fs.rm(root,{recursive:true,force:true});}
});
test('canceled or stale restore preparation fails before publishing',async()=>{
 assert.equal(typeof api.createOpenWrt,'function');
 const adapter=api.createOpenWrt({execute:async()=>{throw Error('must not execute');}});
 const signal=AbortSignal.abort();
 await assert.rejects(adapter.snapshot(connection,{signal,deadlineAt:Date.now()+1000}),{code:'operation_interrupted'});
 await adapter.close();
});
